'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import { AlertTriangle, Eye, Search, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { StatusBadge } from '@/components/gov/status-badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { ImportDialog } from '@/components/guardrails/import-dialog';
import { ManifestPreview } from '@/components/guardrails/manifest-preview';
import { RegoInspectDrawer } from '@/components/guardrails/rego-inspect-drawer';
import { VersionTimelineDrawer } from '@/components/guardrails/version-timeline';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import type { AgentClass, BankTool, VisualRule } from '@/lib/types';
import { GuardrailsEditor } from './guardrails-editor';

interface ClassEditorDialogProps {
  open: boolean;
  editClass: AgentClass | null;
  onClose: () => void;
  onComplete: () => void;
}

export function ClassEditorDialog({
  open,
  editClass,
  onClose,
  onComplete,
}: ClassEditorDialogProps) {
  return (
    <Dialog
      open={open}
      onOpenChange={(isOpen) => {
        if (!isOpen) onClose();
      }}
    >
      <DialogContent className="flex h-[88vh] w-[94vw] max-w-[1260px] flex-col gap-0 overflow-hidden border-white/[0.08] bg-[#0b1018] p-0 text-white shadow-2xl">
        <DialogHeader className="shrink-0 border-b border-white/[0.06] px-6 py-4 pr-12">
          <div className="flex flex-wrap items-center gap-2.5">
            <DialogTitle className="font-sans text-base font-semibold tracking-tight text-ink-primary">
              {editClass ? `Edit Class: ${editClass.name}` : 'Create New Agent Class'}
            </DialogTitle>
            {editClass?.status === 'revoked' && <StatusBadge status="revoked" />}
          </div>
        </DialogHeader>
        <ClassForm
          key={editClass?.id || '__new__'}
          classData={editClass}
          onComplete={onComplete}
        />
      </DialogContent>
    </Dialog>
  );
}

function ClassForm({
  classData,
  onComplete,
}: {
  classData: AgentClass | null;
  onComplete: () => void;
}) {
  const { hasPermission } = useAuth();
  const canEdit = classData
    ? hasPermission('classes:update')
    : hasPermission('classes:create');

  const [tools, setTools] = useState<BankTool[]>([]);
  const [selectedTools, setSelectedTools] = useState<string[]>(
    classData?.allowedTools || classData?.defaultAllowedTools || []
  );
  // Which tool the right-hand constraint pane is editing (driven by the list).
  const [activeTool, setActiveTool] = useState<string>('');
  const [toolSearch, setToolSearch] = useState('');
  const [toolFilter, setToolFilter] = useState<'all' | 'selected' | 'unselected'>('all');
  const [name, setName] = useState(classData?.name || '');
  const [description, setDescription] = useState(classData?.description || '');

  const [constraintsJson, setConstraintsJson] = useState(
    JSON.stringify(classData?.defaultConstraints || {}, null, 2)
  );
  const [rules, setRules] = useState<VisualRule[]>(() => {
    return (classData?.default_rules || classData?.defaultRules || []) as VisualRule[];
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [limitValidationError, setLimitValidationError] = useState('');

  const parsedConstraints = useMemo(() => {
    try {
      return JSON.parse(constraintsJson) || {};
    } catch {
      return {};
    }
  }, [constraintsJson]);

  // Guardrail profile drawers & modals
  const [showTimelineDrawer, setShowTimelineDrawer] = useState(false);
  const [showImportDialog, setShowImportDialog] = useState(false);
  const [showExportModal, setShowExportModal] = useState(false);
  const [exportJson, setExportJson] = useState('');
  const [showRegoDrawer, setShowRegoDrawer] = useState(false);
  const [compiledRego, setCompiledRego] = useState('');
  const [compilingRego, setCompilingRego] = useState(false);

  const classScope = classData ? `class:${classData.id}` : '';
  const modalId = useId();

  useEffect(() => {
    api.getAllTools().then(setTools).catch(() => {});
  }, []);

  const handleOpenExport = async () => {
    if (!classData) return;
    setError('');
    try {
      const res = await api.exportGuardrail('class', classData.id, 'json');
      setExportJson(typeof res === 'string' ? res : JSON.stringify(res, null, 2));
      setShowExportModal(true);
    } catch (e: any) {
      setError(`Export failed: ${e?.message || 'Unknown error'}`);
    }
  };

  const handleInspectRego = async () => {
    setError('');
    setCompilingRego(true);
    try {
      const selectedSet = new Set(selectedTools);
      const cleanedLimits = Object.fromEntries(
        Object.entries(parsedConstraints as Record<string, unknown>).filter(([toolName]) =>
          selectedSet.has(toolName)
        )
      );
      const res = await api.compileVisualRules(
        rules,
        cleanedLimits,
        classData?.id || undefined,
        'class'
      );
      setCompiledRego(res?.rego_source || '');
      setShowRegoDrawer(true);
    } catch (e: any) {
      setError(`Failed to compile Rego preview: ${e?.message || 'Unknown error'}`);
    } finally {
      setCompilingRego(false);
    }
  };

  const filteredTools = useMemo(() => {
    return tools.filter((t) => {
      const matchesSearch =
        !toolSearch ||
        t.name.toLowerCase().includes(toolSearch.toLowerCase()) ||
        (t.description && t.description.toLowerCase().includes(toolSearch.toLowerCase()));

      const isSelected = selectedTools.includes(t.name);
      const matchesFilter =
        toolFilter === 'all' ||
        (toolFilter === 'selected' && isSelected) ||
        (toolFilter === 'unselected' && !isSelected);

      return matchesSearch && matchesFilter;
    });
  }, [tools, toolSearch, toolFilter, selectedTools]);

  const handleSelectAllFiltered = () => {
    if (!canEdit) return;
    const filteredNames = filteredTools.map((t) => t.name);
    setSelectedTools(Array.from(new Set([...selectedTools, ...filteredNames])));
  };

  const handleDeselectAllFiltered = () => {
    if (!canEdit) return;
    const filteredNames = new Set(filteredTools.map((t) => t.name));
    setSelectedTools(selectedTools.filter((item) => !filteredNames.has(item)));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit) return;
    setError('');

    if (limitValidationError) {
      setError(limitValidationError);
      return;
    }

    let parsed = {};
    try {
      if (constraintsJson.trim()) {
        parsed = JSON.parse(constraintsJson);
      }
    } catch {
      setError('Constraints must be valid JSON format.');
      return;
    }

    // Prune orphaned constraint entries for tools that are no longer allowed
    // so unchecked tools don't keep dead/confusing configs after saving.
    const selectedSet = new Set(selectedTools);
    const cleanedConstraints = Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(([toolName]) =>
        selectedSet.has(toolName)
      )
    );

    const id =
      classData?.id ||
      name
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '');
    if (!name.trim() || !id) {
      setError('Please enter a valid Class Display Name.');
      return;
    }

    setLoading(true);
    try {
      if (classData) {
        const updatePayload = {
          name: name.trim(),
          description,
          default_allowed_tools: selectedTools,
          default_constraints: cleanedConstraints,
          default_rules: rules,
          status: classData.status || 'active',
        };
        await api.updateAgentClass(classData.id, updatePayload as any);
      } else {
        const createPayload = {
          id,
          name: name.trim(),
          description,
          default_allowed_tools: selectedTools,
          default_constraints: cleanedConstraints,
          default_rules: rules,
          default_caps: {},
          status: 'active',
        };
        await api.createAgentClass(createPayload as any);
      }
      onComplete();
    } catch (err: any) {
      setError(err.message || 'Failed to save class');
    } finally {
      setLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
      <div className="flex-1 space-y-4 overflow-y-auto px-6 py-5">
        {error && (
          <div className="flex items-start gap-2 rounded-lg border border-signal-stopped/30 bg-signal-stopped/10 px-3 py-2.5 text-xs text-rose-300">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-signal-stopped" />
            <span>{error}</span>
          </div>
        )}

        {/* Asymmetric 5/7 split on 12-column grid so tool list never truncates */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-5">
            <div>
              <Label
                htmlFor={`${modalId}-class-name`}
                className="text-xs font-medium text-ink-secondary"
              >
                Class Display Name
              </Label>
              <Input
                id={`${modalId}-class-name`}
                name="className"
                value={name}
                disabled={!canEdit}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Analytics & Reporting Bot"
                className="mt-1.5 h-9 border-white/[0.08] bg-white/[0.03] font-sans text-sm text-ink-primary placeholder:text-ink-secondary/50 focus-visible:border-accent disabled:opacity-60"
                required
              />
              {!classData && (
                <p className="mt-1 text-xs text-ink-secondary">
                  ID:{' '}
                  <span className="font-mono text-cyan-300">
                    {name
                      .trim()
                      .toLowerCase()
                      .replace(/[^a-z0-9]+/g, '-')
                      .replace(/^-+|-+$/g, '') || '—'}
                  </span>
                </p>
              )}
            </div>

            <div>
              <Label
                htmlFor={`${modalId}-class-desc`}
                className="text-xs font-medium text-ink-secondary"
              >
                Description
              </Label>
              <Textarea
                id={`${modalId}-class-desc`}
                name="classDescription"
                rows={3}
                value={description}
                disabled={!canEdit}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Brief summary of group responsibilities"
                className="mt-1.5 min-h-[82px] resize-y border-white/[0.08] bg-white/[0.03] font-sans text-xs leading-relaxed text-ink-primary placeholder:text-ink-secondary/50 focus-visible:border-accent disabled:opacity-60"
              />
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between">
                <Label className="text-xs font-medium text-ink-secondary">
                  Allowed tools{' '}
                  <span className="ml-1 font-mono text-[11px] text-ink-primary tabular">
                    ({selectedTools.length}/{tools.length})
                  </span>
                </Label>
                {tools.length > 0 && canEdit && (
                  <div className="flex items-center gap-2 text-[11px]">
                    <button
                      type="button"
                      disabled={filteredTools.length === 0}
                      onClick={handleSelectAllFiltered}
                      className="cursor-pointer text-cyan-300 hover:underline disabled:no-underline disabled:opacity-40"
                    >
                      Select {toolSearch || toolFilter !== 'all' ? 'matching' : 'all'}
                    </button>
                    <span className="text-white/20">·</span>
                    <button
                      type="button"
                      disabled={filteredTools.length === 0}
                      onClick={handleDeselectAllFiltered}
                      className="cursor-pointer text-rose-400 hover:underline disabled:no-underline disabled:opacity-40"
                    >
                      Deselect {toolSearch || toolFilter !== 'all' ? 'matching' : 'all'}
                    </button>
                  </div>
                )}
              </div>

              {tools.length > 0 ? (
                <div className="space-y-2.5 rounded-xl border border-white/[0.07] bg-white/[0.015] p-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative min-w-[150px] flex-1">
                      <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-secondary" />
                      <Input
                        id={`${modalId}-tool-search`}
                        aria-label="Search tools by name"
                        value={toolSearch}
                        onChange={(e) => setToolSearch(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') e.preventDefault();
                        }}
                        placeholder="Filter tools..."
                        className="h-8 border-white/[0.08] bg-[#0f1622] pl-8 pr-7 font-sans text-xs text-white placeholder:text-ink-secondary/50"
                      />
                      {toolSearch && (
                        <button
                          type="button"
                          onClick={() => setToolSearch('')}
                          aria-label="Clear tool filter"
                          className="absolute right-2 top-1/2 -translate-y-1/2 text-ink-secondary hover:text-white"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                    <div className="flex rounded-md border border-white/[0.08] bg-[#0f1622] p-0.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setToolFilter('all')}
                        className={cn(
                          'rounded px-2 py-0.5 transition-colors',
                          toolFilter === 'all'
                            ? 'bg-white/[0.1] font-medium text-white'
                            : 'text-ink-secondary hover:text-white'
                        )}
                      >
                        All ({tools.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setToolFilter('selected')}
                        className={cn(
                          'rounded px-2 py-0.5 transition-colors',
                          toolFilter === 'selected'
                            ? 'bg-white/[0.1] font-medium text-white'
                            : 'text-ink-secondary hover:text-white'
                        )}
                      >
                        Selected ({selectedTools.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setToolFilter('unselected')}
                        className={cn(
                          'rounded px-2 py-0.5 transition-colors',
                          toolFilter === 'unselected'
                            ? 'bg-white/[0.1] font-medium text-white'
                            : 'text-ink-secondary hover:text-white'
                        )}
                      >
                        Off ({tools.length - selectedTools.length})
                      </button>
                    </div>
                  </div>

                  {filteredTools.length > 0 ? (
                    <div className="max-h-[290px] space-y-1.5 overflow-y-auto pr-1">
                      {filteredTools.map((t) => {
                        const isChecked = selectedTools.includes(t.name);
                        const isFocused = activeTool === t.name;
                        const conf = (parsedConstraints[t.name] || {}) as Record<string, any>;

                        // Build a single concise plain-text badge ONLY for checked tools.
                        let summaryBadge: string | null = null;
                        if (isChecked) {
                          const parts: string[] = [];
                          const classRl = Array.isArray(conf.shared_rate_limits)
                            ? conf.shared_rate_limits.find((s: any) => s?.scope === 'class')
                            : null;
                          if (classRl?.max_calls && classRl?.window_seconds) {
                            parts.push(`class ${classRl.max_calls}/${classRl.window_seconds}s`);
                          } else if (conf.rate_limit?.max_calls && conf.rate_limit?.window_seconds) {
                            parts.push(
                              `${conf.rate_limit.max_calls}/${conf.rate_limit.window_seconds}s`
                            );
                          }
                          const capCount =
                            Object.keys(conf.params || {}).reduce((acc, p) => {
                              const pr = conf.params[p] || {};
                              return (
                                acc +
                                (pr.max != null ? 1 : 0) +
                                (pr.daily_cents != null ? 1 : 0) +
                                (pr.hourly_cents != null ? 1 : 0) +
                                (pr.monthly_cents != null ? 1 : 0)
                              );
                            }, 0) + (Array.isArray(conf.shared_caps) ? conf.shared_caps.length : 0);
                          if (capCount > 0) parts.push(`${capCount} cap${capCount > 1 ? 's' : ''}`);
                          if (conf.time_window?.start && conf.time_window?.end) {
                            parts.push(`${conf.time_window.start}–${conf.time_window.end}`);
                          }
                          const blockCount = rules.filter(
                            (r) =>
                              (r.effect || 'deny') === 'deny' &&
                              (r.action === t.name || r.action === '*')
                          ).length;
                          if (blockCount > 0) {
                            parts.push(`${blockCount} rule${blockCount > 1 ? 's' : ''}`);
                          }
                          if (parts.length > 0) summaryBadge = parts.join(' · ');
                        }

                        return (
                          <div
                            key={t.name}
                            role="button"
                            tabIndex={isChecked ? 0 : -1}
                            aria-disabled={!isChecked}
                            onClick={() => {
                              if (isChecked) setActiveTool(t.name);
                            }}
                            onKeyDown={(e) => {
                              if ((e.key === 'Enter' || e.key === ' ') && isChecked) {
                                e.preventDefault();
                                setActiveTool(t.name);
                              }
                            }}
                            title={
                              isChecked
                                ? 'Click to configure limits for this tool'
                                : 'Allow this tool first'
                            }
                            className={cn(
                              'flex items-start gap-2.5 rounded-lg border px-3 py-2 transition-colors',
                              isChecked
                                ? isFocused
                                  ? 'cursor-pointer border-accent/60 bg-accent/15 text-ink-primary'
                                  : 'cursor-pointer border-white/[0.08] bg-white/[0.04] text-ink-primary hover:border-accent/40'
                                : 'border-transparent bg-white/[0.015] text-ink-secondary hover:bg-white/[0.035] hover:text-ink-primary'
                            )}
                          >
                            <Checkbox
                              checked={isChecked}
                              disabled={!canEdit}
                              onClick={(e) => e.stopPropagation()}
                              onCheckedChange={(checked) => {
                                if (!canEdit) return;
                                setSelectedTools((prev) =>
                                  checked
                                    ? [...prev, t.name]
                                    : prev.filter((item) => item !== t.name)
                                );
                              }}
                              className="mt-0.5 border-white/25 data-[state=checked]:border-accent data-[state=checked]:bg-accent"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="truncate font-mono text-xs font-medium text-white">
                                  {t.name}
                                </span>
                                <div className="flex shrink-0 items-center gap-1.5">
                                  {summaryBadge && (
                                    <span className="rounded border border-white/[0.08] bg-[#0f1622] px-1.5 py-0.5 font-mono text-[10px] text-ink-secondary">
                                      {summaryBadge}
                                    </span>
                                  )}
                                  {(t.redact_request_keys?.length || 0) +
                                    (t.redact_response_keys?.length || 0) >
                                    0 && (
                                    <span
                                      className="rounded border border-accent/25 bg-accent/10 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300"
                                      title="Fields redacted from the audit log and live stream. Edit in Bank Connections."
                                    >
                                      {(t.redact_request_keys?.length || 0) +
                                        (t.redact_response_keys?.length || 0)}{' '}
                                      redacted
                                    </span>
                                  )}
                                </div>
                              </div>
                              {t.description && (
                                <p className="mt-0.5 line-clamp-1 text-[11px] leading-snug text-ink-secondary/80">
                                  {t.description}
                                </p>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="py-5 text-center text-xs text-ink-secondary">
                      {toolSearch
                        ? `No tools matching "${toolSearch}"`
                        : toolFilter === 'selected'
                          ? 'No tools selected yet.'
                          : 'All tools are already selected.'}
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-lg border border-white/[0.06] bg-white/[0.02] p-4 text-center text-xs text-ink-secondary">
                  No MCP tools registered yet. Add a Bank Connection or MCP server first.
                </div>
              )}
            </div>
          </div>

          <div className="lg:col-span-7">
            <GuardrailsEditor
              selectedTools={selectedTools}
              tools={tools}
              constraintsJson={constraintsJson}
              setConstraintsJson={setConstraintsJson}
              rules={rules}
              setRules={setRules}
              canEdit={canEdit}
              activeTool={activeTool || undefined}
              onActiveToolChange={setActiveTool}
              onConstraintErrorChange={setLimitValidationError}
              onOpenHistory={classData ? () => setShowTimelineDrawer(true) : undefined}
              onExport={classData ? handleOpenExport : undefined}
              onImport={classData && canEdit ? () => setShowImportDialog(true) : undefined}
              onInspectRego={canEdit ? handleInspectRego : undefined}
              compilingRego={compilingRego}
              className={name}
            />
          </div>
        </div>
      </div>

      {/* Fixed non-overlapping dialog footer */}
      <div className="flex shrink-0 justify-end gap-2.5 border-t border-white/[0.06] bg-[#0d131d] px-6 py-3.5">
        <Button
          type="button"
          variant="outline"
          onClick={onComplete}
          className="h-9 border-white/[0.08] bg-transparent text-xs text-ink-secondary hover:bg-white/[0.05] hover:text-white"
        >
          {canEdit ? 'Cancel' : 'Close'}
        </Button>
        {!canEdit ? (
          <div className="flex items-center gap-1.5 rounded-md border border-accent/30 bg-accent/10 px-3 py-1.5 text-xs text-cyan-300">
            <Eye className="h-3.5 w-3.5" />
            Read-Only (Auditor View)
          </div>
        ) : (
          <Button
            type="submit"
            disabled={loading}
            className="h-9 bg-accent px-5 text-xs font-semibold text-white hover:bg-accent/90"
          >
            {loading ? 'Saving...' : classData ? 'Save Changes' : 'Create Class'}
          </Button>
        )}
      </div>

      {/* Version Timeline Drawer */}
      <VersionTimelineDrawer
        open={showTimelineDrawer}
        onOpenChange={setShowTimelineDrawer}
        scope={classData ? 'class' : ''}
        targetId={classData?.id}
        onRestoreSuccess={onComplete}
      />

      {/* Import Guardrails Dialog */}
      <ImportDialog
        open={showImportDialog}
        onOpenChange={setShowImportDialog}
        scope="class"
        targetScope="class"
        targetId={classData?.id}
        onImportSuccess={onComplete}
      />

      {/* Export JSON Preview Modal */}
      <Dialog open={showExportModal} onOpenChange={setShowExportModal}>
        <DialogContent className="max-w-2xl border-white/[0.08] bg-[#0b1018] text-ink-primary shadow-2xl">
          <DialogHeader>
            <DialogTitle className="font-sans text-sm font-semibold text-ink-primary">
              Export Guardrail Manifest (JSON)
            </DialogTitle>
            <p className="font-sans text-xs text-ink-secondary">
              Saved guardrail configuration for{' '}
              <span className="font-mono text-ink-primary">{classScope}</span>.
            </p>
          </DialogHeader>
          <div className="py-1">
            <ManifestPreview
              content={exportJson}
              language="json"
              filename={`guardrail-${classData?.id || 'class'}.json`}
            />
          </div>
        </DialogContent>
      </Dialog>

      {/* Compiled Rego Inspect Modal */}
      <RegoInspectDrawer
        open={showRegoDrawer}
        onOpenChange={setShowRegoDrawer}
        regoSource={compiledRego}
        scopeTitle={classData ? `class '${classData.name}'` : name.trim() || 'draft class'}
      />
    </form>
  );
}
