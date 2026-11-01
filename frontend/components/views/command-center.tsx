'use client';

import { cn } from '@/lib/utils';
import { FleetMonitor } from '@/components/gov/fleet-monitor';
import { Panel, StatTile } from '@/components/gov/panel';
import { StatusBadge } from '@/components/gov/status-badge';
import { SpendBar } from '@/components/gov/spend-bar';

import { formatCurrency, formatNumber, formatRelative } from '@/lib/format';
import type { AgentInstance, AgentClass, AlertItem, ActivityEvent, FleetStatus, SpendSummary } from '@/lib/types';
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

// Extract the largest class-scope daily shared cap (cents) for a class, if any
// are configured. Constraints are keyed by tool name; each rule can be an
// object or an array of objects:
// { "bk-transfer": { "shared_caps": [{param, scope, window, limit_cents}] } }
function classDailyCapCents(cls: AgentClass): number {
  const constraints = (cls.defaultConstraints || {}) as Record<string, unknown>;
  let cap = 0;
  for (const toolRules of Object.values(constraints)) {
    const rules = Array.isArray(toolRules)
      ? toolRules
      : toolRules && typeof toolRules === 'object'
        ? [toolRules]
        : [];
    for (const rule of rules) {
      const shared = (rule as any)?.shared_caps;
      if (!Array.isArray(shared)) continue;
      for (const sc of shared) {
        if (
          sc &&
          typeof sc === 'object' &&
          (sc as any).scope === 'class' &&
          (sc as any).window === 'daily' &&
          typeof (sc as any).limit_cents === 'number'
        ) {
          cap = Math.max(cap, (sc as any).limit_cents as number);
        }
      }
    }
  }
  return cap;
}

export function CommandCenterView({
  instances,
  classes,
  alerts,
  activityFeed,
  fleetStatus,
  fleetSpend,
  spend,
  denialsLastHour,
  onAgentClick,
  onNavigateAgents,
  onNavigatePolicies,
  onNavigateAudit,
}: {
  instances: AgentInstance[];
  classes: AgentClass[];
  alerts: AlertItem[];
  activityFeed: ActivityEvent[];
  fleetStatus: FleetStatus;
  fleetSpend?: { spent: number; cap: number };
  spend?: SpendSummary | null;
  denialsLastHour: number;
  onAgentClick: (id: string) => void;
  onNavigateAgents: (filter: { classId?: string; status?: string }) => void;
  onNavigatePolicies: () => void;
  onNavigateAudit: () => void;
}) {
  const recentActivity = activityFeed.slice(0, 8);
  const isRecentActivityStale = recentActivity.length > 0 && isStaleEvent(recentActivity[0]?.timestamp);

  return (
    <div className="flex flex-col gap-4 p-5">
      {/* Page header — one pattern across all views */}
      <div className="flex items-baseline justify-between">
        <div>
          <h1 className="text-lg font-semibold text-ink-primary">Command Center</h1>
          <p className="text-xs text-ink-secondary mt-0.5">
            Live view of every governed call across the fleet
          </p>
        </div>
      </div>
      {/* Summary tiles — "Active Fleet" lives in the header only; spend is live */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatTile
          label="Spend Today"
          value={formatCurrency((spend?.total_cents ?? (fleetSpend?.spent || 0) * 100) / 100)}
          sub="live · governed calls only"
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
                ? 'agents killed'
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

      {/* Alerts + Spend by class + Recent activity */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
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

        {/* Spend by class — LIVE actuals from the gateway's Redis spend counters */}
        <Panel
          title="Spend by Class"
          action={
            <button
              onClick={onNavigatePolicies}
              className="font-mono text-[11px] text-accent hover:underline"
            >
              Manage policies
            </button>
          }
        >
          <div className="flex flex-col">
            {(!spend || spend.classes.length === 0) && (
              <div className="px-4 py-6 text-center font-mono text-xs text-ink-secondary">
                No spend recorded today — governed calls will appear here live.
              </div>
            )}
            {spend?.classes.map((clsSpend) => {
              const cls = classes.find((c) => c.id === clsSpend.class_id);
              const clsInstances = instances.filter((i) => i.classId === clsSpend.class_id);
              const activeCount = clsInstances.filter((i) => i.status === 'active').length;
              const capCents = cls ? classDailyCapCents(cls) : 0;
              const spentUsd = clsSpend.spend_today_cents / 100;
              return (
                <div
                  key={clsSpend.class_id}
                  className="border-b border-white/5 px-4 py-3 last:border-0 transition-colors hover:bg-white/[0.02]"
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      onClick={() => onNavigateAgents({ classId: clsSpend.class_id })}
                      className="font-mono text-xs text-ink-primary hover:text-accent font-semibold"
                    >
                      {clsSpend.class_name}
                    </button>
                    <span className="shrink-0 font-mono text-xs tabular text-ink-primary">
                      {formatCurrency(spentUsd)}
                      {capCents > 0 && (
                        <span className="text-ink-secondary"> / {formatCurrency(capCents / 100)}</span>
                      )}
                    </span>
                  </div>
                  {capCents > 0 && (
                    <SpendBar used={clsSpend.spend_today_cents} cap={capCents} className="mt-1.5" />
                  )}
                  <div className="mt-1 flex items-center gap-2 text-xs text-ink-secondary">
                    <span>{activeCount}/{clsInstances.length} active</span>
                    <span>·</span>
                    {clsSpend.tools.length > 0 ? (
                      <span className="truncate">
                        top: {clsSpend.tools[0].tool}.{clsSpend.tools[0].param}{' '}
                        {formatCurrency(clsSpend.tools[0].cents / 100)}
                      </span>
                    ) : (
                      <span>no spend yet today</span>
                    )}
                  </div>
                </div>
              );
            })}
            {spend && spend.total_cents > 0 && (
              <div className="flex items-center justify-between border-t border-white/[0.06] px-4 py-2.5 font-mono text-[11px]">
                <span className="text-ink-secondary">Fleet total today</span>
                <span className="tabular font-semibold text-ink-primary">
                  {formatCurrency(spend.total_cents / 100)}
                </span>
              </div>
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
              <button
                onClick={() => onNavigateAudit()}
                className="flex items-center gap-1 font-mono text-[11px] text-accent hover:underline"
              >
                Audit log <ArrowRight className="h-3 w-3" />
              </button>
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
                    stale && 'opacity-50',
                  )}
                  title={stale ? 'Historical entry — no recent live traffic' : undefined}
                >
                  <span
                    className={cn(
                      'inline-block h-1.5 w-1.5 shrink-0 rounded-full',
                      evt.decision === 'allow' ? 'bg-signal-healthy' : 'bg-signal-stopped'
                    )}
                  />
                  <span className="shrink-0 text-xs text-ink-secondary" title={evt.agentId}>
                    {evt.agentId}
                  </span>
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
