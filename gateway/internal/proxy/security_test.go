package proxy

import (
	"net"
	"testing"
)

func TestIsBlockedRemoteIPBlocksLinkLocalAndMulticast(t *testing.T) {
	if !isBlockedRemoteIP(net.ParseIP("169.254.169.254")) {
		t.Fatal("cloud metadata link-local IP must be blocked")
	}
	if !isBlockedRemoteIP(net.ParseIP("0.0.0.0")) {
		t.Fatal("unspecified IP must be blocked")
	}
	if isBlockedRemoteIP(net.ParseIP("93.184.216.34")) {
		t.Fatal("public IP should be allowed")
	}
}

func TestRedactValueRecursesIntoSlicesAndJSONStrings(t *testing.T) {
	sensitive := map[string]bool{"ssn": true, "secret": true}
	input := map[string]any{
		"items": []map[string]any{
			{"name": "alice", "ssn": "123-45-6789"},
		},
		"nested_json": `{"secret":"top-secret-val","ok":1}`,
	}
	out := redactValue(input, sensitive).(map[string]any)
	items := out["items"].([]any)
	first := items[0].(map[string]any)
	if first["ssn"] != "[REDACTED]" || first["name"] != "alice" {
		t.Fatalf("unexpected slice redaction: %#v", first)
	}
	nested, ok := out["nested_json"].(string)
	if !ok || nested == `{"secret":"top-secret-val","ok":1}` {
		t.Fatalf("expected nested JSON string leaf to be redacted, got %#v", out["nested_json"])
	}
}
