'use client';

import { useState, useMemo, useEffect } from 'react';
import { cn } from '@/lib/utils';
import { StatusBadge } from '@/components/gov/status-badge';
import {
  Dialog,
  DialogClose,
  DialogContent,
} from '@/components/ui/dialog';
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
import { formatTimestamp } from '@/lib/format';
import { useToast } from '@/hooks/use-toast';
import type { AgentInstance, AgentClass, ActivityEvent } from '@/lib/types';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { AgentConnectionSnippet } from '@/components/views/agents/connection-snippet';
import { Ban, Clock, Wrench, Check, RefreshCw, Play, Trash2, X } from 'lucide-react';

export function AgentDetailDialog({
  agent,
  cls,
  activityFeed,
  onClose,
  onEditClass,
  onRefresh,
}: {
  agent: AgentInstance | null;
  cls?: AgentClass;
  activityFeed: ActivityEvent[];
  onClose: () => void;
  onEditClass?: (classId: string) => void;
  onRefresh?: () => void;
}) {
  const { toast } = useToast();

  return (
    <Dialog open={!!agent} onOpenChange={(open) => !open && onClose()}>
      <DialogContent hideClose className="max-w-4xl border-white/[0.08] bg-[rgba(14,20,28,0.94)] backdrop-blur-xl text-ink-primary p-0 gap-0 overflow-hidden">
        {agent && (
          <AgentDetail
            agent={agent}
            cls={cls}
            activityFeed={activityFeed}
            onRevoke={async () => {
              try {
                await api.revokeAgent(agent.id);
                toast({ title: 'Agent revoked', description: agent.id });
                onClose();
                if (onRefresh) onRefresh();
              } catch (err: any) {
                toast({ variant: 'destructive', title: 'Failed to revoke agent', description: err.message || 'Unknown error' });
              }
            }}
            onRevive={async () => {
              try {
                await api.reviveAgent(agent.id);
                toast({ title: 'Agent revived', description: agent.id });
                onClose();
                if (onRefresh) onRefresh();
              } catch (err: any) {
                toast({ variant: 'destructive', title: 'Failed to revive agent', description: err.message || 'Unknown error' });
              }
            }}
            onDelete={async () => {
              try {
                await api.deleteAgentInstance(agent.id);
                toast({ title: 'Agent deleted', description: agent.id });
                onClose();
                if (onRefresh) onRefresh();
              } catch (err: any) {
                toast({ variant: 'destructive', title: 'Failed to delete agent', description: err.message || 'Unknown error' });
              }
            }}
            onEditClass={
              onEditClass
                ? () => {
                    const cid = agent.classId;
                    onClose();
                    onEditClass(cid);
                  }
                : undefined
            }
            onRefresh={onRefresh}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function AgentDetail({
  agent,
  cls,
  activityFeed,
  onRevoke,
  onRevive,
  onDelete,
  onEditClass,
  onRefresh,
}: {
  agent: AgentInstance;
  cls?: AgentClass;
  activityFeed: ActivityEvent[];
  onRevoke: () => void;
  onRevive?: () => void;
  onDelete?: () => void;
  onEditClass?: () => void;
  onRefresh?: () => void;
}) {
  const { hasPermission } = useAuth();
  const canMint = hasPermission('instances:mint_token');
  const canUpdate = hasPermission('instances:update');
  const canRevoke = hasPermission('instances:revoke');
  const canRevive = hasPermission('instances:revive');

  const { toast } = useToast();
  const [jwtToken, setJwtToken] = useState('');
  const [loadingToken, setLoadingToken] = useState(false);

  const classTools = useMemo(() => cls?.allowedTools || cls?.defaultAllowedTools || [], [cls]);
  const isCustomized = agent.tool_overrides !== null && agent.tool_overrides !== undefined;

  const [editingTools, setEditingTools] = useState(false);
  const [activeTools, setActiveTools] = useState<string[]>(
    isCustomized ? (agent.tool_overrides || []).filter((t) => classTools.includes(t)) : classTools
  );
  const [savingTools, setSavingTools] = useState(false);

  useEffect(() => {
    const isOverridden = agent.tool_overrides !== null && agent.tool_overrides !== undefined;
    setActiveTools(isOverridden ? (agent.tool_overrides || []).filter((t) => classTools.includes(t)) : classTools);
  }, [agent.tool_overrides, classTools]);

  const handleSaveToolOverrides = async (overrideValue: string[] | null) => {
    setSavingTools(true);
    try {
      await api.updateAgentInstance(agent.id, { tool_overrides: overrideValue });
      toast({
        title: 'Tool Governance Updated',
        description:
          overrideValue === null
            ? `Reset ${agent.id} to inherit all class tools.`
            : `Scoped down ${agent.id} to ${overrideValue.length} tool(s).`,
      });
      setEditingTools(false);
      if (onRefresh) onRefresh();
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Failed to update tool governance',
        description: err.message || 'Unknown error',
      });
    } finally {
      setSavingTools(false);
    }
  };

  const agentActivity = useMemo(
    () => activityFeed.filter((a) => a.agentId === agent.id),
    [activityFeed, agent.id]
  );

  const handleMintToken = async () => {
    setLoadingToken(true);
    try {
      const data = await api.mintToken(agent.id, agent.classId);
      setJwtToken(data.token || '');
    } catch (err: any) {
      toast({
        variant: 'destructive',
        title: 'Failed to generate token',
        description: err?.message || 'Unable to mint agent JWT',
      });
    } finally {
      setLoadingToken(false);
    }
  };

  return (
    <div className="flex flex-col">
      {/* Modal header */}
      <div className="flex items-center justify-between border-b border-white/[0.06] px-6 py-4">
        <div className="flex items-center gap-3 flex-wrap">
          <span className="font-mono text-base font-semibold text-ink-primary">{agent.id}</span>
          <span className="font-mono text-xs text-ink-secondary">
            Class: <span className="text-ink-primary font-semibold">{cls?.name ?? agent.classId}</span>
          </span>
          {onEditClass && (
            <button
              type="button"
              onClick={onEditClass}
              className="rounded border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 text-[11px] text-accent hover:bg-accent/10 transition-colors cursor-pointer"
            >
              Edit class →
            </button>
          )}
        </div>
        <div className="flex items-center gap-2">
          {agent.degraded && (
            <span className="inline-flex items-center rounded-full border border-signal-caution/20 bg-signal-caution/10 px-2 py-0.5 text-[11px] uppercase tracking-wide text-signal-caution">
              degraded
            </span>
          )}
          <StatusBadge status={agent.status} />
          <DialogClose asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-ink-secondary hover:text-white hover:bg-white/10"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </Button>
          </DialogClose>
        </div>
      </div>

      {agent.degraded && (agent.unreachableTools || []).length > 0 && (
        <div className="border-b border-white/5 px-6 py-2 font-mono text-[11px] text-signal-caution">
          {(agent.unreachableTools || []).length} tool{(agent.unreachableTools || []).length !== 1 ? 's' : ''} unreachable
          <span className="text-ink-secondary"> — {(agent.unreachableTools || []).join(', ')}</span>
        </div>
      )}

      {/* Two-column body: configure left, operate right */}
      <div className="grid grid-cols-1 gap-5 p-6 overflow-y-auto max-h-[75vh] lg:grid-cols-[1.2fr_1fr]">
        {/* LEFT: connection snippets + tool governance */}
        <div className="space-y-4 min-w-0">
          <AgentConnectionSnippet
            agent={agent}
            cls={cls}
            token={jwtToken}
            onMintToken={handleMintToken}
            loadingToken={loadingToken}
            canMint={canMint}
          />

          {/* Instance Governance Overrides & Tool Control Card */}
          <div className="border border-white/[0.08] bg-white/[0.02] p-3.5 rounded-xl space-y-3 font-mono text-xs">
            <div className="flex items-center justify-between border-b border-white/[0.06] pb-2 text-ink-secondary text-[11px]">
              <span className="flex items-center gap-1.5 text-accent font-semibold">
                <Wrench className="h-3.5 w-3.5" /> Tool Governance
              </span>
              <span className="text-[11px] text-ink-secondary">{agent.id}</span>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-ink-secondary text-[11px]">Active Instance Tools:</span>
                <span
                  className={cn(
                    'px-2 py-0.5 rounded text-[11px] font-semibold border',
                    isCustomized
                      ? 'bg-amber-500/10 text-amber-400 border-amber-500/20'
                      : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                  )}
                >
                  {isCustomized
                    ? `Scoped Down (${(agent.tool_overrides || []).length}/${classTools.length})`
                    : 'Inherited from Class'}
                </span>
              </div>

              {editingTools ? (
                <div className="border border-accent/30 bg-bg-deep/80 p-3 rounded-lg space-y-2.5 mt-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-ink-secondary">Select allowed tools from Class permissions:</span>
                    <Button
                      size="sm"
                      type="button"
                      onClick={() => handleSaveToolOverrides(null)}
                      disabled={savingTools}
                      className="h-6 px-2 text-[11px] font-mono border border-emerald-500/30 bg-emerald-500/10 text-emerald-400 hover:bg-emerald-500/20 cursor-pointer"
                    >
                      Reset to Inherit All
                    </Button>
                  </div>

                  {classTools.length === 0 ? (
                    <p className="font-mono text-[11px] text-amber-400/80">No tools configured on parent class.</p>
                  ) : (
                    <>
                      {activeTools.length === 0 && (
                        <p className="border border-rose-500/20 bg-rose-500/10 p-1.5 rounded font-mono text-[11px] text-rose-400">
                          0 tools selected: this instance will be blocked from calling any tool.
                        </p>
                      )}
                      <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                        {classTools.map((tool) => (
                          <label key={tool} className="flex items-center gap-2 cursor-pointer font-mono text-xs text-ink-primary">
                            <input
                              type="checkbox"
                              checked={activeTools.includes(tool)}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setActiveTools([...activeTools, tool]);
                                } else {
                                  setActiveTools(activeTools.filter((t) => t !== tool));
                                }
                              }}
                              className="rounded border-white/20 bg-[#0b1018] accent-accent"
                            />
                            <span className={activeTools.includes(tool) ? 'text-accent' : 'text-ink-secondary line-through'}>
                              {tool}
                            </span>
                          </label>
                        ))}
                      </div>
                    </>
                  )}

                  <div className="flex justify-end gap-2 pt-2 border-t border-white/[0.06]">
                    <Button
                      size="sm"
                      type="button"
                      onClick={() => setEditingTools(false)}
                      className="h-7 px-2.5 text-[11px] font-mono border border-white/[0.08] bg-transparent text-ink-secondary hover:text-ink-primary hover:bg-white/[0.05] cursor-pointer"
                    >
                      Cancel
                    </Button>
                    <Button
                      size="sm"
                      type="button"
                      disabled={savingTools}
                      onClick={() => handleSaveToolOverrides(activeTools)}
                      className="h-7 px-3 text-[11px] font-mono border border-accent/35 bg-accent/15 text-accent hover:bg-accent/25 font-semibold cursor-pointer"
                    >
                      {savingTools ? <RefreshCw className="h-3 w-3 animate-spin mr-1" /> : null}
                      Apply Scoped Down Tools
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="space-y-2 mt-1">
                  <div className="flex flex-wrap gap-1">
                    {classTools.length === 0 ? (
                      <span className="text-xs text-ink-secondary">No tools on parent class</span>
                    ) : (
                      classTools.map((tool) => {
                        const isEnabled = !isCustomized || (agent.tool_overrides || []).includes(tool);
                        return (
                          <span
                            key={tool}
                            className={cn(
                              'inline-flex items-center gap-1 px-2 py-0.5 rounded font-mono text-[11px] border',
                              isEnabled
                                ? 'bg-white/[0.04] text-accent border-white/[0.08]'
                                : 'bg-white/[0.02] text-ink-secondary/50 border-white/[0.05] line-through'
                            )}
                          >
                            {isEnabled ? (
                              <Check className="h-2.5 w-2.5 text-signal-healthy" />
                            ) : (
                              <Ban className="h-2.5 w-2.5 text-signal-stopped" />
                            )}
                            {tool}
                          </span>
                        );
                      })
                    )}
                  </div>

                  {canUpdate && (
                    <Button
                      size="sm"
                      type="button"
                      onClick={() => setEditingTools(true)}
                      className="w-full h-7 font-mono text-[11px] border border-accent/30 bg-accent/10 text-accent hover:bg-accent/20 mt-2 cursor-pointer"
                    >
                      <Wrench className="h-3 w-3 mr-1.5" />
                      Edit Tool Governance
                    </Button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* RIGHT: lifecycle controls beside the config, then activity */}
        <div className="space-y-4 min-w-0">
          {/* Lifecycle — top of the operate column, always visible */}
          <div className="space-y-2 rounded-xl border border-white/[0.06] bg-white/[0.02] p-4">
            <h3 className="text-[13px] font-medium text-ink-primary">Lifecycle</h3>
            {agent.status !== 'killed' && agent.status !== 'revoked' ? (
              canRevoke && (
                <Button
                  variant="outline"
                  onClick={onRevoke}
                  className="w-full border-amber-500/30 text-amber-400 hover:bg-amber-500/10 text-xs cursor-pointer"
                >
                  <Ban className="mr-2 h-4 w-4" />
                  Revoke this instance
                </Button>
              )
            ) : (
              canRevive && (
                <Button
                  onClick={onRevive}
                  className="w-full bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer flex items-center justify-center gap-2 py-2.5"
                >
                  <Play className="h-4 w-4" />
                  Start / Reactivate Instance
                </Button>
              )
            )}

            {onDelete && canRevoke && (
              <AlertDialog>
                <AlertDialogTrigger asChild>
                  <Button
                    variant="outline"
                    className="w-full border-rose-500/30 text-rose-400 hover:bg-rose-500/10 text-xs cursor-pointer"
                  >
                    <Trash2 className="mr-2 h-4 w-4" />
                    Delete Agent Instance
                  </Button>
                </AlertDialogTrigger>
                <AlertDialogContent className="border-white/[0.08] bg-[rgba(14,20,28,0.94)] backdrop-blur-xl text-ink-primary">
                  <AlertDialogHeader>
                    <AlertDialogTitle className="text-sm text-rose-400">
                      Delete Agent Instance &apos;{agent.id}&apos;?
                    </AlertDialogTitle>
                    <AlertDialogDescription className="font-sans text-xs text-ink-secondary">
                      This will permanently delete this agent instance record. All active sessions and spend tracking keys for this instance will be removed.
                    </AlertDialogDescription>
                  </AlertDialogHeader>
                  <AlertDialogFooter>
                    <AlertDialogCancel className="border-white/[0.08] bg-transparent text-ink-secondary hover:text-ink-primary hover:bg-white/[0.05] text-xs cursor-pointer">
                      Cancel
                    </AlertDialogCancel>
                    <AlertDialogAction
                      onClick={onDelete}
                      className="bg-rose-600 text-white hover:bg-rose-500 text-xs cursor-pointer"
                    >
                      Delete Instance
                    </AlertDialogAction>
                  </AlertDialogFooter>
                </AlertDialogContent>
              </AlertDialog>
            )}
          </div>

          {/* Recent actions — own card under the lifecycle controls */}
          <div className="rounded-xl border border-white/[0.06] bg-white/[0.02] p-4">
            <div className="mb-2 flex items-center gap-2">
              <Clock className="h-3.5 w-3.5 text-ink-secondary" />
              <span className="text-xs text-ink-secondary">Recent actions</span>
            </div>
            {agentActivity.length === 0 ? (
              <p className="text-xs text-ink-secondary">
                No recent activity for this instance.
              </p>
            ) : (
              <div className="space-y-1.5 max-h-[42vh] overflow-y-auto pr-1">
                {agentActivity.map((evt) => (
                  <div key={evt.id} className="flex items-center gap-2">
                    <span
                      className={cn(
                        'inline-block h-1.5 w-1.5 shrink-0 rounded-full',
                        evt.decision === 'allow' ? 'bg-emerald-400' : 'bg-rose-500'
                      )}
                    />
                    <span className="text-xs text-ink-secondary">
                      {formatTimestamp(evt.timestamp)}
                    </span>
                    <span className="flex-1 truncate font-mono text-xs text-ink-primary font-medium">
                      {evt.action}
                    </span>
                    <span
                      className={cn(
                        'font-mono text-[11px] uppercase font-semibold',
                        evt.decision === 'allow' ? 'text-emerald-400' : 'text-rose-400'
                      )}
                    >
                      {evt.decision}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
