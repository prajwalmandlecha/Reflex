# Reflex — Governance Layer for Financial AI Agents

[![Go Version](https://img.shields.io/badge/Go-1.26-blue.svg)](https://golang.org)
[![Next.js](https://img.shields.io/badge/Next.js-13.5-black.svg)](https://nextjs.org)
[![FastAPI](https://img.shields.io/badge/FastAPI-0.115-009688.svg)](https://fastapi.tiangolo.com)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-16-blue.svg)](https://postgresql.org)
[![Redis](https://img.shields.io/badge/Redis-7.2-red.svg)](https://redis.io)
[![OPA](https://img.shields.io/badge/OPA-v1.18-blueviolet.svg)](https://openpolicyagent.org)
[![License](https://img.shields.io/badge/License-Apache--2.0-green.svg)](LICENSE)

**Reflex** is an enterprise-grade **In-Flight Security Interceptor & Transparent Reverse Proxy** for autonomous AI agents operating in financial services and high-compliance enterprise environments.

It provides real-time governance infrastructure that empowers financial institutions to deploy fleets of autonomous AI agents safely—enforcing granular attribute-based tool permissions (ABAC), sub-millisecond governance decisions (measured p95 ≤0.62 ms, p99 ~1 ms — see [Measured Performance](#-measured-performance)), atomic dynamic spend limits, real-time rate limiting, embedded OPA policy evaluation, and tamper-evident SHA-256 cryptographic audit trails.

---

## 🏛️ System Architecture

Reflex sits transparently between autonomous AI Agents (LangChain, CrewAI, AutoGen, VS Code Copilot, Claude Desktop) and high-value Downstream Banking APIs (Identity, Payments, Risk Ops):

<p align="center">
  <img src="./docs/Architecture-Diagram.png" alt="Reflex System Architecture Diagram" width="100%" />
</p>

### End-to-End Governance Flow

1. **Agent Invocation**: AI agents submit standard **Model Context Protocol (MCP)** JSON-RPC requests (`tools/list` or `tools/call`) to the Gateway (`:8080`).
2. **In-Flight Security Gauntlet**:
   - **Revocation & Fleet Halt Check**: Immediate validation against pipeline-cached Redis revocation keys — ~61 µs per check (measured).
   - **Embedded OPA Policy Engine**: Lock-free, in-memory Rego policy evaluation enforcing fine-grained ABAC rules.
   - **Atomic Spend Cap Engine**: Redis Lua scripts execute atomic per-parameter budget deductions and rate limits.
   - **Cryptographic Audit Ledger**: Computes tamper-evident SHA-256 chained hashes (`entry_hash = SHA-256(prev_hash || row_data)`) stored in PostgreSQL.
3. **Transparent Forwarding**: Approved requests are forwarded to target downstream Bank MCP servers (`bank-identity`, `bank-payments`, `bank-financial`, `bank-risk`).
4. **Control Plane & Instrumentation**: FastAPI backend coordinates policy compilation, OpenAPI virtual registration, and streams live telemetry over WebSockets to the Next.js Control Center UI.

---

## 🌟 Key Capabilities

- 🛡️ **In-Flight Multi-Stage Governance Gauntlet**: Evaluates every tool invocation attempt in real time across 5 safety stages before hitting core banking infrastructure.
- ⚡ **Killswitch & Fleet Halt**: Instantly revoke individual agent instances or halt the entire agent fleet via Redis pipelines. The killswitch check itself measures ~61 µs, and a halted fleet denies in ~0.03 ms p50 / ≤0.18 ms p99 (server-side, 750 denials at 8-way concurrency — see [Measured Performance](#-measured-performance)).
- 🔍 **Dynamic Discovery Schema Filtering**: Filters `tools/list` output per agent profile to eliminate LLM hallucinations and prevent unauthorized tool access.
- 💰 **Atomic Spend Cap Engine**: Prevents race conditions and budget overshoots using atomic Redis Lua scripts enforcing per-parameter spending caps (per-call max, hourly, and daily) scoped to each tool's numeric fields.
- 📜 **Embedded OPA Rego Policy Engine**: Lock-free, in-memory Open Policy Agent evaluation with atomic hot-reloading driven by PostgreSQL changes.
- 🔒 **Tamper-Evident SHA-256 Audit Ledger**: Cryptographically chained audit ledger (`entry_hash = SHA-256(prev_hash || row_data)`) with an online audit verification engine.
- 📊 **Real-Time Instrumentation & Control Center**: Next.js 13 dark-mode management console with live WebSocket telemetry streams, visual rule builder, and latency percentiles (P50/P95/P99).
- 🔌 **OpenAPI Virtualization**: Dynamically convert legacy REST/OpenAPI specs into AI-accessible MCP tools on the fly.

---

## 📂 Platform Directory & Documentation Layout

Reflex is organized into modular, decoupled microservices:

| Directory                        | Tech Stack                                                | Description                                                                                                                                       | Sub-Readme Link                       |
| -------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| ⚡ [**`gateway/`**](./gateway)   | Go 1.26, OPA, Redis, PostgreSQL, sqlc                     | High-throughput transparent reverse proxy, MCP interceptor, embedded OPA engine, per-parameter spend cap limiter, and cryptographic audit logger. | [Gateway Docs](./gateway/README.md)   |
| ⚙️ [**`backend/`**](./backend)   | Python 3.12, FastAPI, Pydantic, asyncpg, Redis Pub/Sub    | Control Plane API, Rego policy compiler, guardrail versioning, agent lifecycle manager, OpenAPI virtualizer, and event publisher.                 | [Backend Docs](./backend/README.md)   |
| 🌐 [**`frontend/`**](./frontend) | Next.js 13.5, React 18, Tailwind CSS, Lucide Icons        | Operator dashboard featuring live fleet monitor, agent class/fleet guardrail studio, audit verification, and performance instrumentation.           | [Frontend Docs](./frontend/README.md) |
| 🖥️ [**`bin/`**](./bin)           | Python 3 stdlib CLI                                       | `reflex` CLI (`guardrail validate`, `diff`, `apply`, `export`) for managing guardrail manifests.                                                  | —                                     |
| 📁 [**`docs/`**](./docs)         | System architecture diagram                               | —                                                                                                                                                 | —                                     |
| 🗄️ [**`db/`**](./db)             | PostgreSQL 16 Migrations                                  | Ordered SQL schema migrations (`001_initial_schema.sql`, `002_rbac_and_users.sql`, `003_fleet_and_caps.sql`).                                     | —                                     |

---

## ⏱️ Measured Performance

Every latency claim in this README is backed by measurement on the running stack — the gateway's own per-stage timings recorded in `audit_log`, plus its Prometheus histograms. No client wall-clock numbers are used as claims.

**Method:** `docker compose up`, a mock MCP bank upstream, one gateway instance, `pay-agent-01` (class `payments`), 16 concurrent clients. Three runs, ~9,000 governed `tools/call` requests, plus 750 denials with the fleet halted (8 concurrent clients). Dev hardware, no tuning, no warm-up beyond container start.

| Measurement | n | p50 | p95 | p99 |
|---|---|---|---|---|
| Governance decision — allow | ~1,700 | 0.213 ms | 0.43–0.45 ms | 0.66–0.68 ms |
| Governance decision — deny | ~1,300 | 0.307 ms | 0.57–0.62 ms | 0.78–0.91 ms¹ |
| Killswitch denial — fleet halted | 276–350 | 0.029 ms | 0.063 ms | 0.11–0.18 ms |
| End-to-end deny — all stages | ~1,300 | 0.90 ms | — | 6.0–8.4 ms |
| End-to-end allow | ~1,700 | 4.76 ms | — | 211 ms² |

Per-stage cost (mean, from `:9090/metrics`): killswitch check **61 µs**, OPA policy evaluation **218 µs**, spend / rate-limit Lua commit **4.7 µs**, per-parameter constraint check **1.5 µs**.

¹ p99 is sample-size sensitive: on a 130-denial subset it measured 1.31 ms. Sub-millisecond holds at p50 and p95; treat p99 as "about 1 ms".
² The allow tail is the mock downstream and the single gateway process saturating, not governance — at ~1,100–1,700 req/s the mock bank, not the gateway, was the bottleneck.

**What that means for the claims above:**

- "Sub-millisecond" applies to the **governance decision stage** (killswitch + constraint + OPA + spend) at **p95**, and to **fleet-halt denials** at p99 (≤0.18 ms). It is not a promise about end-to-end latency, and p99 governance sits around 1 ms.
- End-to-end deny is p50 ~0.9 ms and p99 6–8 ms under 16-way concurrency; a single deny on an idle box measured 0.45–0.82 ms.
- Halt denials are written to the audit log with `deny_stage = killswitch` (this was added after the first benchmark showed they were untraced).
- With no platform traffic, `/api/v1/metrics/snapshot` returns empty percentiles by design — it measures live traffic only.

### What inserting the gateway actually costs (A/B)

`governance_overhead_ms` is **not** the cost of putting Reflex in the middle — it only covers the decision stages. The insertion cost is a paired A/B: same client, same payloads, same concurrency, persistent connections, once direct to the upstream and once through the gateway. The upstream in this test is a minimal Node MCP server (keep-alive, no framework) so the measurement is not polluted by the earlier Python mock.

| Path | n | p50 | p95 | p99 |
|---|---|---|---|---|
| Direct client → upstream | 500 | 0.64 ms | 1.66 ms | 2.17 ms |
| Client → gateway → upstream | 500 | 2.42 ms | 4.17 ms | 4.69 ms |
| **Added by the gateway** | | **+1.79 ms** | **+2.51 ms** | **+2.53 ms** |

Server-side split of the proxied arm (from `audit_log`, same run): total **1.78 ms** p50 = **gateway overhead 0.66 ms** + upstream phase **1.12 ms**. Inside that 0.66 ms: governance stage **0.18 ms**, plumbing (JWT verify, config lookup, parse, response write, audit enqueue) **0.29 ms**, remainder serialization/clock. So governance is ≈10% of a governed call — which is what the Performance view's gauge now shows (`total − upstream`), with the governance stage as a secondary line.

That leaves ~1.1 ms of the client-observed delta in the extra network hop and queueing. Two accounting bugs were fixed while measuring this:

- `downstream_latency_ms` used to include **writing the response to the client**, so a slow client looked like a slow bank. It now stops at the upstream boundary.
- The upstream HTTP client used the default transport (`MaxIdleConnsPerHost=2`), forcing connection churn under concurrency; it now pools 64 per host.

Bottom line: quote **+1.8 ms p50 / +2.5 ms p95** as the local cost of inserting Reflex in front of a fast upstream, and quote the governance figure only as the decision stage.

Full analysis — benchmark tables, methodology caveats and the A/B insertion test — lives in [`reflex-extra/brag-output/test-results.md`](../reflex-extra/brag-output/test-results.md).

Re-verify on your own machine with `python3 ../reflex-extra/brag-output/verify-perf.py` — it runs the benchmark and asserts these claims, exiting non-zero if they stop holding.

---

## 🚀 Quick Start

### 1. Prerequisites

- **Docker** & **Docker Compose**
- **Go 1.26+** and **Python 3.12+** (optional for standalone local development)

### 2. Launch the Full Reflex Platform Stack

```bash
# Clone the repository
git clone https://github.com/prajwalmandlecha/Reflex.git
cd Reflex

# Build and launch all services via Docker Compose
docker compose up -d --build
```

### 3. Verify Running Services

| Component                            | URL                             | Port   |
| ------------------------------------ | ------------------------------- | ------ |
| 🌐 **Reflex Control Center UI**      | `http://localhost:3000`         | `3000` |
| ⚡ **Reflex Gateway Proxy**          | `http://localhost:8080`         | `8080` |
| ⚙️ **Backend Control Plane API**     | `http://localhost:8000`         | `8000` |
| 📊 **Prometheus Metrics Exposition** | `http://localhost:9090/metrics` | `9090` |
| 🗄️ **PostgreSQL 16 Database**        | `localhost:5433`                | `5433` |
| 🔑 **Redis 7.2 Cache & Pub/Sub**     | `localhost:6379`                | `6379` |

---
