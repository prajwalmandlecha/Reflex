"use client";

import React, { useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Plus,
  Trash2,
  Clock,
  Zap,
  DollarSign,
  Gauge,
} from "lucide-react";
import { ToolLimitConfig, ParamLimit, BankTool } from "@/lib/types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

interface LimitCardProps {
  toolName: string;
  limits: ToolLimitConfig;
  onChange: (updated: ToolLimitConfig) => void;
  onDelete: () => void;
  availableTools?: BankTool[];
  defaultExpanded?: boolean;
}

export function LimitCard({
  toolName,
  limits,
  onChange,
  onDelete,
  availableTools = [],
  defaultExpanded = false,
}: LimitCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);

  // Derive suggested parameter fields from available tool schema if present
  const tool = availableTools.find((t) => t.name === toolName);
  const schemaProps = (tool?.input_schema as any)?.properties || {};
  const schemaFields = Object.keys(schemaProps);

  const rateLimit = limits.rate_limit;
  const timeWindow = limits.time_window;
  const params = limits.params || {};

  // Form helpers
  const handleRateLimitChange = (field: "max_calls" | "window_seconds", val: number) => {
    onChange({
      ...limits,
      rate_limit: {
        max_calls: field === "max_calls" ? val : rateLimit?.max_calls || 0,
        window_seconds: field === "window_seconds" ? val : rateLimit?.window_seconds || 3600,
      },
    });
  };

  const handleTimeWindowChange = (field: "start" | "end", val: string) => {
    onChange({
      ...limits,
      time_window: {
        start: field === "start" ? val : timeWindow?.start || "",
        end: field === "end" ? val : timeWindow?.end || "",
      },
    });
  };

  const handleAddParam = () => {
    const defaultName = schemaFields.find((f) => !params[f]) || "amount_cents";
    onChange({
      ...limits,
      params: {
        ...params,
        [defaultName]: { max: 500, daily_cents: 500000 },
      },
    });
  };

  const handleUpdateParam = (pName: string, patch: Partial<ParamLimit>) => {
    onChange({
      ...limits,
      params: {
        ...params,
        [pName]: { ...(params[pName] || {}), ...patch },
      },
    });
  };

  const handleDeleteParam = (pName: string) => {
    const nextParams = { ...params };
    delete nextParams[pName];
    onChange({ ...limits, params: nextParams });
  };

  // Build summary string for collapsed view
  const formatSummary = () => {
    const parts: string[] = [];
    if (rateLimit && rateLimit.max_calls > 0) {
      const win =
        rateLimit.window_seconds === 3600
          ? "h"
          : rateLimit.window_seconds === 60
          ? "m"
          : `${rateLimit.window_seconds}s`;
      parts.push(`${rateLimit.max_calls} calls/${win}`);
    }
    if (timeWindow && (timeWindow.start || timeWindow.end)) {
      parts.push(`${timeWindow.start || "00:00"}–${timeWindow.end || "24:00"} UTC`);
    }
    const paramEntries = Object.entries(params);
    if (paramEntries.length > 0) {
      for (const [pName, pCfg] of paramEntries) {
        if (pCfg.max != null && pCfg.max > 0) {
          parts.push(`$${pCfg.max} max (${pName})`);
        }
        if (pCfg.daily_cents != null && pCfg.daily_cents > 0) {
          parts.push(`$${(pCfg.daily_cents / 100).toLocaleString()} daily`);
        }
      }
    }
    return parts.length > 0 ? parts.join(" · ") : "No active limits configured";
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
      {/* Collapsed Header */}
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

          <span className="flex items-center gap-1.5 px-2 py-0.5 font-mono text-[11px] font-bold uppercase rounded border bg-amber-950/40 text-amber-300 border-amber-800/40 tracking-wider">
            <Gauge className="h-3 w-3" />
            LIMITS
          </span>

          <span className="font-mono text-xs font-semibold text-white tracking-wide">
            {toolName}
          </span>

          <span className="font-mono text-[11px] text-ink-secondary truncate max-w-md hidden sm:inline">
            {formatSummary()}
          </span>
        </div>

        <div className="flex items-center gap-2">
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

      {/* Expanded Body */}
      {expanded && (
        <div className="border-t border-white/10 bg-black/20 p-4 space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {/* Rate Limit Box */}
            <div className="rounded border border-white/5 bg-white/[0.02] p-3 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-mono font-medium text-white">
                <Zap className="h-3.5 w-3.5 text-accent" />
                Sliding-Window Rate Limit
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label className="font-mono text-[10px] uppercase text-ink-secondary">
                    Max Calls
                  </Label>
                  <Input
                    type="number"
                    value={rateLimit?.max_calls || 0}
                    onChange={(e) =>
                      handleRateLimitChange("max_calls", parseInt(e.target.value) || 0)
                    }
                    placeholder="0 (unlimited)"
                    className="h-7 border-white/10 bg-slate-900 font-mono text-xs text-white mt-1"
                  />
                </div>
                <div>
                  <Label className="font-mono text-[10px] uppercase text-ink-secondary">
                    Window (Sec)
                  </Label>
                  <Input
                    type="number"
                    value={rateLimit?.window_seconds || 3600}
                    onChange={(e) =>
                      handleRateLimitChange(
                        "window_seconds",
                        parseInt(e.target.value) || 3600
                      )
                    }
                    className="h-7 border-white/10 bg-slate-900 font-mono text-xs text-white mt-1"
                  />
                </div>
              </div>
            </div>

            {/* Time Window Box */}
            <div className="rounded border border-white/5 bg-white/[0.02] p-3 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-mono font-medium text-white">
                <Clock className="h-3.5 w-3.5 text-cyan-400" />
                Business Hours (UTC)
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <Label className="font-mono text-[10px] uppercase text-ink-secondary">
                    Start (HH:MM)
                  </Label>
                  <Input
                    type="text"
                    value={timeWindow?.start || ""}
                    onChange={(e) => handleTimeWindowChange("start", e.target.value)}
                    placeholder="09:00"
                    className="h-7 border-white/10 bg-slate-900 font-mono text-xs text-white mt-1"
                  />
                </div>
                <div>
                  <Label className="font-mono text-[10px] uppercase text-ink-secondary">
                    End (HH:MM)
                  </Label>
                  <Input
                    type="text"
                    value={timeWindow?.end || ""}
                    onChange={(e) => handleTimeWindowChange("end", e.target.value)}
                    placeholder="17:00"
                    className="h-7 border-white/10 bg-slate-900 font-mono text-xs text-white mt-1"
                  />
                </div>
              </div>
            </div>
          </div>

          {/* Parameter Limits Section */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-widest text-ink-secondary">
                <DollarSign className="h-3 w-3 text-emerald-400" />
                Parameter Ceilings & Accumulation Spend Caps
              </span>
              <button
                type="button"
                onClick={handleAddParam}
                className="flex items-center gap-1 font-mono text-[10px] uppercase tracking-wider text-accent hover:underline"
              >
                <Plus className="h-3 w-3" /> Add Parameter Cap
              </button>
            </div>

            {Object.keys(params).length === 0 ? (
              <div className="rounded border border-dashed border-white/10 p-3 text-center text-xs text-ink-secondary font-mono">
                No parameter ceilings configured. Calls to {toolName} will have no
                per-call dollar ceiling or accumulation limits.
              </div>
            ) : (
              <div className="space-y-2">
                {Object.entries(params).map(([pName, pCfg]) => (
                  <div
                    key={pName}
                    className="rounded bg-white/[0.02] border border-white/5 p-3 space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs font-semibold text-accent">
                        {pName}
                      </span>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleDeleteParam(pName)}
                        className="h-6 w-6 p-0 text-ink-secondary hover:text-rose-400"
                      >
                        <Trash2 className="h-3 w-3" />
                      </Button>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <div>
                        <Label className="font-mono text-[9px] uppercase text-ink-secondary">
                          Per-Call Max ($)
                        </Label>
                        <Input
                          type="number"
                          value={pCfg.max ?? ""}
                          onChange={(e) =>
                            handleUpdateParam(pName, {
                              max:
                                e.target.value !== ""
                                  ? parseFloat(e.target.value)
                                  : null,
                            })
                          }
                          placeholder="e.g. 500"
                          className="h-7 border-white/10 bg-slate-900 font-mono text-xs text-white mt-1"
                        />
                      </div>
                      <div>
                        <Label className="font-mono text-[9px] uppercase text-ink-secondary">
                          Daily Cap (Cents)
                        </Label>
                        <Input
                          type="number"
                          value={pCfg.daily_cents ?? ""}
                          onChange={(e) =>
                            handleUpdateParam(pName, {
                              daily_cents:
                                e.target.value !== ""
                                  ? parseFloat(e.target.value)
                                  : null,
                            })
                          }
                          placeholder="e.g. 500000 ($5k)"
                          className="h-7 border-white/10 bg-slate-900 font-mono text-xs text-white mt-1"
                        />
                      </div>
                      <div>
                        <Label className="font-mono text-[9px] uppercase text-ink-secondary">
                          Hourly Cap (Cents)
                        </Label>
                        <Input
                          type="number"
                          value={pCfg.hourly_cents ?? ""}
                          onChange={(e) =>
                            handleUpdateParam(pName, {
                              hourly_cents:
                                e.target.value !== ""
                                  ? parseFloat(e.target.value)
                                  : null,
                            })
                          }
                          placeholder="e.g. 100000"
                          className="h-7 border-white/10 bg-slate-900 font-mono text-xs text-white mt-1"
                        />
                      </div>
                      <div>
                        <Label className="font-mono text-[9px] uppercase text-ink-secondary">
                          Monthly Cap (Cents)
                        </Label>
                        <Input
                          type="number"
                          value={pCfg.monthly_cents ?? ""}
                          onChange={(e) =>
                            handleUpdateParam(pName, {
                              monthly_cents:
                                e.target.value !== ""
                                  ? parseFloat(e.target.value)
                                  : null,
                            })
                          }
                          placeholder="e.g. 10000000"
                          className="h-7 border-white/10 bg-slate-900 font-mono text-xs text-white mt-1"
                        />
                      </div>
                    </div>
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
