"use client";

import React, { useState } from "react";
import {
  Upload,
  FileCode,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  ArrowRight,
  ShieldCheck,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { api } from "@/lib/api";
import { GuardrailValidationResult } from "@/lib/types";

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
  const activeScope = targetScope || scope || "global";
  const [yamlText, setYamlText] = useState("");
  const [changeSummary, setChangeSummary] = useState("");
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] =
    useState<GuardrailValidationResult | null>(null);
  const [applying, setApplying] = useState(false);
  const [errorMsg, setErrorMsg] = useState("");

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (event) => {
      const content = event.target?.result as string;
      setYamlText(content);
      setValidationResult(null);
    };
    reader.readAsText(file);
  };

  const handleValidate = async () => {
    if (!yamlText.trim()) return;
    setValidating(true);
    setErrorMsg("");
    try {
      const res = await api.validateGuardrail({ manifest_yaml: yamlText });
      setValidationResult(res);
    } catch (e: any) {
      setErrorMsg(e?.message || "Validation request failed");
    } finally {
      setValidating(false);
    }
  };

  const handleApply = async () => {
    if (!yamlText.trim()) return;
    setApplying(true);
    setErrorMsg("");
    try {
      await api.importGuardrail({
        manifest_yaml: yamlText,
        change_summary: changeSummary || `Imported ${activeScope} guardrails config`,
      });
      onOpenChange(false);
      if (onImportSuccess) onImportSuccess();
    } catch (e: any) {
      setErrorMsg(e?.message || "Failed to apply guardrails import");
    } finally {
      setApplying(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl border-border bg-slate-950 text-white shadow-2xl p-0 overflow-hidden">
        <DialogHeader className="border-b border-white/10 px-6 py-4">
          <div className="flex items-center gap-2">
            <Upload className="h-5 w-5 text-accent" />
            <DialogTitle className="font-mono text-base font-semibold text-white">
              Import Guardrail Manifest
            </DialogTitle>
          </div>
          <p className="font-sans text-xs text-ink-secondary">
            Apply a YAML or JSON guardrail manifest to {activeScope}{" "}
            {targetId ? `(${targetId})` : ""}.
          </p>
        </DialogHeader>

        <div className="p-6 space-y-4">
          {/* File Upload / Paste Tabs */}
          <Tabs defaultValue="paste">
            <TabsList className="border border-white/10 bg-white/5">
              <TabsTrigger
                value="paste"
                className="font-mono text-xs data-[state=active]:bg-slate-900 data-[state=active]:text-accent"
              >
                <FileCode className="mr-1.5 h-3.5 w-3.5" />
                Paste YAML / JSON
              </TabsTrigger>
              <TabsTrigger
                value="file"
                className="font-mono text-xs data-[state=active]:bg-slate-900 data-[state=active]:text-accent"
              >
                <Upload className="mr-1.5 h-3.5 w-3.5" />
                Upload File
              </TabsTrigger>
            </TabsList>

            <TabsContent value="paste" className="mt-3">
              <textarea
                value={yamlText}
                onChange={(e) => {
                  setYamlText(e.target.value);
                  setValidationResult(null);
                }}
                placeholder={`schema_version: "1.0"\nmetadata:\n  name: "${scope}_guardrail"\n  scope: "${scope}"\npermissions:\n  allowed_tools: []\nrules: []\nlimits: {}`}
                rows={12}
                className="w-full rounded-md border border-white/10 bg-slate-900 p-3 font-mono text-xs text-ink-primary outline-none focus:border-accent"
              />
            </TabsContent>

            <TabsContent value="file" className="mt-3">
              <div className="flex flex-col items-center justify-center rounded-md border border-dashed border-white/20 bg-white/[0.02] p-8 text-center">
                <Upload className="h-8 w-8 text-ink-secondary mb-2" />
                <p className="font-mono text-xs text-white mb-1">
                  Select a .yaml or .json guardrail manifest
                </p>
                <input
                  type="file"
                  accept=".yaml,.yml,.json"
                  onChange={handleFileUpload}
                  className="mt-2 text-xs font-mono text-ink-secondary file:mr-4 file:py-1 file:px-3 file:rounded file:border-0 file:text-xs file:bg-accent file:text-slate-950 file:font-semibold hover:file:bg-accent/80 cursor-pointer"
                />
              </div>
            </TabsContent>
          </Tabs>

          <div>
            <Label className="font-mono text-[10px] uppercase tracking-widest text-ink-secondary block mb-1">
              Change Summary / Reason (Audited)
            </Label>
            <Input
              value={changeSummary}
              onChange={(e) => setChangeSummary(e.target.value)}
              placeholder="e.g. Synchronized updated payment ceiling constraints from Git"
              className="h-8 border-white/10 bg-slate-900 font-mono text-xs text-white"
            />
          </div>

          {/* Validation Result Box */}
          {validationResult && (
            <div
              className={`rounded-md border p-3 font-mono text-xs ${
                validationResult.valid
                  ? "border-emerald-500/30 bg-emerald-950/20 text-emerald-300"
                  : "border-rose-500/30 bg-rose-950/20 text-rose-300"
              }`}
            >
              <div className="flex items-center gap-2 font-semibold">
                {validationResult.valid ? (
                  <>
                    <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    Manifest Valid — Compiled successfully to OPA Rego
                  </>
                ) : (
                  <>
                    <XCircle className="h-4 w-4 text-rose-400" />
                    Validation Errors ({validationResult.errors.length})
                  </>
                )}
              </div>
              {validationResult.errors.length > 0 && (
                <ul className="mt-2 list-disc list-inside space-y-1 text-[11px] text-rose-200">
                  {validationResult.errors.map((err, i) => (
                    <li key={i}>{err}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {errorMsg && (
            <div className="rounded-md border border-rose-500/30 bg-rose-950/20 p-3 font-mono text-xs text-rose-300 flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-rose-400" />
              {errorMsg}
            </div>
          )}
        </div>

        <DialogFooter className="border-t border-white/10 bg-white/[0.02] px-6 py-3 flex items-center justify-between">
          <Button
            variant="outline"
            size="sm"
            onClick={handleValidate}
            disabled={validating || !yamlText.trim()}
            className="border-white/10 bg-white/5 font-mono text-xs text-white hover:bg-white/10"
          >
            {validating ? "Validating..." : "Validate Manifest"}
          </Button>

          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onOpenChange(false)}
              className="font-mono text-xs text-ink-secondary hover:text-white"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              onClick={handleApply}
              disabled={applying || !yamlText.trim()}
              className="bg-accent text-slate-950 hover:bg-accent/90 font-mono text-xs font-semibold"
            >
              {applying ? "Applying..." : "Apply & Create Snapshot"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
