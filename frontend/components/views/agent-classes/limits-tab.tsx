'use client';

import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { BankTool } from '@/lib/types';
import {
  EDITOR_INPUT_CLS,
  EDITOR_SELECT_CLS,
  fmtParamCapped,
  isValidHHMM,
} from './utils';

interface LimitsTabProps {
  canEdit: boolean;
  selectedTools: string[];
  tools: BankTool[];
  targetTool: string;
  onTargetToolChange: (tool: string) => void;
  parsedObj: Record<string, any>;
  setConstraintsJson: (json: string) => void;
  onConstraintErrorChange?: (err: string) => void;
}

export function LimitsTab({
  canEdit,
  selectedTools,
  tools,
  targetTool,
  onTargetToolChange,
  parsedObj,
  setConstraintsJson,
  onConstraintErrorChange,
}: LimitsTabProps) {
  const formId = useId();

  const [maxCalls, setMaxCalls] = useState<string>('');
  const [windowSec, setWindowSec] = useState<string>('');
  const [rlScope, setRlScope] = useState<'instance' | 'class'>('instance');
  const [startTime, setStartTime] = useState<string>('');
  const [endTime, setEndTime] = useState<string>('');
  const [paramName, setParamName] = useState<string>('');
  const [paramMax, setParamMax] = useState<string>('');
  const [accWindow, setAccWindow] = useState<'daily' | 'hourly' | 'monthly'>('daily');
  const [accScope, setAccScope] = useState<'instance' | 'class'>('instance');
  const [accLimit, setAccLimit] = useState<string>('');
  const [capError, setCapError] = useState<string>('');
  const [constraintError, setConstraintError] = useState<string>('');
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);

  useEffect(() => {
    onConstraintErrorChange?.(constraintError);
  }, [constraintError, onConstraintErrorChange]);

  const targetToolMeta = useMemo(
    () => tools.find((t) => t.name === targetTool),
    [tools, targetTool]
  );

  const numericParams = useMemo(() => {
    const schema = (targetToolMeta?.input_schema || {}) as Record<string, any>;
    const props = (schema.properties || {}) as Record<string, any>;
    return Object.entries(props)
      .filter(([, def]) => {
        const type = (def && (def as any).type) || '';
        return type === 'number' || type === 'integer';
      })
      .map(([name]) => name);
  }, [targetToolMeta]);

  const requiredParams = useMemo(() => {
    const schema = (targetToolMeta?.input_schema || {}) as Record<string, any>;
    const req = new Set<string>(schema.required || []);
    for (const key of ['anyOf', 'oneOf', 'allOf']) {
      for (const branch of (schema[key] || []) as any[]) {
        if (branch && Array.isArray(branch.required)) {
          branch.required.forEach((f: string) => req.add(f));
        }
      }
    }
    return req;
  }, [targetToolMeta]);

  useEffect(() => {
    // Wait until tools catalog has loaded before pruning stale paramName.
    if (tools.length > 0 && paramName && !numericParams.includes(paramName)) {
      setParamName('');
    }
  }, [tools.length, numericParams, paramName]);

  const syncFormFromTool = useCallback(
    (tName: string, objSource?: Record<string, any>) => {
      const source = objSource || parsedObj;
      const conf = (tName ? source[tName] : null) || {};
      const classRl = Array.isArray(conf.shared_rate_limits)
        ? conf.shared_rate_limits.find((srl: any) => srl.scope === 'class')
        : null;
      if (classRl) {
        setRlScope('class');
        setMaxCalls(classRl.max_calls?.toString() ?? '');
        setWindowSec(classRl.window_seconds?.toString() ?? '');
      } else {
        setRlScope('instance');
        setMaxCalls(conf.rate_limit?.max_calls?.toString() ?? '');
        setWindowSec(conf.rate_limit?.window_seconds?.toString() ?? '');
      }
      const hasTw = Boolean(conf.time_window?.start && conf.time_window?.end);
      setStartTime(conf.time_window?.start ?? '');
      setEndTime(conf.time_window?.end ?? '');
      const sharedParam =
        (conf.shared_caps || [])
          .map((sc: any) => sc?.param)
          .find((pn: any) => typeof pn === 'string' && pn.length > 0) || '';
      const firstParam = Object.keys(conf.params || {})[0] || sharedParam || '';
      setParamName(firstParam);
      const prule = (conf.params || {})[firstParam] || {};
      setParamMax(prule.max != null ? prule.max.toString() : '');
      const hasAccCaps =
        (Array.isArray(conf.shared_caps) && conf.shared_caps.length > 0) ||
        Object.values(conf.params || {}).some(
          (p: any) =>
            p?.daily_cents != null || p?.hourly_cents != null || p?.monthly_cents != null
        );
      setShowAdvanced(hasTw || hasAccCaps);
      setConstraintError('');
      setCapError('');
    },
    [parsedObj]
  );

  // Keep Limit form fields synchronized when switching tools from the left pane or dropdown.
  useEffect(() => {
    syncFormFromTool(targetTool);
    // Intentionally keyed on targetTool only so mid-edit input state isn't clobbered.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetTool]);

  const commitLiveLimits = (overrides: {
    mc?: string;
    ws?: string;
    scope?: 'instance' | 'class';
    st?: string;
    et?: string;
    pn?: string;
    pm?: string;
  }) => {
    if (!targetTool) return;
    const mc = overrides.mc !== undefined ? overrides.mc : maxCalls;
    const ws = overrides.ws !== undefined ? overrides.ws : windowSec;
    const scope = overrides.scope !== undefined ? overrides.scope : rlScope;
    const st = overrides.st !== undefined ? overrides.st : startTime;
    const et = overrides.et !== undefined ? overrides.et : endTime;
    const pn = overrides.pn !== undefined ? overrides.pn : paramName;
    const pm = overrides.pm !== undefined ? overrides.pm : paramMax;

    const current = { ...parsedObj };
    const toolRule: Record<string, any> = { ...(current[targetTool] || {}) };
    const errors: string[] = [];

    // 1. Rate Limit
    const mcTrim = mc.trim();
    const wsTrim = ws.trim();
    if (!mcTrim && !wsTrim) {
      if (scope === 'instance') {
        delete toolRule.rate_limit;
      } else if (Array.isArray(toolRule.shared_rate_limits)) {
        const remaining = toolRule.shared_rate_limits.filter(
          (srl: any) => srl.scope !== 'class'
        );
        if (remaining.length > 0) toolRule.shared_rate_limits = remaining;
        else delete toolRule.shared_rate_limits;
      }
    } else if (!mcTrim || !wsTrim) {
      errors.push('Enter both Max Calls and Window (seconds) to apply a rate limit.');
    } else {
      const maxCallsNum = Number(mcTrim);
      const windowSecNum = Number(wsTrim);
      if (
        !Number.isInteger(maxCallsNum) ||
        maxCallsNum <= 0 ||
        !Number.isInteger(windowSecNum) ||
        windowSecNum <= 0
      ) {
        errors.push('Max Calls and Window (seconds) must be positive whole numbers.');
      } else if (scope === 'instance') {
        toolRule.rate_limit = { max_calls: maxCallsNum, window_seconds: windowSecNum };
      } else {
        const shared: any[] = Array.isArray(toolRule.shared_rate_limits)
          ? toolRule.shared_rate_limits.filter((srl: any) => srl.scope !== 'class')
          : [];
        shared.push({ scope: 'class', max_calls: maxCallsNum, window_seconds: windowSecNum });
        toolRule.shared_rate_limits = shared;
      }
    }

    // 2. Time Window (UTC)
    const stTrim = st.trim();
    const etTrim = et.trim();
    if (!stTrim && !etTrim) {
      delete toolRule.time_window;
    } else if (!isValidHHMM(stTrim) || !isValidHHMM(etTrim)) {
      errors.push('Time window needs both Start and End in HH:MM (00:00–23:59 UTC).');
    } else {
      toolRule.time_window = { start: stTrim, end: etTrim, tz: 'UTC' };
    }

    // 3. Per-Call Max
    const pnTrim = pn.trim();
    if (pnTrim) {
      const params = { ...(toolRule.params || {}) };
      if (pm.trim() === '') {
        if (params[pnTrim]) {
          const prule = { ...params[pnTrim] };
          delete prule.max;
          if (Object.keys(prule).length > 0) params[pnTrim] = prule;
          else delete params[pnTrim];
        }
      } else {
        const num = Number(pm);
        if (!Number.isFinite(num) || num <= 0) {
          errors.push(`Per-Call Max for "${pnTrim}" must be greater than 0.`);
        } else {
          const prule = { ...(params[pnTrim] || {}) };
          prule.max = num;
          params[pnTrim] = prule;
        }
      }
      if (Object.keys(params).length > 0) toolRule.params = params;
      else delete toolRule.params;
    }

    setConstraintError(errors[0] || '');
    if (Object.keys(toolRule).length > 0) {
      current[targetTool] = toolRule;
    } else {
      delete current[targetTool];
    }
    setConstraintsJson(JSON.stringify(current, null, 2));
  };

  const handleAddAccCap = () => {
    if (!targetTool || !paramName || !accLimit.trim()) return;
    const rawLimit = Number(accLimit);
    if (!Number.isFinite(rawLimit) || rawLimit <= 0) {
      setCapError('Accumulation cap limit must be greater than 0.');
      return;
    }
    const isCentsParam = paramName.toLowerCase().endsWith('_cents');
    const cents = Math.round(rawLimit * (isCentsParam ? 1 : 100));
    if (cents <= 0) {
      setCapError('Accumulation cap limit must convert to at least 1 cent.');
      return;
    }

    const current = { ...parsedObj };
    const toolRule: Record<string, any> = { ...(current[targetTool] || {}) };
    const sharedCaps: any[] = Array.isArray(toolRule.shared_caps) ? toolRule.shared_caps : [];

    if (accScope === 'instance') {
      const classCap = sharedCaps.find(
        (sc) => sc.scope === 'class' && sc.param === paramName && sc.window === accWindow
      );
      if (classCap && cents > classCap.limit_cents) {
        setCapError(
          `Instance cap cannot exceed Class-level cap (${fmtParamCapped(paramName, classCap.limit_cents)}) for ${paramName} (${accWindow}).`
        );
        return;
      }
    }

    setCapError('');

    if (accScope === 'instance') {
      const params = { ...(toolRule.params || {}) };
      const prule = { ...(params[paramName] || {}) };
      if (accWindow === 'daily') prule.daily_cents = cents;
      else if (accWindow === 'hourly') prule.hourly_cents = cents;
      else if (accWindow === 'monthly') prule.monthly_cents = cents;
      params[paramName] = prule;
      toolRule.params = params;
    } else {
      let existing: any[] = Array.isArray(toolRule.shared_caps)
        ? [...toolRule.shared_caps]
        : [];
      existing = existing.filter(
        (c: any) => !(c.scope === accScope && c.param === paramName && c.window === accWindow)
      );
      existing.push({
        scope: accScope,
        param: paramName,
        window: accWindow,
        limit_cents: cents,
      });
      toolRule.shared_caps = existing;
    }

    current[targetTool] = toolRule;
    setConstraintsJson(JSON.stringify(current, null, 2));
    setAccLimit('');
  };

  const handleRemoveAccCap = (win: string, scope: string) => {
    if (!targetTool || !paramName) return;
    const current = { ...parsedObj };
    const toolRule: Record<string, any> = { ...(current[targetTool] || {}) };

    if (scope === 'instance') {
      if (toolRule.params && toolRule.params[paramName]) {
        const prule = { ...toolRule.params[paramName] };
        if (win === 'daily') delete prule.daily_cents;
        if (win === 'hourly') delete prule.hourly_cents;
        if (win === 'monthly') delete prule.monthly_cents;
        if (Object.keys(prule).length > 0) {
          toolRule.params[paramName] = prule;
        } else {
          delete toolRule.params[paramName];
          if (Object.keys(toolRule.params).length === 0) delete toolRule.params;
        }
      }
    } else if (Array.isArray(toolRule.shared_caps)) {
      toolRule.shared_caps = toolRule.shared_caps.filter(
        (c: any) => !(c.scope === scope && c.param === paramName && c.window === win)
      );
      if (toolRule.shared_caps.length === 0) delete toolRule.shared_caps;
    }

    if (Object.keys(toolRule).length > 0) current[targetTool] = toolRule;
    else delete current[targetTool];
    setConstraintsJson(JSON.stringify(current, null, 2));
  };

  const handleClearCurrentToolLimits = () => {
    if (!targetTool) return;
    const current = { ...parsedObj };
    delete current[targetTool];
    setConstraintsJson(JSON.stringify(current, null, 2));
    syncFormFromTool(targetTool, current);
  };

  const handleClearOrphanedLimits = () => {
    const selectedSet = new Set(selectedTools);
    const cleaned = Object.fromEntries(
      Object.entries(parsedObj).filter(([t]) => selectedSet.has(t))
    );
    setConstraintsJson(JSON.stringify(cleaned, null, 2));
  };

  if (!canEdit) {
    return (
      <p className="py-2 text-xs text-ink-secondary">
        Read-only view. Open the Summary tab to review configured limits.
      </p>
    );
  }

  if (selectedTools.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-white/[0.08] bg-white/[0.01] px-4 py-8 text-center">
        <p className="text-xs font-medium text-ink-primary">No tools allowed yet</p>
        <p className="mt-1 text-xs text-ink-secondary">
          Select one or more tools on the left to configure rate limits, UTC windows, or parameter caps.
        </p>
      </div>
    );
  }

  const conf = parsedObj[targetTool] || {};
  const otherRl =
    rlScope === 'instance'
      ? Array.isArray(conf.shared_rate_limits)
        ? conf.shared_rate_limits.find((srl: any) => srl.scope === 'class')
        : null
      : conf.rate_limit;

  const advancedCount =
    (conf.time_window?.start ? 1 : 0) +
    (Array.isArray(conf.shared_caps) ? conf.shared_caps.length : 0) +
    Object.values(conf.params || {}).reduce(
      (acc: number, p: any) =>
        acc +
        (p?.daily_cents != null ? 1 : 0) +
        (p?.hourly_cents != null ? 1 : 0) +
        (p?.monthly_cents != null ? 1 : 0),
      0
    );

  const selectedSet = new Set(selectedTools);
  const orphaned = Object.keys(parsedObj).filter((t) => !selectedSet.has(t));

  const prule = (conf.params || {})[paramName] || {};
  const sharedCaps = (conf.shared_caps || []).filter((sc: any) => sc.param === paramName);
  const activeCapItems: { window: string; scope: string; limitCents: number; key: string }[] = [];
  if (prule.daily_cents != null)
    activeCapItems.push({ window: 'daily', scope: 'instance', limitCents: prule.daily_cents, key: 'p-daily' });
  if (prule.hourly_cents != null)
    activeCapItems.push({ window: 'hourly', scope: 'instance', limitCents: prule.hourly_cents, key: 'p-hourly' });
  if (prule.monthly_cents != null)
    activeCapItems.push({ window: 'monthly', scope: 'instance', limitCents: prule.monthly_cents, key: 'p-monthly' });
  sharedCaps.forEach((sc: any, idx: number) => {
    activeCapItems.push({ window: sc.window, scope: sc.scope, limitCents: sc.limit_cents, key: `s-${idx}` });
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <span className="text-xs font-semibold text-ink-primary">Tool Limits</span>
          {targetTool && Boolean(parsedObj[targetTool]) && (
            <button
              type="button"
              onClick={handleClearCurrentToolLimits}
              className="text-[11px] text-ink-secondary transition-colors hover:text-rose-400"
            >
              Clear limits
            </button>
          )}
        </div>
        <select
          id={`${formId}-target-tool`}
          aria-label="Tool to configure"
          value={targetTool}
          onChange={(e) => onTargetToolChange(e.target.value)}
          className="h-8 max-w-[260px] rounded-md border border-white/[0.08] bg-[#0f1622] px-2.5 font-mono text-xs text-white focus:border-accent focus:outline-none"
        >
          {(selectedTools.includes(targetTool)
            ? selectedTools
            : [targetTool, ...selectedTools].filter(Boolean)
          ).map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </div>

      {/* Primary Controls: Rate Limit */}
      <div className="space-y-2">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div>
            <Label htmlFor={`${formId}-rl-scope`} className="text-xs text-ink-secondary">
              Rate Limit Scope
            </Label>
            <select
              id={`${formId}-rl-scope`}
              value={rlScope}
              onChange={(e) => {
                const nextScope = e.target.value as 'instance' | 'class';
                setRlScope(nextScope);
                if (nextScope === 'class') {
                  const classRl = Array.isArray(conf.shared_rate_limits)
                    ? conf.shared_rate_limits.find((srl: any) => srl.scope === 'class')
                    : null;
                  setMaxCalls(classRl?.max_calls?.toString() ?? '');
                  setWindowSec(classRl?.window_seconds?.toString() ?? '');
                } else {
                  setMaxCalls(conf.rate_limit?.max_calls?.toString() ?? '');
                  setWindowSec(conf.rate_limit?.window_seconds?.toString() ?? '');
                }
              }}
              className={EDITOR_SELECT_CLS}
            >
              <option value="instance">Per Agent Instance</option>
              <option value="class">Across Agent Class</option>
            </select>
          </div>
          <div>
            <Label htmlFor={`${formId}-max-calls`} className="text-xs text-ink-secondary">
              Max Calls
            </Label>
            <Input
              id={`${formId}-max-calls`}
              type="number"
              value={maxCalls}
              onChange={(e) => {
                const v = e.target.value;
                setMaxCalls(v);
                commitLiveLimits({ mc: v });
              }}
              placeholder="e.g. 60"
              className={EDITOR_INPUT_CLS}
            />
          </div>
          <div>
            <Label htmlFor={`${formId}-window-sec`} className="text-xs text-ink-secondary">
              Window (seconds)
            </Label>
            <Input
              id={`${formId}-window-sec`}
              type="number"
              value={windowSec}
              onChange={(e) => {
                const v = e.target.value;
                setWindowSec(v);
                commitLiveLimits({ ws: v });
              }}
              placeholder="e.g. 60"
              className={EDITOR_INPUT_CLS}
            />
          </div>
        </div>
        {otherRl?.max_calls && otherRl?.window_seconds && (
          <p className="text-[11px] text-ink-secondary">
            Also active:{' '}
            <span className="font-mono text-cyan-300">
              {rlScope === 'instance' ? 'Class-wide' : 'Per-instance'} {otherRl.max_calls} calls/
              {otherRl.window_seconds}s
            </span>
          </p>
        )}
      </div>

      {/* Primary Controls: Per-Call Parameter Ceiling */}
      {numericParams.length > 0 && (
        <div className="grid grid-cols-1 gap-3 border-t border-white/[0.06] pt-3 sm:grid-cols-2">
          <div>
            <Label htmlFor={`${formId}-param-name`} className="text-xs text-ink-secondary">
              Numeric Parameter
            </Label>
            <select
              id={`${formId}-param-name`}
              value={paramName}
              onChange={(e) => {
                const nextParam = e.target.value;
                setParamName(nextParam);
                const nextRule = (conf.params || {})[nextParam] || {};
                setParamMax(nextRule.max != null ? nextRule.max.toString() : '');
              }}
              className={EDITOR_SELECT_CLS}
            >
              <option value="">Select parameter...</option>
              {numericParams.map((p) => (
                <option key={p} value={p}>
                  {p}
                  {requiredParams.has(p) ? ' (required)' : ' (optional)'}
                </option>
              ))}
            </select>
          </div>

          <div>
            <Label htmlFor={`${formId}-param-max`} className="text-xs text-ink-secondary">
              {paramName ? `Per-Call Max (${paramName})` : 'Per-Call Max'}
            </Label>
            <Input
              id={`${formId}-param-max`}
              type="number"
              value={paramMax}
              onChange={(e) => {
                const v = e.target.value;
                setParamMax(v);
                commitLiveLimits({ pm: v });
              }}
              placeholder={paramName ? 'Clear to remove' : 'Select parameter first'}
              disabled={!paramName}
              className={EDITOR_INPUT_CLS}
            />
          </div>
        </div>
      )}

      {/* Progressive Disclosure: Schedule & Cumulative Spend Caps */}
      <div className="border-t border-white/[0.06] pt-3">
        <button
          type="button"
          onClick={() => setShowAdvanced((v) => !v)}
          className="flex w-full items-center justify-between text-left text-xs font-medium text-ink-secondary transition-colors hover:text-ink-primary"
        >
          <span className="flex items-center gap-1.5">
            {showAdvanced ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
            Schedule &amp; Cumulative Spend Caps
          </span>
          <span className="font-mono text-[11px] text-ink-secondary/70">
            {advancedCount > 0 ? `${advancedCount} active` : 'UTC hours, daily/hourly/monthly'}
          </span>
        </button>

        {showAdvanced && (
          <div className="mt-3 space-y-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <Label htmlFor={`${formId}-tw-start`} className="text-xs text-ink-secondary">
                  Allowed Window Start (UTC)
                </Label>
                <Input
                  id={`${formId}-tw-start`}
                  type="text"
                  value={startTime}
                  onChange={(e) => {
                    const v = e.target.value;
                    setStartTime(v);
                    commitLiveLimits({ st: v });
                  }}
                  placeholder="HH:MM (e.g. 09:00)"
                  className={EDITOR_INPUT_CLS}
                />
              </div>
              <div>
                <Label htmlFor={`${formId}-tw-end`} className="text-xs text-ink-secondary">
                  Allowed Window End (UTC)
                </Label>
                <Input
                  id={`${formId}-tw-end`}
                  type="text"
                  value={endTime}
                  onChange={(e) => {
                    const v = e.target.value;
                    setEndTime(v);
                    commitLiveLimits({ et: v });
                  }}
                  placeholder="HH:MM (e.g. 17:00)"
                  className={EDITOR_INPUT_CLS}
                />
              </div>
            </div>

            {numericParams.length > 0 && (
              <div className="space-y-2.5">
                {!paramName && (
                  <p className="text-[11px] text-ink-secondary">
                    Select a numeric parameter above to add daily, hourly, or monthly caps.
                  </p>
                )}
                {paramName && activeCapItems.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {activeCapItems.map((item) => {
                      const scopeLabel =
                        item.scope === 'fleet'
                          ? 'Fleet'
                          : item.scope === 'class'
                            ? 'Class'
                            : 'Instance';
                      return (
                        <span
                          key={item.key}
                          className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-[#0f1622] px-2.5 py-1 font-mono text-[11px]"
                        >
                          <span className="text-ink-secondary">
                            {scopeLabel} {item.window}:
                          </span>
                          <span className="font-semibold text-cyan-300">
                            {fmtParamCapped(paramName, item.limitCents)}
                          </span>
                          <button
                            type="button"
                            onClick={() => handleRemoveAccCap(item.window, item.scope)}
                            className="ml-0.5 text-ink-secondary hover:text-rose-400"
                            title="Remove cap"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                )}

                {paramName && (
                  <div className="grid grid-cols-2 items-end gap-2.5 sm:grid-cols-4">
                    <div>
                      <Label htmlFor={`${formId}-acc-window`} className="text-xs text-ink-secondary">
                        Window
                      </Label>
                      <select
                        id={`${formId}-acc-window`}
                        value={accWindow}
                        onChange={(e) => setAccWindow(e.target.value as any)}
                        className={EDITOR_SELECT_CLS}
                      >
                        <option value="daily">Daily</option>
                        <option value="hourly">Hourly</option>
                        <option value="monthly">Monthly</option>
                      </select>
                    </div>

                    <div>
                      <Label htmlFor={`${formId}-acc-scope`} className="text-xs text-ink-secondary">
                        Cap Scope
                      </Label>
                      <select
                        id={`${formId}-acc-scope`}
                        value={accScope}
                        onChange={(e) => setAccScope(e.target.value as any)}
                        className={EDITOR_SELECT_CLS}
                      >
                        <option value="instance">Per Instance</option>
                        <option value="class">Across Class</option>
                      </select>
                    </div>

                    <div>
                      <Label htmlFor={`${formId}-acc-limit`} className="text-xs text-ink-secondary">
                        {paramName.toLowerCase().endsWith('_cents') ? 'Cap (cents)' : 'Spend Cap'}
                      </Label>
                      <Input
                        id={`${formId}-acc-limit`}
                        type="number"
                        value={accLimit}
                        onChange={(e) => setAccLimit(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleAddAccCap();
                          }
                        }}
                        placeholder={
                          paramName.toLowerCase().endsWith('_cents') ? 'e.g. 50000' : 'e.g. 5000'
                        }
                        className={EDITOR_INPUT_CLS}
                      />
                    </div>

                    <Button
                      type="button"
                      onClick={handleAddAccCap}
                      disabled={!accLimit.trim()}
                      variant="outline"
                      className="h-9 border-white/[0.08] bg-white/[0.04] text-xs text-ink-primary hover:bg-white/[0.08] disabled:opacity-40"
                    >
                      <Plus className="mr-1 h-3.5 w-3.5" /> Add Cap
                    </Button>
                  </div>
                )}

                {capError && (
                  <div className="rounded-md border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                    {capError}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {constraintError && (
        <div className="rounded-md border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
          {constraintError}
        </div>
      )}

      {orphaned.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/20 bg-amber-500/[0.07] px-3 py-2 text-[11px] text-amber-300/90">
          <span>
            Unused limits on disallowed tool{orphaned.length > 1 ? 's' : ''} ({orphaned.join(', ')})
            will be pruned on save.
          </span>
          <button
            type="button"
            onClick={handleClearOrphanedLimits}
            className="shrink-0 font-medium text-amber-200 underline hover:text-white"
          >
            Clear now
          </button>
        </div>
      )}
    </div>
  );
}
