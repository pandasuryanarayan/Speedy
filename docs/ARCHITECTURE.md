# Architecture — Speedy 2.0 (Interoperable Core Chat Rail)

Speedy 2.0 turns a single-tenant chat app into a **central, Admin-controlled messaging rail**. Independent chat providers (App A, App B, …) build their own UIs and connect to one interoperable switch under **your central administration**.

> See **[Security Layers & Entity Power Matrix](SECURITY_LAYERS.md)** for the 6-layer concentric security model, exact role powers/prohibitions, and cross-provider trust boundary flow.

---

## 1. High-Level System Topology

```mermaid
flowchart TB
  subgraph Clients["Provider Apps (Custom UIs — Any Platform)"]
    AppA["App A (Web / RN / Flutter)<br/>alice@appa.chat"]
    AppB["App B (Kotlin / Swift / Web)<br/>bob@appb.chat"]
    RefUI["Reference Web App<br/>apps/reference-web"]
    Bot["AI / Support Bot<br/>X-Bot-Key"]
  end

  subgraph Edge["Gateway & Security Layer"]
    Proxy["Caddy / Nginx / LB<br/>(TLS Termination)"]
    CORS["Dynamic Per-Provider CORS<br/>& Provider RPM Rate Limit"]
  end

  subgraph Core["Speedy 2.0 Core Rail (/v1 + /socket.io)"]
    API["Express 5 REST API<br/>(auth, users, chats, messages,<br/>attachments, calls, bots)"]
    WS["Socket.IO Realtime Engine<br/>(kill-switches, jitter reconnect,<br/>debounced typing, WebRTC relay)"]
    Bus["Internal Event Bus<br/>(realtime/bus.js)"]
    Outbox["Transactional Outbox Worker<br/>(realtime/outbox.js)"]
    WH["Webhook Dispatcher<br/>(HMAC-SHA256, Circuit Breaker, DLQ)"]
    Portal["Developer Portal API<br/>(/v1/portal/providers/:id)"]
    Admin["Platform Admin Plane<br/>(/v1/admin/*)"]
    Custody["Dual-Control Custody Engine<br/>(/v1/custody/*, Ed25519)"]
  end

  subgraph Data["Pluggable Data & Infrastructure"]
    DB["Pluggable DB Adapter<br/>PostgreSQL 16 (prod) / SQLite (dev)"]
    Redis["Redis 7 (Optional)<br/>Socket Adapter + Presence + Streams"]
    Storage["Pluggable Storage<br/>S3-Compatible + Object Lock WORM<br/>(or Encrypted Local Disk)"]
  end

  AppA & AppB & RefUI & Bot -->|HTTPS / WSS| Proxy
  Proxy --> CORS
  CORS --> API & WS & Portal & Admin & Custody
  API & Portal & Admin & Custody --> DB
  API --> Bus
  Bus --> WS
  Outbox -->|reads pending| DB
  Outbox -->|publishes| Redis
  Outbox -->|queues| WH
  WH -->|Signed POST| AppB
  WS <--> Redis
  API & Custody --> Storage
```

---

## 2. How Cross-Provider Messaging Works

Independent provider apps route messages through the same central switch using global `username@domain` handles — `alice@appa.chat` messages `bob@appb.chat` through Speedy Core:

```mermaid
sequenceDiagram
  autonumber
  actor Alice as Alice (alice@appa.chat)
  participant Rail as Speedy Core Rail
  participant DB as PostgreSQL / SQLite
  participant Outbox as Outbox + Webhook Worker
  actor Bob as Bob (bob@appb.chat)

  Alice->>Rail: POST /v1/users/lookup { handles: ["bob@appb.chat"] }
  Rail-->>Alice: Bob public DTO (no directory dump)
  Alice->>Rail: POST /v1/chats/direct { handle: "bob@appb.chat" }
  Rail->>DB: Create chat (is_cross_provider=1, consent_status='pending')
  Rail-->>Bob: socket chat:request { chatId, fromUserId }
  Alice->>Rail: POST /v1/chats/:id/messages { body, clientId }
  Rail->>DB: TX: seq+1, hash-chain(prev_hash→message_hash),<br/>INSERT message, receipts, outbox_event
  Rail-->>Alice: 201 message (seq, messageHash)
  Rail-->>Bob: socket message:new (if online) OR Push (App B VAPID)
  Outbox->>DB: Claim pending outbox_event
  Outbox-->>Bob: Signed Webhook POST to App B backend (if configured)
  Bob->>Rail: POST /v1/chats/:id/accept
  Rail->>DB: consent_status='accepted'
```

---

## 3. Authentication: Hosted (Default) vs. BYOA (Optional)

Both auth modes produce the **exact same JWT + rotating refresh session**, so every downstream chat/realtime/custody module is identical.

```mermaid
sequenceDiagram
  autonumber
  actor User
  participant AppBack as Provider Backend
  participant Speedy as Speedy Core (/v1/auth)

  alt Hosted Auth (Default — auth_mode='hosted')
    User->>Speedy: POST /v1/auth/register or /login (X-Provider-Slug: appa)
    Speedy-->>User: accessToken (15m) + refresh cookie (30d rotating)
  else BYOA (Optional — auth_mode='byoa')
    User->>AppBack: Login with Provider's own auth
    AppBack->>Speedy: POST /v1/auth/token-exchange (X-Provider-Key: sk_live_...)
    Speedy-->>AppBack: { accessToken, refreshToken, user }
    AppBack-->>User: Hand accessToken to client SDK
  end
```

---

## 4. Dual-Control Break-Glass Flow (`master_admin` → `super_admin`)

Operational `super_admin`s **cannot** decrypt chats or export Chain of Custody bundles on their own.

```mermaid
sequenceDiagram
  autonumber
  actor SA as super_admin (Operator)
  participant Rail as Speedy Custody (/v1/custody)
  actor MA as master_admin (Root Custodian)
  participant WORM as WORM Storage (S3 Object Lock / Disk)

  SA->>Rail: POST /v1/custody/requests { chatId, caseReference, reason, durationMinutes }
  Rail-->>MA: Pending legal request (audited)
  MA->>Rail: POST /v1/custody/requests/:id/decide { decision: "approve", totpCode }
  Rail->>Rail: Verify TOTP + Dual-Control separation<br/>Sign grant with Ed25519
  Rail-->>SA: Time-bound grantId (expiresAt)
  SA->>Rail: POST /v1/custody/exports { grantId, format: "json"|"html" }
  Rail->>Rail: Verify grant signature & expiry<br/>Decrypt messages + message_history + session IPs<br/>Verify hash chain + sign bundle (Ed25519)
  Rail->>WORM: Write-Once immutable copy (evidence/<id>.json)
  Rail-->>SA: Signed Evidence Bundle + SHA-256 + Ed25519 Signature
```

---

## 5. Core Database Entity-Relationship Diagram

```mermaid
erDiagram
  PROVIDERS ||--o{ USERS : owns
  PROVIDERS ||--o{ PROVIDER_MEMBERS : has_team
  PROVIDERS ||--o{ WEBHOOK_DELIVERIES : receives
  PROVIDERS ||--o{ PROVIDER_USAGE_DAILY : meters
  USERS ||--o{ SESSIONS : holds
  USERS ||--o{ CHAT_MEMBERS : joins
  CHATS ||--o{ CHAT_MEMBERS : contains
  CHATS ||--o{ MESSAGES : stores
  MESSAGES ||--o{ MESSAGE_HISTORY : versions
  MESSAGES ||--o{ MESSAGE_RECEIPTS : tracks
  MESSAGES ||--o{ REACTIONS : has
  ATTACHMENTS ||--o{ MESSAGES : attached_to
  USERS ||--o{ LEGAL_ACCESS_REQUESTS : requests
  LEGAL_ACCESS_REQUESTS ||--o| LEGAL_ACCESS_GRANTS : yields
  LEGAL_ACCESS_GRANTS ||--o{ LEGAL_EXPORTS : authorizes
  CHATS ||--o{ CALL_SESSIONS : hosts
  USERS ||--o| BOT_CONFIGS : configures
```

---

## 6. Modular Directory Structure

```text
Speedy/
├── apps/
│   └── reference-web/         # Standalone vanilla ES module demo UI (dogfoods /v1)
├── packages/
│   ├── sdk-js/                # Official headless JS/TS SDK (@speedy-chat/sdk)
│   └── sdks/                  # Parity spec for Flutter, Kotlin, Swift SDKs
├── server/
│   ├── src/
│   │   ├── app.js             # Express 5 app (/v1 primary + /api deprecated alias)
│   │   ├── index.js           # Boot: migrate, RBAC sync, Redis presence, outbox, IO
│   │   ├── config.js          # Single env-driven config object
│   │   ├── db/
│   │   │   ├── adapters/      # sqlite.js (@libsql/client), postgres.js (pg.Pool)
│   │   │   ├── index.js       # Pluggable adapter factory
│   │   │   ├── migrate.js     # Dialect-aware migration runner
│   │   │   ├── schema.sqlite.js
│   │   │   ├── schema.postgres.js
│   │   │   ├── sql.js         # ? -> $N, INSERT IGNORE, splitStatements
│   │   │   └── seed.js        # Multi-provider demo seed (default, appa, appb)
│   │   ├── lib/               # crypto (AES-GCM, SHA-256 chain, Ed25519), rbac,
│   │   │                      # storage (local, S3 SigV4, WORM), audit, push, safety,
│   │   │                      # tokens, dto, validate, safe-fetch, presence
│   │   ├── middleware/        # auth + 4-layer RBAC + provider API keys,
│   │   │                      # dynamicCors + providerRateLimiter, error, requestContext
│   │   ├── modules/           # Domain-isolated {routes,service}.js modules:
│   │   │                      # auth, users, chats, messages, attachments,
│   │   │                      # notifications, moderation, providers, custody,
│   │   │                      # webhooks, usage, calls, bots
│   │   └── realtime/          # bus.js, outbox.js, io.js
│   └── tests/                 # End-to-end + unit tests
├── scripts/                   # setup.js, backup.js, restore.js, vapid.js
└── docs/                      # Complete architecture, API, RBAC, Custody, DB, Deploy guides
```
