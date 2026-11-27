"""WebSocket endpoints (/ws/activity, /ws/metrics, /ws/alerts, /ws/fleet).

Every socket must present a valid operator session JWT as a `token` query
parameter (browsers cannot set Authorization headers on WebSocket upgrades).
Invalid or revoked tokens are rejected with close code 4401 before the socket
joins any broadcast channel.
"""

import asyncio
from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from app.auth import validate_ws_token_session
from app.ws_manager import ws_manager

router = APIRouter(prefix="/ws", tags=["WebSockets"])

_WS_CHANNEL_ROLES: dict[str, set[str]] = {
    "activity": {"admin", "operator", "auditor"},
    "metrics": {"admin", "operator", "auditor"},
    "alerts": {"admin", "operator", "auditor"},
    "fleet": {"admin", "operator", "auditor"},
}


async def _authenticated_connect(ws: WebSocket, channel: str) -> str | None:
    """Validate the token query param and channel RBAC, then accept + register.

    Accept before validating so rejected clients receive a proper WebSocket
    close frame (4401/4403) instead of a bare HTTP 403 handshake rejection.
    """
    token = ws.query_params.get("token", "")
    session = await validate_ws_token_session(token)
    if not session:
        await ws.accept()
        await ws.close(code=4401, reason="Unauthorized")
        return None
    allowed_roles = _WS_CHANNEL_ROLES.get(channel, set())
    if session.get("role") not in allowed_roles:
        await ws.accept()
        await ws.close(code=4403, reason="Forbidden")
        return None
    await ws_manager.connect(channel, ws, user_id=session["id"])
    return token


async def _keepalive_loop(ws: WebSocket, token: str):
    """Wait for keep-alive frames and periodically re-validate session state."""
    while True:
        try:
            await asyncio.wait_for(ws.receive_text(), timeout=30.0)
        except asyncio.TimeoutError:
            session = await validate_ws_token_session(token)
            if not session:
                await ws.close(code=4401, reason="Session expired or revoked")
                return


@router.websocket("/activity")
async def websocket_activity(ws: WebSocket):
    token = await _authenticated_connect(ws, "activity")
    if not token:
        return
    try:
        await _keepalive_loop(ws, token)
    except WebSocketDisconnect:
        pass
    finally:
        await ws_manager.disconnect("activity", ws)


@router.websocket("/metrics")
async def websocket_metrics(ws: WebSocket):
    token = await _authenticated_connect(ws, "metrics")
    if not token:
        return
    try:
        await _keepalive_loop(ws, token)
    except WebSocketDisconnect:
        pass
    finally:
        await ws_manager.disconnect("metrics", ws)


@router.websocket("/alerts")
async def websocket_alerts(ws: WebSocket):
    token = await _authenticated_connect(ws, "alerts")
    if not token:
        return
    try:
        await _keepalive_loop(ws, token)
    except WebSocketDisconnect:
        pass
    finally:
        await ws_manager.disconnect("alerts", ws)


@router.websocket("/fleet")
async def websocket_fleet(ws: WebSocket):
    token = await _authenticated_connect(ws, "fleet")
    if not token:
        return
    try:
        await _keepalive_loop(ws, token)
    except WebSocketDisconnect:
        pass
    finally:
        await ws_manager.disconnect("fleet", ws)
