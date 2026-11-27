"""Regression tests for Agent Instances PUT explicit-null handling."""

from contextlib import asynccontextmanager
from datetime import datetime, timezone
from unittest.mock import AsyncMock, MagicMock, patch

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routes import agent_instances as agent_instances_routes


def _fake_pool(conn):
    @asynccontextmanager
    async def _acquire():
        yield conn

    pool = MagicMock()
    pool.acquire = _acquire
    return pool


def _make_client() -> TestClient:
    app = FastAPI()
    app.include_router(agent_instances_routes.router)
    update_route = next(
        r
        for r in app.routes
        if getattr(r, "path", None) == "/api/v1/agents/{agent_id}" and "PUT" in r.methods
    )
    perm_dep = next(d.call for d in update_route.dependant.dependencies)
    app.dependency_overrides[perm_dep] = lambda: {
        "id": "u1",
        "email": "op@reflex.local",
        "role": "operator",
    }
    return TestClient(app)


def _make_agent_row(**overrides):
    now = datetime(2026, 11, 27, 12, 0, 0, tzinfo=timezone.utc)
    row = {
        "id": "agent-1",
        "class_id": "payments",
        "status": "active",
        "constraint_overrides": '{"transfer": {"params": {"amount": {"max": 500}}}}',
        "cap_overrides": '{"daily": {"amount_cents": 10000}}',
        "tool_overrides": ["transfer"],
        "created_at": now,
        "updated_at": now,
    }
    row.update(overrides)
    return row


def test_put_agent_explicit_null_tool_overrides_resets_to_inherit_all():
    """Sending {"tool_overrides": null} must clear tool_overrides to NULL and propagate config."""
    existing_row = _make_agent_row(tool_overrides=["transfer", "get_balance"])
    updated_row = _make_agent_row(tool_overrides=None)

    conn = MagicMock()
    conn.fetchrow = AsyncMock(side_effect=[existing_row, updated_row])
    client = _make_client()

    with (
        patch("app.routes.agent_instances.get_pool", return_value=_fake_pool(conn)),
        patch("app.routes.agent_instances.cache_agent_instance", new_callable=AsyncMock) as mock_cache,
        patch("app.routes.agent_instances.publish_config_update", new_callable=AsyncMock) as mock_pub,
        patch("app.routes.agent_instances.log_system_action", new_callable=AsyncMock) as mock_audit,
    ):
        resp = client.put("/api/v1/agents/agent-1", json={"tool_overrides": None})

    assert resp.status_code == 200
    body = resp.json()
    assert body["tool_overrides"] is None
    assert body["constraint_overrides"] == {"transfer": {"params": {"amount": {"max": 500}}}}
    assert body["cap_overrides"] == {"daily": {"amount_cents": 10000}}

    update_call = conn.fetchrow.await_args_list[1]
    assert update_call.args[1] == "payments"
    assert update_call.args[2] == "active"
    assert update_call.args[3] == existing_row["constraint_overrides"]
    assert update_call.args[4] == existing_row["cap_overrides"]
    assert update_call.args[5] is None
    assert update_call.args[6] == "agent-1"

    mock_cache.assert_awaited_once_with("agent-1")
    mock_pub.assert_awaited_once_with("instance", "agent-1")
    mock_audit.assert_awaited_once()


def test_put_agent_omitted_fields_preserve_existing_overrides():
    """Omitting override fields must keep existing DB values intact."""
    existing_row = _make_agent_row(tool_overrides=["transfer"])
    updated_row = _make_agent_row(status="paused", tool_overrides=["transfer"])

    conn = MagicMock()
    conn.fetchrow = AsyncMock(
        side_effect=[
            existing_row,
            {"default_allowed_tools": ["transfer", "get_balance"]},
            updated_row,
        ]
    )
    client = _make_client()

    with (
        patch("app.routes.agent_instances.get_pool", return_value=_fake_pool(conn)),
        patch("app.routes.agent_instances.cache_agent_instance", new_callable=AsyncMock),
        patch("app.routes.agent_instances.publish_config_update", new_callable=AsyncMock),
        patch("app.routes.agent_instances.log_system_action", new_callable=AsyncMock),
    ):
        resp = client.put("/api/v1/agents/agent-1", json={"status": "paused"})

    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "paused"
    assert body["tool_overrides"] == ["transfer"]

    update_call = conn.fetchrow.await_args_list[2]
    assert update_call.args[2] == "paused"
    assert update_call.args[3] == existing_row["constraint_overrides"]
    assert update_call.args[4] == existing_row["cap_overrides"]
    assert update_call.args[5] == ["transfer"]


def test_put_agent_explicit_null_constraint_and_cap_overrides_clear_to_empty_dict():
    """Sending explicit null for constraint_overrides or cap_overrides clears them to '{}'."""
    existing_row = _make_agent_row(tool_overrides=None)
    updated_row = _make_agent_row(constraint_overrides="{}", cap_overrides="{}", tool_overrides=None)

    conn = MagicMock()
    conn.fetchrow = AsyncMock(side_effect=[existing_row, updated_row])
    client = _make_client()

    with (
        patch("app.routes.agent_instances.get_pool", return_value=_fake_pool(conn)),
        patch("app.routes.agent_instances.cache_agent_instance", new_callable=AsyncMock) as mock_cache,
        patch("app.routes.agent_instances.publish_config_update", new_callable=AsyncMock) as mock_pub,
        patch("app.routes.agent_instances.log_system_action", new_callable=AsyncMock),
    ):
        resp = client.put(
            "/api/v1/agents/agent-1",
            json={"constraint_overrides": None, "cap_overrides": None},
        )

    assert resp.status_code == 200
    body = resp.json()
    assert body["constraint_overrides"] == {}
    assert body["cap_overrides"] == {}

    update_call = conn.fetchrow.await_args_list[1]
    assert update_call.args[3] == "{}"
    assert update_call.args[4] == "{}"
    assert update_call.args[5] is None
    mock_cache.assert_awaited_once_with("agent-1")
    mock_pub.assert_awaited_once_with("instance", "agent-1")


def test_put_agent_empty_list_tool_overrides_sets_empty_list_not_null():
    """Sending {"tool_overrides": []} must store [] (0 tools), distinct from null (Inherit All)."""
    existing_row = _make_agent_row(tool_overrides=["transfer"])
    updated_row = _make_agent_row(tool_overrides=[])

    conn = MagicMock()
    conn.fetchrow = AsyncMock(side_effect=[existing_row, updated_row])
    client = _make_client()

    with (
        patch("app.routes.agent_instances.get_pool", return_value=_fake_pool(conn)),
        patch("app.routes.agent_instances.cache_agent_instance", new_callable=AsyncMock),
        patch("app.routes.agent_instances.publish_config_update", new_callable=AsyncMock),
        patch("app.routes.agent_instances.log_system_action", new_callable=AsyncMock),
    ):
        resp = client.put("/api/v1/agents/agent-1", json={"tool_overrides": []})

    assert resp.status_code == 200
    assert resp.json()["tool_overrides"] == []
    update_call = conn.fetchrow.await_args_list[1]
    assert update_call.args[5] == []
