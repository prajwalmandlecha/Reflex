"use client";

import React, { useState } from "react";
import { Code2, Copy, Check, X, ShieldAlert } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";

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
  scopeTitle = "Guardrail Policy",
}: RegoInspectDrawerProps) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard.writeText(regoSource);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl border-border bg-slate-950 text-white shadow-2xl p-0 overflow-hidden">
        <DialogHeader className="border-b border-white/10 px-5 py-3.5 flex flex-row items-center justify-between space-y-0">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-md bg-accent/10 text-accent border border-accent/20">
              <Code2 className="h-4 w-4" />
            </div>
            <div>
              <DialogTitle className="font-mono text-sm font-semibold tracking-wide text-white">
                Compiled Rego Policy
              </DialogTitle>
              <p className="font-sans text-[11px] text-ink-secondary">
                Auto-generated from {scopeTitle} rules & parameter ceilings. Evaluated by gateway OPA.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={handleCopy}
              className="h-8 border-white/10 bg-white/5 font-mono text-xs text-ink-secondary hover:text-white"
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
          </div>
        </DialogHeader>

        <div className="p-4 bg-black/40">
          <div className="rounded-md border border-white/[0.08] bg-slate-900/90 p-4 font-mono text-xs overflow-auto max-h-[60vh]">
            <pre className="text-emerald-400/90 leading-relaxed select-text whitespace-pre">
              {regoSource || "# No active policy rules compiled."}
            </pre>
          </div>
        </div>

        <div className="border-t border-white/10 bg-white/[0.02] px-5 py-2.5 text-right">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => onOpenChange(false)}
            className="h-8 font-mono text-xs text-ink-secondary hover:text-white"
          >
            Close
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
