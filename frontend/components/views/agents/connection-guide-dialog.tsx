'use client';

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { AgentConnectionSnippet } from '@/components/views/agents/connection-snippet';
import { Terminal } from 'lucide-react';

export function AgentConnectionGuideModal({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-5xl border-white/[0.08] bg-[rgba(14,20,28,0.94)] backdrop-blur-xl text-ink-primary">
        <DialogHeader>
          <DialogTitle className="font-mono text-sm text-ink-primary flex items-center gap-2">
            <Terminal className="h-4 w-4 text-accent" />
            Agent Connection &amp; Governance Gateway Guide
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 font-mono text-xs pt-2">
          <div className="border border-accent/25 bg-accent/5 p-3.5 rounded-xl space-y-1.5 font-sans text-xs text-ink-secondary">
            <p className="font-semibold font-mono text-accent text-[11px]">
              How Agent Governance Works:
            </p>
            <p>
              Agents (LangChain, AutoGen, CrewAI, or custom scripts) do NOT connect directly to bank APIs or downstream tools.
              Instead, agents route all tool execution requests through the <strong className="text-ink-primary">Reflex gateway</strong>.
            </p>
            <p>
              Every call is authenticated via OAuth 2.1 PKCE (or a static JWT bearer token for headless scripts), checked against your policies, parameter caps, and tool constraints before forwarding.
            </p>
          </div>

          <div className="space-y-2">
            <span className="text-[11px] text-accent font-semibold">
              Complete 3-Step Setup Flow:
            </span>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-center">
              <div className="border border-white/[0.08] bg-white/[0.02] p-3.5 rounded-xl">
                <div className="text-accent font-bold text-xs mb-1 font-mono">1. Bank Connections</div>
                <div className="text-[11px] text-ink-secondary font-sans">Connect native MCP servers or virtualize OpenAPI REST services.</div>
              </div>
              <div className="border border-white/[0.08] bg-white/[0.02] p-3.5 rounded-xl">
                <div className="text-accent font-bold text-xs mb-1 font-mono">2. Classes &amp; Guardrails</div>
                <div className="text-[11px] text-ink-secondary font-sans">Set allowed tools, parameter limits, and condition rules in Agent Classes (or globally in Fleet Defaults).</div>
              </div>
              <div className="border border-white/[0.08] bg-white/[0.02] p-3.5 rounded-xl">
                <div className="text-accent font-bold text-xs mb-1 font-mono">3. Register &amp; Connect</div>
                <div className="text-[11px] text-ink-secondary font-sans">Register an agent instance and connect via mcp.json (OAuth 2.1 PKCE) or a static JWT bearer token.</div>
              </div>
            </div>
          </div>

          <AgentConnectionSnippet
            agent={{
              id: 'custom-agent-alpha',
              classId: 'your-class-id',
              status: 'active',
              lastAction: 'Idle',
              lastSeen: 'Just now',
            }}
          />

          <div className="flex justify-end pt-2">
            <Button onClick={() => onOpenChange(false)} className="border border-accent/35 bg-accent/15 text-accent hover:bg-accent/25 font-mono text-xs font-semibold px-5 h-8 cursor-pointer">
              Got it
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
