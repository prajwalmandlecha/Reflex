package constraints

import (
	"testing"
	"time"

	"github.com/agp/gateway/internal/configcache"
)

func cfgWithWindow(start, end string) *configcache.AgentConfig {
	return &configcache.AgentConfig{
		EffectiveConstraints: map[string]map[string]any{
			"bk-transfer": {
				"time_window": map[string]any{"start": start, "end": end},
			},
		},
	}
}

func utc(h, m int) time.Time { return time.Date(2026, 1, 1, h, m, 0, 0, time.UTC) }

func TestCheckTimeWindow(t *testing.T) {
	c := &Checker{}

	// 09:00–17:00 — inside
	if dr := c.CheckTimeWindow(cfgWithWindow("09:00", "17:00"), "bk-transfer", utc(12, 0)); dr != nil {
		t.Fatalf("12:00 should be inside window, got deny %q", dr.Message)
	}
	// 09:00–17:00 — outside
	dr := c.CheckTimeWindow(cfgWithWindow("09:00", "17:00"), "bk-transfer", utc(20, 30))
	if dr == nil {
		t.Fatal("20:30 should be outside 09:00-17:00")
	}
	if dr.Stage != "constraint" || dr.RuleID != "outside_time_window" {
		t.Fatalf("unexpected deny contract: %+v", dr)
	}

	// Overnight window 22:00–06:00 wraps midnight
	night := cfgWithWindow("22:00", "06:00")
	if dr := c.CheckTimeWindow(night, "bk-transfer", utc(23, 0)); dr != nil {
		t.Fatal("23:00 should be inside overnight window")
	}
	if dr := c.CheckTimeWindow(night, "bk-transfer", utc(3, 0)); dr != nil {
		t.Fatal("03:00 should be inside overnight window")
	}
	if dr := c.CheckTimeWindow(night, "bk-transfer", utc(12, 0)); dr == nil {
		t.Fatal("12:00 should be outside overnight window")
	}

	// No window configured → no opinion
	if dr := c.CheckTimeWindow(&configcache.AgentConfig{}, "bk-transfer", utc(12, 0)); dr != nil {
		t.Fatal("no window must not deny")
	}

	// Malformed window → no opinion (validated at authoring time)
	if dr := c.CheckTimeWindow(cfgWithWindow("", ""), "bk-transfer", utc(12, 0)); dr != nil {
		t.Fatal("empty window must not deny")
	}
}
