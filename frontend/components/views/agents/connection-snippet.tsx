'use client';

import { useState } from 'react';
import { cn, copyToClipboard } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { renderHighlightedJson } from '@/components/ui/payload-viewer';
import type { AgentInstance, AgentClass } from '@/lib/types';
import { Copy, Check, RefreshCw, Terminal } from 'lucide-react';

export function AgentConnectionSnippet({
  agent,
  cls,
  token,
  onMintToken,
  loadingToken,
  canMint,
}: {
  agent: AgentInstance;
  cls?: AgentClass;
  token?: string;
  onMintToken?: () => Promise<void>;
  loadingToken?: boolean;
  canMint?: boolean;
}) {
  const [activeTab, setActiveTab] = useState<'mcp.json' | 'direct' | 'curl'>('mcp.json');
  const [copied, setCopied] = useState(false);
  const bearer = token || '<YOUR_JWT_TOKEN>';

  const gatewayBase = typeof window !== 'undefined'
    ? (process.env.NEXT_PUBLIC_GATEWAY_URL || `${window.location.protocol}//${window.location.hostname}:8080`)
    : 'http://localhost:8080';
  const baseMcp = gatewayBase.endsWith('/mcp')
    ? gatewayBase
    : `${gatewayBase.replace(/\/+$/, '')}/mcp`;
  const gatewayUrl = `${baseMcp}?agent_id=${encodeURIComponent(agent.id)}`;

  const allowedTools = agent.tool_overrides?.length
    ? agent.tool_overrides
    : cls?.allowedTools || [];
  const sampleTool = allowedTools[0] || 'get_balance';
  const sampleArgs: Record<string, string> = {};

  const serverName = agent.id.replace(/[^a-zA-Z0-9-_]/g, '-');

  // Zero-config MCP snippet (standard OAuth 2.1 PKCE handshake)
  const zeroConfigSnippet = JSON.stringify({
    mcpServers: {
      [serverName]: {
        url: gatewayUrl,
      },
    },
  }, null, 2);

  // Direct Bearer token snippet
  const directTokenSnippet = JSON.stringify({
    mcpServers: {
      [serverName]: {
        url: gatewayUrl,
        headers: {
          Authorization: `Bearer ${bearer}`,
        },
      },
    },
  }, null, 2);

  const curlSnippet = `curl -X POST ${gatewayUrl} \\
  -H "Authorization: Bearer ${bearer}" \\
  -H "Content-Type: application/json" \\
  -H "Accept: application/json, text/event-stream" \\
  -d '${JSON.stringify({
    jsonrpc: '2.0',
    method: 'tools/call',
    params: {
      name: sampleTool,
      arguments: sampleArgs,
    },
    id: 1,
  }, null, 2)}'`;

  const activeSnippet =
    activeTab === 'mcp.json' ? zeroConfigSnippet : activeTab === 'direct' ? directTokenSnippet : curlSnippet;

  const copySnippet = async () => {
    const ok = await copyToClipboard(activeSnippet);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <div className="min-w-0 border border-white/[0.08] bg-white/[0.02] p-3.5 rounded-xl space-y-3 font-mono text-xs">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="text-[11px] text-accent font-semibold flex items-center gap-1.5">
          <Terminal className="h-3.5 w-3.5" /> MCP Server Connection
        </span>
        <div className="flex items-center gap-1 bg-white/[0.04] p-0.5 rounded-lg border border-white/[0.08]">
          {[
            { id: 'mcp.json', label: 'mcp.json (OAuth 2.1)' },
            { id: 'direct', label: 'Static Token' },
            { id: 'curl', label: 'cURL' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id as any)}
              className={cn(
                'px-2.5 py-1 rounded-md text-[11px] font-mono transition-colors cursor-pointer',
                activeTab === tab.id
                  ? 'bg-accent/15 text-accent font-semibold border border-accent/30'
                  : 'text-ink-secondary hover:text-ink-primary'
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      <p className="font-sans text-[11px] text-ink-secondary">
        {activeTab === 'mcp.json'
          ? 'Recommended — uses OAuth 2.1 PKCE so no static secret is stored in your MCP config.'
          : 'Fallback for headless scripts & CI pipelines that cannot complete a browser OAuth login.'}
      </p>

      {activeTab === 'direct' && canMint && onMintToken && (
        <div className="flex items-center justify-between border border-white/[0.08] bg-white/[0.02] px-3 py-2 rounded-lg font-mono">
          <span className="text-[11px] text-ink-secondary">
            {token ? 'Token Generated' : 'Generate Static Token for Headless / CI'}
          </span>
          <Button
            size="sm"
            type="button"
            onClick={onMintToken}
            disabled={loadingToken}
            className="h-6 px-2.5 text-[11px] border border-accent/30 bg-accent/10 text-accent hover:bg-accent/20 cursor-pointer"
          >
            {loadingToken ? <RefreshCw className="h-3 w-3 animate-spin" /> : token ? 'Re-generate Token' : 'Generate Token'}
          </Button>
        </div>
      )}

      <div className="relative min-w-0">
        <pre className="w-full min-h-[140px] max-h-[260px] overflow-x-auto overflow-y-auto bg-bg-deep/80 border border-white/[0.08] p-3 pr-20 rounded-lg text-xs font-mono leading-relaxed select-text whitespace-pre">
          {activeTab === 'mcp.json' || activeTab === 'direct' ? renderHighlightedJson(activeSnippet) : activeSnippet}
        </pre>
        <button
          type="button"
          onClick={copySnippet}
          className="absolute top-2.5 right-2.5 bg-white/10 hover:bg-white/20 text-ink-primary px-2.5 py-1 rounded-md transition-colors text-xs cursor-pointer flex items-center gap-1 border border-white/[0.08] shadow-sm"
          title="Copy Code Snippet"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-signal-healthy" /> : <Copy className="h-3.5 w-3.5" />}
          <span>{copied ? 'Copied!' : 'Copy'}</span>
        </button>
      </div>
    </div>
  );
}
