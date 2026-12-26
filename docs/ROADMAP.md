# Implementation Roadmap (`docs/ROADMAP.md`)

All 5 core architectural phases are implemented in the repository.

## Completed Phases

- **Phase 1 — Multi-Provider Foundation & Pluggable DB**
  - Pluggable DB adapter (`sqlite` via `@libsql/client`, `postgres` via `pg.Pool`) + dialect-aware migrations.
  - Multi-provider schema (`providers`, scoped `(provider_id, username_lower)`, `global_handle`, `content_type`/`metadata`, hash chain fields).
  - Versioned `/v1` API (with deprecated `/api` alias), dynamic per-provider CORS, and extracted `apps/reference-web/`.
- **Phase 2 — Hosted + BYOA Auth, 4-Layer RBAC & Dual-Control**
  - Hosted Auth by default + optional `POST /v1/auth/token-exchange` BYOA.
  - 4-layer RBAC (`master_admin`, `super_admin`, `compliance_officer`, `platform_support`, `provider_owner`, `provider_dev`, `provider_moderator`, `user`/`bot`/`guest`, `owner`/`admin`/`member`/`subscriber`).
  - Super-Admin kill-switches (suspend provider, disconnect user/provider, freeze chat).
  - `master_admin` → `super_admin` Dual-Control break-glass workflow with MFA & Ed25519 signed grants.
- **Phase 3 — Cross-App Routing, Outbox/Redis & Chain of Custody**
  - Cross-provider discovery (`POST /v1/users/lookup` with handles/SHA-256 hashes) & message-request consent gate (`pending` / `accept` / `reject`).
  - Transactional Outbox (`outbox_events`) + optional Redis presence & Streams + jittered `server:reconnect` + debounced typing.
  - SHA-256 message & audit hash-chaining, immutable `message_history`, WORM archival, and Ed25519-signed evidence exports.
- **Phase 4 — Headless SDK, S3 Storage, Push & Developer Portal**
  - `@speedy-chat/sdk` headless JS/TS SDK (`packages/sdk-js/`) + Flutter/Kotlin/Swift parity specs (`packages/sdks/`).
  - Pluggable encrypted local / S3-compatible SigV4 storage with presigned upload URLs.
  - Per-provider VAPID push config & full Developer Portal API (`/v1/portal/*`) with webhook inspector/replay.
- **Phase 5 — Billing-Ready Metering, Calls, Bots & Production Stack**
  - Daily usage rollups (`provider_usage_daily`, `usage_events`) ready to connect Stripe/Razorpay later.
  - WebRTC audio/video call signaling + coturn HMAC ICE credentials.
  - First-class `bot` accounts with `message:stream` live chunks & heuristic phishing link checks.
  - Production `docker-compose.prod.yml` with PostgreSQL 16 + Redis 7 + Caddy.

## Future Enhancements (Post-2.0)

- Connect Stripe / Razorpay billing webhooks to `provider_usage_daily`.
- Native published Flutter, Kotlin, and Swift SDK repositories implementing `packages/sdks/README.md`.
- Optional client-side E2EE mode (Signal X3DH/Double Ratchet & MLS for groups) for providers that opt out of server-readable moderation.
- OpenTelemetry / Prometheus metrics exporter and automated real-time translation adapters.
- Multi-region active-active PostgreSQL & NATS/Kafka broker adapter.
