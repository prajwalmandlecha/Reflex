# Reflex Frontend

Next.js 13.5 operator dashboard for Reflex. Proxies REST (`/api/v1/*`) and WebSocket (`/ws/*`) traffic to the backend via [`next.config.js`](./next.config.js) so browser requests work same-origin.

## Views & Components

```text
frontend/
├── app/
│   ├── layout.tsx                           # Root layout & providers
│   ├── page.tsx                             # Dashboard shell
│   └── globals.css                          # Tailwind styles
├── components/
│   ├── views/
│   │   ├── command-center.tsx               # Fleet status, alerts, live activity summary
│   │   ├── agent-classes.tsx                # Agent profiles, tool allowlists, unified guardrails editor
│   │   ├── agents.tsx                       # Agent instances, OAuth 2.1 / MCP snippets, revocation
│   │   ├── fleet-caps.tsx                   # Fleet-wide default spend caps, rate limits, rules
│   │   ├── bank-connections.tsx             # MCP / OpenAPI connections, custom headers, redaction
│   │   ├── audit-log.tsx                    # Request audit table, payload inspector, chain verify
│   │   ├── activity.tsx                     # Live WebSocket event stream
│   │   ├── performance.tsx                  # Gateway/governance latency percentiles & overhead gauge
│   │   ├── users.tsx                        # RBAC user & session management
│   │   └── login.tsx                        # Operator sign-in
│   ├── gov/                                 # App shell, emergency stop controls, latency charts
│   ├── guardrails/                          # Manifest import/preview, Rego drawer, version history
│   └── ui/                                  # Radix/Tailwind UI primitives & payload viewer
├── hooks/
│   └── useWebSocket.ts                      # Authenticated WebSocket hook (/ws/*)
└── lib/
    ├── api.ts                               # Typed REST client
    ├── auth-context.tsx                     # JWT session state
    └── types.ts                             # API & UI TypeScript types
```

## Configuration

| Variable | Phase | Default | Purpose |
|---|---|---|---|
| `BACKEND_URL` | Build + Runtime | `http://localhost:8000` (Docker: `http://backend:8000`) | Upstream FastAPI URL used by Next.js `/api/v1/*` and `/ws/*` rewrites |
| `NEXT_PUBLIC_API_URL` | Build time | `""` | Optional direct backend URL if not using same-origin rewrites |
| `NEXT_PUBLIC_WS_URL` | Build time | `""` | Optional direct WebSocket base URL |
| `NEXT_PUBLIC_GATEWAY_URL` | Build time | `""` | Public gateway URL rendered in agent `mcp.json` connection snippets |

## Local Development & Verification

```bash
cd frontend
npm install

# Typecheck, lint, build
npm run typecheck
npm run lint
npm run build

# Dev server
npm run dev
```
