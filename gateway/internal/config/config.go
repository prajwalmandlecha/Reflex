// Package config provides environment-based configuration for the gateway.
package config

import (
	"os"
	"strconv"
	"strings"
	"time"
)

// Config holds gateway configuration sourced from environment variables.
// NOTE: MCP downstream targets are NOT configured here. They are user-managed
// data registered via the Control Center UI (bank connections) and discovered
// by the gateway from the Redis agp:connections cache at startup and via
// hot-reload on config:updates pub/sub.
type Config struct {
	// Server ports
	MCPPort     string
	MetricsPort string

	// Redis
	RedisAddr     string
	RedisPassword string
	RedisDB       int
	RedisTLS      bool

	// Postgres
	PostgresDSN string

	// Backend Service URL for config cache misses
	BackendURL string

	// Shared secret sent as X-Internal-Token on backend /internal calls
	InternalToken string

	// Fernet symmetric key (shared with backend) to decrypt downstream creds in Redis
	FernetKey string

	// JWT & OAuth
	JWTSecret       string
	JWTIssuer       string
	AccessTokenTTL  time.Duration
	RefreshTokenTTL time.Duration

	// Audit
	AuditBatchSize     int
	AuditFlushInterval time.Duration

	// Policy
	PolicyPollInterval time.Duration
}

// Load reads configuration from environment variables with sensible defaults.
func Load() *Config {
	return &Config{
		MCPPort:     envOr("GATEWAY_MCP_PORT", "8080"),
		MetricsPort: envOr("GATEWAY_METRICS_PORT", "9090"),

		RedisAddr:     envOr("REDIS_ADDR", "localhost:6379"),
		RedisPassword: envOr("REDIS_PASSWORD", ""),
		RedisDB:       envIntOr("REDIS_DB", 0),
		RedisTLS:      envBoolOr("REDIS_TLS", false),

		PostgresDSN:   envOr("POSTGRES_DSN", ""),
		BackendURL:    envOr("BACKEND_URL", ""),
		InternalToken: envOr("INTERNAL_API_TOKEN", ""),
		FernetKey:     envOr("FERNET_KEY", ""),

		JWTSecret:       envOr("GATEWAY_JWT_SECRET", envOr("JWT_SECRET", "dev-secret-2026")),
		JWTIssuer:       envOr("GATEWAY_JWT_ISSUER", envOr("JWT_ISSUER", "agp-gateway")),
		AccessTokenTTL:  envDurationOr("GATEWAY_ACCESS_TOKEN_TTL", envDurationOr("GATEWAY_JWT_TTL", 1*time.Hour)),
		RefreshTokenTTL: envDurationOr("GATEWAY_REFRESH_TOKEN_TTL", 30*24*time.Hour),

		AuditBatchSize:     envIntOr("AUDIT_BATCH_SIZE", 100),
		AuditFlushInterval: envDurationOr("AUDIT_FLUSH_INTERVAL", 500*time.Millisecond),

		PolicyPollInterval: envDurationOr("POLICY_POLL_INTERVAL", 30*time.Second),
	}
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func envIntOr(key string, fallback int) int {
	if v := os.Getenv(key); v != "" {
		if n, err := strconv.Atoi(v); err == nil {
			return n
		}
	}
	return fallback
}

func envDurationOr(key string, fallback time.Duration) time.Duration {
	if v := os.Getenv(key); v != "" {
		if d, err := time.ParseDuration(v); err == nil {
			return d
		}
	}
	return fallback
}

func envBoolOr(key string, fallback bool) bool {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		if b, err := strconv.ParseBool(v); err == nil {
			return b
		}
	}
	return fallback
}
