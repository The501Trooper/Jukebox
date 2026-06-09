"""
WebSocket connection manager.

A single ConnectionManager instance (`manager`) is shared across the app.
Any service can call manager.broadcast() to push JSON to all connected clients.
"""
import logging
from typing import Any

from fastapi import WebSocket
from starlette.websockets import WebSocketState

logger = logging.getLogger(__name__)


class ConnectionManager:
    def __init__(self) -> None:
        self._connections: set[WebSocket] = set()

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        self._connections.add(ws)
        logger.info("WS client connected (%d total)", len(self._connections))

    def disconnect(self, ws: WebSocket) -> None:
        self._connections.discard(ws)
        logger.info("WS client disconnected (%d remaining)", len(self._connections))

    @property
    def has_clients(self) -> bool:
        return bool(self._connections)

    async def broadcast(self, message: dict[str, Any]) -> None:
        """Send a JSON message to all connected clients. Dead connections are silently removed."""
        logger.info(f"Broadcasting: {message.get('event', 'unknown')} to {len(self._connections)} clients")
        if not self._connections:
            return
        dead: list[WebSocket] = []
        for ws in self._connections.copy():
            try:
                await ws.send_json(message)
            except Exception as e:
                logger.warning(f"Failed to send to client: {e}")
                dead.append(ws)
        for ws in dead:
            self._connections.discard(ws)


manager = ConnectionManager()
