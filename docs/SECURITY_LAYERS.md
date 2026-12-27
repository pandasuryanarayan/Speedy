# Security Layers & Entity Power Matrix — Speedy 2.0

This document visualizes Speedy 2.0's **defense-in-depth security layers**, shows **exactly which entity holds what power** (and what each entity is *prohibited* from doing), and traces **how a message travels from User A (App A) to User B (App B)** across trust boundaries under central administration.

---

## 1. Six Concentric Security Layers

Every HTTP request, WebSocket frame, webhook delivery, and custody export passes through enforced layers from the outer network perimeter inward to immutable WORM storage:

```mermaid
flowchart TB
  L1["Layer 1 · Transport & Perimeter<br/>TLS 1.3 (Caddy/LB), HSTS, strict CSP (script-src 'self'), Helmet headers, trust proxy"]
  L2["Layer 2 · Dynamic Edge Gate<br/>Per-provider CORS allow-list, global & per-provider RPM rate limits, payload caps, SSRF URL guards"]
  L3["Layer 3 · Identity & Session Control<br/>Hosted Auth (scrypt + TOTP MFA) or BYOA token-exchange, dual-key rotation, rotating httpOnly cookies, CSRF double-submit"]
  L4["Layer 4 · 4-Layer RBAC & Kill-Switches<br/>Platform Layer 1 -> Provider Layer 2 -> Chat Layer 3 -> Account Layer 4, instant socket disconnect & chat freeze"]
  L5["Layer 5 · Cryptography & Dual-Control Custody<br/>AES-256-GCM at rest, SHA-256 message & audit hash chains, Ed25519 signed grants & evidence bundles"]
  L6["Layer 6 · Durability & Immutable Evidence<br/>Transactional Outbox, HMAC-signed webhooks + DLQ, append-only message_history, WORM object lock archive"]

  L1 --> L2 --> L3 --> L4 --> L5 --> L6
```

### Physical & UI Surface Isolation (`SERVICE_ROLE`)

Beyond RBAC inside the API, Speedy splits both frontend code and backend surfaces so lower-trust actors never download or reach higher-trust portals:

| Surface | `SERVICE_ROLE` | Mounted API Prefixes | Served Frontend App |
| --- | --- | --- | --- |
| **End-User Chat** | `public` | `/v1/auth`, `/v1/providers/public`, `/v1/users`, `/v1/chats`, `/v1/messages`, `/v1/attachments`, `/v1/calls`, `/v1/bots`, `/socket.io` | `apps/reference-web/` (or headless `SERVE_REFERENCE_APP=false`) |
| **Provider Portal** | `portal` | `/v1/auth`, `/v1/providers/public`, `/v1/portal/*` | `apps/portal-web/` (`/portal/` in `all` mode) |
| **Platform Admin** | `admin` | `/v1/auth`, `/v1/admin/*`, `/v1/custody/*` (VPN / loopback only) | `apps/admin-web/` (`/admin/` in `all` mode) |

---

## 2. Entity Power & Authority Diagram

Each entity operates inside strict, non-overlapping authority boundaries. No provider can inspect another provider's data, and **no single administrator — not even `super_admin` — can silently decrypt messages without `master_admin` approval.**

```mermaid
flowchart LR
  subgraph L1["Layer 1 · Platform Authority (Central Rail Operator)"]
    MA["master_admin<br/>• Assign Layer-1 roles<br/>• Approve / Deny / Revoke<br/>  decryption grants (MFA)<br/>• Cannot self-approve"]
    SA["super_admin<br/>• Register / suspend providers<br/>• Quotas, CORS, kill-switches<br/>• Freeze chats & global bans<br/>• Metadata-only chat list<br/>• Request legal decryption"]
    CO["compliance_officer<br/>• Verify hash chains (no text)<br/>• View global reports & audit<br/>• Request legal decryption<br/>• Export with active grant"]
    PS["platform_support<br/>• Read-only overview,<br/>  providers, usage, metadata"]
  end

  subgraph L2["Layer 2 · Provider / Tenant Authority (Scoped to :providerId)"]
    PO["provider_owner<br/>• Settings, flags, push VAPID<br/>• Dual API / sandbox / webhook<br/>  key rotation<br/>• Team RBAC & bot creation"]
    PD["provider_dev<br/>• Read config & usage<br/>• Webhook inspector & replay<br/>• Read bots list"]
    PM["provider_moderator<br/>• Own-provider reports queue<br/>• Disable own-provider users<br/>• Cannot override super_admin"]
  end

  subgraph L3["Layer 3 · End-User & Chat Authority"]
    EU["End User (user / guest)<br/>• Own chats, channels, calls<br/>• Blinded cross-app lookup<br/>• Message request consent<br/>• PIN lock, block, report,<br/>  GDPR export / delete"]
    GO["Chat / Channel owner & admin<br/>• Rename, retention, add/remove<br/>• Post to broadcast channels<br/>• Cannot bypass admin freeze"]
    SUB["Channel subscriber<br/>• Read & react only<br/>• Read-only composer"]
    BOT["Bot (X-Bot-Key)<br/>• Scoped bot messaging &<br/>  live token streaming"]
  end

  MA -->|"Signed time-bound grant"| SA
  MA -->|"Signed time-bound grant"| CO
  SA -.->|"Suspend / Kick / Quotas"| PO
  PO -.->|"Cannot cross provider boundary"| PM
  PO -->|"Issues bot key"| BOT
  EU -->|"Belongs to 1 provider"| PO
  EU -->|"Participates in"| GO
  GO -->|"Broadcasts to"| SUB
```

### Detailed Power & Prohibition Matrix

| Entity | Layer | Allowed Actions | Explicitly Prohibited |
| --- | :---: | --- | --- |
| **`master_admin`** | 1 | Approve/deny/revoke Dual-Control legal decryption grants (with TOTP MFA); assign Layer-1 platform roles; full operational visibility | Cannot approve own legal request; cannot silently alter `message_history` or audit hashes |
| **`super_admin`** | 1 | Create/edit/suspend providers; configure RPM/connection/upload quotas; force-disconnect provider or user sockets; freeze/unfreeze chats; resolve global reports; list chat **metadata**; submit legal requests & export evidence **with an active `master_admin` grant** | Cannot decrypt chats or export evidence without an active grant approved by `master_admin`; cannot change Layer-1 roles; cannot revoke `master_admin` grants |
| **`compliance_officer`** | 1 | Everything `platform_support` can view (overview, Instant Chat Platforms, usage analytics, global user list, chat metadata) + inspect global reports (read-only), audit logs, run SHA-256 chain integrity checks (**zero plaintext**), request legal decryption, export signed evidence **with an active grant** | Cannot suspend platforms, ban users, freeze chats, approve own grants, or change admin roles |
| **`platform_support`** | 1 | View platform overview, providers, usage summaries, global user list, and chat metadata | Cannot suspend providers, ban users, freeze chats, read audit logs, resolve reports, or access custody |
| **`provider_owner`** | 2 | Edit own provider name, `authMode`, `allowedOrigins`, `featureFlags`, `retentionDays`, push VAPID/FCM/APNs branding; rotate/revoke primary, secondary, sandbox, and webhook secrets; manage team RBAC; create bots; moderate own provider | Cannot unsuspend own provider; cannot change own platform limits; cannot view/edit other providers; cannot access `/v1/admin/*` or `/v1/custody/*` |
| **`provider_dev`** | 2 | Read own provider config, usage analytics, bot list, and webhook deliveries; replay failed/dead-letter webhooks | Cannot rotate secrets, invite/remove team members, create bots, change settings, or access other providers |
| **`provider_moderator`** | 2 | View & resolve reports strictly within own provider; disable/enable standard `user` accounts strictly within own provider | Cannot manage other providers, platform staff (`super_admin`, `master_admin`, etc.), settings, keys, or platform suspensions |
| **`owner` / `admin` (chat/channel)** | 3 | Rename chat/channel, configure `retentionDays`, add/remove members or subscribers, toggle member roles (`owner` only), post messages to broadcast channels | Cannot send messages in a chat frozen by Platform Admin; cannot access messages of non-member chats |
| **`user` / `guest`** | 4 | Register/login (`hosted` or `byoa`), manage MFA & active sessions, blinded contact lookup, cross-provider message requests (`accept`/`reject`), send text/files/rich cards, edit/delete own messages, block/report users, PIN-lock chats, WebRTC calls, export/delete own data | Cannot enumerate hidden provider directories; cannot message blocked peers or unaccepted channels; cannot view locked chats without PIN |
| **`subscriber` (channel)** | 3 | Read messages, react, mute, pin, search, leave channel | Cannot post messages into broadcast channels |
| **`bot`** | 4 | Post bot messages and emit `message:stream` chunks using `X-Bot-Key` in chats it belongs to | Cannot access admin/portal endpoints or impersonate human users |

---

## 3. Cross-Provider Message Delivery & Trust Flow

User A on **App A** (`alice@appa.chat`) sends a message to User B on **App B** (`bob@appb.chat`). The provider UIs are completely customizable and owned by App A and App B, while **routing, encryption, sequence integrity, kill-switches, and custody remain strictly inside Speedy Core**:

```mermaid
sequenceDiagram
  autonumber
  actor Alice as User A (alice@appa.chat)<br/>App A Custom UI
  participant Core as Speedy 2.0 Core Rail<br/>(Admin-Controlled Switch)
  participant DB as PostgreSQL / SQLite<br/>(AES-256-GCM + SHA-256 Chain)
  participant Outbox as Outbox + Webhook Worker<br/>(HMAC-SHA256 + DLQ)
  participant AppBHook as App B Backend<br/>(Webhook Receiver)
  actor Bob as User B (bob@appb.chat)<br/>App B Custom UI
  actor Admin as Platform Admin<br/>(Metadata Only)

  Alice->>Core: message:send (JWT, clientId, body)
  Core->>Core: Verify session, provider active,<br/>chat not frozen, consent & blocks
  Core->>DB: Single TX: seq+1, AES-256-GCM encrypt,<br/>SHA-256 prev->curr hash, insert outbox_event
  DB-->>Core: Commit OK
  Core-->>Alice: Ack (message, seq, messageHash)
  Core->>Bob: Socket.IO emit to chat:<id> + user:<bobId><br/>(deduplicated; guarantees delivery even before chat:join)
  Note over Core,Bob: If Bob is offline: Web Push / FCM / APNs<br/>plus catch-up via GET ?after_seq=<lastSeq>
  Outbox->>AppBHook: Signed POST (X-Speedy-Signature)<br/>senderProviderId=AppA, isCrossProvider=true, NO plaintext required
  AppBHook-->>Outbox: HTTP 200 OK
  Admin->>Core: GET /v1/admin/chats
  Core-->>Admin: Chat metadata ONLY<br/>(providers=[appa.chat, appb.chat], seq, frozen — ZERO plaintext)
```

### Why This Guarantees Accurate Cross-App Delivery

1. **Dual-room fan-out (`chat:<id>` + `user:<memberId>`):** Socket.IO deduplicates per connected socket, so User B receives `message:new`, `message:updated`, `message:deleted`, `message:stream`, and `chat:frozen` immediately — even if User B connected before calling `chat:join` on a newly created cross-provider chat.
2. **Idempotency & gap-free ordering:** `clientId` prevents duplicates on retries, and atomic monotonic `seq` lets every app catch up deterministically via `GET /v1/chats/:id/messages?after_seq=<lastSeq>`.
3. **Provider attribution without leaking secrets:** Both App A and App B receive HMAC-signed webhooks tagged with `senderProviderId` and `isCrossProvider`, while Platform Admins see exact participating provider domains inside `GET /v1/admin/chats` — strictly metadata only, never message bodies.
