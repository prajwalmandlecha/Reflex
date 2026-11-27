"""Pydantic models for Tools."""

from datetime import datetime
from typing import Any
from pydantic import BaseModel, Field


class ToolBase(BaseModel):
    bank_connection_id: str
    name: str
    description: str = ""
    input_schema: dict[str, Any] = Field(default_factory=dict)
    underlying_ops: list[dict[str, Any]] = Field(default_factory=list)
    exposed: bool = True
    sensitive_response: bool = False
    # Param-level redaction: keys scrubbed from logged/streamed request params
    # and response bodies (per tool). Never affects what is sent downstream.
    redact_request_keys: list[str] = Field(default_factory=list)
    redact_response_keys: list[str] = Field(default_factory=list)


class ToolCreate(ToolBase):
    pass


class ToolUpdate(BaseModel):
    name: str | None = None
    description: str | None = None
    input_schema: dict[str, Any] | None = None
    underlying_ops: list[dict[str, Any]] | None = None
    exposed: bool | None = None
    sensitive_response: bool | None = None
    redact_request_keys: list[str] | None = None
    redact_response_keys: list[str] | None = None


class ToolResponse(ToolBase):
    id: int
    created_at: datetime
