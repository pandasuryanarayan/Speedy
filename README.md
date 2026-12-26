<div align="center">

<img src="docs/assets/speedy-logo.png" width="136" height="136" alt="Speedy Core Chat Rail Logo" />

# ⚡ Speedy 2.0 — Interoperable Core Chat Rail

**An Admin-controlled, multi-provider, interoperable real-time messaging rail.**

<p>
  <img src="https://img.shields.io/badge/Version-2.0.0-1d4ed8?style=for-the-badge&logo=semanticrelease&logoColor=white" alt="Version 2.0.0" />
  <img src="https://img.shields.io/badge/API-v1_%2B_WebSocket-ff6d00?style=for-the-badge&logo=fastapi&logoColor=white" alt="API v1" />
  <img src="https://img.shields.io/badge/Tests-40_Passing-16a34a?style=for-the-badge&logo=checkmarx&logoColor=white" alt="Tests Passing" />
  <img src="https://img.shields.io/badge/License-Proprietary_(Consent_Required)-dc2626?style=for-the-badge&logo=lock&logoColor=white" alt="Proprietary License" />
</p>

**Speedy 2.0** lets independent chat apps (`appa.chat`, `appb.chat`, …) plug in with custom UIs, SDKs, or server webhooks on top of one shared core rail while **your central Admin** retains 100% control over connections, routing, quotas, kill-switches, and compliance.

</div>

---

## 🛠️ Tech Stack

<div align="center">

**Core Runtime & Realtime**
<br/>
<img src="https://img.shields.io/badge/Node.js-22%2B-339933?style=for-the-badge&logo=nodedotjs&logoColor=white" alt="Node.js 22+" />
<img src="https://img.shields.io/badge/Express-5.3-000000?style=for-the-badge&logo=express&logoColor=white" alt="Express 5" />
<img src="https://img.shields.io/badge/Socket.IO-4.8-010101?style=for-the-badge&logo=socketdotio&logoColor=white" alt="Socket.IO 4" />
<img src="https://img.shields.io/badge/Zod-Validation-3E67B1?style=for-the-badge&logo=zod&logoColor=white" alt="Zod" />
<img src="https://img.shields.io/badge/Pino-Structured_Logs-687634?style=for-the-badge&logo=json&logoColor=white" alt="Pino" />

<br/><br/>

**Pluggable Data, Cache & Storage**
<br/>
<img src="https://img.shields.io/badge/PostgreSQL-16-4169E1?style=for-the-badge&logo=postgresql&logoColor=white" alt="PostgreSQL 16" />
<img src="https://img.shields.io/badge/SQLite_%2F_libSQL-Pluggable-003B57?style=for-the-badge&logo=sqlite&logoColor=white" alt="SQLite / libSQL" />
<img src="https://img.shields.io/badge/Redis-7_(Streams_%26_Presence)-DC382D?style=for-the-badge&logo=redis&logoColor=white" alt="Redis 7" />
<img src="https://img.shields.io/badge/Amazon_S3_%2B_WORM-Object_Lock-569A31?style=for-the-badge&logo=amazons3&logoColor=white" alt="S3 + WORM" />

<br/><br/>

**Security, Cryptography & Compliance**
<br/>
<img src="https://img.shields.io/badge/AES--256--GCM-At_Rest_Crypto-ff6d00?style=for-the-badge&logo=letsencrypt&logoColor=white" alt="AES-256-GCM" />
<img src="https://img.shields.io/badge/Ed25519-Signed_Custody-7c3aed?style=for-the-badge&logo=keycdn&logoColor=white" alt="Ed25519" />
<img src="https://img.shields.io/badge/SHA--256-Hash_Chaining-0284c7?style=for-the-badge&logo=shield&logoColor=white" alt="SHA-256 Hash Chain" />
<img src="https://img.shields.io/badge/JWT_%2B_TOTP-Hosted_%2B_BYOA-d97706?style=for-the-badge&logo=jsonwebtokens&logoColor=white" alt="JWT + TOTP" />
<img src="https://img.shields.io/badge/Helmet_%2B_CORS-Per_Provider-0f766e?style=for-the-badge&logo=securityscorecard&logoColor=white" alt="Helmet + CORS" />

<br/><br/>

**SDKs, Media & Production Ops**
<br/>
<img src="https://img.shields.io/badge/%40speedy--chat%2Fsdk-Headless_JS%2FTS-F7DF1E?style=for-the-badge&logo=javascript&logoColor=black" alt="Headless JS/TS SDK" />
<img src="https://img.shields.io/badge/WebRTC-%2B_TURN_Signaling-333333?style=for-the-badge&logo=webrtc&logoColor=white" alt="WebRTC" />
<img src="https://img.shields.io/badge/Web_Push-VAPID_%2F_FCM_%2F_APNs-db2777?style=for-the-badge&logo=firebase&logoColor=white" alt="Web Push" />
<img src="https://img.shields.io/badge/Docker_%2B_Caddy-TLS_Stack-2496ED?style=for-the-badge&logo=docker&logoColor=white" alt="Docker + Caddy" />

</div>

---

## 🌐 Core Topology

```mermaid
flowchart LR
  AppA["📱 App A UI<br/>(alice@appa.chat)"] <-->|"/v1 + /socket.io"| Core["⚡ Speedy 2.0 Core Rail<br/>(Admin-Controlled Switch)"]
  AppB["💬 App B UI<br/>(bob@appb.chat)"] <-->|"/v1 + /socket.io"| Core
  Core --- DB[("🐘 PostgreSQL / SQLite")]
  Core --- Redis[("🟥 Redis (Optional)")]
  Core --- S3[("🪣 S3 + WORM Storage")]
```

---

## 📚 Documentation Index

| Icon | Document | What You'll Learn |
| :---: | --- | --- |
| 🏛️ | **[Architecture & Diagrams](docs/ARCHITECTURE.md)** | System topology, cross-app switch routing, Hosted vs BYOA auth, dual-control break-glass, ER diagram, folder map |
| 📡 | **[Complete API Reference](docs/API.md)** | Every `/v1` REST endpoint, WebSocket event, and HMAC webhook signature contract |
| 🔐 | **[4-Layer RBAC & Access Levels](docs/RBAC.md)** | `master_admin`, `super_admin`, `compliance_officer`, `platform_support`, provider roles, bots, and channel subscribers |
| ⚖️ | **[Chain of Custody & Legal Evidence](docs/CHAIN_OF_CUSTODY.md)** | SHA-256 hash chaining, immutable `message_history`, Ed25519 signed bundles, WORM archival, Section 63 BSA readiness |
| 🗄️ | **[Database Layer](docs/DATABASE.md)** | Pluggable SQLite/PostgreSQL adapters, full table dictionary, and horizontal scaling path |
| 🧩 | **[SDKs & Integration Guide](docs/SDKS_AND_INTEGRATION.md)** | Headless `@speedy-chat/sdk`, mobile SDK parity specs, sandbox/BYOA onboarding, webhook verification |
| 🛡️ | **[Security Model](docs/SECURITY.md)** | Threat model, cryptography, CSRF/CORS, rate limits, SSRF, and operational controls |
| 🧱 | **[Security Layers & Power Matrix](docs/SECURITY_LAYERS.md)** | 6-layer concentric defense diagram, exact role power/prohibition matrix, cross-provider delivery trust flow |
| 🐳 | **[Deployment Guide](docs/DEPLOY.md)** | Docker Compose (Postgres 16 + Redis 7 + Caddy), S3/WORM, Ed25519 keys, backups |
| 🗺️ | **[Roadmap](docs/ROADMAP.md)** | Completed Phases 1–5 and post-2.0 enhancements (billing, E2EE, native mobile SDKs) |

---

## ✨ Key Capabilities

- 🌐 **Interoperable Cross-App Messaging:** Global `@user@provider.domain` handles, blinded SHA-256 contact discovery, and consent-gated message requests (`pending` / `accept` / `reject`).
- 🎛️ **Central Admin Control:** Suspend providers, revoke/disconnect users or entire apps instantly, freeze chats, adjust per-provider rate limits and quotas, inspect immutable audit logs.
- 🗄️ **Pluggable Database:** Switch between **SQLite** (dev/single-node) and **PostgreSQL 16** (production) via `DB_CLIENT`.
- 🔑 **Hosted Auth (Default) + Optional BYOA:** Built-in username/password + TOTP MFA scoped per provider, plus `POST /v1/auth/token-exchange` for apps with their own login systems.
- ⚖️ **Dual-Control Chain of Custody:** `super_admin` has full operational control, while decrypting chats and exporting Ed25519-signed court evidence bundles requires a time-bound grant approved by `master_admin` (with MFA).
- 📬 **Reliable Messaging:** Gap-free `seq`, `after_seq` catch-up sync, idempotent `clientId`, **Transactional Outbox**, HMAC-signed webhooks with circuit breaker & DLQ, jittered reconnects, debounced typing.
- 🤖 **Rich Platform Features:** Broadcast channels (`subscriber` read-only), structured message types (`card`, `poll`, `payment`, `location`), WebRTC audio/video signaling + TURN, first-class streaming `bot` accounts, per-provider VAPID push keys, and billing-ready usage metering.

---

## 🚀 Quick Start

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

## 🖥️ Reference Web UI vs. Headless Mode

Speedy includes a built-in **Reference Demo Web App** in [`apps/reference-web/`](apps/reference-web) that dogfoods the `/v1` API and Socket.IO rail — including the **Platform Admin Console**, **Provider Developer Portal**, and **full-featured end-user chat client** (cross-app requests, broadcast channels, rich messages, WebRTC calls, in-chat search, MFA, and sessions).

### 1. Testing with the Built-in UI (`SERVE_REFERENCE_APP=true`, default)

Open `http://localhost:3000` after running `npm run seed && npm start`, and sign in with any seeded account (password: `speedy-demo-123`):

| Account | Role / App | What to Test |
| --- | --- | --- |
| `surya@speedy.local` | `super_admin` (default) | Platform Admin Console (overview, providers, kill-switches, metadata-only chats, custody requests, audit log) |
| `master@speedy.local` | `master_admin` (default) | Root custodian account — approves/revokes Dual-Control legal grants & assigns Layer-1 roles |
| `dev@speedy.local` | `compliance_officer` (default) | Chain of Custody hash verification, legal requests, global audit log & reports |
| `alice@appa.chat` | `provider_owner` (App A) | Developer Portal (API/sandbox keys, webhooks, bots, usage, team RBAC, app moderation) + cross-app chat |
| `carol@appa.chat` | `user` (App A) | Standard Hosted Auth user experience (requests, channels, rich cards, calls, MFA) |

### 2. Running Purely Headless (`SERVE_REFERENCE_APP=false`)

For production or custom frontends, set `SERVE_REFERENCE_APP=false` in `.env`:
- **No HTML UI** is served at `/`.
- The server acts purely as a **Core Chat Rail**, returning **JSON** on `/v1/*` (e.g., `GET /v1`, `GET /healthz`) and **WebSocket events** on `/socket.io` for your own UI or [`@speedy-chat/sdk`](packages/sdk-js).

---

## 📜 Proprietary License — All Rights Reserved

**Copyright © 2026 Suryanarayan Panda. All Rights Reserved.**

> [!CAUTION]
> **Prior Explicit Written Consent Required.**  
> This software is **NOT** open-source. Without a signed written license or explicit prior written consent from **Suryanarayan Panda** (`@pandasuryanarayan`), you are **strictly prohibited** from using, running, deploying, copying, distributing, editing, updating, modifying, or conducting any commercial activities with this codebase, SDKs, schemas, or assets.

Read the complete terms in **[LICENSE](LICENSE)**.
