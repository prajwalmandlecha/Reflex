"""Agent Instances routes (/api/v1/agents)."""

import json
import secrets
from fastapi import APIRouter, Depends, HTTPException, status
from app.auth import log_system_action, require_permission
from app.database import get_pool
from app.models.agent_instance import AgentInstanceCreate, AgentInstanceResponse, AgentInstanceUpdate
from app.redis_client import get_redis
from app.routes.fleet import publish_fleet_event
from app.routes.tokens import create_agent_jwt
from app.services.config_propagation import cache_agent_instance, publish_config_update
from app.services.constraint_validation import validate_class_config
from app.services.spend_readout import get_agent_spend_buckets, get_agents_daily_spend_dollars
from app.slugify import slugify

router = APIRouter(prefix="/api/v1/agents", tags=["Agent Instances"])


@router.get("", response_model=list[AgentInstanceResponse])
async def list_agent_instances(current_user: dict = Depends(require_permission("instances:read"))):
    pool = get_pool()
    redis = get_redis()
    fleet_halted = bool(await redis.get("agp:kill:fleet"))

    async with pool.acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT i.id, i.class_id, i.status, i.constraint_overrides, i.cap_overrides, i.tool_overrides,
                   i.created_at, i.updated_at, c.name AS class_name,
                   c.default_caps AS class_caps,
                   c.default_allowed_tools AS class_tools,
                   la.action AS last_action,
                   COALESCE(down.unreachable_tools, '{}') AS unreachable_tools
            FROM agent_instances i
            LEFT JOIN agent_classes c ON i.class_id = c.id
            LEFT JOIN LATERAL (
                SELECT a2.action
                FROM audit_log a2
                WHERE a2.agent_id = i.id
                ORDER BY a2.ts DESC
                LIMIT 1
            ) la ON true
            -- Derived health: each tool this agent may call (instance override wins,
            -- else class default) is UNREACHABLE when either
            --   (a) it has no catalog entry at all (its bank connection was never
            --       successfully discovered, so the gateway can't route it), or
            --   (b) its catalog entry sits on a connection that is not 'connected'.
            -- Empty array = fully reachable.
            LEFT JOIN LATERAL (
                SELECT ARRAY_AGG(eff.tool_name ORDER BY eff.tool_name) AS unreachable_tools
                FROM unnest(COALESCE(i.tool_overrides, c.default_allowed_tools, '{}')) AS eff(tool_name)
                LEFT JOIN tools t ON t.name = eff.tool_name
                LEFT JOIN bank_connections bc ON bc.id = t.bank_connection_id
                WHERE t.id IS NULL OR bc.status <> 'connected'
            ) down ON true
            ORDER BY i.id ASC
            """
        )

    try:
        spend_map = await get_agents_daily_spend_dollars([r["id"] for r in rows])
    except Exception:
        spend_map = {}

    res = []
    for r in rows:
        constraints = json.loads(r["constraint_overrides"]) if isinstance(r["constraint_overrides"], str) else (r["constraint_overrides"] or {})
        caps = json.loads(r["cap_overrides"]) if isinstance(r["cap_overrides"], str) else (r["cap_overrides"] or {})
        updated_dt = r["updated_at"] or r["created_at"]
        last_seen_val = updated_dt.isoformat() if updated_dt else ""

        # Effective daily cap: instance override wins, else class default.
        # Caps are stored in cents; the response model is in dollars.
        class_caps = json.loads(r["class_caps"]) if isinstance(r["class_caps"], str) else (r["class_caps"] or {})
        eff_caps = caps if caps else class_caps
        cap_today_dollars = 0.0
        daily = eff_caps.get("daily") if isinstance(eff_caps, dict) else None
        if isinstance(daily, dict):
            amt = daily.get("amount_cents")
            if isinstance(amt, (int, float)) and amt > 0:
                cap_today_dollars = amt / 100.0

        spend_today_dollars = spend_map.get(r["id"], 0.0)

        status_val = r["status"] or "active"
        if fleet_halted and status_val != "revoked":
            status_val = "killed"
        else:
            class_killed = bool(await redis.get(f"agp:kill:class:{r['class_id']}"))
            agent_killed = bool(await redis.get(f"agp:kill:agent:{r['id']}"))
            if (class_killed or agent_killed) and status_val == "active":
                status_val = "killed"

        unreachable = list(r["unreachable_tools"] or [])

        res.append(AgentInstanceResponse(
            id=r["id"],
            class_id=r["class_id"],
            status=status_val,
            constraint_overrides=constraints,
            cap_overrides=caps,
            tool_overrides=r["tool_overrides"],
            created_at=r["created_at"],
            updated_at=r["updated_at"],
            spend_today=spend_today_dollars,
            cap_today=cap_today_dollars,
            last_action=r["last_action"] or "",
            last_seen=last_seen_val,
            class_name=r["class_name"] or r["class_id"],
            degraded=len(unreachable) > 0,
            unreachable_tools=unreachable,
        ))
    return res


async def _validate_tool_overrides(conn, class_id: str, tool_overrides: list[str] | None):
    if not tool_overrides:
        return
    cls_row = await conn.fetchrow("SELECT default_allowed_tools FROM agent_classes WHERE id = $1", class_id)
    if not cls_row:
        return
    c_tools = set(cls_row["default_allowed_tools"] or [])
    disallowed = [t for t in tool_overrides if t not in c_tools]
    if disallowed:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={
                "message": f"Invalid tool overrides for class '{class_id}'. Instance tool overrides must be a subset of the assigned class allowed tools.",
                "disallowed_tools": disallowed,
                "class_allowed_tools": list(c_tools),
            },
        )


@router.post("", response_model=AgentInstanceResponse, status_code=status.HTTP_201_CREATED)
async def register_agent_instance(inst: AgentInstanceCreate, current_user: dict = Depends(require_permission("instances:create"))):
    pool = get_pool()
    async with pool.acquire() as conn:
        cls = await conn.fetchrow("SELECT id, name FROM agent_classes WHERE id = $1", inst.class_id)
        if not cls:
            raise HTTPException(status_code=400, detail=f"Agent class '{inst.class_id}' does not exist")

        await _validate_tool_overrides(conn, inst.class_id, inst.tool_overrides)
        if inst.constraint_overrides:
            validation_errors = await validate_class_config(inst.tool_overrides, inst.constraint_overrides)
            if validation_errors:
                raise HTTPException(
                    status_code=422,
                    detail={"message": "Invalid constraint overrides", "errors": validation_errors},
                )

        # Derive a stable id from the class slug + a short random suffix when the
        # client didn't supply one explicitly (instances have no display name).
        agent_id = inst.id or f"{slugify(cls['name'], fallback=inst.class_id)}-{secrets.token_hex(3)}"

        row = await conn.fetchrow(
            """
            INSERT INTO agent_instances (id, class_id, status, constraint_overrides, cap_overrides, tool_overrides, created_by)
            VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7)
            ON CONFLICT (id) DO UPDATE SET
                class_id = EXCLUDED.class_id,
                status = EXCLUDED.status,
                constraint_overrides = EXCLUDED.constraint_overrides,
                cap_overrides = EXCLUDED.cap_overrides,
                tool_overrides = EXCLUDED.tool_overrides,
                -- Ownership never transfers on re-registration; a legacy
                -- unowned instance is claimed by its first registrant.
                created_by = COALESCE(agent_instances.created_by, EXCLUDED.created_by),
                updated_at = NOW()
            RETURNING id, class_id, status, constraint_overrides, cap_overrides, tool_overrides, created_at, updated_at
            """,
            agent_id, inst.class_id, inst.status,
            json.dumps(inst.constraint_overrides), json.dumps(inst.cap_overrides), inst.tool_overrides,
            current_user["id"],
        )

    await cache_agent_instance(agent_id)
    await publish_config_update("instance", agent_id)
    await log_system_action(current_user, "agent_registered", agent_id, inst.class_id)

    # Mint signed JWT for the newly created agent instance
    token = create_agent_jwt(agent_id, agent_kind=inst.class_id)

    constraints = json.loads(row["constraint_overrides"]) if isinstance(row["constraint_overrides"], str) else (row["constraint_overrides"] or {})
    caps = json.loads(row["cap_overrides"]) if isinstance(row["cap_overrides"], str) else (row["cap_overrides"] or {})
    return AgentInstanceResponse(
        id=row["id"], class_id=row["class_id"], status=row["status"],
        constraint_overrides=constraints, cap_overrides=caps, tool_overrides=row["tool_overrides"],
        created_at=row["created_at"], updated_at=row["updated_at"], class_name=cls["name"],
        jwt_token=token,
    )


@router.get("/{agent_id}", response_model=AgentInstanceResponse)
async def get_agent_instance(agent_id: str, current_user: dict = Depends(require_permission("instances:read"))):
    pool = get_pool()
    async with pool.acquire() as conn:
        row = await conn.fetchrow(
            """
            SELECT i.id, i.class_id, i.status, i.constraint_overrides, i.cap_overrides, i.tool_overrides,
                   i.created_at, i.updated_at, c.name AS class_name
            FROM agent_instances i
            LEFT JOIN agent_classes c ON i.class_id = c.id
            WHERE i.id = $1
            """,
            agent_id,
        )
        if not row:
            raise HTTPException(status_code=404, detail=f"Agent instance '{agent_id}' not found")

    constraints = json.loads(row["constraint_overrides"]) if isinstance(row["constraint_overrides"], str) else (row["constraint_overrides"] or {})
    caps = json.loads(row["cap_overrides"]) if isinstance(row["cap_overrides"], str) else (row["cap_overrides"] or {})
    last_seen_val = (row["updated_at"] or row["created_at"]).isoformat() if (row["updated_at"] or row["created_at"]) else ""
    return AgentInstanceResponse(
        id=row["id"], class_id=row["class_id"], status=row["status"],
        constraint_overrides=constraints, cap_overrides=caps, tool_overrides=row["tool_overrides"],
        created_at=row["created_at"], updated_at=row["updated_at"], last_seen=last_seen_val,
        class_name=row["class_name"] or row["class_id"],
    )


@router.put("/{agent_id}", response_model=AgentInstanceResponse)
async def update_agent_instance(agent_id: str, inst: AgentInstanceUpdate, current_user: dict = Depends(require_permission("instances:update"))):
    pool = get_pool()
    async with pool.acquire() as conn:
        row = await conn.fetchrow("SELECT * FROM agent_instances WHERE id = $1", agent_id)
        if not row:
            raise HTTPException(status_code=404, detail=f"Agent instance '{agent_id}' not found")

        class_id = inst.class_id if inst.class_id is not None else row["class_id"]
        status_val = inst.status if inst.status is not None else row["status"]
        constraints = (
            json.dumps(inst.constraint_overrides or {})
            if "constraint_overrides" in inst.model_fields_set
            else row["constraint_overrides"]
        )
        caps = (
            json.dumps(inst.cap_overrides or {})
            if "cap_overrides" in inst.model_fields_set
            else row["cap_overrides"]
        )
        tools = (
            inst.tool_overrides
            if "tool_overrides" in inst.model_fields_set
            else row["tool_overrides"]
        )

        if tools is not None:
            await _validate_tool_overrides(conn, class_id, tools)
        if inst.constraint_overrides is not None:
            validation_errors = await validate_class_config(tools, inst.constraint_overrides)
            if validation_errors:
                raise HTTPException(
                    status_code=422,
                    detail={"message": "Invalid constraint overrides", "errors": validation_errors},
                )

        updated = await conn.fetchrow(
            """
            UPDATE agent_instances
            SET class_id = $1, status = $2, constraint_overrides = $3::jsonb,
                cap_overrides = $4::jsonb, tool_overrides = $5, updated_at = NOW()
            WHERE id = $6
            RETURNING id, class_id, status, constraint_overrides, cap_overrides, tool_overrides, created_at, updated_at
            """,
            class_id, status_val, constraints, caps, tools, agent_id,
        )

    await cache_agent_instance(agent_id)
    await publish_config_update("instance", agent_id)
    await log_system_action(current_user, "agent_updated", agent_id)

    u_constraints = json.loads(updated["constraint_overrides"]) if isinstance(updated["constraint_overrides"], str) else (updated["constraint_overrides"] or {})
    u_caps = json.loads(updated["cap_overrides"]) if isinstance(updated["cap_overrides"], str) else (updated["cap_overrides"] or {})
    return AgentInstanceResponse(
        id=updated["id"], class_id=updated["class_id"], status=updated["status"],
        constraint_overrides=u_constraints, cap_overrides=u_caps, tool_overrides=updated["tool_overrides"],
        created_at=updated["created_at"], updated_at=updated["updated_at"], class_name=class_id,
    )


@router.get("/{agent_id}/spend")
async def get_agent_spend(agent_id: str, current_user: dict = Depends(require_permission("instances:read"))):
    try:
        counters = await get_agent_spend_buckets(agent_id)
    except Exception:
        counters = {"hourly": 0.0, "today": 0.0, "monthly": 0.0}
    return {"agent_id": agent_id, "spend_counters": counters}


@router.post("/{agent_id}/revoke")
async def revoke_agent_instance(agent_id: str, current_user: dict = Depends(require_permission("instances:revoke"))):
    pool = get_pool()
    async with pool.acquire() as conn:
        await conn.execute("UPDATE agent_instances SET status = 'revoked', updated_at = NOW() WHERE id = $1", agent_id)

    redis = get_redis()
    await redis.set(f"agp:kill:agent:{agent_id}", "1")
    await cache_agent_instance(agent_id)
    await publish_config_update("kill_agent", agent_id)
    await publish_fleet_event("kill_agent", agent_id, "Agent stopped by operator")
    await log_system_action(current_user, "agent_revoked", agent_id)
    return {"status": "revoked", "agent_id": agent_id}


@router.delete("/{agent_id}/revoke")
async def revive_agent_instance(agent_id: str, current_user: dict = Depends(require_permission("instances:revive"))):
    """Revive a single agent instance.

    Only clears THIS agent's kill key and status. It must NOT touch the
    class-level kill switch or class status — reviving one agent should never
    silently un-kill the other agents in its class (G14). Class revival is a
    separate, explicit operation.
    """
    pool = get_pool()
    async with pool.acquire() as conn:
        await conn.execute("UPDATE agent_instances SET status = 'active', updated_at = NOW() WHERE id = $1", agent_id)

    redis = get_redis()
    await redis.delete(f"agp:kill:agent:{agent_id}")

    await cache_agent_instance(agent_id)
    await publish_config_update("revive_agent", agent_id)
    await publish_fleet_event("revive_agent", agent_id, "Agent revived by operator")
    await log_system_action(current_user, "agent_revived", agent_id)
    return {"status": "active", "agent_id": agent_id}


@router.delete("/{agent_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_agent_instance(agent_id: str, current_user: dict = Depends(require_permission("instances:revoke"))):
    pool = get_pool()
    async with pool.acquire() as conn:
        res = await conn.execute("DELETE FROM agent_instances WHERE id = $1", agent_id)
        if res == "DELETE 0":
            raise HTTPException(status_code=404, detail=f"Agent instance '{agent_id}' not found")
    redis = get_redis()
    await redis.delete(f"agp:inst:{agent_id}")
    await redis.delete(f"agp:kill:agent:{agent_id}")
    await publish_config_update("instance", agent_id)
    await log_system_action(current_user, "agent_deleted", agent_id)
    return None


