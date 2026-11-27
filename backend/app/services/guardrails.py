"""Guardrail service: parse, validate, assemble, split-apply, diff, and version snapshots."""

from __future__ import annotations

import copy
import json
import logging
from datetime import datetime, timezone
from typing import Any

import yaml
from app.database import get_pool
from app.models.guardrail import (
    GuardrailDiffChange,
    ToolRedaction,
    GuardrailDiffResponse,
    GuardrailManifest,
    GuardrailMetadata,
    GuardrailPermissions,
    GuardrailRule,
    GuardrailValidateResponse,
    GuardrailVersionResponse,
    ParamLimitConfig,
    RateLimitConfig,
    RuleCondition,
    SharedCapConfig,
    SharedRateLimitConfig,
    SharedToolLimits,
    TimeWindowConfig,
    ToolLimits,
)
from app.services.config_propagation import (
    cache_active_policies,
    cache_agent_class,
    publish_config_update,
)
from app.services.policy_engine import validate_rego, visual_rules_to_rego

logger = logging.getLogger(__name__)


def parse_manifest(raw: str | dict[str, Any]) -> GuardrailManifest:
    """Parse a YAML string, JSON string, or dict into a validated GuardrailManifest."""
    if isinstance(raw, str):
        cleaned = raw.strip()
        if cleaned.startswith("{"):
            data = json.loads(cleaned)
        else:
            data = yaml.safe_load(cleaned)
    elif isinstance(raw, dict):
        data = raw
    else:
        raise ValueError(f"Unsupported manifest type: {type(raw).__name__}")

    if not isinstance(data, dict):
        raise ValueError("Invalid manifest: expected a key-value mapping")

    # Normalize limits and shared_limits if empty or missing
    if "limits" not in data or data["limits"] is None:
        data["limits"] = {}
    if "shared_limits" not in data or data["shared_limits"] is None:
        data["shared_limits"] = {}
    if "rules" not in data or data["rules"] is None:
        data["rules"] = []
    if "permissions" not in data or data["permissions"] is None:
        data["permissions"] = {"allowed_tools": []}

    return GuardrailManifest.model_validate(data)


def manifest_to_yaml(manifest: GuardrailManifest) -> str:
    """Serialize GuardrailManifest to clean, readable YAML."""
    data = manifest.model_dump(exclude_none=True)
    # Remove empty dictionaries/lists for cleaner output if desired, but keep structure
    return yaml.dump(data, sort_keys=False, default_flow_style=False, allow_unicode=True)


async def validate_manifest(manifest: GuardrailManifest) -> GuardrailValidateResponse:
    """Validate manifest semantics, compile rules to Rego, and verify syntax."""
    errors: list[str] = []
    warnings: list[str] = []

    # 1. Metadata checks
    if not manifest.metadata.name:
        errors.append("Manifest metadata.name is required")
    if manifest.metadata.scope not in ("global", "class"):
        errors.append(f"Invalid scope '{manifest.metadata.scope}'; must be 'global' or 'class'")
    if manifest.metadata.scope == "class" and not manifest.metadata.target_id:
        errors.append("Class-scoped guardrail requires metadata.target_id")

    # 2. Rule checks
    for idx, rule in enumerate(manifest.rules, 1):
        if not rule.action and not rule.actions:
            errors.append(f"Rule #{idx}: action is required (use '*' for all actions)")
        # Group references must resolve to a defined group; other names pass
        # through as literal tool names (validated against live tools at
        # enforcement time — the compiled deny rule just never fires for a
        # tool that doesn't exist).
        if rule.effect not in ("allow", "deny"):
            errors.append(f"Rule #{idx}: effect must be 'allow' or 'deny'")
        for c_idx, cond in enumerate(rule.conditions, 1):
            if not cond.field:
                errors.append(f"Rule #{idx} condition #{c_idx}: field name is required")
            if cond.operator in ("outside_hours", "outside_business_hours"):
                val_str = str(cond.value or "")
                if "-" not in val_str and ":" not in val_str:
                    warnings.append(f"Rule #{idx} condition #{c_idx}: expected 'HH:MM-HH:MM' time window format")

    # 3. Limit checks
    for tool_name, limits in manifest.limits.items():
        if limits.time_window:
            tw = limits.time_window
            if (tw.start and not tw.end) or (tw.end and not tw.start):
                errors.append(f"Tool '{tool_name}' time_window must specify both start and end or neither")
        if limits.rate_limit and limits.rate_limit.max_calls < 0:
            errors.append(f"Tool '{tool_name}' rate_limit.max_calls cannot be negative")

    # 4. Compile to Rego and validate syntax
    compiled = ""
    try:
        expanded_rules = _expand_manifest_rules(manifest)
        compiled = visual_rules_to_rego(
            expanded_rules,
            target_id=manifest.metadata.target_id,
            scope=manifest.metadata.scope,
            limits=manifest.limits,
        )
        valid, rego_errs = await validate_rego(compiled)
        if not valid:
            errors.extend([f"Compiled Rego validation failed: {e}" for e in rego_errs])
    except Exception as e:
        errors.append(f"Rule compilation error: {e}")

    return GuardrailValidateResponse(
        valid=len(errors) == 0,
        errors=errors,
        warnings=warnings,
        compiled_rego=compiled,
    )


async def assemble_manifest(scope: str, target_id: str | None = None) -> GuardrailManifest:
    """Read current DB state (agent_classes, policies, fleet_caps) and assemble a GuardrailManifest."""
    pool = get_pool()
    norm_target = target_id.strip() if target_id else None

    # Get latest version number from guardrail_versions table
    async with pool.acquire() as conn:
        ver_row = await conn.fetchrow(
            """
            SELECT version, manifest FROM guardrail_versions
            WHERE scope = $1 AND COALESCE(target_id, '__global__') = COALESCE($2, '__global__')
            ORDER BY version DESC LIMIT 1
            """,
            scope,
            norm_target,
        )
    current_ver = ver_row["version"] if ver_row else 1

    if scope == "class":
        if not norm_target:
            raise ValueError("target_id is required for scope='class'")

        async with pool.acquire() as conn:
            class_row = await conn.fetchrow(
                "SELECT id, name, description, default_allowed_tools, default_constraints, default_caps, default_rules FROM agent_classes WHERE id = $1",
                norm_target,
            )
            policy_rows = await conn.fetch(
                "SELECT id, name, visual_rules, groups, rego_source FROM policies WHERE scope = 'class' AND target_id = $1 AND status = 'active' ORDER BY id ASC",
                norm_target,
            )


        if not class_row:
            raise ValueError(f"Agent class '{norm_target}' not found")

        raw_constraints = class_row["default_constraints"]
        constraints = json.loads(raw_constraints) if isinstance(raw_constraints, str) else (raw_constraints or {})
        allowed_tools = list(class_row["default_allowed_tools"] or [])
        # Param-level redaction configured on the class's tools rides the
        # manifest so it is versioned/diffed with every guardrail change.
        redaction: dict[str, ToolRedaction] = {}
        if allowed_tools:
            async with pool.acquire() as conn:
                tool_rows = await conn.fetch(
                    "SELECT name, redact_request_keys, redact_response_keys FROM tools WHERE name = ANY($1)",
                    allowed_tools,
                )
            for tr in tool_rows:
                req = tr["redact_request_keys"]
                resp = tr["redact_response_keys"]
                req = json.loads(req) if isinstance(req, str) else (req or [])
                resp = json.loads(resp) if isinstance(resp, str) else (resp or [])
                if req or resp:
                    redaction[tr["name"]] = ToolRedaction(request=req, response=resp)

        # Parse per-tool limits and shared limits from constraints
        limits: dict[str, ToolLimits] = {}
        shared_limits: dict[str, SharedToolLimits] = {}

        for tool_name, t_cfg in constraints.items():
            if not isinstance(t_cfg, dict):
                continue

            rate_limit = None
            if "rate_limit" in t_cfg and isinstance(t_cfg["rate_limit"], dict):
                rl = t_cfg["rate_limit"]
                rate_limit = RateLimitConfig(
                    max_calls=int(rl.get("max_calls", 0)),
                    window_seconds=int(rl.get("window_seconds", 3600)),
                )

            time_window = None
            if "time_window" in t_cfg and isinstance(t_cfg["time_window"], dict):
                tw = t_cfg["time_window"]
                time_window = TimeWindowConfig(
                    start=str(tw.get("start", "")),
                    end=str(tw.get("end", "")),
                )

            params_dict: dict[str, ParamLimitConfig] = {}
            if "params" in t_cfg and isinstance(t_cfg["params"], dict):
                for p_name, p_val in t_cfg["params"].items():
                    if isinstance(p_val, dict):
                        params_dict[p_name] = ParamLimitConfig(
                            max=float(p_val["max"]) if p_val.get("max") is not None else None,
                            daily_cents=float(p_val["daily_cents"]) if p_val.get("daily_cents") is not None else None,
                            hourly_cents=float(p_val["hourly_cents"]) if p_val.get("hourly_cents") is not None else None,
                            monthly_cents=float(p_val["monthly_cents"]) if p_val.get("monthly_cents") is not None else None,
                        )

            limits[tool_name] = ToolLimits(
                rate_limit=rate_limit,
                time_window=time_window,
                params=params_dict,
            )

            # Class shared caps / shared rate limits if present in constraints
            caps_list: list[SharedCapConfig] = []
            if "shared_caps" in t_cfg and isinstance(t_cfg["shared_caps"], list):
                for sc in t_cfg["shared_caps"]:
                    if isinstance(sc, dict) and sc.get("scope") == "class":
                        caps_list.append(
                            SharedCapConfig(
                                param=sc.get("param", ""),
                                window=sc.get("window", "daily"),
                                limit_cents=float(sc.get("limit_cents", 0)),
                                scope="class",
                            )
                        )
            srl_list: list[SharedRateLimitConfig] = []
            if "shared_rate_limits" in t_cfg and isinstance(t_cfg["shared_rate_limits"], list):
                for srl in t_cfg["shared_rate_limits"]:
                    if isinstance(srl, dict) and srl.get("scope") == "class":
                        srl_list.append(
                            SharedRateLimitConfig(
                                max_calls=int(srl.get("max_calls", 0)),
                                window_seconds=int(srl.get("window_seconds", 3600)),
                                scope="class",
                            )
                        )
            if caps_list or srl_list:
                shared_limits[tool_name] = SharedToolLimits(caps=caps_list, rate_limits=srl_list)

        # Assemble rules
        rules: list[GuardrailRule] = []
        groups: dict[str, list[str]] = {}
        for pr in policy_rows:
            vr_raw = pr["visual_rules"]
            v_rules = json.loads(vr_raw) if isinstance(vr_raw, str) else (vr_raw or [])
            g_raw = pr["groups"] if "groups" in (pr.keys() or {}) else None
            if g_raw:
                parsed_g = json.loads(g_raw) if isinstance(g_raw, str) else (g_raw or {})
                for gname, members in parsed_g.items():
                    merged = sorted(set(groups.get(gname, [])) | set(members or []))
                    groups[gname] = merged
            for r in v_rules:
                conds = [RuleCondition(**c) for c in r.get("conditions", [])]
                rules.append(
                    GuardrailRule(
                        name=r.get("name", pr["name"]),
                        action=r.get("action", "*"),
                        actions=list(r.get("actions") or []),
                        effect=r.get("effect", "deny"),
                        conditions=conds,
                    )
                )

        raw_dr = class_row["default_rules"] if "default_rules" in class_row else None
        if not rules and raw_dr:
            d_rules = json.loads(raw_dr) if isinstance(raw_dr, str) else (raw_dr or [])
            for r in d_rules:
                conds = [RuleCondition(**c) for c in r.get("conditions", [])]
                rules.append(
                    GuardrailRule(
                        name=r.get("name", "rule"),
                        action=r.get("action", "*"),
                        actions=list(r.get("actions") or []),
                        effect=r.get("effect", "deny"),
                        conditions=conds,
                    )
                )

        metadata = GuardrailMetadata(
            name=f"{class_row['name']} Guardrail",
            scope="class",
            target_id=norm_target,
            version=current_ver,
            description=class_row["description"] or "",
        )

        return GuardrailManifest(
            schema_version="1.0",
            metadata=metadata,
            permissions=GuardrailPermissions(allowed_tools=allowed_tools),
            rules=rules,
            limits=limits,
            shared_limits=shared_limits,
            groups=groups,
            redaction=redaction,
        )

    else:
        # Scope == "global"
        async with pool.acquire() as conn:
            fc_row = await conn.fetchrow("SELECT caps, rate_limits, fleet_rules FROM fleet_caps WHERE id = 1")
            policy_rows = await conn.fetch(
                "SELECT id, name, visual_rules, groups FROM policies WHERE scope = 'global' AND (target_id IS NULL OR target_id = '') AND status = 'active' ORDER BY id ASC"
            )

        caps_raw = fc_row["caps"] if fc_row else {}
        fleet_caps = json.loads(caps_raw) if isinstance(caps_raw, str) else (caps_raw or {})
        srl_raw = fc_row["rate_limits"] if fc_row else {}
        fleet_rate_limits = json.loads(srl_raw) if isinstance(srl_raw, str) else (srl_raw or {})

        shared_limits: dict[str, SharedToolLimits] = {}
        all_tools = set(fleet_caps.keys()).union(fleet_rate_limits.keys())
        for tool in all_tools:
            c_list: list[SharedCapConfig] = []
            for c in fleet_caps.get(tool, []):
                if isinstance(c, dict):
                    c_list.append(
                        SharedCapConfig(
                            param=c.get("param", ""),
                            window=c.get("window", "daily"),
                            limit_cents=float(c.get("limit_cents", 0)),
                            scope="fleet",
                        )
                    )
            r_list: list[SharedRateLimitConfig] = []
            for r in fleet_rate_limits.get(tool, []):
                if isinstance(r, dict):
                    r_list.append(
                        SharedRateLimitConfig(
                            max_calls=int(r.get("max_calls", 0)),
                            window_seconds=int(r.get("window_seconds", 3600)),
                            scope="fleet",
                        )
                    )
            shared_limits[tool] = SharedToolLimits(caps=c_list, rate_limits=r_list)

        rules: list[GuardrailRule] = []
        groups: dict[str, list[str]] = {}
        for pr in policy_rows:
            vr_raw = pr["visual_rules"]
            v_rules = json.loads(vr_raw) if isinstance(vr_raw, str) else (vr_raw or [])
            g_raw = pr["groups"] if "groups" in (pr.keys() or {}) else None
            if g_raw:
                parsed_g = json.loads(g_raw) if isinstance(g_raw, str) else (g_raw or {})
                for gname, members in parsed_g.items():
                    merged = sorted(set(groups.get(gname, [])) | set(members or []))
                    groups[gname] = merged
            for r in v_rules:
                conds = [RuleCondition(**c) for c in r.get("conditions", [])]
                rules.append(
                    GuardrailRule(
                        name=r.get("name", pr["name"]),
                        action=r.get("action", "*"),
                        actions=list(r.get("actions") or []),
                        effect=r.get("effect", "deny"),
                        conditions=conds,
                    )
                )

        raw_fr = fc_row["fleet_rules"] if (fc_row and "fleet_rules" in fc_row) else None
        if not rules and raw_fr:
            f_rules = json.loads(raw_fr) if isinstance(raw_fr, str) else (raw_fr or [])
            for r in f_rules:
                conds = [RuleCondition(**c) for c in r.get("conditions", [])]
                rules.append(
                    GuardrailRule(
                        name=r.get("name", "fleet_rule"),
                        action=r.get("action", "*"),
                        actions=list(r.get("actions") or []),
                        effect=r.get("effect", "deny"),
                        conditions=conds,
                    )
                )

        metadata = GuardrailMetadata(
            name="Fleet Global Guardrail",
            scope="global",
            target_id=None,
            version=current_ver,
            description="Fleet-wide baseline guardrails and spend limits",
        )

        return GuardrailManifest(
            schema_version="1.0",
            metadata=metadata,
            permissions=GuardrailPermissions(allowed_tools=[]),
            rules=rules,
            limits={},
            shared_limits=shared_limits,
            groups=groups,
        )


async def split_and_apply_manifest(
    manifest: GuardrailManifest,
    changed_by: str = "operator",
    change_summary: str = "",
) -> GuardrailVersionResponse:
    """Split manifest components and apply to DB tables, re-compile Rego, publish updates, and snapshot."""
    val_res = await validate_manifest(manifest)
    if not val_res.valid:
        raise ValueError(f"Invalid guardrail manifest: {'; '.join(val_res.errors)}")

    pool = get_pool()
    scope = manifest.metadata.scope
    target_id = manifest.metadata.target_id.strip() if manifest.metadata.target_id else None

    async with pool.acquire() as conn:
        async with conn.transaction():
            if scope == "class":
                if not target_id:
                    raise ValueError("Class scope requires metadata.target_id")

                # Check that class exists
                class_exists = await conn.fetchval(
                    "SELECT 1 FROM agent_classes WHERE id = $1", target_id
                )
                if not class_exists:
                    raise ValueError(f"Target agent class '{target_id}' does not exist")

                # Reconstruct default_constraints JSON
                constraints: dict[str, Any] = {}
                for tool_name, t_limits in manifest.limits.items():
                    tc: dict[str, Any] = {}
                    if t_limits.rate_limit and t_limits.rate_limit.max_calls > 0:
                        tc["rate_limit"] = {
                            "max_calls": t_limits.rate_limit.max_calls,
                            "window_seconds": t_limits.rate_limit.window_seconds,
                        }
                    if t_limits.time_window and (t_limits.time_window.start or t_limits.time_window.end):
                        tc["time_window"] = {
                            "start": t_limits.time_window.start,
                            "end": t_limits.time_window.end,
                        }
                    if t_limits.params:
                        params_map: dict[str, Any] = {}
                        for p_name, p_cfg in t_limits.params.items():
                            p_dict = {}
                            if p_cfg.max is not None:
                                p_dict["max"] = p_cfg.max
                            if p_cfg.daily_cents is not None:
                                p_dict["daily_cents"] = p_cfg.daily_cents
                            if p_cfg.hourly_cents is not None:
                                p_dict["hourly_cents"] = p_cfg.hourly_cents
                            if p_cfg.monthly_cents is not None:
                                p_dict["monthly_cents"] = p_cfg.monthly_cents
                            if p_dict:
                                params_map[p_name] = p_dict
                        if params_map:
                            tc["params"] = params_map

                    # Merge class-scoped shared limits
                    if tool_name in manifest.shared_limits:
                        s = manifest.shared_limits[tool_name]
                        if s.caps:
                            tc["shared_caps"] = [c.model_dump() for c in s.caps if c.scope == "class"]
                        if s.rate_limits:
                            tc["shared_rate_limits"] = [r.model_dump() for r in s.rate_limits if r.scope == "class"]

                    if tc:
                        constraints[tool_name] = tc

                # Update agent_classes
                raw_rules = [r.model_dump(exclude_none=True) for r in manifest.rules]
                await conn.execute(
                    """
                    UPDATE agent_classes
                    SET default_allowed_tools = $1,
                        default_constraints = $2,
                        default_rules = $3::jsonb,
                        updated_at = NOW()
                    WHERE id = $4
                    """,
                    manifest.permissions.allowed_tools,
                    json.dumps(constraints),
                    json.dumps(raw_rules),
                    target_id,
                )

                # Class tools absent from manifest.redaction keep their existing
                # redaction configuration; class-scoped imports must NOT wipe
                # global redaction keys on shared tools used by other classes.
                for tool_name, red in manifest.redaction.items():
                    await conn.execute(
                        """
                        UPDATE tools
                        SET redact_request_keys = $1::jsonb, redact_response_keys = $2::jsonb
                        WHERE name = $3
                        """,
                        json.dumps(red.request), json.dumps(red.response), tool_name,
                    )
                from app.services.config_propagation import cache_tool_routing
                try:
                    await cache_tool_routing()
                except Exception:
                    pass

                # Compile and upsert class policy
                rule_dicts = _expand_manifest_rules(manifest)
                rego_source = visual_rules_to_rego(
                    rule_dicts, target_id=target_id, scope="class", limits=manifest.limits
                )
                # Must be defined here: it lived only inside assemble_manifest,
                # so class-scope imports/restores raised NameError before this.
                policy_name = (target_id or "global") + "_guardrail"

                await conn.execute(
                    """
                    INSERT INTO policies (name, scope, target_id, type, version, rego_source, visual_rules, groups, status)
                    VALUES ($1, 'class', $2, 'visual', 1, $3, $4, $5::jsonb, 'active')
                    ON CONFLICT (name, scope, COALESCE(target_id, '__global__')) DO UPDATE SET
                        type = EXCLUDED.type,
                        version = policies.version + 1,
                        rego_source = EXCLUDED.rego_source,
                        visual_rules = EXCLUDED.visual_rules,
                        groups = EXCLUDED.groups,
                        status = EXCLUDED.status,
                        updated_at = NOW()
                    """,
                    policy_name,
                    target_id,
                    rego_source,
                    json.dumps(rule_dicts),
                    json.dumps(manifest.groups),
                )

            else:
                # Scope == "global"
                # Update fleet_caps table
                caps: dict[str, list[dict]] = {}
                rate_limits: dict[str, list[dict]] = {}
                for tool_name, s_lim in manifest.shared_limits.items():
                    if s_lim.caps:
                        caps[tool_name] = [c.model_dump() for c in s_lim.caps if c.scope == "fleet"]
                    if s_lim.rate_limits:
                        rate_limits[tool_name] = [r.model_dump() for r in s_lim.rate_limits if r.scope == "fleet"]

                raw_rules = [r.model_dump(exclude_none=True) for r in manifest.rules]
                await conn.execute(
                    """
                    INSERT INTO fleet_caps (id, caps, rate_limits, fleet_rules, updated_by, updated_at)
                    VALUES (1, $1, $2, $3, $4, NOW())
                    ON CONFLICT (id) DO UPDATE
                    SET caps = EXCLUDED.caps,
                        rate_limits = EXCLUDED.rate_limits,
                        fleet_rules = EXCLUDED.fleet_rules,
                        updated_by = EXCLUDED.updated_by,
                        updated_at = NOW()
                    """,
                    json.dumps(caps),
                    json.dumps(rate_limits),
                    json.dumps(raw_rules),
                    changed_by,
                )

                # Compile and upsert global policy
                rule_dicts = _expand_manifest_rules(manifest)
                rego_source = visual_rules_to_rego(
                    rule_dicts, target_id=None, scope="global", limits=manifest.limits
                )

                # Deterministic upsert on the canonical global policy. The
                # global scope may hold several policies (e.g. a seeded Rego
                # 'default'); renaming an arbitrary one collides on
                # idx_policies_unique_scope — so always target the canonical
                # 'global_guardrail' row by name via ON CONFLICT.
                await conn.execute(
                    """
                    INSERT INTO policies (name, scope, target_id, type, version, rego_source, visual_rules, groups, status)
                    VALUES ('global_guardrail', 'global', NULL, 'visual', 1, $1, $2, $3::jsonb, 'active')
                    ON CONFLICT (name, scope, COALESCE(target_id, '__global__')) DO UPDATE SET
                        type = EXCLUDED.type,
                        version = policies.version + 1,
                        rego_source = EXCLUDED.rego_source,
                        visual_rules = EXCLUDED.visual_rules,
                        groups = EXCLUDED.groups,
                        status = EXCLUDED.status,
                        updated_at = NOW()
                    """,
                    rego_source,
                    json.dumps(rule_dicts),
                    json.dumps(manifest.groups),
                )

            # Create version snapshot
            next_ver = await conn.fetchval(
                """
                SELECT COALESCE(MAX(version), 0) + 1 FROM guardrail_versions
                WHERE scope = $1 AND COALESCE(target_id, '__global__') = COALESCE($2, '__global__')
                """,
                scope,
                target_id,
            )

            now_iso = datetime.now(timezone.utc).isoformat()
            manifest_to_save = copy.deepcopy(manifest)
            manifest_to_save.metadata.version = next_ver
            manifest_to_save.metadata.updated_at = now_iso
            manifest_to_save.metadata.updated_by = changed_by

            summary = change_summary or f"Updated {scope} guardrail config (v{next_ver})"

            ver_row = await conn.fetchrow(
                """
                INSERT INTO guardrail_versions (scope, target_id, version, manifest, changed_by, change_summary, created_at)
                VALUES ($1, $2, $3, $4, $5, $6, NOW())
                RETURNING id, scope, target_id, version, manifest, changed_by, change_summary, created_at
                """,
                scope,
                target_id,
                next_ver,
                json.dumps(manifest_to_save.model_dump(exclude_none=True)),
                changed_by,
                summary,
            )

    # Hot-reload caches & propagate after commit
    try:
        await cache_active_policies()
        if scope == "class" and target_id:
            await cache_agent_class(target_id)
            await publish_config_update("class", target_id)
            await publish_config_update("policy", f"class_{target_id}")
        else:
            await publish_config_update("fleet_caps", "1")
            await publish_config_update("policy", "global")
    except Exception as e:
        logger.error("Error during cache propagation after guardrail update: %s", e)

    return GuardrailVersionResponse(
        id=ver_row["id"],
        scope=ver_row["scope"],
        target_id=ver_row["target_id"],
        version=ver_row["version"],
        manifest=parse_manifest(ver_row["manifest"]),
        changed_by=ver_row["changed_by"],
        change_summary=ver_row["change_summary"],
        created_at=ver_row["created_at"],
    )


async def create_snapshot(
    scope: str,
    target_id: str | None = None,
    changed_by: str = "operator",
    change_summary: str = "",
) -> GuardrailVersionResponse:
    """Take a snapshot of current DB state for scope/target_id and save as a new guardrail_version."""
    manifest = await assemble_manifest(scope, target_id)
    pool = get_pool()
    norm_target = target_id.strip() if target_id else None

    async with pool.acquire() as conn:
        next_ver = await conn.fetchval(
            """
            SELECT COALESCE(MAX(version), 0) + 1 FROM guardrail_versions
            WHERE scope = $1 AND COALESCE(target_id, '__global__') = COALESCE($2, '__global__')
            """,
            scope,
            norm_target,
        )

        now_iso = datetime.now(timezone.utc).isoformat()
        manifest.metadata.version = next_ver
        manifest.metadata.updated_at = now_iso
        manifest.metadata.updated_by = changed_by

        summary = change_summary or f"Snapshot v{next_ver}"

        ver_row = await conn.fetchrow(
            """
            INSERT INTO guardrail_versions (scope, target_id, version, manifest, changed_by, change_summary, created_at)
            VALUES ($1, $2, $3, $4, $5, $6, NOW())
            RETURNING id, scope, target_id, version, manifest, changed_by, change_summary, created_at
            """,
            scope,
            norm_target,
            next_ver,
            json.dumps(manifest.model_dump(exclude_none=True)),
            changed_by,
            summary,
        )

    return GuardrailVersionResponse(
        id=ver_row["id"],
        scope=ver_row["scope"],
        target_id=ver_row["target_id"],
        version=ver_row["version"],
        manifest=parse_manifest(ver_row["manifest"]),
        changed_by=ver_row["changed_by"],
        change_summary=ver_row["change_summary"],
        created_at=ver_row["created_at"],
    )


async def list_versions(scope: str, target_id: str | None = None) -> list[GuardrailVersionResponse]:
    """List all version history for a given scope and target_id."""
    pool = get_pool()
    norm_target = target_id.strip() if target_id else None

    async with pool.acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT id, scope, target_id, version, manifest, changed_by, change_summary, created_at
            FROM guardrail_versions
            WHERE scope = $1 AND COALESCE(target_id, '__global__') = COALESCE($2, '__global__')
            ORDER BY version DESC
            """,
            scope,
            norm_target,
        )

    return [
        GuardrailVersionResponse(
            id=r["id"],
            scope=r["scope"],
            target_id=r["target_id"],
            version=r["version"],
            manifest=parse_manifest(r["manifest"]),
            changed_by=r["changed_by"],
            change_summary=r["change_summary"],
            created_at=r["created_at"],
        )
        for r in rows
    ]


async def get_version(version_id: int) -> GuardrailVersionResponse:
    """Get a specific version by its record ID."""
    pool = get_pool()
    async with pool.acquire() as conn:
        r = await conn.fetchrow(
            """
            SELECT id, scope, target_id, version, manifest, changed_by, change_summary, created_at
            FROM guardrail_versions
            WHERE id = $1
            """,
            version_id,
        )
    if not r:
        raise ValueError(f"Version ID {version_id} not found")

    return GuardrailVersionResponse(
        id=r["id"],
        scope=r["scope"],
        target_id=r["target_id"],
        version=r["version"],
        manifest=parse_manifest(r["manifest"]),
        changed_by=r["changed_by"],
        change_summary=r["change_summary"],
        created_at=r["created_at"],
    )


def diff_manifests(manifest_a: GuardrailManifest, manifest_b: GuardrailManifest) -> GuardrailDiffResponse:
    """Compare two manifests and return structured list of additions, removals, and modifications."""
    changes: list[GuardrailDiffChange] = []

    # 1. Permissions (allowed tools)
    tools_a = set(manifest_a.permissions.allowed_tools)
    tools_b = set(manifest_b.permissions.allowed_tools)
    for added in tools_b - tools_a:
        changes.append(
            GuardrailDiffChange(
                category="permissions",
                type="added",
                path=f"permissions.allowed_tools.{added}",
                old_value=None,
                new_value=added,
                description=f"Allowed tool added: '{added}'",
            )
        )
    for removed in tools_a - tools_b:
        changes.append(
            GuardrailDiffChange(
                category="permissions",
                type="removed",
                path=f"permissions.allowed_tools.{removed}",
                old_value=removed,
                new_value=None,
                description=f"Allowed tool removed: '{removed}'",
            )
        )

    # 2. Rules
    rules_a = {f"{r.action}:{r.effect}:{r.name}": r for r in manifest_a.rules}
    rules_b = {f"{r.action}:{r.effect}:{r.name}": r for r in manifest_b.rules}
    for k_b, rb in rules_b.items():
        if k_b not in rules_a:
            changes.append(
                GuardrailDiffChange(
                    category="rules",
                    type="added",
                    path=f"rules.{rb.action}",
                    old_value=None,
                    new_value=rb.model_dump(),
                    description=f"Rule added: {rb.effect.upper()} {rb.action} ({len(rb.conditions)} conditions)",
                )
            )
        else:
            ra = rules_a[k_b]
            if ra.model_dump() != rb.model_dump():
                changes.append(
                    GuardrailDiffChange(
                        category="rules",
                        type="modified",
                        path=f"rules.{rb.action}",
                        old_value=ra.model_dump(),
                        new_value=rb.model_dump(),
                        description=f"Rule modified: {rb.effect.upper()} {rb.action}",
                    )
                )
    for k_a, ra in rules_a.items():
        if k_a not in rules_b:
            changes.append(
                GuardrailDiffChange(
                    category="rules",
                    type="removed",
                    path=f"rules.{ra.action}",
                    old_value=ra.model_dump(),
                    new_value=None,
                    description=f"Rule removed: {ra.effect.upper()} {ra.action}",
                )
            )

    # 3. Limits
    all_limit_tools = set(manifest_a.limits.keys()).union(manifest_b.limits.keys())
    for tool in all_limit_tools:
        lim_a = manifest_a.limits.get(tool)
        lim_b = manifest_b.limits.get(tool)
        if lim_a is None and lim_b is not None:
            changes.append(
                GuardrailDiffChange(
                    category="limits",
                    type="added",
                    path=f"limits.{tool}",
                    old_value=None,
                    new_value=lim_b.model_dump(),
                    description=f"Operational limits added for tool '{tool}'",
                )
            )
        elif lim_a is not None and lim_b is None:
            changes.append(
                GuardrailDiffChange(
                    category="limits",
                    type="removed",
                    path=f"limits.{tool}",
                    old_value=lim_a.model_dump(),
                    new_value=None,
                    description=f"Operational limits removed for tool '{tool}'",
                )
            )
        elif lim_a and lim_b and lim_a.model_dump() != lim_b.model_dump():
            changes.append(
                GuardrailDiffChange(
                    category="limits",
                    type="modified",
                    path=f"limits.{tool}",
                    old_value=lim_a.model_dump(),
                    new_value=lim_b.model_dump(),
                    description=f"Operational limits updated for tool '{tool}'",
                )
            )

    # 4. Shared Limits
    all_shared_tools = set(manifest_a.shared_limits.keys()).union(manifest_b.shared_limits.keys())
    for tool in all_shared_tools:
        s_a = manifest_a.shared_limits.get(tool)
        s_b = manifest_b.shared_limits.get(tool)
        if s_a is None and s_b is not None:
            changes.append(
                GuardrailDiffChange(
                    category="shared_limits",
                    type="added",
                    path=f"shared_limits.{tool}",
                    old_value=None,
                    new_value=s_b.model_dump(),
                    description=f"Shared caps/limits added for tool '{tool}'",
                )
            )
        elif s_a is not None and s_b is None:
            changes.append(
                GuardrailDiffChange(
                    category="shared_limits",
                    type="removed",
                    path=f"shared_limits.{tool}",
                    old_value=s_a.model_dump(),
                    new_value=None,
                    description=f"Shared caps/limits removed for tool '{tool}'",
                )
            )
        elif s_a and s_b and s_a.model_dump() != s_b.model_dump():
            changes.append(
                GuardrailDiffChange(
                    category="shared_limits",
                    type="modified",
                    path=f"shared_limits.{tool}",
                    old_value=s_a.model_dump(),
                    new_value=s_b.model_dump(),
                    description=f"Shared caps/limits updated for tool '{tool}'",
                )
            )

    return GuardrailDiffResponse(
        version_a=manifest_a.metadata.version,
        version_b=manifest_b.metadata.version,
        changes=changes,
    )


async def restore_version(version_id: int, changed_by: str = "operator") -> GuardrailVersionResponse:
    """Restore an old version by applying its manifest and creating a new version entry."""
    old_ver = await get_version(version_id)
    manifest = old_ver.manifest
    return await split_and_apply_manifest(
        manifest,
        changed_by=changed_by,
        change_summary=f"Restored configuration from v{old_ver.version}",
    )


async def export_fleet_document() -> dict:
    """Assemble the ENTIRE fleet policy as one document: the global baseline
    plus every agent class's section. This is the operator-facing 'one YAML'
    — per-scope storage stays underneath (independent versions, surgical
    restore); this document is the view and interchange format."""
    global_m = await assemble_manifest("global")

    pool = get_pool()
    async with pool.acquire() as conn:
        class_rows = await conn.fetch("SELECT id FROM agent_classes ORDER BY id")

    classes: dict[str, Any] = {}
    for row in class_rows:
        cid = row["id"]
        try:
            m = await assemble_manifest("class", cid)
            body = m.model_dump(exclude_none=True)
            body.pop("metadata", None)
            classes[cid] = body
        except ValueError:
            continue  # class vanished mid-assembly — skip it

    return {
        "schema_version": "1.0",
        "fleet": {
            "name": "reflex-fleet",
            "exported_at": datetime.now(timezone.utc).isoformat(),
        },
        "defaults": _manifest_body(global_m),
        "classes": classes,
    }


def _manifest_body(m: GuardrailManifest) -> dict:
    """Manifest without metadata — scope/target come from the fleet doc's
    section key on import."""
    body = m.model_dump(exclude_none=True)
    body.pop("metadata", None)
    return body


async def import_fleet_document(doc: dict, changed_by: str, change_summary: str) -> list[dict]:
    """Apply a fleet document: validate EVERY section first, then apply each
    scope. A bad section fails the whole import before anything is touched."""
    if not isinstance(doc, dict) or "defaults" not in doc:
        raise ValueError("Fleet document must contain a 'defaults' section")

    sections: list[tuple[str, str | None, dict]] = []
    defaults = doc.get("defaults") or {}
    if not isinstance(defaults, dict):
        raise ValueError("'defaults' section must be a mapping")
    sections.append(("global", None, defaults))

    pool = get_pool()
    async with pool.acquire() as conn:
        class_rows = await conn.fetch("SELECT id FROM agent_classes")
    known_classes = {r["id"] for r in class_rows}

    classes = doc.get("classes") or {}
    if not isinstance(classes, dict):
        raise ValueError("'classes' section must be a mapping of class_id -> guardrails")
    for cid, body in classes.items():
        if cid not in known_classes:
            raise ValueError(f"Unknown agent class '{cid}' in fleet document")
        if not isinstance(body, dict):
            raise ValueError(f"Class section '{cid}' must be a mapping")
        sections.append(("class", cid, body))

    # Validate EVERY section before applying ANY — a bad document must not
    # half-apply.
    manifests: list[tuple[str, str | None, GuardrailManifest]] = []
    errors: list[str] = []
    for scope, target, body in sections:
        metadata = GuardrailMetadata(
            name=f"{target or 'global fleet'} guardrail",
            scope=scope,
            target_id=target,
        )
        try:
            m = GuardrailManifest.model_validate({**body, "metadata": metadata.model_dump()})
            val = await validate_manifest(m)
            if not val.valid:
                errors.append(f"{scope}{(':' + target) if target else ''}: {'; '.join(val.errors)}")
                continue
            manifests.append((scope, target, m))
        except Exception as e:
            errors.append(f"{scope}{(':' + target) if target else ''}: {e}")

    if errors:
        raise ValueError("Invalid fleet document — " + " | ".join(errors))

    applied: list[dict] = []
    for scope, target, m in manifests:
        ver = await split_and_apply_manifest(
            m,
            changed_by=changed_by,
            change_summary=f"{change_summary} [{scope}{(':' + target) if target else ''}]",
        )
        applied.append({
            "scope": scope,
            "target_id": target,
            "version": ver.version,
        })
    return applied


def _resolve_rule_tools(rule: GuardrailRule, groups: dict[str, list[str]]) -> list[str]:
    """Expand a rule's tool targets to concrete tool names.

    A rule targets tools via `actions` (list of tool names and/or group names)
    or the legacy single `action`. Group names resolve through the manifest's
    groups mapping; unknown names pass through as literal tool names so a
    typo is visible in the compiled output rather than silently dropped."""
    targets: list[str] = []
    if getattr(rule, "actions", None):
        targets = list(rule.actions)
    elif rule.action and rule.action != "*":
        targets = [rule.action]
    elif rule.effect == "deny":
        targets = ["*"]

    resolved: list[str] = []
    for t in targets:
        if t in groups:
            for tool in groups[t]:
                if tool not in resolved:
                    resolved.append(tool)
        elif t not in resolved:
            resolved.append(t)
    return resolved or ["*"]


def _expand_manifest_rules(manifest: GuardrailManifest) -> list[dict]:
    """Expand groups/multi-action rules into concrete per-tool rule dicts —
    the enforcement format stored in policies.visual_rules and compiled to
    Rego. The authored form (groups intact) is preserved in guardrail_versions."""
    expanded: list[dict] = []
    for rule in manifest.rules:
        for tool in _resolve_rule_tools(rule, manifest.groups):
            rd = rule.model_dump(exclude_none=True)
            rd["action"] = tool
            rd.pop("actions", None)
            expanded.append(rd)
    return expanded


def generate_guardrail_json_schema(tools: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """Dynamically compile a Draft-07 JSON Schema for Guardrail manifests with live MCP tool names,
    parameters, and descriptions for IDE autocompletion (VS Code, JetBrains, Monaco)."""
    tool_names = []
    tool_descriptions = {}
    known_fields = set(["amount_cents", "recipient_account", "currency", "memo", "user_id", "source_account"])
    tool_params_map: dict[str, list[str]] = {}

    if tools:
        for t in tools:
            name = t.get("name")
            if not name:
                continue
            tool_names.append(name)
            desc = t.get("description") or f"MCP tool: {name}"
            tool_descriptions[name] = desc
            schema = t.get("input_schema") or {}
            props = schema.get("properties") if isinstance(schema, dict) else {}
            params = []
            if isinstance(props, dict):
                for p_name in props.keys():
                    known_fields.add(p_name)
                    params.append(p_name)
            tool_params_map[name] = params

    if not tool_names:
        tool_names = ["transfer_money", "list_accounts", "check_balance", "freeze_account"]

    sorted_tools = sorted(list(set(tool_names)))
    sorted_fields = sorted(list(known_fields))

    return {
        "$schema": "http://json-schema.org/draft-07/schema#",
        "title": "Reflex Guardrail Manifest",
        "description": "Dynamic JSON Schema for Reflex Agent Guardrails with live tool completions and operational limits",
        "type": "object",
        "required": ["schema_version", "metadata"],
        "additionalProperties": False,
        "properties": {
            "schema_version": {
                "type": "string",
                "enum": ["1.0"],
                "default": "1.0",
                "description": "Manifest schema version"
            },
            "metadata": {
                "type": "object",
                "required": ["name", "scope"],
                "additionalProperties": True,
                "properties": {
                    "name": {
                        "type": "string",
                        "description": "Unique human-readable name of this guardrail configuration"
                    },
                    "scope": {
                        "type": "string",
                        "enum": ["global", "class", "instance"],
                        "description": "Hierarchy scope: global (all fleet), class (agent group), or instance"
                    },
                    "target_id": {
                        "type": ["string", "null"],
                        "description": "Target Agent Class ID (for class scope) or Agent Instance ID (for instance scope)"
                    },
                    "version": {
                        "type": "integer",
                        "description": "Monotonically increasing version number (managed by gateway)"
                    },
                    "description": {
                        "type": "string",
                        "description": "Detailed explanation of security invariants and guardrail limits"
                    }
                }
            },
            "permissions": {
                "type": "object",
                "additionalProperties": True,
                "properties": {
                    "allowed_tools": {
                        "type": "array",
                        "description": "List of MCP tools this scope permits agents to invoke",
                        "items": {
                            "type": "string",
                            "enum": sorted_tools
                        }
                    }
                }
            },
            "rules": {
                "type": "array",
                "description": "Stateless security & compliance rules compiled directly to Open Policy Agent (OPA) Rego",
                "items": {
                    "type": "object",
                    "required": ["action", "effect"],
                    "additionalProperties": True,
                    "properties": {
                        "name": {
                            "type": "string",
                            "description": "Descriptive rule title (e.g. Block Large Payments)"
                        },
                        "description": {
                            "type": "string",
                            "description": "Explanation of the rule's security policy"
                        },
                        "action": {
                            "type": "string",
                            "enum": sorted_tools + ["*"],
                            "description": "Target tool name to evaluate, or '*' for wildcard"
                        },
                        "effect": {
                            "type": "string",
                            "enum": ["deny", "allow"],
                            "default": "deny",
                            "description": "Enforcement decision: deny (block) or allow (permit)"
                        },
                        "conditions": {
                            "type": "array",
                            "description": "Condition expressions that all must match (AND) to trigger the effect",
                            "items": {
                                "type": "object",
                                "required": ["field", "operator", "value"],
                                "additionalProperties": True,
                                "properties": {
                                    "field": {
                                        "type": "string",
                                        "enum": sorted_fields,
                                        "description": "Argument property or context field to check"
                                    },
                                    "operator": {
                                        "type": "string",
                                        "enum": [
                                            "gt", "gte", "lt", "lte", "eq", "ne",
                                            "contains", "in_list", "regex_deny", "regex_allow",
                                            "outside_hours", "outside_business_hours"
                                        ],
                                        "description": "Comparison operator"
                                    },
                                    "value": {
                                        "description": "Ceiling threshold, string value, list of values, or time window range (e.g. 100000 or '09:00-17:00')"
                                    }
                                }
                            }
                        }
                    }
                }
            },
            "limits": {
                "type": "object",
                "description": "Per-tool operational limits (rate limits, time windows, per-call ceilings)",
                "additionalProperties": True,
                "properties": {
                    t_name: {
                        "type": "object",
                        "description": f"Limits and ceilings for {t_name}",
                        "additionalProperties": True,
                        "properties": {
                            "rate_limit": {
                                "type": "object",
                                "description": "Velocity rate limit (calls per second window)",
                                "properties": {
                                    "max_calls": {"type": "integer", "description": "Maximum number of allowed calls"},
                                    "window_seconds": {"type": "integer", "description": "Time window in seconds (e.g. 60 or 3600)"}
                                }
                            },
                            "time_window": {
                                "type": "object",
                                "description": "Permitted hours of operation",
                                "properties": {
                                    "start": {"type": "string", "description": "Start time HH:MM (e.g. '09:00')"},
                                    "end": {"type": "string", "description": "End time HH:MM (e.g. '17:00')"}
                                }
                            },
                            "params": {
                                "type": "object",
                                "description": "Per-parameter ceilings and accumulation limits",
                                "additionalProperties": True,
                                "properties": {
                                    p: {
                                        "type": "object",
                                        "description": f"Ceiling and spend caps for parameter '{p}'",
                                        "properties": {
                                            "max": {"type": "number", "description": "Per-call ceiling threshold in cents (evaluated in OPA)"},
                                            "daily_cents": {"type": "integer", "description": "Daily accumulated budget ceiling in cents (enforced in Redis)"},
                                            "hourly_cents": {"type": "integer", "description": "Hourly accumulated budget ceiling in cents"},
                                            "monthly_cents": {"type": "integer", "description": "Monthly accumulated budget ceiling in cents"}
                                        }
                                    }
                                    for p in tool_params_map.get(t_name, ["amount_cents"])
                                }
                            }
                        }
                    }
                    for t_name in sorted_tools
                }
            },
            "shared_limits": {
                "type": "object",
                "description": "Shared multi-agent velocity limits and aggregate budget caps",
                "additionalProperties": True
            }
        }
    }
