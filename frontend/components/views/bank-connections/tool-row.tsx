'use client';

import { useState } from 'react';
import { cn } from '@/lib/utils';
import { Switch } from '@/components/ui/switch';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import type { BankTool } from '@/lib/types';
import { api } from '@/lib/api';
import { AlertCircle, Shield, ShieldCheck } from 'lucide-react';
import { methodColor } from './constants';
import { ToolSettingsDialog } from './redaction-dialog';

/** Single tool row with clickable redaction indicator and exposure toggle. */
export function ToolRow({
  tool,
  canUpdate,
  onRefresh,
}: {
  tool: BankTool;
  canUpdate: boolean;
  onRefresh?: () => void;
}) {
  const [updating, setUpdating] = useState(false);
  const [error, setError] = useState('');
  const [settingsOpen, setSettingsOpen] = useState(false);

  const reqKeys = tool.redact_request_keys ?? [];
  const respKeys = tool.redact_response_keys ?? [];
  const redactedCount = reqKeys.length + respKeys.length;

  const toggleExposed = async () => {
    if (!canUpdate) return;
    setError('');
    setUpdating(true);
    try {
      await api.updateTool(Number(tool.id), { exposed: !tool.exposed });
      onRefresh?.();
    } catch (err: any) {
      setError(err?.message || 'Failed to update tool');
    } finally {
      setUpdating(false);
    }
  };

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2 rounded border border-white/[0.08] bg-white/[0.02] p-1.5 transition-colors hover:border-white/[0.12]">
        <span
          className={cn(
            'shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold',
            tool.method ? methodColor(tool.method) : methodColor('DEFAULT')
          )}
        >
          {tool.method || 'MCP'}
        </span>
        <span className="shrink-0 font-mono text-xs font-medium text-ink-primary">
          {tool.name}
        </span>
        <span
          className="flex-1 truncate font-sans text-xs text-ink-secondary"
          title={tool.path || tool.description}
        >
          {tool.path || tool.description}
        </span>

        {/* Unified clickable redaction button — inspects & configures req/resp redaction */}
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              aria-label={`Redaction rules for ${tool.name}`}
              className={cn(
                'inline-flex shrink-0 cursor-pointer items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[11px] transition-colors',
                redactedCount > 0
                  ? 'border-accent/30 bg-accent/10 text-accent hover:bg-accent/20'
                  : 'border-white/[0.08] bg-white/[0.03] text-ink-secondary hover:border-white/20 hover:text-ink-primary'
              )}
            >
              {redactedCount > 0 ? (
                <>
                  <ShieldCheck className="h-3 w-3" />
                  <span>{redactedCount} redacted</span>
                </>
              ) : (
                <>
                  <Shield className="h-3 w-3" />
                  <span>Redact</span>
                </>
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent
            side="top"
            className="max-w-[260px] border-white/[0.08] bg-slate-900 font-sans text-[11px] leading-snug text-ink-primary"
          >
            {redactedCount > 0 ? (
              <div className="space-y-1">
                <div className="font-semibold text-accent">
                  Custom redaction active
                </div>
                {reqKeys.length > 0 && (
                  <div className="font-mono text-[11px] text-ink-secondary">
                    Req: {reqKeys.join(', ')}
                  </div>
                )}
                {respKeys.length > 0 && (
                  <div className="font-mono text-[11px] text-ink-secondary">
                    Resp: {respKeys.join(', ')}
                  </div>
                )}
                <div className="text-ink-secondary/80">
                  Click to {canUpdate ? 'edit' : 'inspect'} rules (+ built-in PII defaults).
                </div>
              </div>
            ) : (
              <div>
                {canUpdate
                  ? 'Configure custom request & response field redaction (built-in PII defaults are active).'
                  : 'Inspect redaction rules & built-in PII defaults.'}
              </div>
            )}
          </TooltipContent>
        </Tooltip>

        {/* Expose control — labeled switch: state + affordance are the same widget */}
        <Tooltip>
          <TooltipTrigger asChild>
            <div className="flex shrink-0 items-center gap-1.5">
              <Switch
                checked={tool.exposed}
                onCheckedChange={toggleExposed}
                disabled={updating || !canUpdate}
                aria-label={`Expose ${tool.name} to agents`}
                className="data-[state=checked]:bg-emerald-500 data-[state=unchecked]:bg-white/10"
              />
              <span
                className={cn(
                  'w-12 font-mono text-[11px] font-semibold uppercase tracking-wider',
                  tool.exposed ? 'text-emerald-400' : 'text-ink-secondary/60'
                )}
              >
                {tool.exposed ? 'Live' : 'Hidden'}
              </span>
            </div>
          </TooltipTrigger>
          <TooltipContent
            side="top"
            className="max-w-[220px] border-white/[0.08] bg-slate-900 font-sans text-[11px] leading-snug text-ink-primary"
          >
            {!canUpdate
              ? 'Read-only — requires bank:update permission.'
              : tool.exposed
                ? 'Tool is live — agents can call it. Toggle to hide.'
                : 'Tool is hidden from agents. Toggle to expose.'}
          </TooltipContent>
        </Tooltip>
      </div>
      {error && (
        <div className="flex items-center gap-1.5 px-1.5 font-sans text-[11px] text-signal-stopped">
          <AlertCircle className="h-3 w-3 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      <ToolSettingsDialog
        tool={tool}
        open={settingsOpen}
        canUpdate={canUpdate}
        onOpenChange={setSettingsOpen}
        onRefresh={onRefresh}
      />
    </div>
  );
}
