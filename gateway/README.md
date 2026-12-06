# Reflex Gateway

The Go data plane for Reflex. It exposes a single `/mcp` reverse-proxy endpoint for AI agents, enforces killswitches, static constraints, OPA/Rego policies, and atomic Redis Lua rate/spend limits inline, and logs every decision to a SHA-256 hash-chained Postgres audit ledger.

Operator CRUD, token minting, policy authoring, and WebSockets live in [`backend/`](../backend).

## Endpoints

### Agent & OAuth 2.1 (`:8080`)

| Endpoint | Purpose |
|---|---|
| `POST /mcp` | Single MCP JSON-RPC endpoint (`initialize`, `tools/list`, `tools/call`, `resources/list`, `resources/read`, `prompts/list`, `prompts/get`, notifications) |
| `GET /.well-known/oauth-authorization-server` | OAuth 2.1 Authorization Server metadata (also under `/oauth/...`) |
| `GET /.well-known/oauth-protected-resource` | OAuth 2.1 Protected Resource metadata |
| `GET/POST /authorize`, `POST /register`, `POST /token`, `POST /revoke` | OAuth 2.1 dynamic client registration and token lifecycle |

### Operational & Internal

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET /health` | None | Liveness check (`{"status":"ok","service":"agp-gateway"}`) |
| `GET /v1/audit/verify` | `X-Internal-Token` | Keyset-paginated SHA-256 verification of `audit_log` |
| `POST /internal/policy/test` | `X-Internal-Token` | Evaluate candidate Rego against a test payload |
| `GET :9090/metrics` | Loopback only | Prometheus counters and per-stage latency histograms |

## Request Flow

1. **Identity & Config Lookup**: Validates Bearer JWT claims and resolves effective agent configuration (`sync.Map` -> Redis `agp:inst:{id}` -> Backend `/internal/config/{id}`), failing closed if unavailable.
2. **Governance (`internal/proxy/governance.go`)**:
   - **Killswitch**: Pipelined Redis check on fleet, class, and agent keys.
   - **Constraints**: Parameter presence, required money fields, execution time windows, and per-parameter max ceilings (`tools/call`).
   - **Policy**: Embedded OPA/Rego evaluation via `atomic.Pointer`, hot-reloaded on Redis pub/sub and Postgres polling.
   - **Spend & Rate Limits**: Atomic Redis Lua commit across sliding-window rate buckets, per-param spend caps, and shared class/fleet caps (rolled back automatically if the downstream call fails).
3. **Downstream Forwarding**: Dispatches to native MCP connections or OpenAPI-virtualized REST targets discovered from Redis `agp:connections`. Stored credentials stay Fernet-encrypted in Redis and are decrypted only in gateway process memory using `FERNET_KEY`.
4. **Telemetry & Audit**: Publishes live events to Redis `gateway:events` and flushes redacted audit rows in batched Postgres transactions guarded by `pg_advisory_xact_lock`.

## Configuration

| Variable | Default | Notes |
|---|---|---|
| `GATEWAY_MCP_PORT` | `8080` | MCP listener port |
| `GATEWAY_METRICS_PORT` | `9090` | Prometheus listener port |
| `AGP_ENV` | — | Set to `dev` locally; outside `dev`, missing/default `JWT_SECRET` or missing `FERNET_KEY` refuses startup |
| `GATEWAY_JWT_SECRET` / `JWT_SECRET` | `dev-secret-2026` | Shared HS256 secret matching backend |
| `GATEWAY_JWT_ISSUER` / `JWT_ISSUER` | `agp-gateway` | Validated `iss` claim |
| `FERNET_KEY` | — | 32-byte urlsafe-base64 key shared with backend to decrypt downstream credentials in memory |
| `INTERNAL_API_TOKEN` | — | Required shared token for `/internal/*` and `/v1/audit/verify` outside `dev` |
| `ALLOW_PRIVATE_DOWNSTREAM` | `false` | Permits downstream targets on private/loopback IPs |
| `REDIS_ADDR` / `REDIS_PASSWORD` / `REDIS_DB` / `REDIS_TLS` | `localhost:6379` / `""` / `0` / `false` | Redis connection settings |
| `POSTGRES_DSN` | `""` | PostgreSQL connection string |
| `BACKEND_URL` | `""` | Backend URL used on Redis config cache misses |
| `AUDIT_BATCH_SIZE` / `AUDIT_FLUSH_INTERVAL` | `100` / `500ms` | Audit batch writer tuning |
| `POLICY_POLL_INTERVAL` | `30s` | Fallback Rego poll interval |

## Layout

```text
gateway/
├── cmd/gateway/main.go         # Entrypoint, HTTP servers, startup validation
├── db/
│   ├── schema.sql              # Schema snapshot used by sqlc
│   └── queries/                # sqlc queries (audit, policies)
├── internal/
│   ├── adapter/                # OpenAPI-to-MCP translation
│   ├── audit/                  # Hash-chained batch writer + keyset-paginated verifier
│   ├── authn/                  # JWT signing & verification
│   ├── authz/                  # Embedded OPA engine + pub/sub reload
│   ├── config/                 # Environment config loader
│   ├── configcache/            # Agent config cache (memory -> Redis -> backend)
│   ├── constraints/            # Static constraint checks and Lua counter entry builders
│   ├── crypto/                 # Python-compatible Fernet decryption
│   ├── db/                     # sqlc-generated query code
│   ├── deny/                   # Structured deny reason types
│   ├── killswitch/             # Pipelined Redis killswitch checks
│   ├── metrics/                # Prometheus metrics
│   ├── oauth/                  # OAuth 2.1 / RFC 8414 / RFC 7591 / RFC 9728 server
│   ├── proxy/                  # /mcp handler, governance pipeline, downstream forwarding
│   └── spend/                  # Atomic Redis Lua limiter + rollback
├── policies/default.rego       # Baseline policy
├── Dockerfile
└── sqlc.yaml
```

## Development

```bash
cd gateway
sqlc compile && sqlc vet
go vet ./...
go test -count=1 ./...
go build ./cmd/gateway
```
