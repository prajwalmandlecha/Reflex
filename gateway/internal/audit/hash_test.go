package audit

import (
	"testing"
	"time"
)

func TestComputeHashDeterministicFormat(t *testing.T) {
	entry := &Entry{
		Timestamp:            time.Date(2026, 8, 19, 12, 0, 0, 123456000, time.UTC),
		AgentID:              "pay-agent-01",
		AgentClassID:         "payments",
		Action:               "transfer_money",
		BankConnectionID:     "fun-bank",
		Params:               map[string]any{"amount": 250, "to": "acct-9"},
		ResponseData:         map[string]any{"status": "ok"},
		Decision:             "allow",
		DenyStage:            "",
		DenyRule:             "",
		DenyRef:              "",
		GovernanceOverheadMs: 0.42,
		Reason:               "allowed",
	}

	prev := "0000000000000000000000000000000000000000000000000000000000000000"
	got := computeHash(prev, entry)
	// Verified identical against Python backend/app/routes/audit.py _compute_entry_hash(fmt="current").
	const want = "e0b1d1ddc7d21a3957597fe54d63b57d951187b80f0289afc37fa88072be44a3"
	if got != want {
		t.Fatalf("computeHash mismatch:\n got: %s\nwant: %s", got, want)
	}
}
