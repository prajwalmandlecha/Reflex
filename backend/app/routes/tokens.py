"""JWT Minting routes (/api/v1/tokens)."""

import datetime
import uuid
from fastapi import APIRouter, Body, Depends, HTTPException
import jwt
from app.auth import log_system_action, require_permission
from app.config import settings
from app.database import get_pool

router = APIRouter(prefix="/api/v1/tokens", tags=["Tokens"], redirect_slashes=False)


def create_agent_jwt(agent_id: str, agent_kind: str = "custom", policy_version: int = 1) -> str:
    """Mint a signed JWT for an agent identity using HMAC-SHA256 and the shared JWT_SECRET."""
    now = datetime.datetime.now(datetime.timezone.utc)
    jti = str(uuid.uuid4())
    payload = {
        "iss": settings.jwt_issuer,
        "sub": agent_id,
        "iat": now,
        "exp": now + datetime.timedelta(minutes=settings.jwt_ttl_minutes),
        "jti": jti,
        "agent_id": agent_id,
        "agent_kind": agent_kind,
        "policy_version": policy_version,
    }
    return jwt.encode(payload, settings.jwt_secret, algorithm="HS256")


@router.post("")
@router.post("/")
async def mint_token(
    payload: dict = Body(default={}),
    agent_id: str | None = None,
    agent_kind: str | None = None,
    policy_version: int | None = None,
    current_user: dict = Depends(require_permission("instances:mint_token")),
):
    """Mint an agent JWT.

    Accepts EITHER a JSON body ({"agent_id": ..., "agent_kind": ..., "policy_version": ...})
    OR query parameters (?agent_id=...&agent_kind=...). Body values take precedence.
    agent_id is required (from either source); agent_kind defaults to "custom",
    policy_version to 1."""
    resolved_id = payload.get("agent_id") or agent_id
    if not resolved_id:
        raise HTTPException(status_code=400, detail="agent_id is required (JSON body or query parameter)")

    pool = get_pool()
    async with pool.acquire() as conn:
        agent = await conn.fetchrow(
            "SELECT id, class_id, status FROM agent_instances WHERE id = $1",
            resolved_id,
        )
        if not agent:
            raise HTTPException(status_code=404, detail=f"Agent instance '{resolved_id}' does not exist")
        if agent["status"] != "active":
            raise HTTPException(
                status_code=400,
                detail=f"Cannot mint token for agent '{resolved_id}' with status '{agent['status']}' (must be active)",
            )

    requested_kind = payload.get("agent_kind") or agent_kind
    authoritative_kind = agent["class_id"] or "custom"
    if requested_kind and requested_kind != authoritative_kind:
        raise HTTPException(
            status_code=403,
            detail=f"agent_kind override denied: instance '{resolved_id}' belongs to class '{authoritative_kind}'",
        )
    resolved_kind = authoritative_kind
    resolved_version = int(payload.get("policy_version") or policy_version or 1)

    token = create_agent_jwt(resolved_id, resolved_kind, resolved_version)
    await log_system_action(current_user, "token_minted", resolved_id, resolved_kind)
    return {"token": token, "agent_id": resolved_id, "expires_in_minutes": settings.jwt_ttl_minutes}
