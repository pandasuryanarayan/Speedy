# Access Control & Dual-Control RBAC (`docs/RBAC.md`)

Speedy 2.0 enforces a strict **4-layer Role-Based Access Control** model in code ([`server/src/lib/rbac.js`](../server/src/lib/rbac.js) & [`server/src/middleware/auth.js`](../server/src/middleware/auth.js)).

---

## Layer 1 — Platform Level ("NPCI" / Your Core Team)

| Role | Scope | Operational Controls | Decrypt Chats / Legal Export? |
| --- | --- | --- | --- |
| **`master_admin`** | Global (Root Custodian) | Full visibility, assigns Layer-1 roles, approves/denies/revokes legal access requests (with MFA) | **Approves & grants** temporary access; does not self-approve |
| **`super_admin`** | Global (Platform Operator) | Create/suspend providers, rate limits, quotas, freeze chats, ban/disconnect users, moderation queue | **Blocked by default.** Requires active signed grant from `master_admin` |
| **`compliance_officer`** | Global (Legal/Audit) | Read-only reports, audit log, chain verification, request/export evidence | **Blocked by default.** Requires active signed grant from `master_admin` |
| **`platform_support`** | Global (Ops/Debug) | View provider config, users metadata, usage metrics, connection health | **Never** |

Bootstrap roles via environment variables at startup (`MASTER_ADMIN_USERNAMES`, `SUPER_ADMIN_USERNAMES`, `COMPLIANCE_USERNAMES`, `SUPPORT_USERNAMES`, or legacy `ADMIN_USERNAMES`).

---

## Layer 2 — Provider Level (B2B App Customers)

Stored in `provider_members(provider_id, user_id, role)` and strictly isolated to their own `provider_id`. Providers **cannot** override platform bans, suspensions, or connection limits.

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
