# Reflex Backend

The FastAPI control plane for Reflex. It manages agent classes and instances, downstream connections and tool discovery, Rego guardrail compilation and versioning, RBAC users and sessions, audit queries/verification, and WebSocket telemetry fan-out.

## Architecture

- **PostgreSQL (`asyncpg`)**: Stores agent classes/instances, Fernet-encrypted connection credentials, discovered tools/prompts/resources, policies, guardrail manifests, users/sessions, `audit_log`, and `user_audit_log`.
- **Redis (`redis[hiredis]`)**: Receives normalized agent/connection/routing state via `services/config_propagation.py` (keeping connection secrets Fernet-encrypted), publishes invalidations on `config:updates`, and streams gateway events from `gateway:events` into `event_processor.py` -> WebSockets.

## Layout

```text
backend/
├── Dockerfile
├── requirements.txt
└── app/
    ├── main.py                        # Lifespan, startup secret validation, CORS, routers
    ├── config.py                      # Pydantic settings
    ├── auth.py                        # Operator JWT/RBAC dependencies and internal token check
    ├── crypto.py                      # Fernet encryption/decryption for connection secrets
    ├── database.py                    # asyncpg pool and schema/seed initialization
    ├── redis_client.py                # Async Redis client
    ├── event_processor.py             # Redis pub/sub listener, rolling MetricsBuffer, WS fan-out
    ├── ws_manager.py                  # Topic-scoped WebSocket broadcast manager
    ├── slugify.py                     # Identifier normalization
    ├── models/                        # Pydantic schemas
    ├── routes/
    │   ├── auth.py                    # /api/v1/auth (login, me, logout, change-password)
    │   ├── users.py                   # RBAC user & session administration
    │   ├── agent_classes.py           # Agent class profiles & default guardrails
    │   ├── agent_instances.py         # Agent instances & per-agent overrides
    │   ├── bank_connections.py        # Native MCP / OpenAPI connections & custom headers
    │   ├── tools.py                   # Discovered tools & redaction configuration
    │   ├── policies.py                # Rego policy CRUD & gateway dry-run tests
    │   ├── guardrails.py              # Unified guardrail manifest import/export/diff/history
    │   ├── audit.py                   # Audit logs, CSV/JSON export, paginated chain verify
    │   ├── fleet.py                   # Fleet/class/agent emergency stops
    │   ├── fleet_caps.py              # Fleet-wide default caps, rate limits, and rules
    │   ├── tokens.py                  # Agent JWT minting
    │   ├── metrics.py                 # Live rolling MetricsBuffer snapshot
    │   ├── dashboard.py               # Command center summary counters
    │   ├── internal.py                # /internal/config/{agent_id} gateway fallback
    │   └── websockets.py              # /ws/activity, /ws/metrics, /ws/alerts, /ws/fleet
    └── services/
        ├── config_propagation.py      # Redis cache updates & constraint normalization
        ├── constraint_validation.py   # Validation for limits, caps, and time windows
        ├── guardrails.py              # Visual rules <-> Rego compilation & manifest helpers
        ├── mcp_discovery.py           # Downstream MCP tool/resource/prompt discovery
        ├── openapi_ingestion.py       # OpenAPI 3 parsing into MCP tool schemas
        ├── policy_engine.py           # Rego generation helpers
        └── spend_readout.py           # Active spend/rate-limit counter inspection from Redis
```

## Configuration

| Variable | Default | Description |
|---|---|---|
| `AGP_ENV` | `prod` | Fails closed outside `dev` if `JWT_SECRET`, `INTERNAL_API_TOKEN`, or `FERNET_KEY` is missing/default |
| `DATABASE_URL` | `postgresql+asyncpg://agp:agp@localhost:5433/agp` | Database URL (`pg_dsn` auto-derived for `asyncpg`) |
| `PG_DSN` | `""` | Optional explicit `asyncpg` DSN override |
| `REDIS_URL` | `redis://localhost:6379/0` | Redis URL |
| `JWT_SECRET` | `dev-secret-2026` | Shared HMAC secret (must match gateway) |
| `JWT_ISSUER` | `agp-gateway` | JWT issuer claim |
| `JWT_TTL_MINUTES` | `60` | Token TTL |
| `FERNET_KEY` | `""` | 32-byte urlsafe-base64 Fernet key shared with gateway |
| `INTERNAL_API_TOKEN` | `""` | Shared secret authenticating `/internal/*` and gateway verification calls |
| `GATEWAY_URL` | `http://localhost:8080` | Gateway URL used for policy dry-runs and fleet controls |
| `CORS_ORIGINS` | `*` | Comma-separated allowed browser origins |

## Local Development & Tests

```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

# Run unit tests
PYTHONPATH=. pytest -q

# Run dev server
AGP_ENV=dev uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload
```
