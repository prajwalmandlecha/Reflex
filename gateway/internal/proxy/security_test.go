package proxy

import (
	"net"
	"net/http"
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

func TestInjectDownstreamAuthCustomHeadersAndReservedProtection(t *testing.T) {
	req, err := http.NewRequest("POST", "https://funapi.dev/api/bank/v1/transfers", nil)
	if err != nil {
		t.Fatal(err)
	}
	auth := &downstreamAuth{
		Type:   "bearer",
		Secret: "qa-admin-token",
		CustomHeaders: map[string]string{
			"X-Sandbox-ID":  "reflex-demo",
			"Authorization": "Bearer evil-override",
			"Host":          "evil.example",
			"Bad\r\nHeader": "oops",
		},
	}
	injectDownstreamAuth(req, auth)

	if got := req.Header.Get("X-Sandbox-ID"); got != "reflex-demo" {
		t.Fatalf("expected X-Sandbox-ID=reflex-demo, got %q", got)
	}
	if got := req.Header.Get("Authorization"); got != "Bearer qa-admin-token" {
		t.Fatalf("expected bearer auth to take precedence, got %q", got)
	}
	if got := req.Header.Get("Host"); got != "" {
		t.Fatalf("expected reserved Host header to be skipped, got %q", got)
	}

	// Explicit per-call header should not be overwritten by connection default.
	req2, _ := http.NewRequest("POST", "https://funapi.dev/api/bank/v1/transfers", nil)
	req2.Header.Set("X-Sandbox-ID", "explicit-override")
	injectDownstreamAuth(req2, auth)
	if got := req2.Header.Get("X-Sandbox-ID"); got != "explicit-override" {
		t.Fatalf("expected explicit X-Sandbox-ID override to be preserved, got %q", got)
	}
}
