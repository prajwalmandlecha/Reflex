'use client';

import { useId, useMemo, useState } from 'react';
import { Check, Plus, Settings2, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { BankTool, RuleCondition, VisualRule } from '@/lib/types';
import {
  EDITOR_INPUT_CLS,
  EDITOR_SELECT_CLS,
  getConditionOperators,
  isRedundantAllowRule,
  isTimeConditionOp,
} from './utils';

interface RulesTabProps {
  canEdit: boolean;
  selectedTools: string[];
  tools: BankTool[];
  rules: VisualRule[];
  setRules: React.Dispatch<React.SetStateAction<VisualRule[]>>;
}

export function RulesTab({
  canEdit,
  selectedTools,
  tools,
  rules,
  setRules,
}: RulesTabProps) {
  const formId = useId();

  const [ruleTool, setRuleTool] = useState<string>('*');
  const [ruleLabel, setRuleLabel] = useState<string>('');
  const [ruleEffect, setRuleEffect] = useState<'deny' | 'allow'>('deny');
  const [ruleUseCondition, setRuleUseCondition] = useState<boolean>(true);
  const [ruleField, setRuleField] = useState<string>('');
  const [ruleOp, setRuleOp] = useState<RuleCondition['operator']>('gt');
  const [ruleVal, setRuleVal] = useState<string>('');
  const [ruleError, setRuleError] = useState<string>('');
  const [editingRuleIdx, setEditingRuleIdx] = useState<number | null>(null);
  const [showRedundantAllows, setShowRedundantAllows] = useState<boolean>(false);
  const [ruleCustomField, setRuleCustomField] = useState<boolean>(false);

  const ruleToolMeta = useMemo(
    () => (ruleTool === '*' ? null : tools.find((t) => t.name === ruleTool)),
    [tools, ruleTool]
  );

  const ruleToolProps = useMemo(() => {
    if (ruleTool === '*') {
      const scopedTools =
        selectedTools.length > 0
          ? tools.filter((t) => selectedTools.includes(t.name))
          : tools;
      const propSet = new Set<string>();
      for (const t of scopedTools) {
        const schema = (t.input_schema || {}) as Record<string, any>;
        const props = (schema.properties || {}) as Record<string, any>;
        Object.keys(props).forEach((k) => propSet.add(k));
      }
      return Array.from(propSet).sort();
    }
    if (!ruleToolMeta?.input_schema) return [];
    const schema = ruleToolMeta.input_schema as Record<string, any>;
    const props = (schema.properties || {}) as Record<string, any>;
    return Object.keys(props);
  }, [ruleTool, ruleToolMeta, selectedTools, tools]);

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

  const editingMultiConditionRule =
    editingRuleIdx !== null && (rules[editingRuleIdx]?.conditions?.length || 0) > 1;

  const conditionOperators = useMemo(() => getConditionOperators(ruleOp), [ruleOp]);

  const resetRuleBuilder = () => {
    setEditingRuleIdx(null);
    setRuleTool('*');
    setRuleLabel('');
    setRuleEffect('deny');
    setRuleUseCondition(true);
    setRuleField('');
    setRuleCustomField(false);
    setRuleOp('gt');
    setRuleVal('');
    setRuleError('');
  };

  const handleEditRule = (index: number) => {
    const r = rules[index];
    if (!r) return;
    setEditingRuleIdx(index);
    setRuleTool(r.action || '*');
    setRuleLabel(r.name || r.label || '');
    setRuleEffect((r.effect as 'deny' | 'allow') || 'deny');
    const cond = r.conditions && r.conditions.length > 0 ? r.conditions[0] : null;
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
      if (Array.isArray(cond.value)) {
        setRuleVal(cond.value.join(', '));
      } else if (cond.value === null || cond.value === undefined) {
        setRuleVal('');
      } else {
        setRuleVal(String(cond.value));
      }
    }
    setRuleError('');
  };

  const handleAddRule = () => {
    setRuleError('');
    if (!ruleUseCondition) {
      if (ruleTool === '*') {
        setRuleError(
          'Conditionless rules require a specific Target Tool (cannot apply unconditionally to *).'
        );
        return;
      }
      const unconditionalRule: VisualRule = {
        name: ruleLabel.trim() || `${ruleEffect.toUpperCase()} ${ruleTool}`,
        label: ruleLabel.trim() || undefined,
        action: ruleTool,
        effect: ruleEffect,
        conditions: [],
      };
      if (editingRuleIdx !== null) {
        setRules((prev) =>
          prev.map((item, i) => (i === editingRuleIdx ? unconditionalRule : item))
        );
      } else {
        setRules((prev) => [...prev, unconditionalRule]);
      }
      resetRuleBuilder();
      return;
    }

    const isTimeOp = isTimeConditionOp(ruleOp);
    if (!isTimeOp && !ruleField.trim()) {
      setRuleError('Select or enter a parameter Field for this condition.');
      return;
    }
    const rawVal = ruleVal.trim();
    if (ruleOp !== 'outside_business_hours' && !rawVal) {
      setRuleError('Enter a comparison Value for this condition.');
      return;
    }

    if (
      ruleOp === 'outside_hours' &&
      !/^\s*([01]\d|2[0-3]):[0-5]\d\s*-\s*([01]\d|2[0-3]):[0-5]\d\s*$/.test(rawVal)
    ) {
      setRuleError('outside_hours value must be HH:MM-HH:MM (e.g. 09:00-17:00).');
      return;
    }

    if (
      ['gt', 'gte', 'lt', 'lte'].includes(ruleOp) &&
      (rawVal === '' || !Number.isFinite(Number(rawVal)))
    ) {
      setRuleError(`Operator "${ruleOp}" requires a numeric value.`);
      return;
    }

    let v: any = rawVal;
    if (ruleOp === 'in' || ruleOp === 'in_list') {
      if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
        try {
          const parsed = JSON.parse(rawVal);
          v = Array.isArray(parsed) ? parsed : rawVal;
        } catch {
          v = rawVal
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
        }
      } else {
        v = rawVal
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean);
      }
    } else if (rawVal !== '' && !isNaN(Number(rawVal)) && !isTimeOp) {
      v = Number(rawVal);
    }

    const newRule: VisualRule = {
      name:
        ruleLabel.trim() ||
        `${ruleEffect.toUpperCase()} ${ruleTool} on ${isTimeOp ? 'UTC hours' : ruleField.trim()}`,
      label: ruleLabel.trim() || undefined,
      action: ruleTool,
      effect: ruleEffect,
      conditions: [
        {
          field: isTimeOp ? 'schedule' : ruleField.trim(),
          operator: ruleOp,
          value: v,
        },
      ],
    };

    if (editingRuleIdx !== null) {
      setRules((prev) => prev.map((item, i) => (i === editingRuleIdx ? newRule : item)));
    } else {
      setRules((prev) => [...prev, newRule]);
    }
    resetRuleBuilder();
  };

  const handleRemoveRule = (index: number) => {
    setRules((prev) => prev.filter((_, i) => i !== index));
    if (editingRuleIdx === index) resetRuleBuilder();
    else if (editingRuleIdx !== null && index < editingRuleIdx) {
      setEditingRuleIdx((prev) => (prev !== null ? prev - 1 : null));
    }
  };

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-ink-secondary">
            {showRedundantAllows ? 'All Rules' : 'Block & Condition Rules'} (
            {displayedRuleItems.length})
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
                      resetRuleBuilder();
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

        {displayedRuleItems.length > 0 ? (
          <div className="max-h-[210px] divide-y divide-white/[0.05] overflow-y-auto rounded-lg border border-white/[0.06] bg-white/[0.01]">
            {displayedRuleItems.map(({ r, idx, isRedundantAllow }) => (
              <div
                key={idx}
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
                        (r.effect || 'deny') === 'deny'
                          ? 'bg-rose-500/15 text-rose-300'
                          : 'bg-emerald-500/15 text-emerald-300'
                      )}
                    >
                      {r.effect || 'deny'}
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
                    {(r.name || r.label) && (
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
                              <span className="text-amber-300">{c.operator}</span>{' '}
                              <span className="text-ink-primary">
                                {c.operator === 'outside_business_hours'
                                  ? '09:00-17:00 UTC'
                                  : JSON.stringify(c.value)}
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
                      title="Edit rule"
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
                      title="Delete rule"
                      aria-label="Delete rule"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <p className="py-1 text-xs text-ink-secondary">
            No block conditions configured yet. Tool access is governed on the left.
          </p>
        )}
      </div>

      {/* Flat Rule Builder Form */}
      {canEdit && (
        <div className="space-y-3 border-t border-white/[0.06] pt-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-ink-primary">
              {editingRuleIdx !== null ? `Editing Rule #${editingRuleIdx + 1}` : 'Add Block Rule'}
            </span>
            {editingRuleIdx !== null && (
              <button
                type="button"
                onClick={resetRuleBuilder}
                className="text-xs text-ink-secondary underline hover:text-white"
              >
                Cancel edit
              </button>
            )}
          </div>

          {editingMultiConditionRule && (
            <div className="rounded-md border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-300">
              This imported rule has {rules[editingRuleIdx!]?.conditions?.length} conditions;
              updating via this form replaces them with a single condition.
            </div>
          )}

          <div
            className={cn(
              'grid grid-cols-1 gap-3',
              editingRuleIdx !== null && ruleEffect === 'allow'
                ? 'sm:grid-cols-3'
                : 'sm:grid-cols-2'
            )}
          >
            <div>
              <Label htmlFor={`${formId}-rule-tool`} className="block text-xs text-ink-secondary">
                Target Tool
              </Label>
              <select
                id={`${formId}-rule-tool`}
                value={ruleTool}
                onChange={(e) => {
                  const nextTool = e.target.value;
                  setRuleTool(nextTool);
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
                <Label htmlFor={`${formId}-rule-effect`} className="block text-xs text-ink-secondary">
                  Effect
                </Label>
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
              <Label htmlFor={`${formId}-rule-label`} className="block text-xs text-ink-secondary">
                Rule Label
              </Label>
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
              {ruleTool !== '*' && (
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
                    <Label htmlFor={`${formId}-rule-field`} className="text-xs text-ink-secondary">
                      {isTimeConditionOp(ruleOp) ? 'Schedule' : 'Field'}
                    </Label>
                    {!isTimeConditionOp(ruleOp) && ruleToolProps.length > 0 && ruleCustomField && (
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
                  {isTimeConditionOp(ruleOp) ? (
                    <Input
                      id={`${formId}-rule-field`}
                      value="UTC clock"
                      disabled
                      className={EDITOR_INPUT_CLS}
                    />
                  ) : ruleToolProps.length > 0 && !ruleCustomField ? (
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
                    onChange={(e) => {
                      const nextOp = e.target.value as RuleCondition['operator'];
                      setRuleOp(nextOp);
                      if (nextOp === 'outside_business_hours') {
                        setRuleVal('09:00-17:00');
                      } else if (ruleOp === 'outside_business_hours') {
                        setRuleVal('');
                      }
                    }}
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
                    <Label htmlFor={`${formId}-rule-val`} className="text-xs text-ink-secondary">
                      Value
                    </Label>
                  </div>
                  <Input
                    id={`${formId}-rule-val`}
                    value={ruleOp === 'outside_business_hours' ? '09:00-17:00 UTC' : ruleVal}
                    onChange={(e) => setRuleVal(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddRule();
                      }
                    }}
                    disabled={ruleOp === 'outside_business_hours'}
                    placeholder={
                      ruleOp === 'outside_hours'
                        ? '09:00-17:00'
                        : ruleOp === 'in' || ruleOp === 'in_list'
                          ? 'USD, EUR'
                          : ruleOp === 'regex_deny' || ruleOp === 'regex_allow'
                            ? 'e.g. ^PAY-[0-9]+$'
                            : 'e.g. 50000'
                    }
                    className={EDITOR_INPUT_CLS}
                  />
                </div>
              </div>
            ) : (
              <p className="text-xs text-ink-secondary">
                Unconditionally blocks{' '}
                <span className="font-mono text-cyan-300">{ruleTool}</span> regardless of
                arguments.
              </p>
            )}
          </div>

          {ruleError && (
            <div className="rounded-md border border-rose-500/25 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {ruleError}
            </div>
          )}

          <Button
            type="button"
            onClick={handleAddRule}
            className="h-9 w-full border border-accent/35 bg-accent/15 text-xs font-medium text-cyan-200 hover:bg-accent/25"
          >
            {editingRuleIdx !== null ? (
              <>
                <Check className="mr-1.5 h-3.5 w-3.5" /> Update Rule
              </>
            ) : (
              <>
                <Plus className="mr-1.5 h-3.5 w-3.5" /> Add Block Rule
              </>
            )}
          </Button>
        </div>
      )}
    </div>
  );
}
