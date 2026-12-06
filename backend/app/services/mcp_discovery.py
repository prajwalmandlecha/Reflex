"""Service for performing MCP discovery against native MCP server endpoints.

Discovers tools (tools/list), resources (resources/list) and prompts
(prompts/list) so the Control Center can show everything a bank exposes.
"""

import ipaddress
import json
import logging
import os
import socket
from urllib.parse import urlparse

import httpx
from app.config import settings

logger = logging.getLogger(__name__)


def _is_blocked_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if ip_obj.is_link_local or ip_obj.is_multicast or ip_obj.is_unspecified:
        return True
    allow_private = settings.agp_env == "dev" or os.getenv("ALLOW_PRIVATE_DOWNSTREAM") == "true"
    if not allow_private and (ip_obj.is_loopback or ip_obj.is_private):
        return True
    return False


def validate_downstream_url(raw_url: str | None) -> str | None:
    """Validate an operator-supplied MCP/REST base URL against SSRF targets."""
    if raw_url is None:
        return None
    url = raw_url.strip()
    if not url:
        return url
    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError(f"Unsupported or invalid downstream URL scheme: {url!r}")
    host = parsed.hostname.strip("[]")
    try:
        ip_obj = ipaddress.ip_address(host)
    except ValueError:
        try:
            infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM)
            for info in infos:
                resolved = ipaddress.ip_address(info[4][0])
                if _is_blocked_ip(resolved):
                    raise ValueError(f"Downstream URL resolves to blocked IP address: {resolved}")
        except socket.gaierror:
            pass
    else:
        if _is_blocked_ip(ip_obj):
            raise ValueError(f"Downstream URL targets blocked IP address: {ip_obj}")
    return url


async def _mcp_request(client: httpx.AsyncClient, mcp_url: str, headers: dict, method: str, req_id: int) -> dict | None:
    """Send a single MCP JSON-RPC request and parse the (possibly SSE) response.

    Returns the decoded JSON body on success, or None on transport/parse failure.
    Handles both plain JSON and SSE (`data:` line) responses."""
    payload = {"jsonrpc": "2.0", "id": req_id, "method": method, "params": {}}
    resp = await client.post(mcp_url, json=payload, headers=headers)
    resp.raise_for_status()
    raw_body = resp.text
    if "data:" in raw_body:
        for line in raw_body.split("\n"):
            if line.startswith("data:"):
                raw_body = line[5:].strip()
                break
    return json.loads(raw_body)


def _build_mcp_headers(extra_headers: dict[str, str] | None = None) -> dict[str, str]:
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
    }
    if extra_headers:
        for k, v in extra_headers.items():
            if k.lower() not in ("content-type", "accept", "host", "content-length"):
                headers[k] = v
    return headers


async def fetch_mcp_tools(
    mcp_url: str,
    timeout: float = 2.0,
    extra_headers: dict[str, str] | None = None,
) -> list[dict] | None:
    """Perform MCP JSON-RPC initialize and tools/list request to discover tools and input schemas.

    Returns the discovered tool list on success (possibly empty), or None when the
    server is unreachable / the probe fails — callers use this to derive a real
    connection status instead of asserting 'connected'.

    Async: uses httpx.AsyncClient so it never blocks the event loop (G8)."""
    if not mcp_url:
        return None

    try:
        validate_downstream_url(mcp_url)
        headers = _build_mcp_headers(extra_headers)

        async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
            # 1. Send initialize (stateless protocol 2025-06-18; session optional)
            init_payload = {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-06-18",
                    "capabilities": {},
                    "clientInfo": {"name": "agp-backend-discovery", "version": "1.0"},
                },
            }
            resp1 = await client.post(mcp_url, json=init_payload, headers=headers)
            resp1.raise_for_status()

            # Stateless servers may not return a session; only forward it if present.
            session_id = resp1.headers.get("Mcp-Session-Id", "")
            if session_id:
                headers["Mcp-Session-Id"] = session_id

            # 2. Send tools/list
            data = await _mcp_request(client, mcp_url, headers, "tools/list", 2)
            if data is None:
                return None
            tools = data.get("result", {}).get("tools", [])
            res = []
            for t in tools:
                res.append({
                    "name": t.get("name", ""),
                    "description": t.get("description", ""),
                    "input_schema": t.get("inputSchema", {}),
                    "exposed": True,
                })
            return res
    except Exception as e:
        logger.warning("MCP discovery failed for URL %s: %r", mcp_url, e)
        return None


async def fetch_mcp_resources(
    mcp_url: str,
    timeout: float = 2.0,
    extra_headers: dict[str, str] | None = None,
) -> list[dict] | None:
    """Discover MCP resources (resources/list) from a native MCP server.

    Returns a list of {"uri", "name", "description", "mime_type", "exposed"} dicts,
    or None when the server is unreachable / the probe fails."""
    if not mcp_url:
        return None

    try:
        validate_downstream_url(mcp_url)
        headers = _build_mcp_headers(extra_headers)

        async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
            init_payload = {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-06-18",
                    "capabilities": {},
                    "clientInfo": {"name": "agp-backend-discovery", "version": "1.0"},
                },
            }
            resp1 = await client.post(mcp_url, json=init_payload, headers=headers)
            resp1.raise_for_status()

            session_id = resp1.headers.get("Mcp-Session-Id", "")
            if session_id:
                headers["Mcp-Session-Id"] = session_id

            data = await _mcp_request(client, mcp_url, headers, "resources/list", 2)
            if data is None:
                return None
            resources = data.get("result", {}).get("resources", [])
            res = []
            for r in resources:
                res.append({
                    "uri": r.get("uri", ""),
                    "name": r.get("name", ""),
                    "description": r.get("description", ""),
                    "mime_type": r.get("mimeType", ""),
                    "exposed": True,
                })
            return res
    except Exception as e:
        logger.warning("MCP resources discovery failed for URL %s: %r", mcp_url, e)
        return None


async def fetch_mcp_prompts(
    mcp_url: str,
    timeout: float = 2.0,
    extra_headers: dict[str, str] | None = None,
) -> list[dict] | None:
    """Discover MCP prompts (prompts/list) from a native MCP server.

    Returns a list of {"name", "description", "arguments", "exposed"} dicts,
    or None when the server is unreachable / the probe fails."""
    if not mcp_url:
        return None

    try:
        validate_downstream_url(mcp_url)
        headers = _build_mcp_headers(extra_headers)

        async with httpx.AsyncClient(timeout=timeout, follow_redirects=False) as client:
            init_payload = {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-06-18",
                    "capabilities": {},
                    "clientInfo": {"name": "agp-backend-discovery", "version": "1.0"},
                },
            }
            resp1 = await client.post(mcp_url, json=init_payload, headers=headers)
            resp1.raise_for_status()

            session_id = resp1.headers.get("Mcp-Session-Id", "")
            if session_id:
                headers["Mcp-Session-Id"] = session_id

            data = await _mcp_request(client, mcp_url, headers, "prompts/list", 2)
            if data is None:
                return None
            prompts = data.get("result", {}).get("prompts", [])
            res = []
            for p in prompts:
                res.append({
                    "name": p.get("name", ""),
                    "description": p.get("description", ""),
                    "arguments": p.get("arguments", []),
                    "exposed": True,
                })
            return res
    except Exception as e:
        logger.warning("MCP prompts discovery failed for URL %s: %r", mcp_url, e)
        return None
