# Speedy 2.0 — Interoperable Core Chat Rail

**An Admin-controlled, multi-provider, interoperable real-time messaging rail.**

**Speedy 2.0** lets independent chat apps (`appa.chat`, `appb.chat`, …) plug in with custom UIs, SDKs, or server webhooks on top of one shared core rail while **your central Admin** retains 100% control over connections, routing, quotas, kill-switches, and compliance.

```mermaid
flowchart LR
  AppA["App A UI<br/>(alice@appa.chat)"] <-->|"/v1 + /socket.io"| Core["Speedy 2.0 Core Rail<br/>(Admin-Controlled Switch)"]
  AppB["App B UI<br/>(bob@appb.chat)"] <-->|"/v1 + /socket.io"| Core
  Core --- DB[("PostgreSQL / SQLite")]
  Core --- Redis[("Redis (Optional)")]
  Core --- S3[("S3 + WORM Storage")]
```

---

## Documentation Index

| Document | What You'll Learn |
| --- | --- |
| **[Architecture & Diagrams](docs/ARCHITECTURE.md)** | System topology, cross-app switch routing, Hosted vs BYOA auth, dual-control break-glass, ER diagram, folder map |
| **[Complete API Reference](docs/API.md)** | Every `/v1` REST endpoint, WebSocket event, and HMAC webhook signature contract |
| **[4-Layer RBAC & Access Levels](docs/RBAC.md)** | `master_admin`, `super_admin`, `compliance_officer`, `platform_support`, provider roles, bots, and channel subscribers |
| **[Chain of Custody & Legal Evidence](docs/CHAIN_OF_CUSTODY.md)** | SHA-256 hash chaining, immutable `message_history`, Ed25519 signed bundles, WORM archival, Section 63 BSA readiness |
| **[Database Layer](docs/DATABASE.md)** | Pluggable SQLite/PostgreSQL adapters, full table dictionary, and horizontal scaling path |
| **[SDKs & Integration Guide](docs/SDKS_AND_INTEGRATION.md)** | Headless `@speedy-chat/sdk`, mobile SDK parity specs, sandbox/BYOA onboarding, webhook verification |
| **[Security Model](docs/SECURITY.md)** | Threat model, cryptography, CSRF/CORS, rate limits, SSRF, and operational controls |
| **[Deployment Guide](docs/DEPLOY.md)** | Docker Compose (Postgres 16 + Redis 7 + Caddy), S3/WORM, Ed25519 keys, backups |
| **[Roadmap](docs/ROADMAP.md)** | Completed Phases 1–5 and post-2.0 enhancements (billing, E2EE, native mobile SDKs) |

---

## Key Capabilities

- **Interoperable Cross-App Messaging:** Global `@user@provider.domain` handles, blinded SHA-256 contact discovery, and consent-gated message requests (`pending` / `accept` / `reject`).
- **Central Admin Control:** Suspend providers, revoke/disconnect users or entire apps instantly, freeze chats, adjust per-provider rate limits and quotas, inspect immutable audit logs.
- **Pluggable Database:** Switch between **SQLite** (dev/single-node) and **PostgreSQL 16** (production) via `DB_CLIENT`.
- **Hosted Auth (Default) + Optional BYOA:** Built-in username/password + TOTP MFA scoped per provider, plus `POST /v1/auth/token-exchange` for apps with their own login systems.
- **Dual-Control Chain of Custody:** `super_admin` has full operational control, while decrypting chats and exporting Ed25519-signed court evidence bundles requires a time-bound grant approved by `master_admin` (with MFA).
- **Reliable Messaging:** Gap-free `seq`, `after_seq` catch-up sync, idempotent `clientId`, **Transactional Outbox**, HMAC-signed webhooks with circuit breaker & DLQ, jittered reconnects, debounced typing.
- **Rich Platform Features:** Broadcast channels (`subscriber` read-only), structured message types (`card`, `poll`, `payment`, `location`), WebRTC audio/video signaling + TURN, first-class streaming `bot` accounts, per-provider VAPID push keys, and billing-ready usage metering.

---

## Quick Start

```bash
git clone https://github.com/pandasuryanarayan/Speedy && cd Speedy
npm install
npm run seed         # seeds default, appa.chat (hosted), appb.chat (byoa) + demo accounts
npm start            # http://localhost:3000  (REST API: /v1, Reference UI: /)
```

Run tests:

```bash
npm test
```

---

## Reference Web UI vs. Headless Mode

Speedy includes a built-in **Reference Demo Web App** in [`apps/reference-web/`](apps/reference-web) that dogfoods the `/v1` API and Socket.IO rail.

### 1. Testing with the Built-in UI (`SERVE_REFERENCE_APP=true`, default)

Open `http://localhost:3000` after running `npm run seed && npm start`, and sign in with any seeded account (password: `speedy-demo-123`):

| Account | Role / App | What to Test |
| --- | --- | --- |
| `surya@speedy.local` | `super_admin` (default) | Moderation console (Profile → Moderation), group chats, broadcast channels |
| `master@speedy.local` | `master_admin` (default) | Root custodian account for Dual-Control legal approvals |
| `alice@appa.chat` | `provider_owner` (App A) | Cross-app messaging (`alice@appa.chat` ↔ `bob@appb.chat`), file/image uploads, reactions, PIN lock |
| `carol@appa.chat` | `user` (App A) | Standard Hosted Auth user experience |

### 2. Running Purely Headless (`SERVE_REFERENCE_APP=false`)

For production or custom frontends, set `SERVE_REFERENCE_APP=false` in `.env`:
- **No HTML UI** is served at `/`.
- The server acts purely as a **Core Chat Rail**, returning **JSON** on `/v1/*` (e.g., `GET /v1`, `GET /healthz`) and **WebSocket events** on `/socket.io` for your own UI or [`@speedy-chat/sdk`](packages/sdk-js).

## License

Apache-2.0. See [LICENSE](LICENSE).
