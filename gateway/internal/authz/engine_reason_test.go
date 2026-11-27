package authz

import (
	"context"
	"strings"
	"testing"

	"github.com/open-policy-agent/opa/v1/rego"
)

// policyWithReason mirrors what the control plane's visual compiler now emits:
// a deny rule plus a deny_reason set and a merged reason string.
const policyWithReason = `package agp.authz

import rego.v1

default allow := false
default deny := false

deny if {
	input.action == "bk-transfer"
	input.agent_kind == "banking-full"
	param_val_1 := object.get(object.get(input, "params", {}), "amount", object.get(object.get(input, "arguments", {}), "amount", null))
	param_val_1 != null
	to_number(param_val_1) > 100000.0
}

deny_reason contains "Block Large Wires: denied action 'bk-transfer'" if {
	input.action == "bk-transfer"
	input.agent_kind == "banking-full"
	param_val_1 := object.get(object.get(input, "params", {}), "amount", object.get(object.get(input, "arguments", {}), "amount", null))
	param_val_1 != null
	to_number(param_val_1) > 100000.0
}

reason := concat("; ", sort(deny_reason)) if { count(deny_reason) > 0 }
`

// A policy that denies without exposing a reason (e.g. hand-written Rego).
const policyNoReason = `package agp.authz

import rego.v1

default allow := false
default deny := false

deny if { input.action == "bk-freeze" }
`

func evalMerged(t *testing.T, policies ...string) map[string]any {
	return evalMergedWith(t, "bk-transfer", policies...)
}

func evalMergedWith(t *testing.T, action string, policies ...string) map[string]any {
	t.Helper()
	ctx := context.Background()

	modules := []func(*rego.Rego){rego.Query("data.agp.authz")}
	for i, src := range policies {
		modules = append(modules, rego.Module("policy_"+string(rune('0'+i))+".rego", rewritePackage(src, "agp.policies.p"+string(rune('0'+i)))))
	}
	modules = append(modules, rego.Module("aggregator.rego", aggregatorModule(len(policies))))

	pq, err := rego.New(modules...).PrepareForEval(ctx)
	if err != nil {
		t.Fatalf("prepare: %v", err)
	}
	input := map[string]any{
		"action":     action,
		"agent_id":   "banking-full-814131",
		"agent_kind": "banking-full",
		"params":     map[string]any{"amount": float64(150000)},
	}
	rs, err := pq.Eval(ctx, rego.EvalInput(input))
	if err != nil {
		t.Fatalf("eval: %v", err)
	}
	if len(rs) == 0 || len(rs[0].Expressions) == 0 {
		t.Fatal("no result")
	}
	m, ok := rs[0].Expressions[0].Value.(map[string]any)
	if !ok {
		t.Fatalf("unexpected result type %T", rs[0].Expressions[0].Value)
	}
	return m
}

func TestAggregatorReportsDenyingRule(t *testing.T) {
	res := evalMerged(t, policyWithReason)
	if allow, _ := res["allow"].(bool); allow {
		t.Fatal("expected deny")
	}
	reason, _ := res["reason"].(string)
	if !strings.Contains(reason, "Block Large Wires") {
		t.Fatalf("reason should name the rule that denied, got %q", reason)
	}
}

func TestAggregatorFallsBackWithoutReason(t *testing.T) {
	// A policy that denies without exposing `deny_reason` must still produce a
	// sane decision and the generic fallback reason.
	res := evalMergedWith(t, "bk-freeze", policyNoReason)
	if allow, _ := res["allow"].(bool); allow {
		t.Fatal("expected deny")
	}
	if reason, _ := res["reason"].(string); reason != "denied by policy" {
		t.Fatalf("expected fallback reason, got %q", reason)
	}
}
