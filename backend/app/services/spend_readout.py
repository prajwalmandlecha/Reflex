"""Read-only aggregation of LIVE spend from the gateway's Redis counters.

The Go gateway's spend limiter (gateway/internal/constraints/checker.go)
atomically increments these keys on every ALLOWED governed call — denied
calls never consume budget — with values in CENTS:

  paramcap:{agent_id}:{tool}:{param}:{YYYY-MM-DD}        per-agent daily caps
  paramcap:{agent_id}:{tool}:{param}:{YYYYMMDDHH}        per-agent hourly caps
  paramcap:{agent_id}:{tool}:{param}:{YYYY-MM}           per-agent monthly caps
  sharedcap:class:{class_id}:{tool}:{param}:{bucket}     class-shared caps (scope="class")
  sharedcap:fleet:{tool}:{param}:{bucket}                fleet-shared caps (scope="fleet")

Aggregation rule per (class, tool, param), daily window:
  - a class-shared key is authoritative for the whole class (it counts every
    member agent) and takes precedence;
  - otherwise sum the member agents' paramcap keys.
Fleet-scoped keys cannot be attributed to a class (scope="fleet" replaces
class-scope per cap rule), so they are reported separately — never folded
into class totals, which would double-count.

This module intentionally couples to the gateway's key schema. If the gateway
ever changes it, this file is the only backend place that needs updating.
"""

import logging
from datetime import datetime, timezone

from app.redis_client import get_redis

logger = logging.getLogger(__name__)

_DAILY_BUCKET_FMT = "%Y-%m-%d"
_HOURLY_BUCKET_FMT = "%Y%m%d%H"
_MONTHLY_BUCKET_FMT = "%Y-%m"

# Short cache: the dashboard polls every 10s; SCAN is cheap but pointless at
# that rate since the underlying counters update per tool call.
_CACHE_TTL_SECONDS = 10
_cache: dict | None = None
_cache_at: float = 0.0


def _today_bucket() -> str:
    return datetime.now(timezone.utc).strftime(_DAILY_BUCKET_FMT)


def _parse_tail_key(parts: list[str], prefix_len: int) -> tuple[str, str, str] | None:
    """Parse {agent_or_class}:{tool}:{param}:{bucket} from split key parts.

    Tool names are slugs without colons today, but we still rebuild the tool
    as the middle join so a future namespaced tool name degrades gracefully.
    Returns (owner, tool, param) or None if the shape is unexpected.
    """
    if len(parts) < prefix_len + 3:  # owner + tool + param (+ bucket already excluded by match)
        return None
    owner = parts[prefix_len]
    param = parts[-2]
    tool = ":".join(parts[prefix_len + 1 : -2])
    if not owner or not tool or not param:
        return None
    return owner, tool, param


def _hourly_bucket() -> str:
    return datetime.now(timezone.utc).strftime(_HOURLY_BUCKET_FMT)


def _monthly_bucket() -> str:
    return datetime.now(timezone.utc).strftime(_MONTHLY_BUCKET_FMT)


async def get_agents_daily_spend_dollars(agent_ids: list[str] | None = None) -> dict[str, float]:
    """Return today's spend in dollars per agent_id from gateway Redis counters."""
    rdb = get_redis()
    today = _today_bucket()
    paramcaps = await _scan_cents(rdb, f"paramcap:*:{today}")
    totals_cents: dict[str, float] = {}
    allowed_set = set(agent_ids) if agent_ids is not None else None
    for key, cents in paramcaps.items():
        parsed = _parse_tail_key(key.split(":"), prefix_len=1)
        if parsed is None:
            continue
        agent_id, _tool, _param = parsed
        if allowed_set is not None and agent_id not in allowed_set:
            continue
        totals_cents[agent_id] = totals_cents.get(agent_id, 0.0) + cents
    return {aid: round(cents / 100.0, 2) for aid, cents in totals_cents.items()}


async def get_agent_spend_buckets(agent_id: str) -> dict[str, float]:
    """Return live hourly, today (daily), and monthly spend in dollars for one agent."""
    rdb = get_redis()
    buckets = {
        "hourly": _hourly_bucket(),
        "today": _today_bucket(),
        "monthly": _monthly_bucket(),
    }
    out: dict[str, float] = {}
    for label, bucket in buckets.items():
        counters = await _scan_cents(rdb, f"paramcap:{agent_id}:*:{bucket}")
        out[label] = round(sum(counters.values()) / 100.0, 2)
    return out


async def _scan_cents(rdb, pattern: str) -> dict[str, float]:
    """SCAN a counter pattern and return {key: cents} for live (non-expired) keys."""
    out: dict[str, float] = {}
    try:
        async for key in rdb.scan_iter(match=pattern, count=200):
            val = await rdb.get(key)
            if val is None:
                continue
            try:
                out[key] = float(val)
            except (TypeError, ValueError):
                continue
    except Exception:
        logger.exception("spend readout: failed scanning %s", pattern)
    return out


async def build_spend_summary(pool) -> dict:
    """Aggregate today's live spend per class from the gateway's counters."""
    global _cache, _cache_at
    import time

    now = time.monotonic()
    if _cache is not None and now - _cache_at < _CACHE_TTL_SECONDS:
        return _cache

    rdb = get_redis()
    today = _today_bucket()

    # Snapshot all three key families for today's daily bucket.
    paramcaps = await _scan_cents(rdb, f"paramcap:*:{today}")
    class_shared = await _scan_cents(rdb, f"sharedcap:class:*:{today}")
    fleet_shared = await _scan_cents(rdb, f"sharedcap:fleet:*:{today}")

    # DB facts: agent -> class, and class names.
    agent_class: dict[str, str] = {}
    class_names: dict[str, str] = {}
    async with pool.acquire() as conn:
        rows = await conn.fetch("SELECT id, class_id FROM agent_instances")
        agent_class = {r["id"]: r["class_id"] for r in rows}
        rows = await conn.fetch("SELECT id, name FROM agent_classes")
        class_names = {r["id"]: r["name"] for r in rows}

    # Per-agent paramcaps grouped into their class.
    param_sums: dict[str, dict[tuple[str, str], float]] = {}
    unattributed: dict[tuple[str, str], float] = {}
    for key, cents in paramcaps.items():
        parsed = _parse_tail_key(key.split(":"), prefix_len=1)
        if parsed is None:
            continue
        agent_id, tool, param = parsed
        class_id = agent_class.get(agent_id)
        if class_id is None:
            unattributed[(tool, param)] = unattributed.get((tool, param), 0.0) + cents
            continue
        bucket = param_sums.setdefault(class_id, {})
        bucket[(tool, param)] = bucket.get((tool, param), 0.0) + cents

    # Class-shared counters are authoritative per (class, tool, param).
    shared_sums: dict[str, dict[tuple[str, str], float]] = {}
    for key, cents in class_shared.items():
        parsed = _parse_tail_key(key.split(":"), prefix_len=2)
        if parsed is None:
            continue
        class_id, tool, param = parsed
        bucket = shared_sums.setdefault(class_id, {})
        bucket[(tool, param)] = bucket.get((tool, param), 0.0) + cents

    fleet_scoped: dict[tuple[str, str], float] = {}
    for key, cents in fleet_shared.items():
        parsed = _parse_tail_key(key.split(":"), prefix_len=1)
        if parsed is None:
            continue
        _fleet, tool, param = parsed
        fleet_scoped[(tool, param)] = fleet_scoped.get((tool, param), 0.0) + cents

    def _detail(mapping: dict[tuple[str, str], float]) -> tuple[list[dict], float]:
        items = [
            {"tool": tool, "param": param, "cents": round(cents, 2)}
            for (tool, param), cents in sorted(mapping.items(), key=lambda kv: -kv[1])
        ]
        return items, round(sum(mapping.values()), 2)

    classes_out: list[dict] = []
    total = 0.0
    for class_id in sorted(set(param_sums) | set(shared_sums)):
        merged: dict[tuple[str, str], float] = {}
        merged.update(param_sums.get(class_id, {}))
        # Shared counters win per (tool, param) — they include every agent.
        for k, v in shared_sums.get(class_id, {}).items():
            merged[k] = v
        tools, class_total = _detail(merged)
        total += class_total
        classes_out.append({
            "class_id": class_id,
            "class_name": class_names.get(class_id, class_id),
            "spend_today_cents": class_total,
            "tools": tools,
        })
    classes_out.sort(key=lambda c: -c["spend_today_cents"])

    fleet_tools, fleet_total = _detail(fleet_scoped)
    unattr_tools, unattr_total = _detail(unattributed)

    result = {
        "day": today,
        "classes": classes_out,
        "fleet_scoped_cents": fleet_total,
        "fleet_scoped_tools": fleet_tools,
        "unattributed_cents": unattr_total,
        "unattributed_tools": unattr_tools,
        "total_cents": round(total + fleet_total + unattr_total, 2),
    }

    _cache = result
    _cache_at = now
    return result
