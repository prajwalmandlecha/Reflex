'use client';

import { cn } from '@/lib/utils';
import type { FleetStatus, PlatformUser } from '@/lib/types';
import {
  LayoutDashboard,
  Bot,
  Boxes,
  Activity,
  Gauge,
  FileClock,
  Plug,
  Users,
  LogOut,
  ShieldCheck,
  Shield,
  Info,
  Zap,
  CheckCircle2,
  XCircle,
  RefreshCw,
} from 'lucide-react';

export type ViewId =
  | 'command'
  | 'agents'
  | 'classes'
  | 'bank'
  | 'activity'
  | 'performance'
  | 'audit'
  | 'fleetcaps'
  | 'users';

export type NavItem = {
  id: ViewId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  allowedRoles: ('admin' | 'operator' | 'auditor')[];
};

export const navGroups: { label: string; items: NavItem[] }[] = [
  {
    label: '',
    items: [
      { id: 'command', label: 'Command Center', icon: LayoutDashboard, allowedRoles: ['admin', 'operator'] },
    ],
  },
  {
    label: 'Fleet',
    items: [
      { id: 'agents', label: 'Agents', icon: Bot, allowedRoles: ['admin', 'operator'] },
      { id: 'classes', label: 'Agent Classes', icon: Boxes, allowedRoles: ['admin', 'operator'] },
      { id: 'bank', label: 'Bank Connections', icon: Plug, allowedRoles: ['admin', 'operator'] },
    ],
  },
  {
    label: 'Monitor',
    items: [
      { id: 'activity', label: 'Activity', icon: Activity, allowedRoles: ['admin', 'operator'] },
      { id: 'performance', label: 'Performance', icon: Gauge, allowedRoles: ['admin', 'operator'] },
      { id: 'audit', label: 'Audit Log', icon: FileClock, allowedRoles: ['admin', 'auditor'] },
    ],
  },
  {
    label: 'Governance',
    items: [
      { id: 'fleetcaps', label: 'Fleet Defaults', icon: Shield, allowedRoles: ['admin'] },
      { id: 'users', label: 'User Management', icon: Users, allowedRoles: ['admin'] },
    ],
  },
];

export const navItems: NavItem[] = navGroups.flatMap((g) => g.items);

function RoleBadge({ role }: { role: string }) {
  switch (role) {
    case 'admin':
      return (
        <span className="px-1.5 py-0.5 rounded border border-blue-500/30 bg-blue-500/10 text-blue-400 font-mono text-[10px] font-semibold uppercase flex items-center gap-1 shrink-0">
          <ShieldCheck className="w-2.5 h-2.5" /> Admin
        </span>
      );
    case 'operator':
      return (
        <span className="px-1.5 py-0.5 rounded border border-emerald-500/30 bg-emerald-500/10 text-emerald-400 font-mono text-[10px] font-semibold uppercase flex items-center gap-1 shrink-0">
          <Shield className="w-2.5 h-2.5" /> Operator
        </span>
      );
    default:
      return (
        <span className="px-1.5 py-0.5 rounded border border-amber-500/30 bg-amber-500/10 text-amber-400 font-mono text-[10px] font-semibold uppercase flex items-center gap-1 shrink-0">
          <Info className="w-2.5 h-2.5" /> Auditor
        </span>
      );
  }
}

export function SidebarNav({
  user,
  view,
  fleetStatus,
  engineHealth,
  healthLoading,
  showHealthPopover,
  onToggleHealthPopover,
  onCloseHealthPopover,
  onRefreshHealth,
  onSelectView,
  onLogout,
}: {
  user: PlatformUser;
  view: ViewId;
  fleetStatus: FleetStatus;
  engineHealth: { gateway: string; redis: string; opa: string; database: string } | null;
  healthLoading: boolean;
  showHealthPopover: boolean;
  onToggleHealthPopover: () => void;
  onCloseHealthPopover: () => void;
  onRefreshHealth: () => void;
  onSelectView: (v: ViewId) => void;
  onLogout: () => void;
}) {
  return (
    <>
      <div className="p-4 border-b border-white/[0.05] flex items-center gap-3">
        <div className="w-8 h-8 rounded-lg bg-accent flex items-center justify-center shadow-[0_0_16px_rgba(92,148,255,0.35)]">
          <Zap className="h-4 w-4 text-white fill-white" />
        </div>
        <div>
          <div className="font-bold text-sm text-white tracking-[0.08em] leading-none">
            REFLEX
          </div>
          <div className="text-[10px] text-ink-secondary mt-0.5">
            AI Governance Control Plane
          </div>
        </div>
      </div>

      <nav className="flex-1 p-2 space-y-3 overflow-y-auto">
        {navGroups.map((group) => {
          const visible = group.items.filter((item) => item.allowedRoles.includes(user.role as any));
          if (visible.length === 0) return null;
          return (
            <div key={group.label || 'home'}>
              {!group.label ? null : (
                <div className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-[0.18em] text-ink-secondary/50">
                  {group.label}
                </div>
              )}
              <div className="space-y-1">
                {visible.map((item) => {
                  const Icon = item.icon;
                  const active = view === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => onSelectView(item.id)}
                      className={cn(
                        'w-full flex items-center gap-3 px-3 py-2 rounded-lg text-[13px] transition-colors text-left cursor-pointer',
                        active
                          ? 'bg-accent/[0.14] text-accent font-semibold'
                          : 'text-ink-secondary hover:text-ink-primary hover:bg-white/[0.05]'
                      )}
                    >
                      <Icon className={cn('w-4 h-4', active ? 'text-accent' : 'text-ink-secondary')} />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>

      {/* User Profile Footer */}
      <div className="p-3 border-t border-white/[0.05] bg-black/20 space-y-2">
        <div className="flex items-center justify-between">
          <div className="min-w-0 flex-1 pr-2">
            <div className="text-xs font-semibold text-ink-primary truncate">
              {user.full_name}
            </div>
            <div className="text-[11px] font-mono text-ink-secondary truncate">
              {user.email}
            </div>
          </div>
          <RoleBadge role={user.role} />
        </div>

        <div className="pt-2 border-t border-white/[0.04] flex items-center justify-between relative">
          <button
            type="button"
            onClick={onToggleHealthPopover}
            className="flex items-center gap-1.5 text-[11px] font-mono text-ink-secondary hover:text-ink-primary transition-colors cursor-pointer"
            title="Inspect engine health (Gateway, DB, Redis, OPA)"
          >
            <span
              className={cn(
                'w-2 h-2 rounded-full',
                fleetStatus === 'healthy' ? 'bg-emerald-500 animate-pulse' : fleetStatus === 'degraded' ? 'bg-amber-400' : 'bg-rose-500'
              )}
            />
            <span className="capitalize">{fleetStatus}</span>
          </button>

          {showHealthPopover && (
            <>
              <div
                className="fixed inset-0 z-40"
                onClick={onCloseHealthPopover}
                aria-hidden="true"
              />
              <div className="absolute bottom-9 left-0 z-50 w-56 rounded-xl border border-white/[0.1] bg-[#0b1018]/95 backdrop-blur-xl p-3 shadow-2xl">
                <div className="flex items-center justify-between pb-2 mb-2 border-b border-white/[0.06]">
                  <span className="text-[11px] font-semibold text-ink-primary">Engine Health</span>
                  <button
                    type="button"
                    onClick={onRefreshHealth}
                    className="text-ink-secondary hover:text-ink-primary cursor-pointer"
                    title="Refresh probes"
                    aria-label="Refresh engine health probes"
                  >
                    <RefreshCw className={cn('h-3 w-3', healthLoading && 'animate-spin')} />
                  </button>
                </div>
                <div className="space-y-1.5 font-mono text-[11px]">
                  {(['gateway', 'database', 'redis', 'opa'] as const).map((svc) => {
                    const status = engineHealth?.[svc];
                    const down = status === 'unreachable';
                    return (
                      <div key={svc} className="flex items-center justify-between">
                        <span className="text-ink-secondary uppercase">{svc}</span>
                        {!status ? (
                          <span className="text-ink-secondary/60">…</span>
                        ) : (
                          <span className={cn('flex items-center gap-1', down ? 'text-signal-stopped' : 'text-signal-healthy')}>
                            {down ? <XCircle className="h-3 w-3" /> : <CheckCircle2 className="h-3 w-3" />}
                            {status}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          <button
            onClick={onLogout}
            className="p-1 rounded text-ink-secondary hover:text-rose-400 hover:bg-rose-500/10 transition-colors flex items-center gap-1 text-[11px] cursor-pointer"
            title="Sign Out"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Logout</span>
          </button>
        </div>
      </div>
    </>
  );
}
