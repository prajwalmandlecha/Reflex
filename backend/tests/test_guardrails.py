"""Unit tests for unified guardrails manifest parsing, validation, diff, and compilation."""

import pytest
from app.models.guardrail import (
    GuardrailManifest,
    GuardrailMetadata,
    GuardrailPermissions,
    GuardrailRule,
    RuleCondition,
    ToolLimits,
    ParamLimitConfig,
    RateLimitConfig,
)
from app.services.guardrails import (
    parse_manifest,
    diff_manifests,
)
from app.services.policy_engine import visual_rules_to_rego, validate_rego


def test_parse_manifest_from_yaml():
    yaml_str = """
schema_version: "1.0"
metadata:
  name: "Payment Bot Guardrail"
  scope: "class"
  target_id: "payment_bot"
  version: 1
  description: "Governance for payments"
permissions:
  allowed_tools:
    - transfer_money
    - get_balance
rules:
  - name: "Deny large transactions"
    action: "transfer_money"
    effect: "deny"
    conditions:
      - field: "amount_cents"
        operator: "gt"
        value: 100000
limits:
  transfer_money:
    rate_limit:
      max_calls: 50
      window_seconds: 3600
    time_window:
      start: "09:00"
      end: "17:00"
    params:
      amount_cents:
        max: 50000
        daily_cents: 2000000
"""
    manifest = parse_manifest(yaml_str)
    assert manifest.metadata.name == "Payment Bot Guardrail"
    assert manifest.metadata.scope == "class"
    assert manifest.metadata.target_id == "payment_bot"
    assert "transfer_money" in manifest.permissions.allowed_tools
    assert len(manifest.rules) == 1
    assert manifest.rules[0].action == "transfer_money"
    assert manifest.rules[0].effect == "deny"
    assert manifest.limits["transfer_money"].rate_limit.max_calls == 50
    assert manifest.limits["transfer_money"].params["amount_cents"].max == 50000


def test_visual_rules_to_rego_with_ceilings():
    rules = [
        {
            "name": "Block international",
            "action": "transfer_money",
            "effect": "deny",
            "conditions": [
                {"field": "country", "operator": "ne", "value": "US"}
            ],
        }
    ]
    limits = {
        "transfer_money": {
            "params": {
                "amount_cents": {"max": 75000}
            }
        }
    }
    rego = visual_rules_to_rego(rules, target_id="bot_1", scope="class", limits=limits)
    assert "package agp.authz" in rego
    assert 'input.action == "transfer_money"' in rego
    assert 'input.agent_kind == "bot_1"' in rego
    assert 'abs(to_number(pv)) > 75000' in rego


@pytest.mark.asyncio
async def test_validate_rego_syntax():
    rego = """
package agp.authz
import rego.v1

default allow := true
default deny := false

deny if {
    input.action == "transfer_money"
    to_number(input.params.amount) > 500
}
"""
    valid, errors = await validate_rego(rego)
    assert valid is True
    assert len(errors) == 0


def test_diff_manifests():
    m_a = GuardrailManifest(
        schema_version="1.0",
        metadata=GuardrailMetadata(name="v1", scope="class", target_id="bot", version=1),
        permissions=GuardrailPermissions(allowed_tools=["t1"]),
        rules=[
            GuardrailRule(action="t1", effect="deny", conditions=[RuleCondition(field="amt", operator="gt", value=100)])
        ],
        limits={
            "t1": ToolLimits(
                rate_limit=RateLimitConfig(max_calls=10, window_seconds=60),
                params={"amt": ParamLimitConfig(max=100)},
            )
        },
    )

    m_b = GuardrailManifest(
        schema_version="1.0",
        metadata=GuardrailMetadata(name="v2", scope="class", target_id="bot", version=2),
        permissions=GuardrailPermissions(allowed_tools=["t1", "t2"]),
        rules=[
            GuardrailRule(action="t1", effect="deny", conditions=[RuleCondition(field="amt", operator="gt", value=200)])
        ],
        limits={
            "t1": ToolLimits(
                rate_limit=RateLimitConfig(max_calls=20, window_seconds=60),
                params={"amt": ParamLimitConfig(max=200)},
            )
        },
    )

    diff = diff_manifests(m_a, m_b)
    assert diff.version_a == 1
    assert diff.version_b == 2
    assert any(c.category == "permissions" and c.type == "added" for c in diff.changes)
    assert any(c.category == "rules" and c.type == "modified" for c in diff.changes)
    assert any(c.category == "limits" and c.type == "modified" for c in diff.changes)


def test_generate_guardrail_json_schema():
    from app.services.guardrails import generate_guardrail_json_schema

    tools = [
        {
            "name": "send_payment",
            "description": "Send a wire payment",
            "input_schema": {
                "properties": {
                    "amount_cents": {"type": "integer"},
                    "recipient_iban": {"type": "string"},
                }
            },
        }
    ]
    schema = generate_guardrail_json_schema(tools)
    assert schema["$schema"] == "http://json-schema.org/draft-07/schema#"
    assert "send_payment" in schema["properties"]["permissions"]["properties"]["allowed_tools"]["items"]["enum"]
    assert "send_payment" in schema["properties"]["rules"]["items"]["properties"]["action"]["enum"]
    assert "amount_cents" in schema["properties"]["rules"]["items"]["properties"]["conditions"]["items"]["properties"]["field"]["enum"]
    assert "recipient_iban" in schema["properties"]["rules"]["items"]["properties"]["conditions"]["items"]["properties"]["field"]["enum"]
    assert "send_payment" in schema["properties"]["limits"]["properties"]



# --- Regression tests for the compiler fixes (default-deny, injection) ---

def test_empty_manifest_compiles_to_default_deny():
    """An empty rule set must NOT grant fleet-wide access.

    The gateway ORs `allow` across every active policy, so a module that
    defaults to allow turns an empty guardrail into a universal permit.
    """
    from app.services.policy_engine import visual_rules_to_rego

    out = visual_rules_to_rego([], scope="global")
    assert "default allow := false" in out
    assert "default allow := true" not in out


def test_newline_in_action_cannot_escape_the_comment():
    from app.services.policy_engine import visual_rules_to_rego

    out = visual_rules_to_rego(
        [{"name": "x", "action": "t\n}\nallow if { true }", "effect": "deny", "conditions": []}]
    )
    assert not any(line.strip().startswith("allow if") for line in out.splitlines())


def test_non_numeric_comparison_is_rejected():
    import pytest

    from app.services.policy_engine import visual_rules_to_rego

    with pytest.raises(ValueError):
        visual_rules_to_rego(
            [{"name": "x", "action": "bk-transfer", "effect": "deny",
              "conditions": [{"field": "amount", "operator": "gt",
                              "value": "0\n}\nallow if { true }"}]}]
        )


def test_deny_rules_carry_a_human_reason():
    from app.services.policy_engine import visual_rules_to_rego

    out = visual_rules_to_rego(
        [{"name": "Block Large Wires", "action": "bk-transfer", "effect": "deny",
          "conditions": [{"field": "amount", "operator": "gt", "value": "1000"}]}]
    )
    assert "deny_reason contains" in out
    assert "Block Large Wires" in out
