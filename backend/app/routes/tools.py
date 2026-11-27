"""Tools routes (/api/v1/tools)."""

import json
from fastapi import APIRouter, Depends, HTTPException
from app.auth import require_permission
from app.database import get_pool
from app.models.tool import ToolResponse, ToolUpdate
from app.services.config_propagation import (
    cache_bank_connections_list,
    cache_tool_routing,
    decode_key_list,
    publish_config_update,
)

router = APIRouter(prefix="/api/v1/tools", tags=["Tools"])


@router.get("", response_model=list[ToolResponse])
async def list_tools(bank_connection_id: str | None = None, _user: dict = Depends(require_permission("bank:read"))):
    pool = get_pool()
    async with pool.acquire() as conn:
        if bank_connection_id:
            rows = await conn.fetch("SELECT * FROM tools WHERE bank_connection_id = $1 ORDER BY name ASC", bank_connection_id)
        else:
            rows = await conn.fetch("SELECT * FROM tools ORDER BY name ASC")

    res = []
    for r in rows:
        schema = json.loads(r["input_schema"]) if isinstance(r["input_schema"], str) else (r["input_schema"] or {})
        ops = json.loads(r["underlying_ops"]) if isinstance(r["underlying_ops"], str) else (r["underlying_ops"] or [])
        req_keys = decode_key_list(r["redact_request_keys"])
        resp_keys = decode_key_list(r["redact_response_keys"])
        res.append(ToolResponse(
            id=r["id"],
            bank_connection_id=r["bank_connection_id"],
            name=r["name"],
            description=r["description"] or "",
            input_schema=schema,
            underlying_ops=ops,
            exposed=r["exposed"],
            sensitive_response=bool(r["sensitive_response"]) if "sensitive_response" in r else False,
            redact_request_keys=req_keys,
            redact_response_keys=resp_keys,
            created_at=r["created_at"],
        ))
    return res


@router.put("/{tool_id}", response_model=ToolResponse)
async def update_tool(tool_id: int, tool_update: ToolUpdate, _user: dict = Depends(require_permission("bank:update"))):
    pool = get_pool()
    async with pool.acquire() as conn:
        row = await conn.fetchrow("SELECT * FROM tools WHERE id = $1", tool_id)
        if not row:
            raise HTTPException(status_code=404, detail=f"Tool ID {tool_id} not found")

        name = tool_update.name if tool_update.name is not None else row["name"]
        description = tool_update.description if tool_update.description is not None else row["description"]
        exposed = tool_update.exposed if tool_update.exposed is not None else row["exposed"]
        sensitive_response = (
            tool_update.sensitive_response
            if tool_update.sensitive_response is not None
            else (bool(row["sensitive_response"]) if "sensitive_response" in row else False)
        )
        req_keys = json.dumps(decode_key_list(tool_update.redact_request_keys if tool_update.redact_request_keys is not None else row["redact_request_keys"]))
        resp_keys = json.dumps(decode_key_list(tool_update.redact_response_keys if tool_update.redact_response_keys is not None else row["redact_response_keys"]))

        updated = await conn.fetchrow(
            """
            UPDATE tools
            SET name = $1, description = $2, exposed = $3, sensitive_response = $4,
                redact_request_keys = $5::jsonb, redact_response_keys = $6::jsonb
            WHERE id = $7
            RETURNING *
            """,
            name, description, exposed, sensitive_response, req_keys, resp_keys, tool_id,
        )

    schema = json.loads(updated["input_schema"]) if isinstance(updated["input_schema"], str) else (updated["input_schema"] or {})
    ops = json.loads(updated["underlying_ops"]) if isinstance(updated["underlying_ops"], str) else (updated["underlying_ops"] or [])
    u_req = decode_key_list(updated["redact_request_keys"])
    u_resp = decode_key_list(updated["redact_response_keys"])
    result = ToolResponse(
        id=updated["id"],
        bank_connection_id=updated["bank_connection_id"],
        name=updated["name"],
        description=updated["description"] or "",
        input_schema=schema,
        underlying_ops=ops,
        exposed=updated["exposed"],
        sensitive_response=bool(updated["sensitive_response"]) if "sensitive_response" in updated else False,
        redact_request_keys=u_req,
        redact_response_keys=u_resp,
        created_at=updated["created_at"],
    )

    # Propagate the tool's sensitive flag to the gateway so redaction applies
    # per-tool. The routing map now carries {tool_name: {conn_id, sensitive}}.
    # Also refresh the UI list cache so the toggle reflects immediately.
    await cache_tool_routing()
    await cache_bank_connections_list()
    await publish_config_update("tool", str(tool_id))
    return result
