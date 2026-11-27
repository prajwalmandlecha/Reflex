"""Unit tests validating the Phase 1, Phase 2, and Phase 3 backend fixes."""

import json
from unittest.mock import AsyncMock, MagicMock, patch
import jwt
import pytest

from app.config import settings
from app.event_processor import format_activity_event, format_alert_item
from app.routes.tokens import create_agent_jwt
from app.services.config_propagation import (
    cache_agent_class,
    load_fleet_caps,
    load_fleet_rate_limits,
)


def test_create_agent_jwt_includes_jti():
    """Verify that minted agent tokens contain a unique jti claim."""
    token1 = create_agent_jwt("agent-001", "class-a", 1)
    token2 = create_agent_jwt("agent-001", "class-a", 1)

    payload1 = jwt.decode(token1, settings.jwt_secret, algorithms=["HS256"])
    payload2 = jwt.decode(token2, settings.jwt_secret, algorithms=["HS256"])

    assert "jti" in payload1
    assert "jti" in payload2
    assert payload1["jti"] != payload2["jti"], "Tokens should have unique jti values"
    assert payload1["agent_id"] == "agent-001"
    assert payload1["agent_kind"] == "class-a"


def test_format_activity_event():
    """Verify that raw gateway events are formatted into frontend-compatible ActivityEvent."""
    raw_event = {
        "agent_id": "test-agent",
        "agent_class_id": "test-class",
        "tool": "transfer_funds",
        "decision": "deny",
        "deny_stage": "spend",
        "deny_rule": "max_daily",
        "reason": "Exceeded daily cap",
        "latency": {"total_ms": 12.5, "governance_overhead_ms": 1.2},
    }

    formatted = format_activity_event(raw_event)
    assert formatted["id"].startswith("act_")
    assert formatted["agentId"] == "test-agent"
    assert formatted["agent_id"] == "test-agent"
    assert formatted["agentClass"] == "test-class"
    assert formatted["action"] == "transfer_funds"
    assert formatted["tool"] == "transfer_funds"
    assert formatted["decision"] == "deny"
    assert formatted["latencyMs"] == 12.5
    assert formatted["total_latency_ms"] == 12.5
    assert formatted["governance_overhead_ms"] == 1.2


def test_format_alert_item_emergency_stop():
    """Verify AlertItem formatting for fleet emergency stop."""
    raw_event = {
        "type": "halt_fleet",
        "reason": "Operator triggered fleet stop",
    }
    alert = format_alert_item(raw_event)
    assert alert["id"].startswith("alt_")
    assert alert["severity"] == "critical"
    assert alert["category"] == "emergency_stop"
    assert alert["title"] == "Fleet Emergency Stop"
    assert "halted by operator" in alert["detail"].lower() or "operator" in alert["detail"].lower()
    assert alert["source"] == "fleet"


def test_format_alert_item_spend_cap():
    """Verify AlertItem formatting for spend cap breaches."""
    raw_event = {
        "agent_id": "agent-xyz",
        "tool": "wire_transfer",
        "decision": "deny",
        "deny_stage": "spend",
        "reason": "Daily limit reached",
    }
    alert = format_alert_item(raw_event)
    assert alert["id"].startswith("alt_")
    assert alert["severity"] == "warning"
    assert alert["category"] == "cap_breach"
    assert "wire_transfer" in alert["title"]
    assert "Daily limit reached" in alert["detail"]


@pytest.mark.asyncio
async def test_load_fleet_caps_reuses_conn():
    """Verify load_fleet_caps reuses active conn without querying pool."""
    mock_conn = AsyncMock()
    mock_conn.fetchrow.return_value = {"caps": json.dumps({"transfer": [{"limit_cents": 500}]})}

    caps = await load_fleet_caps(conn=mock_conn)
    assert "transfer" in caps
    mock_conn.fetchrow.assert_awaited_once_with("SELECT caps FROM fleet_caps WHERE id = 1")


@pytest.mark.asyncio
async def test_load_fleet_rate_limits_reuses_conn():
    """Verify load_fleet_rate_limits reuses active conn without querying pool."""
    mock_conn = AsyncMock()
    mock_conn.fetchrow.return_value = {"rate_limits": json.dumps({"transfer": [{"max_calls": 10}]})}

    limits = await load_fleet_rate_limits(conn=mock_conn)
    assert "transfer" in limits
    mock_conn.fetchrow.assert_awaited_once_with("SELECT rate_limits FROM fleet_caps WHERE id = 1")


@pytest.mark.asyncio
async def test_cache_agent_class_reuses_conn_and_does_not_deadlock():
    """Verify cache_agent_class reuses the provided conn for instances and caps."""
    mock_conn = AsyncMock()
    mock_conn.fetchrow.side_effect = [
        # 1. agent_classes row
        {
            "id": "class-1",
            "name": "Class One",
            "default_allowed_tools": ["tool_a"],
            "default_constraints": "{}",
            "default_caps": "{}",
            "status": "active",
        },
        # 2. agent_instances row for child
        {
            "id": "inst-1",
            "class_id": "class-1",
            "status": "active",
            "constraint_overrides": "{}",
            "tool_overrides": None,
            "default_allowed_tools": ["tool_a"],
            "default_constraints": "{}",
        },
        # 3. fleet_caps
        {"caps": "{}"},
        # 4. fleet_rate_limits
        {"rate_limits": "{}"},
    ]
    mock_conn.fetch.side_effect = [
        # inst_rows
        [{"id": "inst-1"}],
        # tool_rows
        [{"name": "tool_a", "input_schema": "{}"}],
    ]

    mock_redis = AsyncMock()
    with patch("app.services.config_propagation.get_redis", return_value=mock_redis):
        await cache_agent_class("class-1", conn=mock_conn)

    assert mock_redis.set.await_count == 2
    # Verify both class and instance keys were set in Redis
    call_keys = [c.args[0] for c in mock_redis.set.await_args_list]
    assert "agp:class:class-1" in call_keys
    assert "agp:inst:inst-1" in call_keys


def test_agent_class_model_default_rules():
    """Verify AgentClass models support default_rules list of dicts."""
    from datetime import datetime, timezone
    from app.models.agent_class import (
        AgentClassBase,
        AgentClassCreate,
        AgentClassResponse,
        AgentClassUpdate,
    )

    # 1. Base model default
    base = AgentClassBase(name="test")
    assert base.default_rules == []

    # 2. Create model with rules
    rules = [
        {
            "name": "Block High Transfers",
            "action": "transfer_funds",
            "effect": "deny",
            "conditions": [{"field": "amount_cents", "operator": "gt", "value": 500000}],
        }
    ]
    created = AgentClassCreate(name="finance", default_rules=rules)
    assert created.default_rules == rules

    # 3. Update model with rules
    update = AgentClassUpdate(default_rules=rules)
    assert update.default_rules == rules

    # 4. Response model
    now = datetime.now(timezone.utc)
    res = AgentClassResponse(
        id="finance",
        name="Finance",
        created_at=now,
        updated_at=now,
        default_rules=rules,
    )
    assert res.default_rules == rules


def test_expand_rules_single_and_multi_action():
    """Verify _expand_rules expands multi-action and single-action rules into individual action rules."""
    from app.routes.agent_classes import _expand_rules as class_expand
    from app.routes.fleet_caps import _expand_rules as fleet_expand

    rules = [
        {
            "name": "Single Tool",
            "action": "tool_a",
            "effect": "deny",
            "conditions": [{"field": "x", "operator": "eq", "value": 1}],
        },
        {
            "name": "Multi Tool",
            "actions": ["tool_b", "tool_c"],
            "effect": "deny",
            "conditions": [{"field": "y", "operator": "gt", "value": 10}],
        },
    ]

    for expand_fn in (class_expand, fleet_expand):
        expanded = expand_fn(rules)
        assert len(expanded) == 3
        actions = [r["action"] for r in expanded]
        assert actions == ["tool_a", "tool_b", "tool_c"]
        for r in expanded:
            assert "actions" not in r


def test_visual_rules_rego_compilation_for_class_and_fleet():
    """Verify visual rules and parameter ceilings compile into valid Rego rules with deny reasons."""
    from app.services.policy_engine import visual_rules_to_rego

    rules = [
        {
            "name": "Block Wire Transfer",
            "action": "wire_transfer",
            "effect": "deny",
            "conditions": [{"field": "amount", "operator": "gt", "value": 1000}],
        }
    ]
    constraints = {"wire_transfer": {"params": {"amount": {"max": 5000}}}}

    # Class scope
    class_rego = visual_rules_to_rego(rules, target_id="finance_bot", scope="class", limits=constraints)
    assert "package agp.authz" in class_rego
    assert 'input.action == "wire_transfer"' in class_rego
    assert 'input.agent_kind == "finance_bot"' in class_rego
    assert "deny_reason contains" in class_rego
    assert "Block Wire Transfer" in class_rego
    assert "ceiling" in class_rego.lower()

    # Global scope
    global_rego = visual_rules_to_rego(rules, target_id=None, scope="global", limits=constraints)
    assert "package agp.authz" in global_rego
    assert 'input.action == "wire_transfer"' in global_rego
    assert "agent_kind" not in global_rego
    assert "deny_reason contains" in global_rego


@pytest.mark.asyncio
async def test_create_agent_class_compiles_policy_and_snapshots():
    """Verify create_agent_class inserts default_rules, compiles Rego policy, and creates snapshot."""
    from app.models.agent_class import AgentClassCreate
    from app.routes.agent_classes import create_agent_class

    rules = [{"name": "R1", "action": "tool1", "effect": "deny", "conditions": []}]
    constraints = {"tool1": {"rate_limit": {"max_calls": 5, "window_seconds": 60}}}
    cls_payload = AgentClassCreate(
        id="class-test",
        name="Class Test",
        default_rules=rules,
        default_constraints=constraints,
    )

    mock_row = {
        "id": "class-test",
        "name": "Class Test",
        "description": "",
        "default_allowed_tools": [],
        "default_constraints": json.dumps(constraints),
        "default_caps": "{}",
        "default_rules": json.dumps(rules),
        "status": "active",
        "created_at": "2026-01-01T00:00:00Z",
        "updated_at": "2026-01-01T00:00:00Z",
    }

    mock_conn = AsyncMock()
    mock_conn.fetchrow.return_value = mock_row
    mock_pool = MagicMock()
    mock_pool.acquire.return_value.__aenter__.return_value = mock_conn

    with (
        patch("app.routes.agent_classes.get_pool", return_value=mock_pool),
        patch("app.routes.agent_classes.validate_class_config", return_value=[]),
        patch("app.routes.agent_classes.cache_agent_class", new_callable=AsyncMock),
        patch("app.routes.agent_classes.cache_active_policies", new_callable=AsyncMock),
        patch("app.routes.agent_classes.publish_config_update", new_callable=AsyncMock),
        patch("app.routes.agent_classes.log_system_action", new_callable=AsyncMock),
        patch("app.routes.agent_classes.create_snapshot", new_callable=AsyncMock) as mock_snap,
    ):
        res = await create_agent_class(cls_payload, current_user={"email": "admin@example.com"})

    assert res.id == "class-test"
    assert res.default_rules == rules
    # Check that policies upsert was executed
    executed_sqls = [c.args[0] for c in mock_conn.execute.await_args_list]
    assert any("INSERT INTO policies" in sql for sql in executed_sqls)
    # Check that create_snapshot was called for the class
    mock_snap.assert_awaited_once_with(
        "class",
        "class-test",
        changed_by="admin@example.com",
        change_summary="Created agent class 'Class Test'",
    )


@pytest.mark.asyncio
async def test_update_fleet_caps_compiles_global_policy_and_snapshots():
    """Verify update_fleet_caps updates fleet_rules, compiles global Rego policy, and creates snapshot."""
    from app.routes.fleet_caps import update_fleet_caps

    rules = [{"name": "Global Rule", "action": "pay", "effect": "deny", "conditions": []}]
    payload = {
        "caps": {"pay": [{"param": "amount", "limit_cents": 100000}]},
        "rate_limits": {},
        "fleet_rules": rules,
    }

    mock_conn = AsyncMock()
    mock_pool = MagicMock()
    mock_pool.acquire.return_value.__aenter__.return_value = mock_conn

    with (
        patch("app.routes.fleet_caps.get_pool", return_value=mock_pool),
        patch("app.routes.fleet_caps.validate_fleet_caps", return_value=[]),
        patch("app.routes.fleet_caps.validate_fleet_rate_limits", return_value=[]),
        patch("app.routes.fleet_caps._repropagate_all_instances", new_callable=AsyncMock),
        patch("app.routes.fleet_caps.cache_active_policies", new_callable=AsyncMock),
        patch("app.routes.fleet_caps.publish_config_update", new_callable=AsyncMock),
        patch("app.routes.fleet_caps.log_system_action", new_callable=AsyncMock),
        patch("app.routes.fleet_caps.create_snapshot", new_callable=AsyncMock) as mock_snap,
    ):
        res = await update_fleet_caps(payload, current_user={"email": "admin@example.com", "role": "admin"})

    assert res["fleet_rules"] == rules
    # Check that policies upsert was executed
    executed_sqls = [c.args[0] for c in mock_conn.execute.await_args_list]
    assert any("INSERT INTO policies" in sql and "'global_guardrail'" in sql for sql in executed_sqls)
    # Check that create_snapshot was called for global scope
    mock_snap.assert_awaited_once_with(
        "global",
        target_id=None,
        changed_by="admin@example.com",
        change_summary="Updated fleet defaults (caps, rate limits, rules)",
    )


def test_audit_entry_hash_matches_gateway_format_and_v1_fallback():
    """Verify _compute_entry_hash supports current gateway hashContent and v1 fallback."""
    from datetime import datetime, timezone
    from app.routes.audit import _compute_entry_hash

    row = {
        "ts": datetime(2026, 8, 19, 12, 0, 0, 123456, tzinfo=timezone.utc),
        "agent_id": "pay-agent-01",
        "agent_class_id": "payments",
        "action": "transfer_money",
        "bank_connection_id": "fun-bank",
        "params": {"amount": 250, "to": "acct-9"},
        "response_data": {"status": "ok"},
        "decision": "allow",
        "deny_stage": "",
        "deny_rule": "",
        "deny_ref": "",
        "governance_overhead_ms": 0.42,
        "reason": "allowed",
    }
    current_digest = _compute_entry_hash("00" * 32, row, fmt="current")
    v1_digest = _compute_entry_hash("00" * 32, row, fmt="v1")
    assert current_digest != v1_digest
    assert len(current_digest) == 64

    # Must match Go's gateway/internal/audit/hash_test.go computeHash output byte-for-byte
    assert current_digest == "e0b1d1ddc7d21a3957597fe54d63b57d951187b80f0289afc37fa88072be44a3"


@pytest.mark.asyncio
async def test_assemble_manifest_handles_record_without_get():
    """Ensure assemble_manifest works on asyncpg-like Records that do not implement .get()."""
    from app.services.guardrails import assemble_manifest

    class RecordLike:
        def __init__(self, data: dict):
            self._data = data

        def __getitem__(self, key):
            return self._data[key]

        def __contains__(self, key):
            return key in self._data

        def keys(self):
            return self._data.keys()

    default_rules = [{"name": "Rule A", "action": "*", "effect": "deny", "conditions": []}]
    mock_conn = AsyncMock()
    mock_conn.fetchrow.side_effect = [
        RecordLike({"version": 2, "manifest": "{}"}),
        RecordLike({
            "id": "payments",
            "name": "Payments",
            "description": "",
            "default_allowed_tools": ["transfer_money"],
            "default_constraints": "{}",
            "default_caps": "{}",
            "default_rules": json.dumps(default_rules),
        }),
    ]
    mock_conn.fetch.side_effect = [
        [],  # policy_rows (empty -> falls back to default_rules)
        [],  # tools redaction query
    ]
    mock_pool = MagicMock()
    mock_pool.acquire.return_value.__aenter__.return_value = mock_conn

    with patch("app.services.guardrails.get_pool", return_value=mock_pool):
        manifest = await assemble_manifest("class", "payments")
    assert len(manifest.rules) == 1
    assert manifest.rules[0].name == "Rule A"

    # Global fallback with fleet_rules on RecordLike
    mock_conn.fetchrow.side_effect = [
        RecordLike({"version": 1, "manifest": "{}"}),
        RecordLike({"caps": "{}", "rate_limits": "{}", "fleet_rules": json.dumps(default_rules)}),
    ]
    mock_conn.fetch.side_effect = [[]]
    with patch("app.services.guardrails.get_pool", return_value=mock_pool):
        global_manifest = await assemble_manifest("global", None)
    assert len(global_manifest.rules) == 1
    assert global_manifest.rules[0].name == "Rule A"


@pytest.mark.asyncio
async def test_validate_manifest_expands_groups():
    """Verify validate_manifest compiles grouped rules instead of unexpanded group names."""
    from app.models.guardrail import (
        GuardrailManifest,
        GuardrailMetadata,
        GuardrailPermissions,
        GuardrailRule,
    )
    from app.services.guardrails import validate_manifest

    manifest = GuardrailManifest(
        schema_version="1.0",
        metadata=GuardrailMetadata(name="Grp Test", scope="class", target_id="pay"),
        permissions=GuardrailPermissions(allowed_tools=["wire_a", "wire_b"]),
        groups={"wires": ["wire_a", "wire_b"]},
        rules=[GuardrailRule(name="Block wires", action="wires", effect="deny", conditions=[])],
    )
    with patch("app.services.guardrails.validate_rego", new_callable=AsyncMock, return_value=(True, [])):
        res = await validate_manifest(manifest)
    assert res.valid is True
    assert 'input.action == "wire_a"' in res.compiled_rego
    assert 'input.action == "wire_b"' in res.compiled_rego
    assert 'input.action == "wires"' not in res.compiled_rego


@pytest.mark.asyncio
async def test_policies_update_delete_and_dry_run_fixes():
    """Verify policy update snapshot uses resolved scope/target/name, delete snapshots once, and dry-run reads allowed."""
    from datetime import datetime, timezone
    from app.models.policy import PolicyDryRunRequest, PolicyUpdate
    from app.routes.policies import delete_policy, dry_run_policy, update_policy

    now = datetime.now(timezone.utc)
    existing = {
        "id": 7,
        "name": "payments_guardrail",
        "scope": "class",
        "target_id": "payments",
        "type": "rego",
        "version": 1,
        "rego_source": "package agp.authz\ndefault allow := false",
        "visual_rules": "[]",
        "status": "draft",
        "created_at": now,
        "updated_at": now,
    }
    updated_row = {**existing, "version": 2, "status": "active"}

    mock_conn = AsyncMock()
    mock_conn.fetchrow.side_effect = [existing, updated_row, existing]
    mock_pool = MagicMock()
    mock_pool.acquire.return_value.__aenter__.return_value = mock_conn

    with (
        patch("app.routes.policies.get_pool", return_value=mock_pool),
        patch("app.routes.policies.log_system_action", new_callable=AsyncMock),
        patch("app.routes.policies.cache_active_policies", new_callable=AsyncMock),
        patch("app.routes.policies.publish_config_update", new_callable=AsyncMock),
        patch("app.routes.policies.create_snapshot", new_callable=AsyncMock) as mock_snap,
    ):
        await update_policy(7, PolicyUpdate(status="active"), {"email": "op@reflex.local", "role": "operator"})
        mock_snap.assert_awaited_once_with(
            "class",
            "payments",
            changed_by="op@reflex.local",
            change_summary="Policy 'payments_guardrail' updated",
        )

        mock_snap.reset_mock()
        await delete_policy(7, {"email": "op@reflex.local", "role": "operator"})
        assert mock_snap.await_count == 1

    # Dry-run must read 'allowed', not 'allow'
    mock_conn2 = AsyncMock()
    mock_conn2.fetch.return_value = [
        {"agent_id": "a1", "agent_class_id": "payments", "action": "transfer", "params": {"amount": 10}, "decision": "deny"}
    ]
    mock_pool2 = MagicMock()
    mock_pool2.acquire.return_value.__aenter__.return_value = mock_conn2
    with (
        patch("app.routes.policies.get_pool", return_value=mock_pool2),
        patch(
            "app.routes.policies.evaluate_rego_testcase",
            new_callable=AsyncMock,
            return_value={"allowed": True, "decision": "ALLOW", "reasons": []},
        ),
    ):
        dry_res = await dry_run_policy(
            PolicyDryRunRequest(rego_source="package agp.authz\ndefault allow := true", sample_size=1),
            {"role": "operator"},
        )
    assert dry_res.total_evaluated == 1
    assert dry_res.denied_to_allowed == 1


@pytest.mark.asyncio
async def test_guardrails_routes_handle_combined_class_scope():
    """Verify export_guardrail and get_guardrail_versions normalize 'class:<id>' paths."""
    from app.models.guardrail import GuardrailManifest, GuardrailMetadata, GuardrailPermissions
    from app.routes.guardrails import export_guardrail, get_guardrail_versions

    sample = GuardrailManifest(
        schema_version="1.0",
        metadata=GuardrailMetadata(name="Pay", scope="class", target_id="payments"),
        permissions=GuardrailPermissions(allowed_tools=["t1"]),
    )
    with patch("app.routes.guardrails.assemble_manifest", new_callable=AsyncMock, return_value=sample) as mock_asm:
        res = await export_guardrail("class:payments", None, format="json", current_user={"role": "admin"})
    mock_asm.assert_awaited_once_with("class", "payments")
    assert res["metadata"]["target_id"] == "payments"

    with patch("app.routes.guardrails.list_versions", new_callable=AsyncMock, return_value=[]) as mock_lv:
        vers = await get_guardrail_versions("class:payments", None, current_user={"role": "admin"})
    mock_lv.assert_awaited_once_with("class", "payments")
    assert vers == []


@pytest.mark.asyncio
async def test_delete_agent_deletes_inst_key_and_internal_config_injects_class_caps():
    """Verify delete_agent_instance clears agp:inst:{id} and internal fallback matches cache_agent_instance."""
    from app.routes.agent_instances import delete_agent_instance
    from app.routes.internal import get_agent_internal_config

    mock_conn = AsyncMock()
    mock_conn.execute.return_value = "DELETE 1"
    mock_pool = MagicMock()
    mock_pool.acquire.return_value.__aenter__.return_value = mock_conn
    mock_redis = AsyncMock()

    with (
        patch("app.routes.agent_instances.get_pool", return_value=mock_pool),
        patch("app.routes.agent_instances.get_redis", return_value=mock_redis),
        patch("app.routes.agent_instances.publish_config_update", new_callable=AsyncMock),
        patch("app.routes.agent_instances.log_system_action", new_callable=AsyncMock),
    ):
        await delete_agent_instance("agent-99", {"email": "op@reflex.local"})

    deleted_keys = [c.args[0] for c in mock_redis.delete.await_args_list]
    assert "agp:inst:agent-99" in deleted_keys
    assert "agp:agent:agent-99" not in deleted_keys

    # Internal config fallback normalizes legacy constraints + injects default_caps
    mock_conn2 = AsyncMock()
    mock_conn2.fetchrow.side_effect = [
        {
            "id": "agent-99",
            "class_id": "payments",
            "status": "active",
            "constraint_overrides": "{}",
            "tool_overrides": None,
            "default_allowed_tools": ["pay"],
            "default_constraints": json.dumps({"pay": {"max_amount": 500}}),
            "default_caps": json.dumps({"daily": {"amount_cents": 200000}}),
        },
        {"caps": "{}"},
        {"rate_limits": "{}"},
    ]
    mock_conn2.fetch.return_value = [
        {"name": "pay", "input_schema": json.dumps({"required": ["amount"], "properties": {"amount": {"type": "number"}}})}
    ]
    mock_pool2 = MagicMock()
    mock_pool2.acquire.return_value.__aenter__.return_value = mock_conn2

    with (
        patch("app.routes.internal.get_pool", return_value=mock_pool2),
        patch("app.routes.internal.cache_agent_instance", new_callable=AsyncMock),
    ):
        cfg = await get_agent_internal_config("agent-99", None)

    pay_params = cfg["effective_constraints"]["pay"]["params"]["amount"]
    assert pay_params["max"] == 500.0
    assert pay_params["daily_cents"] == 200000.0
    assert cfg["tool_schemas"]["pay"]["required"] == ["amount"]


@pytest.mark.asyncio
async def test_serialize_tool_summary_and_sync_error_status():
    """Verify tool serialization includes redaction keys and failed sync keeps error status."""
    from datetime import datetime, timezone
    from app.routes.bank_connections import sync_bank_connection
    from app.services.config_propagation import serialize_tool_summary

    summary = serialize_tool_summary({
        "id": 12,
        "name": "transfer",
        "description": "Transfer",
        "input_schema": "{}",
        "exposed": True,
        "sensitive_response": True,
        "redact_request_keys": '["pin"]',
        "redact_response_keys": ["iban"],
    })
    assert summary["sensitive_response"] is True
    assert summary["redact_request_keys"] == ["pin"]
    assert summary["redact_response_keys"] == ["iban"]

    now = datetime.now(timezone.utc)
    mock_conn = AsyncMock()
    mock_conn.fetchrow.side_effect = [
        {
            "id": "bank-1",
            "name": "Bank One",
            "source_type": "native_mcp",
            "mcp_url": "http://bad:9999/mcp",
            "base_url": None,
            "openapi_spec": None,
            "credential_type": "none",
        },
        {
            "id": "bank-1",
            "name": "Bank One",
            "source_type": "native_mcp",
            "mcp_url": "http://bad:9999/mcp",
            "base_url": None,
            "openapi_spec": None,
            "credential_type": "none",
            "status": "error",
            "sensitive_response": False,
            "created_at": now,
            "updated_at": now,
        },
    ]
    mock_conn.fetch.side_effect = [
        [
            {
                "id": 1,
                "name": "transfer",
                "description": "t",
                "input_schema": "{}",
                "exposed": True,
                "sensitive_response": False,
                "redact_request_keys": ["ssn"],
                "redact_response_keys": [],
            }
        ],
        [],  # resources
        [],  # prompts
    ]
    mock_pool = MagicMock()
    mock_pool.acquire.return_value.__aenter__.return_value = mock_conn

    with (
        patch("app.routes.bank_connections.get_pool", return_value=mock_pool),
        patch("app.routes.bank_connections.fetch_mcp_tools", new_callable=AsyncMock, return_value=None),
        patch("app.routes.bank_connections.cache_bank_connections", new_callable=AsyncMock),
        patch("app.routes.bank_connections.cache_bank_connections_list", new_callable=AsyncMock),
        patch("app.routes.bank_connections.cache_tool_routing", new_callable=AsyncMock),
        patch("app.routes.bank_connections.cache_prompt_routing", new_callable=AsyncMock),
        patch("app.routes.bank_connections.cache_resource_routing", new_callable=AsyncMock),
        patch("app.routes.bank_connections.publish_config_update", new_callable=AsyncMock),
        patch("app.routes.bank_connections.log_system_action", new_callable=AsyncMock),
    ):
        res = await sync_bank_connection("bank-1", {"email": "op@reflex.local"})

    assert res.status == "error"
    assert res.tool_count == 1
    assert res.tools[0]["redact_request_keys"] == ["ssn"]
