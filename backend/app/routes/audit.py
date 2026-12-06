import csv
import datetime
import hashlib
import io
import json
from fastapi import APIRouter, Depends, Query
from fastapi.responses import PlainTextResponse
from app.auth import require_permission
from app.database import get_pool
from app.models.audit import AuditLogResponse, AuditVerificationResult


def _go_rfc3339nano(ts: datetime.datetime) -> str:
    """Format a UTC datetime exactly as Go's encoding/json marshals time.Time
    (RFC3339Nano): 'Z' suffix, fractional seconds present only when non-zero,
    trailing zeros trimmed. Must match the gateway's hash input byte-for-byte."""
    base = ts.strftime("%Y-%m-%dT%H:%M:%S")
    micro = ts.microsecond
    if micro:
        frac = f"{micro:06d}".rstrip("0")
        return f"{base}.{frac}Z"
    return f"{base}Z"


def _go_json(value) -> str:
    """Serialize exactly like Go's encoding/json (json.Marshal defaults):
    compact separators, HTML escaping of < > &, sorted map keys, UTF-8 raw."""
    s = json.dumps(value, separators=(",", ":"), ensure_ascii=False, sort_keys=True)
    return s.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")


def _go_float(f: float) -> str:
    """Match Go's float64 JSON encoding ('f' format below 1e21, shortest
    round-trip): whole numbers print without a decimal point."""
    if f != f or f in (float("inf"), float("-inf")):
        return "0"
    if f == int(f) and abs(f) < 1e21:
        return str(int(f))
    return repr(f)


def _record_val(row, key: str, default=None):
    try:
        return row[key]
    except (KeyError, IndexError, TypeError):
        return default


def _compute_entry_hash(prev_hash: str, row, fmt: str = "current", spend_delta: int = 0) -> str:
    """Recompute the gateway's SHA-256 entry hash for a stored row.

    Must produce BYTE-IDENTICAL output to the gateway's
    json.Marshal(hashContent{...}) (internal/audit/logger.go): same fields in
    struct-declaration order, params/response_data included (sorted map keys,
    Go HTML escaping), and Go float64 formatting for the latency. Timestamp is
    normalized to UTC with microsecond precision to match the gateway's
    Truncate(time.Microsecond).UTC().

    fmt="current": current hashContent including bank_connection_id, deny_rule, deny_ref.
    fmt="v1": historical 2026-08-19 hashContent (params + response_data without bank_connection_id/deny_rule/deny_ref).
    fmt="legacy": pre-2026-08-19 hashContent — spend_delta instead of params/response_data.
    The verifier accepts a row under any format so historical rows stay verifiable.
    """
    ts = row["ts"]
    if ts.tzinfo is None:
        ts = ts.replace(tzinfo=datetime.timezone.utc)
    ts = ts.astimezone(datetime.timezone.utc)

    params = row["params"]
    if isinstance(params, str):
        params = json.loads(params)
    response_data = _record_val(row, "response_data")
    if isinstance(response_data, str):
        response_data = json.loads(response_data)

    if fmt == "current":
        payload = (
            '{"ts":' + json.dumps(_go_rfc3339nano(ts), ensure_ascii=False)
            + ',"agent_id":' + _go_json(row["agent_id"])
            + ',"agent_class_id":' + _go_json(row["agent_class_id"] or "")
            + ',"action":' + _go_json(row["action"])
            + ',"bank_connection_id":' + _go_json(_record_val(row, "bank_connection_id") or "")
            + ',"params":' + (_go_json(params) if params is not None else "null")
            + ',"response_data":' + (_go_json(response_data) if response_data is not None else "null")
            + ',"decision":' + _go_json(row["decision"])
            + ',"deny_stage":' + _go_json(row["deny_stage"] or "")
            + ',"deny_rule":' + _go_json(_record_val(row, "deny_rule") or "")
            + ',"deny_ref":' + _go_json(_record_val(row, "deny_ref") or "")
            + ',"governance_overhead_ms":' + _go_float(float(row["governance_overhead_ms"] or 0.0))
            + ',"reason":' + _go_json(row["reason"] or "")
            + "}"
        )
    elif fmt == "v1":
        payload = (
            '{"ts":' + json.dumps(_go_rfc3339nano(ts), ensure_ascii=False)
            + ',"agent_id":' + _go_json(row["agent_id"])
            + ',"agent_class_id":' + _go_json(row["agent_class_id"] or "")
            + ',"action":' + _go_json(row["action"])
            + ',"params":' + (_go_json(params) if params is not None else "null")
            + ',"response_data":' + (_go_json(response_data) if response_data is not None else "null")
            + ',"decision":' + _go_json(row["decision"])
            + ',"deny_stage":' + _go_json(row["deny_stage"] or "")
            + ',"governance_overhead_ms":' + _go_float(float(row["governance_overhead_ms"] or 0.0))
            + ',"reason":' + _go_json(row["reason"] or "")
            + "}"
        )
    else:
        payload = (
            '{"ts":' + json.dumps(_go_rfc3339nano(ts), ensure_ascii=False)
            + ',"agent_id":' + _go_json(row["agent_id"])
            + ',"agent_class_id":' + _go_json(row["agent_class_id"] or "")
            + ',"action":' + _go_json(row["action"])
            + ',"decision":' + _go_json(row["decision"])
            + ',"deny_stage":' + _go_json(row["deny_stage"] or "")
            + ',"spend_delta":' + str(int(spend_delta))
            + ',"governance_overhead_ms":' + _go_float(float(row["governance_overhead_ms"] or 0.0))
            + ',"reason":' + _go_json(row["reason"] or "")
            + "}"
        )
    h = hashlib.sha256()
    h.update(prev_hash.encode())
    h.update(payload.encode())
    return h.hexdigest()

def _legacy_spend_delta_candidates(row) -> list:
    """The legacy hashContent included the call's spend delta (cents), which is
    not persisted. Allowed calls committed a positive delta derived from the
    call's numeric params (major-unit params are dollars -> cents); everything
    else committed 0. The chain linkage (prev_hash) still binds the row, so
    recovering delta from the row's own declared params is sound for legacy
    verification."""
    deltas = [0]
    params = row["params"]
    if isinstance(params, str):
        try:
            params = json.loads(params)
        except (json.JSONDecodeError, TypeError):
            params = None
    if isinstance(params, dict):
        for v in params.values():
            if isinstance(v, bool) or not isinstance(v, (int, float)):
                continue
            cents = int(round(abs(v) * 100))
            if cents not in deltas:
                deltas.append(cents)
            whole = int(abs(v))
            if whole not in deltas:
                deltas.append(whole)
    return deltas


router = APIRouter(prefix="/api/v1/audit", tags=["Audit Log"])


@router.get("", response_model=list[AuditLogResponse])
async def list_audit_log(
    agent_id: str | None = Query(None),
    agent_class_id: str | None = Query(None),
    action: str | None = Query(None),
    decision: str | None = Query(None),
    limit: int = Query(50, ge=1, le=1000),
    offset: int = Query(0, ge=0),
    current_user: dict = Depends(require_permission("audit:read")),
):
    pool = get_pool()
    query = "SELECT * FROM audit_log WHERE 1=1"
    params = []
    idx = 1

    if agent_id:
        query += f" AND agent_id = ${idx}"
        params.append(agent_id)
        idx += 1
    if agent_class_id:
        query += f" AND agent_class_id = ${idx}"
        params.append(agent_class_id)
        idx += 1
    if action:
        query += f" AND action = ${idx}"
        params.append(action)
        idx += 1
    if decision:
        query += f" AND decision = ${idx}"
        params.append(decision)
        idx += 1

    query += f" ORDER BY id DESC LIMIT ${idx} OFFSET ${idx+1}"
    params.extend([limit, offset])

    async with pool.acquire() as conn:
        rows = await conn.fetch(query, *params)

    res = []
    for r in rows:
        p = json.loads(r["params"]) if isinstance(r["params"], str) else (r["params"] or {})
        response_data = r["response_data"]
        if isinstance(response_data, str):
            try:
                response_data = json.loads(response_data)
            except json.JSONDecodeError:
                response_data = None
        res.append(AuditLogResponse(
            id=r["id"],
            ts=r["ts"],
            agent_id=r["agent_id"],
            agent_class_id=r["agent_class_id"] or "",
            action=r["action"],
            bank_connection_id=r["bank_connection_id"] or "",
            params=p,
            response_data=response_data,
            decision=r["decision"],
            deny_stage=r["deny_stage"] or "",
            deny_rule=r["deny_rule"] or "",
            deny_ref=r["deny_ref"] or "",
            reason=r["reason"] or "",
            total_latency_ms=r["total_latency_ms"] or 0.0,
            killswitch_latency_ms=r["killswitch_latency_ms"] or 0.0,
            policy_latency_ms=r["policy_latency_ms"] or 0.0,
            spend_check_latency_ms=r["spend_check_latency_ms"] or 0.0,
            constraint_latency_ms=r["constraint_latency_ms"] or 0.0,
            downstream_latency_ms=r["downstream_latency_ms"] or 0.0,
            governance_overhead_ms=r["governance_overhead_ms"] or 0.0,
            prev_hash=r["prev_hash"] or "",
            entry_hash=r["entry_hash"] or "",
        ))
    return res


AUDIT_VERIFY_BATCH_SIZE = 2000


@router.get("/verify", response_model=AuditVerificationResult)
async def verify_audit_log_integrity(current_user: dict = Depends(require_permission("audit:verify"))):
    return await _verify_audit_log(get_pool(), batch_size=AUDIT_VERIFY_BATCH_SIZE)


async def _verify_audit_log(pool, batch_size: int = AUDIT_VERIFY_BATCH_SIZE) -> AuditVerificationResult:
    """Verify the audit_log hash chain in keyset-paginated batches."""
    total_records = 0
    prev_hash = ""
    last_good_id = 0
    after_id = 0

    async with pool.acquire() as conn:
        while True:
            rows = await conn.fetch(
                """
                SELECT id, ts, agent_id, agent_class_id, action, bank_connection_id, params, response_data, decision, deny_stage, deny_rule, deny_ref, governance_overhead_ms, reason, prev_hash, entry_hash
                FROM audit_log
                WHERE id > $1
                ORDER BY id ASC
                LIMIT $2
                """,
                after_id,
                batch_size,
            )
            if not rows:
                break

            for r in rows:
                after_id = r["id"]
                total_records += 1
                row_prev_hash = r["prev_hash"] or ""
                # 1. Linkage: this row must chain to the previous row's entry_hash.
                if row_prev_hash != prev_hash:
                    return AuditVerificationResult(
                        valid=False,
                        total_records=total_records,
                        verified_until_id=last_good_id,
                        error_message=f"Hash chain mismatch at row ID {r['id']}: expected prev_hash '{prev_hash}', got '{r['prev_hash']}'",
                    )
                # 2. Content integrity: recompute the hash from the stored fields so a
                # row whose content was edited (while keeping both hashes) is caught.
                verified = (
                    _compute_entry_hash(prev_hash, r, "current") == r["entry_hash"]
                    or _compute_entry_hash(prev_hash, r, "v1") == r["entry_hash"]
                )
                if not verified:
                    # Legacy rows (pre-2026-08-19) hashed with the old field set,
                    # including the call's spend delta (not persisted — recover from
                    # the row's own declared params).
                    for delta in _legacy_spend_delta_candidates(r):
                        if _compute_entry_hash(prev_hash, r, "legacy", delta) == r["entry_hash"]:
                            verified = True
                            break
                if not verified:
                    return AuditVerificationResult(
                        valid=False,
                        total_records=total_records,
                        verified_until_id=last_good_id,
                        error_message=f"Content hash mismatch at row ID {r['id']}: stored entry_hash does not match recomputed content hash",
                    )
                prev_hash = r["entry_hash"]
                last_good_id = r["id"]

            if len(rows) < batch_size:
                break

    if total_records == 0:
        return AuditVerificationResult(valid=True, total_records=0, verified_until_id=0)

    ops_result = await _verify_ops_trail(pool, batch_size=batch_size)

    return AuditVerificationResult(
        valid=ops_result["valid"],
        total_records=total_records,
        verified_until_id=last_good_id,
        ops_trail=ops_result,
    )


async def _verify_ops_trail(pool, batch_size: int = AUDIT_VERIFY_BATCH_SIZE) -> dict:
    """Verify the hash chain of the ops trail (user_audit_log) in batches.

    Rows written before the chain existed carry entry_hash='' — linkage-only
    (their count is reported as unchained so a blanked trail is visible)."""
    total_records = 0
    unchained = 0
    prev_hash = ""
    after_id = 0

    async with pool.acquire() as conn:
        while True:
            rows = await conn.fetch(
                "SELECT id, actor_id, actor_email, action, target_user_id, target_email, details, created_at, prev_hash, entry_hash "
                "FROM user_audit_log WHERE id > $1 ORDER BY id ASC LIMIT $2",
                after_id,
                batch_size,
            )
            if not rows:
                break

            for r in rows:
                after_id = r["id"]
                total_records += 1
                row_prev = r["prev_hash"] or ""
                if row_prev != prev_hash:
                    return {
                        "valid": False,
                        "total_records": total_records,
                        "unchained": unchained,
                        "error_message": f"Ops trail chain mismatch at row ID {r['id']}: expected prev_hash '{prev_hash}', got '{r['prev_hash']}'",
                    }
                if not r["entry_hash"]:
                    # Pre-chain legacy row — linkage only.
                    unchained += 1
                    continue
                details = r["details"]
                if isinstance(details, str):
                    try:
                        details = json.loads(details)
                    except (json.JSONDecodeError, TypeError):
                        details = {}
                created_at = r["created_at"]
                if created_at.tzinfo is None:
                    created_at = created_at.replace(tzinfo=datetime.timezone.utc)
                content = json.dumps(
                    {
                        "actor_id": r["actor_id"],
                        "actor_email": r["actor_email"],
                        "action": r["action"],
                        "target_user_id": r["target_user_id"] or "",
                        "target_email": r["target_email"] or "",
                        "details": details,
                        "created_at": created_at.astimezone(datetime.timezone.utc).isoformat(),
                    },
                    separators=(",", ":"),
                    ensure_ascii=False,
                    sort_keys=True,
                )
                h = hashlib.sha256()
                h.update(prev_hash.encode())
                h.update(content.encode())
                if h.hexdigest() != r["entry_hash"]:
                    return {
                        "valid": False,
                        "total_records": total_records,
                        "unchained": unchained,
                        "error_message": f"Ops trail content hash mismatch at row ID {r['id']}: stored entry_hash does not match recomputed content hash",
                    }
                prev_hash = r["entry_hash"]

            if len(rows) < batch_size:
                break

    return {"valid": True, "total_records": total_records, "unchained": unchained, "error_message": None}


@router.get("/export")
async def export_audit_log(format: str = "csv", current_user: dict = Depends(require_permission("audit:export"))):
    pool = get_pool()
    async with pool.acquire() as conn:
        rows = await conn.fetch("SELECT * FROM audit_log ORDER BY id ASC LIMIT 5000")

    if format == "csv":
        buf = io.StringIO()
        writer = csv.writer(buf)
        writer.writerow(["id", "timestamp", "agent_id", "action", "decision", "deny_stage", "reason", "total_latency_ms", "governance_overhead_ms", "entry_hash"])
        for r in rows:
            writer.writerow([
                r["id"], r["ts"].isoformat(), r["agent_id"], r["action"], r["decision"],
                r["deny_stage"], r["reason"], r["total_latency_ms"],
                r["governance_overhead_ms"], r["entry_hash"],
            ])
        return PlainTextResponse(
            buf.getvalue(),
            media_type="text/csv",
            headers={"Content-Disposition": "attachment; filename=audit_log.csv"},
        )

    return [dict(r) for r in rows]


@router.get("/system-log")
async def list_system_audit_log(
    limit: int = Query(100, ge=1, le=1000),
    offset: int = Query(0, ge=0),
    current_user: dict = Depends(require_permission("audit:read")),
):
    """Retrieve system, administrative, governance, policy, fleet, and connection operation logs."""
    pool = get_pool()
    async with pool.acquire() as conn:
        rows = await conn.fetch(
            """
            SELECT id, actor_id, actor_email, action, target_user_id, target_email, details, created_at
            FROM user_audit_log
            ORDER BY id DESC
            LIMIT $1 OFFSET $2
            """,
            limit, offset
        )
    return [
        {
            "id": r["id"],
            "actor_id": r["actor_id"],
            "actor_email": r["actor_email"],
            "action": r["action"],
            "target_id": r["target_user_id"],
            "target_email": r["target_email"],
            "details": json.loads(r["details"]) if isinstance(r["details"], str) else (r["details"] or {}),
            "created_at": r["created_at"].isoformat() if r["created_at"] else "",
        }
        for r in rows
    ]
