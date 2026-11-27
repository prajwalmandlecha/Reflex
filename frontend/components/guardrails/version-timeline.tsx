'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { cn } from '@/lib/utils';
import {
  History,
  RotateCcw,
  GitCompare,
  Eye,
  Clock,
  User,
  ArrowRight,
  AlertTriangle,
} from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { GuardrailVersion, GuardrailDiff, GuardrailManifest } from '@/lib/types';
import { ManifestPreview } from './manifest-preview';

interface VersionTimelineProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scope: string;
  targetId?: string;
  currentManifest?: GuardrailManifest | null;
  onRestoreSuccess?: () => void;
}

function formatDiffVal(val: unknown): string {
  if (val === undefined) return '—';
  if (typeof val === 'string') return val;
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

export function VersionTimeline({
  open,
  onOpenChange,
  scope,
  targetId,
  onRestoreSuccess,
}: VersionTimelineProps) {
  const [versions, setVersions] = useState<GuardrailVersion[]>([]);
  const [showTestRuns, setShowTestRuns] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [selectedVersion, setSelectedVersion] = useState<GuardrailVersion | null>(null);
  const [viewingJson, setViewingJson] = useState<string | null>(null);
  const [diffResult, setDiffResult] = useState<GuardrailDiff | null>(null);
  const [diffingVersion, setDiffingVersion] = useState<GuardrailVersion | null>(null);
  const [diffLoadingId, setDiffLoadingId] = useState<number | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<GuardrailVersion | null>(null);

  const loadVersions = useCallback(async () => {
    if (!scope) return;
    setLoading(true);
    setErrorMsg('');
    try {
      const data = await api.getGuardrailVersions(scope, targetId);
      setVersions(data);
    } catch (e: any) {
      setErrorMsg(e?.message || 'Failed to load version history.');
    } finally {
      setLoading(false);
    }
  }, [scope, targetId]);

  useEffect(() => {
    if (open) {
      loadVersions();
    } else {
      setViewingJson(null);
      setSelectedVersion(null);
      setDiffResult(null);
      setDiffingVersion(null);
      setPendingRestore(null);
      setErrorMsg('');
    }
  }, [open, loadVersions]);

  const handleViewVersion = (v: GuardrailVersion) => {
    setSelectedVersion(v);
    setViewingJson(JSON.stringify(v.manifest, null, 2));
  };

  const handleDiffAgainstCurrent = async (v: GuardrailVersion) => {
    if (versions.length === 0) return;
    const current = versions[0];
    setDiffLoadingId(v.id);
    setErrorMsg('');
    try {
      const diff = await api.diffGuardrailVersions(v.id, current.id);
      setDiffResult(diff);
      setDiffingVersion(v);
    } catch (e: any) {
      setErrorMsg(e?.message || 'Failed to compute version diff.');
    } finally {
      setDiffLoadingId(null);
    }
  };

  const handleRestore = async (versionId: number) => {
    setRestoring(true);
    setErrorMsg('');
    try {
      await api.restoreGuardrailVersion(versionId);
      await loadVersions();
      if (onRestoreSuccess) onRestoreSuccess();
    } catch (e: any) {
      setErrorMsg(e?.message || 'Failed to restore guardrail version.');
    } finally {
      setRestoring(false);
    }
  };

  // Test/E2E runs pollute the timeline (they were the bulk of the 99 versions).
  // Hide them by default; the operator can still reveal them.
  const NOISE = /round trip|^E2E:|it-[0-9a-f]{6,}-pol|fleet import|phase \d/i;
  const noiseCount = versions.filter((v) => NOISE.test(v.change_summary || '')).length;
  // Always keep the head (the live version) even if its summary looks like a
  // test run — otherwise the "Live Active" badge disappears from the list.
  const visibleVersions = showTestRuns
    ? versions
    : versions.filter((v, i) => i === 0 || !NOISE.test(v.change_summary || ''));
  const latestId = versions[0]?.id;

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent className="w-full max-w-md overflow-y-auto border-l border-white/[0.08] bg-[#0b1018] p-0 text-ink-primary sm:max-w-lg">
          <SheetHeader className="border-b border-white/[0.06] px-6 py-4 pr-12">
            <div className="flex items-center gap-2.5">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-accent/25 bg-accent/10 text-accent">
                <History className="h-3.5 w-3.5" />
              </div>
              <SheetTitle className="font-sans text-base font-semibold tracking-tight text-ink-primary">
                Guardrail Version Timeline
              </SheetTitle>
            </div>
            <p className="font-sans text-xs text-ink-secondary">
              Immutable audit history of changes to{' '}
              <span className="font-mono text-ink-primary">
                {scope}
                {targetId ? `:${targetId}` : ''}
              </span>{' '}
              guardrails.
            </p>
          </SheetHeader>

          <div className="space-y-4 p-6">
            {errorMsg && (
              <div className="flex items-start gap-2 rounded-lg border border-signal-stopped/30 bg-signal-stopped/10 px-3 py-2.5 text-xs text-rose-300">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-signal-stopped" />
                <span>{errorMsg}</span>
              </div>
            )}

            {!loading && noiseCount > 0 && (
              <div className="flex items-center justify-between rounded-lg border border-white/[0.06] bg-white/[0.02] px-3 py-2 text-[11px] text-ink-secondary">
                <span>
                  {showTestRuns
                    ? `Showing ${noiseCount} test/E2E snapshot${noiseCount === 1 ? '' : 's'}`
                    : `${noiseCount} test/E2E snapshot${noiseCount === 1 ? '' : 's'} hidden`}
                </span>
                <button
                  type="button"
                  onClick={() => setShowTestRuns((v) => !v)}
                  className="font-medium text-cyan-300 hover:underline"
                >
                  {showTestRuns ? 'Hide' : 'Show'}
                </button>
              </div>
            )}

            {loading ? (
              <div className="py-12 text-center font-sans text-xs text-ink-secondary">
                Loading version history...
              </div>
            ) : versions.length === 0 ? (
              <div className="rounded-xl border border-dashed border-white/[0.08] bg-white/[0.015] py-12 text-center font-sans text-xs text-ink-secondary">
                No historical versions found for this configuration.
              </div>
            ) : (
              <div className="relative ml-3 space-y-5 border-l border-white/[0.08] pl-6">
                {visibleVersions.map((v) => {
                  const isLatest = v.id === latestId;
                  const dateStr = new Date(v.created_at).toLocaleString();

                  return (
                    <div key={v.id} className="group relative">
                      {/* Timeline Dot */}
                      <div
                        className={cn(
                          'absolute -left-[31px] top-1.5 h-3.5 w-3.5 rounded-full border-2',
                          isLatest
                            ? 'border-accent bg-accent'
                            : 'border-white/25 bg-[#0f1622] group-hover:border-white/60'
                        )}
                      />

                      <div className="space-y-2.5 rounded-xl border border-white/[0.08] bg-white/[0.025] p-4 transition-colors hover:border-white/[0.14]">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-sm font-bold text-accent">
                              v{v.version}
                            </span>
                            {isLatest && (
                              <Badge
                                variant="outline"
                                className="border-signal-healthy/30 bg-signal-healthy/10 font-mono text-[10px] uppercase tracking-wide text-signal-healthy"
                              >
                                Live Active
                              </Badge>
                            )}
                          </div>
                          <span className="flex items-center gap-1 text-[11px] text-ink-secondary tabular">
                            <Clock className="h-3 w-3" />
                            {dateStr}
                          </span>
                        </div>

                        <p className="font-sans text-xs leading-relaxed text-ink-primary">
                          {v.change_summary || 'Guardrail configuration updated'}
                        </p>

                        <div className="flex items-center gap-1.5 text-[11px] text-ink-secondary">
                          <User className="h-3 w-3" />
                          <span>{v.changed_by || 'operator'}</span>
                        </div>

                        {/* Actions */}
                        <div className="flex items-center gap-1.5 border-t border-white/[0.06] pt-2.5">
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => handleViewVersion(v)}
                            className="h-7 px-2 font-sans text-xs text-ink-secondary hover:bg-white/[0.06] hover:text-ink-primary"
                          >
                            <Eye className="mr-1 h-3.5 w-3.5" />
                            View
                          </Button>

                          {!isLatest && (
                            <>
                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={diffLoadingId === v.id}
                                onClick={() => handleDiffAgainstCurrent(v)}
                                className="h-7 px-2 font-sans text-xs text-ink-secondary hover:bg-white/[0.06] hover:text-ink-primary"
                              >
                                <GitCompare className="mr-1 h-3.5 w-3.5" />
                                {diffLoadingId === v.id ? 'Diffing...' : 'Diff vs Live'}
                              </Button>

                              <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={restoring}
                                onClick={() => setPendingRestore(v)}
                                className="ml-auto h-7 px-2 font-sans text-xs text-signal-caution hover:bg-signal-caution/10 hover:text-signal-caution"
                              >
                                <RotateCcw className="mr-1 h-3.5 w-3.5" />
                                Restore
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </SheetContent>
      </Sheet>

      {/* View Version Snapshot Modal */}
      {viewingJson && selectedVersion && (
        <Dialog open={!!viewingJson} onOpenChange={() => setViewingJson(null)}>
          <DialogContent className="max-w-2xl border-white/[0.08] bg-[#0b1018] text-ink-primary shadow-2xl">
            <DialogHeader>
              <DialogTitle className="font-sans text-sm font-semibold text-ink-primary">
                Guardrail Manifest Snapshot (v{selectedVersion.version})
              </DialogTitle>
            </DialogHeader>
            <ManifestPreview
              content={viewingJson}
              language="json"
              title={`v${selectedVersion.version} · ${selectedVersion.changed_by || 'operator'}`}
              filename={`guardrail_v${selectedVersion.version}.json`}
            />
          </DialogContent>
        </Dialog>
      )}

      {/* Diff Result Modal */}
      {diffResult && diffingVersion && (
        <Dialog open={!!diffResult} onOpenChange={() => setDiffResult(null)}>
          <DialogContent className="max-w-2xl border-white/[0.08] bg-[#0b1018] text-ink-primary shadow-2xl">
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2 font-sans text-sm font-semibold text-ink-primary">
                <GitCompare className="h-4 w-4 text-accent" />
                Changes from v{diffingVersion.version}
                <ArrowRight className="h-3.5 w-3.5 text-ink-secondary" />
                Live Active (v{versions[0]?.version})
              </DialogTitle>
            </DialogHeader>

            <div className="max-h-[60vh] space-y-2.5 overflow-auto py-2">
              {diffResult.changes.length === 0 ? (
                <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] py-8 text-center font-sans text-xs text-ink-secondary">
                  No configuration differences between v{diffingVersion.version} and the current live configuration.
                </div>
              ) : (
                diffResult.changes.map((ch, idx) => (
                  <div
                    key={idx}
                    className="space-y-1.5 rounded-lg border border-white/[0.08] bg-white/[0.02] p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        variant="outline"
                        className={cn(
                          'font-mono text-[10px] font-bold uppercase',
                          ch.type === 'added'
                            ? 'border-signal-healthy/30 bg-signal-healthy/10 text-signal-healthy'
                            : ch.type === 'removed'
                              ? 'border-signal-stopped/30 bg-signal-stopped/10 text-signal-stopped'
                              : 'border-signal-caution/30 bg-signal-caution/10 text-signal-caution'
                        )}
                      >
                        {ch.type}
                      </Badge>
                      <span className="font-sans font-medium text-ink-primary">{ch.description}</span>
                    </div>
                    <div className="font-mono text-[11px] text-ink-secondary">
                      Path: {ch.path}
                    </div>
                    {(ch.old_value !== undefined || ch.new_value !== undefined) && (
                      <div className="mt-1 grid grid-cols-1 gap-1.5 rounded-md border border-white/[0.06] bg-[#0f1622] p-2 font-mono text-[11px] sm:grid-cols-2">
                        {ch.old_value !== undefined && (
                          <div className="truncate text-rose-300/90" title={formatDiffVal(ch.old_value)}>
                            − {formatDiffVal(ch.old_value)}
                          </div>
                        )}
                        {ch.new_value !== undefined && (
                          <div className="truncate text-emerald-300/90" title={formatDiffVal(ch.new_value)}>
                            + {formatDiffVal(ch.new_value)}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}

      {/* Restore confirmation */}
      <AlertDialog open={!!pendingRestore} onOpenChange={(isOpen) => !isOpen && setPendingRestore(null)}>
        <AlertDialogContent className="border-white/[0.08] bg-[#0b1018] text-ink-primary shadow-2xl">
          <AlertDialogHeader>
            <AlertDialogTitle className="font-sans text-sm font-semibold text-ink-primary">
              Restore guardrail v{pendingRestore?.version}?
            </AlertDialogTitle>
            <AlertDialogDescription className="font-sans text-xs text-ink-secondary">
              This creates a new version snapshot from v{pendingRestore?.version} and deploys it to the
              gateway. The current live configuration remains preserved in history.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="border-white/[0.08] bg-transparent font-sans text-xs text-ink-secondary hover:bg-white/[0.05] hover:text-ink-primary">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              className="bg-accent font-sans text-xs font-semibold text-white hover:bg-accent/90"
              onClick={async () => {
                if (!pendingRestore) return;
                const versionId = pendingRestore.id;
                setPendingRestore(null);
                await handleRestore(versionId);
              }}
            >
              Restore v{pendingRestore?.version}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export { VersionTimeline as VersionTimelineDrawer };
