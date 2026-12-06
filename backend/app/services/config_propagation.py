"""Config propagation service: writes config to Redis cache and publishes pub/sub notifications."""

from __future__ import annotations

import functools
import json
import logging
from typing import Any

from app.database import get_pool
from app.redis_client import get_redis

logger = logging.getLogger(__name__)


def collect_required_fields(schema: dict) -> list[str]:
    """Collect required field names from a JSON Schema, including anyOf/oneOf
    branches. The gateway uses this to distinguish REQUIRED money fields (fail
    closed when missing) from OPTIONAL ones (a legitimate call may omit them,
    e.g. a "scale" multiplier)."""
    if not isinstance(schema, dict):
        return []
    required: set[str] = set(schema.get("required") or [])
    for key in ("anyOf", "oneOf", "allOf"):
        for branch in schema.get(key) or []:
            if isinstance(branch, dict):
                required.update(branch.get("required") or [])
    return sorted(required)


def _non_fatal_cache(fn):
    """Cache writes must not 500 a request after the DB write already committed.

    A Redis outage degrades the gateway's fast-path config lookup (it falls back
    to the backend /internal/config endpoint and its 30s Postgres poll), so log
    the failure and let the request succeed rather than leaving DB and operator
    out of sync."""
    @functools.wraps(fn)
    async def wrapper(*args, **kwargs):
        try:
            return await fn(*args, **kwargs)
        except Exception as e:
            logger.error("%s failed (non-fatal, cache will re-converge): %s", fn.__name__, e)
            return None
    return wrapper


async def load_fleet_caps(conn=None) -> dict:
    """Load the global fleet caps from the fleet_caps table.

    Returns {tool_name: [{param, window, limit_cents}]}. Empty dict when none
    are configured. Used to inject fleet-scoped shared_caps into every agent's
    effective_constraints."""
    if conn is not None:
        row = await conn.fetchrow("SELECT caps FROM fleet_caps WHERE id = 1")
    else:
        pool = get_pool()
        async with pool.acquire() as c:
            row = await c.fetchrow("SELECT caps FROM fleet_caps WHERE id = 1")
    if not row:
        return {}
    raw = row["caps"]
    return json.loads(raw) if isinstance(raw, str) else (raw or {})


async def load_fleet_rate_limits(conn=None) -> dict:
    """Load the global fleet rate limits from the fleet_caps table.

    Returns {tool_name: [{max_calls, window_seconds}]}. Empty dict when none
    are configured. Used to inject fleet-scoped shared_rate_limits into every
    agent's effective_constraints."""
    if conn is not None:
        row = await conn.fetchrow("SELECT rate_limits FROM fleet_caps WHERE id = 1")
    else:
        pool = get_pool()
        async with pool.acquire() as c:
            row = await c.fetchrow("SELECT rate_limits FROM fleet_caps WHERE id = 1")
    if not row:
        return {}
    raw = row["rate_limits"]
    return json.loads(raw) if isinstance(raw, str) else (raw or {})



# ---------------------------------------------------------------------------
# Constraint shape normalisation + class-cap translation
# ---------------------------------------------------------------------------
# The gateway reads a specific per-tool constraint vocabulary:
#   rate_limit: {max_calls, window_seconds}
#   params:     {<param>: {max, daily_cents, hourly_cents, monthly_cents}}
#   shared_caps / shared_rate_limits / time_window
# Older class data (and hand-written seeds) use the legacy shorthand
#   {max_amount, max_daily_count, allowed_currencies}
# which the gateway silently ignores. Normalise at cache time so a class
# written with either vocabulary is enforced.

_LEGACY_MONEY_KEYS = ("max_amount", "amount", "max_amount_cents")
_GATEWAY_RULE_KEYS = ("params", "rate_limit", "shared_caps", "shared_rate_limits", "time_window")


def _record_field(row: Any, name: str, default: Any = None) -> Any:
    """Read a column from an asyncpg Record without assuming the caller's query
    selected it (unit tests and older call sites build synthetic rows)."""
    try:
        keys = row.keys()
    except AttributeError:
        return default
    return row[name] if name in keys else default


def decode_key_list(value: Any) -> list[str]:
    """Normalize a JSONB key list that may arrive as a list or nested JSON string."""
    seen = 0
    while isinstance(value, str) and seen < 3:
        try:
            value = json.loads(value)
        except (json.JSONDecodeError, TypeError):
            return []
        seen += 1
    return [str(v) for v in value] if isinstance(value, list) else []


def serialize_tool_summary(t: Any) -> dict[str, Any]:
    """Build a uniform UI/API tool dictionary including redaction metadata."""
    schema = _record_field(t, "input_schema", {})
    if isinstance(schema, str):
        schema = json.loads(schema)
    return {
        "id": str(t["id"]),
        "name": t["name"],
        "description": t["description"] or "",
        "input_schema": schema or {},
        "exposed": t["exposed"],
        "sensitive_response": bool(_record_field(t, "sensitive_response", False)),
        "redact_request_keys": decode_key_list(_record_field(t, "redact_request_keys", [])),
        "redact_response_keys": decode_key_list(_record_field(t, "redact_response_keys", [])),
    }


def normalize_constraint_vocabulary(constraints: dict | None) -> dict:
    """Translate legacy per-tool constraint shorthand into the gateway shape."""
    out: dict[str, Any] = {}
    for tool_name, raw_rule in (constraints or {}).items():
        if not isinstance(raw_rule, dict):
            continue
        rule = {k: v for k, v in raw_rule.items() if k in _GATEWAY_RULE_KEYS and isinstance(v, (dict, list))}
        params = dict(rule.get("params") or {})

        # max_amount: per-call ceiling in major units (dollars) on the money param.
        if "max_amount" in raw_rule:
            try:
                cap = float(raw_rule["max_amount"])
            except (TypeError, ValueError):
                cap = 0.0
            if cap > 0:
                slot = params.setdefault("amount", {})
                if isinstance(slot, dict):
                    slot.setdefault("max", cap)

        # max_daily_count: a 24h window rate limit on the tool.
        if "max_daily_count" in raw_rule:
            try:
                calls = int(raw_rule["max_daily_count"])
            except (TypeError, ValueError):
                calls = 0
            if calls > 0:
                rl = dict(rule.get("rate_limit") or {})
                rl.setdefault("max_calls", calls)
                rl.setdefault("window_seconds", 86400)
                rule["rate_limit"] = rl

        if params:
            rule["params"] = params
        # allowed_currencies has no gateway representation (it is an enum check,
        # not a counter); it stays in the class record and is enforced by Rego
        # only when a policy references it. Leaving it out here keeps the cached
        # config honest instead of implying an enforcement that does not exist.
        out[tool_name] = rule
    return out


def _money_params(schema: dict) -> list[str]:
    """Property names on a tool schema that look like monetary values."""
    props = (schema or {}).get("properties") or {}
    money = []
    for name in props:
        low = str(name).lower()
        if low in ("amount", "amount_cents", "value") or low.endswith("amount") or low.endswith("amount_cents"):
            money.append(str(name))
    return money


def inject_class_caps(constraints: dict, caps: dict | None, tool_schemas: dict, allowed_tools: list[str]) -> dict:
    """Express class-level spend caps as gateway per-parameter caps.

    Class caps are declared tool-agnostically (per_transaction / hourly / daily
    in cents). The gateway only knows per-tool parameter caps, so each allowed
    tool that exposes a money parameter inherits them. Existing per-tool values
    always win — a class cap is a floor of protection, not an override of a more
    specific rule.
    """
    caps = caps or {}
    per_txn = float((caps.get("per_transaction") or {}).get("max_amount_cents") or 0)
    daily = float((caps.get("daily") or {}).get("amount_cents") or 0)
    hourly = float((caps.get("hourly") or {}).get("amount_cents") or 0)
    hourly_calls = int((caps.get("hourly") or {}).get("count") or 0)
    daily_calls = int((caps.get("daily") or {}).get("count") or 0)
    if not any((per_txn, daily, hourly, hourly_calls, daily_calls)):
        return constraints

    out = {k: dict(v) if isinstance(v, dict) else v for k, v in (constraints or {}).items()}
    for tool_name in allowed_tools or []:
        money = _money_params((tool_schemas.get(tool_name) or {}).get("schema") or {})
        if not money:
            continue
        rule = dict(out.get(tool_name) or {})
        params = dict(rule.get("params") or {})
        for param in money:
            slot = dict(params.get(param) or {})
            if per_txn > 0:
                max_val = per_txn if param.lower().endswith("_cents") else per_txn / 100.0
                slot.setdefault("max", max_val)
            if daily > 0:
                slot.setdefault("daily_cents", daily)
            if hourly > 0:
                slot.setdefault("hourly_cents", hourly)
            params[param] = slot
        rule["params"] = params
        if hourly_calls > 0 or daily_calls > 0:
            rl = dict(rule.get("rate_limit") or {})
            if hourly_calls > 0:
                rl.setdefault("max_calls", hourly_calls)
                rl.setdefault("window_seconds", 3600)
            elif daily_calls > 0:
                rl.setdefault("max_calls", daily_calls)
                rl.setdefault("window_seconds", 86400)
            rule["rate_limit"] = rl
        out[tool_name] = rule
    return out


def inject_fleet_caps(effective_constraints: dict, fleet_caps: dict) -> dict:
    """Merge global fleet caps into an agent's effective_constraints.

    Each fleet cap becomes a shared_caps entry with scope "fleet" on the
    matching tool. The gateway keys these as sharedcap:fleet:{tool}:{param}:{bucket}
    (no class in the key), so every agent shares ONE counter per tool+param —
    a true platform-wide cap. Class-scoped shared_caps (if any) are preserved.
    """
    result = dict(effective_constraints)
    for tool_name, entries in (fleet_caps or {}).items():
        if not isinstance(entries, list) or not entries:
            continue
        rule = result.get(tool_name)
        if not isinstance(rule, dict):
            rule = {}
            result[tool_name] = rule
        shared = rule.get("shared_caps")
        if not isinstance(shared, list):
            shared = []
            rule["shared_caps"] = shared
        # Replace any existing fleet-scoped entries for this tool (idempotent
        # re-injection) while preserving class-scoped entries.
        shared = [sc for sc in shared if not (isinstance(sc, dict) and sc.get("scope") == "fleet")]
        for entry in entries:
            if isinstance(entry, dict):
                shared.append({"scope": "fleet", **entry})
        rule["shared_caps"] = shared
    return result


def inject_fleet_rate_limits(effective_constraints: dict, fleet_rate_limits: dict) -> dict:
    """Merge global fleet rate limits into an agent's effective_constraints.

    Each fleet rate limit becomes a shared_rate_limits entry with scope "fleet"
    on the matching tool. The gateway keys these as ratelimit:fleet:{tool}:{bucket}
    (no class in the key), so every agent shares ONE counter per tool — a true
    platform-wide rate limit. Class-scoped shared_rate_limits (if any) are
    preserved.
    """
    result = dict(effective_constraints)
    for tool_name, entries in (fleet_rate_limits or {}).items():
        if not isinstance(entries, list) or not entries:
            continue
        rule = result.get(tool_name)
        if not isinstance(rule, dict):
            rule = {}
            result[tool_name] = rule
        shared = rule.get("shared_rate_limits")
        if not isinstance(shared, list):
            shared = []
            rule["shared_rate_limits"] = shared
        # Replace any existing fleet-scoped entries for this tool (idempotent
        # re-injection) while preserving class-scoped entries.
        shared = [srl for srl in shared if not (isinstance(srl, dict) and srl.get("scope") == "fleet")]
        for entry in entries:
            if isinstance(entry, dict):
                shared.append({"scope": "fleet", **entry})
        rule["shared_rate_limits"] = shared
    return result


async def bump_config_version() -> int:
    """Increment monotonically increasing config version in Postgres (atomic upsert)."""
    pool = get_pool()
    async with pool.acquire() as conn:
        row = await conn.fetchrow(
            """
            INSERT INTO config_version (id, version, updated_at)
            VALUES (1, 1, NOW())
            ON CONFLICT (id) DO UPDATE SET version = config_version.version + 1, updated_at = NOW()
            RETURNING version
            """
        )
        return row["version"] if row else 1


async def publish_config_update(change_type: str, item_id: str):
    """Notify subscribers (gateway) of a config update via Redis Streams and Pub/Sub.

    Non-fatal: a Redis outage must not 500 a request AFTER the DB write already
    committed (which would leave the operator thinking the change failed while
    the DB says it succeeded). Log the failure; the gateway's 30s Postgres poll
    and the next successful publish will re-converge the cache."""
    try:
        ver = await bump_config_version()
        redis = get_redis()
        payload = json.dumps({"type": change_type, "id": item_id, "version": ver})
        # Publish to both Redis Streams (persistent) and Pub/Sub (backwards compatibility)
        await redis.xadd("agp:config:stream", {"payload": payload}, maxlen=1000)
        await redis.publish("config:updates", payload)
        logger.info("Published config:update type=%s id=%s version=%d (stream + pubsub)", change_type, item_id, ver)
    except Exception as e:
        logger.error("config:update publish FAILED (DB already committed) type=%s id=%s: %s", change_type, item_id, e)


@_non_fatal_cache
async def cache_agent_class(class_id: str, conn=None):
    """Compute and cache AgentClass config in Redis, and propagate to child instances."""
    redis = get_redis()

    async def _do_cache_class(c):
        row = await c.fetchrow(
            "SELECT id, name, default_allowed_tools, default_constraints, default_caps, status FROM agent_classes WHERE id = $1",
            class_id,
        )
        if not row:
            await redis.delete(f"agp:class:{class_id}")
            return

        data = {
            "id": row["id"],
            "name": row["name"],
            "default_allowed_tools": row["default_allowed_tools"] or [],
            "default_constraints": json.loads(row["default_constraints"]) if isinstance(row["default_constraints"], str) else (row["default_constraints"] or {}),
            "default_caps": json.loads(row["default_caps"]) if isinstance(row["default_caps"], str) else (row["default_caps"] or {}),
            "status": row["status"],
        }
        await redis.set(f"agp:class:{class_id}", json.dumps(data))

        # Re-compute and cache effective config for all instances belonging to this class using the active connection
        inst_rows = await c.fetch("SELECT id FROM agent_instances WHERE class_id = $1", class_id)
        for inst_row in inst_rows:
            await cache_agent_instance(inst_row["id"], conn=c)

    if conn is not None:
        await _do_cache_class(conn)
    else:
        pool = get_pool()
        async with pool.acquire() as c:
            await _do_cache_class(c)


@_non_fatal_cache
async def cache_agent_instance(agent_id: str, conn=None):
    """Compute effective instance config (merged class + instance overrides) and cache in Redis."""
    redis = get_redis()

    async def _do_cache_instance(c):
        row = await c.fetchrow(
            """
            SELECT i.id, i.class_id, i.status, i.constraint_overrides, i.tool_overrides,
                   c.default_allowed_tools, c.default_constraints, c.default_caps
            FROM agent_instances i
            JOIN agent_classes c ON i.class_id = c.id
            WHERE i.id = $1
            """,
            agent_id,
        )
        if not row:
            await redis.delete(f"agp:inst:{agent_id}")
            return

        c_tools = row["default_allowed_tools"] or []
        i_tools = row["tool_overrides"]
        # Scoped down approach: instance tool overrides are clamped to class default allowed tools
        effective_tools = [t for t in i_tools if t in c_tools] if i_tools is not None else c_tools

        c_constraints = json.loads(row["default_constraints"]) if isinstance(row["default_constraints"], str) else (row["default_constraints"] or {})
        default_caps = _record_field(row, "default_caps", {})
        c_caps = json.loads(default_caps) if isinstance(default_caps, str) else (default_caps or {})
        i_constraints = json.loads(row["constraint_overrides"]) if isinstance(row["constraint_overrides"], str) else (row["constraint_overrides"] or {})
        effective_constraints = normalize_constraint_vocabulary({**c_constraints, **i_constraints})

        # Inject global fleet caps (single source of truth) into every agent's
        # effective constraints so the gateway enforces them fleet-wide.
        fleet_caps = await load_fleet_caps(conn=c)
        effective_constraints = inject_fleet_caps(effective_constraints, fleet_caps)

        # Inject global fleet rate limits (single source of truth) into every
        # agent's effective constraints so the gateway enforces them fleet-wide.
        fleet_rate_limits = await load_fleet_rate_limits(conn=c)
        effective_constraints = inject_fleet_rate_limits(effective_constraints, fleet_rate_limits)

        # Propagate each tool's REQUIRED field list so the gateway can tell a
        # required money field (fail closed when missing) from an optional one
        # (a legitimate call may omit it, e.g. a "scale" multiplier).
        tool_schemas = {}
        if effective_tools:
            tool_rows = await c.fetch(
                "SELECT name, input_schema FROM tools WHERE name = ANY($1)",
                effective_tools,
            )
            for tr in tool_rows:
                schema = json.loads(tr["input_schema"]) if isinstance(tr["input_schema"], str) else (tr["input_schema"] or {})
                tool_schemas[tr["name"]] = {
                    "required": collect_required_fields(schema),
                    "schema": schema,
                }

        effective_constraints = inject_class_caps(
            effective_constraints, c_caps, tool_schemas, effective_tools
        )

        data = {
            "id": row["id"],
            "class_id": row["class_id"],
            "status": row["status"],
            "effective_tools": effective_tools,
            "effective_constraints": effective_constraints,
            "tool_schemas": tool_schemas,
        }
        await redis.set(f"agp:inst:{agent_id}", json.dumps(data))

    if conn is not None:
        await _do_cache_instance(conn)
    else:
        pool = get_pool()
        async with pool.acquire() as c:
            await _do_cache_instance(c)


@_non_fatal_cache
async def cache_active_policies():
    """Concatenate all active Rego policies and store in Redis."""
    pool = get_pool()
    redis = get_redis()
    async with pool.acquire() as conn:
        rows = await conn.fetch(
            "SELECT name, rego_source FROM policies WHERE status = 'active' ORDER BY id ASC"
        )
        sources = [r["rego_source"] for r in rows if r["rego_source"]]
        combined = json.dumps(sources) if sources else "[]"
        await redis.set("agp:policy:active", combined)


_RESERVED_CONNECTION_HEADERS = frozenset({
    "host",
    "content-length",
    "transfer-encoding",
    "connection",
    "authorization",
    "x-internal-token",
    "x-forwarded-by",
})


def parse_custom_headers(raw: Any) -> dict[str, str]:
    """Normalize a stored JSON/dict custom_headers value into {header: value}."""
    if not raw:
        return {}
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception:
            return {}
    if not isinstance(raw, dict):
        return {}
    out: dict[str, str] = {}
    for k, v in raw.items():
        if isinstance(k, str) and k.strip() and v is not None:
            out[k.strip()] = str(v).strip()
    return out


def validate_custom_headers(raw: dict[str, Any] | None) -> dict[str, str]:
    """Validate and sanitize user-supplied custom headers for a bank connection.

    Blocks CRLF/NUL injection and reserved transport/auth headers so custom
    headers cannot spoof Host or overwrite gateway-managed Authorization."""
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise ValueError("custom_headers must be an object mapping header names to string values")
    cleaned: dict[str, str] = {}
    for key, val in raw.items():
        if not isinstance(key, str):
            raise ValueError("custom_headers keys must be strings")
        k = key.strip()
        if not k:
            continue
        if any(c in k for c in ("\r", "\n", "\x00", ":", " ")):
            raise ValueError(f"Invalid custom header name: {k!r}")
        if k.lower() in _RESERVED_CONNECTION_HEADERS:
            raise ValueError(f"Header {k!r} is reserved and managed by connection authentication")
        v = "" if val is None else str(val).strip()
        if any(c in v for c in ("\r", "\n", "\x00")):
            raise ValueError(f"Invalid characters in value for header {k!r}")
        cleaned[k] = v
    return cleaned


def _build_downstream_auth(credential_type: str | None, encrypted_creds: str | None) -> dict | None:
    """Decrypt a connection's stored credentials into a downstream-auth descriptor
    the gateway can inject at proxy time. Returns None when no creds are set.

    The gateway never sees FERNET_KEY — the backend decrypts here and hands the
    gateway the ready-to-use secret via Redis (which is already the trusted
    config channel)."""
    if not encrypted_creds or not credential_type:
        return None
    try:
        from app.crypto import decrypt
        secret = decrypt(encrypted_creds)
    except Exception as e:
        logger.error("failed to decrypt creds for downstream auth (skipping): %s", e)
        return None
    return {"type": credential_type, "secret": secret}


@_non_fatal_cache
async def cache_bank_connections():
    """Cache bank connection endpoints map in Redis."""
    pool = get_pool()
    redis = get_redis()
    async with pool.acquire() as conn:
        rows = await conn.fetch(
            "SELECT id, name, source_type, mcp_url, base_url, openapi_spec, credential_type, encrypted_creds, status, sensitive_response, custom_headers FROM bank_connections WHERE status = 'connected'"
        )
        mapping = {}
        for r in rows:
            mapping[r["id"]] = {
                "id": r["id"],
                "name": r["name"],
                "source_type": r["source_type"],
                "mcp_url": r["mcp_url"],
                "base_url": r["base_url"],
                # Include the raw spec so the gateway can virtualize OpenAPI
                # connections into MCP tools (G7).
                "openapi_spec": r["openapi_spec"],
                # Decrypted downstream credentials for the gateway to inject.
                "downstream_auth": _build_downstream_auth(r["credential_type"], r["encrypted_creds"]),
                "custom_headers": parse_custom_headers(_record_field(r, "custom_headers", {})),
                "sensitive_response": bool(r["sensitive_response"]),
            }
        await redis.set("agp:connections", json.dumps(mapping))
@_non_fatal_cache
async def cache_bank_connections_list():
    """Cache the full bank-connections list response for fast UI reads."""
    pool = get_pool()
    redis = get_redis()
    async with pool.acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT b.id, b.name, b.source_type, b.mcp_url, b.base_url, b.openapi_spec, b.credential_type,
                   b.status, b.sensitive_response, b.custom_headers, b.created_at, b.updated_at
            FROM bank_connections b
            ORDER BY b.name ASC
            """
        )
        tools_rows = await conn.fetch(
            "SELECT id, bank_connection_id, name, description, input_schema, exposed, sensitive_response, redact_request_keys, redact_response_keys FROM tools"
        )
        resources_rows = await conn.fetch(
            "SELECT id, bank_connection_id, uri, name, description, mime_type, exposed FROM resources"
        )
        prompts_rows = await conn.fetch(
            "SELECT id, bank_connection_id, name, description, arguments, exposed FROM prompts"
        )

    tools_by_conn: dict[str, list[dict[str, Any]]] = {}
    for t in tools_rows:
        tools_by_conn.setdefault(t["bank_connection_id"], []).append(serialize_tool_summary(t))

    resources_by_conn: dict[str, list[dict[str, Any]]] = {}
    for r in resources_rows:
        resources_by_conn.setdefault(r["bank_connection_id"], []).append({
            "id": str(r["id"]),
            "uri": r["uri"],
            "name": r["name"] or "",
            "description": r["description"] or "",
            "mime_type": r["mime_type"] or "",
            "exposed": r["exposed"],
        })

    prompts_by_conn: dict[str, list[dict[str, Any]]] = {}
    for p in prompts_rows:
        prompts_by_conn.setdefault(p["bank_connection_id"], []).append({
            "id": str(p["id"]),
            "name": p["name"],
            "description": p["description"] or "",
            "arguments": json.loads(p["arguments"]) if isinstance(p["arguments"], str) else (p["arguments"] or []),
            "exposed": p["exposed"],
        })

    payload = []
    for r in rows:
        conn_tools = tools_by_conn.get(r["id"], [])
        conn_resources = resources_by_conn.get(r["id"], [])
        conn_prompts = prompts_by_conn.get(r["id"], [])
        payload.append({
            "id": r["id"],
            "name": r["name"],
            "source_type": r["source_type"],
            "mcp_url": r["mcp_url"],
            "base_url": r["base_url"],
            "openapi_spec": r["openapi_spec"],
            "credential_type": r["credential_type"],
            "status": r["status"] or "pending",
            "sensitive_response": bool(_record_field(r, "sensitive_response", False)),
            "custom_headers": parse_custom_headers(_record_field(r, "custom_headers", {})),
            "created_at": r["created_at"].isoformat() if r["created_at"] else None,
            "updated_at": r["updated_at"].isoformat() if r["updated_at"] else None,
            "tool_count": len(conn_tools),
            "tools": conn_tools,
            "resource_count": len(conn_resources),
            "resources": conn_resources,
            "prompt_count": len(conn_prompts),
            "prompts": conn_prompts,
        })

    await redis.set("agp:bank_connections:list", json.dumps(payload))


@_non_fatal_cache
async def cache_tool_routing():
    """Cache tool_name → {connection_id, sensitive} mapping in Redis for gateway routing.

    The gateway uses this both to route tools/call to the correct downstream and
    to decide per-tool response redaction (a tool flagged sensitive has its
    response body suppressed in audit/events, not just key-redacted)."""
    pool = get_pool()
    redis = get_redis()
    async with pool.acquire() as conn:
        rows = await conn.fetch(
            "SELECT name, bank_connection_id, sensitive_response, redact_request_keys, redact_response_keys FROM tools WHERE exposed = true ORDER BY name, id"
        )
        mapping = {}
        for r in rows:
            req_keys = json.loads(r["redact_request_keys"]) if isinstance(r["redact_request_keys"], str) else (r["redact_request_keys"] or [])
            resp_keys = json.loads(r["redact_response_keys"]) if isinstance(r["redact_response_keys"], str) else (r["redact_response_keys"] or [])
            mapping[r["name"]] = {
                "connection_id": r["bank_connection_id"],
                "redact_request": req_keys,
                "redact_response": resp_keys,
                # Documented contract: a tool flagged sensitive has its response
                # body suppressed in audit/events, not merely key-redacted.
                "sensitive": bool(r["sensitive_response"]),
            }
        await redis.set("agp:tool_routing", json.dumps(mapping))


@_non_fatal_cache
async def cache_prompt_routing():
    """Cache prompt_name → bank_connection_id mapping in Redis for gateway routing.

    prompts/get needs to resolve which downstream owns a prompt, just like
    tools/call resolves tools via agp:tool_routing. Without this the gateway
    cannot route a prompts/get to the correct native MCP target."""
    pool = get_pool()
    redis = get_redis()
    async with pool.acquire() as conn:
        rows = await conn.fetch(
            "SELECT name, bank_connection_id FROM prompts WHERE exposed = true"
        )
        mapping = {r["name"]: r["bank_connection_id"] for r in rows}
        await redis.set("agp:prompt_routing", json.dumps(mapping))


@_non_fatal_cache
async def cache_resource_routing():
    """Cache resource_uri → bank_connection_id mapping in Redis for gateway routing.

    resources/read needs to resolve which downstream owns a resource, just like
    tools/call resolves tools via agp:tool_routing. Without this the gateway
    cannot route a resources/read to the correct native MCP target."""
    pool = get_pool()
    redis = get_redis()
    async with pool.acquire() as conn:
        rows = await conn.fetch(
            "SELECT uri, bank_connection_id FROM resources WHERE exposed = true"
        )
        mapping = {r["uri"]: r["bank_connection_id"] for r in rows}
        await redis.set("agp:resource_routing", json.dumps(mapping))
