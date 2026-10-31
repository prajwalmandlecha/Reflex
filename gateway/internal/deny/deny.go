// Package deny defines the machine-readable contract every governance denial
// carries end-to-end: into the audit log, the live event stream, and alerts.
//
// Stage names the enforcement layer, RuleID the specific rule within that
// layer, Ref the entity the rule attaches to (tool.param, Redis counter key,
// agent/class id), and Message the human-readable text already surfaced in the
// UI. Together they answer "WHY was this denied" without archaeology across
// four systems.
package deny

// Reason is the structured deny contract. Allowed calls carry nil.
type Reason struct {
	Stage   string `json:"stage"`   // "killswitch" | "constraint" | "policy" | "spend" | "downstream"
	RuleID  string `json:"rule_id"` // e.g. "agent_revoked", "capped_param_missing", "paramcap", "opa_decision"
	Ref     string `json:"ref"`     // e.g. "banking-full-814131", "bk-transfer.amount", "paramcap:agent:bk-transfer:amount:2026-01-02"
	Message string `json:"message"`
}
