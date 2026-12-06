package proxy

import (
	"io"
	"log/slog"
	"testing"

	"github.com/agp/gateway/internal/crypto"
)

func TestBuildConnectionMapsDecryptsFernetInMemory(t *testing.T) {
	// Python-generated Fernet test vector (plaintext: "hello-from-python-fernet")
	const pyKey = "7uFL8NnRIXTm8cD3qCBPQYBdkWWU9TZ0nQ7htYUpQSE="
	const pyTok = "gAAAAABrFbJ7QsmzE9NKORg2dihpw2p6SjjwHhJ0tWrFnY74R7NjkEuFfJRzLiHpsiGDQ_JpCVvQ53b310IM4LcogrzZESxKI1YbLN3xRakr3dyyEwvzwX4="

	f, err := crypto.NewFernet(pyKey)
	if err != nil {
		t.Fatalf("NewFernet: %v", err)
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))

	mapping := map[string]connectionEntry{
		"conn-enc": {
			ID: "conn-enc",
			DownstreamAuth: &downstreamAuth{
				Type:            "bearer",
				EncryptedSecret: pyTok,
			},
			CustomHeaders: map[string]string{"X-Sandbox-ID": "sb-1"},
		},
	}

	// Without Fernet configured -> fail closed on secret, custom headers still preserved.
	pNoKey := &MCPProxy{logger: logger}
	noKeyAuth, _ := pNoKey.buildConnectionMaps(mapping)
	if noKeyAuth["conn-enc"] == nil || noKeyAuth["conn-enc"].Secret != "" {
		t.Fatalf("expected empty secret without FERNET_KEY, got %+v", noKeyAuth["conn-enc"])
	}
	if noKeyAuth["conn-enc"].CustomHeaders["X-Sandbox-ID"] != "sb-1" {
		t.Fatalf("expected custom headers preserved, got %+v", noKeyAuth["conn-enc"])
	}

	// With matching Fernet key -> decrypted in memory only.
	pWithKey := &MCPProxy{logger: logger, fernet: f}
	authMap, _ := pWithKey.buildConnectionMaps(mapping)
	if authMap["conn-enc"] == nil || authMap["conn-enc"].Secret != "hello-from-python-fernet" {
		t.Fatalf("expected decrypted secret, got %+v", authMap["conn-enc"])
	}
}
