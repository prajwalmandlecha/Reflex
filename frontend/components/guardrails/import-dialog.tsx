'use client';

import React, { useEffect, useState } from 'react';
import {
  Upload,
  FileCode,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Code2,
} from 'lucide-react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api } from '@/lib/api';
import { GuardrailValidationResult } from '@/lib/types';
import { RegoInspectDrawer } from './rego-inspect-drawer';

interface ImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  scope?: string;
  targetScope?: string;
  targetId?: string;
  onImportSuccess?: () => void;
}

export function ImportDialog({
  open,
  onOpenChange,
  scope,
  targetScope,
  targetId,
  onImportSuccess,
}: ImportDialogProps) {
  const activeScope = targetScope || scope || 'global';
  const [activeTab, setActiveTab] = useState<'paste' | 'file'>('paste');
  const [loadedFileName, setLoadedFileName] = useState('');
  const [jsonText, setJsonText] = useState('');
  const [changeSummary, setChangeSummary] = useState('');
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] =
    useState<GuardrailValidationResult | null>(null);
  const [applying, setApplying] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [showRegoPreview, setShowRegoPreview] = useState(false);

  useEffect(() => {
    if (!open) {
      setActiveTab('paste');
      setLoadedFileName('');
      setJsonText('');
      setChangeSummary('');
      setValidationResult(null);
      setErrorMsg('');
      setShowRegoPreview(false);
    }
  }, [open]);

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const content = (event.target?.result as string) || '';
      setJsonText(content);
      setLoadedFileName(file.name);
      setValidationResult(null);
      setErrorMsg('');
      setActiveTab('paste');
    };
    reader.onerror = () => {
      setErrorMsg(`Could not read file "${file.name}".`);
    };
    reader.readAsText(file);
  };

  const parseJsonManifest = () => {
    try {
      return JSON.parse(jsonText);
    } catch (parseErr: any) {
      throw new Error(`Invalid JSON syntax: ${parseErr.message}`);
    }
  };

  const scopeMismatchWarning = React.useMemo(() => {
    if (!jsonText.trim()) return null;
    try {
      const parsed = JSON.parse(jsonText);
      const mScope = parsed?.metadata?.scope;
      const mTarget = parsed?.metadata?.target_id;
      if (mScope && mScope !== activeScope) {
        return `Manifest metadata.scope is "${mScope}", which differs from this target (${activeScope}${targetId ? ` · ${targetId}` : ''}).`;
      }
      if (activeScope === 'class' && targetId && mTarget && mTarget !== targetId) {
        return `Manifest metadata.target_id is "${mTarget}", which will update "${mTarget}" instead of "${targetId}".`;
      }
    } catch {
      // Ignore until user validates/applies
    }
    return null;
  }, [jsonText, activeScope, targetId]);

  const handleValidate = async () => {
    if (!jsonText.trim()) return;
    setValidating(true);
    setErrorMsg('');
    try {
      const parsed = parseJsonManifest();
      const res = await api.validateGuardrail({ manifest: parsed });
      setValidationResult(res);
    } catch (e: any) {
      setErrorMsg(e?.message || 'Validation request failed');
    } finally {
      setValidating(false);
    }
  };

  const handleApply = async () => {
    if (!jsonText.trim()) return;
    setApplying(true);
    setErrorMsg('');
    try {
      const parsed = parseJsonManifest();
      await api.importGuardrail({
        manifest: parsed,
        change_summary: changeSummary.trim() || `Imported ${activeScope} guardrails config`,
      });
      onOpenChange(false);
      if (onImportSuccess) onImportSuccess();
    } catch (e: any) {
      setErrorMsg(e?.message || 'Failed to apply guardrails import');
    } finally {
      setApplying(false);
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="max-w-2xl gap-0 overflow-hidden border-white/[0.08] bg-[#0b1018] p-0 text-ink-primary shadow-2xl">
          <DialogHeader className="border-b border-white/[0.06] px-6 py-4">
            <div className="flex items-center gap-2.5">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg border border-accent/25 bg-accent/10 text-accent">
                <Upload className="h-3.5 w-3.5" />
              </div>
              <DialogTitle className="font-sans text-base font-semibold tracking-tight text-ink-primary">
                Import Guardrail Manifest (JSON)
              </DialogTitle>
            </div>
            <p className="font-sans text-xs text-ink-secondary">
              Validate and apply a JSON guardrail manifest for{' '}
              <span className="font-mono text-ink-primary">
                {activeScope}
                {targetId ? `:${targetId}` : ''}
              </span>
              . Replacing configuration writes an immutable version snapshot.
            </p>
          </DialogHeader>

          <div className="max-h-[70vh] space-y-4 overflow-y-auto p-6">
            <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as 'paste' | 'file')}>
              <div className="flex items-center justify-between gap-3">
                <TabsList className="h-9 rounded-lg border border-white/[0.07] bg-[#0f1622] p-1">
                  <TabsTrigger
                    value="paste"
                    className="rounded-md px-3 font-sans text-xs font-medium text-ink-secondary data-[state=active]:bg-white/[0.09] data-[state=active]:text-white data-[state=active]:shadow-none"
                  >
                    <FileCode className="mr-1.5 h-3.5 w-3.5" />
                    Paste JSON
                  </TabsTrigger>
                  <TabsTrigger
                    value="file"
                    className="rounded-md px-3 font-sans text-xs font-medium text-ink-secondary data-[state=active]:bg-white/[0.09] data-[state=active]:text-white data-[state=active]:shadow-none"
                  >
                    <Upload className="mr-1.5 h-3.5 w-3.5" />
                    Upload File
                  </TabsTrigger>
                </TabsList>
                {loadedFileName && (
                  <span className="truncate font-mono text-[11px] text-cyan-300">
                    Loaded: {loadedFileName}
                  </span>
                )}
              </div>

              <TabsContent value="paste" className="mt-3">
                <textarea
                  value={jsonText}
                  onChange={(e) => {
                    setJsonText(e.target.value);
                    setValidationResult(null);
                    setErrorMsg('');
                  }}
                  placeholder={`{\n  "schema_version": "1.0",\n  "metadata": {\n    "name": "${targetId ? `${targetId}-guardrail` : 'payments-guardrail'}",\n    "scope": "${activeScope}"${targetId ? `,\n    "target_id": "${targetId}"` : ''}\n  },\n  "permissions": {\n    "allowed_tools": []\n  },\n  "rules": [],\n  "limits": {}\n}`}
                  rows={11}
                  className="w-full rounded-lg border border-white/[0.08] bg-[#0f1622] p-3 font-mono text-xs leading-relaxed text-ink-primary placeholder:text-ink-secondary/45 focus:border-accent focus:outline-none"
                />
              </TabsContent>

              <TabsContent value="file" className="mt-3">
                <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-white/[0.14] bg-white/[0.02] p-8 text-center">
                  <Upload className="mb-2 h-7 w-7 text-ink-secondary" />
                  <p className="font-sans text-xs font-medium text-ink-primary">
                    Choose a <span className="font-mono">.json</span> guardrail manifest file
                  </p>
                  <p className="mt-1 font-sans text-[11px] text-ink-secondary">
                    Its contents will load into the editor so you can review and validate before applying.
                  </p>
                  <input
                    type="file"
                    accept=".json,application/json"
                    onChange={handleFileUpload}
                    className="mt-4 cursor-pointer font-mono text-xs text-ink-secondary file:mr-4 file:cursor-pointer file:rounded-md file:border-0 file:bg-accent file:px-3 file:py-1.5 file:font-sans file:text-xs file:font-semibold file:text-white hover:file:bg-accent/90"
                  />
                </div>
              </TabsContent>
            </Tabs>

            <div>
              <Label htmlFor="import-change-summary" className="mb-1.5 block text-xs font-medium text-ink-secondary">
                Change Summary (Audited)
              </Label>
              <Input
                id="import-change-summary"
                value={changeSummary}
                onChange={(e) => setChangeSummary(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.preventDefault();
                }}
                placeholder="e.g. Synchronized updated payment ceiling constraints from Git"
                className="h-9 border-white/[0.08] bg-[#0f1622] font-sans text-xs text-ink-primary placeholder:text-ink-secondary/50 focus-visible:border-accent"
              />
            </div>

            {scopeMismatchWarning && (
              <div className="flex items-start gap-2 rounded-lg border border-signal-caution/30 bg-signal-caution/10 px-3 py-2.5 text-xs text-amber-300">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-signal-caution" />
                <span>{scopeMismatchWarning}</span>
              </div>
            )}

            {validationResult && (
              <div
                className={`space-y-2 rounded-lg border p-3 text-xs ${
                  validationResult.valid
                    ? 'border-signal-healthy/30 bg-signal-healthy/10 text-emerald-300'
                    : 'border-signal-stopped/30 bg-signal-stopped/10 text-rose-300'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-medium">
                    {validationResult.valid ? (
                      <>
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-signal-healthy" />
                        <span>Manifest Valid — Compiled cleanly to OPA Rego</span>
                      </>
                    ) : (
                      <>
                        <XCircle className="h-4 w-4 shrink-0 text-signal-stopped" />
                        <span>Validation Errors ({validationResult.errors.length})</span>
                      </>
                    )}
                  </div>
                  {validationResult.compiled_rego && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setShowRegoPreview(true)}
                      className="h-7 px-2 font-mono text-[11px] text-cyan-300 hover:bg-white/[0.06] hover:text-white"
                    >
                      <Code2 className="mr-1 h-3.5 w-3.5" />
                      Inspect Rego
                    </Button>
                  )}
                </div>

                {validationResult.errors.length > 0 && (
                  <ul className="list-inside list-disc space-y-1 font-mono text-[11px] text-rose-200">
                    {validationResult.errors.map((err, i) => (
                      <li key={i}>{err}</li>
                    ))}
                  </ul>
                )}

                {validationResult.warnings && validationResult.warnings.length > 0 && (
                  <div className="rounded-md border border-signal-caution/30 bg-signal-caution/10 p-2 text-[11px] text-amber-200">
                    <div className="mb-1 font-semibold text-amber-300">
                      Warnings ({validationResult.warnings.length})
                    </div>
                    <ul className="list-inside list-disc space-y-0.5 font-mono">
                      {validationResult.warnings.map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {errorMsg && (
              <div className="flex items-start gap-2 rounded-lg border border-signal-stopped/30 bg-signal-stopped/10 px-3 py-2.5 text-xs text-rose-300">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-signal-stopped" />
                <span>{errorMsg}</span>
              </div>
            )}

            {!jsonText.trim() && (
              <p className="font-sans text-[11px] text-ink-secondary">
                Paste JSON or upload a <span className="font-mono">.json</span> manifest above to enable validation and import.
              </p>
            )}
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-white/[0.06] bg-[#0d131d] px-6 py-3.5">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleValidate}
              disabled={validating || !jsonText.trim()}
              className="h-9 border-white/[0.08] bg-white/[0.03] font-sans text-xs text-ink-primary hover:bg-white/[0.08] disabled:opacity-40"
            >
              {validating ? 'Validating...' : 'Validate Manifest'}
            </Button>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => onOpenChange(false)}
                className="h-9 border-white/[0.08] bg-transparent font-sans text-xs text-ink-secondary hover:bg-white/[0.05] hover:text-ink-primary"
              >
                Cancel
              </Button>
              <Button
                type="button"
                size="sm"
                onClick={handleApply}
                disabled={applying || !jsonText.trim()}
                className="h-9 bg-accent px-4 font-sans text-xs font-semibold text-white hover:bg-accent/90 disabled:opacity-40"
              >
                {applying ? 'Applying...' : 'Apply & Snapshot'}
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <RegoInspectDrawer
        open={showRegoPreview}
        onOpenChange={setShowRegoPreview}
        regoSource={validationResult?.compiled_rego || ''}
        scopeTitle={`${activeScope}${targetId ? ` (${targetId})` : ''}`}
      />
    </>
  );
}
