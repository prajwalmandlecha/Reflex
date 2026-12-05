"""Authentication, Password Hashing, JWT Session, and RBAC Dependencies."""

import datetime
import hashlib
import hmac
import json
import logging
import os
import uuid
from typing import List, Optional

from fastapi import Depends, HTTPException, Request, Security, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
import jwt

from app.config import settings
from app.database import get_pool

logger = logging.getLogger("reflex.audit")

security_scheme = HTTPBearer(auto_error=False)

ROLE_PERMISSIONS = {
    "admin": {
        "users:read", "users:create", "users:update", "users:delete", "users:suspend", "users:reset_password",
        "classes:read", "classes:create", "classes:update", "classes:delete",
        "instances:read", "instances:create", "instances:mint_token", "instances:update", "instances:revoke", "instances:revive",
        "estop:read", "estop:trigger",
        "policies:read", "policies:create", "policies:update", "policies:archive",
        "bank:read", "bank:create", "bank:update", "bank:delete", "bank:probe",
        "audit:read", "audit:verify", "audit:export",
        "settings:read", "settings:update"
    },
    "operator": {
        "classes:read", "classes:create", "classes:update", "classes:delete",
        "instances:read", "instances:create", "instances:mint_token", "instances:update", "instances:revoke", "instances:revive",
        "estop:read", "estop:trigger",
        "policies:read", "policies:create", "policies:update", "policies:archive",
        "bank:read", "bank:create", "bank:update", "bank:delete", "bank:probe",
        # No audit permissions: the immutable ledger is admin/auditor territory.
        # Operators debug their own agents in Activity (instance-ownership scoped).
        "settings:read"
    },
    "auditor": {
        "classes:read", "instances:read", "policies:read", "bank:read", "estop:read",
        "audit:read", "audit:verify", "audit:export", "settings:read"
    }
}


def hash_password(password: str, salt: Optional[str] = None) -> str:
    """Generate PBKDF2-SHA256 password hash string."""
    if not salt:
        salt = os.urandom(16).hex()
    key = hashlib.pbkdf2_hmac(
        'sha256',
        password.encode('utf-8'),
        salt.encode('utf-8'),
        100000
    )
    return f"pbkdf2_sha256$100000${salt}${key.hex()}"


def verify_password(password: str, password_hash: str) -> bool:
    """Verify password against stored hash."""
    try:
        parts = password_hash.split('$')
        if len(parts) != 4 or parts[0] != 'pbkdf2_sha256':
            return False
        iterations = int(parts[1])
        salt = parts[2]
        expected_key = parts[3]
        key = hashlib.pbkdf2_hmac(
            'sha256',
            password.encode('utf-8'),
            salt.encode('utf-8'),
            iterations
        )
        return hmac.compare_digest(key.hex(), expected_key)
    except Exception:
        return False


def create_user_token(user_id: str, email: str, role: str, full_name: str) -> dict:
    """Mint signed JWT token for user session."""
    now = datetime.datetime.now(datetime.timezone.utc)
    jti = str(uuid.uuid4())
    expires = now + datetime.timedelta(hours=24)
    payload = {
        "iss": settings.jwt_issuer,
        "sub": user_id,
        "email": email,
        "role": role,
        "full_name": full_name,
        "jti": jti,
        "iat": now,
        "exp": expires,
        "type": "user_session"
    }
    token = jwt.encode(payload, settings.jwt_secret, algorithm="HS256")
    return {
        "token": token,
        "jti": jti,
        "expires_at": expires,
        "role": role,
        "user_id": user_id,
        "email": email,
        "full_name": full_name
    }


async def get_current_user(
    credentials: Optional[HTTPAuthorizationCredentials] = Security(security_scheme)
) -> dict:
    """FastAPI Dependency: Authenticate user from Bearer Token or allow bypass if auth is disabled in dev mode."""
    if not credentials:
        # If no auth header provided, check if system has dev bypass or return 401
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication token required",
            headers={"WWW-Authenticate": "Bearer"},
        )
    token = credentials.credentials
    try:
        payload = jwt.decode(
            token,
            settings.jwt_secret,
            algorithms=["HS256"],
            issuer=settings.jwt_issuer,
        )
        if payload.get("type") != "user_session":
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid token type for operator actions"
            )
        user_id = payload.get("sub")

        # Validate against database user status
        pool = get_pool()
        async with pool.acquire() as conn:
            user = await conn.fetchrow(
                "SELECT id, email, full_name, role, status, must_change_password FROM users WHERE id = $1",
                user_id
            )
            if not user:
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail="User account no longer exists"
                )
            if user["status"] != "active":
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="User account is suspended"
                )

            # Check if token JTI is revoked
            jti = payload.get("jti")
            if jti:
                revoked = await conn.fetchval(
                    "SELECT revoked FROM user_sessions WHERE token_jti = $1", jti
                )
                if revoked:
                    raise HTTPException(
                        status_code=status.HTTP_401_UNAUTHORIZED,
                        detail="Session token has been revoked"
                    )

            return dict(user)
    except jwt.ExpiredSignatureError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication token expired"
        )
    except jwt.PyJWTError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication token"
        )


def require_role(allowed_roles: List[str]):
    """FastAPI Dependency Generator: Restrict route access to specific roles."""
    async def role_checker(current_user: dict = Depends(get_current_user)):
        user_role = current_user.get("role")
        if user_role not in allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Action forbidden for role '{user_role}'. Required roles: {allowed_roles}"
            )
        return current_user
    return role_checker


def require_permission(permission: str):
    """FastAPI Dependency Generator: Restrict route access to users with a specific permission."""
    async def permission_checker(current_user: dict = Depends(get_current_user)):
        user_role = current_user.get("role")
        user_permissions = ROLE_PERMISSIONS.get(user_role, set())
        if permission not in user_permissions:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Role '{user_role}' lacks required permission '{permission}'"
            )
        return current_user
    return permission_checker


def require_internal_token(request: "Request") -> None:
    """FastAPI Dependency: authenticate service-to-service calls from the gateway.

    Requires the X-Internal-Token header to match settings.internal_api_token.
    Fails closed in every mode except dev with no token configured (local
    development convenience); in prod an unconfigured token rejects everything.
    """
    provided = request.headers.get("x-internal-token", "")
    if provided and settings.internal_api_token and hmac.compare_digest(provided, settings.internal_api_token):
        return
    if not settings.internal_api_token and settings.agp_env == "dev":
        logger.warning(
            "INTERNAL_API_TOKEN is not set — /internal endpoints are open (dev mode only). "
            "Set INTERNAL_API_TOKEN in production."
        )
        return
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Invalid or missing internal service token",
    )


async def validate_ws_token_session(token: str) -> Optional[dict]:
    """Validate a user-session JWT for WebSocket connections and return {id, role}.

    Same checks as get_current_user: signature, token type, user existence,
    active status, and JTI revocation. Returns None instead of raising so
    the WS endpoint can close the socket cleanly.
    """
    if not token:
        return None
    try:
        payload = jwt.decode(
            token,
            settings.jwt_secret,
            algorithms=["HS256"],
            issuer=settings.jwt_issuer,
        )
        if payload.get("type") != "user_session":
            return None
        user_id = payload.get("sub")
        jti = payload.get("jti")
        pool = get_pool()
        async with pool.acquire() as conn:
            user = await conn.fetchrow(
                "SELECT status, role FROM users WHERE id = $1", user_id
            )
            if not user or user["status"] != "active":
                return None
            if jti:
                revoked = await conn.fetchval(
                    "SELECT revoked FROM user_sessions WHERE token_jti = $1", jti
                )
                if revoked:
                    return None
        return {"id": user_id, "role": user["role"]}
    except Exception:
        return None


async def validate_ws_token_user(token: str) -> Optional[str]:
    """Validate a user-session JWT for WebSocket connections and return the user id."""
    session = await validate_ws_token_session(token)
    return session["id"] if session else None


async def validate_ws_token(token: str) -> bool:
    """Boolean wrapper around validate_ws_token_user."""
    return await validate_ws_token_user(token) is not None


async def log_system_action(
    actor: Optional[dict],
    action: str,
    target_id: str = "",
    target_email: str = "",
    details: Optional[dict] = None
):
    """Append an entry to the hash-chained ops trail (user_audit_log).

    THE single writer for this table — every admin/governance operation must
    go through here so the chain stays continuous. Content hash covers
    actor/action/target/details/created_at; prev_hash links to the last row
    (row-locked to serialize concurrent appends)."""
    try:
        actor_id = actor.get("id", "system") if isinstance(actor, dict) else "system"
        actor_email = actor.get("email", "system@reflex.local") if isinstance(actor, dict) else "system@reflex.local"
        target_id = target_id or ""
        target_email = target_email or ""
        details_clean = details or {}
        created_at = datetime.datetime.now(datetime.timezone.utc)
        content = json.dumps(
            {
                "actor_id": actor_id,
                "actor_email": actor_email,
                "action": action,
                "target_user_id": target_id,
                "target_email": target_email,
                "details": details_clean,
                "created_at": created_at.isoformat(),
            },
            separators=(",", ":"),
            ensure_ascii=False,
            sort_keys=True,
        )
        pool = get_pool()
        async with pool.acquire() as conn:
            async with conn.transaction():
                # Advisory lock: FOR UPDATE on the tail row does NOT serialize
                # inserts — two concurrent appends both chain from the same
                # prev and fork the chain. The lock does.
                await conn.execute("SELECT pg_advisory_xact_lock(hashtext('user_audit_log_chain'))")
                prev = await conn.fetchval(
                    "SELECT entry_hash FROM user_audit_log ORDER BY id DESC LIMIT 1"
                )
                prev_hash = prev or ""
                h = hashlib.sha256()
                h.update(prev_hash.encode())
                h.update(content.encode())
                await conn.execute(
                    """
                    INSERT INTO user_audit_log
                        (actor_id, actor_email, action, target_user_id, target_email, details, created_at, prev_hash, entry_hash)
                    VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)
                    """,
                    actor_id, actor_email, action, target_id, target_email,
                    json.dumps(details_clean), created_at, prev_hash, h.hexdigest(),
                )
    except Exception:
        # Audit writes must never block the triggering operation, but failures
        # must be loud and carry the traceback — a silent audit gap is worse
        # than a failed request in a governance product.
        logger.exception(
            "Failed to write ops trail entry (action=%s target=%s)", action, target_id or ""
        )


def ensure_global_scope_allowed(current_user: dict, scope: str) -> None:
    """Global-scope guardrail changes are admin-only.

    create/update already enforce this; the import, restore and delete paths did
    not, so an operator could replace or remove the fleet-wide baseline (the
    catch-all deny included) with a single request.
    """
    if scope == "global" and current_user.get("role") != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only an admin can change the global guardrail baseline",
        )
