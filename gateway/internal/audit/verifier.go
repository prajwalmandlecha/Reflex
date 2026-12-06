package audit

import (
	"context"
	"encoding/json"
	"fmt"
	"time"

	"github.com/agp/gateway/internal/db"
	"github.com/jackc/pgx/v5/pgxpool"
)

const verifyBatchSize int32 = 2000

// VerifyResult holds the outcome of an audit chain integrity check.
type VerifyResult struct {
	Valid        bool   `json:"valid"`
	TotalEntries int    `json:"total_entries"`
	BrokenAt     *int64 `json:"broken_at,omitempty"`
	Error        string `json:"error,omitempty"`
}

type batchFetcher func(ctx context.Context, afterID int64, limit int32) ([]db.ListAuditLogVerifyBatchRow, error)

// Verify streams the audit log in keyset-paginated batches and checks hash
// chain integrity in O(batch_size) memory.
func Verify(ctx context.Context, pool *pgxpool.Pool) (*VerifyResult, error) {
	q := db.New(pool)
	return verifyBatched(ctx, verifyBatchSize, func(c context.Context, afterID int64, limit int32) ([]db.ListAuditLogVerifyBatchRow, error) {
		return q.ListAuditLogVerifyBatch(c, db.ListAuditLogVerifyBatchParams{
			AfterID:    afterID,
			BatchLimit: limit,
		})
	})
}

func verifyBatched(ctx context.Context, batchSize int32, fetch batchFetcher) (*VerifyResult, error) {
	result := &VerifyResult{Valid: true}
	var prevHash string
	var afterID int64

	for {
		rows, err := fetch(ctx, afterID, batchSize)
		if err != nil {
			return nil, fmt.Errorf("querying audit log: %w", err)
		}
		if len(rows) == 0 {
			break
		}

		for _, row := range rows {
			id := row.ID
			afterID = id
			result.TotalEntries++

			rowPrevHash := row.PrevHash.String
			if rowPrevHash != prevHash {
				result.Valid = false
				result.BrokenAt = &id
				result.Error = fmt.Sprintf("row %d: prev_hash mismatch (got %s, expected %s)", id, rowPrevHash, prevHash)
				return result, nil
			}

			entry := rowToEntry(row)
			expectedHash := computeHash(prevHash, entry)
			if row.EntryHash != expectedHash {
				result.Valid = false
				result.BrokenAt = &id
				result.Error = fmt.Sprintf("row %d: entry_hash mismatch (got %s, computed %s)", id, row.EntryHash, expectedHash)
				return result, nil
			}

			prevHash = row.EntryHash
		}

		if int32(len(rows)) < batchSize {
			break
		}
	}

	return result, nil
}

func rowToEntry(row db.ListAuditLogVerifyBatchRow) *Entry {
	entry := &Entry{
		Timestamp:            row.Ts.Truncate(time.Microsecond).UTC(),
		AgentID:              row.AgentID,
		AgentClassID:         row.AgentClassID.String,
		Action:               row.Action,
		BankConnectionID:     row.BankConnectionID.String,
		Decision:             row.Decision,
		DenyStage:            row.DenyStage.String,
		DenyRule:             row.DenyRule.String,
		DenyRef:              row.DenyRef.String,
		GovernanceOverheadMs: row.GovernanceOverheadMs.Float64,
		Reason:               row.Reason.String,
	}

	// Params and response_data are stored as JSONB ([]byte). Unmarshal them
	// back into the Entry so computeHash hashes the same JSON the writer
	// produced. A nil/empty column hashes as nil, matching the writer's
	// nil Params/ResponseData on the same path.
	if len(row.Params) > 0 {
		var params map[string]any
		if err := json.Unmarshal(row.Params, &params); err == nil {
			entry.Params = params
		}
	}
	if len(row.ResponseData) > 0 {
		var resp any
		if err := json.Unmarshal(row.ResponseData, &resp); err == nil {
			entry.ResponseData = resp
		}
	}
	return entry
}
