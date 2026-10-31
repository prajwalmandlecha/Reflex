"""WebSocket endpoints (/ws/activity, /ws/metrics, /ws/alerts, /ws/fleet).

Every socket must present a valid operator session JWT as a `token` query
parameter (browsers cannot set Authorization headers on WebSocket upgrades).
Invalid or revoked tokens are rejected with close code 4401 before the socket
joins any broadcast channel.
"""

from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from app.auth import validate_ws_token
from app.ws_manager import ws_manager

router = APIRouter(prefix="/ws", tags=["WebSockets"])


async def _authenticated_connect(ws: WebSocket, channel: str) -> bool:
    """Validate the token query param, then accept + register the socket.

    Accept before validating so rejected clients receive a proper WebSocket
    close frame (4401) instead of a bare HTTP 403 handshake rejection — the
    frontend relies on the 4401 code to stop reconnecting.
    """
    token = ws.query_params.get("token", "")
    if not await validate_ws_token(token):
        await ws.accept()
        await ws.close(code=4401, reason="Unauthorized")
        return False
    await ws_manager.connect(channel, ws)
    return True


@router.websocket("/activity")
async def websocket_activity(ws: WebSocket):
    if not await _authenticated_connect(ws, "activity"):
        return
    try:
        while True:
            await ws.receive_text()  # Keep-alive
    except WebSocketDisconnect:
        await ws_manager.disconnect("activity", ws)


@router.websocket("/metrics")
async def websocket_metrics(ws: WebSocket):
    if not await _authenticated_connect(ws, "metrics"):
        return
    try:
        while True:
            await ws.receive_text()  # Keep-alive
    except WebSocketDisconnect:
        await ws_manager.disconnect("metrics", ws)


@router.websocket("/alerts")
async def websocket_alerts(ws: WebSocket):
    if not await _authenticated_connect(ws, "alerts"):
        return
    try:
        while True:
            await ws.receive_text()  # Keep-alive
    except WebSocketDisconnect:
        await ws_manager.disconnect("alerts", ws)


@router.websocket("/fleet")
async def websocket_fleet(ws: WebSocket):
    if not await _authenticated_connect(ws, "fleet"):
        return
    try:
        while True:
            await ws.receive_text()  # Keep-alive
    except WebSocketDisconnect:
        await ws_manager.disconnect("fleet", ws)
