package proxy

import (
	"encoding/json"
	"testing"
)

// The backend writes agp:tool_routing with per-tool redaction key lists; the
// gateway must decode them or param-level redaction silently no-ops.
func TestToolRouteEntryDecodesRedactKeys(t *testing.T) {
	raw := `{"bk-transfer":{"connection_id":"fun-bank","sensitive":false,"redact_request":["from"],"redact_response":["balance"]}}`
	var mapping map[string]toolRouteEntry
	if err := json.Unmarshal([]byte(raw), &mapping); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	e, ok := mapping["bk-transfer"]
	if !ok {
		t.Fatal("tool missing from decoded map")
	}
	if len(e.RedactRequest) != 1 || e.RedactRequest[0] != "from" {
		t.Fatalf("RedactRequest = %v, want [from]", e.RedactRequest)
	}
	if len(e.RedactResponse) != 1 || e.RedactResponse[0] != "balance" {
		t.Fatalf("RedactResponse = %v, want [balance]", e.RedactResponse)
	}
}
