'use client';

import type { MetricsSnapshot } from '@/lib/types';

interface LiveMetricsPanelProps {
  metrics: MetricsSnapshot | null;
  isConnected: boolean;
}

export function LiveMetricsPanel({ metrics, isConnected }: LiveMetricsPanelProps) {
  const percentiles = metrics?.latency_percentiles || {};

  const stages = [
    { key: 'total_ms', name: 'Total End-to-End', color: 'text-ink-primary' },
    { key: 'proxy_overhead_ms', name: 'Total Gateway Overhead', color: 'text-amber-400' },
    { key: 'governance_overhead_ms', name: 'Governance Stage', color: 'text-amber-300/80' },
    { key: 'policy_ms', name: 'OPA Policy Eval', color: 'text-accent' },
    { key: 'spend_ms', name: 'Redis Spend Check', color: 'text-purple-400' },
    { key: 'constraint_ms', name: 'Constraint Checker', color: 'text-cyan-400' },
    { key: 'killswitch_ms', name: 'Killswitch Check', color: 'text-rose-400' },
    { key: 'downstream_ms', name: 'Downstream Hop', color: 'text-signal-healthy' },
  ];

  return (
    <div className="glass rounded-xl border-white/[0.08] p-5">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-[13px] font-medium text-ink-primary flex items-center gap-2">
          <span>Live Latency Breakdown (Percentiles)</span>
        </h3>
        <div className="flex items-center gap-2 text-xs font-mono">
          <span className={`w-2 h-2 rounded-full ${isConnected ? 'bg-signal-healthy animate-pulse' : 'bg-signal-stopped'}`} />
          <span className="text-ink-secondary">{isConnected ? 'WS Stream Active' : 'Disconnected'}</span>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs font-mono tabular">
          <thead>
            <tr className="border-b border-white/[0.06] text-ink-secondary">
              <th className="py-2 px-3 font-sans font-medium">Governance Stage</th>
              <th className="py-2 px-3 font-sans font-medium text-right">p50 (Median)</th>
              <th className="py-2 px-3 font-sans font-medium text-right">p95 (95th)</th>
              <th className="py-2 px-3 font-sans font-medium text-right">p99 (99th)</th>
              <th className="py-2 px-3 font-sans font-medium text-right">Average</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/[0.05]">
            {stages.map((st) => {
              const stat = percentiles[st.key] || { p50: 0, p95: 0, p99: 0, avg: 0 };
              return (
                <tr key={st.key} className="hover:bg-white/[0.03] transition-colors">
                  <td className={`py-2 px-3 font-medium ${st.color}`}>{st.name}</td>
                  <td className="py-2 px-3 text-right text-ink-primary">{stat.p50.toFixed(2)}ms</td>
                  <td className="py-2 px-3 text-right text-amber-300 font-semibold">{stat.p95.toFixed(2)}ms</td>
                  <td className="py-2 px-3 text-right text-signal-stopped font-bold">{stat.p99.toFixed(2)}ms</td>
                  <td className="py-2 px-3 text-right text-ink-secondary">{stat.avg.toFixed(2)}ms</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
