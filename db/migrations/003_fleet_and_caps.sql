-- +goose Up
-- Migration: 003_fleet_and_caps.sql
-- Global fleet-scoped spend caps, parameter redaction keys, and guardrail manifest versioning.

-- ============================================================
-- Fleet Caps (platform-wide spend ceilings and rate limits)
-- ============================================================
CREATE TABLE IF NOT EXISTS fleet_caps (
    id          INT PRIMARY KEY DEFAULT 1,
    caps        JSONB DEFAULT '{}',
    rate_limits JSONB DEFAULT '{}',
    fleet_rules JSONB DEFAULT '[]',
    updated_by  VARCHAR(128) DEFAULT 'admin',
    updated_at  TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE fleet_caps
    ADD COLUMN IF NOT EXISTS fleet_rules JSONB DEFAULT '[]';

INSERT INTO fleet_caps (id, caps, rate_limits)
VALUES (1, '{}', '{}')
ON CONFLICT (id) DO NOTHING;

-- ============================================================
-- Redaction Keys (audit and stream key redaction registry)
-- ============================================================
CREATE TABLE IF NOT EXISTS redaction_keys (
    id         INT PRIMARY KEY DEFAULT 1,
    keys       JSONB DEFAULT '[]',
    updated_by VARCHAR(128) DEFAULT 'admin',
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

INSERT INTO redaction_keys (id, keys)
VALUES (1, '[]')
ON CONFLICT (id) DO NOTHING;

-- ============================================================
-- Guardrail Versions (immutable audit trail of manifest revisions)
-- ============================================================
CREATE TABLE IF NOT EXISTS guardrail_versions (
    id             BIGSERIAL PRIMARY KEY,
    scope          VARCHAR(32) NOT NULL,
    target_id      VARCHAR(64),
    version        INT NOT NULL DEFAULT 1,
    manifest       JSONB NOT NULL,
    changed_by     VARCHAR(128) DEFAULT 'operator',
    change_summary TEXT DEFAULT '',
    created_at     TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_guardrail_versions_scope_target
    ON guardrail_versions (scope, COALESCE(target_id, '__global__'), version DESC);

-- ============================================================
-- Agent Class Default Rules (Consolidated Visual Rule Builder)
-- ============================================================
ALTER TABLE agent_classes
    ADD COLUMN IF NOT EXISTS default_rules JSONB DEFAULT '[]';

/*
-- +goose Down
ALTER TABLE agent_classes DROP COLUMN IF EXISTS default_rules;
DROP TABLE IF EXISTS guardrail_versions;
DROP TABLE IF EXISTS redaction_keys;
DROP TABLE IF EXISTS fleet_caps;
*/
