'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Code2, Copy, Check } from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';

interface RegoInspectDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  regoSource: string;
  scopeTitle?: string;
}

export function RegoInspectDrawer({
  open,
  onOpenChange,
  regoSource,
  scopeTitle = 'Guardrail Policy',
}: RegoInspectDrawerProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = async () => {
    if (!regoSource) return;
    try {
      await navigator.clipboard?.writeText(regoSource);
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API unavailable in non-secure context
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl gap-0 overflow-hidden border-white/[0.08] bg-[#0b1018] p-0 text-ink-primary shadow-2xl">
        <DialogHeader className="flex flex-row items-center justify-between space-y-0 border-b border-white/[0.06] px-6 py-4 pr-12">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-accent/25 bg-accent/10 text-accent">
              <Code2 className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <DialogTitle className="font-sans text-sm font-semibold tracking-tight text-ink-primary">
                Compiled Rego Policy
              </DialogTitle>
              <p className="mt-0.5 truncate font-sans text-xs text-ink-secondary">
                Auto-generated from {scopeTitle} rules and parameter ceilings. Evaluated by gateway OPA.
              </p>
            </div>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!regoSource}
            onClick={handleCopy}
            className="h-8 shrink-0 border-white/[0.08] bg-white/[0.03] font-mono text-xs text-ink-secondary hover:bg-white/[0.07] hover:text-ink-primary"
          >
            {copied ? (
              <>
                <Check className="mr-1.5 h-3.5 w-3.5 text-signal-healthy" />
                Copied
              </>
            ) : (
              <>
                <Copy className="mr-1.5 h-3.5 w-3.5" />
                Copy Rego
              </>
            )}
          </Button>
        </DialogHeader>

        <div className="p-5">
          <div className="max-h-[60vh] overflow-auto rounded-xl border border-white/[0.08] bg-[#0f1622] p-4 font-mono text-xs">
            {regoSource ? (
              <pre className="whitespace-pre leading-relaxed text-emerald-300/90 select-text">
                {regoSource}
              </pre>
            ) : (
              <p className="py-6 text-center font-sans text-xs text-ink-secondary">
                No active policy rules or per-call parameter ceilings compiled yet.
              </p>
            )}
          </div>
        </div>

        <div className="flex items-center justify-end border-t border-white/[0.06] bg-[#0d131d] px-6 py-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => onOpenChange(false)}
            className="h-8 border-white/[0.08] bg-transparent font-sans text-xs text-ink-secondary hover:bg-white/[0.05] hover:text-ink-primary"
          >
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
