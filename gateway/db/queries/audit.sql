-- name: GetLastAuditEntryHash :one
SELECT
    entry_hash
FROM
    audit_log
ORDER BY
    id DESC
LIMIT
    1;

-- name: ListAuditLogVerifyBatch :many
SELECT
    id,
    ts,
    agent_id,
    agent_class_id,
    action,
    bank_connection_id,
    params,
    response_data,
    decision,
    deny_stage,
    deny_rule,
    deny_ref,
    governance_overhead_ms,
    reason,
    prev_hash,
    entry_hash
FROM
    audit_log
WHERE
    id > @after_id
ORDER BY
    id ASC
LIMIT
    @batch_limit;

-- name: InsertAuditEntry :exec
INSERT INTO
    audit_log (
        ts,
        agent_id,
        agent_class_id,
        action,
        bank_connection_id,
        params,
        response_data,
        decision,
        deny_stage,
        deny_rule,
        deny_ref,
        reason,
        total_latency_ms,
        killswitch_latency_ms,
        policy_latency_ms,
        spend_check_latency_ms,
        constraint_latency_ms,
        downstream_latency_ms,
        governance_overhead_ms,
        prev_hash,
        entry_hash
    )
VALUES
    (
        @ts,
        @agent_id,
        @agent_class_id,
        @action,
        @bank_connection_id,
        @params::jsonb,
        @response_data::jsonb,
        @decision,
        @deny_stage,
        @deny_rule,
        @deny_ref,
        @reason,
        @total_latency_ms,
        @killswitch_latency_ms,
        @policy_latency_ms,
        @spend_check_latency_ms,
        @constraint_latency_ms,
        @downstream_latency_ms,
        @governance_overhead_ms,
        @prev_hash,
        @entry_hash
    );