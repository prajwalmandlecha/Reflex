"""Pydantic models for Guardrail manifests, versions, diffs, and validation."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal
from pydantic import BaseModel, Field


class GuardrailMetadata(BaseModel):
    name: str
    scope: Literal["global", "class"] = "class"
    target_id: str | None = None
    version: int = 1
    description: str = ""
    updated_at: str | None = None
    updated_by: str | None = None


class GuardrailPermissions(BaseModel):
    allowed_tools: list[str] = Field(default_factory=list)


class RuleCondition(BaseModel):
    field: str
    operator: Literal[
        "eq",
        "==",
        "ne",
        "!=",
        "lt",
        "gt",
        "lte",
        "gte",
        "in",
        "contains",
        "regex_deny",
        "regex_allow",
        "in_list",
        "outside_hours",
        "outside_business_hours",
    ] = "eq"
    value: Any = None


class GuardrailRule(BaseModel):
    name: str = ""
    action: str = "*"
    # Multi-tool rules: either a single action (backward compat) or a list of
    # tool names / group names. Groups resolve at apply time; the stored
    # visual_rules are always the expanded per-tool form.
    actions: list[str] = Field(default_factory=list)
    effect: Literal["allow", "deny"] = "deny"
    conditions: list[RuleCondition] = Field(default_factory=list)


class RateLimitConfig(BaseModel):
    max_calls: int = 0
    window_seconds: int = 3600


class TimeWindowConfig(BaseModel):
    start: str = ""
    end: str = ""


class ParamLimitConfig(BaseModel):
    max: float | None = None
    daily_cents: float | None = None
    hourly_cents: float | None = None
    monthly_cents: float | None = None


class ToolLimits(BaseModel):
    rate_limit: RateLimitConfig | None = None
    time_window: TimeWindowConfig | None = None
    params: dict[str, ParamLimitConfig] = Field(default_factory=dict)


class SharedCapConfig(BaseModel):
    param: str
    window: Literal["daily", "hourly", "monthly"] = "daily"
    limit_cents: float
    scope: Literal["fleet", "class"] = "class"


class SharedRateLimitConfig(BaseModel):
    max_calls: int
    window_seconds: int = 3600
    scope: Literal["fleet", "class"] = "class"


class SharedToolLimits(BaseModel):
    caps: list[SharedCapConfig] = Field(default_factory=list)
    rate_limits: list[SharedRateLimitConfig] = Field(default_factory=list)


class ToolRedaction(BaseModel):
    request: list[str] = Field(default_factory=list)
    response: list[str] = Field(default_factory=list)


class GuardrailManifest(BaseModel):
    schema_version: str = "1.0"
    metadata: GuardrailMetadata
    permissions: GuardrailPermissions = Field(default_factory=GuardrailPermissions)
    rules: list[GuardrailRule] = Field(default_factory=list)
    limits: dict[str, ToolLimits] = Field(default_factory=dict)
    shared_limits: dict[str, SharedToolLimits] = Field(default_factory=dict)
    # Named tool groups — rules and aggregate limits reference groups; the
    # compiler expands them per tool at apply time.
    groups: dict[str, list[str]] = Field(default_factory=dict)
    # Param-level redaction per tool (keys scrubbed from audit log + live
    # stream; never from the downstream call). Versioned with the manifest.
    redaction: dict[str, ToolRedaction] = Field(default_factory=dict)
    # Redaction baseline applied to EVERY tool in scope, merged under the
    # per-tool entries — the "never log account numbers anywhere" layer.
    redaction_defaults: ToolRedaction = Field(default_factory=ToolRedaction)


class GuardrailImportRequest(BaseModel):
    manifest_yaml: str | None = None
    manifest: dict[str, Any] | None = None
    changed_by: str = "operator"
    change_summary: str = ""


class GuardrailValidateRequest(BaseModel):
    manifest_yaml: str | None = None
    manifest: dict[str, Any] | None = None


class GuardrailValidateResponse(BaseModel):
    valid: bool
    errors: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    compiled_rego: str = ""


class GuardrailVersionResponse(BaseModel):
    id: int
    scope: str
    target_id: str | None
    version: int
    manifest: GuardrailManifest
    changed_by: str
    change_summary: str
    created_at: datetime


class GuardrailDiffChange(BaseModel):
    category: Literal["permissions", "rules", "limits", "shared_limits", "metadata"]
    type: Literal["added", "removed", "modified"]
    path: str
    old_value: Any = None
    new_value: Any = None
    description: str


class GuardrailDiffResponse(BaseModel):
    version_a: int
    version_b: int
    changes: list[GuardrailDiffChange] = Field(default_factory=list)


class GuardrailRestoreRequest(BaseModel):
    version_id: int
    changed_by: str = "operator"
