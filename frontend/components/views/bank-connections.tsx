'use client';

import { useState } from 'react';
import { cn } from '@/lib/utils';
import { Panel } from '@/components/gov/panel';
import { StatusBadge } from '@/components/gov/status-badge';
import { Button } from '@/components/ui/button';
import { TooltipProvider } from '@/components/ui/tooltip';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import type { BankConnection } from '@/lib/types';
import { formatRelative } from '@/lib/format';
import { api } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';
import { useAuth } from '@/lib/auth-context';
import {
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { authTypeLabel, sourceTypeLabel } from './bank-connections/constants';
import {
  EditConnectionDialog,
  RegisterConnectionDialog,
} from './bank-connections/connection-dialogs';
import { ToolRow } from './bank-connections/tool-row';

export function BankConnectionsView({
  connections,
  isLoading = false,
  onRefresh,
}: {
  connections: BankConnection[];
  isLoading?: boolean;
  onRefresh?: () => void;
}) {
  const { hasPermission } = useAuth();
  const { toast } = useToast();
  const canCreate = hasPermission('bank:create');
  const canUpdate = hasPermission('bank:update');
  const canDelete = hasPermission('bank:delete');
  const canProbe = hasPermission('bank:probe');

  const [showWizard, setShowWizard] = useState(false);
  const [editingConn, setEditingConn] = useState<BankConnection | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const handleSync = async (conn: BankConnection) => {
    setSyncingId(conn.id);
    try {
      const updated = await api.syncBankConnection(conn.id);
      toast({
        title: `Synced ${conn.name}`,
        description:
          updated.status === 'connected'
            ? `Status: connected · ${updated.tool_count ?? updated.tools?.length ?? 0} tools discovered.`
            : `Upstream probe returned status "${updated.status}".`,
        variant: updated.status === 'error' ? 'destructive' : 'default',
      });
      onRefresh?.();
    } catch (err: any) {
      toast({
        title: `Sync failed for ${conn.name}`,
        description: err?.message || 'Unable to probe downstream server.',
        variant: 'destructive',
      });
    } finally {
      setSyncingId(null);
    }
  };

  const handleDelete = async (conn: BankConnection) => {
    setDeletingId(conn.id);
    try {
      await api.deleteBankConnection(conn.id);
      toast({
        title: `Removed ${conn.name}`,
        description: 'Connection and its tool registrations have been removed.',
      });
      onRefresh?.();
    } catch (err: any) {
      toast({
        title: `Failed to remove ${conn.name}`,
        description: err?.message || 'Unknown error',
        variant: 'destructive',
      });
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="flex flex-col gap-4 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-ink-primary">
            Bank Connections &amp; MCP Servers
          </h2>
          <p className="font-sans text-xs text-ink-secondary">
            Manage connected financial APIs, exposed tools, and per-tool PII redaction rules.
          </p>
        </div>
        {canCreate && (
          <Button
            onClick={() => setShowWizard(true)}
            className="border border-accent/30 bg-accent/10 font-sans text-xs text-accent hover:bg-accent/20"
          >
            <Plus className="mr-1.5 h-4 w-4" />
            Add connection
          </Button>
        )}
      </div>

      {connections.length > 0 ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {connections.map((conn) => {
            const tools = conn.tools ?? [];
            const exposedCount = tools.filter((t) => t.exposed).length;
            const redactedToolCount = tools.filter(
              (t) =>
                (t.redact_request_keys?.length || 0) +
                  (t.redact_response_keys?.length || 0) >
                0
            ).length;

            return (
              <Panel key={conn.id} className="overflow-hidden">
                <div className="flex items-start justify-between gap-3 border-b border-white/[0.08] p-4">
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded border border-white/[0.08] bg-white/[0.04] text-accent">
                      <Server className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-mono text-sm font-semibold text-ink-primary">
                        {conn.name}
                      </div>
                      <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 font-sans text-xs text-ink-secondary">
                        <span className="whitespace-nowrap rounded border border-white/[0.08] bg-white/[0.04] px-1.5 py-0.5 text-[11px] font-medium text-ink-primary/90">
                          {sourceTypeLabel[conn.sourceType] ?? conn.sourceType}
                        </span>
                        <span className="whitespace-nowrap">
                          {conn.toolCount || tools.length} tools
                        </span>
                        {conn.sourceType === 'native_mcp' && (
                          <>
                            <span className="whitespace-nowrap">
                              {conn.resourceCount || (conn.resources ? conn.resources.length : 0)} resources
                            </span>
                            <span className="whitespace-nowrap">
                              {conn.promptCount || (conn.prompts ? conn.prompts.length : 0)} prompts
                            </span>
                          </>
                        )}
                        {conn.authType && (
                          <span className="whitespace-nowrap">
                            {authTypeLabel[conn.authType] ?? conn.authType} auth
                          </span>
                        )}
                        {conn.custom_headers && Object.keys(conn.custom_headers).length > 0 && (
                          <span
                            className="whitespace-nowrap rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 font-mono text-[11px] text-sky-300"
                            title={Object.entries(conn.custom_headers).map(([k, v]) => `${k}: ${v}`).join('\n')}
                          >
                            +{Object.keys(conn.custom_headers).length} header{Object.keys(conn.custom_headers).length === 1 ? '' : 's'}
                          </span>
                        )}
                        {conn.lastSync && (
                          <span className="whitespace-nowrap text-ink-secondary/80">
                            Synced {formatRelative(conn.lastSync)}
                          </span>
                        )}
                      </div>
                      {conn.mcpUrl && (
                        <div
                          className="mt-1 max-w-sm truncate font-mono text-xs text-ink-secondary/75"
                          title={conn.mcpUrl}
                        >
                          {conn.mcpUrl}
                        </div>
                      )}
                      {conn.baseUrl && !conn.mcpUrl && (
                        <div
                          className="mt-1 max-w-sm truncate font-mono text-xs text-ink-secondary/75"
                          title={conn.baseUrl}
                        >
                          REST: {conn.baseUrl}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {canUpdate && (
                      <button
                        type="button"
                        onClick={() => setEditingConn(conn)}
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded border border-white/[0.08] bg-white/[0.04] text-ink-secondary transition-colors hover:border-accent/30 hover:bg-accent/10 hover:text-accent"
                        aria-label={`Edit ${conn.name}`}
                        title="Edit connection details & credentials"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                    )}
                    {canProbe && (
                      <button
                        type="button"
                        disabled={syncingId === conn.id}
                        onClick={() => handleSync(conn)}
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded border border-white/[0.08] bg-white/[0.04] text-ink-secondary transition-colors hover:border-accent/30 hover:bg-accent/10 hover:text-accent disabled:cursor-not-allowed disabled:opacity-50"
                        aria-label={`Re-sync ${conn.name}`}
                        title="Re-sync server & discover tools"
                      >
                        <RefreshCw
                          className={cn(
                            'h-3.5 w-3.5',
                            syncingId === conn.id && 'animate-spin'
                          )}
                        />
                      </button>
                    )}
                    <StatusBadge status={conn.status} />
                  </div>
                </div>

                {tools.length > 0 ? (
                  <div className="p-3">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div className="font-sans text-xs text-ink-secondary">
                        Tools ({exposedCount} / {tools.length} exposed)
                      </div>
                      {redactedToolCount > 0 && (
                        <span className="inline-flex items-center gap-1 font-sans text-[11px] text-accent">
                          <ShieldCheck className="h-3 w-3" />
                          {redactedToolCount} with custom redaction
                        </span>
                      )}
                    </div>
                    <div className="max-h-52 space-y-1.5 overflow-y-auto pr-1">
                      <TooltipProvider delayDuration={200}>
                        {tools.map((tool) => (
                          <ToolRow
                            key={tool.id}
                            tool={tool}
                            canUpdate={canUpdate}
                            onRefresh={onRefresh}
                          />
                        ))}
                      </TooltipProvider>
                    </div>
                  </div>
                ) : (
                  <div className="p-6 text-center font-sans text-xs text-ink-secondary">
                    {conn.status === 'pending'
                      ? 'Awaiting configuration — complete setup to expose tools.'
                      : conn.status === 'error'
                        ? 'Upstream unreachable — verify the endpoint URL and re-sync.'
                        : 'No tools discovered for this server.'}
                  </div>
                )}

                {conn.sourceType === 'native_mcp' &&
                  (conn.resources?.length ?? 0) > 0 && (
                    <div className="border-t border-white/[0.08] p-3">
                      <div className="mb-2 font-sans text-xs text-ink-secondary">
                        MCP Resources ({conn.resources?.length})
                      </div>
                      <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
                        {conn.resources?.map((res) => (
                          <div
                            key={res.id}
                            className="flex items-center gap-2 rounded border border-white/[0.08] bg-white/[0.02] p-1.5"
                          >
                            <span className="shrink-0 rounded border border-accent/25 bg-accent/10 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-accent">
                              RES
                            </span>
                            <span className="shrink-0 font-mono text-xs font-medium text-ink-primary">
                              {res.name || res.uri}
                            </span>
                            <span
                              className="flex-1 truncate font-mono text-xs text-ink-secondary"
                              title={res.uri}
                            >
                              {res.uri}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                {conn.sourceType === 'native_mcp' &&
                  (conn.prompts?.length ?? 0) > 0 && (
                    <div className="border-t border-white/[0.08] p-3">
                      <div className="mb-2 font-sans text-xs text-ink-secondary">
                        MCP Prompts ({conn.prompts?.length})
                      </div>
                      <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
                        {conn.prompts?.map((pr) => (
                          <div
                            key={pr.id}
                            className="flex items-center gap-2 rounded border border-white/[0.08] bg-white/[0.02] p-1.5"
                          >
                            <span className="shrink-0 rounded border border-white/[0.12] bg-white/[0.06] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-ink-primary">
                              PROMPT
                            </span>
                            <span className="shrink-0 font-mono text-xs font-medium text-ink-primary">
                              {pr.name}
                            </span>
                            <span
                              className="flex-1 truncate font-sans text-xs text-ink-secondary"
                              title={pr.description}
                            >
                              {pr.description}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                {canDelete && (
                  <div className="flex items-center justify-end border-t border-white/[0.08] bg-white/[0.01] p-2">
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button
                          variant="ghost"
                          size="sm"
                          disabled={deletingId === conn.id}
                          className="h-7 cursor-pointer px-2 font-sans text-[11px] text-rose-400 hover:bg-rose-500/10 hover:text-rose-300"
                        >
                          <Trash2 className="mr-1 h-3 w-3" />
                          Remove connection
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent className="border-white/[0.08] bg-slate-950 text-ink-primary">
                        <AlertDialogHeader>
                          <AlertDialogTitle className="font-sans text-sm font-semibold text-rose-400">
                            Remove connection &lsquo;{conn.name}&rsquo;?
                          </AlertDialogTitle>
                          <AlertDialogDescription className="font-sans text-xs text-ink-secondary">
                            This will permanently remove this connection and unregister all associated tools from the gateway proxy.
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel className="border-white/[0.08] bg-transparent font-sans text-xs text-ink-secondary hover:bg-white/[0.05] hover:text-ink-primary">
                            Cancel
                          </AlertDialogCancel>
                          <AlertDialogAction
                            onClick={() => handleDelete(conn)}
                            className="bg-signal-stopped font-sans text-xs font-medium text-white hover:bg-signal-stopped/90"
                          >
                            Remove connection
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                )}
              </Panel>
            );
          })}
        </div>
      ) : isLoading ? (
        <Panel className="p-12 text-center">
          <Loader2 className="mx-auto mb-3 h-8 w-8 animate-spin text-accent/70" />
          <h3 className="font-sans text-sm font-semibold text-ink-primary">
            Loading Bank Connections
          </h3>
          <p className="mx-auto mt-1 max-w-sm font-sans text-xs text-ink-secondary">
            Fetching registered MCP servers and virtualized OpenAPI connections.
          </p>
        </Panel>
      ) : (
        <Panel className="p-12 text-center">
          <Server className="mx-auto mb-3 h-8 w-8 text-ink-secondary/40" />
          <h3 className="font-sans text-sm font-semibold text-ink-primary">
            No Bank Connections Registered
          </h3>
          <p className="mx-auto mt-1 max-w-sm font-sans text-xs text-ink-secondary">
            Connect a native Model Context Protocol (MCP) server or virtualize an OpenAPI REST specification to expose governed tools.
          </p>
          {canCreate && (
            <Button
              onClick={() => setShowWizard(true)}
              className="mt-4 border border-accent/30 bg-accent/10 font-sans text-xs text-accent hover:bg-accent/20"
            >
              <Plus className="mr-1.5 h-4 w-4" />
              Add connection
            </Button>
          )}
        </Panel>
      )}

      <RegisterConnectionDialog
        open={showWizard}
        onOpenChange={setShowWizard}
        onComplete={() => {
          setShowWizard(false);
          onRefresh?.();
        }}
      />

      <EditConnectionDialog
        conn={editingConn}
        onClose={() => setEditingConn(null)}
        onComplete={() => {
          setEditingConn(null);
          onRefresh?.();
        }}
      />
    </div>
  );
}
