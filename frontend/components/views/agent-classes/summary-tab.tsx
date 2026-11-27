'use client';

import { cn } from '@/lib/utils';
import type { VisualRule } from '@/lib/types';
import { fmtParamCapped, isRedundantAllowRule } from './utils';

interface SummaryTabProps {
  className?: string;
  selectedTools: string[];
  parsedObj: Record<string, any>;
  rules: VisualRule[];
}

export function SummaryTab({
  className,
  selectedTools,
  parsedObj,
  rules,
}: SummaryTabProps) {
  const activeRuleList = rules.filter((r) => !isRedundantAllowRule(r));
  const limitedToolCount = Object.keys(parsedObj).filter((t) =>
    selectedTools.includes(t)
  ).length;

  return (
    <div className="space-y-4 text-xs">
      <div className="flex items-center justify-between border-b border-white/[0.06] pb-2.5">
        <span className="text-sm font-semibold text-ink-primary">
          {className || 'Agent Class'} Summary
        </span>
        <span className="font-mono text-[11px] text-cyan-300">
          {selectedTools.length} tool{selectedTools.length === 1 ? '' : 's'} ·{' '}
          {limitedToolCount} limited · {activeRuleList.length} rule
          {activeRuleList.length === 1 ? '' : 's'}
        </span>
      </div>

      <div className="space-y-1.5">
        <span className="block text-[11px] font-medium uppercase tracking-wider text-ink-secondary">
          Allowed Tools ({selectedTools.length})
        </span>
        {selectedTools.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {selectedTools.map((tName) => (
              <span
                key={tName}
                className="inline-flex items-center rounded-md border border-white/[0.08] bg-[#0f1622] px-2.5 py-1 font-mono text-xs font-medium text-cyan-300"
              >
                {tName}
              </span>
            ))}
          </div>
        ) : (
          <span className="italic text-ink-secondary/70">
            No tools permitted for this class.
          </span>
        )}
      </div>

      <div className="space-y-2 border-t border-white/[0.06] pt-3">
        <span className="block text-[11px] font-medium uppercase tracking-wider text-ink-secondary">
          Configured Limits
        </span>
        {limitedToolCount > 0 ? (
          <div className="divide-y divide-white/[0.05] rounded-lg border border-white/[0.06] bg-white/[0.01]">
            {Object.entries(parsedObj)
              .filter(([tName]) => selectedTools.includes(tName))
              .map(([tName, conf]: [string, any]) => (
                <div key={tName} className="px-3 py-2">
                  <span className="font-mono text-xs font-semibold text-cyan-300">
                    {tName}
                  </span>
                  <div className="mt-1 space-y-0.5 font-mono text-[11px] text-ink-secondary">
                    {conf.rate_limit && (
                      <div>
                        • Rate Limit: {conf.rate_limit.max_calls} calls /{' '}
                        {conf.rate_limit.window_seconds}s (instance)
                      </div>
                    )}
                    {Array.isArray(conf.shared_rate_limits) &&
                      conf.shared_rate_limits.map((srl: any, i: number) => (
                        <div key={i}>
                          • Class Rate Limit: ≤ {srl.max_calls} calls /{' '}
                          {srl.window_seconds}s
                        </div>
                      ))}
                    {conf.time_window &&
                      conf.time_window.start &&
                      conf.time_window.end && (
                        <div>
                          • Allowed Window: {conf.time_window.start}–
                          {conf.time_window.end} UTC
                        </div>
                      )}
                    {conf.params &&
                      Object.entries(conf.params).map(
                        ([param, pconf]: [string, any]) => {
                          const parts = [
                            pconf.max != null
                              ? `max ${Number(pconf.max).toLocaleString('en-US')}`
                              : null,
                            pconf.daily_cents != null
                              ? `daily ${fmtParamCapped(param, pconf.daily_cents)}`
                              : null,
                            pconf.hourly_cents != null
                              ? `hourly ${fmtParamCapped(param, pconf.hourly_cents)}`
                              : null,
                            pconf.monthly_cents != null
                              ? `monthly ${fmtParamCapped(param, pconf.monthly_cents)}`
                              : null,
                          ].filter(Boolean);
                          if (parts.length === 0) return null;
                          return (
                            <div key={param}>
                              • Param Cap [{param}]: {parts.join(' · ')}
                            </div>
                          );
                        }
                      )}
                    {Array.isArray(conf.shared_caps) &&
                      conf.shared_caps.map((sc: any, i: number) => {
                        const scopeTitle =
                          sc.scope === 'fleet'
                            ? 'Fleet'
                            : sc.scope === 'class'
                              ? 'Class'
                              : 'Instance';
                        return (
                          <div key={i}>
                            • {scopeTitle} Cap [{sc.param}]:{' '}
                            {fmtParamCapped(sc.param || '', sc.limit_cents || 0)}{' '}
                            / {sc.window}
                          </div>
                        );
                      })}
                  </div>
                </div>
              ))}
          </div>
        ) : (
          <span className="italic text-ink-secondary/70">
            No tool-specific limits configured.
          </span>
        )}
      </div>

      <div className="space-y-2 border-t border-white/[0.06] pt-3">
        <span className="block text-[11px] font-medium uppercase tracking-wider text-ink-secondary">
          Block Rules ({activeRuleList.length})
        </span>
        {activeRuleList.length > 0 ? (
          <div className="divide-y divide-white/[0.05] rounded-lg border border-white/[0.06] bg-white/[0.01]">
            {activeRuleList.map((r, i) => (
              <div key={i} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <span
                  className={cn(
                    'rounded px-1.5 py-0.5 text-[10px] font-bold uppercase',
                    (r.effect || 'deny') === 'deny'
                      ? 'bg-rose-500/15 text-rose-300'
                      : 'bg-emerald-500/15 text-emerald-300'
                  )}
                >
                  {r.effect || 'deny'}
                </span>
                <span className="font-mono font-semibold text-cyan-300">
                  {r.action}
                </span>
                {(r.name || r.label) && (
                  <span className="text-ink-primary">{r.name || r.label}</span>
                )}
                <span className="font-mono text-[11px] text-ink-secondary">
                  {(r.conditions || []).length > 0
                    ? (r.conditions || [])
                        .map((c) => `${c.field} ${c.operator} ${JSON.stringify(c.value)}`)
                        .join(' AND ')
                    : 'Always applies (no conditions)'}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <span className="italic text-ink-secondary/70">
            No block rules configured.
          </span>
        )}
      </div>
    </div>
  );
}
