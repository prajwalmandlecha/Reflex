package oauth

import (
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/agp/gateway/internal/authn"
	"github.com/golang-jwt/jwt/v5"
)

func newTestOAuthServer(t *testing.T) (*Server, *MemoryStore, *authn.JWTManager) {
	t.Helper()
	store := NewMemoryStore()
	mgr := authn.NewJWTManager("test-secret", "reflex-gateway", time.Hour)
	srv := NewServerWithStore(store, mgr, "http://localhost:8080", time.Hour, 24*time.Hour, slog.New(slog.NewTextHandler(io.Discard, nil)))
	return srv, store, mgr
}

func TestClientCredentialsDoesNotIssueRefreshToken(t *testing.T) {
	srv, store, _ := newTestOAuthServer(t)
	ctx := context.Background()
	err := store.SaveClient(ctx, &OAuthClient{
		ClientID:         "c1",
		ClientSecretHash: HashValue("secret1"),
		GrantTypes:       []string{"client_credentials"},
		AgentID:          "bot-1",
		AgentKind:        "payments",
	}, time.Hour)
	if err != nil {
		t.Fatalf("save client: %v", err)
	}

	form := url.Values{}
	form.Set("grant_type", "client_credentials")
	form.Set("client_id", "c1")
	form.Set("client_secret", "secret1")
	req := httptest.NewRequest(http.MethodPost, "/token", strings.NewReader(form.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	w := httptest.NewRecorder()
	srv.HandleToken(w, req)

	if w.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d: %s", w.Code, w.Body.String())
	}
	var resp TokenResponse
	if err := json.Unmarshal(w.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if resp.RefreshToken != "" {
		t.Fatalf("client_credentials must not issue refresh_token, got %q", resp.RefreshToken)
	}
}

func TestRefreshTokenAuthenticatesClientBeforeConsuming(t *testing.T) {
	srv, store, _ := newTestOAuthServer(t)
	ctx := context.Background()
	_ = store.SaveClient(ctx, &OAuthClient{
		ClientID:         "c1",
		ClientSecretHash: HashValue("right-secret"),
		GrantTypes:       []string{"authorization_code", "refresh_token"},
		AgentID:          "bot-1",
		AgentKind:        "payments",
	}, time.Hour)
	_ = store.SaveRefreshToken(ctx, "rt-123", &RefreshTokenRecord{
		ClientID:      "c1",
		AgentID:       "bot-1",
		AgentKind:     "payments",
		PolicyVersion: 1,
		Scope:         "mcp",
		CreatedAt:     time.Now().UTC(),
		ExpiresAt:     time.Now().UTC().Add(time.Hour),
	}, time.Hour)

	// Bad secret -> 401 AND refresh token MUST NOT be consumed!
	badForm := url.Values{}
	badForm.Set("grant_type", "refresh_token")
	badForm.Set("client_id", "c1")
	badForm.Set("client_secret", "wrong-secret")
	badForm.Set("refresh_token", "rt-123")
	req := httptest.NewRequest(http.MethodPost, "/token", strings.NewReader(badForm.Encode()))
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	w := httptest.NewRecorder()
	srv.HandleToken(w, req)
	if w.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 on wrong secret, got %d", w.Code)
	}

	// Legitimate client can still use rt-123 afterward.
	goodForm := url.Values{}
	goodForm.Set("grant_type", "refresh_token")
	goodForm.Set("client_id", "c1")
	goodForm.Set("client_secret", "right-secret")
	goodForm.Set("refresh_token", "rt-123")
	req2 := httptest.NewRequest(http.MethodPost, "/token", strings.NewReader(goodForm.Encode()))
	req2.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	w2 := httptest.NewRecorder()
	srv.HandleToken(w2, req2)
	if w2.Code != http.StatusOK {
		t.Fatalf("expected 200 with right secret, got %d: %s", w2.Code, w2.Body.String())
	}
}

func TestExtractSessionUserRejectsEmptyRole(t *testing.T) {
	srv, _, _ := newTestOAuthServer(t)
	now := time.Now()
	tok := jwt.NewWithClaims(jwt.SigningMethodHS256, authn.UserSessionClaims{
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    "reflex-gateway",
			Subject:   "u1",
			ID:        "jti-1",
			ExpiresAt: jwt.NewNumericDate(now.Add(time.Hour)),
		},
		Email: "user@reflex.local",
		Role:  "",
		Type:  "user_session",
	})
	signed, _ := tok.SignedString([]byte("test-secret"))
	req := httptest.NewRequest(http.MethodGet, "/authorize", nil)
	req.Header.Set("Authorization", "Bearer "+signed)
	if _, _, ok := srv.extractSessionUser(req); ok {
		t.Fatal("extractSessionUser must reject session JWT with empty role")
	}
}
