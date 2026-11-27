'use client';

import { useState, useMemo, useEffect, useCallback, Fragment } from 'react';
import { cn } from '@/lib/utils';
import { Panel } from '@/components/gov/panel';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { formatDateTime, formatTimestamp } from '@/lib/format';
import type { AuditLogEntry } from '@/lib/types';
import { api } from '@/lib/api';
import { Search, Download, ArrowRight, ShieldCheck, AlertTriangle, AlertCircle, ChevronDown, ChevronRight } from 'lucide-react';

export function AuditLogView({
  entries,
  embedded = false,
  headerActions,
}: {
  entries: AuditLogEntry[];
  embedded?: boolean;
  headerActions?: React.ReactNode;
}) {
  const [activeTab, setActiveTab] = useState<'tools' | 'system'>('tools');
  const [search, setSearch] = useState('');
  const [outcomeFilter, setOutcomeFilter] = useState('all');
  const [exportError, setExportError] = useState('');

  const [systemLogs, setSystemLogs] = useState<any[]>([]);
  const [loadingSystem, setLoadingSystem] = useState(false);
  const [systemError, setSystemError] = useState('');

  const loadSystemLogs = useCallback(() => {
    setLoadingSystem(true);
    setSystemError('');
    api.getSystemAuditLog()
      .then(setSystemLogs)
      .catch((err) => setSystemError(err?.message || 'Failed to load system operations log'))
      .finally(() => setLoadingSystem(false));
  }, []);

  useEffect(() => {
    if (activeTab === 'system') {
      loadSystemLogs();
    }
  }, [activeTab, loadSystemLogs]);

  const [verifying, setVerifying] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggleExpand = (id: string) => setExpanded((prev) => { const next = new Set(prev); next.has(id) ? next.delete(id) : next.add(id); return next; });
  const [verifyResult, setVerifyResult] = useState<{
    ops_trail?: { valid: boolean; total_records: number; unchained?: number; error_message?: string | null } | null;
    valid: boolean;
    total_records: number;
    verified_until_id: number;
    error_message?: string;
  } | null>(null);

  const handleVerifyIntegrity = async () => {
    setVerifying(true);
    setVerifyResult(null);
    try {
      const res = await api.verifyAuditLog();
      setVerifyResult(res);
    } catch (err: any) {
      setVerifyResult({
        valid: false,
        total_records: entries.length,
        verified_until_id: 0,
        error_message: err.message || 'Verification call failed',
      });
    } finally {
      setVerifying(false);
    }
  };

  // The backend integrity error names a specific record, e.g.
  // "Hash chain mismatch at row ID 42: ...". Extract that ID so we can point
  // the operator at the exact row in the table below.
  const failedRecordId = useMemo(() => {
    if (!verifyResult || verifyResult.valid) return null;
    const m = verifyResult.error_message?.match(/row ID (\d+)/i);
    return m ? m[1] : null;
  }, [verifyResult]);

  const filtered = useMemo(() => {
    return entries.filter((e) => {
      if (search) {
        const q = search.toLowerCase();
        if (
          !(e.agentId ?? '').toLowerCase().includes(q) &&
          !(e.action ?? '').toLowerCase().includes(q) &&
          !(e.reason ?? '').toLowerCase().includes(q) &&
          !(e.operator ?? '').toLowerCase().includes(q)
        )
          return false;
      }
      if (outcomeFilter !== 'all' && e.decision !== outcomeFilter) return false;
      return true;
    });
  }, [entries, search, outcomeFilter]);

  return (
    <div className={cn('flex flex-col gap-4', !embedded && 'p-4')}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {!embedded ? (
          <div>
            <h2 className="text-sm text-ink-primary font-semibold">
              Audit Log &amp; Cryptographic Verification
            </h2>
            <p className="font-sans text-xs text-ink-secondary">
              Immutable historical record of every tool call, governance decision, and system event — tamper-evident by design.
            </p>
          </div>
        ) : (
          headerActions || <div />
        )}
        <div className="flex items-center gap-3">
          <Button
            onClick={handleVerifyIntegrity}
            disabled={verifying}
            className="border border-signal-healthy/40 bg-signal-healthy/10 text-signal-healthy hover:bg-signal-healthy/20 font-mono text-xs cursor-pointer"
          >
            <ShieldCheck className="mr-1.5 h-4 w-4" />
            {verifying ? 'Verifying Hashes...' : 'Verify Audit Chain Integrity'}
          </Button>

          <div className="flex items-center gap-2">
            {/* Server-side export: full audit log (up to 5000 rows), properly
                CSV-escaped by the backend — not limited to on-screen rows. */}
            <Button
              onClick={async () => {
                setExportError('');
                try {
                  await api.exportAuditLogCsv();
                } catch (err: any) {
                  setExportError(err.message || 'Export failed');
                }
              }}
              variant="outline"
              className="border-white/[0.08] bg-white/[0.02] text-ink-secondary hover:text-ink-primary hover:bg-white/[0.06] font-mono text-xs cursor-pointer"
            >
              <Download className="mr-1.5 h-4 w-4" />
              Export CSV
            </Button>
          </div>
        </div>
      </div>

      {exportError && (
        <div className="flex items-center gap-2 border border-signal-stopped/30 bg-signal-stopped/10 p-2.5 rounded-xl font-mono text-xs text-signal-stopped">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>Export failed: {exportError}</span>
          <button onClick={() => setExportError('')} className="ml-auto text-signal-stopped/60 hover:text-signal-stopped cursor-pointer">×</button>
        </div>
      )}

      {/* Sub-Tab Selection: Agent Tool Calls vs System & Admin Operations */}
      <div className="inline-flex w-fit items-center rounded-lg border border-white/[0.08] bg-[#0b1018] p-0.5 text-xs">
        <button
          onClick={() => setActiveTab('tools')}
          className={cn(
            'px-3 py-1.5 font-medium rounded-md transition-colors cursor-pointer',
            activeTab === 'tools'
              ? 'bg-accent/15 text-accent'
              : 'text-ink-secondary hover:text-ink-primary'
          )}
        >
          Agent Tool Calls
        </button>
        <button
          onClick={() => setActiveTab('system')}
          className={cn(
            'px-3 py-1.5 font-medium rounded-md transition-colors cursor-pointer',
            activeTab === 'system'
              ? 'bg-accent/15 text-accent'
              : 'text-ink-secondary hover:text-ink-primary'
          )}
        >
          System &amp; Admin Operations Trail
        </button>
      </div>

      {activeTab === 'tools' ? (
        <>
          {/* Verification Result Banner */}
          {verifyResult && (
            <div
              className={cn(
                'flex items-center justify-between rounded-xl border p-3.5 font-mono text-xs',
                verifyResult.valid
                  ? 'border-signal-healthy/40 bg-signal-healthy/10 text-signal-healthy'
                  : 'border-signal-stopped/40 bg-signal-stopped/10 text-signal-stopped'
              )}
            >
              <div className="flex items-center gap-2">
                {verifyResult.valid ? (
                  <ShieldCheck className="h-5 w-5 shrink-0 text-signal-healthy" />
                ) : (
                  <AlertTriangle className="h-5 w-5 shrink-0 text-signal-stopped" />
                )}
                <div>
                  <div className="font-bold uppercase tracking-wider">
                    {verifyResult.valid
                      ? 'Both Audit Chains Intact — 0 Tampered Records'
                      : 'AUDIT INTEGRITY FAILURE DETECTED'}
                  </div>
                  <div className="text-[11px] opacity-90">
                    {verifyResult.valid
                      ? `Tool-call chain: ${verifyResult.total_records} records verified. Ops trail: ${verifyResult.ops_trail ? `${verifyResult.ops_trail.total_records} records verified${verifyResult.ops_trail.unchained ? ` (${verifyResult.ops_trail.unchained} pre-chain legacy rows)` : ''}` : 'not checked'}.`
                      : verifyResult.error_message || 'Database records have been tampered with or modified.'}
                  </div>
                  {verifyResult.ops_trail && !verifyResult.ops_trail.valid && (
                    <div className="mt-1 text-[11px] font-bold uppercase">
                      Ops trail failure: {verifyResult.ops_trail.error_message}
                    </div>
                  )}
                  {!verifyResult.valid && failedRecordId && (
                    <div className="mt-1 text-[11px] font-bold uppercase tracking-wider">
                      First broken record: #{failedRecordId} — highlighted in the table below.
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Filters */}
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-secondary" />
              <Input
                placeholder="Search agent, action, operator, reason…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="border-white/[0.08] bg-white/[0.02] pl-9 font-mono text-xs placeholder:text-ink-secondary/50"
              />
            </div>
            <Select value={outcomeFilter} onValueChange={setOutcomeFilter}>
              <SelectTrigger className="w-[165px] border-white/[0.08] bg-white/[0.02] font-mono text-xs">
                <SelectValue placeholder="All outcomes" />
              </SelectTrigger>
              <SelectContent className="border-white/[0.08] bg-[#0b1018] text-ink-primary font-mono text-xs">
                <SelectItem value="all">All outcomes</SelectItem>
                <SelectItem value="allow">Allow</SelectItem>
                <SelectItem value="deny">Deny</SelectItem>
              </SelectContent>
            </Select>
            <span className="text-xs text-ink-secondary tabular">
              {filtered.length} entries
            </span>
          </div>

          {/* Table */}
          <Panel>
            <div className="max-h-[calc(100vh-320px)] overflow-auto">
              <table className="w-full">
                <thead className="sticky top-0 bg-[rgba(14,20,28,0.9)] backdrop-blur-xl">
                  <tr className="border-b border-white/5">
                    {['ID', 'Timestamp', 'Agent', 'Action', 'Outcome', 'Reason / Change', 'Latency'].map(
                      (h) => (
                        <th
                          key={h}
                          className="px-4 py-2.5 text-left text-xs text-ink-secondary"
                        >
                          {h}
                        </th>
                      )
                    )}
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((entry) => (
                    <Fragment key={entry.id}>
                    <tr
                      key={entry.id}
                      onClick={() => toggleExpand(entry.id)}
                      className={cn(
                        'cursor-pointer border-b border-white/5 transition-colors hover:bg-white/5',
                        failedRecordId &&
                          entry.id === failedRecordId &&
                          'bg-signal-stopped/10 ring-1 ring-inset ring-signal-stopped/50'
                      )}
                    >
                      <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] tabular text-ink-secondary/70">
                        <div className="flex items-center gap-1.5">
                          {expanded.has(entry.id)
                            ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-secondary" />
                            : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-secondary" />}
                          <span>#{entry.id}</span>
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-4 py-2 text-xs text-ink-secondary tabular">
                        {formatTimestamp(entry.timestamp)}
                        <div className="text-[11px] text-ink-secondary/60">
                          {formatDateTime(entry.timestamp)}
                        </div>
                      </td>
                      <td className="px-4 py-2 font-mono text-[11px] text-accent font-medium">
                        {entry.agentId === '-' ? '—' : entry.agentId}
                      </td>
                      <td className="px-4 py-2 font-mono text-xs text-ink-primary font-semibold">
                        {entry.action}
                      </td>
                      <td className="px-4 py-2">
                        <span
                          className={cn(
                            'font-mono text-[11px] font-bold px-2 py-0.5 rounded-sm border',
                            entry.decision === 'allow'
                              ? 'bg-signal-healthy/10 text-signal-healthy border-signal-healthy/30'
                              : 'bg-signal-stopped/10 text-signal-stopped border-signal-stopped/30'
                          )}
                        >
                          {entry.decision}
                        </span>
                      </td>
                      <td className="max-w-[300px] px-4 py-2 font-sans text-[11px] text-ink-secondary">
                        {entry.deny_rule && (
                          <span
                            className="mr-1.5 inline-block rounded border border-white/[0.08] bg-white/[0.03] px-1 py-0.5 text-xs text-ink-secondary"
                            title={`Deny rule${entry.deny_ref ? ` — ref: ${entry.deny_ref}` : ''}`}
                          >
                            {entry.denyStage || 'deny'}
                            {entry.deny_rule ? ` · ${entry.deny_rule}` : ''}
                          </span>
                        )}
                        {/* The old tamper self-test wrote "TAMPERED <id>" into the
                            reason column. It cannot be rewritten without breaking
                            the hash chain, so label it as what it is instead of
                            showing a scary raw string next to "0 tampered". */}
                        {/^TAMPERED\s+\d+$/i.test((entry.reason || '').trim()) ? (
                          <span
                            className="inline-flex items-center gap-1 text-signal-caution"
                            title="Written by the integrity self-test, not a current verdict. Run 'Verify Audit Chain Integrity' for the live state."
                          >
                            integrity self-test artifact
                          </span>
                        ) : (
                          entry.reason
                        )}
                        {entry.oldValue && entry.newValue && (
                          <div className="mt-0.5 flex items-center gap-1 font-mono text-[11px]">
                            <span className="text-signal-stopped">{entry.oldValue}</span>
                            <ArrowRight className="h-3 w-3 text-ink-secondary" />
                            <span className="text-signal-healthy">{entry.newValue}</span>
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-2 font-mono text-xs text-ink-secondary tabular">
                        {(() => {
                          const lat = entry.latencyMs ?? entry.total_latency_ms;
                          return typeof lat === 'number' && lat > 0 ? `${Math.round(lat)}ms` : '—';
                        })()}
                      </td>
                    </tr>
                    {expanded.has(entry.id) && (
                      <tr className="border-b border-white/5 bg-bg-deep">
                        <td colSpan={7} className="px-6 py-3">
                          {/* Why-did-this-happen context: the structured deny
                              contract + which class/bank the call belonged to,
                              so an operator doesn't have to cross-reference. */}
                          <div className="mb-2 flex flex-wrap gap-x-4 gap-y-1 font-mono text-[11px] text-ink-secondary">
                            <span>class: <span className="text-ink-primary">{entry.agentClass || "—"}</span></span>
                            <span>bank: <span className="text-ink-primary">{entry.bankConnectionId || "—"}</span></span>
                            <span>stage: <span className="text-ink-primary">{entry.denyStage || "—"}</span></span>
                            <span>rule: <span className="text-ink-primary">{entry.deny_rule || "—"}</span></span>
                            {entry.deny_ref ? (
                              <span>ref: <span className="text-ink-primary">{entry.deny_ref}</span></span>
                            ) : null}
                          </div>
                          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
                            <div>
                              <div className="mb-1 text-xs font-semibold text-ink-secondary">Request params</div>
                              <pre className="max-h-44 overflow-auto rounded-lg border border-white/[0.08] bg-bg-deep/80 p-2.5 font-mono text-[11px] text-ink-primary">
                                {entry.params && Object.keys(entry.params).length > 0 ? JSON.stringify(entry.params, null, 2) : '—'}
                              </pre>
                            </div>
                            <div>
                              <div className="mb-1 text-xs font-semibold text-ink-secondary">Response body</div>
                              <pre className="max-h-44 overflow-auto rounded-lg border border-white/[0.08] bg-bg-deep/80 p-2.5 font-mono text-[11px] text-ink-primary">
                                {(() => {
                                  const rd = entry.responseData ?? (entry as any).response_data;
                                  if (!rd) return '—';
                                  const obj = typeof rd === 'string' ? (() => { try { return JSON.parse(rd); } catch { return rd; } })() : rd;
                                  return JSON.stringify(obj, null, 2);
                                })()}
                              </pre>
                            </div>
                          </div>
                        </td>
                      </tr>
                    )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
              {filtered.length === 0 && (
                <div className="flex flex-col items-center gap-2.5 p-8 text-center">
                  <p className="font-mono text-xs text-ink-secondary">
                    {entries.length === 0
                      ? 'No audit entries recorded yet.'
                      : 'No audit entries match the current filters.'}
                  </p>
                  {entries.length > 0 && (search !== '' || outcomeFilter !== 'all') && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearch('');
                        setOutcomeFilter('all');
                      }}
                      className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-1 font-mono text-xs text-ink-primary hover:bg-white/[0.08] transition-colors cursor-pointer"
                    >
                      Clear filters
                    </button>
                  )}
                </div>
              )}
            </div>
          </Panel>
        </>
      ) : (
        /* System & Admin Operations Table */
        <Panel title="Administrative, Policy & System Event Log">
          <div className="max-h-[calc(100vh-280px)] overflow-auto">
            {loadingSystem ? (
              <div className="p-8 text-center font-mono text-xs text-ink-secondary">
                Loading administrative audit logs…
              </div>
            ) : systemError ? (
              <div className="m-4 flex items-center justify-between gap-2 rounded-xl border border-signal-stopped/30 bg-signal-stopped/10 p-3 font-mono text-xs text-signal-stopped">
                <div className="flex items-center gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0" />
                  <span>{systemError}</span>
                </div>
                <button
                  type="button"
                  onClick={loadSystemLogs}
                  className="rounded border border-signal-stopped/30 px-2.5 py-1 text-[11px] hover:bg-signal-stopped/20 cursor-pointer"
                >
                  Retry
                </button>
              </div>
            ) : (
              <table className="w-full">
                <thead className="sticky top-0 bg-[rgba(14,20,28,0.9)] backdrop-blur-xl">
                  <tr className="border-b border-white/5">
                    {['ID', 'Timestamp', 'Operator / Actor', 'Action', 'Target Resource', 'Event Details'].map((h) => (
                      <th
                        key={h}
                        className="px-4 py-2.5 text-left text-xs text-ink-secondary"
                      >
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {systemLogs.map((item) => {
                    const rowKey = `sys-${item.id}`;
                    const isOpen = expanded.has(rowKey);
                    const hasDetails = item.details && typeof item.details === 'object' && Object.keys(item.details).length > 0;
                    return (
                      <Fragment key={item.id}>
                        <tr
                          onClick={() => toggleExpand(rowKey)}
                          className="border-b border-white/5 hover:bg-white/5 cursor-pointer"
                        >
                          <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] tabular text-ink-secondary/70">
                            <div className="flex items-center gap-1.5">
                              {isOpen
                                ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-ink-secondary" />
                                : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-secondary" />}
                              <span>#{item.id}</span>
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-4 py-2 text-xs text-ink-secondary tabular">
                            {item.created_at ? formatDateTime(item.created_at) : '—'}
                          </td>
                          <td className="px-4 py-2 font-mono text-xs text-accent font-medium">
                            {item.actor_email || item.actor_id}
                          </td>
                          <td className="px-4 py-2">
                            <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded-sm border border-accent/30 bg-accent/10 text-accent">
                              {item.action}
                            </span>
                          </td>
                          <td className="px-4 py-2 font-mono text-xs text-ink-primary">
                            {item.target_email || item.target_id || '—'}
                          </td>
                          <td className="max-w-[300px] px-4 py-2 text-xs text-ink-secondary">
                            {hasDetails ? (
                              <div className="space-y-0.5">
                                {Object.entries(item.details).map(([k, v]) => (
                                  <div key={k} className="flex gap-1.5">
                                    <span className="text-ink-secondary/70 shrink-0">{k}:</span>
                                    <span className="text-ink-primary truncate">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</span>
                                  </div>
                                ))}
                              </div>
                            ) : (
                              <span className="text-ink-secondary/60 font-mono text-[11px]">No extra metadata</span>
                            )}
                          </td>
                        </tr>
                        {isOpen && (
                          <tr className="border-b border-white/5 bg-bg-deep">
                            <td colSpan={6} className="px-6 py-3">
                              <div className="mb-2 flex flex-wrap gap-x-5 gap-y-1 font-mono text-[11px] text-ink-secondary">
                                <span>actor_id: <span className="text-ink-primary">{item.actor_id || '—'}</span></span>
                                <span>target_id: <span className="text-ink-primary">{item.target_id || '—'}</span></span>
                                <span>timestamp: <span className="text-ink-primary">{item.created_at || '—'}</span></span>
                              </div>
                              <div>
                                <div className="mb-1 text-xs font-semibold text-ink-secondary">Event Payload</div>
                                <pre className="max-h-40 overflow-auto rounded-lg border border-white/[0.08] bg-bg-deep/80 p-2.5 font-mono text-[11px] text-ink-primary">
                                  {hasDetails ? JSON.stringify(item.details, null, 2) : '{}'}
                                </pre>
                              </div>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            )}
            {!loadingSystem && !systemError && systemLogs.length === 0 && (
              <div className="p-8 text-center font-mono text-xs text-ink-secondary">
                No system or admin operation logs recorded yet.
              </div>
            )}
          </div>
        </Panel>
      )}
    </div>
  );
}
