-- +goose Up
-- Migration: 002_rbac_and_users.sql
-- AGP user authentication, RBAC, sessions, administrative audit trail, and instance ownership.

-- ============================================================
-- Users Table
-- ============================================================
CREATE TABLE IF NOT EXISTS users (
    id                   VARCHAR(64) PRIMARY KEY,
    email                VARCHAR(255) NOT NULL UNIQUE,
    full_name            VARCHAR(128) NOT NULL,
    password_hash        VARCHAR(255) NOT NULL,
    role                 VARCHAR(32) NOT NULL DEFAULT 'auditor', -- admin, operator, auditor
    status               VARCHAR(32) NOT NULL DEFAULT 'active',   -- active, suspended
    must_change_password BOOLEAN DEFAULT false,
    created_at           TIMESTAMPTZ DEFAULT NOW(),
    updated_at           TIMESTAMPTZ DEFAULT NOW(),
    last_login_at        TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);
CREATE INDEX IF NOT EXISTS idx_users_role ON users (role);
CREATE INDEX IF NOT EXISTS idx_users_status ON users (status);

-- ============================================================
-- User Sessions Table (active session tracking & instant revocation)
-- ============================================================
CREATE TABLE IF NOT EXISTS user_sessions (
    id         VARCHAR(64) PRIMARY KEY,
    user_id    VARCHAR(64) NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    token_jti  VARCHAR(64) NOT NULL UNIQUE,
    ip_address VARCHAR(45) DEFAULT '',
    user_agent TEXT DEFAULT '',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    revoked    BOOLEAN DEFAULT false
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON user_sessions (user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_jti ON user_sessions (token_jti);

-- ============================================================
-- User Administrative Audit Log
-- ============================================================
CREATE TABLE IF NOT EXISTS user_audit_log (
    id             BIGSERIAL PRIMARY KEY,
    actor_id       VARCHAR(64) NOT NULL,
    actor_email    VARCHAR(255) NOT NULL,
    action         VARCHAR(64) NOT NULL,
    target_user_id VARCHAR(64) DEFAULT '',
    target_email   VARCHAR(255) DEFAULT '',
    details        JSONB DEFAULT '{}',
    created_at     TIMESTAMPTZ DEFAULT NOW(),
    prev_hash      VARCHAR(64) DEFAULT '',
    entry_hash     VARCHAR(64) DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_user_audit_actor ON user_audit_log (actor_id);
CREATE INDEX IF NOT EXISTS idx_user_audit_action ON user_audit_log (action);

-- ============================================================
-- Instance Ownership
-- ============================================================
-- Links minted agent instances to the creating user for personal activity feeds.
ALTER TABLE agent_instances
    ADD COLUMN IF NOT EXISTS created_by VARCHAR(64) REFERENCES users (id) ON DELETE SET NULL;

-- ============================================================
-- Seed Default RBAC Accounts
-- ============================================================
INSERT INTO users (id, email, full_name, password_hash, role, status, must_change_password) VALUES
('usr_admin_01', 'admin@reflex.local', 'System Admin', 'pbkdf2_sha256$100000$salt_admin_2026$3f10cb61337a3178f2db704ea826f7e019dc7882f5b6f14fdc4579df96a15e5f', 'admin', 'active', false),
('usr_operator_01', 'operator@reflex.local', 'Lead Operator', 'pbkdf2_sha256$100000$salt_oper_2026$260a845794d4c671033f3d1d4bb3ab83196cb0f605c132cd5fdb06d1e4a3bc76', 'operator', 'active', false),
('usr_auditor_01', 'auditor@reflex.local', 'Compliance Auditor', 'pbkdf2_sha256$100000$salt_audit_2026$87e76b939cca6635208fcefc3fc3cb240112e9dda19eedd259c5db833b28e232', 'auditor', 'active', false)
ON CONFLICT (email) DO NOTHING;

/*
-- +goose Down
ALTER TABLE agent_instances DROP COLUMN IF EXISTS created_by;
DROP TABLE IF EXISTS user_audit_log;
DROP TABLE IF EXISTS user_sessions;
DROP TABLE IF EXISTS users;
*/
