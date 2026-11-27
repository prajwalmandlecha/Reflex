package constraints

import (
	"math"
	"testing"
	"time"

	"github.com/agp/gateway/internal/configcache"
)

func TestToFloatOKRejectsGarbageNaNInf(t *testing.T) {
	cases := []any{
		"100abc",
		"12.3.4",
		math.NaN(),
		math.Inf(1),
		math.Inf(-1),
		true,
		"",
		"not-a-number",
	}
	for _, tc := range cases {
		if _, ok := toFloatOK(tc); ok {
			t.Fatalf("toFloatOK(%#v) succeeded unexpectedly", tc)
		}
	}
	if v, ok := toFloatOK(" 42.5 "); !ok || v != 42.5 {
		t.Fatalf("expected (42.5, true), got (%v, %v)", v, ok)
	}
}

func TestRateLimitEntriesBucketRounding(t *testing.T) {
	// Window=15s with 10 subBuckets -> subSec ceil(15/10) = 2s -> total 20s >= 15s (not 10s!)
	entries := rateLimitEntries("rl:a1", "rlg:a1", "instance 'a1'", "transfer", 5, 15)
	if len(entries) != 10 {
		t.Fatalf("expected 10 sub-buckets, got %d", len(entries))
	}
	for _, e := range entries {
		if e.TTLSeconds != 15 {
			t.Fatalf("expected TTL 15, got %d", e.TTLSeconds)
		}
	}
}

func TestSharedRateLimitsDistinctWindowsDoNotCollide(t *testing.T) {
	cfg := &configcache.AgentConfig{
		ID:      "agent-1",
		ClassID: "cls-1",
		EffectiveConstraints: map[string]map[string]any{
			"transfer": {
				"shared_rate_limits": []any{
					map[string]any{"scope": "class", "max_calls": float64(5), "window_seconds": float64(60)},
					map[string]any{"scope": "class", "max_calls": float64(100), "window_seconds": float64(3600)},
				},
			},
		},
	}
	entries := (&Checker{}).CounterEntries(cfg, "transfer", nil)
	groups := map[string]bool{}
	for _, e := range entries {
		groups[e.Group] = true
	}
	if len(groups) != 2 {
		t.Fatalf("expected 2 distinct shared rate limit groups, got %v", groups)
	}
}

func TestCheckTimeWindowFailsClosedOnPartialOrMalformed(t *testing.T) {
	c := &Checker{}
	partial := &configcache.AgentConfig{
		EffectiveConstraints: map[string]map[string]any{
			"t": {"time_window": map[string]any{"start": "09:00", "end": ""}},
		},
	}
	if dr := c.CheckTimeWindow(partial, "t", time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)); dr == nil {
		t.Fatal("partial time_window must fail closed")
	}
	badFmt := &configcache.AgentConfig{
		EffectiveConstraints: map[string]map[string]any{
			"t": {"time_window": map[string]any{"start": "25:00", "end": "17:00"}},
		},
	}
	if dr := c.CheckTimeWindow(badFmt, "t", time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)); dr == nil {
		t.Fatal("invalid time_window must fail closed")
	}
}
