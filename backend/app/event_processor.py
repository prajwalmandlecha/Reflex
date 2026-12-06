"""Event processor: subscribes to Redis gateway:events and pushes to WebSocket clients."""

from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from collections import Counter, deque
from datetime import datetime, timezone
from statistics import mean
from typing import Any

import redis.asyncio as aioredis

from app.database import get_pool
from app.ws_manager import ws_manager

logger = logging.getLogger(__name__)


def _percentile(data: list[float], pct: int) -> float:
    if not data:
        return 0.0
    s = sorted(data)
    k = (len(s) - 1) * pct / 100
    f = int(k)
    c = f + 1 if f + 1 < len(s) else f
    return s[f] + (k - f) * (s[c] - s[f])


class MetricsBuffer:
    """Rolling window buffer that aggregates governance latency stats."""

    def __init__(self, window_seconds: int = 300, max_events: int = 10000):
        self.window = window_seconds
        self.events: deque[dict[str, Any]] = deque(maxlen=max_events)

    def add(self, event: dict[str, Any]):
        event.setdefault("_received_at", time.time())
        self.events.append(event)

    def snapshot(self) -> dict[str, Any]:
        now = time.time()
        cutoff = now - self.window
        recent = [e for e in self.events if e.get("_received_at", 0) > cutoff]

        if not recent:
            return {
                "window_seconds": self.window,
                "total_requests": 0,
                "allow_count": 0,
                "deny_count": 0,
                "deny_by_stage": {},
                "latency_percentiles": {},
                "requests_per_second": 0,
                "timestamp": now,
            }

        stage_keys = [
            "total_ms", "killswitch_ms", "constraint_ms",
            "policy_ms", "spend_ms", "downstream_ms", "governance_overhead_ms",
            "proxy_overhead_ms",
        ]

        latencies: dict[str, list[float]] = {k: [] for k in stage_keys}
        for e in recent:
            lat = e.get("latency", {})
            for k in stage_keys:
                if k == "proxy_overhead_ms":
                    tot = lat.get("total_ms")
                    down = lat.get("downstream_ms")
                    if tot is not None and down is not None:
                        latencies[k].append(max(float(tot) - float(down), 0.0))
                    continue
                v = lat.get(k)
                if v is not None:
                    latencies[k].append(v)

        deny_stages = Counter(
            e.get("deny_stage", "unknown")
            for e in recent if e.get("decision") == "deny"
        )

        percentiles = {}
        for stage, vals in latencies.items():
            if vals:
                percentiles[stage] = {
                    "p50": _percentile(vals, 50),
                    "p95": _percentile(vals, 95),
                    "p99": _percentile(vals, 99),
                    "avg": mean(vals),
                    "max": max(vals),
                    "min": min(vals),
                }
            else:
                percentiles[stage] = {"p50": 0, "p95": 0, "p99": 0, "avg": 0, "max": 0, "min": 0}

        elapsed = min(self.window, now - recent[0].get("_received_at", now)) if recent else self.window

        return {
            "window_seconds": self.window,
            "total_requests": len(recent),
            "allow_count": sum(1 for e in recent if e.get("decision") == "allow"),
            "deny_count": sum(1 for e in recent if e.get("decision") == "deny"),
            "deny_by_stage": dict(deny_stages),
            "latency_percentiles": percentiles,
            "requests_per_second": len(recent) / max(elapsed, 1),
            "timestamp": now,
        }


def format_activity_event(event: dict[str, Any]) -> dict[str, Any]:
    """Format gateway event into the typed ActivityEvent structure expected by the frontend."""
    ts = event.get("timestamp") or datetime.now(timezone.utc).isoformat()
    lat = event.get("latency", {}) if isinstance(event.get("latency"), dict) else {}
    tot_ms = float(lat.get("total_ms", 0.0) or event.get("total_latency_ms", 0.0) or 0.0)
    gov_ms = float(lat.get("governance_overhead_ms", 0.0) or event.get("governance_overhead_ms", 0.0) or 0.0)
    action_val = event.get("action") or event.get("tool", "")
    agent_id_val = event.get("agent_id", "")
    class_id_val = event.get("agent_class_id", "")

    return {
        "id": str(event.get("id") or f"act_{uuid.uuid4().hex[:12]}"),
        "timestamp": ts,
        "agent_id": agent_id_val,
        "agentId": agent_id_val,
        "agent_class_id": class_id_val,
        "agentClass": class_id_val,
        "action": action_val,
        "tool": action_val,
        "decision": event.get("decision", "allow"),
        "deny_stage": event.get("deny_stage", ""),
        "denyStage": event.get("deny_stage", ""),
        "deny_rule": event.get("deny_rule", ""),
        "deny_ref": event.get("deny_ref", ""),
        "reason": event.get("reason", ""),
        "params": event.get("params") if isinstance(event.get("params"), dict) else {},
        "response_data": event.get("response_data"),
        "responseData": event.get("response_data"),
        "total_latency_ms": tot_ms,
        "latencyMs": tot_ms,
        "governance_overhead_ms": gov_ms,
        "bank_connection_id": event.get("bank_connection_id", ""),
        "bankConnectionId": event.get("bank_connection_id", ""),
    }


def format_alert_item(event: dict[str, Any]) -> dict[str, Any]:
    """Format critical event into the typed AlertItem structure expected by frontend CommandCenterView."""
    ts = event.get("timestamp") or datetime.now(timezone.utc).isoformat()
    ev_type = event.get("type", "")
    deny_stage = event.get("deny_stage", "")
    agent_id = event.get("agent_id", "")
    agent_class = event.get("agent_class_id", "")
    tool = event.get("tool") or event.get("action", "")
    reason = event.get("reason", "")

    if ev_type in ("halt_fleet", "resume_fleet"):
        category = "emergency_stop"
        severity = "critical" if ev_type == "halt_fleet" else "info"
        title = "Fleet Emergency Stop" if ev_type == "halt_fleet" else "Fleet Resumed"
        detail = reason or ("Fleet halted by operator" if ev_type == "halt_fleet" else "Fleet resumed by operator")
        source = "fleet"
    elif ev_type in ("kill_agent", "kill_class", "revive_agent", "revive_class"):
        category = "revocation"
        is_kill = "kill" in ev_type
        severity = "critical" if is_kill else "info"
        target = agent_id or agent_class or "entity"
        title = f"{'Revocation' if is_kill else 'Reactivation'}: {target}"
        detail = reason or f"{target} {'stopped' if is_kill else 'revived'} by operator"
        source = agent_id or agent_class or "operator"
    elif deny_stage == "spend":
        category = "cap_breach"
        severity = "warning"
        title = f"Spend Cap Exceeded: {tool or agent_id}"
        detail = reason or f"Tool {tool} exceeded configured spend cap"
        source = agent_id or "gateway:spend"
    elif deny_stage == "killswitch":
        category = "revocation"
        severity = "critical"
        title = f"Kill Switch Denied: {agent_id or 'Agent'}"
        detail = reason or f"Request denied because {agent_id or 'agent'} is in revoked state"
        source = agent_id or "gateway:killswitch"
    else:
        category = "policy_change"
        severity = "warning"
        title = f"Governance Violation: {tool or ev_type or 'Alert'}"
        detail = reason or f"Denied at stage {deny_stage}"
        source = agent_id or agent_class or "gateway"

    return {
        "id": str(event.get("id") or f"alt_{uuid.uuid4().hex[:12]}"),
        "timestamp": ts,
        "severity": severity,
        "category": category,
        "title": title,
        "detail": detail,
        "source": source,
        "agent_id": agent_id,
        "agentId": agent_id,
        "action": tool,
        "tool": tool,
        "deny_stage": deny_stage,
        "reason": reason,
    }


class EventProcessor:
    """Subscribes to Redis pub/sub 'gateway:events' and fans out to WebSocket channels."""

    def __init__(self, redis: aioredis.Redis):
        self.redis = redis
        self.metrics_buffer = MetricsBuffer()
        self._running = False
        self._tasks: list[asyncio.Task] = []
        # Throttle heartbeat writes: agent_id -> last heartbeat epoch. Avoids a
        # DB write per event under high throughput.
        self._last_heartbeat: dict[str, float] = {}
        self._heartbeat_interval = 15.0  # seconds
        # Instance owner cache for owner-scoped activity delivery: agent_id -> (owner, probed_at)
        self._owner_cache: dict[str, tuple[str | None, float]] = {}
        self._owner_cache_ttl = 60.0  # seconds

    async def start(self):
        self._running = True
        self._tasks = [
            asyncio.create_task(self._subscribe_loop()),
            asyncio.create_task(self._metrics_push_loop()),
        ]
        logger.info("EventProcessor started")

    async def stop(self):
        """Signal shutdown AND cancel the worker tasks.

        Flipping _running alone is not enough: _subscribe_loop blocks inside
        pubsub.listen() and won't observe the flag until the next message
        arrives, so shutdown could hang or leak the pub/sub connection. Cancel
        the tasks and await them so the loop exits promptly and cleanly."""
        self._running = False
        for t in self._tasks:
            t.cancel()
        if self._tasks:
            await asyncio.gather(*self._tasks, return_exceptions=True)
        self._tasks = []

    async def _subscribe_loop(self):
        while self._running:
            pubsub = self.redis.pubsub()
            try:
                await pubsub.subscribe("gateway:events")
                async for message in pubsub.listen():
                    if not self._running:
                        break
                    if message["type"] != "message":
                        continue

                    try:
                        event = json.loads(message["data"])
                    except (json.JSONDecodeError, TypeError):
                        continue

                    try:
                        # 1. Deliver to the owning user's activity feed only — the
                        # activity stream is a personal debug console, formatted with typed fields.
                        owner = await self._agent_owner(event.get("agent_id"))
                        if owner:
                            act_payload = format_activity_event(event)
                            await ws_manager.send_to_users("activity", act_payload, [owner])

                        # 2. Accumulate metrics — only decision events count as
                        # "requests" in the latency buffer.
                        if event.get("type", "decision") == "decision":
                            self.metrics_buffer.add(event)

                        # 2b. Record agent liveness (heartbeat) so last_seen reflects real
                        # activity, not just the last config edit. Throttled per agent.
                        await self._record_heartbeat(event)

                        # 3. Critical alerts — formatted with typed AlertItem fields for frontend
                        if self._is_critical(event):
                            alert_payload = format_alert_item(event)
                            await ws_manager.broadcast("alerts", alert_payload)

                        # 4. Fleet status changes
                        event_type = event.get("type", "")
                        if event_type in (
                            "kill_agent", "kill_class", "halt_fleet",
                            "revive_agent", "revive_class", "resume_fleet",
                            "session_start", "session_end",
                        ):
                            await ws_manager.broadcast("fleet", event)
                    except Exception as ex:
                        logger.exception("Error processing pubsub event: %s", ex)

            except asyncio.CancelledError:
                break
            except Exception as ex:
                if not self._running:
                    break
                logger.warning("Redis pub/sub subscription error; reconnecting cleanly: %s", ex)
                await asyncio.sleep(1.0)
            finally:
                try:
                    await pubsub.unsubscribe("gateway:events")
                    await pubsub.close()
                except Exception:
                    pass

    async def _agent_owner(self, agent_id: str | None) -> str | None:
        """Resolve the user who registered an agent (short-TTL cache)."""
        if not agent_id:
            return None
        now = time.monotonic()
        cached = self._owner_cache.get(agent_id)
        if cached and now - cached[1] < self._owner_cache_ttl:
            return cached[0]
        try:
            pool = get_pool()
            async with pool.acquire() as conn:
                owner = await conn.fetchval(
                    "SELECT created_by FROM agent_instances WHERE id = $1", agent_id
                )
        except Exception:
            logger.exception("Owner lookup failed for agent %s", agent_id)
            return None
        self._owner_cache[agent_id] = (owner, now)
        return owner

    async def _record_heartbeat(self, event: dict):
        """Touch agent_instances.updated_at on decision events so last_seen tracks
        real agent activity. Throttled to one write per agent per interval."""
        if event.get("type") != "decision":
            return
        agent_id = event.get("agent_id")
        if not agent_id:
            return
        now = time.time()
        if now - self._last_heartbeat.get(agent_id, 0) < self._heartbeat_interval:
            return
        self._last_heartbeat[agent_id] = now
        try:
            from app.database import get_pool
            pool = get_pool()
            async with pool.acquire() as conn:
                await conn.execute(
                    "UPDATE agent_instances SET updated_at = NOW() WHERE id = $1",
                    agent_id,
                )
        except Exception as e:
            logger.debug("heartbeat update failed for %s: %s", agent_id, e)

    async def _metrics_push_loop(self):
        """Push aggregated metrics snapshot to /ws/metrics clients every 2 seconds."""
        while self._running:
            await asyncio.sleep(2)
            snapshot = self.metrics_buffer.snapshot()
            await ws_manager.broadcast("metrics", snapshot)

    @staticmethod
    def _is_critical(event: dict) -> bool:
        if event.get("decision") == "deny" and event.get("deny_stage") in ("killswitch", "spend"):
            return True
        if event.get("type") in ("halt_fleet", "kill_agent", "kill_class"):
            return True
        return False


event_processor: EventProcessor | None = None


async def init_event_processor(redis: aioredis.Redis):
    global event_processor
    event_processor = EventProcessor(redis)
    await event_processor.start()


async def stop_event_processor():
    global event_processor
    if event_processor:
        await event_processor.stop()
        event_processor = None
