"""WebSocket connection manager — broadcasts events to connected clients."""

from __future__ import annotations

import asyncio
import json
import logging
from collections import defaultdict
from typing import Any, Iterable

from fastapi import WebSocket

logger = logging.getLogger(__name__)


class WSManager:
    """Manages WebSocket connections grouped by channel (activity, metrics, alerts, fleet).

    Connections may carry the owning user id; owner-scoped channels (activity)
    deliver events only to that user's sockets."""

    def __init__(self):
        # channel_name → set of connected WebSocket instances
        self._connections: dict[str, set[WebSocket]] = defaultdict(set)
        # websocket → user id (absent for sockets that don't need scoping)
        self._user_by_ws: dict[WebSocket, str] = {}
        self._lock = asyncio.Lock()

    async def connect(self, channel: str, ws: WebSocket, user_id: str | None = None):
        await ws.accept()
        async with self._lock:
            self._connections[channel].add(ws)
            if user_id:
                self._user_by_ws[ws] = user_id
        logger.info("WS connected: channel=%s total=%d", channel, len(self._connections[channel]))

    async def disconnect(self, channel: str, ws: WebSocket):
        async with self._lock:
            self._connections[channel].discard(ws)
            self._user_by_ws.pop(ws, None)
        logger.info("WS disconnected: channel=%s total=%d", channel, len(self._connections[channel]))

    async def _send(self, targets: list[WebSocket], data: dict[str, Any]):
        """Send to the given sockets concurrently with a bounded timeout, dropping stalled clients."""
        if not targets:
            return
        payload = json.dumps(data)

        async def _send_one(ws: WebSocket) -> WebSocket | None:
            try:
                await asyncio.wait_for(ws.send_text(payload), timeout=2.0)
                return None
            except Exception:
                return ws

        results = await asyncio.gather(*(_send_one(ws) for ws in targets))
        dead = [ws for ws in results if ws is not None]

        if dead:
            async with self._lock:
                for clients in self._connections.values():
                    clients.difference_update(dead)
                for ws in dead:
                    self._user_by_ws.pop(ws, None)

    async def broadcast(self, channel: str, data: dict[str, Any]):
        """Send data to all clients on a channel."""
        async with self._lock:
            targets = list(self._connections[channel])
        await self._send(targets, data)

    async def send_to_users(self, channel: str, data: dict[str, Any], user_ids: Iterable[str]):
        """Send data only to connections on the channel belonging to the given users."""
        wanted = set(user_ids)
        async with self._lock:
            targets = [ws for ws in self._connections[channel] if self._user_by_ws.get(ws) in wanted]
        await self._send(targets, data)

    def client_count(self, channel: str) -> int:
        return len(self._connections[channel])


ws_manager = WSManager()
