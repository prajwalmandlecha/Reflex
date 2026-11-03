"""Agent Classes routes (/api/v1/classes)."""

import json
import logging
from fastapi import APIRouter, Depends, HTTPException, status
from app.auth import get_current_user, log_system_action, require_permission
from app.database import get_pool
from app.models.agent_class import AgentClassCreate, AgentClassResponse, AgentClassUpdate
from app.models.guardrail import GuardrailManifest
from app.redis_client import get_redis
from app.services.config_propagation import cache_agent_class, publish_config_update
from app.routes.fleet import publish_fleet_event
from app.services.constraint_validation import validate_class_config
from app.services.guardrails import assemble_manifest, create_snapshot
from app.slugify import slugify

logger = logging.getLogger(__name__)


router = APIRouter(prefix="/api/v1/classes", tags=["Agent Classes"])


@router.get("", response_model=list[AgentClassResponse])
async def list_agent_classes(current_user: dict = Depends(get_current_user)):
    pool = get_pool()
    async with pool.acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT c.id, c.name, c.description, c.default_allowed_tools, c.default_constraints,
                   c.default_caps, c.status, c.created_at, c.updated_at,
                   COUNT(i.id)::int AS instance_count,
                   COALESCE(down.unreachable_tools, '{}') AS unreachable_tools
            FROM agent_classes c
            LEFT JOIN agent_instances i ON c.id = i.class_id
            -- Derived health: each default tool is unreachable when it has no catalog
            -- entry (bank never discovered) or sits on a non-'connected' connection.
            LEFT JOIN LATERAL (
                SELECT ARRAY_AGG(eff.tool_name ORDER BY eff.tool_name) AS unreachable_tools
                FROM unnest(COALESCE(c.default_allowed_tools, '{}')) AS eff(tool_name)
                LEFT JOIN tools t ON t.name = eff.tool_name
                LEFT JOIN bank_connections bc ON bc.id = t.bank_connection_id
                WHERE t.id IS NULL OR bc.status <> 'connected'
            ) down ON true
            GROUP BY c.id, down.unreachable_tools
            ORDER BY c.name ASC
            """
        )

    res = []
    for r in rows:
        constraints = json.loads(r["default_constraints"]) if isinstance(r["default_constraints"], str) else (r["default_constraints"] or {})
        caps = json.loads(r["default_caps"]) if isinstance(r["default_caps"], str) else (r["default_caps"] or {})
        res.append(AgentClassResponse(
            id=r["id"],
            name=r["name"],
            description=r["description"] or "",
            default_allowed_tools=r["default_allowed_tools"] or [],
            default_constraints=constraints,
            default_caps=caps,
            status=r["status"] or "active",
            created_at=r["created_at"],
            updated_at=r["updated_at"],
            instance_count=r["instance_count"],
            unreachable_tools=list(r["unreachable_tools"] or []),
        ))
    return res


@router.post("", response_model=AgentClassResponse, status_code=status.HTTP_201_CREATED)
async def create_agent_class(cls: AgentClassCreate, current_user: dict = Depends(require_permission("classes:create"))):
    validation_errors = await validate_class_config(cls.default_allowed_tools, cls.default_constraints)
    if validation_errors:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail={"message": "Invalid constraint configuration", "errors": validation_errors},
        )
    # Derive a stable, URL-safe id from the display name when the client didn't
    # supply one explicitly.
    class_id = cls.id or slugify(cls.name, fallback="class")
    pool = get_pool()
    async with pool.acquire() as conn:
        try:
            row = await conn.fetchrow(
                """
                INSERT INTO agent_classes (id, name, description, default_allowed_tools, default_constraints, default_caps, status)
                VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7)
                ON CONFLICT (id) DO UPDATE SET
                    name = EXCLUDED.name,
                    description = EXCLUDED.description,
                    default_allowed_tools = EXCLUDED.default_allowed_tools,
                    default_constraints = EXCLUDED.default_constraints,
                    default_caps = EXCLUDED.default_caps,
                    status = EXCLUDED.status,
                    updated_at = NOW()
                RETURNING id, name, description, default_allowed_tools, default_constraints, default_caps, status, created_at, updated_at
                """,
                class_id, cls.name, cls.description, cls.default_allowed_tools,
                json.dumps(cls.default_constraints), json.dumps(cls.default_caps), cls.status,
            )
        except Exception as e:
            if "idx_agent_classes_name" in str(e) or "duplicate key" in str(e):
                raise HTTPException(status_code=409, detail=f"Agent class name '{cls.name}' already exists")
            raise

    await cache_agent_class(class_id)
    await publish_config_update("class", class_id)
    await log_system_action(current_user, "class_created", class_id, cls.name)

    try:
        await create_snapshot(
            "class",
            class_id,
            changed_by=current_user.get("email", "operator"),
            change_summary=f"Created agent class '{cls.name}'",
        )
    except Exception as e:
        logger.warning("Failed to create initial guardrail snapshot for class %s: %s", class_id, e)

    constraints = json.loads(row["default_constraints"]) if isinstance(row["default_constraints"], str) else (row["default_constraints"] or {})
    caps = json.loads(row["default_caps"]) if isinstance(row["default_caps"], str) else (row["default_caps"] or {})
    return AgentClassResponse(
        id=row["id"], name=row["name"], description=row["description"] or "",
        default_allowed_tools=row["default_allowed_tools"] or [],
        default_constraints=constraints, default_caps=caps, status=row["status"],
        created_at=row["created_at"], updated_at=row["updated_at"], instance_count=0,
    )


@router.get("/{class_id}", response_model=AgentClassResponse)
async def get_agent_class(class_id: str, current_user: dict = Depends(get_current_user)):
    pool = get_pool()
    async with pool.acquire() as conn:
        row = await conn.fetchrow(
            """
            SELECT c.id, c.name, c.description, c.default_allowed_tools, c.default_constraints,
                   c.default_caps, c.status, c.created_at, c.updated_at,
                   COUNT(i.id)::int AS instance_count
            FROM agent_classes c
            LEFT JOIN agent_instances i ON c.id = i.class_id
            WHERE c.id = $1
            GROUP BY c.id
            """,
            class_id,
        )
        if not row:
            raise HTTPException(status_code=404, detail=f"Agent class '{class_id}' not found")

    constraints = json.loads(row["default_constraints"]) if isinstance(row["default_constraints"], str) else (row["default_constraints"] or {})
    caps = json.loads(row["default_caps"]) if isinstance(row["default_caps"], str) else (row["default_caps"] or {})
    return AgentClassResponse(
        id=row["id"], name=row["name"], description=row["description"] or "",
        default_allowed_tools=row["default_allowed_tools"] or [],
        default_constraints=constraints, default_caps=caps, status=row["status"],
        created_at=row["created_at"], updated_at=row["updated_at"], instance_count=row["instance_count"],
    )


@router.put("/{class_id}", response_model=AgentClassResponse)
async def update_agent_class(class_id: str, cls: AgentClassUpdate, current_user: dict = Depends(require_permission("classes:update"))):
    pool = get_pool()
    async with pool.acquire() as conn:
        row = await conn.fetchrow("SELECT * FROM agent_classes WHERE id = $1", class_id)
        if not row:
            raise HTTPException(status_code=404, detail=f"Agent class '{class_id}' not found")

        name = cls.name if cls.name is not None else row["name"]
        description = cls.description if cls.description is not None else row["description"]
        tools = cls.default_allowed_tools if cls.default_allowed_tools is not None else row["default_allowed_tools"]
        constraints = json.dumps(cls.default_constraints) if cls.default_constraints is not None else row["default_constraints"]
        caps = json.dumps(cls.default_caps) if cls.default_caps is not None else row["default_caps"]
        status_val = cls.status if cls.status is not None else row["status"]

        # Validate the effective constraints being written (whichever of the
        # incoming payload or the existing stored config applies).
        effective_constraints = (
            cls.default_constraints
            if cls.default_constraints is not None
            else (json.loads(row["default_constraints"]) if isinstance(row["default_constraints"], str) else (row["default_constraints"] or {}))
        )
        validation_errors = await validate_class_config(tools, effective_constraints)
        if validation_errors:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail={"message": "Invalid constraint configuration", "errors": validation_errors},
            )

        updated = await conn.fetchrow(
            """
            UPDATE agent_classes
            SET name = $1, description = $2, default_allowed_tools = $3,
                default_constraints = $4::jsonb, default_caps = $5::jsonb,
                status = $6, updated_at = NOW()
            WHERE id = $7
            RETURNING id, name, description, default_allowed_tools, default_constraints, default_caps, status, created_at, updated_at
            """,
            name, description, tools, constraints, caps, status_val, class_id,
        )

    await cache_agent_class(class_id)
    await publish_config_update("class", class_id)
    await log_system_action(current_user, "class_updated", class_id, name)

    try:
        await create_snapshot(
            "class",
            class_id,
            changed_by=current_user.get("email", "operator"),
            change_summary=f"Updated agent class '{name}'",
        )
    except Exception as e:
        logger.warning("Failed to create guardrail snapshot for class %s: %s", class_id, e)

    u_constraints = json.loads(updated["default_constraints"]) if isinstance(updated["default_constraints"], str) else (updated["default_constraints"] or {})
    u_caps = json.loads(updated["default_caps"]) if isinstance(updated["default_caps"], str) else (updated["default_caps"] or {})
    return AgentClassResponse(
        id=updated["id"], name=updated["name"], description=updated["description"] or "",
        default_allowed_tools=updated["default_allowed_tools"] or [],
        default_constraints=u_constraints, default_caps=u_caps, status=updated["status"],
        created_at=updated["created_at"], updated_at=updated["updated_at"], instance_count=0,
    )


@router.get("/{class_id}/guardrail", response_model=GuardrailManifest)
async def get_agent_class_guardrail(
    class_id: str,
    current_user: dict = Depends(get_current_user),
):
    """Return the current class configuration structured as a GuardrailManifest."""
    try:
        return await assemble_manifest("class", class_id)
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e))
    except Exception as e:
        logger.exception("Failed to assemble guardrail manifest for class %s: %s", class_id, e)
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=str(e))


@router.post("/{class_id}/revoke")
async def revoke_agent_class(class_id: str, current_user: dict = Depends(require_permission("classes:update"))):
    redis = get_redis()
    await redis.set(f"agp:kill:class:{class_id}", "1")
    pool = get_pool()
    async with pool.acquire() as conn:
        await conn.execute("INSERT INTO stop_events (scope, target_id, action, reason) VALUES ('class', $1, 'stop', 'Class stop triggered by operator')", class_id)
        await conn.execute("UPDATE agent_instances SET status = 'killed', updated_at = NOW() WHERE class_id = $1 AND status = 'active'", class_id)
    await publish_config_update("kill_class", class_id)
    await publish_fleet_event("kill_class", class_id, "Class stop triggered by operator")
    await log_system_action(current_user, "class_revoked", class_id)
    return {"status": "revoked", "class_id": class_id}


@router.delete("/{class_id}/revoke")
async def revive_agent_class(class_id: str, current_user: dict = Depends(require_permission("classes:update"))):
    redis = get_redis()
    await redis.delete(f"agp:kill:class:{class_id}")
    pool = get_pool()
    async with pool.acquire() as conn:
        await conn.execute("INSERT INTO stop_events (scope, target_id, action, reason) VALUES ('class', $1, 'resume', 'Class resumed by operator')", class_id)
        await conn.execute("UPDATE agent_instances SET status = 'active', updated_at = NOW() WHERE class_id = $1 AND status = 'killed'", class_id)
    await publish_config_update("revive_class", class_id)
    await publish_fleet_event("revive_class", class_id, "Class resumed by operator")
    await log_system_action(current_user, "class_revived", class_id)
    return {"status": "active", "class_id": class_id}


@router.delete("/{class_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_agent_class(class_id: str, current_user: dict = Depends(require_permission("classes:delete"))):
    pool = get_pool()
    async with pool.acquire() as conn:
        res = await conn.execute("DELETE FROM agent_classes WHERE id = $1", class_id)
        if res == "DELETE 0":
            raise HTTPException(status_code=404, detail=f"Agent class '{class_id}' not found")
    redis = get_redis()
    await redis.delete(f"agp:class:{class_id}")
    await redis.delete(f"agp:kill:class:{class_id}")
    await publish_config_update("class", class_id)
    await log_system_action(current_user, "class_deleted", class_id)
    return None
