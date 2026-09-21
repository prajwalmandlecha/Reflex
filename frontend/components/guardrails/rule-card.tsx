"use client";

import React, { useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Plus,
  Trash2,
  ShieldAlert,
  ShieldCheck,
  Sliders,
} from "lucide-react";
import { GuardrailRuleItem, RuleCondition, BankTool } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

interface RuleCardProps {
  rule: GuardrailRuleItem;
  onChange: (updated: GuardrailRuleItem) => void;
  onDelete: () => void;
  availableTools?: BankTool[];
  defaultExpanded?: boolean;
}

export function RuleCard({
  rule,
  onChange,
  onDelete,
  availableTools = [],
  defaultExpanded = false,
}: RuleCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  // Derive input schema fields for the selected tool
  const selectedTool = availableTools.find((t) => t.name === rule.action);
  const inputSchema = (selectedTool?.input_schema as any) || {};
  const schemaProps = (inputSchema?.properties as Record<string, any>) || {};
  const schemaFields = Object.keys(schemaProps);

  const isDeny = (rule.effect || "deny") === "deny";

  const addCondition = () => {
    const defaultField = schemaFields[0] || "amount_cents";
    onChange({
      ...rule,
      conditions: [
        ...rule.conditions,
        { field: defaultField, operator: "gt", value: 100000 },
      ],
    });
  };

  const updateCondition = (idx: number, patch: Partial<RuleCondition>) => {
    const updatedConds = rule.conditions.map((c, i) =>
      i === idx ? { ...c, ...patch } : c
    );
    onChange({ ...rule, conditions: updatedConds });
  };

  const removeCondition = (idx: number) => {
    onChange({
      ...rule,
      conditions: rule.conditions.filter((_, i) => i !== idx),
    });
  };

  // Helper for one-line summary string
  const formatSummary = () => {
    if (rule.conditions.length === 0) {
      return "Always active (unconditional)";
    }
    const condStrs = rule.conditions.map((c) => {
      const opDisplay =
        (c.operator as string) === "eq" || (c.operator as string) === "=="
          ? "=="
          : (c.operator as string) === "ne" || (c.operator as string) === "!="
          ? "!="
          : c.operator === "gt"
          ? ">"
          : c.operator === "gte"
          ? ">="
          : c.operator === "lt"
          ? "<"
          : c.operator === "lte"
          ? "<="
          : c.operator === "outside_hours"
          ? "outside"
          : c.operator;
      return `${c.field} ${opDisplay} ${c.value ?? ""}`;
    });
    return `IF ${condStrs.join(" AND ")}`;
  };

  return (
    <div
      className={cn(
        "rounded-lg border transition-all duration-200 overflow-hidden",
        expanded
          ? "border-accent/40 bg-slate-900/90 shadow-lg"
          : "border-white/10 bg-slate-950/70 hover:border-white/20"
      )}
    >
      {/* Collapsed / Header View */}
      <div
        onClick={() => setExpanded(!expanded)}
        className="flex cursor-pointer items-center justify-between px-4 py-3 select-none"
      >
        <div className="flex items-center gap-3 overflow-hidden">
          <button
            type="button"
            className="text-ink-secondary hover:text-white"
            onClick={(e) => {
              e.stopPropagation();
              setExpanded(!expanded);
            }}
          >
            {expanded ? (
              <ChevronDown className="h-4 w-4" />
            ) : (
              <ChevronRight className="h-4 w-4" />
            )}
          </button>

          {/* Effect Badge */}
          <span
            className={cn(
              "px-2 py-0.5 font-mono text-[11px] font-bold uppercase rounded border tracking-wider",
              isDeny
                ? "bg-rose-950/60 text-rose-400 border-rose-800/40"
                : "bg-emerald-950/60 text-emerald-400 border-emerald-800/40"
            )}
          >
            {isDeny ? "DENY" : "ALLOW"}
          </span>

          {/* Action / Tool */}
          <span className="font-mono text-xs font-semibold text-white tracking-wide">
            {rule.action === "*" ? "* (All Tools)" : rule.action}
          </span>

          {/* Condition summary */}
          <span className="font-mono text-[11px] text-ink-secondary truncate max-w-md hidden sm:inline">
            {formatSummary()}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {rule.conditions.length > 0 && (
            <span className="rounded bg-white/5 px-2 py-0.5 font-mono text-[10px] text-ink-secondary border border-white/5">
              {rule.conditions.length}{" "}
              {rule.conditions.length === 1 ? "condition" : "conditions"}
            </span>
          )}

          <Button
            variant="ghost"
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              onDelete();
            }}
            className="h-7 w-7 p-0 text-ink-secondary hover:text-rose-400 hover:bg-rose-950/30"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      {/* Expanded View */}
      {expanded && (
        <div className="border-t border-white/10 bg-black/20 p-4 space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div>
              <Label className="font-mono text-[10px] uppercase tracking-widest text-ink-secondary mb-1 block">
                Target Tool Action
              </Label>
              <Select
                value={rule.action}
                onValueChange={(v) => onChange({ ...rule, action: v })}
              >
                <SelectTrigger className="h-8 border-white/10 bg-slate-900 font-mono text-xs text-white">
                  <SelectValue placeholder="Select tool" />
                </SelectTrigger>
                <SelectContent className="border-border bg-slate-900 text-white max-h-[260px]">
                  <SelectItem value="*">* (All Tools)</SelectItem>
                  {availableTools.map((t) => (
                    <SelectItem key={t.name} value={t.name}>
                      <span className="font-mono text-xs">{t.name}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label className="font-mono text-[10px] uppercase tracking-widest text-ink-secondary mb-1 block">
                Enforcement Effect
              </Label>
              <Select
                value={rule.effect || "deny"}
                onValueChange={(v) => onChange({ ...rule, effect: v as any })}
              >
                <SelectTrigger className="h-8 border-white/10 bg-slate-900 font-mono text-xs text-white">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="border-border bg-slate-900 text-white">
                  <SelectItem value="deny">
                    DENY (Block if conditions match)
                  </SelectItem>
                  <SelectItem value="allow">
                    ALLOW (Permit if conditions match)
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div>
              <Label className="font-mono text-[10px] uppercase tracking-widest text-ink-secondary mb-1 block">
                Rule Label / Purpose
              </Label>
              <Input
                value={rule.name || ""}
                onChange={(e) => onChange({ ...rule, name: e.target.value })}
                placeholder="e.g. Block High-Value Transfers"
                className="h-8 border-white/10 bg-slate-900 font-mono text-xs text-white"
              />
            </div>
          </div>

          {/* Conditions Section */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-mono text-[10px] uppercase tracking-widest text-ink-secondary">
                Rule Conditions (AND)
              </span>
              <button
                type="button"
                onClick={addCondition}
                className="flex items-center gap-1 font-mono text-[10px] uppercase tracking-wider text-accent hover:underline"
              >
                <Plus className="h-3 w-3" /> Add Condition
              </button>
            </div>

            {rule.conditions.length === 0 ? (
              <div className="rounded border border-dashed border-white/10 p-3 text-center text-xs text-ink-secondary font-mono">
                No conditions set. This rule unconditionally triggers for{" "}
                {rule.action}.
              </div>
            ) : (
              <div className="space-y-2">
                {rule.conditions.map((cond, cIdx) => (
                  <div
                    key={cIdx}
                    className="flex flex-wrap items-center gap-2 rounded bg-white/[0.02] border border-white/5 p-2"
                  >
                    {/* Field input or selector */}
                    <div className="w-[160px]">
                      {schemaFields.length > 0 ? (
                        <Select
                          value={cond.field}
                          onValueChange={(v) => updateCondition(cIdx, { field: v })}
                        >
                          <SelectTrigger className="h-7 border-white/10 bg-slate-900 font-mono text-xs text-white">
                            <SelectValue placeholder="Field" />
                          </SelectTrigger>
                          <SelectContent className="border-border bg-slate-900 text-white">
                            {schemaFields.map((f) => (
                              <SelectItem key={f} value={f}>
                                <span className="font-mono text-xs">{f}</span>
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      ) : (
                        <Input
                          value={cond.field}
                          onChange={(e) =>
                            updateCondition(cIdx, { field: e.target.value })
                          }
                          placeholder="parameter name"
                          className="h-7 border-white/10 bg-slate-900 font-mono text-xs text-white"
                        />
                      )}
                    </div>

                    {/* Operator */}
                    <div className="w-[150px]">
                      <Select
                        value={cond.operator}
                        onValueChange={(v) =>
                          updateCondition(cIdx, { operator: v as any })
                        }
                      >
                        <SelectTrigger className="h-7 border-white/10 bg-slate-900 font-mono text-xs text-white">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="border-border bg-slate-900 text-white">
                          <SelectItem value="eq">== (Equals)</SelectItem>
                          <SelectItem value="ne">!= (Not Equals)</SelectItem>
                          <SelectItem value="gt">&gt; (Greater Than)</SelectItem>
                          <SelectItem value="gte">&gt;= (Greater or Equal)</SelectItem>
                          <SelectItem value="lt">&lt; (Less Than)</SelectItem>
                          <SelectItem value="lte">&lt;= (Less or Equal)</SelectItem>
                          <SelectItem value="contains">Contains</SelectItem>
                          <SelectItem value="in_list">In List</SelectItem>
                          <SelectItem value="outside_hours">
                            Outside Hours (HH:MM-HH:MM)
                          </SelectItem>
                          <SelectItem value="regex_deny">Regex Deny</SelectItem>
                          <SelectItem value="regex_allow">Regex Allow</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>

                    {/* Value */}
                    <div className="flex-1 min-w-[140px]">
                      <Input
                        value={cond.value ?? ""}
                        onChange={(e) => {
                          const val = e.target.value;
                          const num = Number(val);
                          updateCondition(cIdx, {
                            value: val !== "" && !isNaN(num) ? num : val,
                          });
                        }}
                        placeholder="Value (e.g. 100000, 09:00-17:00)"
                        className="h-7 border-white/10 bg-slate-900 font-mono text-xs text-white"
                      />
                    </div>

                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => removeCondition(cIdx)}
                      className="h-7 w-7 p-0 text-ink-secondary hover:text-rose-400"
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
