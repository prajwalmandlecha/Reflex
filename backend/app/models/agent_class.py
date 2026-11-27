"""Pydantic models for Agent Classes."""

from datetime import datetime
from typing import Any
from pydantic import BaseModel, Field


class AgentClassBase(BaseModel):
    # id is optional on create — derived from `name` (slugified) when omitted.
    id: str | None = None
    name: str
    description: str = ""
    default_allowed_tools: list[str] = Field(default_factory=list)
    default_constraints: dict[str, Any] = Field(default_factory=dict)
    default_caps: dict[str, Any] = Field(default_factory=dict)
    default_rules: list[dict[str, Any]] = Field(default_factory=list)
    status: str = "active"


class AgentClassCreate(AgentClassBase):
    pass


class AgentClassUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    default_allowed_tools: list[str] | None = None
    default_constraints: dict[str, Any] | None = None
    default_caps: dict[str, Any] | None = None
    default_rules: list[dict[str, Any]] | None = None
    status: str | None = None


class AgentClassResponse(AgentClassBase):
    created_at: datetime
    updated_at: datetime
    instance_count: int = 0
    # Derived health: which of this class's default_allowed_tools are currently
    # unreachable (no catalog entry, or on a bank connection that isn't 'connected').
    # Computed at read time; identical for all instances that inherit the class tools.
    unreachable_tools: list[str] = Field(default_factory=list)
