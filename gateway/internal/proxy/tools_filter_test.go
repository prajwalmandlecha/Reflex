package proxy

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/getkin/kin-openapi/openapi3"
)

func TestOpenAPIToolsListEmptyWhitelistExposesNoTools(t *testing.T) {
	spec := `{
		"openapi": "3.0.0",
		"info": {"title": "Test", "version": "1.0"},
		"paths": {
			"/balance": {
				"get": {
					"operationId": "getBalance",
					"responses": {"200": {"description": "ok"}}
				}
			}
		}
	}`
	doc, err := openapi3.NewLoader().LoadFromData([]byte(spec))
	if err != nil {
		t.Fatalf("load openapi: %v", err)
	}

	p := &MCPProxy{
		logger: slog.Default(),
		openAPITargets: map[string]*OpenAPISpecTarget{
			"bank-1": {BaseURL: "http://example.local", Doc: doc},
		},
	}

	req := httptest.NewRequest(http.MethodPost, "/mcp", bytes.NewBufferString(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`))
	rec := httptest.NewRecorder()
	rpcReq := map[string]any{
		"jsonrpc": "2.0",
		"id":      float64(1),
		"method":  "tools/list",
	}

	p.handleOpenAPIRequest(rec, req, p.openAPITargets["bank-1"], rpcReq, "tools/list", "bank-1", "agent-1", "payments", "payments", nil, nil, time.Now())

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	var payload struct {
		Result struct {
			Tools []any `json:"tools"`
		} `json:"result"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode response: %v", err)
	}
	if len(payload.Result.Tools) != 0 {
		t.Fatalf("tools count = %d, want 0 when allowedTools is empty", len(payload.Result.Tools))
	}
}
