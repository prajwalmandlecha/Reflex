package proxy

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/agp/gateway/internal/audit"
	"github.com/agp/gateway/internal/authz"
	"github.com/agp/gateway/internal/configcache"
	"github.com/agp/gateway/internal/deny"
	"github.com/agp/gateway/internal/metrics"
	"github.com/agp/gateway/internal/spend"
)

// governCall runs the full governance pipeline — killswitch → constraints →
// OPA policy → atomic spend/rate-limit commit — and returns whether the call
// is allowed plus the structured deny contract (nil on allow) and telemetry.
func (p *MCPProxy) governCall(
	ctx context.Context,
	kind callKind,
	agentID, classID, agentKind, toolName string,
	allowedTools []string,
	cfg *configcache.AgentConfig,
	args map[string]any,
) (bool, *deny.Reason, GovernanceTimings, []spend.Entry) {
	var t GovernanceTimings

	// Stage 1: Killswitch
	ksStart := time.Now()
	ksRes, err := p.ks.Check(ctx, agentID, classID)
	t.KillswitchMs = ms(time.Since(ksStart))
	metrics.KillswitchDuration.Observe(t.KillswitchMs / 1000.0)

	if err != nil {
		t.GovernanceTotal = t.KillswitchMs
		return false, &deny.Reason{Stage: "killswitch", RuleID: "killswitch_error", Message: "internal error: killswitch check failed"}, t, nil
	}
	if ksRes.Killed {
		t.GovernanceTotal = t.KillswitchMs
		ruleID := "agent_revoked"
		ref := agentID
		switch ksRes.Scope {
		case "fleet":
			ruleID = "fleet_halt"
			ref = "fleet"
		case "class":
			ruleID = "class_revoked"
			ref = classID
		}
		return false, &deny.Reason{Stage: "killswitch", RuleID: ruleID, Ref: ref, Message: ksRes.Reason}, t, nil
	}

	// Stage 2: Static Safety Invariants (stateless safety checks). Stateless
	// policy rules (time windows, per-parameter ceilings) are evaluated by OPA
	// Rego in Stage 3. Stateful counters (rate limit, cumulative spend) are
	// committed atomically in Stage 4.
	cStart := time.Now()

	if kind == callKindTool {
		// Fail-closed presence check: any param with a cap declared MUST be
		// present and numeric, or the cap could be bypassed by omitting the
		// field (e.g. omitting "max_characters" to dodge its ceiling).
		if dr := p.constraintCheck.CheckParamPresence(cfg, toolName, args); dr != nil {
			t.ConstraintMs = ms(time.Since(cStart))
			metrics.ConstraintCheckDuration.WithLabelValues(toolName).Observe(t.ConstraintMs / 1000.0)
			t.GovernanceTotal = t.KillswitchMs + t.ConstraintMs
			return false, dr, t, nil
		}
		// Fail-closed on REQUIRED money fields: a schema-required money field
		// that is missing or non-numeric would let the agent dodge spend caps by
		// omitting it. (Optional money fields are legitimately omittable.)
		if dr := p.constraintCheck.CheckRequiredMoneyFields(cfg, toolName, args); dr != nil {
			t.ConstraintMs = ms(time.Since(cStart))
			metrics.ConstraintCheckDuration.WithLabelValues(toolName).Observe(t.ConstraintMs / 1000.0)
			t.GovernanceTotal = t.KillswitchMs + t.ConstraintMs
			return false, dr, t, nil
		}
		// Execution window: a tool with a time_window constraint may only be
		// called inside it. Previously this was enforced only by the built-in
		// Rego fallback (active only when no policies exist), so the constraint
		// silently lapsed as soon as a policy was loaded.
		if dr := p.constraintCheck.CheckTimeWindow(cfg, toolName, time.Now()); dr != nil {
			t.ConstraintMs = ms(time.Since(cStart))
			metrics.ConstraintCheckDuration.WithLabelValues(toolName).Observe(t.ConstraintMs / 1000.0)
			t.GovernanceTotal = t.KillswitchMs + t.ConstraintMs
			return false, dr, t, nil
		}
		if okMax, msgMax := p.constraintCheck.CheckParamMax(cfg, toolName, args); !okMax {
			t.ConstraintMs = ms(time.Since(cStart))
			metrics.ConstraintCheckDuration.WithLabelValues(toolName).Observe(t.ConstraintMs / 1000.0)
			t.GovernanceTotal = t.KillswitchMs + t.ConstraintMs
			return false, &deny.Reason{Stage: "constraint", RuleID: "param_max_exceeded", Ref: toolName, Message: msgMax}, t, nil
		}
	}

	t.ConstraintMs = ms(time.Since(cStart))
	metrics.ConstraintCheckDuration.WithLabelValues(toolName).Observe(t.ConstraintMs / 1000.0)

	// Stage 3: OPA Policy Engine
	opaStart := time.Now()
	decision, err := p.policyEngine.Evaluate(ctx, &authz.Input{
		AgentID:      agentID,
		AgentKind:    agentKind,
		Action:       toolName,
		Resource:     string(kind), // "tool" | "resource" | "prompt" — lets policies distinguish action types
		AllowedTools: allowedTools,
		Params:       args,
		// Pass the tool's effective constraints into Rego so stateless rules
		// (time windows) are enforced by policy, not Go.
		Constraints: p.constraintCheck.ToolConstraints(cfg, toolName),
	})
	t.PolicyMs = ms(time.Since(opaStart))
	metrics.PolicyEvalDuration.WithLabelValues("default").Observe(t.PolicyMs / 1000.0)

	if err != nil {
		t.GovernanceTotal = t.KillswitchMs + t.ConstraintMs + t.PolicyMs
		return false, &deny.Reason{Stage: "policy", RuleID: "opa_error", Message: "internal error: policy evaluation failed"}, t, nil
	}
	if !decision.Allow {
		t.GovernanceTotal = t.KillswitchMs + t.ConstraintMs + t.PolicyMs
		return false, &deny.Reason{Stage: "policy", RuleID: "opa_decision", Message: decision.Reason}, t, nil
	}

	// Stage 4 (final): Atomic commit of ALL stateful counters — per-tool rate
	// limit, per-parameter spend caps, and shared (class/fleet) parameter
	// caps — in a single Redis Lua script. All-or-nothing: if any cap would
	// be breached, every increment is rolled back inside the script, so denied
	// calls never consume budget (G4) and concurrent calls cannot race.
	spendStart := time.Now()
	entries := p.constraintCheck.CounterEntries(cfg, toolName, args)
	entries = append(entries, p.constraintCheck.ParamCounterEntries(cfg, toolName, args)...)
	entries = append(entries, p.constraintCheck.SharedCapEntries(cfg, toolName, args)...)

	commitRes, err := p.spendLimiter.Commit(ctx, entries)
	t.SpendCheckMs = ms(time.Since(spendStart))
	metrics.SpendCheckDuration.Observe(t.SpendCheckMs / 1000.0)

	if err != nil {
		t.GovernanceTotal = t.KillswitchMs + t.ConstraintMs + t.PolicyMs + t.SpendCheckMs
		return false, &deny.Reason{Stage: "spend", RuleID: "commit_error", Message: "internal error: governance counter commit failed"}, t, nil
	}
	if !commitRes.Allowed {
		stage := "spend"
		ruleID := "spendcap"
		if strings.HasPrefix(commitRes.Exceeded, "ratelimit:") || strings.HasPrefix(commitRes.Exceeded, "paramcap:") || strings.HasPrefix(commitRes.Exceeded, "sharedcap:") {
			stage = "constraint"
			ruleID = commitRes.Exceeded[:strings.Index(commitRes.Exceeded, ":")]
		}
		reason := commitRes.Label
		if reason == "" {
			reason = fmt.Sprintf("spend cap exceeded on scope %s", commitRes.Exceeded)
		}
		reason = fmt.Sprintf("%s (current: %.0f / cap: %.0f)", reason, commitRes.Current, commitRes.Cap)
		t.GovernanceTotal = t.KillswitchMs + t.ConstraintMs + t.PolicyMs + t.SpendCheckMs
		return false, &deny.Reason{Stage: stage, RuleID: ruleID, Ref: commitRes.Exceeded, Message: reason}, t, nil
	}

	t.GovernanceTotal = t.KillswitchMs + t.ConstraintMs + t.PolicyMs + t.SpendCheckMs
	return true, nil, t, entries
}

// rollbackCommittedEntries refunds the governance counters committed in Stage 4
// when the downstream call fails after governance allowed it — a failed bank
// call must never consume spend or rate-limit budget.
func (p *MCPProxy) rollbackCommittedEntries(entries []spend.Entry, agentID, toolName string) {
	if len(entries) == 0 {
		return
	}
	// Detach from the request context: the client may have hung up, but the
	// refund must still land.
	rbCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := p.spendLimiter.Rollback(rbCtx, entries); err != nil {
		p.logger.Error("failed to roll back governance counters after downstream failure",
			"agent_id", agentID, "tool", toolName, "error", err)
	} else {
		p.logger.Info("rolled back governance counters after downstream failure",
			"agent_id", agentID, "tool", toolName, "entries", len(entries))
	}
}

// denyFields unpacks the structured deny contract into the flat fields used by
// telemetry. Allowed calls (nil reason) yield empty strings.
func denyFields(deny *deny.Reason) (stage, ruleID, ref, message string) {
	if deny == nil {
		return "", "", "", ""
	}
	return deny.Stage, deny.RuleID, deny.Ref, deny.Message
}

// outcomeParams bundles all the data needed to record telemetry (metrics, audit
// log, and event publishing) after a governance decision. Used by recordOutcome
// to eliminate the duplicated ~50-line telemetry block across all request paths.
type outcomeParams struct {
	agentID      string
	classID      string
	actionName   string
	serviceName  string
	allowed      bool
	denyStage    string
	denyRule     string
	denyRef      string
	reason       string
	timings      GovernanceTimings
	downstreamMs float64
	totalMs      float64
	params       map[string]any // will be redacted before audit
	responseData any            // downstream response payload for the live event stream
}

// recordOutcome records Prometheus metrics, publishes a governance event to
// Redis pub/sub, and writes a permanent audit log entry. Centralises the
// telemetry that was previously copy-pasted across the tools/call, resource/
// prompt, and OpenAPI request paths.
func (p *MCPProxy) recordOutcome(ctx context.Context, o *outcomeParams) {
	decisionStr := "deny"
	if o.allowed {
		decisionStr = "allow"
	}
	govOverheadMs := o.timings.GovernanceTotal

	// Prometheus metrics
	metrics.RequestDuration.WithLabelValues(o.actionName, o.classID, decisionStr).Observe(o.totalMs / 1000.0)
	metrics.GovernanceOverhead.WithLabelValues(o.actionName, decisionStr).Observe(govOverheadMs / 1000.0)
	if o.allowed {
		metrics.DownstreamDuration.WithLabelValues(o.serviceName, o.actionName).Observe(o.downstreamMs / 1000.0)
	}
	metrics.DecisionsTotal.WithLabelValues(o.actionName, o.classID, decisionStr, o.denyStage).Inc()

	// Redact both request params and the response body before they leave the
	// gateway: the event stream and audit log must never carry credentials,
	// tokens, or banking PII in plaintext. A connection flagged "sensitive
	// response" has its body suppressed entirely (Layer 3).
	redactedParams, _ := redactValue(o.params, p.requestRedactKeys(o.actionName)).(map[string]any)
	redactedResponse := p.redactForStorage(o.serviceName, o.actionName, o.responseData)

	// Redis pub/sub event for frontend WebSocket streaming
	p.publishEvent(ctx, GovernanceEvent{
		Type:         "decision",
		AgentID:      o.agentID,
		AgentClassID: o.classID,
		Tool:         o.actionName,
		Decision:     decisionStr,
		DenyStage:    o.denyStage,
		DenyRule:     o.denyRule,
		DenyRef:      o.denyRef,
		Reason:       o.reason,
		ResponseData: redactedResponse,
		Latency: map[string]float64{
			"total_ms":               o.totalMs,
			"killswitch_ms":          o.timings.KillswitchMs,
			"constraint_ms":          o.timings.ConstraintMs,
			"policy_ms":              o.timings.PolicyMs,
			"spend_ms":               o.timings.SpendCheckMs,
			"downstream_ms":          o.downstreamMs,
			"governance_overhead_ms": govOverheadMs,
		},
		Timestamp: time.Now().UTC().Format(time.RFC3339Nano),
	})

	// Permanent hash-chained audit log
	p.auditor.Log(&audit.Entry{
		AgentID:              o.agentID,
		AgentClassID:         o.classID,
		Action:               o.actionName,
		BankConnectionID:     o.serviceName,
		Params:               redactedParams,
		ResponseData:         redactedResponse,
		Decision:             decisionStr,
		DenyStage:            o.denyStage,
		DenyRule:             o.denyRule,
		DenyRef:              o.denyRef,
		Reason:               o.reason,
		TotalLatencyMs:       o.totalMs,
		KillswitchLatencyMs:  o.timings.KillswitchMs,
		PolicyLatencyMs:      o.timings.PolicyMs,
		SpendCheckLatencyMs:  o.timings.SpendCheckMs,
		ConstraintLatencyMs:  o.timings.ConstraintMs,
		DownstreamLatencyMs:  o.downstreamMs,
		GovernanceOverheadMs: govOverheadMs,
	})
}
