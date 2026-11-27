"""Guardrail routes (/api/v1/guardrails)."""

from __future__ import annotations

import json
import logging
from typing import Any

import yaml

from fastapi import APIRouter, Depends, HTTPException, Query, Response, status
from app.auth import ensure_global_scope_allowed, require_permission
from app.database import get_pool
from app.models.guardrail import (
    GuardrailDiffResponse,
    GuardrailImportRequest,
    GuardrailValidateRequest,
    GuardrailValidateResponse,
    GuardrailVersionResponse,
)
from app.services.guardrails import (
    export_fleet_document,
    import_fleet_document,
    assemble_manifest,
    diff_manifests,
    generate_guardrail_json_schema,
    get_version,
    list_versions,
    manifest_to_yaml,
    parse_manifest,
    restore_version,
    split_and_apply_manifest,
    validate_manifest,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/v1/guardrails", tags=["Guardrails"])


def _normalize_target(target_id: str | None) -> str | None:
    if not target_id or target_id in ("-", "__global__", "global", "none", "null"):
        return None
    return target_id.strip()


@router.get("/schema.json")
async def get_guardrail_json_schema(_user: dict = Depends(require_permission("policies:read"))):
    """Dynamically serve a JSON Schema Draft-07 for Guardrail manifests with live MCP tool names,
    parameters, and ceiling definitions for VS Code, JetBrains, and Monaco autocompletion."""
    pool = get_pool()
    tools = []
    try:
        async with pool.acquire() as conn:
            rows = await conn.fetch("SELECT name, description, input_schema FROM tools ORDER BY name ASC")
            for r in rows:
                schema = json.loads(r["input_schema"]) if isinstance(r["input_schema"], str) else (r["input_schema"] or {})
                tools.append({
                    "name": r["name"],
                    "description": r["description"] or "",
                    "input_schema": schema,
                })
    except Exception as e:
        logger.warning("Could not fetch tools for guardrail schema: %s", e)

    schema_doc = generate_guardrail_json_schema(tools)
    return Response(
        content=json.dumps(schema_doc, indent=2),
        media_type="application/schema+json",
        headers={"Cache-Control": "public, max-age=60"},
    )


@router.post("/validate", response_model=GuardrailValidateResponse)
async def validate_guardrail_manifest(
    payload: GuardrailValidateRequest,
    current_user: dict = Depends(require_permission("policies:update")),
):
    """Validate a guardrail manifest syntax and compile rules to Rego without applying it."""
    try:
        raw: str | dict[str, Any] = payload.manifest_yaml or payload.manifest or {}
        manifest = parse_manifest(raw)
        return await validate_manifest(manifest)
    except Exception as e:
        return GuardrailValidateResponse(
            valid=False,
            errors=[str(e)],
            warnings=[],
            compiled_rego="",
        )


@router.post("/import")
async def import_guardrail_manifest(
    payload: GuardrailImportRequest,
    current_user: dict = Depends(require_permission("policies:update")),
):
    """Import and apply a Guardrail manifest (YAML or JSON).

    Destructively replaces policies/limits for that target scope and writes a
    new version snapshot in guardrail_versions.
    """
    try:
        raw: str | dict[str, Any] = payload.manifest_yaml or payload.manifest or {}
        doc = raw
        if isinstance(doc, str):
            import yaml as _yaml
            doc = _yaml.safe_load(doc)
        # Fleet documents (defaults + classes) take the multi-scope path;
        # single-scope manifests keep the original path.
        if isinstance(doc, dict) and "classes" in doc and "defaults" in doc:
            operator = current_user.get("email") or payload.changed_by or "operator"
            summary = payload.change_summary or "Imported fleet policy document"
            # A fleet document carries the global baseline.
            ensure_global_scope_allowed(current_user, "global")
            applied = await import_fleet_document(doc, operator, summary)
            return {"ok": True, "applied": applied, "summary": summary}
        manifest = parse_manifest(raw)
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Failed to parse manifest: {e}",
        )

    ensure_global_scope_allowed(current_user, manifest.metadata.scope)

    operator = current_user.get("email") or payload.changed_by or "operator"
    summary = payload.change_summary or f"Imported guardrail manifest ({manifest.metadata.name})"

    try:
        ver_resp = await split_and_apply_manifest(
            manifest,
            changed_by=operator,
            change_summary=summary,
        )
        return ver_resp
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
    except Exception as e:
        logger.exception("Error applying guardrail import: %s", e)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to apply guardrail manifest: {e}",
        )


@router.get("/export/fleet", response_model=None)
async def export_fleet_policy(
    format: str = Query(default="yaml", regex="^(yaml|json)$"),
    current_user: dict = Depends(require_permission("policies:read")),
):
    """The ENTIRE fleet policy as one document: global baseline + every class."""
    try:
        doc = await export_fleet_document()
    except Exception as e:
        logger.exception("Error exporting fleet policy: %s", e)
        raise HTTPException(status_code=500, detail=f"Failed to export fleet policy: {e}")

    if format == "json":
        return doc
    import yaml as _yaml
    return Response(
        content=_yaml.dump(doc, sort_keys=False),
        media_type="application/x-yaml",
        headers={"Content-Disposition": 'attachment; filename="reflex.policy.yaml"'},
    )


@router.get("/export/{scope}", response_model=None)
@router.get("/export/{scope}/{target_id}", response_model=None)
async def export_guardrail(
    scope: str,
    target_id: str | None = None,
    format: str = Query(default="yaml", regex="^(yaml|json)$"),
    current_user: dict = Depends(require_permission("policies:read")),
):
    """Export the current live configuration for scope/target_id as YAML or JSON."""
    if target_id is None and ":" in scope:
        scope, target_id = scope.split(":", 1)
    norm_target = _normalize_target(target_id)
    if scope == "class" and not norm_target:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Class scope requires a valid target_id",
        )

    try:
        manifest = await assemble_manifest(scope, norm_target)
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e))
    except Exception as e:
        logger.exception("Error exporting guardrail: %s", e)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to export guardrail: {e}",
        )

    if format == "json":
        return manifest.model_dump(exclude_none=True)

    yaml_content = manifest_to_yaml(manifest)
    filename = f"{scope}_{norm_target or 'global'}_guardrails.yaml"
    return Response(
        content=yaml_content,
        media_type="application/x-yaml",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.get("/versions/{scope}", response_model=list[GuardrailVersionResponse])
@router.get("/versions/{scope}/{target_id}", response_model=list[GuardrailVersionResponse])
async def get_guardrail_versions(
    scope: str,
    target_id: str | None = None,
    current_user: dict = Depends(require_permission("policies:read")),
):
    """List historical version snapshots for a given scope and target_id."""
    if target_id is None and ":" in scope:
        scope, target_id = scope.split(":", 1)
    norm_target = _normalize_target(target_id)
    try:
        return await list_versions(scope, norm_target)
    except Exception as e:
        logger.exception("Error listing guardrail versions: %s", e)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to list versions: {e}",
        )


@router.get("/versions/detail/{version_id}", response_model=GuardrailVersionResponse)
@router.get("/version/{version_id}", response_model=GuardrailVersionResponse)
async def get_guardrail_version_detail(
    version_id: int,
    current_user: dict = Depends(require_permission("policies:read")),
):
    """Get full details of a specific version snapshot."""
    try:
        return await get_version(version_id)
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e))
    except Exception as e:
        logger.exception("Error fetching guardrail version: %s", e)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to fetch version: {e}",
        )


@router.get("/diff/{version_id_a}/{version_id_b}", response_model=GuardrailDiffResponse)
async def diff_guardrail_versions(
    version_id_a: int,
    version_id_b: int,
    current_user: dict = Depends(require_permission("policies:read")),
):
    """Diff two specific versions and return structured changes."""
    try:
        ver_a = await get_version(version_id_a)
        ver_b = await get_version(version_id_b)
        return diff_manifests(ver_a.manifest, ver_b.manifest)
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(e))
    except Exception as e:
        logger.exception("Error diffing guardrail versions: %s", e)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to diff versions: {e}",
        )


@router.post("/restore/{version_id}", response_model=GuardrailVersionResponse)
async def restore_guardrail_version(
    version_id: int,
    current_user: dict = Depends(require_permission("policies:update")),
):
    """Restore configuration from an older version, creating a new snapshot."""
    pool = get_pool()
    async with pool.acquire() as conn:
        version_scope = await conn.fetchval(
            "SELECT scope FROM guardrail_versions WHERE id = $1", version_id
        )
    if version_scope is not None:
        ensure_global_scope_allowed(current_user, version_scope)

    operator = current_user.get("email") or "operator"
    try:
        return await restore_version(version_id, changed_by=operator)
    except ValueError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
    except Exception as e:
        logger.exception("Error restoring guardrail version: %s", e)
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to restore version: {e}",
        )
