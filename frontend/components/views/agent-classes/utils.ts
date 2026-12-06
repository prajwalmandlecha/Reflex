import type { RuleCondition, VisualRule } from '@/lib/types';

export const EDITOR_SELECT_CLS =
  "mt-1.5 h-9 w-full appearance-none rounded-md border border-white/[0.08] bg-[#0f1622] bg-[url('data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A//www.w3.org/2000/svg%22%20width%3D%2214%22%20height%3D%2214%22%20viewBox%3D%220%200%2024%2024%22%20fill%3D%22none%22%20stroke%3D%22%238b96a3%22%20stroke-width%3D%222%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%3E%3Cpath%20d%3D%22m6%209%206%206%206-6%22/%3E%3C/svg%3E')] bg-[length:14px_14px] bg-[right_0.65rem_center] bg-no-repeat pl-2.5 pr-8 font-sans text-xs leading-tight text-ink-primary transition-colors focus:border-accent focus:outline-none disabled:opacity-40";

export const EDITOR_INPUT_CLS =
  'mt-1.5 h-9 border-white/[0.08] bg-[#0f1622] py-1.5 font-mono text-xs leading-tight text-white placeholder:text-ink-secondary/50 focus-visible:border-accent disabled:opacity-40';

export function fmtCapped(cents: number): string {
  // Unit-neutral: caps apply to any numeric param (money or otherwise), so no
  // currency symbol — just the major-unit value.
  return (cents / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
}

export function fmtParamCapped(param: string, cents: number): string {
  if (param.toLowerCase().endsWith('_cents')) {
    return `${cents.toLocaleString('en-US')} cents`;
  }
  return fmtCapped(cents);
}

// Render a class's default constraints as human-readable chips instead of raw JSON.
export function constraintChips(
  constraints: Record<string, unknown>
): { tool: string; chips: string[] }[] {
  return Object.entries(constraints || {}).map(([tool, ruleRaw]) => {
    const rule = (ruleRaw && typeof ruleRaw === 'object' ? ruleRaw : {}) as Record<string, any>;
    const chips: string[] = [];

    if (rule.rate_limit && typeof rule.rate_limit === 'object') {
      const rl = rule.rate_limit;
      if (rl.max_calls && rl.window_seconds) {
        chips.push(`${rl.max_calls} calls/${rl.window_seconds}s`);
      }
    }

    for (const srl of Array.isArray(rule.shared_rate_limits) ? rule.shared_rate_limits : []) {
      if (!srl || typeof srl !== 'object') continue;
      if (srl.max_calls && srl.window_seconds) {
        chips.push(`${srl.scope || 'class'} ≤ ${srl.max_calls} calls/${srl.window_seconds}s`);
      }
    }

    for (const sc of Array.isArray(rule.shared_caps) ? rule.shared_caps : []) {
      if (!sc || typeof sc !== 'object') continue;
      chips.push(
        `${sc.scope || 'class'} ${sc.window || 'daily'} ${sc.param} ≤ ${fmtParamCapped(sc.param || '', sc.limit_cents || 0)}`
      );
    }

    for (const [param, pruleRaw] of Object.entries(rule.params || {})) {
      const prule = (pruleRaw && typeof pruleRaw === 'object' ? pruleRaw : {}) as Record<string, any>;
      if (typeof prule.max === 'number' && prule.max > 0) {
        chips.push(`${param} ≤ ${prule.max.toLocaleString('en-US')}/call`);
      }
      if (typeof prule.daily_cents === 'number') {
        chips.push(`${param} daily ≤ ${fmtParamCapped(param, prule.daily_cents)}`);
      }
      if (typeof prule.hourly_cents === 'number') {
        chips.push(`${param} hourly ≤ ${fmtParamCapped(param, prule.hourly_cents)}`);
      }
      if (typeof prule.monthly_cents === 'number') {
        chips.push(`${param} monthly ≤ ${fmtParamCapped(param, prule.monthly_cents)}`);
      }
    }

    const tw = rule.time_window;
    if (tw && typeof tw === 'object' && tw.start && tw.end) {
      chips.push(`only ${tw.start}–${tw.end} UTC`);
    }

    return { tool, chips };
  });
}

export function isValidHHMM(s: string): boolean {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
}

export function isTimeConditionOp(op: RuleCondition['operator']): boolean {
  return op === 'outside_hours' || op === 'outside_business_hours';
}

export function isRedundantAllowRule(r: VisualRule): boolean {
  return (r.effect || 'deny') === 'allow' && (!r.conditions || r.conditions.length === 0);
}

export function getConditionOperators(
  currentOp: RuleCondition['operator']
): { value: RuleCondition['operator']; label: string }[] {
  return [
    { value: 'eq', label: '= Equals' },
    { value: 'ne', label: '!= Not equals' },
    { value: 'gt', label: '> Greater than' },
    { value: 'gte', label: '>= Greater or equal' },
    { value: 'lt', label: '< Less than' },
    { value: 'lte', label: '<= Less or equal' },
    { value: 'in', label: 'in List (comma-separated)' },
    { value: 'contains', label: 'contains Substring' },
    { value: 'regex_deny', label: 'matches regex (block)' },
    { value: 'regex_allow', label: 'not matching regex (allowlist)' },
    ...(currentOp === 'in_list'
      ? [{ value: 'in_list' as const, label: 'in named list (legacy)' }]
      : []),
    { value: 'outside_hours', label: 'outside hours (UTC HH:MM-HH:MM)' },
    { value: 'outside_business_hours', label: 'outside business hours (09:00-17:00 UTC)' },
  ];
}
