# Reflex

Reflex is an MCP (Model Context Protocol) reverse proxy and governance control plane for AI agents. It sits in front of downstream MCP and OpenAPI/REST servers, authenticating agent calls, evaluating Rego policies, enforcing atomic rate and spend limits, and recording a SHA-256 hash-chained audit log.

## Architecture

![Reflex System Architecture](./docs/Architecture-Diagram.png)

Reflex splits traffic between a stateless Go data plane and a Python management control plane:

- **Gateway (`gateway/`, port `8080`)**: Go reverse proxy serving a single `POST /mcp` endpoint (plus OAuth 2.1 discovery/token endpoints and loopback Prometheus metrics on `127.0.0.1:9090`). Evaluates agent requests in-process without touching Python on the hot path.
- **Backend (`backend/`, port `8000`)**: FastAPI control plane handling RBAC/auth, connection management, OpenAPI/MCP discovery, Rego compilation, guardrail versioning, keyset-paginated audit verification, and WebSocket fan-out (`/ws/activity`, `/ws/metrics`, `/ws/alerts`, `/ws/fleet`).
- **Frontend (`frontend/`, port `3000`)**: Next.js 13.5 console proxying `/api/v1/*` and `/ws/*` to the backend via Next.js rewrites.
- **PostgreSQL 16 (`127.0.0.1:5433`)**: Source of truth for agent classes/instances, encrypted connection credentials, tool schemas, Rego policies, fleet caps, users/sessions, and `audit_log`.
- **Redis 7.2 (`127.0.0.1:6379`)**: Stores active agent configs, kill-switch keys, sliding-window rate/spend counters, OAuth tokens, and Fernet-encrypted downstream connection credentials, plus pub/sub channels (`config:updates`, `gateway:events`).

### Request Governance Pipeline

Every `tools/call`, `resources/read`, and `prompts/get` request at `/mcp` passes through four inline checks before forwarding downstream:

1. **Killswitch**: Single pipelined Redis check against `agp:kill:fleet`, `agp:kill:class:{id}`, and `agp:kill:agent:{id}`.
2. **Static Constraints**: Validates required/capped parameter presence, required money fields, allowed time windows, and per-parameter max ceilings (for `tools/call`).
3. **OPA / Rego Policy**: Lock-free `atomic.Pointer` evaluation of compiled Rego policies, hot-reloaded via Redis pub/sub and Postgres polling.
4. **Atomic Rate & Spend Limits**: Single Redis Lua script commits per-tool sliding-window rate limits, per-parameter spend caps, and shared class/fleet caps all-or-nothing. If a downstream call fails (`5xx` or unreachable), committed counters are rolled back.

Approved calls are forwarded to either native MCP servers or OpenAPI-virtualized REST endpoints with configured credentials (decrypted only in gateway memory) and custom headers injected, sensitive fields redacted, and every decision written in batches to `audit_log` under `pg_advisory_xact_lock` to preserve a linear `prev_hash -> entry_hash` chain.

## Repository Layout

| Path | Stack | Purpose | Docs |
|---|---|---|---|
| [`gateway/`](./gateway) | Go 1.26, OPA v1.18, pgx, sqlc | MCP proxy, OAuth 2.1, governance pipeline, Fernet decryption, audit writer | [gateway/README.md](./gateway/README.md) |
| [`backend/`](./backend) | Python 3.12, FastAPI, asyncpg, redis | Control-plane REST API, Rego compiler, discovery, WebSockets | [backend/README.md](./backend/README.md) |
| [`frontend/`](./frontend) | Next.js 13.5, React 18, Tailwind CSS | Operator UI (Command Center, Guardrails, Connections, Audit, Metrics) | [frontend/README.md](./frontend/README.md) |
| [`bin/reflex`](./bin/reflex) | Python 3 stdlib CLI | Guardrail CLI (`validate`, `diff`, `apply`, `export`) | — |
| [`db/migrations/`](./db/migrations) | PostgreSQL 16 | Ordered SQL migrations (`001`–`004`) | — |
| [`docs/`](./docs) | — | Architecture diagram | — |

## Quick Start

### 1. Configure Environment

Both `backend` and `gateway` fail closed outside `AGP_ENV=dev` if required secrets are missing or left as dev defaults. Create `.env` from `.env.example` before starting:

```bash
cp .env.example .env
```

Generate and set strong values in `.env`:

```bash
# JWT_SECRET and INTERNAL_API_TOKEN
openssl rand -hex 32

# FERNET_KEY (must match across backend and gateway)
python3 -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
```

### 2. Start the Stack

```bash
docker compose up -d --build
```

Services exposed by [`docker-compose.yml`](./docker-compose.yml):

| Service | Address | Notes |
|---|---|---|
| Frontend UI | `http://localhost:3000` | Operator console |
| MCP Gateway | `http://localhost:8080/mcp` | Agent traffic and OAuth 2.1 |
| Backend API | `http://localhost:8000` | Control-plane REST & WebSockets |
| Gateway Metrics | `http://127.0.0.1:9090/metrics` | Loopback-only Prometheus endpoint |
| PostgreSQL | `127.0.0.1:5433` | Loopback-only host binding |
| Redis | `127.0.0.1:6379` | Loopback-only host binding, password-protected |

### 3. Tests and Verification

```bash
# Gateway (sqlc check, vet, unit tests, binary build)
cd gateway && sqlc compile && sqlc vet && go vet ./... && go test -count=1 ./... && go build ./cmd/gateway

# Backend unit tests
cd backend && PYTHONPATH=. .venv/bin/pytest -q

# Frontend typecheck, lint, production build
cd frontend && npm run typecheck && npm run lint && npm run build
```
