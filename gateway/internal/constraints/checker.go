// Package constraints evaluates per-tool operational caps. Stateless rules
// (time windows) are enforced by OPA Rego (the tool's constraints are passed
// into the policy input); this package handles per-parameter ceilings and
// expresses stateful counters (rate limits, per-parameter spend caps) as
// spend.Entry values committed atomically in a single Redis Lua script (see
// the spend package), so denied calls never consume budget (G4) and there is
// no read-then-write race between governance stages.
package constraints

import (
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/agp/gateway/internal/configcache"
	"github.com/agp/gateway/internal/deny"
	"github.com/agp/gateway/internal/spend"
)

// Checker evaluates per-tool operational caps for agent instances & classes.
type Checker struct{}

// NewChecker creates a constraints Checker.
func NewChecker() *Checker {
	return &Checker{}
}

// RateLimit is a per-instance sliding-window rate limit for a tool. The Redis
// counter is keyed by instance ID, so each agent instance has its own budget.
type RateLimit struct {
	MaxCalls      int64 `json:"max_calls"`
	WindowSeconds int64 `json:"window_seconds"`
}

// SharedRateLimit is a hierarchical rate limit scoped to a class or the entire
// fleet. Unlike per-instance rate limits (keyed by instance ID), shared rate
// limits use a Redis key scoped to the class_id or "fleet", so every instance
// that calls the tool contributes to the same counter — a true shared budget.
type SharedRateLimit struct {
	Scope         string `json:"scope"` // "class" | "fleet"
	MaxCalls      int64  `json:"max_calls"`
	WindowSeconds int64  `json:"window_seconds"`
}

// rateLimitEntries builds the sliding-window counter entries for a rate limit
// using the given key/group prefixes. The window is split into 10 sub-buckets
// and the SUM of all live buckets is capped, so a burst straddling a
// fixed-window boundary can't pass 2× max_calls. Each sub-bucket expires after
// one full window, so only the last `window` of calls counts.
func rateLimitEntries(keyPrefix, groupPrefix, scopeLabel, toolName string, maxCalls, winSec int64) []spend.Entry {
	if maxCalls <= 0 || winSec <= 0 {
		return nil
	}
	subBuckets := int64(10)
	if winSec < subBuckets {
		subBuckets = winSec
	}
	// Ceiling division prevents small/non-divisible windows (e.g. 15s) from
	// silently shrinking to fewer seconds (e.g. 10s).
	subSec := (winSec + subBuckets - 1) / subBuckets
	nowBucket := time.Now().Unix() / subSec
	group := fmt.Sprintf("%s:%s", groupPrefix, toolName)
	var entries []spend.Entry
	for i := int64(0); i < subBuckets; i++ {
		b := nowBucket - i
		amt := 0.0
		if i == 0 {
			amt = 1 // only the current sub-bucket is incremented by this call
		}
		entries = append(entries, spend.Entry{
			Key:        fmt.Sprintf("%s:%s:%d", keyPrefix, toolName, b),
			Amount:     amt,
			Cap:        float64(maxCalls),
			TTLSeconds: winSec,
			Label:      fmt.Sprintf("rate limit exceeded for tool '%s' (%d calls allowed per %ds window across %s)", toolName, maxCalls, winSec, scopeLabel),
			Group:      group,
		})
	}
	return entries
}

// CounterEntries builds the stateful counter increments (sliding-window rate
// limits) for a tool call as spend.Entry values. It emits the per-instance
// rate limit plus any class/fleet-scoped shared rate limits. They are NOT
// applied here — the caller commits them atomically alongside the per-param
// spend caps in one Lua script.
func (c *Checker) CounterEntries(cfg *configcache.AgentConfig, toolName string, args map[string]any) []spend.Entry {
	toolConstraints := toolConstraintsFor(cfg, toolName)
	if toolConstraints == nil {
		return nil
	}

	var entries []spend.Entry

	// 1. Per-instance Sliding Window Rate Limiting
	if rlVal, ok := toolConstraints["rate_limit"]; ok {
		if rlMap, ok := rlVal.(map[string]any); ok {
			var maxCalls int64
			var winSec int64 = 3600
			if mc, ok := rlMap["max_calls"].(float64); ok {
				maxCalls = int64(mc)
			}
			if ws, ok := rlMap["window_seconds"].(float64); ok {
				winSec = int64(ws)
			}
			entries = append(entries, rateLimitEntries(
				fmt.Sprintf("ratelimit:%s", cfg.ID),
				fmt.Sprintf("ratelimit-group:%s", cfg.ID),
				fmt.Sprintf("instance '%s'", cfg.ID),
				toolName, maxCalls, winSec,
			)...)
		}
	}

	// 2. Shared (class/fleet) Sliding Window Rate Limiting. Each entry is keyed
	// by class_id or a fixed "fleet" prefix so all instances sharing that scope
	// contribute to the same counter.
	if srlVal, ok := toolConstraints["shared_rate_limits"]; ok {
		if srlArr, ok := srlVal.([]any); ok {
			for idx, item := range srlArr {
				m, ok := item.(map[string]any)
				if !ok {
					continue
				}
				scope, _ := m["scope"].(string)
				if scope != "class" && scope != "fleet" {
					continue
				}
				var maxCalls int64
				var winSec int64 = 3600
				if mc, ok := m["max_calls"].(float64); ok {
					maxCalls = int64(mc)
				}
				if ws, ok := m["window_seconds"].(float64); ok {
					winSec = int64(ws)
				}
				if scope == "class" {
					entries = append(entries, rateLimitEntries(
						fmt.Sprintf("ratelimit:class:%s:%ds:%d", cfg.ClassID, winSec, idx),
						fmt.Sprintf("ratelimit-group:class:%s:%ds:%d", cfg.ClassID, winSec, idx),
						fmt.Sprintf("class '%s'", cfg.ClassID),
						toolName, maxCalls, winSec,
					)...)
				} else {
					entries = append(entries, rateLimitEntries(
						fmt.Sprintf("ratelimit:fleet:%ds:%d", winSec, idx),
						fmt.Sprintf("ratelimit-group:fleet:%ds:%d", winSec, idx),
						"fleet",
						toolName, maxCalls, winSec,
					)...)
				}
			}
		}
	}

	return entries
}

func toolConstraintsFor(cfg *configcache.AgentConfig, toolName string) map[string]any {
	if cfg == nil || cfg.EffectiveConstraints == nil || toolName == "" {
		return nil
	}
	if tc, ok := cfg.EffectiveConstraints[toolName]; ok {
		return tc
	}
	// Try normalized hyphen <-> underscore matching (e.g. bk_transfer vs bk-transfer)
	normTool := strings.ToLower(strings.ReplaceAll(toolName, "-", "_"))
	for k, v := range cfg.EffectiveConstraints {
		if strings.ToLower(strings.ReplaceAll(k, "-", "_")) == normTool {
			return v
		}
	}
	return nil
}

// ToolConstraints returns the effective operational constraints declared for a
// tool (rate_limit, time_window, params, shared caps). It is exposed so the
// governance pipeline can pass the raw constraints into the OPA policy input,
// letting Rego enforce stateless rules (e.g. time windows) that were
// historically evaluated in Go.
func (c *Checker) ToolConstraints(cfg *configcache.AgentConfig, toolName string) map[string]any {
	return toolConstraintsFor(cfg, toolName)
}

// ParamRule is the per-parameter constraint block for a tool. Each declared
// parameter can carry a per-call ceiling (Max) and/or time-windowed
// accumulation caps (DailyCents, HourlyCents, MonthlyCents). This is the parameter-level
// model: caps are scoped to a specific knob, not a vague tool-wide money sum.
type ParamRule struct {
	Max          float64 `json:"max"`           // per-call ceiling on |value| (major units)
	DailyCents   float64 `json:"daily_cents"`   // accumulated |value| cap per day (cents)
	HourlyCents  float64 `json:"hourly_cents"`  // accumulated |value| cap per hour (cents)
	MonthlyCents float64 `json:"monthly_cents"` // accumulated |value| cap per month (cents)
}

// ParamRules returns the per-parameter constraint rules declared for a tool,
// keyed by argument field name. Empty when the tool has no parameter caps.
func (c *Checker) ParamRules(cfg *configcache.AgentConfig, toolName string) map[string]ParamRule {
	tc := toolConstraintsFor(cfg, toolName)
	if tc == nil {
		return nil
	}
	raw, ok := tc["params"]
	if !ok {
		return nil
	}
	pm, ok := raw.(map[string]any)
	if !ok {
		return nil
	}
	out := make(map[string]ParamRule, len(pm))
	for name, v := range pm {
		vm, ok := v.(map[string]any)
		if !ok {
			continue
		}
		out[name] = ParamRule{
			Max:          toFloat(vm["max"]),
			DailyCents:   toFloat(vm["daily_cents"]),
			HourlyCents:  toFloat(vm["hourly_cents"]),
			MonthlyCents: toFloat(vm["monthly_cents"]),
		}
	}
	return out
}

// CheckTimeWindow enforces the tool's allowed execution window (HH:MM UTC).
//
// Historically this lived only in the built-in Rego fallback module, which is
// compiled solely when NO policy is active — so as soon as any policy existed,
// a manifest's time_window silently stopped being enforced. Enforcing it here
// makes the constraint hold regardless of which policies are loaded, and gives
// it a structured deny reason at the constraint stage.
//
// start > end means an overnight window that wraps midnight. Returns nil when
// the tool has no window configured or the window is malformed (fail-open for
// an authoring error, surfaced by manifest validation instead).
func (c *Checker) CheckTimeWindow(cfg *configcache.AgentConfig, toolName string, now time.Time) *deny.Reason {
	tc := toolConstraintsFor(cfg, toolName)
	if tc == nil {
		return nil
	}
	raw, ok := tc["time_window"]
	if !ok || raw == nil {
		return nil
	}
	tw, ok := raw.(map[string]any)
	if !ok {
		return &deny.Reason{
			Stage:   "constraint",
			RuleID:  "invalid_time_window",
			Ref:     toolName,
			Message: fmt.Sprintf("action '%s' denied: invalid time_window configuration", toolName),
		}
	}
	startS, _ := tw["start"].(string)
	endS, _ := tw["end"].(string)
	if startS == "" && endS == "" {
		return nil
	}
	startMin, okS := parseHHMM(startS)
	endMin, okE := parseHHMM(endS)
	if startS == "" || endS == "" || !okS || !okE {
		return &deny.Reason{
			Stage:   "constraint",
			RuleID:  "invalid_time_window",
			Ref:     toolName,
			Message: fmt.Sprintf("action '%s' denied: malformed time_window (%q - %q)", toolName, startS, endS),
		}
	}

	utc := now.UTC()
	cur := utc.Hour()*60 + utc.Minute()
	var inside bool
	if startMin <= endMin {
		inside = cur >= startMin && cur < endMin
	} else {
		inside = cur >= startMin || cur < endMin // wraps midnight
	}
	if inside {
		return nil
	}
	return &deny.Reason{
		Stage:  "constraint",
		RuleID: "outside_time_window",
		Ref:    toolName,
		Message: fmt.Sprintf(
			"action '%s' denied: outside the allowed execution window %s–%s UTC (now %02d:%02d UTC)",
			toolName, startS, endS, utc.Hour(), utc.Minute()),
	}
}

// parseHHMM parses "HH:MM" into minutes since midnight.
func parseHHMM(v string) (int, bool) {
	parts := strings.Split(strings.TrimSpace(v), ":")
	if len(parts) != 2 {
		return 0, false
	}
	h, errH := strconv.Atoi(strings.TrimSpace(parts[0]))
	m, errM := strconv.Atoi(strings.TrimSpace(parts[1]))
	if errH != nil || errM != nil || h < 0 || h > 23 || m < 0 || m > 59 {
		return 0, false
	}
	return h*60 + m, true
}

// CheckParamMax evaluates the stateless per-call parameter ceilings. For each
// declared param with a Max, the call's value (absolute) must not exceed it.
// Returns (ok, denyReason).
func (c *Checker) CheckParamMax(cfg *configcache.AgentConfig, toolName string, args map[string]any) (bool, string) {
	rules := c.ParamRules(cfg, toolName)
	if len(rules) == 0 {
		return true, ""
	}
	for name, rule := range rules {
		if rule.Max <= 0 {
			continue
		}
		v, ok := args[name]
		if !ok {
			continue // absent optional param — no ceiling to enforce
		}
		f, ok := toFloatOK(v)
		if !ok {
			continue // non-numeric — not a money value
		}
		if abs(f) > rule.Max {
			return false, fmt.Sprintf("action '%s' denied: parameter '%s' value %.2f exceeds per-call cap %.2f", toolName, name, f, rule.Max)
		}
	}
	return true, ""
}

// CheckParamPresence enforces fail-closed behavior for capped parameters. If a
// parameter has ANY cap declared (per-call Max, daily/hourly/monthly
// accumulation, or a shared class/fleet cap), the agent MUST supply that
// parameter in the call with a numeric value. Otherwise the cap could be
// silently bypassed by simply omitting the field (e.g. omitting
// "max_characters" to dodge its ceiling) or by passing a non-numeric value
// that the counter logic would skip. Returns (ok, denyReason).
func (c *Checker) CheckParamPresence(cfg *configcache.AgentConfig, toolName string, args map[string]any) *deny.Reason {
	rules := c.ParamRules(cfg, toolName)
	for name, rule := range rules {
		if rule.Max <= 0 && rule.DailyCents <= 0 && rule.HourlyCents <= 0 && rule.MonthlyCents <= 0 {
			continue // no cap declared on this param — presence not required
		}
		v, ok := args[name]
		if !ok {
			return &deny.Reason{Stage: "constraint", RuleID: "capped_param_missing", Ref: toolName + "." + name,
				Message: fmt.Sprintf("action '%s' denied: parameter '%s' has a cap configured but was omitted from the call — omitting it would bypass the cap", toolName, name)}
		}
		if _, ok := toFloatOK(v); !ok {
			return &deny.Reason{Stage: "constraint", RuleID: "capped_param_not_numeric", Ref: toolName + "." + name,
				Message: fmt.Sprintf("action '%s' denied: parameter '%s' has a cap configured but its value is not numeric — a non-numeric value would bypass the cap", toolName, name)}
		}
	}
	for _, sc := range c.SharedCaps(cfg, toolName) {
		v, ok := args[sc.Param]
		if !ok {
			return &deny.Reason{Stage: "constraint", RuleID: "shared_cap_param_missing", Ref: toolName + "." + sc.Param,
				Message: fmt.Sprintf("action '%s' denied: parameter '%s' has a shared %s cap configured but was omitted from the call — omitting it would bypass the cap", toolName, sc.Param, sc.Scope)}
		}
		if _, ok := toFloatOK(v); !ok {
			return &deny.Reason{Stage: "constraint", RuleID: "shared_cap_param_not_numeric", Ref: toolName + "." + sc.Param,
				Message: fmt.Sprintf("action '%s' denied: parameter '%s' has a shared %s cap configured but its value is not numeric — a non-numeric value would bypass the cap", toolName, sc.Param, sc.Scope)}
		}
	}
	return nil
}

// CheckRequiredMoneyFields enforces fail-closed behavior for REQUIRED money
// fields. The backend propagates each tool's schema-required field list via
// cfg.ToolSchemas so the gateway can tell a required money field (must be
// present and numeric, or the call is denied) from an optional one (a
// legitimate call may omit it, e.g. a "scale" multiplier). A money field is one
// the amount extractor would read: a declared param rule, or the legacy
// amount/amount_cents names. Returns (ok, denyReason).
func (c *Checker) CheckRequiredMoneyFields(cfg *configcache.AgentConfig, toolName string, args map[string]any) *deny.Reason {
	if cfg == nil || cfg.ToolSchemas == nil {
		return nil
	}
	ts, ok := cfg.ToolSchemas[toolName]
	if !ok || len(ts.Required) == 0 {
		return nil
	}
	// The set of fields the amount extractor treats as monetary for this tool.
	moneyFields := c.moneyFieldsFor(cfg, toolName)
	if len(moneyFields) == 0 {
		return nil
	}
	for _, field := range ts.Required {
		if _, isMoney := moneyFields[field]; !isMoney {
			continue // only required MONEY fields fail closed
		}
		v, present := args[field]
		if !present {
			return &deny.Reason{Stage: "constraint", RuleID: "required_money_field_missing", Ref: toolName + "." + field,
				Message: fmt.Sprintf("action '%s' denied: required money field '%s' is missing from the call — omitting it would bypass spend caps", toolName, field)}
		}
		if _, ok := toFloatOK(v); !ok {
			return &deny.Reason{Stage: "constraint", RuleID: "required_money_field_not_numeric", Ref: toolName + "." + field,
				Message: fmt.Sprintf("action '%s' denied: required money field '%s' is not numeric — a non-numeric value would bypass spend caps", toolName, field)}
		}
	}
	return nil
}

// moneyFieldsFor returns the set of argument names the amount extractor treats
// as monetary for a tool: any declared param rule plus the legacy
// amount/amount_cents names. Used to scope required-field enforcement to money.
func (c *Checker) moneyFieldsFor(cfg *configcache.AgentConfig, toolName string) map[string]struct{} {
	out := make(map[string]struct{})
	for name := range c.ParamRules(cfg, toolName) {
		out[name] = struct{}{}
	}
	for _, sc := range c.SharedCaps(cfg, toolName) {
		out[sc.Param] = struct{}{}
	}
	out["amount"] = struct{}{}
	out["amount_cents"] = struct{}{}
	return out
}

// ParamCounterEntries builds the stateful per-parameter accumulation counters
// (daily/hourly/monthly) as spend.Entry values. Each declared param with a daily,
// hourly, or monthly cap produces its own counter keyed by tool+param+window, so caps are
// scoped to the specific knob. Committed atomically by the caller.
func (c *Checker) ParamCounterEntries(cfg *configcache.AgentConfig, toolName string, args map[string]any) []spend.Entry {
	rules := c.ParamRules(cfg, toolName)
	if len(rules) == 0 {
		return nil
	}
	var entries []spend.Entry
	now := time.Now().UTC()
	for name, rule := range rules {
		v, ok := args[name]
		if !ok {
			continue
		}
		f, ok := toFloatOK(v)
		if !ok {
			continue
		}
		// A param named *_cents is already in cents (no ×100); major-unit
		// params are dollars and must be converted to cents. This must match
		// SharedCapEntries and ExtractAmountCents exactly.
		cents := abs(f) * 100.0
		if strings.HasSuffix(name, "_cents") {
			cents = abs(f)
		}
		if cents <= 0 {
			continue
		}
		if rule.DailyCents > 0 {
			day := now.Format("2006-01-02")
			entries = append(entries, spend.Entry{
				Key:        fmt.Sprintf("paramcap:%s:%s:%s:%s", cfg.ID, toolName, name, day),
				Amount:     cents,
				Cap:        rule.DailyCents,
				TTLSeconds: 172800,
				Label:      fmt.Sprintf("daily cap exceeded for parameter '%s' on tool '%s' (cap: %.2f/day)", name, toolName, rule.DailyCents/100.0),
			})
		}
		if rule.HourlyCents > 0 {
			hour := now.Format("2006010215")
			entries = append(entries, spend.Entry{
				Key:        fmt.Sprintf("paramcap:%s:%s:%s:%s", cfg.ID, toolName, name, hour),
				Amount:     cents,
				Cap:        rule.HourlyCents,
				TTLSeconds: 172800,
				Label:      fmt.Sprintf("hourly cap exceeded for parameter '%s' on tool '%s' (cap: %.2f/hour)", name, toolName, rule.HourlyCents/100.0),
			})
		}
		if rule.MonthlyCents > 0 {
			month := now.Format("2006-01")
			entries = append(entries, spend.Entry{
				Key:        fmt.Sprintf("paramcap:%s:%s:%s:%s", cfg.ID, toolName, name, month),
				Amount:     cents,
				Cap:        rule.MonthlyCents,
				TTLSeconds: 5356800, // 62 days
				Label:      fmt.Sprintf("monthly cap exceeded for parameter '%s' on tool '%s' (cap: %.2f/month)", name, toolName, rule.MonthlyCents/100.0),
			})
		}
	}
	return entries
}

// SharedCap is a hierarchical spend cap scoped to a tool+parameter combination
// but shared across all instances in a class or the entire fleet. Unlike
// per-instance ParamRule counters (keyed by instance ID), shared caps use a
// Redis key scoped to the class_id or "fleet", so every instance that calls the
// tool contributes to the same counter.
type SharedCap struct {
	Scope      string  `json:"scope"`       // "class" | "fleet"
	Param      string  `json:"param"`       // must match a key in the tool's params
	Window     string  `json:"window"`      // "daily" | "hourly" | "monthly"
	LimitCents float64 `json:"limit_cents"` // cap in cents
}

// SharedCaps returns the shared (class/fleet-scoped) parameter caps declared for
// a tool. Empty when the tool has no shared caps configured.
func (c *Checker) SharedCaps(cfg *configcache.AgentConfig, toolName string) []SharedCap {
	tc := toolConstraintsFor(cfg, toolName)
	if tc == nil {
		return nil
	}
	raw, ok := tc["shared_caps"]
	if !ok {
		return nil
	}
	arr, ok := raw.([]any)
	if !ok {
		return nil
	}
	var out []SharedCap
	for _, item := range arr {
		m, ok := item.(map[string]any)
		if !ok {
			continue
		}
		scope, _ := m["scope"].(string)
		param, _ := m["param"].(string)
		window, _ := m["window"].(string)
		limitCents := toFloat(m["limit_cents"])
		if scope == "" || param == "" || window == "" || limitCents <= 0 {
			continue
		}
		if scope != "class" && scope != "fleet" {
			continue
		}
		if window != "daily" && window != "hourly" && window != "monthly" {
			continue
		}
		out = append(out, SharedCap{
			Scope:      scope,
			Param:      param,
			Window:     window,
			LimitCents: limitCents,
		})
	}
	return out
}

// SharedCapEntries builds stateful spend.Entry values for class-wide or
// fleet-wide parameter caps. The Redis key uses the class_id (class scope) or
// a fixed "fleet" prefix (fleet scope) so all instances sharing that scope
// contribute to the same counter. Committed atomically alongside per-instance
// counters by the caller.
func (c *Checker) SharedCapEntries(cfg *configcache.AgentConfig, toolName string, args map[string]any) []spend.Entry {
	caps := c.SharedCaps(cfg, toolName)
	if len(caps) == 0 {
		return nil
	}
	var entries []spend.Entry
	now := time.Now().UTC()
	for _, sc := range caps {
		v, ok := args[sc.Param]
		if !ok {
			continue
		}
		f, ok := toFloatOK(v)
		if !ok {
			continue
		}
		cents := abs(f) * 100.0
		if strings.HasSuffix(sc.Param, "_cents") {
			cents = abs(f)
		}
		if cents <= 0 {
			continue
		}

		var bucket string
		var ttl int64
		if sc.Window == "daily" {
			bucket = now.Format("2006-01-02")
			ttl = 172800 // 48h
		} else if sc.Window == "hourly" {
			bucket = now.Format("2006010215")
			ttl = 172800
		} else if sc.Window == "monthly" {
			bucket = now.Format("2006-01")
			ttl = 5356800 // 62 days
		}

		var key, scopeLabel string
		if sc.Scope == "class" {
			key = fmt.Sprintf("sharedcap:class:%s:%s:%s:%s", cfg.ClassID, toolName, sc.Param, bucket)
			scopeLabel = fmt.Sprintf("class '%s'", cfg.ClassID)
		} else {
			key = fmt.Sprintf("sharedcap:fleet:%s:%s:%s", toolName, sc.Param, bucket)
			scopeLabel = "fleet"
		}

		entries = append(entries, spend.Entry{
			Key:        key,
			Amount:     cents,
			Cap:        sc.LimitCents,
			TTLSeconds: ttl,
			Label:      fmt.Sprintf("%s %s cap exceeded for parameter '%s' on tool '%s' (cap: %.2f/%s across %s)", sc.Scope, sc.Window, sc.Param, toolName, sc.LimitCents/100.0, sc.Window, scopeLabel),
		})
	}
	return entries
}

func abs(f float64) float64 {
	if f < 0 {
		return -f
	}
	return f
}

func toFloat(val any) float64 {
	f, _ := toFloatOK(val)
	return f
}

// toFloatOK parses a JSON-decoded value as a float, reporting whether it was a
// parseable number. Distinguishing "absent/unparseable" from "present zero" is
// what enables fail-closed enforcement on money-moving tools.
func toFloatOK(val any) (float64, bool) {
	switch v := val.(type) {
	case float64:
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return 0, false
		}
		return v, true
	case float32:
		f := float64(v)
		if math.IsNaN(f) || math.IsInf(f, 0) {
			return 0, false
		}
		return f, true
	case int:
		return float64(v), true
	case int64:
		return float64(v), true
	case string:
		s := strings.TrimSpace(v)
		if s == "" {
			return 0, false
		}
		if f, err := strconv.ParseFloat(s, 64); err == nil && !math.IsNaN(f) && !math.IsInf(f, 0) {
			return f, true
		}
	}
	return 0, false
}

// Money is now fully declarative: the operator names the exact money field via
// parameter-level caps (params.{param}.{daily,hourly,monthly}_cents) or shared
// caps (shared_caps[{param, window, limit_cents}]). There is no synthesized
// "amount" — the old ExtractAmountCents heuristic (sum any param with a rule,
// or guess amount/amount_cents) was removed because it could not know which
// field is money and billed non-money params (e.g. max_characters) as dollars.
