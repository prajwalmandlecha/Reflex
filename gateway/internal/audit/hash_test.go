package audit

import (
	"context"
	"testing"
	"time"

	"github.com/agp/gateway/internal/db"
	"github.com/jackc/pgx/v5/pgtype"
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

func TestVerifyBatchedKeysetPagination(t *testing.T) {
	baseTS := time.Date(2026, 8, 19, 12, 0, 0, 0, time.UTC)
	var allRows []db.ListAuditLogVerifyBatchRow
	prev := ""
	for i := int64(1); i <= 5; i++ {
		e := &Entry{
			Timestamp:        baseTS.Add(time.Duration(i) * time.Second),
			AgentID:          "agent-1",
			AgentClassID:     "class-1",
			Action:           "get_balance",
			BankConnectionID: "bank-1",
			Decision:         "allow",
			Reason:           "ok",
		}
		h := computeHash(prev, e)
		allRows = append(allRows, db.ListAuditLogVerifyBatchRow{
			ID:               i,
			Ts:               e.Timestamp,
			AgentID:          e.AgentID,
			AgentClassID:     pgtype.Text{String: e.AgentClassID, Valid: true},
			Action:           e.Action,
			BankConnectionID: pgtype.Text{String: e.BankConnectionID, Valid: true},
			Decision:         e.Decision,
			Reason:           pgtype.Text{String: e.Reason, Valid: true},
			PrevHash:         pgtype.Text{String: prev, Valid: prev != ""},
			EntryHash:        h,
		})
		prev = h
	}

	var seenAfterIDs []int64
	res, err := verifyBatched(context.Background(), 2, func(_ context.Context, afterID int64, limit int32) ([]db.ListAuditLogVerifyBatchRow, error) {
		seenAfterIDs = append(seenAfterIDs, afterID)
		var out []db.ListAuditLogVerifyBatchRow
		for _, r := range allRows {
			if r.ID > afterID {
				out = append(out, r)
				if int32(len(out)) == limit {
					break
				}
			}
		}
		return out, nil
	})
	if err != nil {
		t.Fatalf("verifyBatched failed: %v", err)
	}
	if !res.Valid || res.TotalEntries != 5 {
		t.Fatalf("unexpected verify result: %+v", res)
	}
	if len(seenAfterIDs) != 3 || seenAfterIDs[0] != 0 || seenAfterIDs[1] != 2 || seenAfterIDs[2] != 4 {
		t.Fatalf("unexpected keyset cursors: %v", seenAfterIDs)
	}

	// Corrupt row 4 across a batch boundary
	allRows[3].Reason = pgtype.Text{String: "tampered", Valid: true}
	broken, err := verifyBatched(context.Background(), 2, func(_ context.Context, afterID int64, limit int32) ([]db.ListAuditLogVerifyBatchRow, error) {
		var out []db.ListAuditLogVerifyBatchRow
		for _, r := range allRows {
			if r.ID > afterID {
				out = append(out, r)
				if int32(len(out)) == limit {
					break
				}
			}
		}
		return out, nil
	})
	if err != nil {
		t.Fatalf("verifyBatched tamper run failed: %v", err)
	}
	if broken.Valid || broken.BrokenAt == nil || *broken.BrokenAt != 4 {
		t.Fatalf("expected break at row 4, got %+v", broken)
	}
}
