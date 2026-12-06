'use client';

import { useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import type { BankConnection } from '@/lib/types';
import { api } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';
import {
  AlertCircle,
  Check,
  FileUp,
  Link2,
  Loader2,
  Plug,
  Plus,
  Trash2,
} from 'lucide-react';
import { isValidHttpUrl, slugifyName, sourceTypeLabel } from './constants';

type HeaderRow = { key: string; value: string };

function headersRecordToRows(rec?: Record<string, string>): HeaderRow[] {
  if (!rec) return [];
  return Object.entries(rec).map(([key, value]) => ({ key, value }));
}

function rowsToHeadersRecord(rows: HeaderRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const row of rows) {
    const k = row.key.trim();
    if (k) out[k] = row.value.trim();
  }
  return out;
}

function CustomHeadersEditor({
  rows,
  onChange,
}: {
  rows: HeaderRow[];
  onChange: (rows: HeaderRow[]) => void;
}) {
  return (
    <div className="space-y-2 rounded-lg border border-white/[0.08] bg-white/[0.02] p-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <Label className="font-sans text-xs text-ink-secondary">
            Custom Downstream Headers <span className="text-ink-secondary/60">(optional)</span>
          </Label>
          <p className="font-sans text-[11px] text-ink-secondary/75">
            Static headers injected on every downstream request (e.g. <span className="font-mono">X-Sandbox-ID</span>, <span className="font-mono">X-Tenant-ID</span>).
          </p>
        </div>
        <button
          type="button"
          onClick={() => onChange([...rows, { key: '', value: '' }])}
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded border border-accent/30 bg-accent/10 px-2 py-1 font-sans text-[11px] font-medium text-accent transition-colors hover:bg-accent/20"
        >
          <Plus className="h-3 w-3" />
          Add header
        </button>
      </div>

      {rows.length > 0 && (
        <div className="space-y-2 pt-1">
          {rows.map((row, idx) => (
            <div key={idx} className="grid grid-cols-[1fr_1fr_auto] items-center gap-2">
              <Input
                value={row.key}
                onChange={(e) => {
                  const next = [...rows];
                  next[idx] = { ...row, key: e.target.value };
                  onChange(next);
                }}
                placeholder="X-Sandbox-ID"
                className="h-8 border-white/[0.08] bg-white/[0.04] font-mono text-xs text-ink-primary"
              />
              <Input
                value={row.value}
                onChange={(e) => {
                  const next = [...rows];
                  next[idx] = { ...row, value: e.target.value };
                  onChange(next);
                }}
                placeholder="reflex-demo"
                className="h-8 border-white/[0.08] bg-white/[0.04] font-mono text-xs text-ink-primary"
              />
              <button
                type="button"
                onClick={() => onChange(rows.filter((_, i) => i !== idx))}
                title="Remove header"
                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded border border-white/[0.08] bg-white/[0.03] text-ink-secondary transition-colors hover:border-rose-500/30 hover:bg-rose-500/10 hover:text-rose-400"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function RegisterConnectionDialog({
  open,
  onOpenChange,
  onComplete,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onComplete: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto border-white/[0.08] bg-slate-950 text-ink-primary">
        <DialogHeader>
          <DialogTitle className="font-sans text-sm font-semibold text-ink-primary">
            Add Bank Connection / MCP Server
          </DialogTitle>
          <DialogDescription className="font-sans text-xs text-ink-secondary">
            Connect an existing MCP endpoint or virtualize a REST API from an OpenAPI spec.
          </DialogDescription>
        </DialogHeader>
        <RegisterConnectionForm
          onCancel={() => onOpenChange(false)}
          onComplete={onComplete}
        />
      </DialogContent>
    </Dialog>
  );
}

export function EditConnectionDialog({
  conn,
  onClose,
  onComplete,
}: {
  conn: BankConnection | null;
  onClose: () => void;
  onComplete: () => void;
}) {
  return (
    <Dialog open={!!conn} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto border-white/[0.08] bg-slate-950 text-ink-primary">
        <DialogHeader>
          <DialogTitle className="font-sans text-sm font-semibold text-ink-primary">
            Edit Connection —{' '}
            <span className="font-mono">{conn?.name}</span>
          </DialogTitle>
          <DialogDescription className="font-sans text-xs text-ink-secondary">
            Update connection name, endpoint URL, or downstream authentication credentials.
          </DialogDescription>
        </DialogHeader>
        {conn && (
          <EditConnectionForm
            conn={conn}
            onCancel={onClose}
            onComplete={onComplete}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function EditConnectionForm({
  conn,
  onCancel,
  onComplete,
}: {
  conn: BankConnection;
  onCancel: () => void;
  onComplete: () => void;
}) {
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [name, setName] = useState(conn.name);
  const isMcp = conn.sourceType === 'native_mcp';
  const initialUrl = isMcp ? conn.mcpUrl || '' : conn.baseUrl || '';
  const [endpointUrl, setEndpointUrl] = useState(initialUrl);
  const [authType, setAuthType] = useState(conn.authType || 'none');
  const [token, setToken] = useState('');
  const [headerRows, setHeaderRows] = useState<HeaderRow[]>(() =>
    headersRecordToRows(conn.custom_headers)
  );

  const hadAuth = Boolean(conn.authType && conn.authType !== 'none');
  const urlChanged = endpointUrl.trim() !== initialUrl.trim();
  const requiresSecret =
    authType !== 'none' && (!hadAuth || authType !== conn.authType || urlChanged);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const trimmedName = name.trim();
    const trimmedUrl = endpointUrl.trim();
    const trimmedToken = token.trim();

    if (!trimmedName) {
      setError('Connection name cannot be empty.');
      return;
    }
    if ((isMcp || trimmedUrl) && !isValidHttpUrl(trimmedUrl)) {
      setError('Please enter a valid http:// or https:// endpoint URL.');
      return;
    }
    if (requiresSecret && !trimmedToken) {
      setError(
        urlChanged && hadAuth
          ? 'Changing the endpoint URL requires re-entering the downstream secret.'
          : 'Please enter a secret/token for the selected authentication type.'
      );
      return;
    }
    if (authType === 'header' && trimmedToken && !trimmedToken.includes(':')) {
      setError('Custom header must use "Header-Name: value" format.');
      return;
    }

    setLoading(true);
    try {
      await api.updateBankConnection(conn.id, {
        name: trimmedName,
        ...(isMcp
          ? { mcp_url: trimmedUrl }
          : trimmedUrl
            ? { base_url: trimmedUrl }
            : {}),
        credential_type: authType,
        credentials:
          authType !== 'none' && trimmedToken ? trimmedToken : undefined,
        custom_headers: rowsToHeadersRecord(headerRows),
      });
      toast({
        title: `Updated ${trimmedName}`,
        description: 'Connection configuration saved and propagated to gateway.',
      });
      onComplete();
    } catch (err: any) {
      setError(err?.message || 'Failed to update connection');
    } finally {
      setLoading(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-4 pt-1">
      <div className="rounded-lg border border-white/[0.08] bg-white/[0.02] p-3 text-xs text-ink-secondary">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span>
            Type:{' '}
            <span className="font-medium text-ink-primary">
              {sourceTypeLabel[conn.sourceType] ?? conn.sourceType}
            </span>
          </span>
          <span>
            ID: <span className="font-mono text-ink-primary">{conn.id}</span>
          </span>
        </div>
        <p className="mt-1.5 text-[11px] leading-relaxed text-ink-secondary/80">
          Credentials are encrypted at rest and injected by the gateway at call time — agents never see them.
        </p>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 font-sans text-xs text-rose-400">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <Label className="font-sans text-xs text-ink-secondary">
            Connection Name
          </Label>
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="mt-1 border-white/[0.08] bg-white/[0.04] font-sans text-xs text-ink-primary"
            required
          />
        </div>
        <div>
          <Label className="font-sans text-xs text-ink-secondary">
            {isMcp ? 'MCP Server URL' : 'Base REST API URL'}
          </Label>
          <Input
            value={endpointUrl}
            onChange={(e) => setEndpointUrl(e.target.value)}
            placeholder={
              isMcp
                ? 'https://mcp.example.com/mcp'
                : 'https://api.example.com'
            }
            className="mt-1 border-white/[0.08] bg-white/[0.04] font-mono text-xs text-ink-primary"
            required={isMcp}
          />
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <Label className="font-sans text-xs text-ink-secondary">
            Authentication
          </Label>
          <Select value={authType} onValueChange={setAuthType}>
            <SelectTrigger className="mt-1 border-white/[0.08] bg-white/[0.04] font-sans text-xs text-ink-primary">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="border-white/[0.08] bg-slate-900 font-sans text-xs text-ink-primary">
              <SelectItem value="none">None / Public</SelectItem>
              <SelectItem value="bearer">Bearer Token</SelectItem>
              <SelectItem value="api_key">API Key Header</SelectItem>
              <SelectItem value="basic">Basic Auth</SelectItem>
              <SelectItem value="header">Custom Header</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {authType !== 'none' && (
          <div>
            <Label className="font-sans text-xs text-ink-secondary">
              {authType === 'header' ? 'Header (Name: value)' : 'Secret / Token'}
            </Label>
            <Input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder={
                requiresSecret
                  ? authType === 'header'
                    ? 'X-Api-Key: secret'
                    : 'Enter secret or token'
                  : 'Leave blank to keep existing secret'
              }
              className="mt-1 border-white/[0.08] bg-white/[0.04] font-mono text-xs text-ink-primary"
              required={requiresSecret}
            />
          </div>
        )}
      </div>

      <CustomHeadersEditor rows={headerRows} onChange={setHeaderRows} />

      <DialogFooter className="border-t border-white/[0.08] pt-4">
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          className="border-white/[0.08] bg-transparent font-sans text-xs text-ink-secondary hover:bg-white/[0.05] hover:text-ink-primary"
        >
          Cancel
        </Button>
        <Button
          type="submit"
          disabled={loading}
          className="bg-accent font-sans text-xs font-semibold text-white hover:bg-accent/90"
        >
          {loading ? (
            <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
          ) : (
            <Check className="mr-1.5 h-3.5 w-3.5" />
          )}
          Save changes
        </Button>
      </DialogFooter>
    </form>
  );
}

function RegisterConnectionForm({
  onCancel,
  onComplete,
}: {
  onCancel: () => void;
  onComplete: () => void;
}) {
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [sourceType, setSourceType] = useState<'native_mcp' | 'openapi'>('native_mcp');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // Native MCP Form Fields
  const [mcpName, setMcpName] = useState('');
  const [mcpUrl, setMcpUrl] = useState('');
  const [mcpAuthType, setMcpAuthType] = useState('none');
  const [mcpToken, setMcpToken] = useState('');
  const [mcpHeaders, setMcpHeaders] = useState<HeaderRow[]>([]);

  // OpenAPI Form Fields
  const [apiName, setApiName] = useState('');
  const [apiBaseUrl, setApiBaseUrl] = useState('');
  const [apiAuthType, setApiAuthType] = useState('none');
  const [apiToken, setApiToken] = useState('');
  const [apiHeaders, setApiHeaders] = useState<HeaderRow[]>([]);
  const [specInputMode, setSpecInputMode] = useState<'raw' | 'url'>('raw');
  const [specUrl, setSpecUrl] = useState('');
  const [specRaw, setSpecRaw] = useState('');

  const handleNativeMcpSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const trimmedName = mcpName.trim();
    const trimmedUrl = mcpUrl.trim();
    const trimmedToken = mcpToken.trim();
    const connId = slugifyName(trimmedName);

    if (!trimmedName || !connId) {
      setError('Please enter a connection name with alphanumeric characters.');
      return;
    }
    if (!isValidHttpUrl(trimmedUrl)) {
      setError('Please enter a valid http:// or https:// MCP Server URL.');
      return;
    }
    if (mcpAuthType !== 'none' && !trimmedToken) {
      setError('Please provide a secret/token for the selected authentication type.');
      return;
    }
    if (mcpAuthType === 'header' && !trimmedToken.includes(':')) {
      setError('Custom header must use "Header-Name: value" format.');
      return;
    }

    setLoading(true);
    try {
      await api.createBankConnection({
        name: trimmedName,
        source_type: 'native_mcp',
        mcp_url: trimmedUrl,
        credential_type: mcpAuthType,
        credentials: mcpAuthType !== 'none' ? trimmedToken : undefined,
        custom_headers: rowsToHeadersRecord(mcpHeaders),
      } as any);
      toast({
        title: `Connected ${trimmedName}`,
        description: 'Native MCP server registered and probed for tools.',
      });
      onComplete();
    } catch (err: any) {
      setError(err?.message || 'Failed to register native MCP server');
    } finally {
      setLoading(false);
    }
  };

  const handleOpenApiSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');

    const trimmedName = apiName.trim();
    const trimmedBaseUrl = apiBaseUrl.trim();
    const trimmedToken = apiToken.trim();
    const connId = slugifyName(trimmedName);

    if (!trimmedName || !connId) {
      setError('Please enter a service name with alphanumeric characters.');
      return;
    }
    if (trimmedBaseUrl && !isValidHttpUrl(trimmedBaseUrl)) {
      setError('Base REST API URL must be a valid http:// or https:// URL.');
      return;
    }
    if (apiAuthType !== 'none' && !trimmedToken) {
      setError('Please provide a secret/token for the selected authentication type.');
      return;
    }
    if (apiAuthType === 'header' && !trimmedToken.includes(':')) {
      setError('Custom header must use "Header-Name: value" format.');
      return;
    }

    let specText = specRaw;
    if (specInputMode === 'url') {
      const trimmedSpecUrl = specUrl.trim();
      if (!isValidHttpUrl(trimmedSpecUrl)) {
        setError('Please enter a valid http:// or https:// OpenAPI Spec URL.');
        return;
      }
      try {
        setLoading(true);
        const res = await fetch(trimmedSpecUrl);
        if (!res.ok) {
          throw new Error(`HTTP ${res.status} ${res.statusText}`);
        }
        specText = await res.text();
      } catch (err: any) {
        setError(`Failed to fetch spec from URL: ${err?.message || 'Network error'}`);
        setLoading(false);
        return;
      }
    }

    if (!specText.trim()) {
      setError('OpenAPI specification cannot be empty.');
      setLoading(false);
      return;
    }

    setLoading(true);
    try {
      const result = await api.registerOpenAPISpec(
        connId,
        specText,
        trimmedBaseUrl || undefined,
        trimmedName,
        apiAuthType,
        apiAuthType !== 'none' ? trimmedToken : undefined,
        rowsToHeadersRecord(apiHeaders)
      );
      toast({
        title: `Registered ${trimmedName}`,
        description: `Virtualized ${result.tool_count} tool(s) from OpenAPI specification.`,
      });
      onComplete();
    } catch (err: any) {
      setError(err?.message || 'Failed to register OpenAPI spec');
    } finally {
      setLoading(false);
    }
  };

  const handleSpecFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setSpecRaw(text);
      setSpecInputMode('raw');
      setError('');
    } catch {
      setError('Failed to read selected specification file.');
    } finally {
      e.target.value = '';
    }
  };

  return (
    <div className="space-y-4 pt-1">
      <div>
        <Label className="mb-2 block font-sans text-xs text-ink-secondary">
          Connection Type
        </Label>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <button
            type="button"
            onClick={() => {
              setSourceType('native_mcp');
              setError('');
            }}
            className={cn(
              'flex cursor-pointer flex-col items-center gap-1.5 rounded-lg border p-4 transition-colors',
              sourceType === 'native_mcp'
                ? 'border-accent bg-accent/10 font-semibold text-accent'
                : 'border-white/[0.08] bg-white/[0.02] text-ink-secondary hover:border-white/20 hover:text-ink-primary'
            )}
          >
            <Link2 className="h-5 w-5" />
            <span className="font-sans text-xs font-semibold">Native MCP Server</span>
            <span className="text-center font-sans text-[11px] font-normal text-ink-secondary">
              Connect an existing MCP server directly via URL
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setSourceType('openapi');
              setError('');
            }}
            className={cn(
              'flex cursor-pointer flex-col items-center gap-1.5 rounded-lg border p-4 transition-colors',
              sourceType === 'openapi'
                ? 'border-accent bg-accent/10 font-semibold text-accent'
                : 'border-white/[0.08] bg-white/[0.02] text-ink-secondary hover:border-white/20 hover:text-ink-primary'
            )}
          >
            <FileUp className="h-5 w-5" />
            <span className="font-sans text-xs font-semibold">
              Virtualize OpenAPI REST
            </span>
            <span className="text-center font-sans text-[11px] font-normal text-ink-secondary">
              Convert REST endpoints into governed MCP tools
            </span>
          </button>
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 font-sans text-xs text-rose-400">
          <AlertCircle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {sourceType === 'native_mcp' && (
        <form onSubmit={handleNativeMcpSubmit} className="space-y-3 pt-1">
          <div>
            <Label className="font-sans text-xs text-ink-secondary">
              Server Name
            </Label>
            <Input
              value={mcpName}
              onChange={(e) => setMcpName(e.target.value)}
              placeholder="e.g. Bank of Anthos Payments"
              className="mt-1 border-white/[0.08] bg-white/[0.04] font-sans text-xs text-ink-primary"
              required
            />
            <p className="mt-1 font-sans text-[11px] text-ink-secondary">
              Slug ID:{' '}
              <span className="font-mono text-accent">
                {slugifyName(mcpName) || '—'}
              </span>
            </p>
          </div>

          <div>
            <Label className="font-sans text-xs text-ink-secondary">
              Target MCP Server URL
            </Label>
            <Input
              value={mcpUrl}
              onChange={(e) => setMcpUrl(e.target.value)}
              placeholder="https://your-mcp-server.example.com/mcp"
              className="mt-1 border-white/[0.08] bg-white/[0.04] font-mono text-xs text-ink-primary"
              required
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <Label className="font-sans text-xs text-ink-secondary">
                Authentication
              </Label>
              <Select value={mcpAuthType} onValueChange={setMcpAuthType}>
                <SelectTrigger className="mt-1 border-white/[0.08] bg-white/[0.04] font-sans text-xs text-ink-primary">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="border-white/[0.08] bg-slate-900 font-sans text-xs text-ink-primary">
                  <SelectItem value="none">None / Public</SelectItem>
                  <SelectItem value="bearer">Bearer Token</SelectItem>
                  <SelectItem value="api_key">API Key Header</SelectItem>
                  <SelectItem value="basic">Basic Auth</SelectItem>
                  <SelectItem value="header">Custom Header</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {mcpAuthType !== 'none' && (
              <div>
                <Label className="font-sans text-xs text-ink-secondary">
                  {mcpAuthType === 'header'
                    ? 'Header (Name: value)'
                    : 'Secret / Token'}
                </Label>
                <Input
                  type="password"
                  value={mcpToken}
                  onChange={(e) => setMcpToken(e.target.value)}
                  placeholder={
                    mcpAuthType === 'header'
                      ? 'X-Api-Key: secret'
                      : '••••••••••••'
                  }
                  className="mt-1 border-white/[0.08] bg-white/[0.04] font-mono text-xs text-ink-primary"
                  required
                />
              </div>
            )}
          </div>

          <CustomHeadersEditor rows={mcpHeaders} onChange={setMcpHeaders} />

          <DialogFooter className="border-t border-white/[0.08] pt-4">
            <Button
              type="button"
              variant="outline"
              onClick={onCancel}
              className="border-white/[0.08] bg-transparent font-sans text-xs text-ink-secondary hover:bg-white/[0.05] hover:text-ink-primary"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={loading}
              className="bg-accent font-sans text-xs font-semibold text-white hover:bg-accent/90"
            >
              {loading ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <Plug className="mr-1.5 h-4 w-4" />
              )}
              Connect MCP server
            </Button>
          </DialogFooter>
        </form>
      )}

      {sourceType === 'openapi' && (
        <form onSubmit={handleOpenApiSubmit} className="space-y-3 pt-1">
          <div>
            <Label className="font-sans text-xs text-ink-secondary">
              Service Name
            </Label>
            <Input
              value={apiName}
              onChange={(e) => setApiName(e.target.value)}
              placeholder="e.g. Core Banking REST API"
              className="mt-1 border-white/[0.08] bg-white/[0.04] font-sans text-xs text-ink-primary"
              required
            />
            <p className="mt-1 font-sans text-[11px] text-ink-secondary">
              Slug ID:{' '}
              <span className="font-mono text-accent">
                {slugifyName(apiName) || '—'}
              </span>
            </p>
          </div>

          <div>
            <Label className="font-sans text-xs text-ink-secondary">
              Base REST API URL
            </Label>
            <Input
              value={apiBaseUrl}
              onChange={(e) => setApiBaseUrl(e.target.value)}
              placeholder="https://your-api.example.com (optional if using gateway default)"
              className="mt-1 border-white/[0.08] bg-white/[0.04] font-mono text-xs text-ink-primary"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <Label className="font-sans text-xs text-ink-secondary">
                Authentication
              </Label>
              <Select value={apiAuthType} onValueChange={setApiAuthType}>
                <SelectTrigger className="mt-1 border-white/[0.08] bg-white/[0.04] font-sans text-xs text-ink-primary">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="border-white/[0.08] bg-slate-900 font-sans text-xs text-ink-primary">
                  <SelectItem value="none">None / Public</SelectItem>
                  <SelectItem value="bearer">Bearer Token</SelectItem>
                  <SelectItem value="api_key">API Key Header</SelectItem>
                  <SelectItem value="basic">Basic Auth</SelectItem>
                  <SelectItem value="header">Custom Header</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {apiAuthType !== 'none' && (
              <div>
                <Label className="font-sans text-xs text-ink-secondary">
                  {apiAuthType === 'header'
                    ? 'Header (Name: value)'
                    : 'Secret / Token'}
                </Label>
                <Input
                  type="password"
                  value={apiToken}
                  onChange={(e) => setApiToken(e.target.value)}
                  placeholder={
                    apiAuthType === 'header'
                      ? 'X-Api-Key: secret'
                      : '••••••••••••'
                  }
                  className="mt-1 border-white/[0.08] bg-white/[0.04] font-mono text-xs text-ink-primary"
                  required
                />
              </div>
            )}
          </div>

          <CustomHeadersEditor rows={apiHeaders} onChange={setApiHeaders} />

          <div>
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <Label className="font-sans text-xs text-ink-secondary">
                OpenAPI Specification
              </Label>
              <div className="flex items-center gap-1">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,.yaml,.yml"
                  onChange={handleSpecFile}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="cursor-pointer rounded border border-white/[0.08] bg-white/[0.03] px-2 py-0.5 font-sans text-[11px] text-ink-secondary transition-colors hover:border-white/20 hover:text-ink-primary"
                >
                  Upload file
                </button>
                <button
                  type="button"
                  onClick={() => setSpecInputMode('raw')}
                  className={cn(
                    'cursor-pointer rounded px-2 py-0.5 font-sans text-[11px] transition-colors',
                    specInputMode === 'raw'
                      ? 'bg-accent/15 font-medium text-accent'
                      : 'text-ink-secondary hover:text-ink-primary'
                  )}
                >
                  Raw JSON / YAML
                </button>
                <button
                  type="button"
                  onClick={() => setSpecInputMode('url')}
                  className={cn(
                    'cursor-pointer rounded px-2 py-0.5 font-sans text-[11px] transition-colors',
                    specInputMode === 'url'
                      ? 'bg-accent/15 font-medium text-accent'
                      : 'text-ink-secondary hover:text-ink-primary'
                  )}
                >
                  Spec URL
                </button>
              </div>
            </div>

            {specInputMode === 'raw' ? (
              <Textarea
                value={specRaw}
                onChange={(e) => setSpecRaw(e.target.value)}
                placeholder='{"openapi": "3.0.0", "info": {"title": "Bank REST API"}, "paths": {...}}'
                className="h-36 border-white/[0.08] bg-white/[0.04] font-mono text-[11px] leading-relaxed text-ink-primary"
              />
            ) : (
              <Input
                value={specUrl}
                onChange={(e) => setSpecUrl(e.target.value)}
                placeholder="https://api.bank.example/v1/openapi.json"
                className="border-white/[0.08] bg-white/[0.04] font-mono text-xs text-ink-primary"
              />
            )}
          </div>

          <DialogFooter className="border-t border-white/[0.08] pt-4">
            <Button
              type="button"
              variant="outline"
              onClick={onCancel}
              className="border-white/[0.08] bg-transparent font-sans text-xs text-ink-secondary hover:bg-white/[0.05] hover:text-ink-primary"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={loading}
              className="bg-accent font-sans text-xs font-semibold text-white hover:bg-accent/90"
            >
              {loading ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />
              ) : (
                <FileUp className="mr-1.5 h-4 w-4" />
              )}
              Register &amp; virtualize spec
            </Button>
          </DialogFooter>
        </form>
      )}
    </div>
  );
}
