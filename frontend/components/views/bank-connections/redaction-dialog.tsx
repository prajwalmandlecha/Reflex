'use client';

import { useEffect, useMemo, useState } from 'react';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import type { BankTool } from '@/lib/types';
import { api } from '@/lib/api';
import { useToast } from '@/hooks/use-toast';
import {
  AlertCircle,
  ChevronDown,
  ChevronRight,
  Loader2,
  Plus,
  ShieldCheck,
  X,
} from 'lucide-react';
import {
  BUILTIN_SENSITIVE_KEYS,
  BUILTIN_SENSITIVE_SET,
  sameKeyList,
} from './constants';

/** One redaction list (request or response) with removable chips, custom field input, and schema picker. */
function RedactionKeyRow({
  label,
  keys,
  schemaOptions,
  placeholder,
  onChange,
  disabled,
}: {
  label: string;
  keys: string[];
  schemaOptions: string[];
  placeholder: string;
  onChange: (next: string[]) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState('');
  const [inputNote, setInputNote] = useState('');

  const availableSchema = schemaOptions.filter(
    (o) => !keys.some((k) => k.toLowerCase() === o.toLowerCase())
  );

  const addKeys = (raw: string) => {
    setInputNote('');
    const parts = raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    if (parts.length === 0) {
      setInputNote('Enter a JSON field name.');
      return;
    }

    const invalid = parts.find((p) => /\s/.test(p));
    if (invalid) {
      setInputNote(
        `"${invalid}" cannot contain spaces — enter the exact JSON property key.`
      );
      return;
    }

    const next = [...keys];
    let addedAny = false;
    const builtinHits: string[] = [];

    for (const part of parts) {
      const exists = next.some((k) => k.toLowerCase() === part.toLowerCase());
      if (!exists) {
        next.push(part);
        addedAny = true;
        if (BUILTIN_SENSITIVE_SET.has(part.toLowerCase())) {
          builtinHits.push(part);
        }
      }
    }

    if (!addedAny) {
      setInputNote('Already in redaction list (matching is case-insensitive).');
      return;
    }

    onChange(next);
    setDraft('');
    if (builtinHits.length > 0) {
      setInputNote(
        `Note: ${builtinHits.join(', ')} ${builtinHits.length === 1 ? 'is' : 'are'} also covered by built-in defaults.`
      );
    }
  };

  return (
    <div className="space-y-2 rounded-lg border border-white/[0.08] bg-white/[0.02] p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="font-sans text-xs font-medium text-ink-primary">
          {label}
        </div>
        <span className="shrink-0 rounded border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 font-mono text-[11px] text-ink-secondary">
          {keys.length} {keys.length === 1 ? 'field' : 'fields'}
        </span>
      </div>

      <div className="flex min-h-[28px] flex-wrap items-center gap-1.5">
        {keys.length === 0 ? (
          <span className="font-sans text-[11px] italic text-ink-secondary/60">
            None configured.
          </span>
        ) : (
          keys.map((k) => {
            const isBuiltin = BUILTIN_SENSITIVE_SET.has(k.toLowerCase());
            return (
              <span
                key={k}
                title={
                  isBuiltin
                    ? 'Also included in built-in gateway defaults'
                    : `Redacted from ${label.toLowerCase()} payloads`
                }
                className="inline-flex items-center gap-1 rounded border border-accent/30 bg-accent/10 px-2 py-0.5 font-mono text-[11px] text-accent"
              >
                {k}
                {!disabled && (
                  <button
                    type="button"
                    onClick={() => {
                      setInputNote('');
                      onChange(keys.filter((x) => x !== k));
                    }}
                    className="cursor-pointer text-accent/70 transition-colors hover:text-ink-primary"
                    aria-label={`Remove ${k} from ${label}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </span>
            );
          })
        )}
      </div>

      {!disabled && (
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          <div className="flex min-w-[200px] flex-1 items-center gap-1.5">
            <Input
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                if (inputNote) setInputNote('');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addKeys(draft);
                }
              }}
              placeholder={placeholder}
              aria-label={`Add ${label.toLowerCase()} field`}
              className="h-8 border-white/[0.08] bg-white/[0.04] font-mono text-xs text-ink-primary placeholder:text-ink-secondary/50"
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => addKeys(draft)}
              disabled={!draft.trim()}
              className="h-8 shrink-0 border-white/[0.08] bg-white/[0.04] px-2.5 font-sans text-xs text-ink-primary hover:border-accent/30 hover:bg-accent/10 hover:text-accent disabled:opacity-40"
            >
              <Plus className="mr-1 h-3.5 w-3.5" />
              Add
            </Button>
          </div>

          {availableSchema.length > 0 && (
            <Select
              value=""
              onValueChange={(v) => {
                if (v) addKeys(v);
              }}
            >
              <SelectTrigger className="h-8 w-auto min-w-[155px] whitespace-nowrap border-white/[0.08] bg-white/[0.04] px-2.5 font-mono text-[11px] text-ink-secondary hover:text-ink-primary">
                <SelectValue placeholder="+ from schema" />
              </SelectTrigger>
              <SelectContent className="border-white/[0.08] bg-slate-900 text-ink-primary">
                {availableSchema.map((o) => (
                  <SelectItem key={o} value={o} className="font-mono text-[11px]">
                    {o}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      )}

      {inputNote && (
        <p className="font-sans text-[11px] text-amber-300">{inputNote}</p>
      )}
    </div>
  );
}

/** Per-tool redaction modal: inspect and configure request/response key scrubbing. */
export function ToolSettingsDialog({
  tool,
  open,
  canUpdate,
  onOpenChange,
  onRefresh,
}: {
  tool: BankTool;
  open: boolean;
  canUpdate: boolean;
  onOpenChange: (open: boolean) => void;
  onRefresh?: () => void;
}) {
  const { toast } = useToast();
  const [reqKeys, setReqKeys] = useState<string[]>([]);
  const [respKeys, setRespKeys] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [showBuiltin, setShowBuiltin] = useState(false);

  const initialReq = useMemo(
    () => tool.redact_request_keys || [],
    [tool.redact_request_keys]
  );
  const initialResp = useMemo(
    () => tool.redact_response_keys || [],
    [tool.redact_response_keys]
  );

  useEffect(() => {
    if (!open) return;
    setReqKeys(initialReq);
    setRespKeys(initialResp);
    setError('');
    setShowBuiltin(false);
  }, [open, initialReq, initialResp]);

  const schemaProps = useMemo(
    () =>
      Object.keys(
        ((tool.input_schema || {}) as Record<string, any>).properties || {}
      ),
    [tool.input_schema]
  );

  const isDirty =
    !sameKeyList(reqKeys, initialReq) || !sameKeyList(respKeys, initialResp);

  const save = async () => {
    if (!canUpdate || !isDirty) return;
    setSaving(true);
    setError('');
    try {
      await api.updateTool(Number(tool.id), {
        redact_request_keys: reqKeys,
        redact_response_keys: respKeys,
      });
      toast({
        title: `Redaction saved for ${tool.name}`,
        description:
          'Applies to the audit log and live event stream within a few seconds.',
      });
      onRefresh?.();
      onOpenChange(false);
    } catch (e: any) {
      setError(e?.message || 'Failed to save redaction rules');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto border-white/[0.08] bg-slate-950 text-ink-primary">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-sans text-sm font-semibold text-ink-primary">
            <ShieldCheck className="h-4 w-4 text-accent" />
            <span>
              Data Redaction — <span className="font-mono">{tool.name}</span>
            </span>
          </DialogTitle>
          <DialogDescription className="font-sans text-xs text-ink-secondary">
            Masks matching keys with{' '}
            <code className="rounded bg-white/[0.06] px-1 py-0.5 font-mono text-[11px] text-ink-primary">
              [REDACTED]
            </code>{' '}
            in logs; live payloads stay untouched.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-1">
          {!canUpdate && (
            <div className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-3 py-2 font-sans text-xs text-ink-secondary">
              Read-only view — editing redaction rules requires{' '}
              <span className="font-mono text-ink-primary">bank:update</span>{' '}
              permission.
            </div>
          )}

          <RedactionKeyRow
            label="Request parameters"
            keys={reqKeys}
            schemaOptions={schemaProps}
            placeholder="e.g. account_id, memo"
            onChange={setReqKeys}
            disabled={saving || !canUpdate}
          />

          <RedactionKeyRow
            label="Response fields"
            keys={respKeys}
            schemaOptions={schemaProps}
            placeholder="e.g. balance, routing_number"
            onChange={setRespKeys}
            disabled={saving || !canUpdate}
          />

          <div className="rounded-lg border border-white/[0.08] bg-white/[0.015] px-3 py-2">
            <button
              type="button"
              onClick={() => setShowBuiltin((prev) => !prev)}
              className="flex w-full cursor-pointer items-center justify-between text-left font-sans text-xs text-ink-secondary hover:text-ink-primary"
            >
              <span className="flex items-center gap-1.5">
                {showBuiltin ? (
                  <ChevronDown className="h-3.5 w-3.5" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" />
                )}
                <span>
                  Built-in defaults ({BUILTIN_SENSITIVE_KEYS.length} keys)
                </span>
              </span>
              <span className="font-mono text-[11px] text-ink-secondary/70">
                {showBuiltin ? 'Hide' : 'Inspect'}
              </span>
            </button>
            {showBuiltin && (
              <div className="mt-2.5 flex flex-wrap gap-1 border-t border-white/[0.06] pt-2.5">
                {BUILTIN_SENSITIVE_KEYS.map((k) => (
                  <span
                    key={k}
                    className="rounded border border-white/[0.08] bg-white/[0.03] px-1.5 py-0.5 font-mono text-[11px] text-ink-secondary"
                  >
                    {k}
                  </span>
                ))}
              </div>
            )}
          </div>

          {error && (
            <div className="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5 font-sans text-xs text-rose-400">
              <AlertCircle className="h-3.5 w-3.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <DialogFooter className="border-t border-white/[0.08] pt-4">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            className="border-white/[0.08] bg-transparent font-sans text-xs text-ink-secondary hover:bg-white/[0.05] hover:text-ink-primary"
          >
            {canUpdate ? 'Cancel' : 'Close'}
          </Button>
          {canUpdate && (
            <Button
              type="button"
              onClick={save}
              disabled={saving || !isDirty}
              className="bg-accent font-sans text-xs font-semibold text-white hover:bg-accent/90 disabled:opacity-45"
            >
              {saving ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  Saving…
                </>
              ) : (
                'Save redaction'
              )}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
