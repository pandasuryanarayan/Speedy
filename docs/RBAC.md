# Access Control & Dual-Control RBAC (`docs/RBAC.md`)

Speedy 2.0 enforces a strict **4-layer Role-Based Access Control** model in code ([`server/src/lib/rbac.js`](../server/src/lib/rbac.js) & [`server/src/middleware/auth.js`](../server/src/middleware/auth.js)).

---

## Layer 1 — Admin Hierarchy (Core Operations Team)

Each higher level **strictly includes** everything inside the levels below it (`platform_support ⊂ compliance_officer ⊂ super_admin ⊂ master_admin`). Client apps are referred to as **Instant Chat Platforms** in the Admin UI.

| Level | Role | Demo Account | Operational Controls | Private Chat Review / Export? |
| --- | --- | --- | --- | --- |
| Level 1 | **`master_admin`** | `master@speedy.local` | Everything below + assigns admin roles (`PATCH /v1/admin/users/:id/role`) & approves/denies/revokes private chat requests (with MFA) | **Approves & grants** temporary access; cannot self-approve |
| Level 2 | **`super_admin`** | `surya@speedy.local` | Everything below + adds/edits/pauses Instant Chat Platforms, limits, locks chats, pauses/signs out users, resolves safety reports | **Blocked by default.** Requires active signed grant from `master_admin` |
| Level 3 | **`compliance_officer`** | `dev@speedy.local` | Everything below + view-only safety reports, activity history (audit log), chat integrity checks, request/export evidence | **Blocked by default.** Requires active signed grant from `master_admin` |
| Level 4 | **`platform_support`** | `support@speedy.local` | View-only overview, Instant Chat Platforms list, usage analytics, people directory, and chats metadata (no message text) | **Never** |

Bootstrap roles via environment variables at startup (`MASTER_ADMIN_USERNAMES`, `SUPER_ADMIN_USERNAMES`, `COMPLIANCE_USERNAMES`, `SUPPORT_USERNAMES`, or legacy `ADMIN_USERNAMES`).

---

## Layer 2 — Instant Chat Platform Team (Provider Tenants)

Stored in `provider_members(provider_id, user_id, role)` and strictly isolated to their own `provider_id`. Platforms **cannot** override admin bans, suspensions, or connection limits.

| Role | Capabilities |
| --- | --- |
| **`provider_owner`** | Edit app settings, origins, `authMode`, webhook URL, push keys, feature flags; rotate/revoke dual API keys; manage team & bots |
| **`provider_dev`** | Read provider config, inspect & replay webhooks, view usage metrics & bots |
| **`provider_moderator`** | View/resolve abuse reports & disable/enable users strictly within *their own* provider |

---

## Layer 3 — End-User Level (`users.user_type`)

| Type | Behavior |
| --- | --- |
| **`user`** | Standard human account (`username@provider.domain`) |
| **`bot`** | Automated/AI assistant; authenticated via `X-Bot-Key`, supports `message:stream`, **cannot** initiate unsolicited direct chats |
| **`guest`** | Temporary/support participant (provisioned via BYOA) |

---

## Layer 4 — Chat / Room Level (`chat_members.role`)

| Role | Direct | Group | Broadcast Channel |
| --- | --- | --- | --- |
| **`owner`** | — | Rename, add/remove members, change roles, delete/transfer | Publish, manage admins/subscribers |
| **`admin`** | — | Rename, add/remove non-owner members | Publish |
| **`member`** | Read, send, react | Read, send, react | — |
| **`subscriber`** | — | — | **Read & react only** (cannot send) |
