"""Policy engine service: Rego parsing/validation, auto-compilation from visual rules, and live testcase evaluation."""

from __future__ import annotations

import asyncio
import json
import logging
import re
from typing import Any

logger = logging.getLogger(__name__)


def _rego_str(value: Any) -> str:
    """Return a safely-quoted, escaped Rego string literal for a Python value.

    Uses JSON encoding, which produces a double-quoted string with the same
    escaping rules Rego expects (\\, \", and control chars). Prevents a value
    containing a quote or backslash from generating invalid Rego or injecting
    policy code (G17)."""
    return json.dumps(str(value))


def visual_rules_to_rego(
    visual_rules: list[dict[str, Any]],
    target_id: str | None = None,
    scope: str = "global",
    limits: dict[str, Any] | None = None,
) -> str:
    """Auto-compile visual rule conditions and parameter ceilings into clean, standard Rego code."""
    has_param_ceilings = False
    if limits:
        for tool_name, t_limit in limits.items():
            t_dict = t_limit if isinstance(t_limit, dict) else (t_limit.model_dump() if hasattr(t_limit, "model_dump") else {})
            for p_name, p_cfg in (t_dict.get("params") or {}).items():
                p_dict = p_cfg if isinstance(p_cfg, dict) else (p_cfg.model_dump() if hasattr(p_cfg, "model_dump") else {})
                if p_dict.get("max") is not None and float(p_dict.get("max", 0)) > 0:
                    has_param_ceilings = True
                    break

    if not visual_rules and not has_param_ceilings:
        # An empty policy must NOT grant fleet-wide access. The gateway's
        # aggregator ORs the `allow` of every active policy, so a module that
        # defaults to allow turns an empty rule set into a universal permit
        # that bypasses every per-agent tool whitelist.
        return (
            "package agp.authz\n\n"
            "import rego.v1\n\n"
            "default allow := false\n"
            "default deny := false\n"
        )

    lines = ["package agp.authz", "", "import rego.v1", "", "default allow := false", "default deny := false", ""]

    helpers: list[str] = []
    has_deny_reason = False

    for idx, rule in enumerate(visual_rules, 1):
        action = rule.get("action", "*")
        effect = str(rule.get("effect", "deny")).strip().lower()
        if effect not in ("allow", "deny"):
            raise ValueError(f"Rule {idx}: invalid effect {effect!r}; expected 'allow' or 'deny'")
        conditions = rule.get("conditions", [])

        # `action` is operator-supplied: a newline here would terminate the
        # comment and let the remainder of the string execute as Rego code.
        action_label = str(action).replace("\n", " ").replace("\r", " ")
        lines.append(f"# Rule {idx}: {effect.upper()} action '{action_label}'")

        # The body is built once and reused for the decision rule and (for deny
        # rules) the reason rule, so a reported reason can never disagree with
        # the decision it explains.
        body: list[str] = []
        if action and action != "*":
            body.append(f'\tinput.action == {_rego_str(action)}')
        if target_id and scope == "instance":
            body.append(f'\tinput.agent_id == {_rego_str(target_id)}')
        elif target_id and scope == "class":
            body.append(f'\tinput.agent_kind == {_rego_str(target_id)}')

        for c_idx, cond in enumerate(conditions, 1):
                field = cond.get("field", "")
                op = cond.get("operator", "eq")
                val = cond.get("value", "")

                # Unique var per condition so multiple conditions don't collide
                # inside the shared block. Check both params (Gateway format)
                # and arguments (Testcase format).
                pv = f"param_val_{c_idx}"
                if op not in ("outside_hours", "outside_business_hours"):
                    field_lit = _rego_str(field)
                    body.append(f'\t{pv} := object.get(object.get(input, "params", {{}}), {field_lit}, object.get(object.get(input, "arguments", {{}}), {field_lit}, null))')
                    body.append(f'\t{pv} != null')

                if op in ("eq", "=="):
                    if isinstance(val, bool):
                        body.append(f"\t{pv} == {str(val).lower()}")
                    elif isinstance(val, (int, float)) or (isinstance(val, str) and val.replace('.', '', 1).isdigit()):
                        body.append(f"\t{pv} == {val}")
                    else:
                        body.append(f"\t{pv} == {_rego_str(val)}")
                elif op in ("ne", "!="):
                    if isinstance(val, bool):
                        body.append(f"\t{pv} != {str(val).lower()}")
                    elif isinstance(val, (int, float)) or (isinstance(val, str) and val.replace('.', '', 1).isdigit()):
                        body.append(f"\t{pv} != {val}")
                    else:
                        body.append(f"\t{pv} != {_rego_str(val)}")
                elif op in ("gt", "gte", "lt", "lte"):
                    # Numeric comparison: the value MUST be a real number.
                    # Interpolating it raw let a crafted string close the
                    # expression and inject arbitrary Rego (e.g.
                    # value: "0\n}\nallow if { true }").
                    try:
                        num_lit = repr(float(val))
                    except (TypeError, ValueError):
                        raise ValueError(
                            f"Rule {idx}: operator '{op}' requires a numeric value, got {val!r}"
                        )
                    cmp = {"gt": ">", "gte": ">=", "lt": "<", "lte": "<="}[op]
                    body.append(f"\tto_number({pv}) {cmp} {num_lit}")
                elif op == "contains":
                    body.append(f'\tcontains(sprintf("%v", [{pv}]), {_rego_str(val)})')
                elif op == "regex_deny":
                    body.append(f'\tregex.match({_rego_str(val)}, sprintf("%v", [{pv}]))')
                elif op == "regex_allow":
                    if effect == "allow":
                        body.append(f'\tregex.match({_rego_str(val)}, sprintf("%v", [{pv}]))')
                    else:
                        body.append(f'\tnot regex.match({_rego_str(val)}, sprintf("%v", [{pv}]))')
                elif op in ("in", "in_list"):
                    if isinstance(val, list):
                        items = val
                    elif isinstance(val, str):
                        items = [x.strip() for x in val.split(",") if x.strip()] or [val]
                    else:
                        items = [str(val)]
                    list_str = json.dumps(items)
                    body.append(f"\t{pv} in {list_str}")
                elif op in ("outside_hours", "outside_business_hours"):
                    parts = str(val).split("-") if "-" in str(val) else ["09:00", "17:00"]
                    if len(parts) != 2 or ":" not in parts[0] or ":" not in parts[1]:
                        raise ValueError(f"Rule {idx}: invalid time window {val!r}; expected 'HH:MM-HH:MM'")
                    s_h, s_m = map(int, parts[0].strip().split(":"))
                    e_h, e_m = map(int, parts[1].strip().split(":"))
                    if not (0 <= s_h <= 23 and 0 <= s_m <= 59 and 0 <= e_h <= 23 and 0 <= e_m <= 59):
                        raise ValueError(f"Rule {idx}: out-of-range time window {val!r}")
                    s_total = s_h * 60 + s_m
                    e_total = e_h * 60 + e_m
                    body.append(f'\tns_{c_idx} := time.now_ns()')
                    body.append(f'\tclock_{c_idx} := time.clock(ns_{c_idx})')
                    body.append(f'\tmin_{c_idx} := (clock_{c_idx}[0] * 60) + clock_{c_idx}[1]')
                    body.append(f'\t_outside_window_{idx}_{c_idx}(min_{c_idx})')
                    if s_total <= e_total:
                        helpers.append(f'_outside_window_{idx}_{c_idx}(m) if m < {s_total}')
                        helpers.append(f'_outside_window_{idx}_{c_idx}(m) if m > {e_total}')
                    else:
                        # Overnight window wrapping midnight (e.g. 22:00-06:00):
                        # outside is the daytime interval (m > 06:00 AND m < 22:00).
                        helpers.append(f'_outside_window_{idx}_{c_idx}(m) if {{ m > {e_total}; m < {s_total} }}')
                else:
                    raise ValueError(f"Rule {idx}: unsupported operator {op!r}")

        lines.append(f"{effect} if {{")
        lines.extend(body)
        lines.append("}")
        lines.append("")

        if effect == "deny":
            # Deny rules carry a reason so the gateway aggregator can report
            # WHICH rule denied instead of a generic "denied by policy".
            label = str(rule.get("name") or f"rule {idx}").replace("\n", " ").replace("\r", " ")
            msg = f"{label}: denied action '{action_label}'"
            has_deny_reason = True
            lines.append(f"deny_reason contains {_rego_str(msg)} if {{")
            lines.extend(body)
            lines.append("}")
            lines.append("")

    # Emit deny rules for operational parameter ceilings if limits were provided
    if limits:
        for tool_name, t_limit in limits.items():
            t_dict = t_limit if isinstance(t_limit, dict) else (t_limit.model_dump() if hasattr(t_limit, "model_dump") else {})
            params = t_dict.get("params") or {}
            for p_name, p_cfg in params.items():
                p_dict = p_cfg if isinstance(p_cfg, dict) else (p_cfg.model_dump() if hasattr(p_cfg, "model_dump") else {})
                p_max = p_dict.get("max")
                if p_max is not None and float(p_max) > 0:
                    # tool_name/p_name come from operator-supplied JSON keys and
                    # a newline would break out of the comment into code.
                    safe_tool = str(tool_name).replace("\n", " ").replace("\r", " ")
                    safe_param = str(p_name).replace("\n", " ").replace("\r", " ")
                    lines.append(f"# Ceiling: DENY {safe_tool}.{safe_param} > {p_max}")
                    cbody = [f'\tinput.action == {_rego_str(tool_name)}']
                    if target_id and scope == "instance":
                        cbody.append(f'\tinput.agent_id == {_rego_str(target_id)}')
                    elif target_id and scope == "class":
                        cbody.append(f'\tinput.agent_kind == {_rego_str(target_id)}')
                    cbody.append(f'\tpv := object.get(object.get(input, "params", {{}}), {_rego_str(p_name)}, object.get(object.get(input, "arguments", {{}}), {_rego_str(p_name)}, null))')
                    cbody.append('\tpv != null')
                    cbody.append(f'\tabs(to_number(pv)) > {p_max}')
                    lines.append("deny if {")
                    lines.extend(cbody)
                    lines.append("}")
                    lines.append("")
                    ceiling_msg = f"parameter '{safe_param}' on {safe_tool} exceeds the per-call ceiling of {p_max}"
                    has_deny_reason = True
                    lines.append(f"deny_reason contains {_rego_str(ceiling_msg)} if {{")
                    lines.extend(cbody)
                    lines.append("}")
                    lines.append("")

    # Merge every matched deny reason into the policy's `reason`, so the
    # gateway aggregator can report which rule fired instead of a generic
    # "denied by policy". Only emitted when a deny_reason rule exists — an
    # allow-only policy would otherwise reference an undefined set, which OPA
    # rejects with rego_unsafe_var_error.
    if has_deny_reason:
        lines.append('reason := concat("; ", sort(deny_reason)) if { count(deny_reason) > 0 }')
        lines.append("")

    if helpers:
        lines.append("# Helpers for time-window evaluation")
        lines.extend(helpers)
        lines.append("")

    return "\n".join(lines)


async def validate_rego(rego_source: str) -> tuple[bool, list[str]]:
    """Validate Rego policy syntax via 'opa parse' subprocess if available, else rigorous AST/bracket parser."""
    if not rego_source or not rego_source.strip():
        return False, ["Rego source code cannot be empty"]

    errors = []

    # 1. Package declaration check
    if not re.search(r"^\s*package\s+[\w.]+", rego_source, re.MULTILINE):
        errors.append("Missing or invalid 'package' declaration at top of Rego file.")

    # 2. Subprocess check via 'opa parse' (writes to a temp file — this OPA
    # version does not read policy from stdin / '-').
    import tempfile
    import os

    tmp_path = None
    try:
        with tempfile.NamedTemporaryFile("w", suffix=".rego", delete=False) as f:
            f.write(rego_source)
            tmp_path = f.name
        try:
            proc = await asyncio.create_subprocess_exec(
                "opa", "parse", tmp_path,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
            stdout, stderr = await proc.communicate()
            if proc.returncode == 0:
                return True, []
            else:
                err_msg = stderr.decode().strip() or stdout.decode().strip()
                return False, [f"Rego Syntax Error: {err_msg}"]
        except FileNotFoundError:
            pass
    finally:
        if tmp_path:
            try:
                os.unlink(tmp_path)
            except OSError:
                pass

    # 3. Fallback rigorous bracket balance & syntax validation
    stack = []
    lines = rego_source.split("\n")
    in_str = False
    escaped = False

    for line_idx, line in enumerate(lines, 1):
        # Ignore comments
        code_part = line.split("#")[0]
        for char_idx, ch in enumerate(code_part, 1):
            if ch == '"' and not escaped:
                in_str = not in_str
            elif ch == "\\" and in_str:
                escaped = not escaped
                continue
            elif not in_str:
                if ch in "{([":
                    stack.append((ch, line_idx, char_idx))
                elif ch in "})]":
                    if not stack:
                        errors.append(f"Syntax Error (Line {line_idx}, Col {char_idx}): Unmatched closing '{ch}'")
                    else:
                        top, l_idx, c_idx = stack.pop()
                        expected = {"}": "{", ")": "(", "]": "["}[ch]
                        if top != expected:
                            errors.append(f"Syntax Error (Line {line_idx}): Mismatched closing '{ch}' (opened with '{top}' on line {l_idx})")
            escaped = False

    if in_str:
        errors.append("Syntax Error: Unclosed string literal in Rego code")

    if stack:
        for top, l_idx, c_idx in stack:
            errors.append(f"Syntax Error (Line {l_idx}): Unclosed bracket '{top}'")

    # Check rule block keywords
    if "allow" not in rego_source and "deny" not in rego_source:
        errors.append("Rego code warning: No 'allow' or 'deny' rule blocks defined")

    return len(errors) == 0, errors


async def evaluate_rego_testcase(
    rego_source: str | None,
    visual_rules: list[dict[str, Any]] | None,
    input_payload: dict[str, Any],
) -> dict[str, Any]:
    """Evaluate candidate Rego (or auto-compiled visual rules) against a test
    input using the REAL OPA engine (`opa eval`), so the "test my policy"
    result matches what the gateway's embedded OPA will actually decide.

    No Python-side re-implementation of Rego semantics: the decision comes
    entirely from OPA, queried at `data.agp.authz` (the platform's policy
    package), applying the same rule as the gateway — an explicit deny wins,
    otherwise allow follows the policy's `allow` value (default-deny)."""
    if not rego_source and visual_rules:
        rego_source = visual_rules_to_rego(visual_rules)

    rego_source = rego_source or "package agp.authz\n\ndefault allow := false\ndefault deny := false"

    # Validate syntax first so we can surface clean parse errors to the UI.
    valid, syntax_errors = await validate_rego(rego_source)
    if not valid:
        return {
            "allowed": False,
            "decision": "DENY",
            "reasons": [f"Policy Syntax Error: {e}" for e in syntax_errors],
            "rego_source": rego_source,
        }

    # Build the OPA input. The gateway passes tool arguments under `params`;
    # visual-rule policies also read `arguments`. Mirror one into the other so
    # both hand-written and auto-compiled policies see the values.
    opa_input = dict(input_payload)
    args = opa_input.get("arguments")
    if not isinstance(args, dict):
        args = {}
    params = opa_input.get("params")
    if not isinstance(params, dict):
        params = {}
    merged = {**args, **params}
    opa_input["arguments"] = merged
    opa_input["params"] = merged

    # Evaluate using the Go Gateway's embedded OPA engine
    gw_result = await _eval_via_gateway(rego_source, opa_input)
    if gw_result is not None:
        return gw_result

    # Gateway unreachable: the decision is UNKNOWN. Never report ALLOW here —
    # a policy-preview surface that approves when it cannot evaluate is a
    # fail-open gate in a product whose whole purpose is deciding permit/deny.
    return {
        "allowed": False,
        "decision": "UNKNOWN",
        "reasons": [
            "gateway unreachable — policy could not be evaluated; "
            "this is not an approval, retry when the gateway is available"
        ],
        "rego_source": rego_source,
    }


async def _eval_via_gateway(
    rego_source: str,
    input_payload: dict[str, Any],
) -> dict[str, Any] | None:
    """Call the Go gateway's embedded OPA endpoint (/internal/policy/test)."""
    from app.config import settings
    import httpx

    # Handle both container and host networking if needed
    urls = [f"{settings.gateway_url}/internal/policy/test"]
    if "gateway:8080" in settings.gateway_url:
        urls.append("http://127.0.0.1:8080/internal/policy/test")

    for url in urls:
        try:
            async with httpx.AsyncClient(timeout=3.0) as client:
                resp = await client.post(
                    url,
                    json={"rego_source": rego_source, "input_payload": input_payload},
                    headers={"X-Internal-Token": settings.internal_api_token or ""},
                )
                if resp.status_code == 200:
                    data = resp.json()
                    return {
                        "allowed": data.get("allowed", False),
                        "decision": data.get("decision", "DENY"),
                        "reasons": data.get("reasons", ["denied by policy"]),
                        "rego_source": rego_source,
                    }
        except Exception:
            continue
    return None

