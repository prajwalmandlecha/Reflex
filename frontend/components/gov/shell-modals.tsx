'use client';

import type { ViewId } from '@/components/gov/sidebar-nav';
import { HelpCircle } from 'lucide-react';

export function GettingStartedModal({
  open,
  onClose,
  userRole,
  canAccessView,
  onOpenView,
}: {
  open: boolean;
  onClose: () => void;
  userRole: string;
  canAccessView: (view: ViewId) => boolean;
  onOpenView: (view: ViewId) => void;
}) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg border border-white/[0.08] bg-[rgba(14,20,28,0.92)] backdrop-blur-xl p-6 shadow-2xl rounded-xl max-h-[85vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/[0.06] pb-3 mb-4">
          <h3 className="text-sm font-semibold text-ink-primary flex items-center gap-2">
            <HelpCircle className="w-4 h-4 text-accent" />
            Getting Started
          </h3>
          <button
            onClick={onClose}
            className="font-mono text-xs text-ink-secondary hover:text-ink-primary cursor-pointer"
            aria-label="Close getting started modal"
          >
            Esc
          </button>
        </div>

        <p className="text-[13px] text-ink-secondary mb-5 leading-relaxed">
          Reflex governs how AI agents talk to your banking APIs. Five steps to your
          first governed agent:
        </p>

        <ol className="relative space-y-5 ml-1 border-l border-white/[0.08] pl-6">
          {[
            {
              step: 1,
              title: 'Add a bank connection',
              desc: 'Connect an upstream bank — a REST API (via its OpenAPI spec) or an MCP server. Tools are discovered automatically.',
              targetView: 'bank' as ViewId,
            },
            {
              step: 2,
              title: 'Create an agent class',
              desc: 'Define guardrails: allowed tools, parameter caps, rate limits, and condition rules. Every instance inherits them.',
              targetView: 'classes' as ViewId,
            },
            {
              step: 3,
              title: 'Register agent instances',
              desc: 'Each instance gets a JWT bearer token at registration — hand it to your agent or connect via OAuth 2.1.',
              targetView: 'agents' as ViewId,
            },
            {
              step: 4,
              title: 'Point your agent at the gateway',
              desc: 'Every call is authenticated, policy-checked, and audited. Open an instance or Connection Guide in Agents for setup.',
              targetView: 'agents' as ViewId,
            },
            {
              step: 5,
              title: 'Monitor and control',
              desc: 'Watch live traffic and latency in Command Center, inspect the tamper-evident Audit Log, or trigger Emergency Stop from the header.',
              targetView: (userRole === 'auditor' ? 'audit' : 'command') as ViewId,
            },
          ].map((s) => (
            <li key={s.step} className="relative">
              <span className="absolute -left-[31px] top-0.5 w-2.5 h-2.5 rounded-full bg-accent ring-4 ring-accent/15" />
              <div className="text-[13px] font-semibold text-ink-primary">{s.title}</div>
              <p className="mt-0.5 text-xs text-ink-secondary leading-relaxed">{s.desc}</p>
              {canAccessView(s.targetView) && (
                <button
                  onClick={() => {
                    onOpenView(s.targetView);
                    onClose();
                  }}
                  className="mt-1 text-xs text-accent hover:underline cursor-pointer"
                >
                  Open →
                </button>
              )}
            </li>
          ))}
        </ol>

        <div className="mt-5 pt-3 border-t border-white/[0.06] flex justify-end">
          <button
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg border border-accent/30 bg-accent/15 text-accent hover:bg-accent/25 font-mono text-xs font-medium transition-colors cursor-pointer"
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}

export function ShortcutsModal({
  open,
  onClose,
  canAccessView,
}: {
  open: boolean;
  onClose: () => void;
  canAccessView: (view: ViewId) => boolean;
}) {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md border border-white/[0.08] bg-[rgba(14,20,28,0.92)] backdrop-blur-xl p-6 shadow-2xl rounded-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/[0.06] pb-3 mb-4">
          <h3 className="text-sm font-semibold text-ink-primary">
            Operator Keyboard Shortcuts
          </h3>
          <button
            onClick={onClose}
            className="font-mono text-xs text-ink-secondary hover:text-ink-primary cursor-pointer"
            aria-label="Close shortcuts modal"
          >
            Esc
          </button>
        </div>
        <div className="space-y-2.5 font-mono text-xs">
          {[
            { key: 'Shift + C', desc: 'Command Center', targetView: 'command' as ViewId },
            { key: 'Shift + A', desc: 'Activity Feed', targetView: 'activity' as ViewId },
            { key: 'Shift + L', desc: 'Audit Log', targetView: 'audit' as ViewId },
            { key: 'Shift + B', desc: 'Bank Connections', targetView: 'bank' as ViewId },
            { key: 'Esc', desc: 'Clear Selection / Close Modal', targetView: null },
            { key: '?', desc: 'Toggle Shortcuts Help', targetView: null },
          ]
            .filter((sc) => !sc.targetView || canAccessView(sc.targetView))
            .map((sc) => (
              <div key={sc.key} className="flex items-center justify-between py-1.5 border-b border-white/[0.05] last:border-0">
                <span className="px-2 py-0.5 rounded bg-bg-deep border border-white/[0.08] text-accent font-semibold">
                  {sc.key}
                </span>
                <span className="font-sans text-ink-secondary">{sc.desc}</span>
              </div>
            ))}
        </div>
        <div className="mt-5 pt-3 border-t border-white/[0.06] text-right">
          <button
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg border border-accent/30 bg-accent/15 text-accent hover:bg-accent/25 font-mono text-xs font-medium transition-colors cursor-pointer"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
