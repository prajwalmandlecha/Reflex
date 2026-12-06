"""Async PostgreSQL connection pool using asyncpg and self-healing schema initialization."""

import logging
import asyncpg
from app.config import settings

logger = logging.getLogger(__name__)

pool: asyncpg.Pool | None = None


def _raw_dsn() -> str:
    """Convert SQLAlchemy-style DSN to plain postgres:// for asyncpg."""
    dsn = settings.pg_dsn
    if dsn.startswith("postgresql+asyncpg://"):
        dsn = dsn.replace("postgresql+asyncpg://", "postgres://", 1)
    return dsn


async def init_pool() -> asyncpg.Pool:
    global pool
    pool = await asyncpg.create_pool(
        _raw_dsn(),
        min_size=2,
        max_size=10,
        command_timeout=30,
    )
    await init_db_schema()
    return pool


async def init_db_schema():
    """Ensure all required tables and sequence generators exist in Postgres."""
    global pool
    if not pool:
        return

    schema_sql = """
    CREATE TABLE IF NOT EXISTS config_version (
        id                      INT PRIMARY KEY DEFAULT 1,
        version                 BIGINT NOT NULL DEFAULT 1,
        updated_at              TIMESTAMPTZ DEFAULT NOW()
    );
    INSERT INTO config_version (id, version) VALUES (1, 1) ON CONFLICT DO NOTHING;

    CREATE TABLE IF NOT EXISTS agent_classes (
        id                      VARCHAR(64) PRIMARY KEY,
        name                    VARCHAR(128) NOT NULL,
        description             TEXT DEFAULT '',
        default_allowed_tools   TEXT[] DEFAULT '{}',
        default_constraints     JSONB DEFAULT '{}',
        default_caps            JSONB DEFAULT '{}',
        default_rules           JSONB DEFAULT '[]',
        status                  VARCHAR(32) DEFAULT 'active',
        created_at              TIMESTAMPTZ DEFAULT NOW(),
        updated_at              TIMESTAMPTZ DEFAULT NOW()
    );
    -- Self-healing: add default_rules column to existing agent_classes tables.
    ALTER TABLE agent_classes ADD COLUMN IF NOT EXISTS default_rules JSONB DEFAULT '[]';

    CREATE TABLE IF NOT EXISTS agent_instances (
        id                      VARCHAR(64) PRIMARY KEY,
        class_id                VARCHAR(64) NOT NULL REFERENCES agent_classes(id) ON DELETE CASCADE,
        status                  VARCHAR(32) DEFAULT 'active',
        constraint_overrides    JSONB DEFAULT '{}',
        cap_overrides           JSONB DEFAULT '{}',
        tool_overrides          TEXT[] DEFAULT NULL,
        created_at              TIMESTAMPTZ DEFAULT NOW(),
        updated_at              TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS bank_connections (
        id                      VARCHAR(64) PRIMARY KEY,
        name                    VARCHAR(128) NOT NULL,
        source_type             VARCHAR(32) NOT NULL,
        mcp_url                 TEXT,
        base_url                TEXT,
        openapi_spec            TEXT,
        credential_type         VARCHAR(32),
        encrypted_creds         TEXT,
        status                  VARCHAR(32) DEFAULT 'pending',
        sensitive_response      BOOLEAN DEFAULT false,
        custom_headers          JSONB DEFAULT '{}'::jsonb,
        created_at              TIMESTAMPTZ DEFAULT NOW(),
        updated_at              TIMESTAMPTZ DEFAULT NOW()
    );
    -- Self-healing: add newer columns to existing tables.
    ALTER TABLE bank_connections ADD COLUMN IF NOT EXISTS sensitive_response BOOLEAN DEFAULT false;
    ALTER TABLE bank_connections ADD COLUMN IF NOT EXISTS custom_headers JSONB DEFAULT '{}'::jsonb;

    CREATE TABLE IF NOT EXISTS tools (
        id                      SERIAL PRIMARY KEY,
        bank_connection_id      VARCHAR(64) NOT NULL REFERENCES bank_connections(id) ON DELETE CASCADE,
        name                    VARCHAR(128) NOT NULL,
        description             TEXT DEFAULT '',
        input_schema            JSONB DEFAULT '{}',
        underlying_ops          JSONB DEFAULT '[]',
        exposed                 BOOLEAN DEFAULT true,
        sensitive_response      BOOLEAN DEFAULT false,
        redact_request_keys     JSONB DEFAULT '[]',
        redact_response_keys    JSONB DEFAULT '[]',
        created_at              TIMESTAMPTZ DEFAULT NOW()
    );
    -- Self-healing: add the sensitive_response column to existing tools tables.
    ALTER TABLE tools ADD COLUMN IF NOT EXISTS sensitive_response BOOLEAN DEFAULT false;
    -- Self-healing: per-tool param-level redaction key lists (audit/stream only).
    ALTER TABLE tools ADD COLUMN IF NOT EXISTS redact_request_keys JSONB DEFAULT '[]';
    ALTER TABLE tools ADD COLUMN IF NOT EXISTS redact_response_keys JSONB DEFAULT '[]';

    -- MCP resources exposed by a native MCP bank connection (resources/list).
    CREATE TABLE IF NOT EXISTS resources (
        id                      SERIAL PRIMARY KEY,
        bank_connection_id      VARCHAR(64) NOT NULL REFERENCES bank_connections(id) ON DELETE CASCADE,
        uri                     TEXT NOT NULL,
        name                    VARCHAR(256) DEFAULT '',
        description             TEXT DEFAULT '',
        mime_type               VARCHAR(128) DEFAULT '',
        exposed                 BOOLEAN DEFAULT true,
        created_at              TIMESTAMPTZ DEFAULT NOW()
    );

    -- MCP prompts exposed by a native MCP bank connection (prompts/list).
    CREATE TABLE IF NOT EXISTS prompts (
        id                      SERIAL PRIMARY KEY,
        bank_connection_id      VARCHAR(64) NOT NULL REFERENCES bank_connections(id) ON DELETE CASCADE,
        name                    VARCHAR(128) NOT NULL,
        description             TEXT DEFAULT '',
        arguments               JSONB DEFAULT '[]',
        exposed                 BOOLEAN DEFAULT true,
        created_at              TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS policies (
        id                      SERIAL PRIMARY KEY,
        name                    VARCHAR(128) NOT NULL,
        scope                   VARCHAR(32) NOT NULL DEFAULT 'global',
        target_id               VARCHAR(64),
        type                    VARCHAR(32) NOT NULL DEFAULT 'rego',
        version                 INT NOT NULL DEFAULT 1,
        rego_source             TEXT,
        visual_rules            JSONB DEFAULT '[]',
        groups                  JSONB DEFAULT '{}',
        status                  VARCHAR(32) DEFAULT 'draft',
        created_at              TIMESTAMPTZ DEFAULT NOW(),
        updated_at              TIMESTAMPTZ DEFAULT NOW()
    );
    -- Self-healing: named tool groups for the manifest compiler (added 2026-11).
    ALTER TABLE policies ADD COLUMN IF NOT EXISTS groups JSONB DEFAULT '{}';
    -- Critical: unique index ordered before any policy insertions/upserts to prevent 42P10
    CREATE UNIQUE INDEX IF NOT EXISTS idx_policies_unique_scope
        ON policies (name, scope, COALESCE(target_id, '__global__'));

    -- Global fleet-scoped spend caps. A single row (id=1) holds the platform-wide
    -- caps as JSONB keyed by tool name, e.g.:
    -- {
    --   "transfer_money": [
    --     {"param": "amount_cents", "window": "daily", "limit_cents": 5000000}
    --   ]
    -- }
    -- These are injected into every agent's effective_constraints as
    -- shared_caps entries with scope "fleet" (see config_propagation), so the
    -- gateway enforces them with a single shared Redis counter per tool+param.
    CREATE TABLE IF NOT EXISTS fleet_caps (
        id                      INT PRIMARY KEY DEFAULT 1,
        caps                    JSONB DEFAULT '{}',
        rate_limits             JSONB DEFAULT '{}',
        fleet_rules             JSONB DEFAULT '[]',
        updated_by              VARCHAR(128) DEFAULT 'admin',
        updated_at              TIMESTAMPTZ DEFAULT NOW()
    );
    INSERT INTO fleet_caps (id, caps) VALUES (1, '{}') ON CONFLICT (id) DO NOTHING;
    -- Self-healing: add the rate_limits column to existing fleet_caps tables
    -- created before this column existed (idempotent, no-op if already present).
    ALTER TABLE fleet_caps ADD COLUMN IF NOT EXISTS rate_limits JSONB DEFAULT '{}';
    ALTER TABLE fleet_caps ADD COLUMN IF NOT EXISTS fleet_rules JSONB DEFAULT '[]';

    CREATE TABLE IF NOT EXISTS redaction_keys (
        id                      INT PRIMARY KEY DEFAULT 1,
        keys                    JSONB DEFAULT '[]',
        updated_by              VARCHAR(128) DEFAULT 'admin',
        updated_at              TIMESTAMPTZ DEFAULT NOW()
    );
    INSERT INTO redaction_keys (id, keys) VALUES (1, '[]') ON CONFLICT (id) DO NOTHING;

    CREATE TABLE IF NOT EXISTS policy_changelog (
        id                      SERIAL PRIMARY KEY,
        policy_id               INT REFERENCES policies(id) ON DELETE SET NULL,
        changed_by              VARCHAR(128) DEFAULT 'operator',
        change_type             VARCHAR(32) NOT NULL,
        old_value               JSONB,
        new_value               JSONB,
        changed_at              TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS audit_log (
        id                      BIGSERIAL PRIMARY KEY,
        ts                      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        agent_id                VARCHAR(64) NOT NULL,
        agent_class_id          VARCHAR(64) DEFAULT '',
        action                  VARCHAR(128) NOT NULL,
        bank_connection_id      VARCHAR(64) DEFAULT '',
        params                  JSONB DEFAULT '{}',
        response_data           JSONB DEFAULT NULL,
        decision                VARCHAR(16) NOT NULL,
        deny_stage              VARCHAR(32) DEFAULT '',
        reason                  TEXT DEFAULT '',
        total_latency_ms        DOUBLE PRECISION DEFAULT 0,
        killswitch_latency_ms   DOUBLE PRECISION DEFAULT 0,
        policy_latency_ms       DOUBLE PRECISION DEFAULT 0,
        spend_check_latency_ms  DOUBLE PRECISION DEFAULT 0,
        constraint_latency_ms   DOUBLE PRECISION DEFAULT 0,
        downstream_latency_ms   DOUBLE PRECISION DEFAULT 0,
        governance_overhead_ms  DOUBLE PRECISION DEFAULT 0,
        prev_hash               VARCHAR(64) DEFAULT '',
        entry_hash              VARCHAR(64) NOT NULL
    );
    -- Self-healing: add the response_data column to existing audit_log tables
    -- created before this column existed (idempotent, no-op if already present).
    ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS response_data JSONB DEFAULT NULL;
    -- Structured deny contract: which rule within the stage denied, and what
    -- entity it attaches to (tool.param, counter key, agent/class id, policy).
    ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS deny_rule VARCHAR(64) DEFAULT '';
    ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS deny_ref VARCHAR(256) DEFAULT '';

    CREATE TABLE IF NOT EXISTS stop_events (
        id                      SERIAL PRIMARY KEY,
        scope                   VARCHAR(32) NOT NULL,
        target_id               VARCHAR(64),
        action                  VARCHAR(16) NOT NULL,
        triggered_by            VARCHAR(128) DEFAULT 'operator',
        reason                  TEXT DEFAULT '',
        created_at              TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS users (
        id                      VARCHAR(64) PRIMARY KEY,
        email                   VARCHAR(255) NOT NULL UNIQUE,
        full_name               VARCHAR(128) NOT NULL,
        password_hash           VARCHAR(255) NOT NULL,
        role                    VARCHAR(32) NOT NULL DEFAULT 'auditor',
        status                  VARCHAR(32) NOT NULL DEFAULT 'active',
        must_change_password    BOOLEAN DEFAULT false,
        created_at              TIMESTAMPTZ DEFAULT NOW(),
        updated_at              TIMESTAMPTZ DEFAULT NOW(),
        last_login_at           TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS user_sessions (
        id                      VARCHAR(64) PRIMARY KEY,
        user_id                 VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_jti               VARCHAR(64) NOT NULL UNIQUE,
        ip_address              VARCHAR(45) DEFAULT '',
        user_agent              TEXT DEFAULT '',
        created_at              TIMESTAMPTZ DEFAULT NOW(),
        expires_at              TIMESTAMPTZ NOT NULL,
        revoked                 BOOLEAN DEFAULT false
    );

    CREATE TABLE IF NOT EXISTS user_audit_log (
        id                      BIGSERIAL PRIMARY KEY,
        actor_id                VARCHAR(64) NOT NULL,
        actor_email             VARCHAR(255) NOT NULL,
        action                  VARCHAR(64) NOT NULL,
        target_user_id          VARCHAR(64) DEFAULT '',
        target_email            VARCHAR(255) DEFAULT '',
        details                 JSONB DEFAULT '{}',
        created_at              TIMESTAMPTZ DEFAULT NOW(),
        prev_hash               VARCHAR(64) DEFAULT '',
        entry_hash              VARCHAR(64) DEFAULT ''
    );
    -- Self-healing: hash-chain columns for the ops trail (added 2026-11).
    ALTER TABLE user_audit_log ADD COLUMN IF NOT EXISTS prev_hash VARCHAR(64) DEFAULT '';
    ALTER TABLE user_audit_log ADD COLUMN IF NOT EXISTS entry_hash VARCHAR(64) DEFAULT '';

    -- Instance ownership: who minted the agent. Powers the personal Activity
    -- feed (operators only see tool calls from agents they registered).
    ALTER TABLE agent_instances ADD COLUMN IF NOT EXISTS created_by VARCHAR(64) REFERENCES users(id) ON DELETE SET NULL;

    CREATE TABLE IF NOT EXISTS guardrail_versions (
        id                      BIGSERIAL PRIMARY KEY,
        scope                   VARCHAR(32) NOT NULL,
        target_id               VARCHAR(64),
        version                 INT NOT NULL DEFAULT 1,
        manifest                JSONB NOT NULL,
        changed_by              VARCHAR(128) DEFAULT 'operator',
        change_summary          TEXT DEFAULT '',
        created_at              TIMESTAMPTZ DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);
    CREATE INDEX IF NOT EXISTS idx_users_role ON users (role);
    CREATE INDEX IF NOT EXISTS idx_users_status ON users (status);
    CREATE INDEX IF NOT EXISTS idx_guardrail_versions_scope_target
        ON guardrail_versions (scope, COALESCE(target_id, '__global__'), version DESC);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON user_sessions (user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_jti ON user_sessions (token_jti);

    INSERT INTO users (id, email, full_name, password_hash, role, status, must_change_password) VALUES
    ('usr_admin_01', 'admin@reflex.local', 'System Admin', 'pbkdf2_sha256$100000$salt_admin_2026$3f10cb61337a3178f2db704ea826f7e019dc7882f5b6f14fdc4579df96a15e5f', 'admin', 'active', false),
    ('usr_operator_01', 'operator@reflex.local', 'Lead Operator', 'pbkdf2_sha256$100000$salt_oper_2026$260a845794d4c671033f3d1d4bb3ab83196cb0f605c132cd5fdb06d1e4a3bc76', 'operator', 'active', false),
    ('usr_auditor_01', 'auditor@reflex.local', 'Compliance Auditor', 'pbkdf2_sha256$100000$salt_audit_2026$87e76b939cca6635208fcefc3fc3cb240112e9dda19eedd259c5db833b28e232', 'auditor', 'active', false)
    ON CONFLICT (email) DO NOTHING;

    -- Default Rego Security Policy (global scope baseline). Mirrors
    -- db/migrations/002_seed.sql so the backend is self-sufficient and does
    -- not depend on the docker-entrypoint-initdb.d mount.
    INSERT INTO policies (name, scope, target_id, type, version, rego_source, status) VALUES
    ('default', 'global', NULL, 'rego', 1, '
package agp.authz

import rego.v1

default allow := false
default deny := false

# Rule 1: Explicit Per-Agent Allowed Tools Whitelist (ABAC)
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

# Rule 1b: Prompts & Resources are governed by their own `exposed` flag, not the
# tool whitelist.
allow if {
	input.resource in {"prompt", "resource"}
	not deny
}

reason := sprintf("prompt/resource ''%s'' allowed (exposed flag governs read access)", [input.action]) if {
	input.resource in {"prompt", "resource"}
	not deny
}

# Execution Time Window (business hours) — enforced in Rego. The tool''s
# effective constraints are passed in as input.constraints. If a tool declares
# a time_window {start, end} in HH:MM UTC, calls outside that window are denied.
# Handles overnight windows (start > end) by wrapping past midnight.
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
', 'active')
    ON CONFLICT DO NOTHING;

    -- Indexes required by upserts and hot query paths. These mirror
    -- db/migrations/001_schema.sql; without them the policies ON CONFLICT
    -- upsert raises 42P10 and audit queries full-table-scan on a DB that was
    -- initialized by this function instead of the SQL migration.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_policies_unique_scope
        ON policies (name, scope, COALESCE(target_id, '__global__'));
    CREATE INDEX IF NOT EXISTS idx_audit_agent ON audit_log(agent_id);
    CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_log(ts);
    CREATE INDEX IF NOT EXISTS idx_audit_decision ON audit_log(decision);
    CREATE INDEX IF NOT EXISTS idx_audit_action ON audit_log(action);
    CREATE INDEX IF NOT EXISTS idx_audit_class ON audit_log(agent_class_id);
    -- Class name is the unique human-facing governance identity (G15).
    CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_classes_name ON agent_classes(name);
    """
    async with pool.acquire() as conn:
        await conn.execute(schema_sql)
    logger.info("Database schema initialized and verified successfully")


async def close_pool():
    global pool
    if pool:
        await pool.close()
        pool = None


def get_pool() -> asyncpg.Pool:
    assert pool is not None, "Database pool not initialized"
    return pool
