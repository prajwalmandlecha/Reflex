'use client';

import { useState, useMemo, useEffect } from 'react';
import { cn } from '@/lib/utils';
import { Panel } from '@/components/gov/panel';
import { StatusBadge } from '@/components/gov/status-badge';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Button } from '@/components/ui/button';
import { formatTimestamp } from '@/lib/format';
import type { AgentInstance, AgentClass, ActivityEvent } from '@/lib/types';
import { useAuth } from '@/lib/auth-context';
import { CreateAgentDialog } from '@/components/views/agents/create-agent-dialog';
import { AgentDetailDialog } from '@/components/views/agents/agent-detail-dialog';
import { AgentConnectionGuideModal } from '@/components/views/agents/connection-guide-dialog';
import { Search, Shield, Plus, Terminal } from 'lucide-react';

export function AgentsView({
  instances,
  classes,
  activityFeed,
  selectedAgentId,
  onSelectAgent,
  initialFilter,
  onRefresh,
  embedded = false,
  onEditClass,
}: {
  instances: AgentInstance[];
  classes: AgentClass[];
  activityFeed: ActivityEvent[];
  selectedAgentId: string | null;
  onSelectAgent: (id: string | null) => void;
  initialFilter?: { classId?: string; status?: string } | null;
  onRefresh?: () => void;
  embedded?: boolean;
  onEditClass?: (classId: string) => void;
}) {
  const { hasPermission } = useAuth();
  const canCreate = hasPermission('instances:create');
  const [search, setSearch] = useState('');
  const [classFilter, setClassFilter] = useState<string>(
    initialFilter?.classId ?? 'all'
  );
  const [statusFilter, setStatusFilter] = useState<string>(
    initialFilter?.status ?? 'all'
  );
  const [showCreate, setShowCreate] = useState(false);
  const [showGuide, setShowGuide] = useState(false);

  useEffect(() => {
    if (initialFilter?.classId) setClassFilter(initialFilter.classId);
    if (initialFilter?.status) setStatusFilter(initialFilter.status);
  }, [initialFilter]);

  const classMap = useMemo(
    () => new Map(classes.map((c) => [c.id, c])),
    [classes]
  );

  const filtered = useMemo(() => {
    return instances.filter((inst) => {
      if (search && !inst.id.toLowerCase().includes(search.toLowerCase())) return false;
      if (classFilter !== 'all' && inst.classId !== classFilter) return false;
      if (statusFilter !== 'all' && inst.status !== statusFilter) return false;
      return true;
    });
  }, [instances, search, classFilter, statusFilter]);

  const selectedAgent = instances.find((i) => i.id === selectedAgentId) ?? null;

  return (
    <div className={cn('flex flex-col gap-4', !embedded && 'p-4')}>
      {!embedded && (
        <div>
          <h2 className="text-sm font-semibold text-ink-primary">Agents</h2>
          <p className="font-sans text-xs text-ink-secondary">
            Registered agent instances, bearer credentials, and live status.
          </p>
        </div>
      )}

      {/* Filters & Actions */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 flex-1">
          <div className="relative min-w-[220px] flex-1">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-secondary" />
            <Input
              placeholder="Search by agent ID…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="border-white/[0.08] bg-white/[0.02] pl-9 font-mono text-xs placeholder:text-ink-secondary/50"
            />
          </div>
          <Select value={classFilter} onValueChange={setClassFilter}>
            <SelectTrigger className="w-[180px] border-white/[0.08] bg-white/[0.02] font-mono text-xs">
              <SelectValue placeholder="Class" />
            </SelectTrigger>
            <SelectContent className="border-white/[0.08] bg-[#0b1018] text-ink-primary font-mono text-xs">
              <SelectItem value="all">All classes</SelectItem>
              {classes.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-[140px] border-white/[0.08] bg-white/[0.02] font-mono text-xs">
              <SelectValue placeholder="Status" />
            </SelectTrigger>
            <SelectContent className="border-white/[0.08] bg-[#0b1018] text-ink-primary font-mono text-xs">
              <SelectItem value="all">All status</SelectItem>
              <SelectItem value="active">Active</SelectItem>
              <SelectItem value="revoked">Revoked</SelectItem>
              <SelectItem value="killed">Killed</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="flex items-center gap-2">
          <Button
            onClick={() => setShowGuide(true)}
            className="border border-white/[0.08] bg-white/[0.04] text-ink-primary hover:bg-white/[0.08] font-mono text-xs cursor-pointer"
          >
            <Terminal className="mr-1.5 h-4 w-4 text-accent" />
            Connection Guide
          </Button>

          {canCreate && (
            <Button
              onClick={() => setShowCreate(true)}
              className="border border-accent/30 bg-accent/10 text-accent hover:bg-accent/20 font-mono text-xs cursor-pointer"
            >
              <Plus className="mr-1.5 h-4 w-4" />
              Register agent
            </Button>
          )}
        </div>
      </div>

      {/* Grid */}
      {filtered.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {filtered.map((inst) => {
            const cls = classMap.get(inst.classId);
            return (
              <div key={inst.id} onClick={() => onSelectAgent(inst.id)} className="cursor-pointer">
                <Panel className="transition-colors hover:border-white/20">
                  <div className="flex items-start justify-between border-b border-white/5 p-4">
                    <div>
                      <div className="font-mono text-sm text-ink-primary font-semibold">{inst.id}</div>
                      <div className="mt-0.5 text-xs text-ink-secondary">
                        {cls?.name ?? inst.className ?? inst.classId}
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <StatusBadge status={inst.status} />
                      {inst.degraded && (
                        <span
                          title={`Unreachable tools: ${(inst.unreachableTools || []).join(', ') || 'unknown'}`}
                          className="inline-flex items-center rounded-full border border-signal-caution/20 bg-signal-caution/10 px-2 py-0.5 text-[11px] uppercase tracking-wide text-signal-caution"
                        >
                          degraded
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="p-4 space-y-2">
                    <div className="flex items-center justify-between text-xs text-ink-secondary border-b border-white/5 pb-2">
                      <span>Tool Governance:</span>
                      <span className="text-accent font-semibold uppercase tracking-wider">
                        {inst.tool_overrides !== null && inst.tool_overrides !== undefined
                          ? `${inst.tool_overrides.length} tools (Scoped)`
                          : 'Class Inherited'}
                      </span>
                    </div>

                    {(() => {
                      const latestEvt = activityFeed.find((e) => e.agentId === inst.id);
                      const decision =
                        latestEvt && (!inst.lastAction || latestEvt.action === inst.lastAction)
                          ? latestEvt.decision
                          : undefined;
                      return (
                        <div className="flex items-center justify-between gap-2 text-xs text-ink-secondary">
                          <span className="truncate flex items-center gap-1.5">
                            <span className="truncate">Last action: {inst.lastAction || 'Idle'}</span>
                            {decision && (
                              <span
                                className={cn(
                                  'shrink-0 font-mono text-[10px] uppercase',
                                  decision === 'allow' ? 'text-signal-healthy' : 'text-signal-stopped'
                                )}
                              >
                                ({decision})
                              </span>
                            )}
                          </span>
                          <span className="shrink-0">{formatTimestamp(inst.lastSeen)}</span>
                        </div>
                      );
                    })()}
                  </div>
                </Panel>
              </div>
            );
          })}
        </div>
      ) : (
        <Panel className="p-12 text-center">
          <Shield className="mx-auto h-8 w-8 text-ink-secondary/40 mb-3" />
          <h3 className="text-sm text-ink-primary font-semibold">
            {instances.length === 0 ? 'No Agent Instances Registered' : 'No Matching Agent Instances'}
          </h3>
          <p className="mt-1 font-sans text-xs text-ink-secondary max-w-sm mx-auto">
            {instances.length === 0
              ? 'Register an agent instance to start monitoring tool calls, enforcing parameter caps, and tracking telemetry.'
              : 'Try clearing your search query or adjusting your class and status filters.'}
          </p>
          {instances.length === 0 && canCreate && (
            <Button
              onClick={() => setShowCreate(true)}
              className="mt-4 border border-accent/30 bg-accent/10 text-accent hover:bg-accent/20 font-mono text-xs cursor-pointer"
            >
              <Plus className="mr-1.5 h-4 w-4" />
              Register First Instance
            </Button>
          )}
          {instances.length > 0 && (
            <Button
              type="button"
              onClick={() => {
                setSearch('');
                setClassFilter('all');
                setStatusFilter('all');
              }}
              className="mt-4 border border-white/[0.08] bg-white/[0.03] text-ink-primary hover:bg-white/[0.08] font-mono text-xs cursor-pointer"
            >
              Clear filters
            </Button>
          )}
        </Panel>
      )}

      {/* Instance Detail Drawer */}
      <AgentDetailDialog
        agent={selectedAgent}
        cls={selectedAgent ? classMap.get(selectedAgent.classId) : undefined}
        activityFeed={activityFeed}
        onClose={() => onSelectAgent(null)}
        onEditClass={onEditClass}
        onRefresh={onRefresh}
      />

      {/* Create Instance Dialog */}
      <CreateAgentDialog
        open={showCreate}
        onOpenChange={setShowCreate}
        classes={classes}
        onComplete={() => {
          if (onRefresh) onRefresh();
        }}
      />

      {/* Agent Connection Guide Dialog */}
      <AgentConnectionGuideModal open={showGuide} onOpenChange={setShowGuide} />
    </div>
  );
}
