"""Internal API routes: called by Gateway on Redis cache miss."""

import json
from fastapi import APIRouter, Depends
from app.auth import require_internal_token
from app.database import get_pool
from app.services.config_propagation import (
    _record_field,
    cache_agent_instance,
    collect_required_fields,
    inject_class_caps,
    inject_fleet_caps,
    inject_fleet_rate_limits,
    load_fleet_caps,
    load_fleet_rate_limits,
    normalize_constraint_vocabulary,
)

router = APIRouter(prefix="/internal", tags=["Internal Gateway API"])


@router.get("/config/{agent_id}")
async def get_agent_internal_config(agent_id: str, _token: None = Depends(require_internal_token)):
    """Fallback endpoint: Go Gateway calls this if Redis cache misses."""
    pool = get_pool()
    async with pool.acquire() as conn:
        row = await conn.fetchrow(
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
            # Fail closed: an agent not registered in the DB must NOT be able
            # to act. Return a non-active status so the gateway denies it
            # (ServeHTTP blocks any status != "active"). Previously this
            # returned "active", letting an unknown agent fall through to
            # permissive OPA agent-kind rules.
            return {
                "id": agent_id,
                "class_id": "default",
                "status": "unknown",
                "effective_tools": [],
                "effective_constraints": {},
            }

        c_tools = row["default_allowed_tools"] or []
        i_tools = row["tool_overrides"]
        effective_tools = [t for t in i_tools if t in c_tools] if i_tools is not None else c_tools

        c_constraints = json.loads(row["default_constraints"]) if isinstance(row["default_constraints"], str) else (row["default_constraints"] or {})
        default_caps = _record_field(row, "default_caps", {})
        c_caps = json.loads(default_caps) if isinstance(default_caps, str) else (default_caps or {})
        i_constraints = json.loads(row["constraint_overrides"]) if isinstance(row["constraint_overrides"], str) else (row["constraint_overrides"] or {})
        effective_constraints = normalize_constraint_vocabulary({**c_constraints, **i_constraints})

        # Inject global fleet caps identically to cache_agent_instance so the
        # gateway enforces the same fleet-wide caps on the fallback path.
        fleet_caps = await load_fleet_caps(conn=conn)
        effective_constraints = inject_fleet_caps(effective_constraints, fleet_caps)

        # Inject global fleet rate limits identically to cache_agent_instance.
        fleet_rate_limits = await load_fleet_rate_limits(conn=conn)
        effective_constraints = inject_fleet_rate_limits(effective_constraints, fleet_rate_limits)

        # Propagate each tool's REQUIRED field list so the gateway can
        # distinguish required money fields (fail closed when missing) from
        # optional ones. Queried inside the pool context (conn is live here).
        tool_schemas = {}
        if effective_tools:
            tool_rows = await conn.fetch(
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

    # Populate Redis cache as side effect
    await cache_agent_instance(agent_id)

    return {
        "id": row["id"],
        "class_id": row["class_id"],
        "status": row["status"],
        "effective_tools": effective_tools,
        "effective_constraints": effective_constraints,
        "tool_schemas": tool_schemas,
    }
