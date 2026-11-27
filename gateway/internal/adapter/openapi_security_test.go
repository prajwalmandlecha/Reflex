package adapter

import (
	"encoding/json"
	"io"
	"testing"

	"github.com/getkin/kin-openapi/openapi3"
)

func TestExtractSchemaCircularRefDoesNotStackOverflow(t *testing.T) {
	node := &openapi3.Schema{Type: &openapi3.Types{"object"}, Properties: openapi3.Schemas{}}
	node.Properties["self"] = &openapi3.SchemaRef{Value: node}
	s := extractSchema(node)
	if s["type"] != "object" {
		t.Fatalf("unexpected extracted schema: %#v", s)
	}
}

func TestBuildRESTRequestPathHeaderCookieBodyHardening(t *testing.T) {
	bodySchema := &openapi3.Schema{
		Type: &openapi3.Types{"object"},
		Properties: openapi3.Schemas{
			"amount": &openapi3.SchemaRef{Value: &openapi3.Schema{Type: &openapi3.Types{"number"}}},
		},
	}
	doc := &openapi3.T{
		Paths: openapi3.NewPaths(
			openapi3.WithPath("/accounts/{id}/transfer", &openapi3.PathItem{
				Post: &openapi3.Operation{
					OperationID: "transfer",
					Parameters: openapi3.Parameters{
						{Value: &openapi3.Parameter{Name: "id", In: "path", Required: true}},
						{Value: &openapi3.Parameter{Name: "X-Trace", In: "header"}},
						{Value: &openapi3.Parameter{Name: "session", In: "cookie"}},
					},
					RequestBody: &openapi3.RequestBodyRef{
						Value: &openapi3.RequestBody{
							Content: openapi3.Content{
								"application/json": &openapi3.MediaType{
									Schema: &openapi3.SchemaRef{Value: bodySchema},
								},
							},
						},
					},
				},
			}),
		),
	}

	// Path traversal rejected
	if _, err := BuildRESTRequest("https://bank.example", doc, "transfer", map[string]any{"id": "../admin"}); err == nil {
		t.Fatal("expected error on path traversal segment")
	}
	if _, err := BuildRESTRequest("https://bank.example", doc, "transfer", map[string]any{"id": ".."}); err == nil {
		t.Fatal("expected error on .. segment")
	}

	// Header CRLF rejected
	if _, err := BuildRESTRequest("https://bank.example", doc, "transfer", map[string]any{"id": "acc1", "X-Trace": "ok\r\nX-Evil: 1"}); err == nil {
		t.Fatal("expected error on CRLF in header param")
	}

	// Cookie semicolon rejected
	if _, err := BuildRESTRequest("https://bank.example", doc, "transfer", map[string]any{"id": "acc1", "session": "abc; admin=1"}); err == nil {
		t.Fatal("expected error on semicolon in cookie param")
	}

	// Undeclared JSON body properties stripped
	req, err := BuildRESTRequest("https://bank.example", doc, "transfer", map[string]any{
		"id":         "acc1",
		"amount":     100,
		"is_admin":   true,
		"extra_role": "superuser",
	})
	if err != nil {
		t.Fatalf("unexpected error for valid request: %v", err)
	}
	rawBody, _ := io.ReadAll(req.Body)
	var decoded map[string]any
	if err := json.Unmarshal(rawBody, &decoded); err != nil {
		t.Fatalf("unmarshal body: %v", err)
	}
	if _, exists := decoded["is_admin"]; exists {
		t.Fatalf("undeclared body property leaked into request: %#v", decoded)
	}
	if decoded["amount"] != float64(100) {
		t.Fatalf("declared property amount missing: %#v", decoded)
	}
}
