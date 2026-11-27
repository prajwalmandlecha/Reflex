'use client';

import { useState, useEffect, useCallback } from 'react';
import { api } from '@/lib/api';
import type {
  AgentInstance,
  AgentClass,
  BankConnection,
  ActivityEvent,
  AuditLogEntry,
  AlertItem,
  FleetStatus,
} from '@/lib/types';
import { EmergencyStopControl } from '@/components/gov/emergency-stop';
import { StatusBadge } from '@/components/gov/status-badge';
import { SidebarNav, navItems, type ViewId } from '@/components/gov/sidebar-nav';
import { GettingStartedModal, ShortcutsModal } from '@/components/gov/shell-modals';
import { Octagon, HelpCircle, Menu, X } from 'lucide-react';

import { useWebSocket } from '@/hooks/useWebSocket';
import { AuthProvider, useAuth } from '@/lib/auth-context';
import { LoginView } from '@/components/views/login';

import { CommandCenterView } from '@/components/views/command-center';
import { AgentsView } from '@/components/views/agents';
import { AgentClassesView } from '@/components/views/agent-classes';
import { BankConnectionsView } from '@/components/views/bank-connections';
import { ActivityView } from '@/components/views/activity';
import { PerformanceView } from '@/components/views/performance';
import { AuditLogView } from '@/components/views/audit-log';
import { UsersView } from '@/components/views/users';
import { FleetCapsView } from '@/components/views/fleet-caps';

export type { ViewId };

export function AppShell() {
  return (
    <AuthProvider>
      <AppShellGate />
    </AuthProvider>
  );
}

function AppShellGate() {
  const { user, loading, logout } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen bg-bg-deep text-ink-primary flex items-center justify-center font-mono text-xs">
        <div className="flex items-center gap-3">
          <span className="w-3 h-3 rounded-full bg-accent animate-ping" />
          <span>Verifying session security credentials...</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return <LoginView />;
  }

  // Only mount WebSockets and polling once the user session is authenticated.
  return <AppShellContent key={user.id} user={user} logout={logout} />;
}

function AppShellContent({
  user,
  logout,
}: {
  user: NonNullable<ReturnType<typeof useAuth>['user']>;
  logout: () => Promise<void>;
}) {
  const [view, setView] = useState<ViewId>(user.role === 'auditor' ? 'audit' : 'command');
  const [instances, setInstances] = useState<AgentInstance[]>([]);
  const [classes, setClasses] = useState<AgentClass[]>([]);
  const [connections, setConnections] = useState<BankConnection[]>([]);
  const [auditEntries, setAuditEntries] = useState<AuditLogEntry[]>([]);
  const [alertItems, setAlertItems] = useState<AlertItem[]>([]);
  const [activityFeed, setActivityFeed] = useState<ActivityEvent[]>([]);
  const [fleetStatus, setFleetStatus] = useState<FleetStatus>('healthy');
  const [callsToday, setCallsToday] = useState(0);
  const [denialsLastHour, setDenialsLastHour] = useState(0);
  const [selectedAgentId, setSelectedAgentId] = useState<string | null>(null);
  const [agentsFilter, setAgentsFilter] = useState<{ classId?: string; status?: string } | null>(null);
  const [initialEditClassId, setInitialEditClassId] = useState<string | null>(null);
  const [showHealthPopover, setShowHealthPopover] = useState(false);
  const [engineHealth, setEngineHealth] = useState<{ gateway: string; redis: string; opa: string; database: string } | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  const [showHelpModal, setShowHelpModal] = useState(false);
  const [isVisible, setIsVisible] = useState(true);
  const [apiError, setApiError] = useState<string | null>(null);
  const [connectionsLoading, setConnectionsLoading] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [viewLoading, setViewLoading] = useState(true);

  const canAccessView = useCallback(
    (target: ViewId) => {
      const item = navItems.find((i) => i.id === target);
      return item ? item.allowedRoles.includes(user.role as any) : false;
    },
    [user.role]
  );

  const refreshEngineHealth = useCallback(() => {
    setHealthLoading(true);
    api.getSystemHealth()
      .then((h) => setEngineHealth(h))
      .catch(() => setEngineHealth({ gateway: 'unreachable', redis: 'unreachable', opa: 'unreachable', database: 'unreachable' }))
      .finally(() => setHealthLoading(false));
  }, []);

  const noteApiError = useCallback((source: string) => (err: unknown) => {
    const msg = err instanceof Error ? err.message : String(err);
    setApiError(`${source}: ${msg}`);
  }, []);

  // Redirect user to an allowed view if current view is restricted for their role
  useEffect(() => {
    const allowed = navItems.filter((item) => item.allowedRoles.includes(user.role as any)).map((i) => i.id);
    if (!allowed.includes(view)) {
      setView(user.role === 'auditor' ? 'audit' : 'command');
    }
  }, [user.role, view]);

  // Pause polling when browser tab is hidden
  useEffect(() => {
    const handler = () => setIsVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', handler);
    return () => document.removeEventListener('visibilitychange', handler);
  }, []);

  const { history: wsAlerts } = useWebSocket<AlertItem>('/ws/alerts');
  const { history: wsActivities, isConnected: wsConnected } = useWebSocket<ActivityEvent>('/ws/activity');
  const { history: wsFleet } = useWebSocket<any>('/ws/fleet');

  useEffect(() => {
    if (wsFleet.length > 0) {
      api.getFleetStatus().then((res) => {
        if (res && res.status) setFleetStatus(res.status);
      }).catch(() => {});
      api.getAgentInstances().then(setInstances).catch(() => {});
    }
  }, [wsFleet]);

  useEffect(() => {
    if (wsAlerts.length > 0) {
      setAlertItems((prev) => {
        const ids = new Set(prev.map((a) => a.id));
        const newItems = wsAlerts.filter((a) => !ids.has(a.id));
        return [...newItems, ...prev];
      });
    }
  }, [wsAlerts]);

  useEffect(() => {
    if (wsActivities.length > 0) {
      setActivityFeed((prev) => {
        const ids = new Set(prev.map((a) => a.id));
        const newItems = wsActivities.filter((a) => !ids.has(a.id));
        return [...newItems, ...prev];
      });
    }
  }, [wsActivities]);

  // Global Keyboard Shortcuts Listener
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeTag = document.activeElement?.tagName.toLowerCase();
      if (activeTag === 'input' || activeTag === 'textarea' || activeTag === 'select') {
        return;
      }

      if (e.key === '?') {
        e.preventDefault();
        setShowShortcutsModal((prev) => !prev);
      } else if (e.key === 'Escape') {
        setSelectedAgentId(null);
        setShowShortcutsModal(false);
        setShowHelpModal(false);
        setShowHealthPopover(false);
      } else if (e.shiftKey && e.key.toUpperCase() === 'C' && canAccessView('command')) {
        e.preventDefault();
        setView('command');
      } else if (e.shiftKey && e.key.toUpperCase() === 'A' && canAccessView('activity')) {
        e.preventDefault();
        setView('activity');
      } else if (e.shiftKey && e.key.toUpperCase() === 'L' && canAccessView('audit')) {
        e.preventDefault();
        setView('audit');
      } else if (e.shiftKey && e.key.toUpperCase() === 'B' && canAccessView('bank')) {
        e.preventDefault();
        setView('bank');
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [canAccessView]);

  const refreshHeader = useCallback(() => {
    api.getFleetStatus().then((res) => {
      if (res && res.status) setFleetStatus(res.status);
    }).catch(() => {});
    api.getAgentInstances().then(setInstances).catch(() => {});
  }, []);

  const fetchForView = useCallback((v: ViewId) => {
    const jobs: Promise<unknown>[] = [];
    switch (v) {
      case 'command':
        api.getAgentClasses().then(setClasses).catch(() => {});
        api.getDashboardActivity().then((act) => {
          if (Array.isArray(act)) setActivityFeed(act);
        }).catch(() => {});
        api.getDashboardSummary().then((sum) => {
          if (sum) {
            setCallsToday(sum.calls_today ?? 0);
            setDenialsLastHour(sum.denials_last_hour ?? 0);
          }
        }).catch(() => {});
        break;
      case 'agents':
      case 'classes':
        jobs.push(api.getAgentClasses().then(setClasses).catch(() => {}));
        jobs.push(api.getAgentInstances().then(setInstances).catch(() => {}));
        break;
      case 'bank':
        if (connections.length === 0) {
          setConnectionsLoading(true);
          api.getBankConnections()
            .then(setConnections)
            .catch(() => {})
            .finally(() => setConnectionsLoading(false));
        }
        break;
      case 'activity':
        if (user.role === 'admin' || user.role === 'operator') {
          jobs.push(api.getDashboardActivity().then((act) => {
            if (Array.isArray(act)) setActivityFeed(act);
          }).catch(() => {}));
        }
        break;
      case 'audit':
        if (user.role === 'admin' || user.role === 'auditor') {
          jobs.push(api.getAuditLog().then(setAuditEntries).catch(() => {}));
        }
        break;
    }
    return Promise.all(jobs);
  }, [user.role, connections.length]);

  const reloadData = useCallback(() => {
    api.getFleetStatus().then((res) => {
      if (res && res.status) setFleetStatus(res.status);
      setApiError(null);
    }).catch(noteApiError('Backend unreachable'));
    api.getAgentInstances().then(setInstances).catch(noteApiError('Failed to load agents'));
    api.getAgentClasses().then(setClasses).catch(noteApiError('Failed to load classes'));
    api.getBankConnections()
      .then(setConnections)
      .catch(noteApiError('Failed to load connections'))
      .finally(() => setConnectionsLoading(false));
    if (user.role === 'admin' || user.role === 'auditor') {
      api.getAuditLog().then(setAuditEntries).catch(noteApiError('Failed to load audit log'));
    }
    if (user.role === 'admin' || user.role === 'operator') {
      api.getDashboardActivity().then((act) => {
        if (Array.isArray(act)) setActivityFeed(act);
      }).catch(noteApiError('Failed to load activity'));
    }
    api.getDashboardSummary().then((sum) => {
      if (sum) {
        setCallsToday(sum.calls_today ?? 0);
        setDenialsLastHour(sum.denials_last_hour ?? 0);
      }
    }).catch(noteApiError('Failed to load summary'));
    api.getSystemHealth()
      .then(setEngineHealth)
      .catch(() => {});
  }, [user.role, noteApiError]);

  useEffect(() => {
    reloadData();
  }, [reloadData]);

  useEffect(() => {
    if (!isVisible) return;
    refreshHeader();
    const timer = setInterval(refreshHeader, 30_000);
    return () => clearInterval(timer);
  }, [isVisible, refreshHeader]);

  useEffect(() => {
    if (!isVisible) return;
    let cancelled = false;
    setViewLoading(true);
    Promise.resolve(fetchForView(view)).finally(() => {
      if (!cancelled) setViewLoading(false);
    });
    const interval = wsConnected ? 60_000 : 10_000;
    const timer = setInterval(() => fetchForView(view), interval);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [view, isVisible, fetchForView, wsConnected]);

  const handleFleetAction = async (action: 'stop' | 'resume') => {
    if (action === 'stop') {
      await api.haltFleet();
    } else {
      await api.resumeFleet();
    }
    reloadData();
  };

  const navigateToAgents = (filter?: { classId?: string; status?: string }) => {
    setAgentsFilter(filter || null);
    setView('agents');
  };

  const navigateToAgentDetail = (agentId: string) => {
    setSelectedAgentId(agentId);
    setView('agents');
  };

  const sidebarNode = (
    <SidebarNav
      user={user}
      view={view}
      fleetStatus={fleetStatus}
      engineHealth={engineHealth}
      healthLoading={healthLoading}
      showHealthPopover={showHealthPopover}
      onToggleHealthPopover={() => {
        const next = !showHealthPopover;
        setShowHealthPopover(next);
        if (next) refreshEngineHealth();
      }}
      onCloseHealthPopover={() => setShowHealthPopover(false)}
      onRefreshHealth={refreshEngineHealth}
      onSelectView={(v) => {
        setView(v);
        setSidebarOpen(false);
      }}
      onLogout={logout}
    />
  );

  return (
    <div className="min-h-screen bg-bg-deep text-ink-primary flex font-sans antialiased">
      {/* Desktop sidebar */}
      <aside className="hidden md:flex w-64 bg-[#0b1018]/90 border-r border-white/[0.05] backdrop-blur-xl flex-col flex-shrink-0">
        {sidebarNode}
      </aside>

      {/* Mobile drawer */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-50 md:hidden">
          <div
            className="absolute inset-0 bg-black/60"
            onClick={() => setSidebarOpen(false)}
          />
          <aside className="absolute inset-y-0 left-0 w-72 max-w-[85vw] bg-[#0b1018]/95 border-r border-white/[0.08] backdrop-blur-xl flex flex-col shadow-2xl">
            <button
              onClick={() => setSidebarOpen(false)}
              className="absolute top-4 right-4 p-1 rounded text-ink-secondary hover:text-ink-primary hover:bg-white/[0.06] transition-colors cursor-pointer"
              aria-label="Close menu"
            >
              <X className="w-5 h-5" />
            </button>
            {sidebarNode}
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Header */}
        <header className="h-14 bg-[#0b1018]/80 border-b border-white/[0.05] backdrop-blur-xl px-4 md:px-6 flex items-center justify-between flex-shrink-0">
          <div className="flex items-center gap-4">
            <button
              onClick={() => setSidebarOpen(true)}
              className="md:hidden p-1.5 rounded-lg text-ink-secondary hover:text-ink-primary hover:bg-white/[0.06] transition-colors cursor-pointer"
              aria-label="Open menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <StatusBadge status={fleetStatus} />
            <div className="hidden sm:block h-4 w-[1px] bg-white/[0.06]" />
            <div className="hidden sm:block text-xs font-mono text-ink-secondary">
              Active Fleet: <span className="text-white font-semibold">{instances.filter(i => i.status === 'active').length}</span> / {instances.length}
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              onClick={() => setShowHelpModal(true)}
              className="px-2 sm:px-2.5 py-1.5 rounded-lg border border-white/[0.06] bg-white/[0.02] text-ink-secondary hover:text-ink-primary hover:bg-white/[0.06] hover:border-white/[0.12] text-xs transition-colors flex items-center gap-1.5 cursor-pointer"
              title="Getting Started Guide"
              aria-label="Help"
            >
              <HelpCircle className="w-3.5 h-3.5 text-accent" />
              <span className="hidden sm:inline">Help</span>
            </button>

            <button
              onClick={() => setShowShortcutsModal(true)}
              className="hidden sm:flex px-2.5 py-1.5 rounded-lg border border-white/[0.06] bg-white/[0.02] text-ink-secondary hover:text-ink-primary hover:bg-white/[0.06] hover:border-white/[0.12] text-xs transition-colors items-center gap-1 cursor-pointer"
              title="Keyboard Shortcuts (?)"
            >
              <span className="text-[11px] text-accent">?</span>
              <span>Shortcuts</span>
            </button>

            {user.role !== 'auditor' && (
              <EmergencyStopControl
                isStopped={fleetStatus === 'stopped'}
                onConfirm={() => handleFleetAction(fleetStatus === 'stopped' ? 'resume' : 'stop')}
              />
            )}
          </div>
        </header>

        {/* Fleet halted banner */}
        {fleetStatus === 'stopped' && (
          <div className="flex items-center justify-between gap-3 border-b border-rose-500/30 bg-rose-500/10 px-6 py-2">
            <div className="flex items-center gap-2 font-mono text-xs text-rose-300">
              <Octagon className="h-3.5 w-3.5 text-rose-400 shrink-0" />
              <span>Fleet halted — all agent tool calls are currently blocked.</span>
            </div>
            {user.role !== 'auditor' && (
              <button
                type="button"
                onClick={() => handleFleetAction('resume')}
                className="rounded border border-emerald-500/40 bg-emerald-500/15 px-3 py-1 font-mono text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/25 transition-colors cursor-pointer"
              >
                Resume Fleet
              </button>
            )}
          </div>
        )}

        {/* API error banner */}
        {apiError && (
          <div className="flex items-center gap-2 border-b border-rose-500/30 bg-rose-500/10 px-6 py-2">
            <span className="inline-block h-2 w-2 rounded-full bg-rose-500 animate-pulse" />
            <span className="font-mono text-[11px] text-rose-300">{apiError}</span>
            <button
              onClick={() => setApiError(null)}
              className="ml-auto font-mono text-[11px] text-rose-400/70 hover:text-rose-300 cursor-pointer"
            >
              dismiss
            </button>
          </div>
        )}

        {/* View Router */}
        <main className="flex-1 overflow-y-auto p-6">
          {view === 'command' && (
            <CommandCenterView
              instances={instances}
              classes={classes}
              alerts={alertItems}
              activityFeed={activityFeed}
              fleetStatus={fleetStatus}
              callsToday={callsToday}
              denialsLastHour={denialsLastHour}
              onAgentClick={navigateToAgentDetail}
              onNavigateAudit={user.role === 'admin' || user.role === 'auditor' ? () => setView('audit') : undefined}
            />
          )}
          {view === 'agents' && (
            <AgentsView
              instances={instances}
              classes={classes}
              activityFeed={activityFeed}
              selectedAgentId={selectedAgentId}
              onSelectAgent={setSelectedAgentId}
              initialFilter={agentsFilter}
              onEditClass={(cid) => {
                setInitialEditClassId(cid);
                setView('classes');
              }}
              onRefresh={reloadData}
            />
          )}
          {view === 'classes' && (
            <AgentClassesView
              classes={classes}
              instances={instances}
              initialEditClassId={initialEditClassId}
              onConsumeInitialEdit={() => setInitialEditClassId(null)}
              onViewInstances={(cid) => navigateToAgents({ classId: cid })}
              onRefresh={reloadData}
            />
          )}
          {view === 'bank' && <BankConnectionsView connections={connections} isLoading={connectionsLoading} onRefresh={reloadData} />}
          {view === 'activity' && (
            <ActivityView
              activityFeed={activityFeed}
              classes={classes}
              loading={viewLoading}
              onNavigate={(v) => setView(v as ViewId)}
            />
          )}
          {view === 'performance' && <PerformanceView loading={viewLoading} />}
          {view === 'audit' && <AuditLogView entries={auditEntries} />}
          {view === 'users' && <UsersView />}
          {view === 'fleetcaps' && <FleetCapsView onRefresh={reloadData} />}
        </main>
      </div>

      <GettingStartedModal
        open={showHelpModal}
        onClose={() => setShowHelpModal(false)}
        userRole={user.role}
        canAccessView={canAccessView}
        onOpenView={setView}
      />

      <ShortcutsModal
        open={showShortcutsModal}
        onClose={() => setShowShortcutsModal(false)}
        canAccessView={canAccessView}
      />
    </div>
  );
}
