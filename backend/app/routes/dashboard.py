"""Dashboard summary and activity feed routes (/api/v1/dashboard)."""

import json
from fastapi import APIRouter, Depends, HTTPException
from app.auth import get_current_user
from app.database import get_pool
from app.event_processor import event_processor
from app.services.spend_readout import build_spend_summary

router = APIRouter(prefix="/api/v1/dashboard", tags=["Dashboard"])


@router.get("/summary")
async def get_dashboard_summary(_user: dict = Depends(get_current_user)):
    pool = get_pool()
    async with pool.acquire() as conn:
        total_agents = await conn.fetchval("SELECT COUNT(*) FROM agent_instances")
        active_agents = await conn.fetchval("SELECT COUNT(*) FROM agent_instances WHERE status = 'active'")
        revoked_agents = await conn.fetchval("SELECT COUNT(*) FROM agent_instances WHERE status = 'revoked'")

        total_classes = await conn.fetchval("SELECT COUNT(*) FROM agent_classes")
        total_connections = await conn.fetchval("SELECT COUNT(*) FROM bank_connections")
        total_policies = await conn.fetchval("SELECT COUNT(*) FROM policies WHERE status = 'active'")

        # Denials in last hour
        denials_last_hour = await conn.fetchval(
            "SELECT COUNT(*) FROM audit_log WHERE decision = 'deny' AND ts >= NOW() - INTERVAL '1 hour'"
        )

    metrics_snap = {}
    try:
        if event_processor:
            metrics_snap = event_processor.metrics_buffer.snapshot()
    except Exception:
        metrics_snap = {}

    # LIVE spend from the gateway's Redis counters (0 with no traffic yet).
    spend_today_usd = 0.0
    try:
        spend = await build_spend_summary(pool)
        spend_today_usd = round(spend.get("total_cents", 0.0) / 100.0, 2)
    except Exception:
        # Spend readout must never break the summary; the panel handles absence.
        pass

    return {
        "agents": {
            "total": total_agents or 0,
            "active": active_agents or 0,
            "revoked": revoked_agents or 0,
        },
        "classes_count": total_classes or 0,
        "connections_count": total_connections or 0,
        "active_policies_count": total_policies or 0,
        "denials_last_hour": denials_last_hour or 0,
        "recent_metrics": metrics_snap,
        "spend_today_usd": spend_today_usd,
    }


@router.get("/activity")
async def get_recent_activity(limit: int = 50, _user: dict = Depends(get_current_user)):
    pool = get_pool()
    async with pool.acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT id, ts, agent_id, agent_class_id, action, params, response_data, decision, deny_stage, deny_rule, deny_ref, reason,
                   total_latency_ms, governance_overhead_ms, bank_connection_id
            FROM audit_log
            ORDER BY id DESC
            LIMIT $1
            """,
            limit,
        )

    res = []
    for r in rows:
        p = json.loads(r["params"]) if isinstance(r["params"], str) else (r["params"] or {})
        rd = r["response_data"]
        if isinstance(rd, str):
            try:
                rd = json.loads(rd)
            except (json.JSONDecodeError, TypeError):
                pass
        res.append({
            "id": str(r["id"]),
            "timestamp": r["ts"].isoformat(),
            "agent_id": r["agent_id"],
            "agentId": r["agent_id"],
            "agent_class_id": r["agent_class_id"],
            "deny_rule": r["deny_rule"] or "",
            "deny_ref": r["deny_ref"] or "",
            "agentClass": r["agent_class_id"],
            "action": r["action"],
            "tool": r["action"],
            "bank_connection_id": r["bank_connection_id"] or "",
            "bankConnectionId": r["bank_connection_id"] or "",
            "params": p,
            "response_data": rd,
            "responseData": rd,
            "decision": r["decision"],
            "deny_stage": r["deny_stage"] or "",
            "reason": r["reason"] or "",
            "total_latency_ms": r["total_latency_ms"] or 0.0,
            "latencyMs": r["total_latency_ms"] or 0.0,
            "governance_overhead_ms": r["governance_overhead_ms"] or 0.0,
        })
    return res



@router.get("/spend")
async def get_spend_summary(_user: dict = Depends(get_current_user)):
    """LIVE per-class spend aggregated from the gateway's Redis spend counters.

    Values are actuals in cents (denied calls never consume budget). Cap
    definitions live on the agent classes themselves — the UI overlays them.
    """
    pool = get_pool()
    try:
        return await build_spend_summary(pool)
    except Exception as exc:
        raise HTTPException(status_code=503, detail=f"Spend readout unavailable: {exc}")
