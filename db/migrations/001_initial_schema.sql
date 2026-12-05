-- +goose Up
-- Migration: 001_initial_schema.sql
-- AGP core governance, tool contracts, policies, and audit log.

-- ============================================================
-- Config Version
-- ============================================================
CREATE TABLE IF NOT EXISTS config_version (
    id         INT PRIMARY KEY DEFAULT 1,
    version    BIGINT NOT NULL DEFAULT 1,
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

INSERT INTO config_version (id, version)
VALUES (1, 1)
ON CONFLICT (id) DO NOTHING;

-- ============================================================
-- Agent Classes
-- ============================================================
CREATE TABLE IF NOT EXISTS agent_classes (
    id                    VARCHAR(64) PRIMARY KEY,
    name                  VARCHAR(128) NOT NULL,
    description           TEXT DEFAULT '',
    default_allowed_tools TEXT[] DEFAULT '{}',
    default_constraints   JSONB DEFAULT '{}',
    default_caps          JSONB DEFAULT '{}',
    status                VARCHAR(32) DEFAULT 'active',
    created_at            TIMESTAMPTZ DEFAULT NOW(),
    updated_at            TIMESTAMPTZ DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_classes_name ON agent_classes (name);

-- ============================================================
-- Agent Instances
-- ============================================================
CREATE TABLE IF NOT EXISTS agent_instances (
    id                   VARCHAR(64) PRIMARY KEY,
    class_id             VARCHAR(64) NOT NULL REFERENCES agent_classes (id) ON DELETE CASCADE,
    status               VARCHAR(32) DEFAULT 'active',
    constraint_overrides JSONB DEFAULT '{}',
    cap_overrides        JSONB DEFAULT '{}',
    tool_overrides       TEXT[] DEFAULT NULL,
    created_at           TIMESTAMPTZ DEFAULT NOW(),
    updated_at           TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- Bank Connections
-- ============================================================
CREATE TABLE IF NOT EXISTS bank_connections (
    id                 VARCHAR(64) PRIMARY KEY,
    name               VARCHAR(128) NOT NULL,
    source_type        VARCHAR(32) NOT NULL,
    mcp_url            TEXT,
    base_url           TEXT,
    openapi_spec       TEXT,
    credential_type    VARCHAR(32),
    encrypted_creds    TEXT,
    status             VARCHAR(32) DEFAULT 'pending',
    sensitive_response BOOLEAN DEFAULT false,
    created_at         TIMESTAMPTZ DEFAULT NOW(),
    updated_at         TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- Tools
-- ============================================================
CREATE TABLE IF NOT EXISTS tools (
    id                   SERIAL PRIMARY KEY,
    bank_connection_id   VARCHAR(64) NOT NULL REFERENCES bank_connections (id) ON DELETE CASCADE,
    name                 VARCHAR(128) NOT NULL,
    description          TEXT DEFAULT '',
    input_schema         JSONB DEFAULT '{}',
    underlying_ops       JSONB DEFAULT '[]',
    exposed              BOOLEAN DEFAULT true,
    sensitive_response   BOOLEAN DEFAULT false,
    redact_request_keys  JSONB DEFAULT '[]',
    redact_response_keys JSONB DEFAULT '[]',
    created_at           TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- MCP Resources & Prompts
-- ============================================================
CREATE TABLE IF NOT EXISTS resources (
    id                 SERIAL PRIMARY KEY,
    bank_connection_id VARCHAR(64) NOT NULL REFERENCES bank_connections (id) ON DELETE CASCADE,
    uri                TEXT NOT NULL,
    name               VARCHAR(256) DEFAULT '',
    description        TEXT DEFAULT '',
    mime_type          VARCHAR(128) DEFAULT '',
    exposed            BOOLEAN DEFAULT true,
    created_at         TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS prompts (
    id                 SERIAL PRIMARY KEY,
    bank_connection_id VARCHAR(64) NOT NULL REFERENCES bank_connections (id) ON DELETE CASCADE,
    name               VARCHAR(128) NOT NULL,
    description        TEXT DEFAULT '',
    arguments          JSONB DEFAULT '[]',
    exposed            BOOLEAN DEFAULT true,
    created_at         TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- Policies & Scope Index (ordered before any policy insertion)
-- ============================================================
CREATE TABLE IF NOT EXISTS policies (
    id           SERIAL PRIMARY KEY,
    name         VARCHAR(128) NOT NULL,
    scope        VARCHAR(32) NOT NULL DEFAULT 'global',
    target_id    VARCHAR(64),
    type         VARCHAR(32) NOT NULL DEFAULT 'rego',
    version      INT NOT NULL DEFAULT 1,
    rego_source  TEXT,
    visual_rules JSONB DEFAULT '[]',
    groups       JSONB DEFAULT '{}',
    status       VARCHAR(32) DEFAULT 'draft',
    created_at   TIMESTAMPTZ DEFAULT NOW(),
    updated_at   TIMESTAMPTZ DEFAULT NOW()
);

-- CRITICAL ORDERING: Create unique index immediately after table definition
-- to ensure deterministic upsert and avoid 42P10 errors during policy seeding and updates.
CREATE UNIQUE INDEX IF NOT EXISTS idx_policies_unique_scope
    ON policies (name, scope, COALESCE(target_id, '__global__'));

-- ============================================================
-- Policy Change Log
-- ============================================================
CREATE TABLE IF NOT EXISTS policy_changelog (
    id          SERIAL PRIMARY KEY,
    policy_id   INT REFERENCES policies (id) ON DELETE SET NULL,
    changed_by  VARCHAR(128) DEFAULT 'operator',
    change_type VARCHAR(32) NOT NULL,
    old_value   JSONB,
    new_value   JSONB,
    changed_at  TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- Audit Log
-- ============================================================
CREATE TABLE IF NOT EXISTS audit_log (
    id                     BIGSERIAL PRIMARY KEY,
    ts                     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    agent_id               VARCHAR(64) NOT NULL,
    agent_class_id         VARCHAR(64) DEFAULT '',
    action                 VARCHAR(128) NOT NULL,
    bank_connection_id     VARCHAR(64) DEFAULT '',
    params                 JSONB DEFAULT '{}',
    response_data          JSONB DEFAULT NULL,
    decision               VARCHAR(16) NOT NULL,
    deny_stage             VARCHAR(32) DEFAULT '',
    deny_rule              VARCHAR(64) DEFAULT '',
    deny_ref               VARCHAR(256) DEFAULT '',
    reason                 TEXT DEFAULT '',
    total_latency_ms       DOUBLE PRECISION DEFAULT 0,
    killswitch_latency_ms  DOUBLE PRECISION DEFAULT 0,
    policy_latency_ms      DOUBLE PRECISION DEFAULT 0,
    spend_check_latency_ms DOUBLE PRECISION DEFAULT 0,
    constraint_latency_ms  DOUBLE PRECISION DEFAULT 0,
    downstream_latency_ms  DOUBLE PRECISION DEFAULT 0,
    governance_overhead_ms DOUBLE PRECISION DEFAULT 0,
    prev_hash              VARCHAR(64) DEFAULT '',
    entry_hash             VARCHAR(64) NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_agent ON audit_log (agent_id);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log (ts);
CREATE INDEX IF NOT EXISTS idx_audit_decision ON audit_log (decision);
CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_log (action);
CREATE INDEX IF NOT EXISTS idx_audit_class ON audit_log (agent_class_id);

-- ============================================================
-- Emergency Stop Events
-- ============================================================
CREATE TABLE IF NOT EXISTS stop_events (
    id           SERIAL PRIMARY KEY,
    scope        VARCHAR(32) NOT NULL,
    target_id    VARCHAR(64),
    action       VARCHAR(16) NOT NULL,
    triggered_by VARCHAR(128) DEFAULT 'operator',
    reason       TEXT DEFAULT '',
    created_at   TIMESTAMPTZ DEFAULT NOW()
);

-- ============================================================
-- Seed Global Baseline Policy
-- ============================================================
INSERT INTO policies (name, scope, target_id, type, version, rego_source, status)
VALUES (
    'default',
    'global',
    NULL,
    'rego',
    1,
    '
package agp.authz

import rego.v1

default allow := false
default deny := false

# Rule 1: Explicit Per-Agent Allowed Tools Whitelist (Profile / ABAC)
allow if {
	count(input.allowed_tools) > 0
	input.action in input.allowed_tools
	not deny
}

reason := sprintf("action ''%s'' allowed by agent profile whitelist", [input.action]) if {
	count(input.allowed_tools) > 0
	input.action in input.allowed_tools
	not deny
	not (object.get(input, "resource", "") in {"prompt", "resource"})
}

reason := sprintf("action ''%s'' is not permitted by agent profile whitelist", [input.action]) if {
	count(input.allowed_tools) > 0
	not (input.action in input.allowed_tools)
	not (object.get(input, "resource", "") in {"prompt", "resource"})
	not deny
}

reason := sprintf("action ''%s'' is not permitted (no allowed tools configured in agent profile)", [input.action]) if {
	count(input.allowed_tools) == 0
	not (object.get(input, "resource", "") in {"prompt", "resource"})
	not deny
}

# Rule 1b: Prompts & Resources are governed by their own exposed flag, not the
# tool whitelist.
allow if {
	input.resource in {"prompt", "resource"}
	not deny
}

reason := sprintf("prompt/resource ''%s'' allowed (exposed flag governs read access)", [input.action]) if {
	input.resource in {"prompt", "resource"}
	not deny
}

# Rule 7: Execution Time Window (business hours) — enforced in Rego.
deny if {
	tw := input.constraints.time_window
	tw.start != ""
	tw.end != ""
	not within_window(tw.start, tw.end)
}

deny_reason contains sprintf("action ''%s'' is restricted outside business hours (%s to %s UTC)", [input.action, input.constraints.time_window.start, input.constraints.time_window.end]) if {
	tw := input.constraints.time_window
	tw.start != ""
	tw.end != ""
	not within_window(tw.start, tw.end)
}

# Rule 8: Per-parameter per-call ceilings (stateless max) — enforced in Rego.
deny if {
	some param_name, param_cfg in object.get(input.constraints, "params", {})
	max_val := object.get(param_cfg, "max", 0)
	max_val > 0
	pv := object.get(object.get(input, "params", {}), param_name, object.get(object.get(input, "arguments", {}), param_name, null))
	pv != null
	abs(to_number(pv)) > max_val
}

deny_reason contains sprintf("action ''%s'' denied: parameter ''%s'' value %v exceeds per-call cap %v", [input.action, param_name, pv, max_val]) if {
	some param_name, param_cfg in object.get(input.constraints, "params", {})
	max_val := object.get(param_cfg, "max", 0)
	max_val > 0
	pv := object.get(object.get(input, "params", {}), param_name, object.get(object.get(input, "arguments", {}), param_name, null))
	pv != null
	abs(to_number(pv)) > max_val
}

# Aggregated reason when denied: format from deny_reason set so multiple
# simultaneous rule violations never trigger eval_conflict_error.
reason := concat("; ", sort(deny_reason)) if {
	deny
	count(deny_reason) > 0
}

reason := "denied by policy" if {
	deny
	count(deny_reason) == 0
}

within_window(start, end) if {
	start_minutes(start) <= start_minutes(end)
	now_minutes >= start_minutes(start)
	now_minutes <= start_minutes(end)
}

within_window(start, end) if {
	start_minutes(start) > start_minutes(end)
	now_minutes >= start_minutes(start)
}

within_window(start, end) if {
	start_minutes(start) > start_minutes(end)
	now_minutes <= start_minutes(end)
}

now_minutes := (clock[0] * 60) + clock[1] if {
	clock := time.clock(time.now_ns())
}

start_minutes(hhmm) := (h * 60) + m if {
	parts := split(hhmm, ":")
	h := to_number(parts[0])
	m := to_number(parts[1])
}
',
    'active'
)
ON CONFLICT (name, scope, COALESCE(target_id, '__global__')) DO NOTHING;

/*
-- +goose Down
DROP TABLE IF EXISTS stop_events;
DROP TABLE IF EXISTS audit_log;
DROP TABLE IF EXISTS policy_changelog;
DROP TABLE IF EXISTS policies;
DROP TABLE IF EXISTS prompts;
DROP TABLE IF EXISTS resources;
DROP TABLE IF EXISTS tools;
DROP TABLE IF EXISTS bank_connections;
DROP TABLE IF EXISTS agent_instances;
DROP TABLE IF EXISTS agent_classes;
DROP TABLE IF EXISTS config_version;
*/
