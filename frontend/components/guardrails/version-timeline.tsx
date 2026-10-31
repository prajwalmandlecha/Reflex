"use client";

import React, { useState, useEffect } from "react";
import { cn } from "@/lib/utils";
import {
  History,
  RotateCcw,
  GitCompare,
  Eye,
  Check,
  AlertCircle,
  Clock,
  User,
  ArrowRight,
} from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { api } from "@/lib/api";
import { GuardrailVersion, GuardrailDiff, GuardrailManifest } from "@/lib/types";
import { ManifestPreview } from "./manifest-preview";

interface VersionTimelineProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scope: string;
  targetId?: string;
  currentManifest?: GuardrailManifest | null;
  onRestoreSuccess?: () => void;
}

export function VersionTimeline({
  open,
  onOpenChange,
  scope,
  targetId,
  onRestoreSuccess,
}: VersionTimelineProps) {
  const [versions, setVersions] = useState<GuardrailVersion[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedVersion, setSelectedVersion] = useState<GuardrailVersion | null>(null);
  const [viewingYaml, setViewingYaml] = useState<string | null>(null);
  const [diffResult, setDiffResult] = useState<GuardrailDiff | null>(null);
  const [diffingVersion, setDiffingVersion] = useState<GuardrailVersion | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<GuardrailVersion | null>(null);

  useEffect(() => {
    if (open) {
      loadVersions();
    }
  }, [open, scope, targetId]);

  const loadVersions = async () => {
    setLoading(true);
    try {
      const data = await api.getGuardrailVersions(scope, targetId);
      setVersions(data);
    } catch (e) {
      console.error("Failed to load versions:", e);
    } finally {
      setLoading(false);
    }
  };

  const handleViewVersion = (v: GuardrailVersion) => {
    setSelectedVersion(v);
    const yaml = JSON.stringify(v.manifest, null, 2);
    setViewingYaml(yaml);
  };

  const handleDiffAgainstCurrent = async (v: GuardrailVersion) => {
    if (versions.length === 0) return;
    const current = versions[0];
    try {
      const diff = await api.diffGuardrailVersions(v.id, current.id);
      setDiffResult(diff);
      setDiffingVersion(v);
    } catch (e) {
      console.error("Failed to fetch diff:", e);
    }
  };

  const handleRestore = async (versionId: number) => {
    setRestoring(true);
    try {
      await api.restoreGuardrailVersion(versionId);
      await loadVersions();
      if (onRestoreSuccess) onRestoreSuccess();
    } catch (e) {
      console.error("Restore failed:", e);
      alert(`Restore failed: ${e}`);
    } finally {
      setRestoring(false);
    }
  };

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent className="w-full max-w-md border-l border-white/10 bg-slate-950 p-0 text-white sm:max-w-lg overflow-y-auto">
          <SheetHeader className="border-b border-white/10 px-6 py-4">
            <div className="flex items-center gap-2">
              <History className="h-5 w-5 text-accent" />
              <SheetTitle className="font-mono text-base font-semibold text-white">
                Guardrail Version Timeline
              </SheetTitle>
            </div>
            <p className="font-sans text-xs text-ink-secondary">
              Immutable audit history of all changes to {scope}{" "}
              {targetId ? `(${targetId})` : ""} guardrail configuration.
            </p>
          </SheetHeader>

          <div className="p-6">
            {loading ? (
              <div className="py-12 text-center font-mono text-xs text-ink-secondary">
                Loading version history...
              </div>
            ) : versions.length === 0 ? (
              <div className="py-12 text-center font-mono text-xs text-ink-secondary border border-dashed border-white/10 rounded-md">
                No historical versions found.
              </div>
            ) : (
              <div className="relative border-l border-white/10 pl-6 space-y-6 ml-3">
                {versions.map((v, idx) => {
                  const isLatest = idx === 0;
                  const dateStr = new Date(v.created_at).toLocaleString();

                  return (
                    <div key={v.id} className="relative group">
                      {/* Timeline Dot */}
                      <div
                        className={cn(
                          "absolute -left-[31px] top-1.5 h-3.5 w-3.5 rounded-full border-2",
                          isLatest
                            ? "border-accent bg-accent shadow-glow"
                            : "border-white/30 bg-slate-900 group-hover:border-white"
                        )}
                      />

                      <div className="rounded-lg border border-white/10 bg-slate-900/60 p-4 transition-all hover:border-white/20 space-y-2">
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-sm font-bold text-accent">
                              v{v.version}
                            </span>
                            {isLatest && (
                              <Badge
                                variant="outline"
                                className="border-emerald-500/30 bg-emerald-950/40 font-mono text-[10px] text-emerald-400"
                              >
                                Live Active
                              </Badge>
                            )}
                          </div>
                          <span className="flex items-center gap-1 font-mono text-[10px] text-ink-secondary">
                            <Clock className="h-3 w-3" />
                            {dateStr}
                          </span>
                        </div>

                        <p className="font-sans text-xs text-slate-300">
                          {v.change_summary || "Guardrail configuration updated"}
                        </p>

                        <div className="flex items-center gap-1.5 font-mono text-[11px] text-ink-secondary">
                          <User className="h-3 w-3" />
                          <span>{v.changed_by || "operator"}</span>
                        </div>

                        {/* Actions */}
                        <div className="flex items-center gap-2 pt-2 border-t border-white/5">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => handleViewVersion(v)}
                            className="h-7 px-2 font-mono text-xs text-ink-secondary hover:text-white"
                          >
                            <Eye className="mr-1 h-3 w-3" />
                            View
                          </Button>

                          {!isLatest && (
                            <>
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleDiffAgainstCurrent(v)}
                                className="h-7 px-2 font-mono text-xs text-ink-secondary hover:text-white"
                              >
                                <GitCompare className="mr-1 h-3 w-3" />
                                Diff vs Current
                              </Button>

                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={restoring}
                                onClick={() => setPendingRestore(v)}
                                className="h-7 px-2 font-mono text-xs text-amber-400 hover:text-amber-300 hover:bg-amber-950/20 ml-auto"
                              >
                                <RotateCcw className="mr-1 h-3 w-3" />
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

      {/* View Version Modal */}
      {viewingYaml && selectedVersion && (
        <Dialog open={!!viewingYaml} onOpenChange={() => setViewingYaml(null)}>
          <DialogContent className="max-w-2xl border-border bg-slate-950 text-white">
            <DialogHeader>
              <DialogTitle className="font-mono text-sm">
                Guardrail Manifest Snapshot (v{selectedVersion.version})
              </DialogTitle>
            </DialogHeader>
            <ManifestPreview
              content={viewingYaml}
              title={`v${selectedVersion.version} · ${selectedVersion.changed_by}`}
              filename={`guardrail_v${selectedVersion.version}.yaml`}
            />
          </DialogContent>
        </Dialog>
      )}

      {/* Diff Result Modal */}
      {diffResult && diffingVersion && (
        <Dialog open={!!diffResult} onOpenChange={() => setDiffResult(null)}>
          <DialogContent className="max-w-2xl border-border bg-slate-950 text-white">
            <DialogHeader>
              <DialogTitle className="font-mono text-sm flex items-center gap-2">
                <GitCompare className="h-4 w-4 text-accent" />
                Diff: v{diffingVersion.version} <ArrowRight className="h-3 w-3" /> Live Active (v{versions[0]?.version})
              </DialogTitle>
            </DialogHeader>

            <div className="max-h-[60vh] overflow-auto space-y-2 py-2">
              {diffResult.changes.length === 0 ? (
                <div className="py-8 text-center font-mono text-xs text-ink-secondary">
                  No configuration differences between v{diffingVersion.version} and current live config.
                </div>
              ) : (
                diffResult.changes.map((ch, idx) => (
                  <div
                    key={idx}
                    className="flex items-start justify-between rounded border border-white/10 bg-white/[0.02] p-3 text-xs font-mono"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <Badge
                          variant="outline"
                          className={cn(
                            "text-[10px] uppercase font-bold",
                            ch.type === "added"
                              ? "border-emerald-500/30 text-emerald-400 bg-emerald-950/40"
                              : ch.type === "removed"
                              ? "border-rose-500/30 text-rose-400 bg-rose-950/40"
                              : "border-amber-500/30 text-amber-400 bg-amber-950/40"
                          )}
                        >
                          {ch.type}
                        </Badge>
                        <span className="text-white font-semibold">{ch.description}</span>
                      </div>
                      <span className="text-ink-secondary text-[11px] block mt-1">
                        Path: {ch.path}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}
      {/* Restore confirmation — replaces window.confirm */}
      <AlertDialog open={!!pendingRestore} onOpenChange={(open) => !open && setPendingRestore(null)}>
        <AlertDialogContent className="border-white/[0.06] bg-slate-950 text-white">
          <AlertDialogHeader>
            <AlertDialogTitle className="font-mono text-sm uppercase tracking-widest text-accent">
              Restore guardrail v{pendingRestore?.version}?
            </AlertDialogTitle>
            <AlertDialogDescription className="font-sans text-xs text-ink-secondary">
              This creates a new version snapshot from v{pendingRestore?.version} and redeploys it to the
              gateway. The current live configuration is preserved as a version, so this is reversible.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="border-white/[0.08] bg-transparent font-mono text-xs text-ink-secondary hover:bg-white/[0.04] hover:text-white">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              className="bg-accent font-mono text-xs text-white hover:bg-accent/90"
              onClick={async () => {
                if (!pendingRestore) return;
                const versionId = pendingRestore.id;
                setPendingRestore(null);
                await handleRestore(versionId);
              }}
            >
              Restore
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}


export { VersionTimeline as VersionTimelineDrawer };
