package authn

import (
	"testing"
	"time"

	"github.com/golang-jwt/jwt/v5"
)

func signSessionToken(t *testing.T, secret string, claims UserSessionClaims) string {
	t.Helper()
	tok := jwt.NewWithClaims(jwt.SigningMethodHS256, claims)
	s, err := tok.SignedString([]byte(secret))
	if err != nil {
		t.Fatalf("sign token: %v", err)
	}
	return s
}

func TestValidateUserSessionRequiresIssuerTypeAndJTI(t *testing.T) {
	mgr := NewJWTManager("test-secret", "reflex-control-center", time.Hour)
	now := time.Now()

	// Valid session token passes.
	good := signSessionToken(t, "test-secret", UserSessionClaims{
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    "reflex-control-center",
			Subject:   "user-1",
			ID:        "jti-123",
			IssuedAt:  jwt.NewNumericDate(now),
			ExpiresAt: jwt.NewNumericDate(now.Add(time.Hour)),
		},
		Email: "admin@reflex.local",
		Role:  "admin",
		Type:  "user_session",
	})
	if _, err := mgr.ValidateUserSession(good); err != nil {
		t.Fatalf("valid session rejected: %v", err)
	}

	// Wrong issuer rejected.
	badIss := signSessionToken(t, "test-secret", UserSessionClaims{
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    "other-service",
			Subject:   "user-1",
			ID:        "jti-123",
			ExpiresAt: jwt.NewNumericDate(now.Add(time.Hour)),
		},
		Email: "admin@reflex.local",
		Role:  "admin",
		Type:  "user_session",
	})
	if _, err := mgr.ValidateUserSession(badIss); err == nil {
		t.Fatal("expected rejection for wrong issuer")
	}

	// Missing type != user_session rejected (e.g. agent JWT swapped in).
	badType := signSessionToken(t, "test-secret", UserSessionClaims{
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    "reflex-control-center",
			Subject:   "user-1",
			ID:        "jti-123",
			ExpiresAt: jwt.NewNumericDate(now.Add(time.Hour)),
		},
		Email: "admin@reflex.local",
		Role:  "admin",
		Type:  "agent_access",
	})
	if _, err := mgr.ValidateUserSession(badType); err == nil {
		t.Fatal("expected rejection for wrong session type")
	}

	// Missing jti rejected.
	noJTI := signSessionToken(t, "test-secret", UserSessionClaims{
		RegisteredClaims: jwt.RegisteredClaims{
			Issuer:    "reflex-control-center",
			Subject:   "user-1",
			ExpiresAt: jwt.NewNumericDate(now.Add(time.Hour)),
		},
		Email: "admin@reflex.local",
		Role:  "admin",
		Type:  "user_session",
	})
	if _, err := mgr.ValidateUserSession(noJTI); err == nil {
		t.Fatal("expected rejection for missing jti")
	}
}
