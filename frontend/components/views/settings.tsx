'use client';

import { useEffect, useState } from 'react';
import { Panel } from '@/components/gov/panel';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import { User, Mail, Shield, Server, Database, CheckCircle2, XCircle, Cpu, Plus, Trash2 } from 'lucide-react';

type SystemHealth = { gateway: string; redis: string; opa: string; database: string };

function EngineStatus({ status }: { status?: string }) {
  if (!status) {
    return (
      <span className="font-mono text-[11px] uppercase text-ink-secondary font-semibold">Checking…</span>
    );
  }
  const down = status === 'unreachable';
  return (
    <span
      className={`flex items-center gap-1 font-mono text-[11px] uppercase font-semibold ${
        down ? 'text-signal-stopped' : 'text-signal-healthy'
      }`}
    >
      {down ? <XCircle className="h-3.5 w-3.5" /> : <CheckCircle2 className="h-3.5 w-3.5" />}
      {status}
    </span>
  );
}

export function SettingsView({ operator }: { operator: string }) {
  const { user } = useAuth();
  const [health, setHealth] = useState<SystemHealth | null>(null);

  // Engine badges reflect live probes (DB ping, Redis ping, gateway /health),
  // refreshed while the view is open — never static text.
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      api.getSystemHealth().then((h) => {
        if (!cancelled) setHealth(h);
      }).catch(() => {
        if (!cancelled) setHealth({ gateway: 'unreachable', redis: 'unreachable', opa: 'unreachable', database: 'unreachable' });
      });
    };
    load();
    const timer = setInterval(load, 30_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);

  const roleTitle = user?.role === 'admin' 
    ? 'System Administrator (Full Platform Control)' 
    : user?.role === 'operator' 
    ? 'Lead Governance Operator (Policy & Fleet Control)' 
    : 'Compliance Auditor (Read-Only Audit & Verification)';

  return (
    <div className="flex flex-col gap-4 p-4">
      <div>
        <h2 className="font-mono text-sm text-ink-primary font-semibold">
          Platform Settings & Engine Health
        </h2>
        <p className="font-sans text-xs text-ink-secondary">
          Platform architecture state, compliance operator identity, and security failure mode configurations.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Compliance Operator Profile */}
        <Panel title="Authenticated Session Profile">
          <div className="space-y-4 p-4">
            <div className="flex items-center gap-3">
              <div className="flex h-12 w-12 items-center justify-center border border-accent/30 bg-accent/10">
                <User className="h-6 w-6 text-accent" />
              </div>
              <div>
                <div className="font-mono text-sm text-ink-primary font-semibold">{user?.full_name || operator}</div>
                <div className="text-xs text-ink-secondary">
                  {roleTitle}
                </div>
              </div>
            </div>

            <div className="space-y-2 border-t border-white/5 pt-3">
              <div>
                <Label className="text-xs text-ink-secondary">
                  Authenticated Email
                </Label>
                <div className="mt-1 flex items-center gap-2">
                  <Mail className="h-3.5 w-3.5 text-ink-secondary" />
                  <span className="font-mono text-xs text-ink-primary">{user?.email || `${operator}@reflex.local`}</span>
                </div>
              </div>

              <div>
                <Label className="text-xs text-ink-secondary">
                  RBAC Role & Scope
                </Label>
                <div className="mt-1 flex items-center gap-2">
                  <Shield className="h-3.5 w-3.5 text-signal-healthy" />
                  <span className="font-mono text-xs text-signal-healthy font-semibold uppercase">{user?.role || 'operator'}</span>
                  <span className="text-xs text-ink-secondary">({(user?.permissions || []).length} permissions active)</span>
                </div>
              </div>
            </div>
          </div>
        </Panel>

        {/* Platform Architecture & Engine Status */}
        <Panel title="Governance Infrastructure & Engine Status">
          <div className="space-y-3 p-4">
            <div className="flex items-center justify-between rounded-lg border border-border bg-slate-950 p-3 transition-colors hover:bg-slate-950/80">
              <div className="flex items-center gap-2.5">
                <Server className="h-4 w-4 text-accent" />
                <div>
                  <div className="font-mono text-xs text-ink-primary font-medium">AGP Gateway Proxy Engine</div>
                  <div className="text-xs text-ink-secondary">Go Interceptor</div>
                </div>
              </div>
              <EngineStatus status={health?.gateway} />
            </div>

            <div className="flex items-center justify-between rounded-lg border border-border bg-slate-950 p-3 transition-colors hover:bg-slate-950/80">
              <div className="flex items-center gap-2.5">
                <Database className="h-4 w-4 text-accent" />
                <div>
                  <div className="font-mono text-xs text-ink-primary font-medium">Redis Killswitch & State Cache</div>
                  <div className="text-xs text-ink-secondary">Pub/Sub Real-time Synced</div>
                </div>
              </div>
              <EngineStatus status={health?.redis} />
            </div>

            <div className="flex items-center justify-between rounded-lg border border-border bg-slate-950 p-3 transition-colors hover:bg-slate-950/80">
              <div className="flex items-center gap-2.5">
                <Cpu className="h-4 w-4 text-accent" />
                <div>
                  <div className="font-mono text-xs text-ink-primary font-medium">Open Policy Agent (OPA)</div>
                  <div className="text-xs text-ink-secondary">Embedded Rego Evaluator</div>
                </div>
              </div>
              <EngineStatus status={health?.opa} />
            </div>
          </div>
        </Panel>


      </div>
    </div>
  );
}
