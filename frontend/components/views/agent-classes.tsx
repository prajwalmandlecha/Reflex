'use client';

import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  Eye,
  Plus,
  Settings2,
  SlidersHorizontal,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Panel } from '@/components/gov/panel';
import { StatusBadge } from '@/components/gov/status-badge';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import type { AgentClass, AgentInstance, VisualRule } from '@/lib/types';
import { ClassEditorDialog } from './agent-classes/class-editor-dialog';
import { constraintChips, isRedundantAllowRule } from './agent-classes/utils';

export function AgentClassesView({
  classes,
  instances,
  onRefresh,
  embedded = false,
  initialEditClassId = null,
  onConsumeInitialEdit,
  onViewInstances,
}: {
  classes: AgentClass[];
  instances: AgentInstance[];
  onRefresh?: () => void;
  embedded?: boolean;
  initialEditClassId?: string | null;
  onConsumeInitialEdit?: () => void;
  onViewInstances?: (classId: string) => void;
}) {
  const { hasPermission } = useAuth();
  const canCreate = hasPermission('classes:create');
  const canUpdate = hasPermission('classes:update');
  const canDelete = hasPermission('classes:delete');

  const [editClass, setEditClass] = useState<AgentClass | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [actionError, setActionError] = useState('');

  useEffect(() => {
    if (!initialEditClassId) return;
    const match = classes.find((c) => c.id === initialEditClassId);
    if (match) {
      setEditClass(match);
      onConsumeInitialEdit?.();
    }
  }, [initialEditClassId, classes, onConsumeInitialEdit]);

  return (
    <div className={cn('flex flex-col gap-4', !embedded && 'p-4')}>
      <div className="flex items-center justify-between gap-3">
        <div>
          {!embedded && (
            <h2 className="text-sm font-semibold text-ink-primary">
              Agent Classes
            </h2>
          )}
          <p className="font-sans text-xs text-ink-secondary">
            Define default permissions, limits, and rules inherited by instances in each class.
          </p>
        </div>
        {canCreate && (
          <Button
            type="button"
            onClick={() => setShowCreate(true)}
            className="border border-accent/30 bg-accent/10 font-mono text-xs text-accent hover:bg-accent/20"
          >
            <Plus className="mr-1.5 h-4 w-4" />
            New Class
          </Button>
        )}
      </div>

      {actionError && (
        <div className="flex items-center justify-between gap-2 rounded-lg border border-signal-stopped/30 bg-signal-stopped/10 px-3.5 py-2.5 text-xs text-rose-300">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-signal-stopped" />
            <span>{actionError}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionError('')}
            aria-label="Dismiss error"
            className="text-ink-secondary hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {classes.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {classes.map((cls) => {
            const clsInstances = instances.filter((i) => i.classId === cls.id);
            const activeCount = clsInstances.filter((i) => i.status === 'active').length;
            const unreachable = cls.unreachableTools || [];
            const allowedList = cls.allowedTools || cls.defaultAllowedTools || [];
            const paramCapCount = Object.values(cls.defaultConstraints || {}).reduce(
              (n: number, c: any) => {
                const pCount = Object.keys(c?.params || {}).length;
                const sCount = Array.isArray(c?.shared_caps) ? c.shared_caps.length : 0;
                return n + pCount + sCount;
              },
              0
            );
            const activeRules = (
              (cls.default_rules || cls.defaultRules || []) as VisualRule[]
            ).filter((r) => !isRedundantAllowRule(r));
            const isRevoked = cls.status === 'revoked';

            const allowedSet = new Set(allowedList);
            const activeConstraints = constraintChips(
              cls.defaultConstraints as Record<string, unknown>
            ).filter(({ tool }) => allowedSet.has(tool));

            return (
              <Panel key={cls.id}>
                <div className="border-b border-white/[0.06] p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setEditClass(cls)}
                          className="text-left font-mono text-sm font-semibold text-ink-primary transition-colors hover:text-accent"
                        >
                          {cls.name}
                        </button>
                        {isRevoked && <StatusBadge status="revoked" />}
                      </div>
                      {cls.description && (
                        <p className="mt-1 font-sans text-xs text-ink-secondary">
                          {cls.description}
                        </p>
                      )}
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      {onViewInstances ? (
                        <button
                          type="button"
                          onClick={() => onViewInstances(cls.id)}
                          title="View instances in this class"
                          className="cursor-pointer whitespace-nowrap rounded-full border border-white/[0.08] bg-white/[0.03] px-2.5 py-0.5 text-[11px] font-medium text-ink-secondary transition-colors hover:border-accent/40 hover:text-accent tabular"
                        >
                          {activeCount}/{cls.instanceCount || clsInstances.length} active →
                        </button>
                      ) : (
                        <span className="whitespace-nowrap rounded-full border border-white/[0.06] bg-white/[0.03] px-2.5 py-0.5 text-[11px] font-medium text-ink-secondary tabular">
                          {activeCount}/{cls.instanceCount || clsInstances.length} active
                        </span>
                      )}
                      {unreachable.length > 0 && (
                        <span className="inline-flex items-center whitespace-nowrap rounded-full border border-signal-caution/25 bg-signal-caution/10 px-2 py-0.5 text-[11px] uppercase tracking-wide text-signal-caution">
                          {unreachable.length} tool{unreachable.length !== 1 ? 's' : ''} unreachable
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-px bg-white/[0.05]">
                  <div className="bg-white/[0.02] p-3">
                    <div className="flex items-center gap-1.5">
                      <Wrench className="h-3 w-3 text-ink-secondary" />
                      <span className="text-xs text-ink-secondary">
                        Allowed Tools ({allowedList.length})
                      </span>
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {allowedList.length > 0 ? (
                        allowedList.map((t) => {
                          const isDown = unreachable.includes(t);
                          return (
                            <span
                              key={t}
                              title={
                                isDown ? 'Currently unreachable (bank connection down)' : undefined
                              }
                              className={
                                isDown
                                  ? 'rounded-md border border-signal-caution/30 bg-signal-caution/10 px-2 py-0.5 font-mono text-[11px] text-signal-caution'
                                  : 'rounded-md border border-accent/25 bg-accent/10 px-2 py-0.5 font-mono text-[11px] text-cyan-300'
                              }
                            >
                              {t}
                            </span>
                          );
                        })
                      ) : (
                        <span className="font-sans text-xs italic text-ink-secondary/60">
                          No tools allowed
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="bg-white/[0.02] p-3">
                    <div className="flex items-center gap-1.5">
                      <SlidersHorizontal className="h-3 w-3 text-ink-secondary" />
                      <span className="text-xs text-ink-secondary">Caps &amp; Rules</span>
                    </div>
                    <div className="mt-1.5 font-mono text-xs font-medium text-ink-primary tabular">
                      {paramCapCount === 0 && activeRules.length === 0
                        ? 'None configured'
                        : [
                            paramCapCount > 0
                              ? `${paramCapCount} param cap${paramCapCount !== 1 ? 's' : ''}`
                              : null,
                            activeRules.length > 0
                              ? `${activeRules.length} rule${activeRules.length !== 1 ? 's' : ''}`
                              : null,
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                    </div>
                  </div>
                </div>

                <div className="border-t border-white/[0.05] p-3">
                  <div className="flex items-center gap-1.5">
                    <Clock className="h-3 w-3 text-ink-secondary" />
                    <span className="text-xs text-ink-secondary">Configured Constraints</span>
                  </div>
                  <div className="mt-2 max-h-56 space-y-2 overflow-y-auto pr-1">
                    {activeConstraints.length > 0 ? (
                      activeConstraints.map(({ tool, chips }) => (
                        <div key={tool} className="font-mono text-[11px]">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-cyan-300">{tool}</span>
                          </div>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {chips.length === 0 ? (
                              <span className="text-ink-secondary/60">no limits configured</span>
                            ) : (
                              chips.map((chip, idx) => (
                                <span
                                  key={`${idx}-${chip}`}
                                  className="rounded-md border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 text-ink-secondary"
                                  title={`${tool}: ${chip}`}
                                >
                                  {chip}
                                </span>
                              ))
                            )}
                          </div>
                        </div>
                      ))
                    ) : (
                      <span className="text-xs text-ink-secondary">No custom constraints set.</span>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-white/[0.06] px-3 py-2.5">
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setEditClass(cls)}
                      className="h-8 px-2.5 font-sans text-xs font-medium text-accent hover:bg-accent/10 hover:text-accent"
                    >
                      {canUpdate ? (
                        <>
                          <Settings2 className="mr-1.5 h-3.5 w-3.5" /> Edit class
                        </>
                      ) : (
                        <>
                          <Eye className="mr-1.5 h-3.5 w-3.5" /> View class
                        </>
                      )}
                    </Button>
                    {canDelete && (
                      <AlertDialog>
                        <AlertDialogTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-8 px-2.5 font-sans text-xs font-medium text-rose-400 hover:bg-rose-500/10 hover:text-rose-300"
                          >
                            <Trash2 className="mr-1.5 h-3.5 w-3.5" /> Delete
                          </Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent className="border-white/[0.08] bg-[#0b1018] text-ink-primary shadow-2xl">
                          <AlertDialogHeader>
                            <AlertDialogTitle className="font-sans text-sm font-semibold text-rose-400">
                              Delete Agent Class &apos;{cls.name}&apos;?
                            </AlertDialogTitle>
                            <AlertDialogDescription className="font-sans text-xs text-ink-secondary">
                              This permanently deletes the agent class and cascade-deletes all
                              attached instances from the governance platform.
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel className="border-white/[0.08] bg-transparent font-sans text-xs text-ink-secondary hover:bg-white/[0.05] hover:text-ink-primary">
                              Cancel
                            </AlertDialogCancel>
                            <AlertDialogAction
                              onClick={async () => {
                                setActionError('');
                                try {
                                  await api.deleteAgentClass(cls.id);
                                  if (onRefresh) onRefresh();
                                } catch (err: any) {
                                  setActionError(
                                    `Failed to delete class "${cls.name}": ${err?.message || 'Unknown error'}`
                                  );
                                }
                              }}
                              className="bg-rose-600 font-sans text-xs font-semibold text-white hover:bg-rose-500"
                            >
                              Delete Class
                            </AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    )}
                  </div>

                  {canUpdate &&
                    (isRevoked ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={async () => {
                          setActionError('');
                          try {
                            await api.reviveAgentClass(cls.id);
                            if (onRefresh) onRefresh();
                          } catch (err: any) {
                            setActionError(
                              `Failed to reactivate class "${cls.name}": ${err?.message || 'Unknown error'}`
                            );
                          }
                        }}
                        className="h-8 px-2.5 font-sans text-xs font-medium text-signal-healthy hover:bg-signal-healthy/10 hover:text-signal-healthy"
                      >
                        <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" />
                        Reactivate Class
                      </Button>
                    ) : (
                      <AlertDialog>
                        <AlertDialogTrigger asChild>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-8 px-2.5 font-sans text-xs font-medium text-signal-stopped hover:bg-signal-stopped/10 hover:text-rose-300"
                          >
                            <Ban className="mr-1.5 h-3.5 w-3.5" />
                            Revoke all instances
                          </Button>
                        </AlertDialogTrigger>
                        <AlertDialogContent className="border-white/[0.08] bg-[#0b1018] text-ink-primary shadow-2xl">
                          <AlertDialogHeader>
                            <AlertDialogTitle className="font-sans text-sm font-semibold text-ink-primary">
                              Revoke all instances of {cls.name}?
                            </AlertDialogTitle>
                            <AlertDialogDescription className="font-sans text-xs text-ink-secondary">
                              Every active instance in this class will be immediately revoked and
                              blocked by the gateway until reactivated.
                            </AlertDialogDescription>
                          </AlertDialogHeader>
                          <AlertDialogFooter>
                            <AlertDialogCancel className="border-white/[0.08] bg-transparent font-sans text-xs text-ink-secondary hover:bg-white/[0.05] hover:text-ink-primary">
                              Cancel
                            </AlertDialogCancel>
                            <AlertDialogAction
                              onClick={async () => {
                                setActionError('');
                                try {
                                  await api.revokeAgentClass(cls.id);
                                  if (onRefresh) onRefresh();
                                } catch (err: any) {
                                  setActionError(
                                    `Failed to revoke class "${cls.name}": ${err?.message || 'Unknown error'}`
                                  );
                                }
                              }}
                              className="bg-rose-600 font-sans text-xs font-semibold text-white hover:bg-rose-500"
                            >
                              Revoke all instances
                            </AlertDialogAction>
                          </AlertDialogFooter>
                        </AlertDialogContent>
                      </AlertDialog>
                    ))}
                </div>
              </Panel>
            );
          })}
        </div>
      ) : (
        <Panel className="p-12 text-center">
          <Wrench className="mx-auto mb-3 h-8 w-8 text-ink-secondary/40" />
          <h3 className="text-sm font-semibold text-ink-primary">
            No Agent Classes Configured
          </h3>
          <p className="mx-auto mt-1 max-w-sm font-sans text-xs text-ink-secondary">
            Agent classes group agents together to define default tool access, rate limits, and
            parameter-level caps across instances.
          </p>
          {canCreate && (
            <Button
              type="button"
              onClick={() => setShowCreate(true)}
              className="mt-4 border border-accent/30 bg-accent/10 font-mono text-xs text-accent hover:bg-accent/20"
            >
              <Plus className="mr-1.5 h-4 w-4" />
              New Class
            </Button>
          )}
        </Panel>
      )}

      <ClassEditorDialog
        open={!!editClass || showCreate}
        editClass={editClass}
        onClose={() => {
          setEditClass(null);
          setShowCreate(false);
        }}
        onComplete={() => {
          setEditClass(null);
          setShowCreate(false);
          if (onRefresh) onRefresh();
        }}
      />
    </div>
  );
}
