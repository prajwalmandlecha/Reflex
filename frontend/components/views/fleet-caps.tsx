'use client';

import { useEffect, useMemo, useState } from 'react';
import { Panel } from '@/components/gov/panel';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth-context';
import type { BankTool, FleetCap, FleetCaps, FleetRateLimits, VisualRule, RuleCondition } from '@/lib/types';
import { Globe, Plus, Trash2, Save, Loader2, AlertCircle, CheckCircle2, Gauge, Shield } from 'lucide-react';

const WINDOWS: { value: FleetCap['window']; label: string }[] = [
  { value: 'daily', label: 'Daily' },
  { value: 'hourly', label: 'Hourly' },
  { value: 'monthly', label: 'Monthly' },
];

const CONDITION_OPERATORS: { value: RuleCondition['operator']; label: string }[] = [
  { value: 'eq', label: '= (equals)' },
  { value: 'ne', label: '!= (not equals)' },
  { value: 'gt', label: '> (greater than)' },
  { value: 'gte', label: '>= (greater or equal)' },
  { value: 'lt', label: '< (less than)' },
  { value: 'lte', label: '<= (less or equal)' },
  { value: 'in', label: 'in (one of list)' },
  { value: 'contains', label: 'contains (substring)' },
  { value: 'regex_deny', label: 'regex_deny (match deny)' },
  { value: 'regex_allow', label: 'regex_allow (match allow)' },
  { value: 'in_list', label: 'in_list (predefined list)' },
  { value: 'outside_hours', label: 'outside_hours (e.g. 09:00-17:00)' },
  { value: 'outside_business_hours', label: 'outside_business_hours' },
];

function isCurrencyParam(param: string): boolean {
  const p = param.toLowerCase();
  return /amount|price|limit|cost|fee|balance|cents/.test(p);
}

export function FleetCapsView({ onRefresh }: { onRefresh?: () => void }) {
  const { hasPermission } = useAuth();
  const canEdit = hasPermission('settings:update');

  const [tools, setTools] = useState<BankTool[]>([]);
  const [caps, setCaps] = useState<FleetCaps>({});
  const [rateLimits, setRateLimits] = useState<FleetRateLimits>({});
  const [fleetRules, setFleetRules] = useState<VisualRule[]>([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>('');
  const [saved, setSaved] = useState(false);
  const [isDirty, setIsDirty] = useState(false);

  // Draft row state for the "add cap" form.
  const [draftTool, setDraftTool] = useState('');
  const [draftParam, setDraftParam] = useState('');
  const [draftWindow, setDraftWindow] = useState<FleetCap['window']>('daily');
  const [draftLimit, setDraftLimit] = useState('');
  const [capError, setCapError] = useState('');

  // Draft row state for the "add rate limit" form.
  const [rlTool, setRlTool] = useState('');
  const [rlMaxCalls, setRlMaxCalls] = useState('');
  const [rlWindowSec, setRlWindowSec] = useState('');
  const [rlError, setRlError] = useState('');

  // Draft state for fleet rule builder
  const [ruleTool, setRuleTool] = useState('*');
  const [ruleLabel, setRuleLabel] = useState('');
  const [ruleEffect, setRuleEffect] = useState<'deny' | 'allow'>('deny');
  const [ruleField, setRuleField] = useState('');
  const [customRuleField, setCustomRuleField] = useState(false);
  const [ruleOp, setRuleOp] = useState<RuleCondition['operator']>('gt');
  const [ruleVal, setRuleVal] = useState('');
  const [ruleError, setRuleError] = useState('');

  useEffect(() => {
    let cancelled = false;
    Promise.all([api.getAllTools(), api.getFleetCaps()])
      .then(([toolList, capsRes]) => {
        if (cancelled) return;
        setTools(toolList);
        setCaps(capsRes.caps || {});
        setRateLimits(capsRes.rate_limits || {});
        setFleetRules(capsRes.fleet_rules || []);
        if (toolList.length > 0) {
          setDraftTool(toolList[0].name);
          setRlTool(toolList[0].name);
        }
      })
      .catch((err: any) => {
        if (!cancelled) setError(err?.message || 'Failed to load fleet caps');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const draftToolMeta = useMemo(
    () => tools.find((t) => t.name === draftTool),
    [tools, draftTool]
  );
  const numericParams = useMemo(() => {
    const schema = (draftToolMeta?.input_schema || {}) as Record<string, any>;
    const props = (schema.properties || {}) as Record<string, any>;
    return Object.entries(props)
      .filter(([, def]) => {
        const type = (def && (def as any).type) || '';
        return type === 'number' || type === 'integer';
      })
      .map(([name]) => name);
  }, [draftToolMeta]);

  useEffect(() => {
    if (draftParam && !numericParams.includes(draftParam)) setDraftParam('');
  }, [numericParams, draftParam]);

  const ruleToolMeta = useMemo(
    () => (ruleTool === '*' ? null : tools.find((t) => t.name === ruleTool)),
    [tools, ruleTool]
  );
  const ruleToolProps = useMemo(() => {
    if (ruleTool === '*') {
      const allProps = new Set<string>();
      for (const t of tools) {
        const schema = (t.input_schema || {}) as Record<string, any>;
        for (const k of Object.keys(schema.properties || {})) {
          allProps.add(k);
        }
      }
      return Array.from(allProps).sort();
    }
    if (!ruleToolMeta?.input_schema) return [];
    const schema = ruleToolMeta.input_schema as Record<string, any>;
    return Object.keys(schema.properties || {});
  }, [tools, ruleTool, ruleToolMeta]);

  const isTimeCondition = ruleOp === 'outside_hours' || ruleOp === 'outside_business_hours';

  const handleAdd = () => {
    setCapError('');
    if (!draftTool || !draftParam || !draftLimit.trim()) {
      setCapError('Select a tool, parameter, and enter a positive limit.');
      return;
    }
    const isCentsParam = draftParam.endsWith('_cents');
    const isCurrency = isCurrencyParam(draftParam);
    const multiplier = isCentsParam ? 1 : isCurrency ? 100 : 1;
    const parsed = parseFloat(draftLimit);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setCapError('Cap limit must be greater than 0.');
      return;
    }
    const cents = Math.round(parsed * multiplier);
    if (cents <= 0) {
      setCapError('Cap limit is too small.');
      return;
    }

    const next: FleetCaps = { ...caps };
    const existing = (next[draftTool] || []).filter(
      (c) => !(c.param === draftParam && c.window === draftWindow)
    );
    existing.push({ param: draftParam, window: draftWindow, limit_cents: cents });
    next[draftTool] = existing;
    setCaps(next);
    setDraftLimit('');
    setSaved(false);
    setIsDirty(true);
  };

  const handleRemove = (tool: string, param: string, window: FleetCap['window']) => {
    const next: FleetCaps = { ...caps };
    const remaining = (next[tool] || []).filter(
      (c) => !(c.param === param && c.window === window)
    );
    if (remaining.length > 0) next[tool] = remaining;
    else delete next[tool];
    setCaps(next);
    setSaved(false);
    setIsDirty(true);
  };

  const handleAddRateLimit = () => {
    setRlError('');
    if (!rlTool || !rlMaxCalls.trim() || !rlWindowSec.trim()) {
      setRlError('Select a tool and enter positive max calls and window seconds.');
      return;
    }
    const maxCalls = Math.round(parseFloat(rlMaxCalls) || 0);
    const windowSec = Math.round(parseFloat(rlWindowSec) || 0);
    if (maxCalls <= 0 || windowSec <= 0) {
      setRlError('Max calls and window seconds must both be at least 1.');
      return;
    }

    const next: FleetRateLimits = { ...rateLimits };
    const existing = (next[rlTool] || []).filter(
      (r) => !(r.max_calls === maxCalls && r.window_seconds === windowSec)
    );
    existing.push({ max_calls: maxCalls, window_seconds: windowSec });
    next[rlTool] = existing;
    setRateLimits(next);
    setRlMaxCalls('');
    setRlWindowSec('');
    setSaved(false);
    setIsDirty(true);
  };

  const handleRemoveRateLimit = (tool: string, maxCalls: number, windowSec: number) => {
    const next: FleetRateLimits = { ...rateLimits };
    const remaining = (next[tool] || []).filter(
      (r) => !(r.max_calls === maxCalls && r.window_seconds === windowSec)
    );
    if (remaining.length > 0) next[tool] = remaining;
    else delete next[tool];
    setRateLimits(next);
    setSaved(false);
    setIsDirty(true);
  };

  const handleAddFleetRule = () => {
    setRuleError('');
    if (!isTimeCondition && !ruleField.trim()) {
      setRuleError('Pick or enter a target parameter field.');
      return;
    }
    const raw = ruleVal.trim();
    if (ruleOp !== 'outside_business_hours' && !raw) {
      setRuleError('Provide a condition value.');
      return;
    }
    let v: any = raw;
    if (ruleOp === 'outside_business_hours' && !raw) {
      v = true;
    } else if (raw !== '' && !isNaN(Number(raw))) {
      v = Number(raw);
    } else if (raw.startsWith('[') && raw.endsWith(']')) {
      try {
        v = JSON.parse(raw);
      } catch {
        setRuleError('Invalid JSON array format.');
        return;
      }
    } else if ((ruleOp === 'in' || ruleOp === 'in_list') && raw.includes(',')) {
      v = raw.split(',').map((s) => s.trim()).filter(Boolean);
    }

    const newRule: VisualRule = {
      name:
        ruleLabel.trim() ||
        `${ruleEffect.toUpperCase()} ${ruleTool === '*' ? 'all tools' : ruleTool} ${
          isTimeCondition ? ruleOp : `on ${ruleField}`
        }`,
      label: ruleLabel.trim() || undefined,
      action: ruleTool,
      effect: ruleEffect,
      conditions: [
        {
          field: isTimeCondition ? 'schedule' : ruleField.trim(),
          operator: ruleOp,
          value: v,
        },
      ],
    };

    setFleetRules((prev) => [...prev, newRule]);
    setRuleLabel('');
    setRuleField('');
    setCustomRuleField(false);
    setRuleVal('');
    setSaved(false);
    setIsDirty(true);
  };

  const handleRemoveFleetRule = (index: number) => {
    setFleetRules((prev) => prev.filter((_, i) => i !== index));
    setSaved(false);
    setIsDirty(true);
  };

  const handleSave = async () => {
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      await api.updateFleetCaps(caps, rateLimits, fleetRules);
      setSaved(true);
      setIsDirty(false);
      if (onRefresh) onRefresh();
    } catch (err: any) {
      setError(err?.message || 'Failed to save fleet defaults');
    } finally {
      setSaving(false);
    }
  };

  const totalCaps = Object.values(caps).reduce((n, arr) => n + arr.length, 0);
  const totalRateLimits = Object.values(rateLimits).reduce((n, arr) => n + arr.length, 0);

  const fmtWindow = (sec: number) => {
    if (sec % 86400 === 0) return `${sec / 86400}d`;
    if (sec % 3600 === 0) return `${sec / 3600}h`;
    if (sec % 60 === 0) return `${sec / 60}m`;
    return `${sec}s`;
  };

  return (
    <div className="flex flex-col gap-4 p-4 font-sans">
      <div>
        <h2 className="text-sm text-ink-primary font-semibold flex items-center gap-2">
          <Shield className="h-4 w-4 text-accent" />
          Fleet Defaults
        </h2>
        <p className="text-xs text-ink-secondary mt-1">
          Platform-wide defaults inherited by all agents. Set global spend ceilings, cross-agent rate limits, and baseline condition rules.
        </p>
      </div>

      {!canEdit && (
        <div className="flex items-center gap-2 border border-amber-500/30 bg-amber-500/10 p-3 rounded-xl font-mono text-xs text-amber-300">
          <AlertCircle className="h-4 w-4" />
          Read-only: only Platform Administrators can modify fleet defaults.
        </div>
      )}

      <Tabs defaultValue="limits" className="w-full">
        <TabsList className="grid w-full grid-cols-3 border border-white/[0.08] bg-[#0b1018] text-xs">
          <TabsTrigger value="limits" className="cursor-pointer data-[state=active]:bg-white/10 data-[state=active]:text-white">
            Limits ({totalCaps + totalRateLimits})
          </TabsTrigger>
          <TabsTrigger value="rules" className="cursor-pointer data-[state=active]:bg-white/10 data-[state=active]:text-white">
            Rules ({fleetRules.length})
          </TabsTrigger>
          <TabsTrigger value="summary" className="cursor-pointer data-[state=active]:bg-white/10 data-[state=active]:text-white">
            Summary
          </TabsTrigger>
        </TabsList>

        {/* TAB 1: LIMITS */}
        <TabsContent value="limits" className="space-y-4 pt-3">
          <Panel title="Configured Fleet Spend Caps">
            {loading ? (
              <div className="flex items-center gap-2 p-4 font-mono text-xs text-ink-secondary">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading fleet caps…
              </div>
            ) : totalCaps === 0 ? (
              <div className="p-4 font-mono text-xs text-ink-secondary/70">
                No fleet caps configured yet. Add one below to set a platform-wide cap.
              </div>
            ) : (
              <div className="divide-y divide-white/5">
                {Object.entries(caps).map(([tool, entries]) => (
                  <div key={tool} className="p-3">
                    <div className="flex items-center gap-2 font-mono text-xs text-accent font-semibold">
                      <Globe className="h-3.5 w-3.5" /> {tool}
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {entries.map((c) => (
                        <div
                          key={`${c.param}-${c.window}`}
                          className="flex items-center gap-1.5 border border-white/[0.08] bg-[#0f1622] px-2 py-1 rounded font-mono text-[11px]"
                        >
                          <span className="text-amber-300 font-semibold uppercase">{c.window}:</span>
                          <span className="text-white">{c.param}</span>
                          <span className="text-accent font-semibold">
                            ≤ {isCurrencyParam(c.param) && !c.param.endsWith('_cents')
                                ? (c.limit_cents / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })
                                : c.limit_cents.toLocaleString('en-US')}
                          </span>
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => handleRemove(tool, c.param, c.window)}
                              className="text-rose-400 hover:text-rose-300 cursor-pointer ml-0.5"
                              title="Remove this fleet cap"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Panel>

          {canEdit && (
            <Panel title="Add Fleet Spend Cap">
              <div className="grid grid-cols-2 gap-2 p-4 md:grid-cols-4">
                <div>
                  <Label className="text-xs text-ink-secondary">Tool</Label>
                  <select
                    value={draftTool}
                    onChange={(e) => setDraftTool(e.target.value)}
                    className="mt-1 h-8 w-full border border-white/[0.08] bg-[#0f1622] px-2 font-mono text-xs text-white rounded"
                  >
                    {tools.length > 0 ? (
                      tools.map((t) => (
                        <option key={t.name} value={t.name}>{t.name}</option>
                      ))
                    ) : (
                      <option value="">No tools registered</option>
                    )}
                  </select>
                </div>

                <div>
                  <Label className="text-xs text-ink-secondary">Parameter</Label>
                  <select
                    value={draftParam}
                    onChange={(e) => setDraftParam(e.target.value)}
                    disabled={numericParams.length === 0}
                    className="mt-1 h-8 w-full border border-white/[0.08] bg-[#0f1622] px-2 font-mono text-xs text-white rounded disabled:opacity-50"
                  >
                    <option value="">
                      {!draftToolMeta
                        ? 'Tool not registered'
                        : numericParams.length === 0
                          ? 'No numeric params in schema'
                          : 'Select a parameter to cap'}
                    </option>
                    {numericParams.map((p) => (
                      <option key={p} value={p}>{p}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <Label className="text-xs text-ink-secondary">Window</Label>
                  <select
                    value={draftWindow}
                    onChange={(e) => setDraftWindow(e.target.value as FleetCap['window'])}
                    className="mt-1 h-8 w-full border border-white/[0.08] bg-[#0f1622] px-2 font-mono text-xs text-white rounded"
                  >
                    {WINDOWS.map((w) => (
                      <option key={w.value} value={w.value}>{w.label}</option>
                    ))}
                  </select>
                </div>

                <div>
                  <Label className="text-xs text-ink-secondary">
                    Cap Limit
                    {draftParam && (
                      <span className="ml-1 text-[10px] text-ink-secondary/70">
                        ({draftParam.endsWith('_cents') ? 'cents' : isCurrencyParam(draftParam) ? 'major units' : 'count'})
                      </span>
                    )}
                  </Label>
                  <Input
                    type="number"
                    min="0"
                    step="any"
                    value={draftLimit}
                    onChange={(e) => {
                      setDraftLimit(e.target.value);
                      setCapError('');
                    }}
                    placeholder="e.g. 50000"
                    className="mt-1 h-8 border-white/[0.08] bg-[#0f1622] font-mono text-xs text-white"
                  />
                </div>
              </div>

              {capError && (
                <div className="px-4 pb-2 font-mono text-[11px] text-rose-400">{capError}</div>
              )}

              <div className="px-4 pb-4">
                <Button
                  type="button"
                  onClick={handleAdd}
                  disabled={!draftTool || !draftParam || !draftLimit.trim()}
                  className="h-8 border border-accent/30 bg-accent/10 text-accent hover:bg-accent/20 text-xs cursor-pointer disabled:opacity-40"
                >
                  <Plus className="h-3 w-3 mr-1" /> Add Cap
                </Button>
              </div>
            </Panel>
          )}

          <Panel title="Configured Fleet Rate Limits">
            {loading ? (
              <div className="flex items-center gap-2 p-4 font-mono text-xs text-ink-secondary">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading fleet rate limits…
              </div>
            ) : totalRateLimits === 0 ? (
              <div className="p-4 font-mono text-xs text-ink-secondary/70">
                No fleet rate limits configured yet. Add one below to cap total calls across all agents.
              </div>
            ) : (
              <div className="divide-y divide-white/5">
                {Object.entries(rateLimits).map(([tool, entries]) => (
                  <div key={tool} className="p-3">
                    <div className="flex items-center gap-2 font-mono text-xs text-accent font-semibold">
                      <Gauge className="h-3.5 w-3.5" /> {tool}
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {entries.map((r, i) => (
                        <div
                          key={`${r.max_calls}-${r.window_seconds}-${i}`}
                          className="flex items-center gap-1.5 border border-white/[0.08] bg-[#0f1622] px-2 py-1 rounded font-mono text-[11px]"
                        >
                          <span className="text-ink-secondary font-semibold uppercase">every {fmtWindow(r.window_seconds)}:</span>
                          <span className="text-white">≤ {r.max_calls.toLocaleString('en-US')} calls</span>
                          {canEdit && (
                            <button
                              type="button"
                              onClick={() => handleRemoveRateLimit(tool, r.max_calls, r.window_seconds)}
                              className="text-rose-400 hover:text-rose-300 cursor-pointer ml-0.5"
                              title="Remove this fleet rate limit"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Panel>

          {canEdit && (
            <Panel title="Add Fleet Rate Limit">
              <div className="grid grid-cols-2 gap-2 p-4 md:grid-cols-3">
                <div>
                  <Label className="text-xs text-ink-secondary">Tool</Label>
                  <select
                    value={rlTool}
                    onChange={(e) => setRlTool(e.target.value)}
                    className="mt-1 h-8 w-full border border-white/[0.08] bg-[#0f1622] px-2 font-mono text-xs text-white rounded"
                  >
                    {tools.length > 0 ? (
                      tools.map((t) => (
                        <option key={t.name} value={t.name}>{t.name}</option>
                      ))
                    ) : (
                      <option value="">No tools registered</option>
                    )}
                  </select>
                </div>

                <div>
                  <Label className="text-xs text-ink-secondary">Max Calls</Label>
                  <Input
                    type="number"
                    min="1"
                    value={rlMaxCalls}
                    onChange={(e) => {
                      setRlMaxCalls(e.target.value);
                      setRlError('');
                    }}
                    placeholder="e.g. 100"
                    className="mt-1 h-8 border-white/[0.08] bg-[#0f1622] font-mono text-xs text-white"
                  />
                </div>

                <div>
                  <Label className="text-xs text-ink-secondary">Window (seconds)</Label>
                  <Input
                    type="number"
                    min="1"
                    value={rlWindowSec}
                    onChange={(e) => {
                      setRlWindowSec(e.target.value);
                      setRlError('');
                    }}
                    placeholder="e.g. 3600"
                    className="mt-1 h-8 border-white/[0.08] bg-[#0f1622] font-mono text-xs text-white"
                  />
                </div>
              </div>

              {rlError && (
                <div className="px-4 pb-2 font-mono text-[11px] text-rose-400">{rlError}</div>
              )}

              <div className="px-4 pb-4">
                <Button
                  type="button"
                  onClick={handleAddRateLimit}
                  disabled={!rlTool || !rlMaxCalls.trim() || !rlWindowSec.trim()}
                  className="h-8 border border-accent/30 bg-accent/10 text-accent hover:bg-accent/20 text-xs cursor-pointer disabled:opacity-40"
                >
                  <Plus className="h-3 w-3 mr-1" /> Add Rate Limit
                </Button>
              </div>
            </Panel>
          )}
        </TabsContent>

        {/* TAB 2: RULES */}
        <TabsContent value="rules" className="space-y-4 pt-3">
          <Panel title="Configured Fleet Rules">
            {fleetRules.length === 0 ? (
              <div className="p-4 font-mono text-xs text-ink-secondary/70">
                No fleet-wide condition rules configured yet. Add one below to enforce platform-wide policy conditions.
              </div>
            ) : (
              <div className="divide-y divide-white/5">
                {fleetRules.map((r, idx) => (
                  <div key={idx} className="p-3 flex items-center justify-between font-mono text-xs">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                            r.effect === 'deny'
                              ? 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
                              : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                          }`}
                        >
                          {r.effect || 'deny'}
                        </span>
                        <span className="text-accent font-semibold">{r.action}</span>
                        {r.name && <span className="text-white font-medium">— {r.name}</span>}
                      </div>
                      <div className="text-[11px] text-ink-secondary flex flex-wrap gap-2">
                        {(r.conditions || []).map((c, cIdx) => (
                          <span key={cIdx} className="bg-white/5 px-1.5 py-0.5 rounded text-ink-primary">
                            <span className="text-amber-300">{c.field}</span> {c.operator}{' '}
                            <span className="text-ink-primary font-semibold">{JSON.stringify(c.value)}</span>
                          </span>
                        ))}
                      </div>
                    </div>
                    {canEdit && (
                      <button
                        type="button"
                        onClick={() => handleRemoveFleetRule(idx)}
                        className="text-rose-400 hover:text-rose-300 cursor-pointer p-1"
                        title="Delete rule"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </Panel>

          {canEdit && (
            <Panel title="Add Fleet Rule">
              <div className="p-4 space-y-3 font-sans text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div>
                    <Label className="text-xs text-ink-secondary">Target Tool</Label>
                    <select
                      value={ruleTool}
                      onChange={(e) => {
                        setRuleTool(e.target.value);
                        setRuleField('');
                        setCustomRuleField(false);
                        setRuleError('');
                      }}
                      className="mt-1 h-8 w-full border border-white/[0.08] bg-[#0f1622] px-2 font-mono text-xs text-white rounded"
                    >
                      <option value="*">* (All Tools Fleet-Wide)</option>
                      {tools.map((t) => (
                        <option key={t.name} value={t.name}>{t.name}</option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <Label className="text-xs text-ink-secondary">Effect</Label>
                    <select
                      value={ruleEffect}
                      onChange={(e) => setRuleEffect(e.target.value as 'deny' | 'allow')}
                      className="mt-1 h-8 w-full border border-white/[0.08] bg-[#0f1622] px-2 text-xs text-white rounded"
                    >
                      <option value="deny">Deny (Block execution)</option>
                      <option value="allow">Allow (Permit execution)</option>
                    </select>
                  </div>

                  <div>
                    <Label className="text-xs text-ink-secondary">Rule Label</Label>
                    <Input
                      value={ruleLabel}
                      onChange={(e) => setRuleLabel(e.target.value)}
                      placeholder="e.g. Block High-Value Transfers"
                      className="mt-1 h-8 border-white/[0.08] bg-[#0f1622] font-mono text-xs text-white"
                    />
                  </div>
                </div>

                <div className="p-3 border border-white/[0.06] rounded-lg bg-[#0b1018] space-y-2">
                  <span className="text-[11px] text-ink-secondary font-medium block">Condition</span>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div>
                      <div className="flex items-center justify-between">
                        <Label className="text-xs text-ink-secondary">Field</Label>
                        {!isTimeCondition && ruleToolProps.length > 0 && (
                          <button
                            type="button"
                            onClick={() => {
                              setCustomRuleField((v) => !v);
                              setRuleField('');
                            }}
                            className="text-[11px] text-accent hover:underline"
                          >
                            {customRuleField ? 'Use dropdown' : 'Custom field'}
                          </button>
                        )}
                      </div>
                      {isTimeCondition ? (
                        <div className="mt-1 flex h-8 items-center rounded border border-white/[0.08] bg-[#0f1622]/60 px-2 font-mono text-xs text-ink-secondary">
                          UTC clock
                        </div>
                      ) : ruleToolProps.length > 0 && !customRuleField ? (
                        <select
                          value={ruleField}
                          onChange={(e) => {
                            if (e.target.value === '__custom__') {
                              setCustomRuleField(true);
                              setRuleField('');
                            } else {
                              setRuleField(e.target.value);
                            }
                            setRuleError('');
                          }}
                          className="mt-1 h-8 w-full border border-white/[0.08] bg-[#0f1622] px-2 font-mono text-xs text-white rounded"
                        >
                          <option value="">Select parameter...</option>
                          {ruleToolProps.map((p) => (
                            <option key={p} value={p}>{p}</option>
                          ))}
                          <option value="__custom__">Custom field...</option>
                        </select>
                      ) : (
                        <Input
                          value={ruleField}
                          onChange={(e) => {
                            setRuleField(e.target.value);
                            setRuleError('');
                          }}
                          placeholder="e.g. amount, to"
                          className="mt-1 h-8 border-white/[0.08] bg-[#0f1622] font-mono text-xs text-white"
                        />
                      )}
                    </div>

                    <div>
                      <Label className="text-xs text-ink-secondary">Operator</Label>
                      <select
                        value={ruleOp}
                        onChange={(e) => {
                          setRuleOp(e.target.value as any);
                          setRuleError('');
                        }}
                        className="mt-1 h-8 w-full border border-white/[0.08] bg-[#0f1622] px-2 font-mono text-xs text-white rounded"
                      >
                        {CONDITION_OPERATORS.map((op) => (
                          <option key={op.value} value={op.value}>{op.label}</option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <Label className="text-xs text-ink-secondary">Value</Label>
                      <Input
                        value={ruleVal}
                        onChange={(e) => {
                          setRuleVal(e.target.value);
                          setRuleError('');
                        }}
                        placeholder={
                          ruleOp === 'outside_hours'
                            ? '09:00-17:00'
                            : ruleOp === 'outside_business_hours'
                              ? 'true (optional)'
                              : ruleOp === 'in' || ruleOp === 'in_list'
                                ? 'USD, EUR or ["USD","EUR"]'
                                : 'e.g. 100000'
                        }
                        className="mt-1 h-8 border-white/[0.08] bg-[#0f1622] font-mono text-xs text-white"
                      />
                    </div>
                  </div>
                  {ruleError && (
                    <div className="font-mono text-[11px] text-rose-400">{ruleError}</div>
                  )}
                </div>

                <Button
                  type="button"
                  onClick={handleAddFleetRule}
                  disabled={!isTimeCondition && !ruleField.trim()}
                  className="w-full h-8 border border-accent/30 bg-accent/10 text-accent hover:bg-accent/20 text-xs disabled:opacity-40"
                >
                  <Plus className="h-3 w-3 mr-1" /> Add Fleet Condition Rule
                </Button>
              </div>
            </Panel>
          )}
        </TabsContent>

        {/* TAB 3: SUMMARY */}
        <TabsContent value="summary" className="space-y-4 pt-3 font-mono text-xs">
          <Panel title="Fleet Governance Summary">
            <div className="p-4 space-y-4">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                <div className="p-3 rounded bg-[#0f1622] border border-white/[0.06]">
                  <div className="text-ink-secondary text-[11px]">Spend Caps</div>
                  <div className="text-lg font-bold text-accent">{totalCaps}</div>
                </div>
                <div className="p-3 rounded bg-[#0f1622] border border-white/[0.06]">
                  <div className="text-ink-secondary text-[11px]">Rate Limits</div>
                  <div className="text-lg font-bold text-ink-primary">{totalRateLimits}</div>
                </div>
                <div className="p-3 rounded bg-[#0f1622] border border-white/[0.06]">
                  <div className="text-ink-secondary text-[11px]">Condition Rules</div>
                  <div className="text-lg font-bold text-amber-300">{fleetRules.length}</div>
                </div>
                <div className="p-3 rounded bg-[#0f1622] border border-white/[0.06]">
                  <div className="text-ink-secondary text-[11px]">Scope</div>
                  <div className="text-xs font-semibold text-emerald-400 mt-1">All Fleet Agents</div>
                </div>
              </div>
            </div>
          </Panel>
        </TabsContent>
      </Tabs>

      {error && (
        <div className="flex items-center gap-2 border border-rose-500/30 bg-rose-500/10 p-3 rounded font-mono text-xs text-rose-300">
          <AlertCircle className="h-4 w-4" /> {error}
        </div>
      )}

      {canEdit && (
        <div className="flex flex-wrap items-center gap-3 pt-2">
          <Button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="h-9 border border-accent/35 bg-accent/15 text-accent hover:bg-accent/25 font-mono text-xs font-medium cursor-pointer disabled:opacity-50"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" /> : <Save className="h-3.5 w-3.5 mr-1" />}
            {saving ? 'Saving…' : 'Save Fleet Defaults'}
          </Button>
          {isDirty && !saving && (
            <span className="rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-0.5 font-mono text-[11px] text-amber-300">
              Unsaved changes
            </span>
          )}
          {saved && (
            <span className="flex items-center gap-1 font-mono text-xs text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5" /> Saved &amp; propagated to all agents
            </span>
          )}
        </div>
      )}
    </div>
  );
}
