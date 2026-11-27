'use client';

import { useMemo } from 'react';
import { cn } from '@/lib/utils';
import { StatusBadge } from '@/components/gov/status-badge';
import type { AgentInstance, AgentClass, ActivityEvent } from '@/lib/types';
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import { Activity, Zap, AlertTriangle } from 'lucide-react';

/**
 * Fleet Monitor — a live operations panel replacing the Fleet Radar.
 * Shows real-time throughput, spend trajectory, and a compact agent grid
 * with inline status and spend bars. Actually useful for an operator.
 */
export function FleetMonitor({
  instances,
  classes,
  activityFeed,
  onAgentClick,
}: {
  instances: AgentInstance[];
  classes: AgentClass[];
  activityFeed: ActivityEvent[];
  onAgentClick?: (agentId: string) => void;
}) {
  // Build throughput sparkline data from the activity feed (last 30 buckets)
  const throughputData = useMemo(() => {
    const buckets: { time: string; allow: number; deny: number }[] = [];
    const now = Date.now();
    const bucketSize = 10000; // 10s buckets
    for (let i = 29; i >= 0; i--) {
      const bucketStart = now - i * bucketSize;
      const bucketEnd = bucketStart + bucketSize;
      const events = activityFeed.filter((e) => {
        const t = new Date(e.timestamp).getTime();
        return t >= bucketStart && t < bucketEnd;
      });
      buckets.push({
        time: new Date(bucketStart).toLocaleTimeString('en-US', { hour12: false, minute: '2-digit', second: '2-digit' }),
        allow: events.filter((e) => e.decision === 'allow').length,
        deny: events.filter((e) => e.decision === 'deny').length,
      });
    }
    return buckets;
  }, [activityFeed]);


  const classMap = useMemo(
    () => new Map(classes.map((c) => [c.id, c.name])),
    [classes]
  );

  const activeCount = instances.filter((i) => i.status === 'active').length;
  const revokedCount = instances.filter((i) => i.status === 'revoked').length;
  const killedCount = instances.filter((i) => i.status === 'killed').length;
  const degradedCount = instances.filter((i) => i.degraded).length;
  const hasTraffic = throughputData.some((b) => b.allow > 0 || b.deny > 0);

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
      {/* Throughput chart */}
      <div className="glass glass-edge relative overflow-hidden rounded-xl p-5 lg:col-span-2">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent/10">
              <Activity className="h-4 w-4 text-accent" />
            </div>
            <div>
              <h3 className="text-[13px] font-medium text-ink-primary">Fleet throughput</h3>
              <p className="text-xs text-ink-secondary">
                Actions per 10s — last 5 minutes
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-1.5">
              <span className="inline-block h-2 w-2 rounded-full bg-signal-healthy" />
              <span className="text-xs text-ink-secondary">Allow</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="inline-block h-2 w-2 rounded-full bg-signal-stopped" />
              <span className="text-xs text-ink-secondary">Deny</span>
            </div>
          </div>
        </div>
        <div className="relative">
          <ResponsiveContainer width="100%" height={160}>
            <AreaChart data={throughputData} margin={{ top: 4, right: 4, bottom: 0, left: -20 }}>
              <defs>
                <linearGradient id="grad-allow" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#3DDC84" stopOpacity={0.3} />
                  <stop offset="100%" stopColor="#3DDC84" stopOpacity={0} />
                </linearGradient>
                <linearGradient id="grad-deny" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#E5484D" stopOpacity={0.25} />
                  <stop offset="100%" stopColor="#E5484D" stopOpacity={0} />
                </linearGradient>
              </defs>
              <CartesianGrid strokeDasharray="2 4" stroke="rgba(255,255,255,0.04)" vertical={false} />
              <XAxis dataKey="time" tick={{ fontSize: 9, fill: '#8B96A3', fontFamily: 'IBM Plex Mono' }} axisLine={false} tickLine={false} interval={6} />
              <YAxis tick={{ fontSize: 9, fill: '#8B96A3', fontFamily: 'IBM Plex Mono' }} axisLine={false} tickLine={false} width={28} allowDecimals={false} />
              <Tooltip
                contentStyle={{
                  background: 'rgba(18, 26, 36, 0.9)',
                  border: '1px solid rgba(255,255,255,0.1)',
                  borderRadius: '12px',
                  fontFamily: 'IBM Plex Mono',
                  fontSize: '11px',
                  backdropFilter: 'blur(12px)',
                }}
                labelStyle={{ color: '#8B96A3' }}
              />
              {/* Only draw series when there is data — a zeroed series renders a
                  flat red line that reads like an alert on an idle fleet. */}
              {hasTraffic && (
                <>
                  <Area type="monotone" dataKey="allow" stroke="#3DDC84" strokeWidth={1.5} fill="url(#grad-allow)" />
                  <Area type="monotone" dataKey="deny" stroke="#E5484D" strokeWidth={1.5} fill="url(#grad-deny)" />
                </>
              )}
            </AreaChart>
          </ResponsiveContainer>
          {/* Idle state: a flat zero line reads as broken — label it instead */}
          {!hasTraffic && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-bg-deep/40">
              <p className="text-xs text-ink-secondary">
                No traffic in the last 5 minutes
              </p>
              <p className="text-xs text-ink-secondary/70">
                Allow / deny volume appears here as agents call the gateway
              </p>
            </div>
          )}
        </div>


      </div>

      {/* Live metrics + agent grid */}
      <div className="flex flex-col gap-4">
        {/* Quick metrics */}
          <div className="grid grid-cols-2 gap-3">
            <div className="glass glass-edge relative flex flex-col gap-1 rounded-xl p-4">
              <div className="flex items-center gap-1.5">
                <Zap className="h-3 w-3 text-signal-healthy" />
                <span className="text-xs text-ink-secondary">Active</span>
              </div>
              <span className="font-mono text-xl text-signal-healthy tabular">{activeCount}</span>
            </div>
            <div className="glass glass-edge relative flex flex-col gap-1 rounded-xl p-4">
              <div className="flex items-center gap-1.5">
                <AlertTriangle className="h-3 w-3 text-signal-caution" />
                <span className="text-xs text-ink-secondary">Revoked</span>
              </div>
              <span className="font-mono text-xl text-signal-caution tabular">{revokedCount}</span>
            </div>
            <div className="glass glass-edge relative flex flex-col gap-1 rounded-xl p-4">
              <span className="text-xs text-ink-secondary">Killed</span>
              <span className="font-mono text-xl text-signal-stopped tabular">{killedCount}</span>
            </div>
            <div className="glass glass-edge relative flex flex-col gap-1 rounded-xl p-4">
              <span className="text-xs text-ink-secondary">Degraded</span>
              <span className={cn('font-mono text-xl tabular', degradedCount > 0 ? 'text-signal-caution' : 'text-ink-secondary')}>
                {degradedCount}
              </span>
            </div>
          </div>

        {/* Agent grid */}
        <div className="glass glass-edge relative flex flex-col rounded-xl">
          <div className="px-4 py-2.5 flex items-center justify-between">
            <h3 className="text-xs text-ink-secondary">
              Agent Grid
            </h3>
            <span className="font-mono text-[11px] text-ink-secondary/70 tabular">{instances.length}</span>
          </div>
          <div className="max-h-[280px] overflow-auto px-3 pb-3">
            {instances.length === 0 ? (
              <div className="px-2 py-6 text-center font-mono text-xs text-ink-secondary/70">
                No agent instances registered yet.
              </div>
            ) : (
              <div className="space-y-1">
                {instances.map((inst) => {
                  const classLabel = classMap.get(inst.classId) || inst.className || inst.classId;
                  return (
                    <button
                      key={inst.id}
                      onClick={() => onAgentClick?.(inst.id)}
                      className={cn(
                        'group flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left transition-[background-color] cursor-pointer',
                        'hover:bg-white/5'
                      )}
                    >
                      <StatusBadge status={inst.status} size="sm" />
                      {inst.degraded && (
                        <span
                          title={`Unreachable tools: ${(inst.unreachableTools || []).join(', ') || 'unknown'}`}
                          className="inline-flex items-center rounded-full border border-signal-caution/20 bg-signal-caution/10 px-2 py-0.5 font-mono text-[11px] uppercase tracking-wide text-signal-caution"
                        >
                          degraded
                        </span>
                      )}
                      <span className="flex-1 truncate font-mono text-[11px] text-ink-primary group-hover:text-accent">
                        {inst.id}
                      </span>
                      <span className="max-w-[110px] truncate text-xs text-ink-secondary" title={inst.classId}>
                        {classLabel}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
