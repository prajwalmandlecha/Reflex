'use client';

import { useEffect, useId, useMemo, useState } from 'react';
import {
  Check,
  Clock,
  DollarSign,
  Gauge,
  Plus,
  Settings2,
  ShieldBan,
  Trash2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { BankTool, RuleCondition, VisualRule } from '@/lib/types';
import {
  EDITOR_INPUT_CLS,
  EDITOR_SELECT_CLS,
  fmtParamCapped,
  getConditionOperators,
  isRedundantAllowRule,
  isTimeConditionOp,
  isValidHHMM,
} from './utils';

type GuardrailKind = 'rule' | 'spend_cap' | 'rate_limit' | 'schedule';

interface UnifiedGuardrailsTabProps {
  canEdit: boolean;
  selectedTools: string[];
  tools: BankTool[];
  activeTool?: string;
  parsedObj: Record<string, any>;
  setConstraintsJson: (json: string) => void;
  rules: VisualRule[];
  setRules: React.Dispatch<React.SetStateAction<VisualRule[]>>;
}

export function UnifiedGuardrailsTab({
  canEdit,
  selectedTools,
  tools,
  activeTool,
  parsedObj,
  setConstraintsJson,
  rules,
  setRules,
}: UnifiedGuardrailsTabProps) {
  const formId = useId();
  const [kind, setKind] = useState<GuardrailKind>('rule');
  const [builderError, setBuilderError] = useState('');
  const [showRedundantAllows, setShowRedundantAllows] = useState(false);

  // --- Shared Target Tool (rules & schedule allow '*', caps & rate limits require a tool) ---
  const [targetTool, setTargetTool] = useState<string>('*');
  useEffect(() => {
    if (activeTool && selectedTools.includes(activeTool) && kind !== 'rule') {
      setTargetTool(activeTool);
    }
  }, [activeTool, selectedTools, kind]);

  // --- Block Rule fields ---
  const [editingRuleIdx, setEditingRuleIdx] = useState<number | null>(null);
  const [ruleLabel, setRuleLabel] = useState('');
  const [ruleEffect, setRuleEffect] = useState<'deny' | 'allow'>('deny');
  const [ruleUseCondition, setRuleUseCondition] = useState(true);
  const [ruleField, setRuleField] = useState('');
  const [ruleCustomField, setRuleCustomField] = useState(false);
  const [ruleOp, setRuleOp] = useState<RuleCondition['operator']>('gt');
  const [ruleVal, setRuleVal] = useState('');

  // --- Spend Cap fields ---
  const [capParam, setCapParam] = useState('');
  const [capWindow, setCapWindow] = useState<'daily' | 'hourly' | 'monthly'>('daily');
  const [capScope, setCapScope] = useState<'instance' | 'class'>('instance');
  const [capAmount, setCapAmount] = useState('');

  // --- Rate Limit fields ---
  const [rlScope, setRlScope] = useState<'instance' | 'class'>('instance');
  const [rlMaxCalls, setRlMaxCalls] = useState('');
  const [rlWindowSec, setRlWindowSec] = useState('');

  // --- Schedule fields ---
  const [schedStart, setSchedStart] = useState('');
  const [schedEnd, setSchedEnd] = useState('');

  const effectiveSpecificTool = useMemo(() => {
    if (targetTool && targetTool !== '*' && selectedTools.includes(targetTool)) {
      return targetTool;
    }
    if (activeTool && selectedTools.includes(activeTool)) {
      return activeTool;
    }
    return selectedTools[0] || '';
  }, [targetTool, activeTool, selectedTools]);

  const ruleToolProps = useMemo(() => {
    if (targetTool === '*') {
      const scopedTools =
        selectedTools.length > 0
          ? tools.filter((t) => selectedTools.includes(t.name))
          : tools;
      const propSet = new Set<string>();
      for (const t of scopedTools) {
        const props = ((t.input_schema || {}) as Record<string, any>).properties || {};
        Object.keys(props).forEach((k) => propSet.add(k));
      }
      return Array.from(propSet).sort();
    }
    const meta = tools.find((t) => t.name === targetTool);
    const props = ((meta?.input_schema || {}) as Record<string, any>).properties || {};
    return Object.keys(props);
  }, [targetTool, selectedTools, tools]);

  const numericParamsForSpecificTool = useMemo(() => {
    const meta = tools.find((t) => t.name === effectiveSpecificTool);
    const props = ((meta?.input_schema || {}) as Record<string, any>).properties || {};
    return Object.entries(props)
      .filter(([, def]) => {
        const t = (def && (def as any).type) || '';
        return t === 'number' || t === 'integer';
      })
      .map(([name]) => name);
  }, [tools, effectiveSpecificTool]);

  useEffect(() => {
    if (kind === 'spend_cap' && numericParamsForSpecificTool.length > 0) {
      if (!capParam || !numericParamsForSpecificTool.includes(capParam)) {
        setCapParam(numericParamsForSpecificTool[0]);
      }
    }
  }, [kind, numericParamsForSpecificTool, capParam]);

  const conditionOperators = useMemo(
    () => getConditionOperators(ruleOp).filter((o) => !isTimeConditionOp(o.value)),
    [ruleOp]
  );

  const switchKind = (nextKind: GuardrailKind) => {
    setKind(nextKind);
    setBuilderError('');
    setEditingRuleIdx(null);
    if ((nextKind === 'spend_cap' || nextKind === 'rate_limit') && targetTool === '*') {
      setTargetTool(effectiveSpecificTool);
    }
  };

  const resetBuilder = () => {
    setEditingRuleIdx(null);
    setRuleLabel('');
    setRuleEffect('deny');
    setRuleUseCondition(true);
    setRuleField('');
    setRuleCustomField(false);
    setRuleOp('gt');
    setRuleVal('');
    setCapAmount('');
    setRlMaxCalls('');
    setRlWindowSec('');
    setSchedStart('');
    setSchedEnd('');
    setBuilderError('');
  };

  const updateConstraints = (mutate: (draft: Record<string, any>) => void) => {
    const draft = JSON.parse(JSON.stringify(parsedObj || {})) as Record<string, any>;
    mutate(draft);
    for (const key of Object.keys(draft)) {
      if (draft[key] && typeof draft[key] === 'object' && Object.keys(draft[key]).length === 0) {
        delete draft[key];
      }
    }
    setConstraintsJson(JSON.stringify(draft, null, 2));
  };

  // --- Removal handlers for constraint-backed guardrails ---
  const removeRateLimit = (toolName: string, scope: 'instance' | 'class') => {
    updateConstraints((draft) => {
      const tr = draft[toolName];
      if (!tr) return;
      if (scope === 'instance') {
        delete tr.rate_limit;
      } else if (Array.isArray(tr.shared_rate_limits)) {
        const rem = tr.shared_rate_limits.filter((s: any) => s?.scope !== 'class');
        if (rem.length > 0) tr.shared_rate_limits = rem;
        else delete tr.shared_rate_limits;
      }
    });
  };

  const removeSpendCap = (
    toolName: string,
    param: string,
    win: string,
    scope: string
  ) => {
    updateConstraints((draft) => {
      const tr = draft[toolName];
      if (!tr) return;
      if (scope === 'instance') {
        const prule = tr.params?.[param];
        if (!prule) return;
        delete prule[`${win}_cents`];
        if (Object.keys(prule).length === 0) delete tr.params[param];
        if (tr.params && Object.keys(tr.params).length === 0) delete tr.params;
      } else if (Array.isArray(tr.shared_caps)) {
        const rem = tr.shared_caps.filter(
          (sc: any) => !(sc.scope === scope && sc.param === param && sc.window === win)
        );
        if (rem.length > 0) tr.shared_caps = rem;
        else delete tr.shared_caps;
      }
    });
  };

  const removeParamMax = (toolName: string, param: string) => {
    updateConstraints((draft) => {
      const prule = draft[toolName]?.params?.[param];
      if (!prule) return;
      delete prule.max;
      if (Object.keys(prule).length === 0) delete draft[toolName].params[param];
      if (draft[toolName]?.params && Object.keys(draft[toolName].params).length === 0) {
        delete draft[toolName].params;
      }
    });
  };

  const removeTimeWindow = (toolName: string) => {
    updateConstraints((draft) => {
      if (draft[toolName]) delete draft[toolName].time_window;
    });
  };

  // --- Rule actions ---
  const handleEditRule = (index: number) => {
    const r = rules[index];
    if (!r) return;
    setBuilderError('');
    const cond = r.conditions && r.conditions.length > 0 ? r.conditions[0] : null;
    if (cond && isTimeConditionOp(cond.operator)) {
      setKind('schedule');
      setEditingRuleIdx(index);
      setTargetTool(r.action || '*');
      const raw =
        cond.operator === 'outside_business_hours' ? '09:00-17:00' : String(cond.value || '');
      const [s = '', e = ''] = raw.split('-');
      setSchedStart(s.trim());
      setSchedEnd(e.trim());
      return;
    }

    setKind('rule');
    setEditingRuleIdx(index);
    setTargetTool(r.action || '*');
    setRuleLabel(r.name || r.label || '');
    setRuleEffect((r.effect as 'deny' | 'allow') || 'deny');
    if (!cond) {
      setRuleUseCondition(false);
      setRuleField('');
      setRuleCustomField(false);
      setRuleOp('gt');
      setRuleVal('');
    } else {
      setRuleUseCondition(true);
      setRuleField(cond.field || '');
      setRuleCustomField(false);
      setRuleOp(cond.operator || 'gt');
      setRuleVal(
        Array.isArray(cond.value)
          ? cond.value.join(', ')
          : cond.value == null
            ? ''
            : String(cond.value)
      );
    }
  };

  const handleRemoveRule = (index: number) => {
    setRules((prev) => prev.filter((_, i) => i !== index));
    if (editingRuleIdx === index) resetBuilder();
    else if (editingRuleIdx !== null && index < editingRuleIdx) {
      setEditingRuleIdx((prev) => (prev !== null ? prev - 1 : null));
    }
  };

  // --- Submit handlers per builder kind ---
  const submitRule = () => {
    if (!ruleUseCondition) {
      if (targetTool === '*') {
        setBuilderError(
          'Conditionless rules require a specific Target Tool (cannot apply unconditionally to *).'
        );
        return;
      }
      const unconditional: VisualRule = {
        name: ruleLabel.trim() || `${ruleEffect.toUpperCase()} ${targetTool}`,
        label: ruleLabel.trim() || undefined,
        action: targetTool,
        effect: ruleEffect,
        conditions: [],
      };
      setRules((prev) =>
        editingRuleIdx !== null
          ? prev.map((item, i) => (i === editingRuleIdx ? unconditional : item))
          : [...prev, unconditional]
      );
      resetBuilder();
      return;
    }

    if (!ruleField.trim()) {
      setBuilderError('Select or enter a parameter Field for this rule.');
      return;
    }
    const rawVal = ruleVal.trim();
    if (!rawVal) {
      setBuilderError('Enter a comparison Value for this rule.');
      return;
    }
    if (
      ['gt', 'gte', 'lt', 'lte'].includes(ruleOp) &&
      !Number.isFinite(Number(rawVal))
    ) {
      setBuilderError(`Operator "${ruleOp}" requires a numeric value.`);
      return;
    }

    let v: any = rawVal;
    if (ruleOp === 'in' || ruleOp === 'in_list') {
      if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
        try {
          const parsed = JSON.parse(rawVal);
          v = Array.isArray(parsed) ? parsed : rawVal;
        } catch {
          v = rawVal.split(',').map((s) => s.trim()).filter(Boolean);
        }
      } else {
        v = rawVal.split(',').map((s) => s.trim()).filter(Boolean);
      }
    } else if (!isNaN(Number(rawVal))) {
      v = Number(rawVal);
    }

    const nextRule: VisualRule = {
      name:
        ruleLabel.trim() ||
        `${ruleEffect.toUpperCase()} ${targetTool} on ${ruleField.trim()}`,
      label: ruleLabel.trim() || undefined,
      action: targetTool,
      effect: ruleEffect,
      conditions: [{ field: ruleField.trim(), operator: ruleOp, value: v }],
    };
    setRules((prev) =>
      editingRuleIdx !== null
        ? prev.map((item, i) => (i === editingRuleIdx ? nextRule : item))
        : [...prev, nextRule]
    );
    resetBuilder();
  };

  const submitSpendCap = () => {
    const tool = effectiveSpecificTool;
    const param = capParam.trim();
    if (!tool) {
      setBuilderError('Select at least one allowed tool first.');
      return;
    }
    if (!param) {
      setBuilderError('Enter a numeric parameter name (e.g. amount).');
      return;
    }
    const rawLimit = Number(capAmount);
    if (!Number.isFinite(rawLimit) || rawLimit <= 0) {
      setBuilderError('Spend cap limit must be greater than 0.');
      return;
    }
    const isCentsParam = param.toLowerCase().endsWith('_cents');
    const cents = Math.round(rawLimit * (isCentsParam ? 1 : 100));
    if (cents <= 0) {
      setBuilderError('Spend cap limit must convert to at least 1 cent.');
      return;
    }

    const existingShared: any[] = Array.isArray(parsedObj[tool]?.shared_caps)
      ? parsedObj[tool].shared_caps
      : [];
    if (capScope === 'instance') {
      const classCap = existingShared.find(
        (sc) => sc.scope === 'class' && sc.param === param && sc.window === capWindow
      );
      if (classCap && cents > classCap.limit_cents) {
        setBuilderError(
          `Instance cap cannot exceed Class-level cap (${fmtParamCapped(param, classCap.limit_cents)}) for ${param} (${capWindow}).`
        );
        return;
      }
    }

    updateConstraints((draft) => {
      const tr = (draft[tool] = { ...(draft[tool] || {}) });
      if (capScope === 'instance') {
        const params = (tr.params = { ...(tr.params || {}) });
        const prule = (params[param] = { ...(params[param] || {}) });
        prule[`${capWindow}_cents`] = cents;
      } else {
        const list: any[] = Array.isArray(tr.shared_caps) ? [...tr.shared_caps] : [];
        const filtered = list.filter(
          (c) => !(c.scope === capScope && c.param === param && c.window === capWindow)
        );
        filtered.push({
          scope: capScope,
          param,
          window: capWindow,
          limit_cents: cents,
        });
        tr.shared_caps = filtered;
      }
    });
    setCapAmount('');
    setBuilderError('');
  };

  const submitRateLimit = () => {
    const tool = effectiveSpecificTool;
    if (!tool) {
      setBuilderError('Select at least one allowed tool first.');
      return;
    }
    const maxNum = Number(rlMaxCalls.trim());
    const winNum = Number(rlWindowSec.trim());
    if (!Number.isInteger(maxNum) || maxNum <= 0 || !Number.isInteger(winNum) || winNum <= 0) {
      setBuilderError('Max Calls and Window (seconds) must be positive whole numbers.');
      return;
    }

    updateConstraints((draft) => {
      const tr = (draft[tool] = { ...(draft[tool] || {}) });
      if (rlScope === 'instance') {
        tr.rate_limit = { max_calls: maxNum, window_seconds: winNum };
      } else {
        const shared = Array.isArray(tr.shared_rate_limits)
          ? tr.shared_rate_limits.filter((s: any) => s?.scope !== 'class')
          : [];
        shared.push({ scope: 'class', max_calls: maxNum, window_seconds: winNum });
        tr.shared_rate_limits = shared;
      }
    });
    setRlMaxCalls('');
    setRlWindowSec('');
    setBuilderError('');
  };

  const submitSchedule = () => {
    const st = schedStart.trim();
    const et = schedEnd.trim();
    if (!isValidHHMM(st) || !isValidHHMM(et)) {
      setBuilderError('Schedule requires both Start and End in HH:MM (00:00–23:59 UTC).');
      return;
    }

    if (targetTool === '*') {
      const schedRule: VisualRule = {
        name: `Allow only ${st}–${et} UTC`,
        action: '*',
        effect: 'deny',
        conditions: [{ field: 'schedule', operator: 'outside_hours', value: `${st}-${et}` }],
      };
      setRules((prev) =>
        editingRuleIdx !== null
          ? prev.map((item, i) => (i === editingRuleIdx ? schedRule : item))
          : [...prev, schedRule]
      );
    } else {
      // Tool-specific schedule lives in constraints.time_window; clean up any
      // legacy editing rule if the operator switched from a rule edit.
      if (editingRuleIdx !== null) {
        setRules((prev) => prev.filter((_, i) => i !== editingRuleIdx));
      }
      updateConstraints((draft) => {
        const tr = (draft[targetTool] = { ...(draft[targetTool] || {}) });
        tr.time_window = { start: st, end: et, tz: 'UTC' };
      });
    }
    resetBuilder();
  };

  const handleSubmitBuilder = () => {
    setBuilderError('');
    if (kind === 'rule') submitRule();
    else if (kind === 'spend_cap') submitSpendCap();
    else if (kind === 'rate_limit') submitRateLimit();
    else submitSchedule();
  };

  // --- Flatten all active guardrails for display in one unified list ---
  const selectedSet = new Set(selectedTools);
  const orphaned = Object.keys(parsedObj).filter((t) => !selectedSet.has(t));

  type ConstraintItem = {
    key: string;
    badge: string;
    badgeCls: string;
    tool: string;
    summary: string;
    detail?: string;
    onEdit?: () => void;
    onRemove: () => void;
  };

  const constraintItems: ConstraintItem[] = [];
  for (const [toolName, conf] of Object.entries(parsedObj)) {
    if (!selectedSet.has(toolName) || !conf || typeof conf !== 'object') continue;

    if (conf.rate_limit?.max_calls && conf.rate_limit?.window_seconds) {
      constraintItems.push({
        key: `rl-inst-${toolName}`,
        badge: 'RATE LIMIT',
        badgeCls: 'bg-sky-500/15 text-sky-300',
        tool: toolName,
        summary: `Max ${conf.rate_limit.max_calls} calls / ${conf.rate_limit.window_seconds}s`,
        detail: 'Per Instance',
        onRemove: () => removeRateLimit(toolName, 'instance'),
      });
    }

    for (const srl of Array.isArray(conf.shared_rate_limits) ? conf.shared_rate_limits : []) {
      if (srl?.max_calls && srl?.window_seconds) {
        constraintItems.push({
          key: `rl-cls-${toolName}-${srl.scope}`,
          badge: 'RATE LIMIT',
          badgeCls: 'bg-sky-500/15 text-sky-300',
          tool: toolName,
          summary: `Max ${srl.max_calls} calls / ${srl.window_seconds}s`,
          detail: 'Across Class',
          onRemove: () => removeRateLimit(toolName, 'class'),
        });
      }
    }

    if (conf.time_window?.start && conf.time_window?.end) {
      constraintItems.push({
        key: `tw-${toolName}`,
        badge: 'SCHEDULE',
        badgeCls: 'bg-violet-500/15 text-violet-300',
        tool: toolName,
        summary: `Only ${conf.time_window.start}–${conf.time_window.end} UTC`,
        onEdit: () => {
          setKind('schedule');
          setEditingRuleIdx(null);
          setTargetTool(toolName);
          setSchedStart(conf.time_window.start);
          setSchedEnd(conf.time_window.end);
          setBuilderError('');
        },
        onRemove: () => removeTimeWindow(toolName),
      });
    }

    for (const [param, pconf] of Object.entries(conf.params || {}) as [string, any][]) {
      if (!pconf || typeof pconf !== 'object') continue;
      if (typeof pconf.max === 'number' && pconf.max > 0) {
        constraintItems.push({
          key: `pmax-${toolName}-${param}`,
          badge: 'MAX CAP',
          badgeCls: 'bg-rose-500/15 text-rose-300',
          tool: toolName,
          summary: `${param} ≤ ${pconf.max.toLocaleString('en-US')} per call`,
          onRemove: () => removeParamMax(toolName, param),
        });
      }
      for (const win of ['hourly', 'daily', 'monthly'] as const) {
        const cents = pconf[`${win}_cents`];
        if (typeof cents === 'number') {
          constraintItems.push({
            key: `pcap-${toolName}-${param}-${win}`,
            badge: 'SPEND CAP',
            badgeCls: 'bg-amber-500/15 text-amber-300',
            tool: toolName,
            summary: `${param} ≤ ${fmtParamCapped(param, cents)} / ${win}`,
            detail: 'Per Instance',
            onRemove: () => removeSpendCap(toolName, param, win, 'instance'),
          });
        }
      }
    }

    for (const sc of Array.isArray(conf.shared_caps) ? conf.shared_caps : []) {
      if (!sc?.param) continue;
      constraintItems.push({
        key: `scap-${toolName}-${sc.scope}-${sc.param}-${sc.window}`,
        badge: 'SPEND CAP',
        badgeCls: 'bg-amber-500/15 text-amber-300',
        tool: toolName,
        summary: `${sc.param} ≤ ${fmtParamCapped(sc.param, sc.limit_cents || 0)} / ${sc.window}`,
        detail: sc.scope === 'fleet' ? 'Fleet-wide' : 'Across Class',
        onRemove: () => removeSpendCap(toolName, sc.param, sc.window, sc.scope),
      });
    }
  }

  const indexedRules = useMemo(
    () =>
      rules.map((r, idx) => ({
        r,
        idx,
        isRedundantAllow: isRedundantAllowRule(r),
      })),
    [rules]
  );
  const redundantItems = useMemo(
    () => indexedRules.filter((x) => x.isRedundantAllow),
    [indexedRules]
  );
  const displayedRuleItems = showRedundantAllows
    ? indexedRules
    : indexedRules.filter((x) => !x.isRedundantAllow);

  const totalActiveCount = constraintItems.length + displayedRuleItems.length;

  return (
    <div className="space-y-4">
      {/* Unified Active Guardrails List */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-ink-secondary">
            Active Guardrails ({totalActiveCount})
          </span>
          {redundantItems.length > 0 && (
            <div className="flex items-center gap-2 text-[11px]">
              <span className="text-ink-secondary">
                {redundantItems.length} redundant allow{' '}
                {redundantItems.length === 1 ? 'rule' : 'rules'}
              </span>
              <button
                type="button"
                onClick={() => setShowRedundantAllows((v) => !v)}
                className="text-cyan-300 hover:underline"
              >
                {showRedundantAllows ? 'Hide' : 'Show'}
              </button>
              {canEdit && (
                <>
                  <span className="text-white/20">·</span>
                  <button
                    type="button"
                    onClick={() => {
                      setRules((prev) => prev.filter((r) => !isRedundantAllowRule(r)));
                      resetBuilder();
                    }}
                    className="text-rose-400 hover:underline"
                  >
                    Clean up
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {totalActiveCount > 0 ? (
          <div className="max-h-[240px] divide-y divide-white/[0.05] overflow-y-auto rounded-lg border border-white/[0.06] bg-white/[0.01]">
            {constraintItems.map((item) => (
              <div
                key={item.key}
                className="flex items-center justify-between gap-3 px-3 py-2.5 transition-colors hover:bg-white/[0.02]"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={cn(
                        'rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide',
                        item.badgeCls
                      )}
                    >
                      {item.badge}
                    </span>
                    <span className="font-mono text-xs font-semibold text-cyan-300">
                      {item.tool}
                    </span>
                    {item.detail && (
                      <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-ink-secondary">
                        {item.detail}
                      </span>
                    )}
                  </div>
                  <div className="font-mono text-[11px] text-ink-primary">{item.summary}</div>
                </div>
                {canEdit && (
                  <div className="flex shrink-0 items-center gap-1">
                    {item.onEdit && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={item.onEdit}
                        className="h-7 px-2 text-[11px] text-ink-secondary hover:bg-accent/15 hover:text-cyan-300"
                      >
                        <Settings2 className="mr-1 h-3 w-3" />
                        Edit
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={item.onRemove}
                      className="h-7 w-7 p-0 text-ink-secondary hover:bg-rose-500/10 hover:text-rose-400"
                      aria-label="Delete guardrail"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                )}
              </div>
            ))}

            {displayedRuleItems.map(({ r, idx, isRedundantAllow }) => {
              const firstCond = r.conditions?.[0];
              const isScheduleRule = firstCond && isTimeConditionOp(firstCond.operator);
              return (
                <div
                  key={`rule-${idx}`}
                  className={cn(
                    'flex items-center justify-between gap-3 px-3 py-2.5 transition-colors',
                    editingRuleIdx === idx ? 'bg-accent/[0.08]' : 'hover:bg-white/[0.02]'
                  )}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          'rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide',
                          isScheduleRule
                            ? 'bg-violet-500/15 text-violet-300'
                            : (r.effect || 'deny') === 'deny'
                              ? 'bg-rose-500/15 text-rose-300'
                              : 'bg-emerald-500/15 text-emerald-300'
                        )}
                      >
                        {isScheduleRule ? 'SCHEDULE' : r.effect || 'deny'}
                      </span>
                      <span className="font-mono text-xs font-semibold text-cyan-300">
                        {r.action}
                      </span>
                      {!selectedTools.includes(r.action) && r.action !== '*' && (
                        <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                          unchecked
                        </span>
                      )}
                      {isRedundantAllow && (
                        <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-ink-secondary">
                          covered by Allowed tools
                        </span>
                      )}
                      {(r.name || r.label) && !isScheduleRule && (
                        <span className="truncate text-xs text-ink-primary">
                          {r.name || r.label}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2 font-mono text-[11px] text-ink-secondary">
                      {(r.conditions || []).length > 0 ? (
                        (r.conditions || []).map((c, cIdx) => (
                          <span key={cIdx}>
                            {isTimeConditionOp(c.operator) ? (
                              <>
                                Only{' '}
                                <span className="text-ink-primary">
                                  {c.operator === 'outside_business_hours'
                                    ? '09:00–17:00 UTC'
                                    : `${c.value} UTC`}
                                </span>
                              </>
                            ) : (
                              <>
                                <span className="text-amber-300">{c.field}</span> {c.operator}{' '}
                                <span className="text-ink-primary">{JSON.stringify(c.value)}</span>
                              </>
                            )}
                          </span>
                        ))
                      ) : (
                        <span className="font-sans italic text-ink-secondary/70">
                          Always applies (no conditions)
                        </span>
                      )}
                    </div>
                  </div>
                  {canEdit && (
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => handleEditRule(idx)}
                        className="h-7 px-2 text-[11px] text-ink-secondary hover:bg-accent/15 hover:text-cyan-300"
                      >
                        <Settings2 className="mr-1 h-3 w-3" />
                        Edit
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => handleRemoveRule(idx)}
                        className="h-7 w-7 p-0 text-ink-secondary hover:bg-rose-500/10 hover:text-rose-400"
                        aria-label="Delete rule"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="py-1 text-xs text-ink-secondary">
            No guardrails configured yet. Tool access is governed by Allowed Tools on the left.
          </p>
        )}
      </div>

      {orphaned.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/20 bg-amber-500/[0.07] px-3 py-2 text-[11px] text-amber-300/90">
          <span>
            Unused limits on disallowed tool{orphaned.length > 1 ? 's' : ''} ({orphaned.join(', ')})
            will be pruned on save.
          </span>
          <button
            type="button"
            onClick={() =>
              setConstraintsJson(
                JSON.stringify(
                  Object.fromEntries(
                    Object.entries(parsedObj).filter(([t]) => selectedSet.has(t))
                  ),
                  null,
                  2
                )
              )
            }
            className="shrink-0 font-medium text-amber-200 underline hover:text-white"
          >
            Clear now
          </button>
        </div>
      )}

      {/* Unified Add Guardrail Builder */}
      {canEdit && (
        <div className="space-y-3 border-t border-white/[0.06] pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-ink-primary">
              {editingRuleIdx !== null
                ? `Editing Guardrail #${editingRuleIdx + 1}`
                : 'Add Guardrail'}
            </span>
            {editingRuleIdx !== null && (
              <button
                type="button"
                onClick={resetBuilder}
                className="text-xs text-ink-secondary underline hover:text-white"
              >
                Cancel edit
              </button>
            )}
          </div>

          {/* Guardrail Type Selector */}
          <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-[#0f1622] p-1 sm:grid-cols-4">
            {[
              { id: 'rule', label: 'Block Rule', icon: ShieldBan },
              { id: 'spend_cap', label: 'Spend Cap', icon: DollarSign },
              { id: 'rate_limit', label: 'Rate Limit', icon: Gauge },
              { id: 'schedule', label: 'Schedule', icon: Clock },
            ].map((item) => {
              const Icon = item.icon;
              const active = kind === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => switchKind(item.id as GuardrailKind)}
                  className={cn(
                    'flex items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium transition-colors cursor-pointer',
                    active
                      ? 'bg-white/[0.1] text-white'
                      : 'text-ink-secondary hover:text-ink-primary'
                  )}
                >
                  <Icon className={cn('h-3.5 w-3.5', active && 'text-accent')} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          {/* 1. Block Rule Builder */}
          {kind === 'rule' && (
            <div className="space-y-3">
              <div
                className={cn(
                  'grid grid-cols-1 gap-3',
                  editingRuleIdx !== null && ruleEffect === 'allow'
                    ? 'sm:grid-cols-3'
                    : 'sm:grid-cols-2'
                )}
              >
                <div>
                  <div className="flex min-h-[16px] items-center">
                    <Label htmlFor={`${formId}-rule-tool`} className="text-xs text-ink-secondary">
                      Target Tool
                    </Label>
                  </div>
                  <select
                    id={`${formId}-rule-tool`}
                    value={targetTool}
                    onChange={(e) => {
                      const nextTool = e.target.value;
                      setTargetTool(nextTool);
                      setRuleField('');
                      setRuleCustomField(false);
                      if (nextTool === '*') setRuleUseCondition(true);
                    }}
                    className={EDITOR_SELECT_CLS}
                  >
                    <option value="*">* (All Allowed Tools)</option>
                    {selectedTools.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>

                {editingRuleIdx !== null && ruleEffect === 'allow' && (
                  <div>
                    <div className="flex min-h-[16px] items-center">
                      <Label
                        htmlFor={`${formId}-rule-effect`}
                        className="text-xs text-ink-secondary"
                      >
                        Effect
                      </Label>
                    </div>
                    <select
                      id={`${formId}-rule-effect`}
                      value={ruleEffect}
                      onChange={(e) => setRuleEffect(e.target.value as 'deny' | 'allow')}
                      className={EDITOR_SELECT_CLS}
                    >
                      <option value="deny">Deny</option>
                      <option value="allow">Allow (legacy)</option>
                    </select>
                  </div>
                )}

                <div>
                  <div className="flex min-h-[16px] items-center">
                    <Label htmlFor={`${formId}-rule-label`} className="text-xs text-ink-secondary">
                      Rule Label
                    </Label>
                  </div>
                  <Input
                    id={`${formId}-rule-label`}
                    value={ruleLabel}
                    onChange={(e) => setRuleLabel(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.preventDefault();
                    }}
                    placeholder="e.g. Block large transfers"
                    className={EDITOR_INPUT_CLS}
                  />
                </div>
              </div>

              <div className="space-y-2.5 pt-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-ink-secondary">
                    {ruleEffect === 'allow' ? 'Allow when' : 'Block when'}
                  </span>
                  {targetTool !== '*' && (
                    <label className="flex cursor-pointer select-none items-center gap-2 text-xs text-ink-secondary">
                      <Checkbox
                        checked={!ruleUseCondition}
                        onCheckedChange={(checked) => setRuleUseCondition(!checked)}
                        className="border-white/25 data-[state=checked]:border-accent data-[state=checked]:bg-accent"
                      />
                      Always block tool (no condition)
                    </label>
                  )}
                </div>

                {ruleUseCondition ? (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div>
                      <div className="flex min-h-[16px] items-center justify-between">
                        <Label
                          htmlFor={`${formId}-rule-field`}
                          className="text-xs text-ink-secondary"
                        >
                          Field
                        </Label>
                        {ruleToolProps.length > 0 && ruleCustomField && (
                          <button
                            type="button"
                            onClick={() => {
                              setRuleCustomField(false);
                              setRuleField('');
                            }}
                            className="text-[11px] leading-none text-cyan-300 hover:underline"
                          >
                            Choose from list
                          </button>
                        )}
                      </div>
                      {ruleToolProps.length > 0 && !ruleCustomField ? (
                        <select
                          id={`${formId}-rule-field`}
                          value={ruleField}
                          onChange={(e) => {
                            if (e.target.value === '__custom__') {
                              setRuleCustomField(true);
                              setRuleField('');
                            } else {
                              setRuleField(e.target.value);
                            }
                          }}
                          className={EDITOR_SELECT_CLS}
                        >
                          <option value="">Select parameter...</option>
                          {ruleToolProps.map((p) => (
                            <option key={p} value={p}>
                              {p}
                            </option>
                          ))}
                          {ruleField && !ruleToolProps.includes(ruleField) && (
                            <option value={ruleField}>{ruleField}</option>
                          )}
                          <option value="__custom__">Custom field...</option>
                        </select>
                      ) : (
                        <Input
                          id={`${formId}-rule-field`}
                          value={ruleField}
                          onChange={(e) => setRuleField(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') e.preventDefault();
                          }}
                          placeholder="e.g. amount, to"
                          className={EDITOR_INPUT_CLS}
                        />
                      )}
                    </div>

                    <div>
                      <div className="flex min-h-[16px] items-center">
                        <Label htmlFor={`${formId}-rule-op`} className="text-xs text-ink-secondary">
                          Operator
                        </Label>
                      </div>
                      <select
                        id={`${formId}-rule-op`}
                        value={ruleOp}
                        onChange={(e) => setRuleOp(e.target.value as RuleCondition['operator'])}
                        className={EDITOR_SELECT_CLS}
                      >
                        {conditionOperators.map((op) => (
                          <option key={op.value} value={op.value}>
                            {op.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <div className="flex min-h-[16px] items-center">
                        <Label
                          htmlFor={`${formId}-rule-val`}
                          className="text-xs text-ink-secondary"
                        >
                          Value
                        </Label>
                      </div>
                      <Input
                        id={`${formId}-rule-val`}
                        value={ruleVal}
                        onChange={(e) => setRuleVal(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleSubmitBuilder();
                          }
                        }}
                        placeholder={
                          ruleOp === 'in' || ruleOp === 'in_list'
                            ? 'USD, EUR'
                            : ruleOp === 'regex_deny' || ruleOp === 'regex_allow'
                              ? 'e.g. ^PAY-[0-9]+$'
                              : 'e.g. 500'
                        }
                        className={EDITOR_INPUT_CLS}
                      />
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-ink-secondary">
                    Unconditionally blocks{' '}
                    <span className="font-mono text-cyan-300">{targetTool}</span> regardless of
                    arguments.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* 2. Spend Cap Builder */}
          {kind === 'spend_cap' && (
            <div className="space-y-3">
              {selectedTools.length === 0 ? (
                <p className="text-xs text-ink-secondary">
                  Select one or more Allowed Tools on the left before adding a spend cap.
                </p>
              ) : (
                <>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <div className="flex min-h-[16px] items-center">
                        <Label
                          htmlFor={`${formId}-cap-tool`}
                          className="text-xs text-ink-secondary"
                        >
                          Target Tool
                        </Label>
                      </div>
                      <select
                        id={`${formId}-cap-tool`}
                        value={effectiveSpecificTool}
                        onChange={(e) => setTargetTool(e.target.value)}
                        className={EDITOR_SELECT_CLS}
                      >
                        {selectedTools.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <div className="flex min-h-[16px] items-center">
                        <Label
                          htmlFor={`${formId}-cap-param`}
                          className="text-xs text-ink-secondary"
                        >
                          Numeric Parameter
                        </Label>
                      </div>
                      {numericParamsForSpecificTool.length > 0 ? (
                        <select
                          id={`${formId}-cap-param`}
                          value={capParam}
                          onChange={(e) => setCapParam(e.target.value)}
                          className={EDITOR_SELECT_CLS}
                        >
                          {numericParamsForSpecificTool.map((p) => (
                            <option key={p} value={p}>
                              {p}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <Input
                          id={`${formId}-cap-param`}
                          value={capParam}
                          onChange={(e) => setCapParam(e.target.value)}
                          placeholder="e.g. amount"
                          className={EDITOR_INPUT_CLS}
                        />
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div>
                      <div className="flex min-h-[16px] items-center">
                        <Label
                          htmlFor={`${formId}-cap-window`}
                          className="text-xs text-ink-secondary"
                        >
                          Window
                        </Label>
                      </div>
                      <select
                        id={`${formId}-cap-window`}
                        value={capWindow}
                        onChange={(e) => setCapWindow(e.target.value as any)}
                        className={EDITOR_SELECT_CLS}
                      >
                        <option value="daily">Daily</option>
                        <option value="hourly">Hourly</option>
                        <option value="monthly">Monthly</option>
                      </select>
                    </div>

                    <div>
                      <div className="flex min-h-[16px] items-center">
                        <Label
                          htmlFor={`${formId}-cap-scope`}
                          className="text-xs text-ink-secondary"
                        >
                          Scope
                        </Label>
                      </div>
                      <select
                        id={`${formId}-cap-scope`}
                        value={capScope}
                        onChange={(e) => setCapScope(e.target.value as any)}
                        className={EDITOR_SELECT_CLS}
                      >
                        <option value="instance">Per Instance</option>
                        <option value="class">Across Class</option>
                      </select>
                    </div>

                    <div>
                      <div className="flex min-h-[16px] items-center">
                        <Label
                          htmlFor={`${formId}-cap-amount`}
                          className="text-xs text-ink-secondary"
                        >
                          {capParam.toLowerCase().endsWith('_cents') ? 'Cap (cents)' : 'Spend Cap'}
                        </Label>
                      </div>
                      <Input
                        id={`${formId}-cap-amount`}
                        type="number"
                        value={capAmount}
                        onChange={(e) => setCapAmount(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleSubmitBuilder();
                          }
                        }}
                        placeholder={
                          capParam.toLowerCase().endsWith('_cents') ? 'e.g. 50000' : 'e.g. 500'
                        }
                        className={EDITOR_INPUT_CLS}
                      />
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* 3. Rate Limit Builder */}
          {kind === 'rate_limit' && (
            <div className="space-y-3">
              {selectedTools.length === 0 ? (
                <p className="text-xs text-ink-secondary">
                  Select one or more Allowed Tools on the left before adding a rate limit.
                </p>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                  <div>
                    <div className="flex min-h-[16px] items-center">
                      <Label htmlFor={`${formId}-rl-tool`} className="text-xs text-ink-secondary">
                        Target Tool
                      </Label>
                    </div>
                    <select
                      id={`${formId}-rl-tool`}
                      value={effectiveSpecificTool}
                      onChange={(e) => setTargetTool(e.target.value)}
                      className={EDITOR_SELECT_CLS}
                    >
                      {selectedTools.map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <div className="flex min-h-[16px] items-center">
                      <Label htmlFor={`${formId}-rl-scope`} className="text-xs text-ink-secondary">
                        Scope
                      </Label>
                    </div>
                    <select
                      id={`${formId}-rl-scope`}
                      value={rlScope}
                      onChange={(e) => setRlScope(e.target.value as any)}
                      className={EDITOR_SELECT_CLS}
                    >
                      <option value="instance">Per Instance</option>
                      <option value="class">Across Class</option>
                    </select>
                  </div>

                  <div>
                    <div className="flex min-h-[16px] items-center">
                      <Label htmlFor={`${formId}-rl-max`} className="text-xs text-ink-secondary">
                        Max Calls
                      </Label>
                    </div>
                    <Input
                      id={`${formId}-rl-max`}
                      type="number"
                      value={rlMaxCalls}
                      onChange={(e) => setRlMaxCalls(e.target.value)}
                      placeholder="e.g. 10"
                      className={EDITOR_INPUT_CLS}
                    />
                  </div>

                  <div>
                    <div className="flex min-h-[16px] items-center">
                      <Label htmlFor={`${formId}-rl-win`} className="text-xs text-ink-secondary">
                        Window (sec)
                      </Label>
                    </div>
                    <Input
                      id={`${formId}-rl-win`}
                      type="number"
                      value={rlWindowSec}
                      onChange={(e) => setRlWindowSec(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          handleSubmitBuilder();
                        }
                      }}
                      placeholder="e.g. 60"
                      className={EDITOR_INPUT_CLS}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 4. Schedule Builder (Single Unified Place) */}
          {kind === 'schedule' && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div>
                  <div className="flex min-h-[16px] items-center">
                    <Label htmlFor={`${formId}-sched-tool`} className="text-xs text-ink-secondary">
                      Target Tool
                    </Label>
                  </div>
                  <select
                    id={`${formId}-sched-tool`}
                    value={targetTool}
                    onChange={(e) => setTargetTool(e.target.value)}
                    className={EDITOR_SELECT_CLS}
                  >
                    <option value="*">* (All Allowed Tools)</option>
                    {selectedTools.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <div className="flex min-h-[16px] items-center">
                    <Label htmlFor={`${formId}-sched-start`} className="text-xs text-ink-secondary">
                      Allowed Start (UTC)
                    </Label>
                  </div>
                  <Input
                    id={`${formId}-sched-start`}
                    value={schedStart}
                    onChange={(e) => setSchedStart(e.target.value)}
                    placeholder="09:00"
                    className={EDITOR_INPUT_CLS}
                  />
                </div>

                <div>
                  <div className="flex min-h-[16px] items-center justify-between">
                    <Label htmlFor={`${formId}-sched-end`} className="text-xs text-ink-secondary">
                      Allowed End (UTC)
                    </Label>
                    <button
                      type="button"
                      onClick={() => {
                        setSchedStart('09:00');
                        setSchedEnd('17:00');
                      }}
                      className="text-[11px] leading-none text-cyan-300 hover:underline"
                    >
                      09:00–17:00
                    </button>
                  </div>
                  <Input
                    id={`${formId}-sched-end`}
                    value={schedEnd}
                    onChange={(e) => setSchedEnd(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleSubmitBuilder();
                      }
                    }}
                    placeholder="17:00"
                    className={EDITOR_INPUT_CLS}
                  />
                </div>
              </div>
            </div>
          )}

          {builderError && (
            <div className="rounded-md border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {builderError}
            </div>
          )}

          <Button
            type="button"
            onClick={handleSubmitBuilder}
            disabled={
              (kind === 'spend_cap' || kind === 'rate_limit') && selectedTools.length === 0
            }
            className="h-9 w-full border border-accent/35 bg-accent/15 text-xs font-medium text-cyan-200 hover:bg-accent/25 disabled:opacity-40"
          >
            {editingRuleIdx !== null ? (
              <>
                <Check className="mr-1.5 h-3.5 w-3.5" /> Update Guardrail
              </>
            ) : (
              <>
                <Plus className="mr-1.5 h-3.5 w-3.5" />
                {kind === 'rule'
                  ? 'Add Block Rule'
                  : kind === 'spend_cap'
                    ? 'Add Spend Cap'
                    : kind === 'rate_limit'
                      ? 'Add Rate Limit'
                      : 'Set Allowed Schedule'}
              </>
            )}
          </Button>
        </div>
      )}
    </div>
  );
}
