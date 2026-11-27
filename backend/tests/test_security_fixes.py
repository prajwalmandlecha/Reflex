"""Regression tests for security, governance, and UI-backend fixes."""

from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, MagicMock, patch

import pytest
from fastapi import HTTPException

from datetime import datetime, timezone
from app.models.agent_class import AgentClassUpdate
from app.models.guardrail import GuardrailManifest, GuardrailMetadata, GuardrailPermissions, GuardrailValidateResponse
from app.models.policy import PolicyUpdate
from app.routes import agent_classes as agent_classes_routes
from app.routes import policies as policies_routes
from app.routes import tokens as tokens_routes
from app.routes import websockets as ws_routes
from app.services.config_propagation import inject_class_caps
from app.services.constraint_validation import validate_class_config
from app.services.guardrails import split_and_apply_manifest
from app.services.mcp_discovery import validate_downstream_url
from app.services.openapi_ingestion import parse_openapi_spec
from app.services.policy_engine import visual_rules_to_rego


def _fake_pool(conn):
    @asynccontextmanager
    async def _acquire():
        yield conn

    pool = MagicMock()
    pool.acquire = _acquire
    return pool


def test_visual_rules_to_rego_default_deny_and_operators():
    rules = [
        {
            "name": "Allow small USD",
            "action": "transfer_money",
            "effect": "allow",
            "conditions": [
                {"field": "currency", "operator": "in", "value": "USD, EUR"},
                {"field": "memo", "operator": "regex_allow", "value": "^PAY-[0-9]+$"},
            ],
        },
        {
            "name": "Overnight block",
            "action": "transfer_money",
            "effect": "deny",
            "conditions": [
                {"field": "schedule", "operator": "outside_hours", "value": "22:00-06:00"},
            ],
        },
    ]
    rego = visual_rules_to_rego(rules, target_id="cls1", scope="class", limits={"transfer_money": {"params": {"amount": {"max": 500}}}})
    assert "default allow := false" in rego
    assert "default allow := true" not in rego
    assert 'in ["USD", "EUR"]' in rego
    assert 'regex.match("^PAY-[0-9]+$"' in rego
    # Overnight window 22:00-06:00 -> blocked strictly when m > 360 AND m < 1320
    assert "m > 360" in rego
    assert "m < 1320" in rego
    assert "abs(to_number(pv)) > 500" in rego


def test_visual_rules_to_rego_rejects_bad_effect_and_operator():
    with pytest.raises(ValueError, match="invalid effect"):
        visual_rules_to_rego([{"action": "t", "effect": "permit", "conditions": []}])

    with pytest.raises(ValueError, match="unsupported operator"):
        visual_rules_to_rego([{"action": "t", "effect": "deny", "conditions": [{"field": "a", "operator": "eval", "value": "1"}]}])

    deny_regex = visual_rules_to_rego(
        [{"action": "t", "effect": "deny", "conditions": [{"field": "a", "operator": "regex_allow", "value": "^ok$"}]}]
    )
    assert 'not regex.match("^ok$"' in deny_regex


@pytest.mark.asyncio
async def test_constraint_validation_rejects_booleans_negatives_and_bad_windows():
    tool_schemas = {
        "transfer_money": {"input_schema": {"properties": {"amount_cents": {"type": "integer"}}}},
    }
    with patch("app.services.constraint_validation._load_tool_schemas", AsyncMock(return_value=tool_schemas)):
        errs = await validate_class_config(
            ["transfer_money"],
            {
                "transfer_money": {
                    "rate_limit": {"max_calls": True, "window_seconds": -5},
                    "time_window": {"start": "09:00"},
                    "params": {"amount_cents": {"max": -10, "daily_cents": False}},
                    "shared_caps": [{"scope": "class", "window": "daily", "param": "amount_cents", "limit_cents": 0}],
                    "shared_rate_limits": [{"scope": "class", "max_calls": 0, "window_seconds": 60}],
                }
            },
        )
    assert len(errs) >= 5

    with patch("app.services.constraint_validation._load_tool_schemas", AsyncMock(return_value=tool_schemas)):
        ok_errs = await validate_class_config(
            ["transfer_money"],
            {
                "transfer_money": {
                    "rate_limit": {"max_calls": 10, "window_seconds": 60},
                    "time_window": {"start": "09:00", "end": "17:00"},
                    "params": {"amount_cents": {"max": 50000, "daily_cents": 100000}},
                    "shared_caps": [{"scope": "class", "window": "daily", "param": "amount_cents", "limit_cents": 200000}],
                    "shared_rate_limits": [{"scope": "class", "max_calls": 20, "window_seconds": 60}],
                }
            },
        )
    assert ok_errs == []


def test_inject_class_caps_handles_cents_suffix_correctly():
    schemas = {
        "pay_cents": {"schema": {"properties": {"amount_cents": {"type": "integer"}}}},
        "pay_dollars": {"schema": {"properties": {"amount": {"type": "number"}}}},
    }
    caps = {"per_transaction": {"max_amount_cents": 50000}, "daily": {"amount_cents": 100000}}
    out = inject_class_caps({}, caps, schemas, ["pay_cents", "pay_dollars"])
    assert out["pay_cents"]["params"]["amount_cents"]["max"] == 50000.0
    assert out["pay_dollars"]["params"]["amount"]["max"] == 500.0


def test_openapi_rejects_yaml_aliases_and_oversized_specs():
    bomb = "a: &a [1, 2]\nb: *a\n"
    with pytest.raises(ValueError, match="aliases"):
        parse_openapi_spec(bomb)

    huge = "x" * (2 * 1024 * 1024 + 10)
    with pytest.raises(ValueError, match="maximum size"):
        parse_openapi_spec(huge)


def test_ssrf_validation_blocks_schemes_and_metadata():
    with pytest.raises(ValueError):
        validate_downstream_url("file:///etc/passwd")
    with pytest.raises(ValueError):
        validate_downstream_url("http://169.254.169.254/latest/meta-data/")
    assert validate_downstream_url("https://api.example.com/mcp") == "https://api.example.com/mcp"


@pytest.mark.asyncio
async def test_mint_token_enforces_agent_class_id():
    conn = MagicMock()
    conn.fetchrow = AsyncMock(return_value={"id": "bot-1", "class_id": "payments", "status": "active"})
    with patch("app.routes.tokens.get_pool", return_value=_fake_pool(conn)):
        with pytest.raises(HTTPException) as exc:
            await tokens_routes.mint_token(
                payload={"agent_id": "bot-1", "agent_kind": "admin"},
                current_user={"id": "u1", "email": "op@reflex.local", "role": "operator"},
            )
        assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_update_policy_checks_existing_global_scope_before_update():
    conn = MagicMock()
    conn.fetchrow = AsyncMock(return_value={"id": 1, "name": "default", "scope": "global", "target_id": None, "status": "active"})
    with patch("app.routes.policies.get_pool", return_value=_fake_pool(conn)):
        with pytest.raises(HTTPException) as exc:
            await policies_routes.update_policy(
                policy_id=1,
                p=PolicyUpdate(rego_source="package agp.authz\nimport rego.v1\ndefault allow := false"),
                current_user={"id": "u1", "email": "op@reflex.local", "role": "operator"},
            )
        assert exc.value.status_code == 403


@pytest.mark.asyncio
async def test_update_agent_class_deletes_stale_guardrail_when_empty():
    conn = MagicMock()
    conn.fetchrow = AsyncMock(
        side_effect=[
            {
                "id": "bot-cls",
                "name": "Bot",
                "description": "",
                "default_allowed_tools": ["t1"],
                "default_constraints": {},
                "default_caps": {},
                "default_rules": [],
                "status": "active",
            },
            {
                "id": "bot-cls",
                "name": "Bot",
                "description": "",
                "default_allowed_tools": ["t1"],
                "default_constraints": {},
                "default_caps": {},
                "default_rules": [],
                "status": "active",
                "created_at": "2026-01-01T00:00:00Z",
                "updated_at": "2026-01-01T00:00:00Z",
            },
        ]
    )
    conn.fetchval = AsyncMock(return_value=0)
    conn.execute = AsyncMock()
    with (
        patch("app.routes.agent_classes.get_pool", return_value=_fake_pool(conn)),
        patch("app.routes.agent_classes.validate_class_config", AsyncMock(return_value=[])),
        patch("app.routes.agent_classes.cache_active_policies", AsyncMock()),
        patch("app.routes.agent_classes.cache_agent_class", AsyncMock()),
        patch("app.routes.agent_classes.publish_config_update", AsyncMock()),
        patch("app.routes.agent_classes.log_system_action", AsyncMock()),
    ):
        await agent_classes_routes.update_agent_class(
            "bot-cls",
            AgentClassUpdate(default_constraints={}, default_rules=[]),
            current_user={"id": "u1", "email": "admin@reflex.local", "role": "admin"},
        )
    executed_sqls = [call.args[0] for call in conn.execute.await_args_list]
    assert any("DELETE FROM policies" in sql for sql in executed_sqls)


@pytest.mark.asyncio
async def test_class_guardrail_import_does_not_reset_global_tool_redactions():
    @asynccontextmanager
    async def _tx():
        yield

    conn = MagicMock()
    conn.transaction = _tx
    conn.fetchval = AsyncMock(return_value=1)
    manifest = GuardrailManifest(
        metadata=GuardrailMetadata(name="c", scope="class", target_id="cls-1"),
        permissions=GuardrailPermissions(allowed_tools=["t1"]),
    )
    conn.fetchrow = AsyncMock(
        return_value={
            "id": 1,
            "scope": "class",
            "target_id": "cls-1",
            "version": 1,
            "manifest": manifest.model_dump_json(exclude_none=True),
            "changed_by": "u1",
            "change_summary": "test",
            "created_at": datetime.now(timezone.utc),
        }
    )
    conn.execute = AsyncMock()
    with (
        patch("app.services.guardrails.get_pool", return_value=_fake_pool(conn)),
        patch(
            "app.services.guardrails.validate_manifest",
            AsyncMock(return_value=GuardrailValidateResponse(valid=True, errors=[], warnings=[])),
        ),
        patch("app.services.guardrails.cache_agent_class", AsyncMock()),
        patch("app.services.guardrails.cache_active_policies", AsyncMock()),
        patch("app.services.guardrails.publish_config_update", AsyncMock()),
    ):
        await split_and_apply_manifest(manifest, changed_by="u1")
    executed_sqls = [call.args[0] for call in conn.execute.await_args_list]
    assert not any("UPDATE tools SET redact_request_keys" in sql for sql in executed_sqls)


@pytest.mark.asyncio
async def test_websocket_rbac_closes_unauthorized_or_unknown_role():
    ws = MagicMock()
    ws.query_params = {"token": "bad"}
    ws.accept = AsyncMock()
    ws.close = AsyncMock()
    with patch("app.routes.websockets.validate_ws_token_session", AsyncMock(return_value=None)):
        assert await ws_routes._authenticated_connect(ws, "activity") is None
    ws.close.assert_awaited_once_with(code=4401, reason="Unauthorized")

    ws2 = MagicMock()
    ws2.query_params = {"token": "weirdrole"}
    ws2.accept = AsyncMock()
    ws2.close = AsyncMock()
    with patch("app.routes.websockets.validate_ws_token_session", AsyncMock(return_value={"id": "u1", "role": "guest"})):
        assert await ws_routes._authenticated_connect(ws2, "activity") is None
    ws2.close.assert_awaited_once_with(code=4403, reason="Forbidden")
