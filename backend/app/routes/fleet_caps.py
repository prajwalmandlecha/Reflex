"""Global Fleet Caps routes (/api/v1/fleet-caps).

Fleet-scoped spend caps and default visual rules are platform-wide governance
controls (single source of truth), NOT a per-class setting. They live in the
global `fleet_caps` table and policies table (scope='global'), and are injected
into every agent's effective_constraints as shared_caps with scope "fleet"
(see config_propagation.cache_agent_instance). The gateway then enforces them
with a single shared Redis counter per tool+param across the whole fleet.

Only Platform Administrators may read/write these caps and rules.
"""

import json
import logging
from typing import Any
from fastapi import APIRouter, Depends, HTTPException, status
from app.auth import log_system_action, require_permission
from app.database import get_pool
from app.services.config_propagation import cache_active_policies, cache_agent_instance, publish_config_update
from app.services.constraint_validation import validate_fleet_caps, validate_fleet_rate_limits
from app.services.guardrails import create_snapshot
from app.services.policy_engine import visual_rules_to_rego

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/fleet-caps", tags=["Fleet Caps"])


def _expand_rules(rules: list[dict[str, Any]] | None) -> list[dict[str, Any]]:
    expanded = []
    for r in rules or []:
        if not isinstance(r, dict):
            continue
        actions = r.get("actions") or ([r.get("action")] if r.get("action") else ["*"])
        for act in actions:
            cr = dict(r)
            cr["action"] = act
            cr.pop("actions", None)
            expanded.append(cr)
    return expanded


async def _load_fleet_caps(conn) -> dict:
    row = await conn.fetchrow("SELECT caps FROM fleet_caps WHERE id = 1")
    if not row:
        return {}
    raw = row["caps"]
    return json.loads(raw) if isinstance(raw, str) else (raw or {})


async def _load_fleet_rate_limits(conn) -> dict:
    row = await conn.fetchrow("SELECT rate_limits FROM fleet_caps WHERE id = 1")
    if not row:
        return {}
    raw = row["rate_limits"]
    return json.loads(raw) if isinstance(raw, str) else (raw or {})


async def _load_fleet_rules(conn) -> list[dict]:
    row = await conn.fetchrow("SELECT fleet_rules FROM fleet_caps WHERE id = 1")
    if row and row["fleet_rules"] is not None:
        raw = row["fleet_rules"]
        return json.loads(raw) if isinstance(raw, str) else (raw or [])
    pol_row = await conn.fetchrow(
        "SELECT visual_rules FROM policies WHERE scope = 'global' AND name = 'global_guardrail' AND status = 'active'"
    )
    if pol_row and pol_row["visual_rules"] is not None:
        raw = pol_row["visual_rules"]
        return json.loads(raw) if isinstance(raw, str) else (raw or [])
    return []


async def _repropagate_all_instances(pool) -> None:
    """Re-cache every agent instance so the new fleet caps reach the gateway."""
    async with pool.acquire() as conn:
        rows = await conn.fetch("SELECT id FROM agent_instances")
    for r in rows:
        await cache_agent_instance(r["id"])


@router.get("")
async def get_fleet_caps(current_user: dict = Depends(require_permission("settings:read"))):
    pool = get_pool()
    async with pool.acquire() as conn:
        caps = await _load_fleet_caps(conn)
        rate_limits = await _load_fleet_rate_limits(conn)
        fleet_rules = await _load_fleet_rules(conn)
    return {"caps": caps, "rate_limits": rate_limits, "fleet_rules": fleet_rules}


@router.put("")
async def update_fleet_caps(
    payload: dict,
    current_user: dict = Depends(require_permission("settings:update")),
):
    caps = payload.get("caps", {})
    rate_limits = payload.get("rate_limits", {})
    fleet_rules = payload.get("fleet_rules")
    if fleet_rules is None:
        fleet_rules = payload.get("rules", [])
    if not isinstance(fleet_rules, list):
        fleet_rules = []

    limits = payload.get("limits") or {}

    errors = await validate_fleet_caps(caps)
    errors += await validate_fleet_rate_limits(rate_limits)
    if errors:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={"errors": errors},
        )

    pool = get_pool()
    async with pool.acquire() as conn:
        await conn.execute(
            """
            INSERT INTO fleet_caps (id, caps, rate_limits, fleet_rules, updated_by, updated_at)
            VALUES (1, $1, $2, $3, $4, NOW())
            ON CONFLICT (id) DO UPDATE SET
                caps = EXCLUDED.caps,
                rate_limits = EXCLUDED.rate_limits,
                fleet_rules = EXCLUDED.fleet_rules,
                updated_by = EXCLUDED.updated_by,
                updated_at = NOW()
            """,
            json.dumps(caps),
            json.dumps(rate_limits),
            json.dumps(fleet_rules),
            current_user.get("username") or current_user.get("email") or current_user.get("role") or "admin",
        )

        # Compile fleet rules and limits into policies (scope='global')
        expanded_rules = _expand_rules(fleet_rules)
        rego_source = visual_rules_to_rego(
            expanded_rules, target_id=None, scope="global", limits=limits
        )

        await conn.execute(
            """
            INSERT INTO policies (name, scope, target_id, type, version, rego_source, visual_rules, groups, status)
            VALUES ('global_guardrail', 'global', NULL, 'visual', 1, $1, $2, '{}'::jsonb, 'active')
            ON CONFLICT (name, scope, COALESCE(target_id, '__global__')) DO UPDATE SET
                type = EXCLUDED.type,
                version = policies.version + 1,
                rego_source = EXCLUDED.rego_source,
                visual_rules = EXCLUDED.visual_rules,
                status = EXCLUDED.status,
                updated_at = NOW()
            """,
            rego_source,
            json.dumps(expanded_rules),
        )

    await log_system_action(
        current_user,
        "fleet_caps.update",
        target_id="1",
        details={"caps": caps, "rate_limits": rate_limits, "fleet_rules": fleet_rules},
    )

    # Push the new caps and policies to every agent so the gateway enforces them immediately.
    await _repropagate_all_instances(pool)
    await cache_active_policies()
    await publish_config_update("fleet_caps", "1")
    await publish_config_update("policy", "global")

    # Snapshot in guardrail_versions
    try:
        await create_snapshot(
            "global",
            target_id=None,
            changed_by=current_user.get("email") or current_user.get("username") or "admin",
            change_summary="Updated fleet defaults (caps, rate limits, rules)",
        )
    except Exception as e:
        logger.warning("Failed to create guardrail snapshot for fleet defaults: %s", e)

    return {"caps": caps, "rate_limits": rate_limits, "fleet_rules": fleet_rules}
