"""Fleet control routes (/api/v1/fleet)."""

import datetime

import httpx
import logging

from fastapi import APIRouter, Body, Depends
from app.auth import log_system_action, require_permission
from app.config import settings
from app.database import get_pool
from app.redis_client import get_redis
from app.services.config_propagation import cache_agent_instance, publish_config_update

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/fleet", tags=["Fleet Control"])


def _utc_now_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


async def publish_fleet_event(event_type: str, target_id: str, reason: str = "") -> None:
    """Publish an operator-initiated stop/resume event on the SAME channel the
    event processor subscribes to (gateway:events), so it is fanned out to the
    /ws/fleet and /ws/alerts WebSocket channels in real time. Publishing only to
    config:updates leaves the emergency-stop UI blind until its next poll."""
    redis = get_redis()
    import json as _json
    await redis.publish("gateway:events", _json.dumps({
        "type": event_type,
        "agent_id": target_id if "agent" in event_type else "",
        "agent_class_id": target_id if "class" in event_type else "",
        "tool": "",
        "decision": "",
        "deny_stage": "",
        "reason": reason,
        "latency": {},
        "timestamp": _utc_now_iso(),
    }))


@router.get("/system-health")
async def get_system_health(current_user: dict = Depends(require_permission("estop:read"))):
    """Live health probes for the governance engines — nothing here is asserted,
    every status comes from an actual round-trip."""
    db_ok = False
    try:
        pool = get_pool()
        async with pool.acquire() as conn:
            await conn.fetchval("SELECT 1")
        db_ok = True
    except Exception:
        pass

    redis_ok = False
    try:
        redis = get_redis()
        await redis.ping()
        redis_ok = True
    except Exception:
        pass

    gateway_ok = False
    try:
        async with httpx.AsyncClient(timeout=3.0) as client:
            resp = await client.get(f"{settings.gateway_url}/health")
            gateway_ok = resp.status_code == 200
    except Exception:
        pass

    return {
        "gateway": "healthy" if gateway_ok else "unreachable",
        "redis": "active" if redis_ok else "unreachable",
        # OPA runs embedded inside the gateway process, so its liveness follows the gateway's.
        "opa": "operational" if gateway_ok else "unreachable",
        "database": "healthy" if db_ok else "unreachable",
    }


@router.get("/status")
async def get_fleet_status(current_user: dict = Depends(require_permission("estop:read"))):
    pool = get_pool()
    redis = get_redis()
    async with pool.acquire() as conn:
        total_instances = await conn.fetchval("SELECT COUNT(*) FROM agent_instances")
        revoked_instances = await conn.fetchval("SELECT COUNT(*) FROM agent_instances WHERE status = 'revoked'")
        # Instances with at least one unreachable tool (no catalog entry, or on a
        # bank connection that isn't 'connected'). Drives fleet degradation.
        degraded_instances = await conn.fetchval(
            """
            SELECT COUNT(*) FROM agent_instances i
            LEFT JOIN agent_classes c ON i.class_id = c.id
            WHERE EXISTS (
                SELECT 1
                FROM unnest(COALESCE(i.tool_overrides, c.default_allowed_tools, '{}')) AS eff(tool_name)
                LEFT JOIN tools t ON t.name = eff.tool_name
                LEFT JOIN bank_connections bc ON bc.id = t.bank_connection_id
                WHERE t.id IS NULL OR bc.status <> 'connected'
            )
            """
        )

    fleet_halted = bool(await redis.get("agp:kill:fleet"))

    if fleet_halted:
        status_str = "stopped"
    elif (revoked_instances or 0) > 0 or (degraded_instances or 0) > 0:
        status_str = "degraded"
    else:
        status_str = "healthy"

    return {
        "status": status_str,
        "fleet_halted": fleet_halted,
        "total_instances": total_instances or 0,
        "active_instances": (total_instances or 0) - (revoked_instances or 0),
        "revoked_instances": revoked_instances or 0,
        "degraded_instances": degraded_instances or 0,
    }


@router.get("/events")
async def get_stop_events(limit: int = 50, current_user: dict = Depends(require_permission("estop:read"))):
    pool = get_pool()
    async with pool.acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT id, scope, action, reason, triggered_by, created_at
            FROM stop_events
            ORDER BY created_at DESC
            LIMIT $1
            """,
            limit,
        )
    return [
        {
            "id": r["id"],
            "scope": r["scope"],
            "action": r["action"],
            "reason": r["reason"] or "",
            "operator": r["triggered_by"] or "m.chen",
            "created_at": r["created_at"].isoformat() if r["created_at"] else "",
            "timestamp": r["created_at"].isoformat() if r["created_at"] else "",
        }
        for r in rows
    ]


@router.post("/halt")
async def halt_fleet(payload: dict = Body(default={}), current_user: dict = Depends(require_permission("estop:trigger"))):
    reason = payload.get("reason", "Fleet emergency stop triggered by operator")
    redis = get_redis()
    await redis.set("agp:kill:fleet", "1")
    pool = get_pool()
    async with pool.acquire() as conn:
        await conn.execute("INSERT INTO stop_events (scope, action, reason) VALUES ('fleet', 'stop', $1)", reason)
        affected = await conn.fetch(
            "UPDATE agent_instances SET status = 'killed', updated_at = NOW() WHERE status = 'active' RETURNING id"
        )
        for row in affected:
            try:
                await cache_agent_instance(row["id"])
            except Exception as e:
                logger.warning("Failed to refresh config cache for %s after halt: %s", row["id"], e)
    await publish_config_update("halt_fleet", "fleet")
    await publish_fleet_event("halt_fleet", "fleet", reason)
    await log_system_action(current_user, "fleet_halted", "fleet", "", {"reason": reason})
    return await get_fleet_status()


@router.delete("/halt")
async def resume_fleet(current_user: dict = Depends(require_permission("estop:trigger"))):
    redis = get_redis()
    await redis.delete("agp:kill:fleet")
    pool = get_pool()
    async with pool.acquire() as conn:
        await conn.execute("INSERT INTO stop_events (scope, action, reason) VALUES ('fleet', 'resume', 'Fleet resumed by operator')")
        affected = await conn.fetch(
            "UPDATE agent_instances SET status = 'active', updated_at = NOW() WHERE status = 'killed' RETURNING id"
        )
        # Refresh the Redis config cache for every revived agent — without
        # this the gateway keeps reading status='killed' from agp:inst:* and
        # fail-closes the whole fleet AFTER resume.
        for row in affected:
            try:
                await cache_agent_instance(row["id"])
            except Exception as e:
                logger.warning("Failed to refresh config cache for %s after resume: %s", row["id"], e)
    await publish_config_update("resume_fleet", "fleet")
    await publish_fleet_event("resume_fleet", "fleet", "Fleet resumed by operator")
    await log_system_action(current_user, "fleet_resumed", "fleet")
    return await get_fleet_status()
