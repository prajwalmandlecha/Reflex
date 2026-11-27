// Package audit provides a hash-chained audit log writer and integrity verifier.
package audit

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/agp/gateway/internal/db"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Entry represents a single audit log row with per-stage latency breakdown.
type Entry struct {
	ID                   int64          `json:"id,omitempty"`
	Timestamp            time.Time      `json:"ts"`
	AgentID              string         `json:"agent_id"`
	AgentClassID         string         `json:"agent_class_id"`
	Action               string         `json:"action"`
	BankConnectionID     string         `json:"bank_connection_id"`
	Params               map[string]any `json:"params"`
	ResponseData         any            `json:"response_data,omitempty"`
	Decision             string         `json:"decision"`            // "allow" or "deny"
	DenyStage            string         `json:"deny_stage"`          // "killswitch", "constraint", "policy", "spend"
	DenyRule             string         `json:"deny_rule,omitempty"` // structured deny contract: rule within the stage
	DenyRef              string         `json:"deny_ref,omitempty"`  // structured deny contract: entity the rule attaches to
	Reason               string         `json:"reason"`
	TotalLatencyMs       float64        `json:"total_latency_ms"`
	KillswitchLatencyMs  float64        `json:"killswitch_latency_ms"`
	PolicyLatencyMs      float64        `json:"policy_latency_ms"`
	SpendCheckLatencyMs  float64        `json:"spend_check_latency_ms"`
	ConstraintLatencyMs  float64        `json:"constraint_latency_ms"`
	DownstreamLatencyMs  float64        `json:"downstream_latency_ms"`
	GovernanceOverheadMs float64        `json:"governance_overhead_ms"`
	PrevHash             string         `json:"prev_hash"`
	EntryHash            string         `json:"entry_hash"`
}

// Logger writes hash-chained audit entries to Postgres in batches.
type Logger struct {
	db         *pgxpool.Pool
	logger     *slog.Logger
	ch         chan *Entry
	batchSize  int
	flushEvery time.Duration

	mu     sync.Mutex
	closed bool

	done chan struct{}
}

// NewLogger creates an audit logger.
func NewLogger(ctx context.Context, dbPool *pgxpool.Pool, logger *slog.Logger, batchSize int, flushEvery time.Duration) (*Logger, error) {
	l := &Logger{
		db:         dbPool,
		logger:     logger,
		ch:         make(chan *Entry, batchSize*4),
		batchSize:  batchSize,
		flushEvery: flushEvery,
		done:       make(chan struct{}),
	}

	go l.flushLoop(ctx)

	return l, nil
}

// Log enqueues an audit entry for batch writing.
//
// Hash-chain integrity: PrevHash and EntryHash are computed atomically inside
// writeBatch under the DB transaction lock rather than at enqueue time. This
// guarantees that dropped entries under channel saturation or transient DB
// flush retries never break, fork, or desynchronize the cryptographic chain.
func (l *Logger) Log(entry *Entry) {
	entry.Timestamp = time.Now()

	l.mu.Lock()
	defer l.mu.Unlock()

	if l.closed {
		l.logger.Warn("audit log closed, dropping entry", "agent_id", entry.AgentID, "action", entry.Action)
		return
	}

	select {
	case l.ch <- entry:
	default:
		l.logger.Error("audit log channel full, dropping entry (chain preserved)", "agent_id", entry.AgentID, "action", entry.Action)
	}
}

// Close drains remaining entries and waits for flush loop.
func (l *Logger) Close(_ context.Context) error {
	l.mu.Lock()
	if !l.closed {
		l.closed = true
		close(l.ch)
	}
	l.mu.Unlock()
	<-l.done
	return nil
}

func (l *Logger) flushLoop(ctx context.Context) {
	defer close(l.done)

	batch := make([]*Entry, 0, l.batchSize)
	ticker := time.NewTicker(l.flushEvery)
	defer ticker.Stop()

	flush := func(reason string) {
		if len(batch) == 0 {
			return
		}
		writeCtx := ctx
		if ctx.Err() != nil {
			var cancel context.CancelFunc
			writeCtx, cancel = context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
		}
		if err := l.writeBatch(writeCtx, batch); err != nil {
			l.logger.Error("failed to flush audit batch", "reason", reason, "error", err)
			return // keep batch for retry on the next flush trigger
		}
		batch = batch[:0]
	}

	for {
		select {
		case entry, ok := <-l.ch:
			if !ok {
				flush("channel_closed")
				return
			}
			batch = append(batch, entry)
			if len(batch) >= l.batchSize {
				flush("batch_full")
			}
		case <-ticker.C:
			flush("timer")
		case <-ctx.Done():
			for {
				select {
				case entry, ok := <-l.ch:
					if !ok {
						flush("channel_closed")
						return
					}
					batch = append(batch, entry)
					if len(batch) >= l.batchSize {
						flush("shutdown_drain")
					}
				default:
					flush("shutdown")
					return
				}
			}
		}
	}
}

func (l *Logger) writeBatch(ctx context.Context, entries []*Entry) error {
	// Insert the batch via the sqlc-generated query inside a single transaction.
	// PrevHash and EntryHash are computed atomically inside this transaction
	// starting from the database's actual latest entry_hash, guaranteeing atomicity
	// and an unbroken chain without risk of forking across retries.
	tx, err := l.db.Begin(ctx)
	if err != nil {
		return fmt.Errorf("beginning audit batch tx: %w", err)
	}
	defer tx.Rollback(ctx)

	q := db.New(tx)

	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock(7474002)"); err != nil {
		return fmt.Errorf("acquiring audit chain lock: %w", err)
	}

	lastHash, err := q.GetLastAuditEntryHash(ctx)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return fmt.Errorf("fetching last audit entry hash: %w", err)
	}
	prev := lastHash

	for i, e := range entries {
		e.PrevHash = prev
		e.EntryHash = computeHash(prev, e)
		prev = e.EntryHash

		paramsJSON, _ := json.Marshal(e.Params)
		var responseJSON json.RawMessage
		if e.ResponseData != nil {
			responseJSON, _ = json.Marshal(e.ResponseData)
		}
		err := q.InsertAuditEntry(ctx, db.InsertAuditEntryParams{
			Ts:                   e.Timestamp,
			AgentID:              e.AgentID,
			AgentClassID:         pgtype.Text{String: e.AgentClassID, Valid: e.AgentClassID != ""},
			Action:               e.Action,
			BankConnectionID:     pgtype.Text{String: e.BankConnectionID, Valid: e.BankConnectionID != ""},
			Params:               paramsJSON,
			ResponseData:         responseJSON,
			Decision:             e.Decision,
			DenyStage:            pgtype.Text{String: e.DenyStage, Valid: e.DenyStage != ""},
			DenyRule:             pgtype.Text{String: e.DenyRule, Valid: e.DenyRule != ""},
			DenyRef:              pgtype.Text{String: e.DenyRef, Valid: e.DenyRef != ""},
			Reason:               pgtype.Text{String: e.Reason, Valid: e.Reason != ""},
			TotalLatencyMs:       pgtype.Float8{Float64: e.TotalLatencyMs, Valid: true},
			KillswitchLatencyMs:  pgtype.Float8{Float64: e.KillswitchLatencyMs, Valid: true},
			PolicyLatencyMs:      pgtype.Float8{Float64: e.PolicyLatencyMs, Valid: true},
			SpendCheckLatencyMs:  pgtype.Float8{Float64: e.SpendCheckLatencyMs, Valid: true},
			ConstraintLatencyMs:  pgtype.Float8{Float64: e.ConstraintLatencyMs, Valid: true},
			DownstreamLatencyMs:  pgtype.Float8{Float64: e.DownstreamLatencyMs, Valid: true},
			GovernanceOverheadMs: pgtype.Float8{Float64: e.GovernanceOverheadMs, Valid: true},
			PrevHash:             pgtype.Text{String: e.PrevHash, Valid: true},
			EntryHash:            e.EntryHash,
		})
		if err != nil {
			return fmt.Errorf("inserting audit entry %d: %w", i, err)
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("committing audit batch: %w", err)
	}

	l.logger.Debug("flushed audit batch", "count", len(entries))
	return nil
}

type hashContent struct {
	Timestamp            time.Time `json:"ts"`
	AgentID              string    `json:"agent_id"`
	AgentClassID         string    `json:"agent_class_id"`
	Action               string    `json:"action"`
	BankConnectionID     string    `json:"bank_connection_id"`
	Params               any       `json:"params"`
	ResponseData         any       `json:"response_data"`
	Decision             string    `json:"decision"`
	DenyStage            string    `json:"deny_stage"`
	DenyRule             string    `json:"deny_rule"`
	DenyRef              string    `json:"deny_ref"`
	GovernanceOverheadMs float64   `json:"governance_overhead_ms"`
	Reason               string    `json:"reason"`
}

func computeHash(prevHash string, entry *Entry) string {
	c := hashContent{
		Timestamp:            entry.Timestamp.Truncate(time.Microsecond).UTC(),
		AgentID:              entry.AgentID,
		AgentClassID:         entry.AgentClassID,
		Action:               entry.Action,
		BankConnectionID:     entry.BankConnectionID,
		Params:               entry.Params,
		ResponseData:         entry.ResponseData,
		Decision:             entry.Decision,
		DenyStage:            entry.DenyStage,
		DenyRule:             entry.DenyRule,
		DenyRef:              entry.DenyRef,
		GovernanceOverheadMs: entry.GovernanceOverheadMs,
		Reason:               entry.Reason,
	}

	contentJSON, _ := json.Marshal(c)
	h := sha256.New()
	h.Write([]byte(prevHash))
	h.Write(contentJSON)
	return hex.EncodeToString(h.Sum(nil))
}
