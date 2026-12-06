-- +goose Up
-- Full schema for Agent Governance Platform (AGP)
-- Synced with db/migrations/001_initial_schema.sql, 002_rbac_and_users.sql, and 003_fleet_and_caps.sql

-- ============================================================
-- Config Version (PRD §7: config_version)
-- ============================================================
CREATE TABLE IF NOT EXISTS
    config_version (
        id INT PRIMARY KEY DEFAULT 1,
        version BIGINT NOT NULL DEFAULT 1,
        updated_at TIMESTAMPTZ DEFAULT NOW()
    );

INSERT INTO
    config_version (id, version)
VALUES
    (1, 1) ON CONFLICT
DO NOTHING;

-- ============================================================
-- Agent Classes (PRD §7: agent_class)
-- ============================================================
CREATE TABLE IF NOT EXISTS
    agent_classes (
        id VARCHAR(64) PRIMARY KEY,
        name VARCHAR(128) NOT NULL,
        description TEXT DEFAULT '',
        default_allowed_tools TEXT[] DEFAULT '{}',
        default_constraints JSONB DEFAULT '{}',
        default_caps JSONB DEFAULT '{}',
        default_rules JSONB DEFAULT '[]',
        status VARCHAR(32) DEFAULT 'active',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
    );

CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_classes_name ON agent_classes (name);

-- ============================================================
-- Users Table (RBAC)
-- ============================================================
CREATE TABLE IF NOT EXISTS
    users (
        id VARCHAR(64) PRIMARY KEY,
        email VARCHAR(255) NOT NULL UNIQUE,
        full_name VARCHAR(128) NOT NULL,
        password_hash VARCHAR(255) NOT NULL,
        role VARCHAR(32) NOT NULL DEFAULT 'auditor', -- admin, operator, auditor
        status VARCHAR(32) NOT NULL DEFAULT 'active', -- active, suspended
        must_change_password BOOLEAN DEFAULT false,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        last_login_at TIMESTAMPTZ
    );

CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);

CREATE INDEX IF NOT EXISTS idx_users_role ON users (role);

CREATE INDEX IF NOT EXISTS idx_users_status ON users (status);

-- ============================================================
-- User Sessions Table (active session tracking & instant revocation)
-- ============================================================
CREATE TABLE IF NOT EXISTS
    user_sessions (
        id VARCHAR(64) PRIMARY KEY,
        user_id VARCHAR(64) NOT NULL REFERENCES users (id) ON DELETE CASCADE,
        token_jti VARCHAR(64) NOT NULL UNIQUE,
        ip_address VARCHAR(45) DEFAULT '',
        user_agent TEXT DEFAULT '',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        revoked BOOLEAN DEFAULT false
    );

CREATE INDEX IF NOT EXISTS idx_sessions_user ON user_sessions (user_id);

CREATE INDEX IF NOT EXISTS idx_sessions_jti ON user_sessions (token_jti);

-- ============================================================
-- User Administrative Audit Log
-- ============================================================
CREATE TABLE IF NOT EXISTS
    user_audit_log (
        id BIGSERIAL PRIMARY KEY,
        actor_id VARCHAR(64) NOT NULL,
        actor_email VARCHAR(255) NOT NULL,
        action VARCHAR(64) NOT NULL,
        target_user_id VARCHAR(64) DEFAULT '',
        target_email VARCHAR(255) DEFAULT '',
        details JSONB DEFAULT '{}',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        prev_hash VARCHAR(64) DEFAULT '',
        entry_hash VARCHAR(64) DEFAULT ''
    );

CREATE INDEX IF NOT EXISTS idx_user_audit_actor ON user_audit_log (actor_id);

CREATE INDEX IF NOT EXISTS idx_user_audit_action ON user_audit_log (action);

-- ============================================================
-- Agent Instances (PRD §7: agent_instance)
-- ============================================================
CREATE TABLE IF NOT EXISTS
    agent_instances (
        id VARCHAR(64) PRIMARY KEY,
        class_id VARCHAR(64) NOT NULL REFERENCES agent_classes (id) ON DELETE CASCADE,
        status VARCHAR(32) DEFAULT 'active', -- active / revoked
        constraint_overrides JSONB DEFAULT '{}',
        cap_overrides JSONB DEFAULT '{}',
        tool_overrides TEXT[] DEFAULT NULL,
        created_by VARCHAR(64) REFERENCES users (id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
    );

-- ============================================================
-- Bank Connections (PRD §7: bank_connection)
-- ============================================================
CREATE TABLE IF NOT EXISTS
    bank_connections (
        id VARCHAR(64) PRIMARY KEY,
        name VARCHAR(128) NOT NULL,
        source_type VARCHAR(32) NOT NULL, -- 'native_mcp', 'openapi', 'manual'
        mcp_url TEXT,
        base_url TEXT,
        openapi_spec TEXT,
        credential_type VARCHAR(32),
        encrypted_creds TEXT,
        status VARCHAR(32) DEFAULT 'pending', -- connected / error / pending
        sensitive_response BOOLEAN DEFAULT false,
        custom_headers JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
    );

-- ============================================================
-- Tools (PRD §7: tool)
-- ============================================================
CREATE TABLE IF NOT EXISTS
    tools (
        id SERIAL PRIMARY KEY,
        bank_connection_id VARCHAR(64) NOT NULL REFERENCES bank_connections (id) ON DELETE CASCADE,
        name VARCHAR(128) NOT NULL,
        description TEXT DEFAULT '',
        input_schema JSONB DEFAULT '{}',
        underlying_ops JSONB DEFAULT '[]',
        exposed BOOLEAN DEFAULT true,
        sensitive_response BOOLEAN DEFAULT false,
        redact_request_keys JSONB DEFAULT '[]',
        redact_response_keys JSONB DEFAULT '[]',
        created_at TIMESTAMPTZ DEFAULT NOW()
    );

-- ============================================================
-- MCP Resources (native MCP resources/list)
-- ============================================================
CREATE TABLE IF NOT EXISTS
    resources (
        id SERIAL PRIMARY KEY,
        bank_connection_id VARCHAR(64) NOT NULL REFERENCES bank_connections (id) ON DELETE CASCADE,
        uri TEXT NOT NULL,
        name VARCHAR(256) DEFAULT '',
        description TEXT DEFAULT '',
        mime_type VARCHAR(128) DEFAULT '',
        exposed BOOLEAN DEFAULT true,
        created_at TIMESTAMPTZ DEFAULT NOW()
    );

-- ============================================================
-- MCP Prompts (native MCP prompts/list)
-- ============================================================
CREATE TABLE IF NOT EXISTS
    prompts (
        id SERIAL PRIMARY KEY,
        bank_connection_id VARCHAR(64) NOT NULL REFERENCES bank_connections (id) ON DELETE CASCADE,
        name VARCHAR(128) NOT NULL,
        description TEXT DEFAULT '',
        arguments JSONB DEFAULT '[]',
        exposed BOOLEAN DEFAULT true,
        created_at TIMESTAMPTZ DEFAULT NOW()
    );

-- ============================================================
-- Policies (PRD §7: policy)
-- ============================================================
CREATE TABLE IF NOT EXISTS
    policies (
        id SERIAL PRIMARY KEY,
        name VARCHAR(128) NOT NULL,
        scope VARCHAR(32) NOT NULL DEFAULT 'global', -- global / class / instance
        target_id VARCHAR(64),
        type VARCHAR(32) NOT NULL DEFAULT 'rego', -- rego / visual
        version INT NOT NULL DEFAULT 1,
        rego_source TEXT,
        visual_rules JSONB DEFAULT '[]',
        groups JSONB DEFAULT '{}',
        status VARCHAR(32) DEFAULT 'draft', -- draft / active / archived
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
    );

CREATE UNIQUE INDEX IF NOT EXISTS idx_policies_unique_scope ON policies (name, scope, COALESCE(target_id, '__global__'));

-- ============================================================
-- Policy Change Log (PRD §6.4: config changes versioned)
-- ============================================================
CREATE TABLE IF NOT EXISTS
    policy_changelog (
        id SERIAL PRIMARY KEY,
        policy_id INT REFERENCES policies (id) ON DELETE SET NULL,
        changed_by VARCHAR(128) DEFAULT 'operator',
        change_type VARCHAR(32) NOT NULL, -- create / update / activate / archive / delete
        old_value JSONB,
        new_value JSONB,
        changed_at TIMESTAMPTZ DEFAULT NOW()
    );

-- ============================================================
-- Audit Log — enhanced with per-stage latency breakdown
-- ============================================================
CREATE TABLE IF NOT EXISTS
    audit_log (
        id BIGSERIAL PRIMARY KEY,
        ts TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        agent_id VARCHAR(64) NOT NULL,
        agent_class_id VARCHAR(64) DEFAULT '',
        action VARCHAR(128) NOT NULL,
        bank_connection_id VARCHAR(64) DEFAULT '',
        params JSONB DEFAULT '{}',
        response_data JSONB DEFAULT NULL,
        decision VARCHAR(16) NOT NULL, -- allow / deny
        deny_stage VARCHAR(32) DEFAULT '', -- killswitch / constraint / policy / spend
        deny_rule VARCHAR(64) DEFAULT '',
        deny_ref VARCHAR(256) DEFAULT '',
        reason TEXT DEFAULT '',
        total_latency_ms DOUBLE PRECISION DEFAULT 0,
        killswitch_latency_ms DOUBLE PRECISION DEFAULT 0,
        policy_latency_ms DOUBLE PRECISION DEFAULT 0,
        spend_check_latency_ms DOUBLE PRECISION DEFAULT 0,
        constraint_latency_ms DOUBLE PRECISION DEFAULT 0,
        downstream_latency_ms DOUBLE PRECISION DEFAULT 0,
        governance_overhead_ms DOUBLE PRECISION DEFAULT 0,
        prev_hash VARCHAR(64) DEFAULT '',
        entry_hash VARCHAR(64) NOT NULL
    );

CREATE INDEX IF NOT EXISTS idx_audit_agent ON audit_log (agent_id);

CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log (ts);

CREATE INDEX IF NOT EXISTS idx_audit_decision ON audit_log (decision);

CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_log (action);

CREATE INDEX IF NOT EXISTS idx_audit_class ON audit_log (agent_class_id);

-- ============================================================
-- Stop Events Log (emergency stop history)
-- ============================================================
CREATE TABLE IF NOT EXISTS
    stop_events (
        id SERIAL PRIMARY KEY,
        scope VARCHAR(32) NOT NULL, -- fleet / class / instance
        target_id VARCHAR(64),
        action VARCHAR(16) NOT NULL, -- stop / resume
        triggered_by VARCHAR(128) DEFAULT 'operator',
        reason TEXT DEFAULT '',
        created_at TIMESTAMPTZ DEFAULT NOW()
    );

-- ============================================================
-- Fleet Caps (platform-wide spend ceilings and rate limits)
-- ============================================================
CREATE TABLE IF NOT EXISTS
    fleet_caps (
        id INT PRIMARY KEY DEFAULT 1,
        caps JSONB DEFAULT '{}',
        rate_limits JSONB DEFAULT '{}',
        fleet_rules JSONB DEFAULT '[]',
        updated_by VARCHAR(128) DEFAULT 'admin',
        updated_at TIMESTAMPTZ DEFAULT NOW()
    );

INSERT INTO
    fleet_caps (id, caps, rate_limits)
VALUES
    (1, '{}', '{}') ON CONFLICT (id)
DO NOTHING;

-- ============================================================
-- Redaction Keys (audit and stream key redaction registry)
-- ============================================================
CREATE TABLE IF NOT EXISTS
    redaction_keys (
        id INT PRIMARY KEY DEFAULT 1,
        keys JSONB DEFAULT '[]',
        updated_by VARCHAR(128) DEFAULT 'admin',
        updated_at TIMESTAMPTZ DEFAULT NOW()
    );

INSERT INTO
    redaction_keys (id, keys)
VALUES
    (1, '[]') ON CONFLICT (id)
DO NOTHING;

-- ============================================================
-- Guardrail Versions (immutable audit trail of manifest revisions)
-- ============================================================
CREATE TABLE IF NOT EXISTS
    guardrail_versions (
        id BIGSERIAL PRIMARY KEY,
        scope VARCHAR(32) NOT NULL,
        target_id VARCHAR(64),
        version INT NOT NULL DEFAULT 1,
        manifest JSONB NOT NULL,
        changed_by VARCHAR(128) DEFAULT 'operator',
        change_summary TEXT DEFAULT '',
        created_at TIMESTAMPTZ DEFAULT NOW()
    );

CREATE INDEX IF NOT EXISTS idx_guardrail_versions_scope_target ON guardrail_versions (scope, COALESCE(target_id, '__global__'), version DESC);
