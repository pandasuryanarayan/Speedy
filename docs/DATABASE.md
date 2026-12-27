# Database Architecture (`docs/DATABASE.md`)

Speedy 2.0 uses a **pluggable DB adapter layer** ([`server/src/db/`](../server/src/db)) so services stay 100% database-agnostic:

- **SQLite (`@libsql/client`)** — default for local dev, tests, and small single-node setups.
- **PostgreSQL 16 (`pg.Pool`)** — recommended for production multi-provider scale (`DB_CLIENT=postgres` + `DATABASE_URL`).

Switch engines purely via environment variables:

```env
DB_CLIENT=postgres
DATABASE_URL=postgres://speedy:password@localhost:5432/speedy
PG_POOL_MAX=20
PG_SSL=true
```

---

## Portability Layer (`server/src/db/sql.js`)

- Automatically converts positional `?` placeholders to PostgreSQL `$1, $2, ...` (ignoring string literals).
- Normalizes `BIGINT`/`COUNT(*)` results from `pg` to JavaScript numbers for identical DTO shapes.
- Uses `insertIgnore(table, cols, conflictCols)` (`INSERT OR IGNORE` vs `ON CONFLICT DO NOTHING`).
- Uses `greatestExpr(a, b)` (`CASE WHEN a > b THEN a ELSE b END`) instead of dialect-specific `MAX`/`GREATEST`.
- Uses separate, native migration files: `schema.sqlite.js` (versions 1–10 via `PRAGMA user_version`) and `schema.postgres.js` (versions 1–4 via `schema_migrations`).

---

## Complete Table Dictionary

| Table | Purpose | Key Columns |
| --- | --- | --- |
| `providers` | Tenant / App registry | `id`, `slug`, `domain`, `auth_mode` (`hosted`\|`byoa`), `status`, dual API key hashes, `sandbox_key_hash`, `allowed_origins`, `webhook_url`, `webhook_secret`, `rate_limit_rpm`, `max_connections`, `feature_flags`, `push_config` |
| `provider_members` | Layer-2 Provider RBAC | `(provider_id, user_id)`, `role` (`provider_owner`\|`provider_dev`\|`provider_moderator`) |
| `users` | End-users, bots, guests | `id`, `provider_id`, `(provider_id, username_lower)` UNIQUE, `global_handle` UNIQUE, `external_user_id`, `user_type`, `role` (Layer 1), `phone_hash`, `email_hash`, `locale`, TOTP & PIN fields |
| `sessions` | Rotating refresh token families | `id`, `user_id`, `provider_id`, `auth_method`, `family_id`, `token_hash`, `ip`, `user_agent`, `family_started_at`, `revoked_at` |
| `chats` | Direct, group & broadcast channels | `id`, `type` (`direct`\|`group`\|`channel`), `direct_key`, `seq`, `is_cross_provider`, `consent_status` (`accepted`\|`pending`\|`rejected`), `requested_by`, `retention_days`, `frozen_at`, `last_message_hash` |
| `chat_members` | Room membership & Layer-4 RBAC | `(chat_id, user_id)`, `provider_id`, `role` (`owner`\|`admin`\|`member`\|`subscriber`), `last_read_seq`, `muted`, `pinned`, `locked` |
| `messages` | Hash-chained encrypted messages | `id`, `chat_id`, `seq`, `sender_id`, `sender_provider_id`, `sender_session_id`, `type`, `content_type`, `body` (AES-256-GCM), `metadata`, `client_id`, `prev_hash`, `message_hash`, `stream_status` |
| `message_history` | Immutable edit/delete archive | `id`, `message_id`, `version`, `previous_body`, `previous_metadata`, `previous_hash`, `edited_by`, `change_type` |
| `message_receipts` | Per-recipient delivery/read ticks | `(message_id, user_id)`, `delivered_at`, `read_at` |
| `reactions` | Emoji reactions | `(message_id, user_id, emoji)` |
| `message_hides` | Delete-for-me per viewer | `(message_id, user_id)` |
| `message_mentions` | Resolved `@user` & `@user@domain` | `(message_id, user_id)` |
| `attachments` | Encrypted media/file metadata | `id`, `owner_id`, `provider_id`, `storage_backend` (`local`\|`s3`), `storage_key`, `mime`, `size`, `sha256` |
| `blocks` | Global user blocks | `(blocker_id, blocked_id)` |
| `email_tokens` | Single-use verify/reset tokens | `id`, `user_id`, `kind`, `token_hash`, `expires_at`, `used_at` |
| `reports` | Moderation queue | `id`, `reporter_id`, `provider_id`, `cross_provider`, `chat_id`, `message_id`, `status`, `resolution` |
| `push_subscriptions` | Web Push & FCM/APNs devices | `id`, `user_id`, `provider_id`, `platform`, `device_token`, `endpoint` |
| `audit_log` | Hash-chained immutable audit log | `id`, `user_id`, `provider_id`, `actor_role`, `action`, `ip`, `meta`, `prev_hash`, `entry_hash` |
| `legal_access_requests` | Break-glass requests | `id`, `requested_by`, `chat_id`, `seq_from`, `seq_to`, `case_reference`, `reason`, `status`, `decided_by` |
| `legal_access_grants` | Signed time-bound grants | `id`, `request_id`, `grantee_id`, `master_admin_id`, `chat_id`, `expires_at`, `revoked_at`, `grant_signature` |
| `legal_exports` | Signed evidence export log | `id`, `grant_id`, `exported_by`, `bundle_sha256`, `signature`, `signing_key_id`, `worm_storage_key` |
| `worm_archives` | Write-once archive index | `id`, `resource_type`, `resource_id`, `sha256`, `signature`, `storage_key` |
| `outbox_events` | Transactional Outbox queue | `id`, `event_type`, `provider_id`, `chat_id`, `payload`, `status`, `attempts`, `next_retry_at` |
| `webhook_deliveries` | Outbound webhook DLQ & inspector | `id`, `provider_id`, `event_id`, `event_type`, `url`, `status`, `attempts`, `last_status_code`, `last_error` |
| `provider_usage_daily` | Daily operational usage rollups | `(provider_id, day)`, `active_users`, `messages_sent`, `cross_app_messages`, `storage_bytes`, `webhook_deliveries` |
| `usage_events` | Raw metered event stream | `id`, `provider_id`, `user_id`, `metric`, `delta`, `meta`, `created_at` |
| `call_sessions` | WebRTC audio/video sessions | `id`, `chat_id`, `initiator_id`, `call_type`, `status`, `started_at`, `ended_at` |
| `bot_configs` | First-class bot configuration | `user_id`, `provider_id`, `webhook_url`, `api_key_hash`, `streaming`, `description` |

---

## Scaling PostgreSQL Further

1. **Connection pooling:** Place **PgBouncer** (transaction mode) in front of PostgreSQL.
2. **Read replicas:** Route `GET /v1/chats/:id/messages` history reads and `/v1/admin/usage` queries to a replica pool.
3. **Table partitioning:** Partition `messages` and `usage_events` by `created_at` monthly ranges (or hash-partition `messages` by `chat_id`) once passing ~50M+ rows.
4. **Redis:** Enable `REDIS_URL` for multi-node Socket.IO adapter, presence registry, and outbox Redis Streams publishing.
