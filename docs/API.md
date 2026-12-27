# API Reference — Speedy 2.0 (`/v1`)

- **Primary Base URL:** `https://<host>/v1`
- **Legacy Alias:** `/api` (deprecated — returns `Deprecation: true` and `Link: </v1>; rel="successor-version"`)
- **Success Envelope:** `{ "data": ... }`
- **Error Envelope:** `{ "error": { "code": "...", "message": "...", "details": [...] } }`
- **Headers:**
  - `Authorization: Bearer <accessToken>` (end-user / admin / portal calls)
  - `X-Provider-Slug: <slug>` (optional provider context on Hosted Auth)
  - `X-Provider-Key: <sk_live_...|sk_test_...>` (server-to-server BYOA token exchange; supports dual-key rotation)
  - `X-Bot-Key: <bot_...>` (first-class bot message/streaming endpoints)
  - `X-Chat-Unlock: <unlockToken>` (required for PIN-locked chats)
  - `X-CSRF-Token: <csrfCookie>` (required on `/v1/auth/refresh`)

---

## 1. Health & Discovery Meta

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/healthz` | None | Health status, version, uptime, `db` dialect, `storage` backend, `redis` flag (`503` if DB down) |
| `GET` | `/v1` | None | API metadata (`version`, `apiVersion`, `db`, `storage`, `crossProviderDefault`, `authModes`) |

---

## 2. Authentication (`/v1/auth`)

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/v1/auth/register` | Public (Hosted only) | Register user under provider (`X-Provider-Slug` or `providerSlug`). Sets rotating refresh cookie. |
| `POST` | `/v1/auth/login` | Public | Login with provider-scoped `username` **or** full `global_handle` (`alice@appa.chat`). Returns `mfaRequired` when TOTP enabled. |
| `POST` | `/v1/auth/token-exchange` | `X-Provider-Key` | **BYOA** server-to-server exchange (`externalUserId`, `displayName`, etc.). Auto-provisions user & returns standard Speedy token pair. |
| `POST` | `/v1/auth/refresh` | Cookie + CSRF | Rotates refresh token. Reuse revokes whole token family. |
| `POST` | `/v1/auth/logout` | Bearer | Revokes current session immediately. |
| `POST` | `/v1/auth/logout-all` | Bearer | Revokes all sessions for the user. |
| `POST` | `/v1/auth/mfa/verify` | Public | Exchanges 5-min `mfaToken` + TOTP/backup code for session. |
| `GET` | `/v1/auth/mfa` | Bearer | Returns `{ enabled, policy, backupCodesRemaining }`. |
| `POST` | `/v1/auth/mfa/setup` | Bearer | Starts TOTP enrolment; returns `{ secret, uri }`. |
| `POST` | `/v1/auth/mfa/enable` | Bearer | Verifies code, activates TOTP, returns 10 single-use backup codes. |
| `POST` | `/v1/auth/mfa/disable` | Bearer | Disables TOTP (password confirmed). |
| `POST` | `/v1/auth/verify-email` | Public | Confirms email ownership using single-use token. |
| `POST` | `/v1/auth/resend-verification` | Public | Sends fresh verification email (no enumeration). |
| `POST` | `/v1/auth/forgot-password` | Public | Sends reset link (no enumeration). |
| `POST` | `/v1/auth/reset-password` | Public | Sets new password & revokes all sessions. |
| `PATCH` | `/v1/auth/email` | Bearer | Updates email & triggers verification. |
| `GET` | `/v1/auth/me` | Bearer | Returns current user DTO (including `providerId`, `globalHandle`, `role`). |
| `GET` | `/v1/auth/sessions` | Bearer | Lists active sessions (`providerId`, `authMethod`, `ip`, `userAgent`). |
| `DELETE` | `/v1/auth/sessions/:id` | Bearer | Revokes a single session. |

---

## 3. Users & Cross-App Discovery (`/v1/users`)

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/v1/users/search?q=&limit=&scope=global\|provider` | Bearer | Searches users inside own provider or globally across active apps. |
| `POST` | `/v1/users/lookup` | Bearer | **Blinded discovery:** resolves exact `handles[]`, SHA-256 `phoneHashes[]`, or `emailHashes[]` without exposing full directories. |
| `GET` | `/v1/users/:id` | Bearer | Public user profile DTO. |
| `PATCH` | `/v1/users/me` | Bearer | Updates `displayName`, `about`, `locale`, or `phoneHash`. |
| `PUT` | `/v1/users/me/avatar` | Bearer | Sets avatar `attachmentId`. |
| `GET` | `/v1/users/me/export` | Bearer | Downloads JSON portability export (profile, chats, decrypted messages, attachment hashes). |
| `DELETE` | `/v1/users/me` | Bearer | GDPR/DPDP erasure (keeps message `seq` & hash chains intact by detaching `sender_id`). |
| `GET` | `/v1/users/blocked` | Bearer | Lists blocked users. |
| `POST` | `/v1/users/:id/block` | Bearer | Blocks a user globally (same or cross-app). |
| `DELETE` | `/v1/users/:id/block` | Bearer | Unblocks a user. |

---

## 4. Chats, Channels & Message Requests (`/v1/chats`)

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/v1/chats` | Bearer | Lists sidebar conversations (includes `isCrossProvider`, `consentStatus`, `frozen`, `unread`, `lastMessage`). |
| `POST` | `/v1/chats/direct` | Bearer | Starts/gets 1:1 chat via `{ userId }` **or** `{ handle: "bob@appb.chat" }`. Cross-app first contact enters `consentStatus: "pending"`. |
| `POST` | `/v1/chats/group` | Bearer | Creates a group chat (same or cross-provider). |
| `POST` | `/v1/chats/channel` | Bearer | Creates a 1-to-many broadcast channel (`owner`/`admin` post, `subscriber` reads/reacts). |
| `GET` | `/v1/chats/:id` | Bearer | Chat detail with members, roles, block state, consent, freeze, and `seq`. |
| `PATCH` | `/v1/chats/:id` | Bearer | Updates `title`, `description`, or `retentionDays`. |
| `POST` | `/v1/chats/:id/accept` | Bearer | Recipient accepts a `pending` cross-provider message request. |
| `POST` | `/v1/chats/:id/reject` | Bearer | Recipient declines a `pending` cross-provider message request. |
| `POST` | `/v1/chats/:id/members` | Bearer | Adds members/subscribers (group admin/owner). |
| `PATCH` | `/v1/chats/:id/members/:userId` | Bearer | Changes role (`admin`, `member`, `subscriber`; owner only). |
| `DELETE` | `/v1/chats/:id/members/:userId` | Bearer | Removes a member (admin/owner). |
| `POST` | `/v1/chats/:id/leave` | Bearer | Leaves chat (auto-transfers ownership if owner leaves). |
| `PATCH` | `/v1/chats/:id/mute` | Bearer | Toggles personal mute. |
| `PATCH` | `/v1/chats/:id/pin` | Bearer | Toggles personal pin. |
| `POST` | `/v1/chats/:id/lock` | Bearer | Locks/unlocks chat behind 4–6 digit PIN. |
| `POST` | `/v1/chats/:id/unlock` | Bearer | Exchanges PIN for 30-min `unlockToken` (`X-Chat-Unlock`). |

---

## 5. Messages & Sync (`/v1/chats/:chatId/...`, `/v1/messages/...`)

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/v1/chats/:chatId/messages?before=&after_seq=&limit=40` | Bearer | Reverse pagination (`before`) **or** reconnect catch-up (`after_seq`). |
| `POST` | `/v1/chats/:chatId/messages` | Bearer | Sends `text`, `image`, `file`, `card`, `poll`, or `location` with `metadata`, idempotent `clientId`, hash-chaining, and transactional outbox. |
| `GET` | `/v1/chats/:chatId/search?q=` | Bearer | Searches recent decrypted text messages. |
| `GET` | `/v1/chats/:chatId/media?type=image\|file&limit=60` | Bearer | Lists shared gallery images or files. |
| `POST` | `/v1/chats/:chatId/read` | Bearer | Advances `last_read_seq` and updates read receipts. |
| `PATCH` | `/v1/messages/:id` | Bearer | Author-only edit; archives previous ciphertext/hash in `message_history`. |
| `DELETE` | `/v1/messages/:id` | Bearer | Author-only soft delete; archives previous ciphertext/hash in `message_history`. |
| `POST` | `/v1/messages/:id/hide` | Bearer | Delete-for-me (per-user hide). |
| `POST` | `/v1/messages/:id/reactions` | Bearer | Toggles emoji reaction. |

---

## 6. Attachments & Storage (`/v1/attachments`)

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/v1/attachments` | Bearer | Multipart upload (`file`). Sniffs MIME, re-encodes images, optional ClamAV scan, encrypts at rest (`local` or `s3`), enforces provider quota. |
| `POST` | `/v1/attachments/presign` | Bearer | Returns direct S3 SigV4 presigned PUT URL (when `STORAGE_BACKEND=s3`) or `{ mode: "multipart" }`. |
| `GET` | `/v1/attachments/:id` | Bearer or `?t=` | Streams decrypted file to owner, chat member, or avatar viewer. |
| `DELETE` | `/v1/attachments/:id` | Bearer | Deletes unused orphan upload. |

---

## 7. Push Notifications (`/v1/push`)

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/v1/push/key` | Bearer | Returns provider's custom VAPID public key (or platform fallback). |
| `POST` | `/v1/push/subscribe` | Bearer | Registers Web Push subscription or mobile FCM/APNs `deviceToken`. |
| `DELETE` | `/v1/push/subscribe` | Bearer | Removes push subscription. |

---

## 8. Reports (`/v1/reports`)

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/v1/reports` | Bearer | Reports a visible message (`spam`, `abuse`, `harassment`, `illegal`, `other`); auto-flags `cross_provider`. |

---

## 9. WebRTC Calls (`/v1/calls`)

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/v1/calls/ice-servers` | Bearer | Returns STUN + short-lived HMAC coturn TURN credentials. |
| `POST` | `/v1/calls` | Bearer | Creates audio/video call session (`ringing`). |
| `POST` | `/v1/calls/:id/status` | Bearer | Updates call status (`active`, `ended`, `missed`). |
| `GET` | `/v1/calls/chats/:chatId` | Bearer | Lists recent call history for a chat. |

---

## 10. Bots & Streaming (`/v1/bots`)

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/v1/bots/messages` | `X-Bot-Key` | Sends a bot message (supports `streamStatus: "streaming"`). |
| `POST` | `/v1/bots/stream` | `X-Bot-Key` | Emits live `message:stream` token chunks; persists final text when `done: true`. |

---

## 11. Developer Portal / Provider Control Plane (`/v1/portal` & `/v1/providers`)

*Layer 2 RBAC — strictly scoped to `:providerId` (except `/v1/providers/public` and `/v1/portal/my-providers`).*

| Method | Path | Min Role | Description |
| --- | --- | --- | --- |
| `GET` | `/v1/providers/public` | Public | Lists active provider slugs, names, domains, and `authMode` for Hosted Auth login dropdowns. |
| `GET` | `/v1/portal/my-providers` | Authenticated | Returns provider workspaces the caller can access (`platform_override` for `super_admin`/`master_admin`). |
| `GET` | `/v1/portal/providers/:providerId` | `provider_dev` | View provider config, limits, feature flags, safe `pushMeta` (never returns `vapidPrivateKey`). |
| `PATCH` | `/v1/portal/providers/:providerId` | `provider_owner` | Update name, `authMode`, `allowedOrigins`, `webhookUrl`, `featureFlags`, `pushConfig`, `retentionDays`. |
| `POST` | `/v1/portal/providers/:providerId/keys/rotate` | `provider_owner` | Zero-downtime dual-key rotation (old primary becomes secondary). |
| `POST` | `/v1/portal/providers/:providerId/keys/revoke-secondary` | `provider_owner` | Revokes old secondary API key. |
| `POST` | `/v1/portal/providers/:providerId/sandbox-key/rotate` | `provider_owner` | Rotates isolated `sk_test_...` sandbox API key (returned once). |
| `POST` | `/v1/portal/providers/:providerId/webhook-secret/rotate` | `provider_owner` | Rotates HMAC webhook signing secret. |
| `GET` | `/v1/portal/providers/:providerId/webhooks/deliveries` | `provider_dev` | Webhook inspector (filter by `status`). |
| `POST` | `/v1/portal/providers/:providerId/webhooks/deliveries/:deliveryId/replay` | `provider_dev` | Replays a failed/dead-letter webhook and resets circuit breaker. |
| `GET` | `/v1/portal/providers/:providerId/usage?days=30` | `provider_dev` | Usage rollup (MAU, messages, cross-app messages, storage bytes, webhooks). |
| `GET` | `/v1/portal/providers/:providerId/members` | `provider_owner` | Lists provider team members. |
| `POST` | `/v1/portal/providers/:providerId/members` | `provider_owner` | Assigns `provider_owner`, `provider_dev`, or `provider_moderator` by `userId` **or** global `handle`. |
| `DELETE` | `/v1/portal/providers/:providerId/members/:userId` | `provider_owner` | Removes team member. |
| `GET` | `/v1/portal/providers/:providerId/users?q=&limit=` | `provider_moderator` | Lists/searches users strictly within this provider. |
| `GET` | `/v1/portal/providers/:providerId/reports` | `provider_moderator` | Lists reports scoped to this provider. |
| `POST` | `/v1/portal/providers/:providerId/reports/:reportId/resolve` | `provider_moderator` | Resolves report scoped to this provider. |
| `POST` | `/v1/portal/providers/:providerId/users/:userId/disable` | `provider_moderator` | Disables/enables standard `user` accounts strictly within this provider. |
| `GET` | `/v1/portal/providers/:providerId/bots` | `provider_dev` | Lists bots owned by this provider. |
| `POST` | `/v1/portal/providers/:providerId/bots` | `provider_owner` | Creates a bot user & returns its `bot_...` API key once. |

---

## 12. Platform Super-Admin Control Plane (`/v1/admin`)

*Layer 1 RBAC — central authority above all providers.*

| Method | Path | Allowed Roles | Description |
| --- | --- | --- | --- |
| `GET` | `/v1/admin/overview` | All platform roles | Network counts (`providers`, `users`, `chats`, `messages`, `openReports`, `pendingLegalRequests`, `liveConnections`). |
| `GET` | `/v1/admin/providers` | All platform roles | Lists every registered provider. |
| `POST` | `/v1/admin/providers` | `super_admin`, `master_admin` | Registers new provider & returns primary/sandbox API keys + webhook secret once. |
| `PATCH` | `/v1/admin/providers/:id` | `super_admin`, `master_admin` | Updates limits, quotas, `status` (`active`/`suspended`), `crossProviderEnabled`. |
| `POST` | `/v1/admin/providers/:id/disconnect` | `super_admin`, `master_admin` | Kill-switch: instantly drops all live WebSockets for that provider. |
| `GET` | `/v1/admin/users?q=&providerId=&adminsOnly=` | All platform roles | Lists/filters users globally across Instant Chat Platforms (`adminsOnly=true` lists only the 4 admin roles). |
| `POST` | `/v1/admin/users/:id/disable` | `super_admin`, `master_admin` | Global ban/unban + revokes sessions & drops sockets. |
| `PATCH` | `/v1/admin/users/:id/role` | **`master_admin` only** | Assigns Layer-1 platform role. |
| `POST` | `/v1/admin/users/:id/disconnect` | `super_admin`, `master_admin` | Kill-switch: revokes sessions & disconnects user sockets immediately. |
| `GET` | `/v1/admin/chats?q=&providerId=&crossProvider=&limit=` | All platform roles | Lists conversations with Instant Chat Platform attribution (**metadata ONLY — never returns message plaintext**). |
| `POST` | `/v1/admin/chats/:id/freeze` | `super_admin`, `master_admin` | Kill-switch: freezes/unfreezes conversation globally. |
| `GET` | `/v1/admin/reports?status=&providerId=` | `master_admin`, `super_admin`, `compliance_officer` | Global safety reports queue. |
| `POST` | `/v1/admin/reports/:id/resolve` | `super_admin`, `master_admin` | Resolves report (`dismiss`, `remove-message`, `disable-user`). |
| `GET` | `/v1/admin/usage?days=30` | All platform roles | Cross-platform operational usage analytics summary. |
| `GET` | `/v1/admin/audit-log?providerId=&action=&limit=` | `master_admin`, `super_admin`, `compliance_officer` | Hash-chained immutable activity history viewer (camelCase DTOs). |

---

## 13. Dual-Control Legal Access & Chain of Custody (`/v1/custody`)

| Method | Path | Allowed Roles | Description |
| --- | --- | --- | --- |
| `GET` | `/v1/custody/public-key` | Public | Returns platform Ed25519 public key (`keyId`, `publicKeyPem`) for independent verification. |
| `POST` | `/v1/custody/verify-bundle` | Public | Verifies any exported `{ bundle, signature }` JSON against Ed25519 public key. |
| `GET` | `/v1/custody/verify/:chatId` | `master_admin`, `super_admin`, `compliance_officer` | Verifies hash-chain & gap-free `seq` integrity **without decrypting plaintext**. |
| `POST` | `/v1/custody/requests` | `super_admin`, `compliance_officer` | Submits legal access request (`chatId`, `seqFrom?`, `seqTo?`, `caseReference`, `reason`, `durationMinutes`). |
| `GET` | `/v1/custody/requests?status=` | `master_admin`, `super_admin`, `compliance_officer` | Lists legal requests. |
| `POST` | `/v1/custody/requests/:id/decide` | **`master_admin` only** | Approves (issues signed time-bound grant; requires TOTP when enabled/mandated) or denies. |
| `GET` | `/v1/custody/grants` | `master_admin`, `super_admin`, `compliance_officer` | Lists active/expired/revoked decryption grants. |
| `POST` | `/v1/custody/grants/:id/revoke` | **`master_admin` only** | Immediately revokes a grant. |
| `POST` | `/v1/custody/exports` | `super_admin`, `compliance_officer` | Decrypts scoped range & produces Ed25519-signed JSON or HTML evidence bundle + WORM archive (**requires active grant issued to caller**). |
| `GET` | `/v1/custody/exports` | `master_admin`, `super_admin`, `compliance_officer` | Lists historical evidence exports. |

---

## 14. WebSocket Events (`/socket.io`)

Connect with `auth: { token: <accessToken> }`.

**Client → Server**
| Event | Payload | Description |
| --- | --- | --- |
| `chat:join` | `{ chatId }` | Verifies membership & joins room |
| `message:send` | same as `POST /v1/chats/:id/messages` | Sends message (30 events / 10s bucket) |
| `message:read` | `{ chatId, seq }` | Marks read & emits receipt update |
| `typing` | `{ chatId, isTyping }` | Debounced (max 1 event / 3s) |
| `call:offer` / `call:answer` / `call:ice` / `call:hangup` | `{ chatId, callId, targetUserId?, data }` | WebRTC signaling relay |

**Server → Client**
| Event | Payload | Description |
| --- | --- | --- |
| `ready` | `{ userId, providerId, globalHandle, chats[] }` | Connected & joined rooms |
| `message:new` / `message:updated` | `{ message }` | New or edited/reacted message |
| `message:deleted` | `{ chatId, messageId, deletedAt }` | Soft-deleted message |
| `message:stream` | `{ chatId, messageId, senderId, delta, done }` | Live bot/AI streaming chunk |
| `receipt:update` | `{ chatId, seq, deliveredAt?, readAt?, userIds[] }` | Delivery/read tick update |
| `typing` | `{ chatId, userId, isTyping }` | Typing indicator |
| `presence` | `{ userId, online, lastSeenAt }` | Online/offline status |
| `chat:new` / `chat:updated` | `{ chatId }` | Conversation created/changed |
| `chat:request` | `{ chatId, fromUserId }` | Incoming cross-app message request |
| `chat:frozen` | `{ chatId, frozen }` | Admin froze/unfroze chat |
| `session:revoked` | `{ reason }` | Admin kill-switch forced disconnect |
| `provider:suspended` | `{ providerId }` | Provider suspended kill-switch |
| `server:reconnect` | `{ retryAfterMs, reason }` | Jittered shutdown notice (1–15s) |

---

## 15. Outbound Webhooks (Core → Provider Backend)

Every outbound webhook carries:
- `X-Speedy-Event`: e.g. `message.created`
- `X-Speedy-Event-Id`: UUID
- `X-Speedy-Timestamp`: Unix seconds
- `X-Speedy-Signature`: `t=<unix_ts>,v1=<hex_hmac_sha256(webhook_secret, "<ts>.<rawBody>")>`

Verify in constant time before trusting any event.
