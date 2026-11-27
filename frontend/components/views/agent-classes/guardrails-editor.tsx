'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Code2, Download, History, MoreHorizontal, Shield, Upload } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import type { BankTool, VisualRule } from '@/lib/types';
import { LimitsTab } from './limits-tab';
import { RulesTab } from './rules-tab';
import { SummaryTab } from './summary-tab';
import { isRedundantAllowRule } from './utils';

interface GuardrailsEditorProps {
  selectedTools: string[];
  tools: BankTool[];
  constraintsJson: string;
  setConstraintsJson: (s: string) => void;
  rules: VisualRule[];
  setRules: React.Dispatch<React.SetStateAction<VisualRule[]>>;
  canEdit: boolean;
  /** Tool chosen in the left-hand list; the Limits tab only edits that tool. */
  activeTool?: string;
  onActiveToolChange?: (t: string) => void;
  onConstraintErrorChange?: (err: string) => void;
  onOpenHistory?: () => void;
  onExport?: () => void;
  onImport?: () => void;
  onInspectRego?: () => void;
  compilingRego?: boolean;
  className?: string;
}

export function GuardrailsEditor({
  selectedTools,
  tools,
  constraintsJson,
  setConstraintsJson,
  rules,
  setRules,
  canEdit,
  activeTool,
  onActiveToolChange,
  onConstraintErrorChange,
  onOpenHistory,
  onExport,
  onImport,
  onInspectRego,
  compilingRego = false,
  className,
}: GuardrailsEditorProps) {
  const [internalTool, setInternalTool] = useState<string>(selectedTools[0] || '');
  const targetTool = activeTool || internalTool;
  const setTargetTool = useCallback(
    (t: string) => {
      setInternalTool(t);
      onActiveToolChange?.(t);
    },
    [onActiveToolChange]
  );

  useEffect(() => {
    if (selectedTools.length > 0 && !selectedTools.includes(targetTool)) {
      setTargetTool(selectedTools[0]);
    } else if (selectedTools.length === 0 && targetTool) {
      setTargetTool('');
    }
  }, [selectedTools, targetTool, setTargetTool]);

  const parsedObj = useMemo(() => {
    try {
      return JSON.parse(constraintsJson) || {};
    } catch {
      return {};
    }
  }, [constraintsJson]);

  const activeRuleCount = useMemo(
    () => rules.filter((r) => !isRedundantAllowRule(r)).length,
    [rules]
  );

  return (
    <div className="space-y-4 rounded-xl border border-white/[0.07] bg-white/[0.015] p-4">
      <div className="flex items-center justify-between gap-2 border-b border-white/[0.06] pb-3">
        <div className="flex items-center gap-2">
          <Shield className="h-4 w-4 shrink-0 text-accent" />
          <span className="font-sans text-sm font-semibold text-ink-primary">
            Guardrails
          </span>
        </div>
        {(onOpenHistory || onExport || onImport || onInspectRego) && (
          <div className="flex items-center gap-1">
            {onInspectRego && (
              <button
                type="button"
                disabled={compilingRego}
                onClick={onInspectRego}
                className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-ink-secondary transition-colors hover:bg-white/[0.06] hover:text-white disabled:opacity-50"
              >
                <Code2 className="h-3.5 w-3.5 text-cyan-300" />
                {compilingRego ? 'Compiling...' : 'Rego'}
              </button>
            )}
            {onOpenHistory && (
              <button
                type="button"
                onClick={onOpenHistory}
                className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs text-ink-secondary transition-colors hover:bg-white/[0.06] hover:text-white"
              >
                <History className="h-3.5 w-3.5" />
                History
              </button>
            )}
            {(onExport || onImport) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="More guardrail actions"
                    className="rounded-md p-1.5 text-ink-secondary transition-colors hover:bg-white/[0.06] hover:text-white"
                  >
                    <MoreHorizontal className="h-4 w-4" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="border-white/[0.08] bg-[#0f1622] text-ink-primary"
                >
                  {onExport && (
                    <DropdownMenuItem onClick={onExport} className="cursor-pointer text-xs">
                      <Download className="mr-2 h-3.5 w-3.5" />
                      Export JSON
                    </DropdownMenuItem>
                  )}
                  {onImport && (
                    <DropdownMenuItem onClick={onImport} className="cursor-pointer text-xs">
                      <Upload className="mr-2 h-3.5 w-3.5" />
                      Import JSON
                    </DropdownMenuItem>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        )}
      </div>

      <Tabs defaultValue="limits" className="w-full">
        <TabsList className="grid h-9 w-full grid-cols-3 rounded-lg bg-[#0f1622] p-1 font-sans text-xs">
          <TabsTrigger
            value="limits"
            className="rounded-md text-xs font-medium text-ink-secondary focus-visible:ring-0 data-[state=active]:bg-white/[0.09] data-[state=active]:text-white data-[state=active]:shadow-none"
          >
            Limits
          </TabsTrigger>
          <TabsTrigger
            value="rules"
            className="rounded-md text-xs font-medium text-ink-secondary focus-visible:ring-0 data-[state=active]:bg-white/[0.09] data-[state=active]:text-white data-[state=active]:shadow-none"
          >
            Rules {activeRuleCount > 0 && `(${activeRuleCount})`}
          </TabsTrigger>
          <TabsTrigger
            value="summary"
            className="rounded-md text-xs font-medium text-ink-secondary focus-visible:ring-0 data-[state=active]:bg-white/[0.09] data-[state=active]:text-white data-[state=active]:shadow-none"
          >
            Summary
          </TabsTrigger>
        </TabsList>

        <TabsContent value="limits" className="pt-3">
          <LimitsTab
            canEdit={canEdit}
            selectedTools={selectedTools}
            tools={tools}
            targetTool={targetTool}
            onTargetToolChange={setTargetTool}
            parsedObj={parsedObj}
            setConstraintsJson={setConstraintsJson}
            onConstraintErrorChange={onConstraintErrorChange}
          />
        </TabsContent>

        <TabsContent value="rules" className="pt-3">
          <RulesTab
            canEdit={canEdit}
            selectedTools={selectedTools}
            tools={tools}
            rules={rules}
            setRules={setRules}
          />
        </TabsContent>

        <TabsContent value="summary" className="pt-3">
          <SummaryTab
            className={className}
            selectedTools={selectedTools}
            parsedObj={parsedObj}
            rules={rules}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}
