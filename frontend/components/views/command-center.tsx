'use client';

import { cn } from '@/lib/utils';
import { FleetMonitor } from '@/components/gov/fleet-monitor';
import { Panel, StatTile } from '@/components/gov/panel';
import { StatusBadge } from '@/components/gov/status-badge';

import { formatNumber, formatRelative } from '@/lib/format';
import type { AgentInstance, AgentClass, AlertItem, ActivityEvent, FleetStatus } from '@/lib/types';
import { ArrowRight, AlertTriangle, ShieldAlert, ScrollText } from 'lucide-react';

// A row older than this is historical, not live — dim it and say so honestly
// rather than presenting seed/backlog rows as a live feed.
const STALE_ACTIVITY_MS = 5 * 60 * 1000;

function isStaleEvent(iso?: string | null): boolean {
  if (!iso) return true;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return true;
  return Date.now() - t > STALE_ACTIVITY_MS;
}

const alertIcon: Record<string, any> = {
  critical: ShieldAlert,
  warning: AlertTriangle,
  info: ScrollText,
  error: ShieldAlert,
  deny: AlertTriangle,
};

const alertColor: Record<string, string> = {
  critical: 'text-signal-stopped',
  warning: 'text-signal-caution',
  info: 'text-accent',
  error: 'text-signal-stopped',
  deny: 'text-signal-caution',
};

export function CommandCenterView({
  instances,
  classes,
  alerts,
  activityFeed,
  fleetStatus,
  callsToday,
  denialsLastHour,
  onAgentClick,
  onNavigateAudit,
}: {
  instances: AgentInstance[];
  classes: AgentClass[];
  alerts: AlertItem[];
  activityFeed: ActivityEvent[];
  fleetStatus: FleetStatus;
  callsToday: number;
  denialsLastHour: number;
  onAgentClick: (id: string) => void;
  onNavigateAudit?: () => void;
}) {
  const recentActivity = activityFeed.slice(0, 8);
  const isRecentActivityStale = recentActivity.length > 0 && isStaleEvent(recentActivity[0]?.timestamp);

  return (
    <div className="flex flex-col gap-4 p-4">
      <div>
        <h2 className="text-sm font-semibold text-ink-primary">Command Center</h2>
        <p className="text-xs text-ink-secondary mt-0.5">
          Live view of every governed call across the fleet
        </p>
      </div>
      {/* Summary tiles — "Active Fleet" lives in the header only */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile
          label="Calls Today"
          value={formatNumber(callsToday)}
          sub="governed calls · 24h UTC"
          accent="accent"
        />
        <StatTile
          label="Agent Classes"
          value={`${classes.length}`}
          sub="group guardrails & tool access"
          accent="accent"
        />
        <StatTile
          label="Denials (1h)"
          value={formatNumber(denialsLastHour)}
          sub="actions blocked by policy"
          accent={denialsLastHour > 5 ? 'caution' : 'accent'}
        />
        <StatTile
          label="Fleet Status"
          value={<StatusBadge status={fleetStatus} size="md" />}
          sub={
            fleetStatus === 'healthy'
              ? 'all systems nominal'
              : fleetStatus === 'stopped'
                ? 'fleet halted · calls blocked'
                : (() => {
                    const degraded = instances.filter((i) => i.degraded).length;
                    const revoked = instances.filter((i) => i.status === 'revoked').length;
                    const parts: string[] = [];
                    if (degraded > 0) parts.push(`${degraded} degraded`);
                    if (revoked > 0) parts.push(`${revoked} revoked`);
                    return parts.length > 0 ? parts.join(' · ') : 'degraded';
                  })()
          }
          accent={fleetStatus === 'healthy' ? 'healthy' : fleetStatus === 'degraded' ? 'caution' : 'stopped'}
        />
      </div>

      {/* Fleet Monitor (replaces Fleet Radar) */}
      <FleetMonitor
        instances={instances}
        classes={classes}
        activityFeed={activityFeed}
        onAgentClick={onAgentClick}
      />

      {/* Alerts + Recent activity */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Recent alerts */}
        <Panel
          title="Recent Alerts"
          className="lg:col-span-1"
        >
          <div className="flex max-h-[380px] flex-col overflow-auto">
            {alerts.length === 0 ? (
              <div className="p-6 text-center font-mono text-xs text-ink-secondary">
                No alerts — fleet is quiet.
              </div>
            ) : (
              alerts.map((alert) => {
                const Icon = alertIcon[alert.severity] || AlertTriangle;
                const color = alertColor[alert.severity] || 'text-signal-caution';
                return (
                  <div
                    key={alert.id}
                    className="border-b border-white/5 px-4 py-3 last:border-0 transition-colors hover:bg-white/[0.02]"
                  >
                    <div className="flex items-start gap-2.5">
                      <div className={cn('mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-white/5', color)}>
                        <Icon className="h-3.5 w-3.5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate font-mono text-xs text-ink-primary">
                            {alert.title}
                          </span>
                          <span className="shrink-0 text-xs text-ink-secondary">
                            {formatRelative(alert.timestamp)}
                          </span>
                        </div>
                        <p className="mt-0.5 font-sans text-[11px] leading-snug text-ink-secondary">
                          {alert.detail}
                        </p>
                        <span className="mt-1 inline-block text-xs text-ink-secondary/70">
                          {alert.source}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </Panel>

        {/* Recent activity — DB-backed history; recency is labeled honestly */}
        <Panel
          title="Recent Activity"
          action={
            <div className="flex items-center gap-2">
              {recentActivity.length > 0 && (
                <span
                  className={cn(
                    'font-mono text-[11px]',
                    isRecentActivityStale ? 'text-signal-caution' : 'text-ink-secondary'
                  )}
                  title={isRecentActivityStale ? 'No live traffic recently — rows below are historical' : undefined}
                >
                  last event {formatRelative(recentActivity[0]?.timestamp)}
                </span>
              )}
              {onNavigateAudit && (
                <button
                  onClick={() => onNavigateAudit()}
                  className="flex items-center gap-1 font-mono text-[11px] text-accent hover:underline cursor-pointer"
                >
                  Audit log <ArrowRight className="h-3 w-3" />
                </button>
              )}
            </div>
          }
        >
          <div className="flex max-h-[380px] flex-col overflow-auto">
            {recentActivity.length === 0 && (
              <div className="p-6 text-center font-mono text-xs text-ink-secondary">
                No activity yet — governed tool calls will stream in here.
              </div>
            )}
            {recentActivity.map((evt) => {
              const stale = isStaleEvent(evt.timestamp);
              return (
                <div
                  key={evt.id}
                  className={cn(
                    'flex items-center gap-3 border-b border-white/5 px-4 py-2 last:border-0 transition-colors hover:bg-white/[0.02]',
                    stale && 'opacity-80',
                  )}
                  title={stale ? 'Historical entry — no recent live traffic' : undefined}
                >
                  <span
                    className={cn(
                      'inline-block h-1.5 w-1.5 shrink-0 rounded-full',
                      evt.decision === 'allow' ? 'bg-signal-healthy' : 'bg-signal-stopped'
                    )}
                  />
                  <button
                    type="button"
                    onClick={() => evt.agentId && onAgentClick(evt.agentId)}
                    className="shrink-0 font-mono text-xs text-ink-secondary hover:text-accent transition-colors cursor-pointer"
                    title={evt.agentId}
                  >
                    {evt.agentId}
                  </button>
                  <span className="flex-1 truncate font-mono text-xs text-ink-primary" title={evt.action}>
                    {evt.action}
                  </span>
                  <span
                    className={cn(
                      'shrink-0 font-mono text-[11px] uppercase tracking-wider',
                      evt.decision === 'allow' ? 'text-signal-healthy' : 'text-signal-stopped'
                    )}
                  >
                    {evt.decision}
                  </span>
                  <span className="shrink-0 text-xs text-ink-secondary tabular">
                    {Math.round(evt.latencyMs)}ms
                  </span>
                </div>
              );
            })}
          </div>
        </Panel>
      </div>
    </div>
  );
}
