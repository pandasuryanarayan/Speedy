# Chain of Custody & Legal Evidence (`docs/CHAIN_OF_CUSTODY.md`)

Speedy 2.0 implements technical controls designed to preserve **tamper-evident chat records**, **strong sender attribution**, **immutable audit trails**, and **digitally signed evidence exports** (supporting Section 63 of the Bharatiya Sakshya Adhiniyam, 2023 / formerly Section 65B of the Indian Evidence Act, and equivalent e-discovery workflows).

> **Note:** Technical architecture documentation only — consult legal counsel when preparing court submissions.

---

## 1. Five Core Integrity Guarantees

1. **SHA-256 Hash-Chaining (`prev_hash` → `message_hash`)**
   - Every message inserted inside the transaction computes `computeMessageHash()` over canonical JSON containing `prevHash` (`GENESIS_HASH` for seq 1, or previous message's hash), `chatId`, `seq`, `senderId`, `senderProviderId`, `type`, `contentType`, `SHA-256(bodyPlaintext)`, `SHA-256(metadata)`, `attachmentSha256`, and server UTC `createdAt`.
   - Modifying, reordering, inserting, or deleting any row breaks every subsequent hash in the conversation.

2. **Immutable Edit & Delete History (`message_history`)**
   - Edits (`editMessage`), soft deletes (`deleteMessage`), and moderation removals (`resolveReport`) **never** discard original evidence.
   - Before modifying `messages`, the prior ciphertext, metadata, and hash are appended to `message_history` with a monotonic `version` and `change_type`.
   - `GET /v1/custody/verify/:chatId` verifies the original hash chain against `message_history` v1 **without exposing plaintext**.

3. **Gap-Free Ordering & Server UTC Time**
   - `chats.seq` increments atomically inside the message write transaction (`1, 2, 3, ...`), proving no message was silently omitted from the middle.
   - All timestamps are recorded server-side in UTC epoch milliseconds (ensure hosts sync with NTP).

4. **Strong Session Attribution**
   - Every message stores `sender_id`, `sender_provider_id`, and `sender_session_id`.
   - `sessions` records `ip`, `user_agent`, and `auth_method` (`password`, `password+totp`, `byoa`).

5. **Dual-Control Export + Ed25519 Signature + WORM Archive**
   - Every export requires an active, Ed25519-signed `legal_access_grants` row approved by `master_admin` (with MFA when enabled/mandated) for a specific `super_admin` / `compliance_officer`, `chat_id`, optional `[seq_from, seq_to]`, and expiry timer.
   - The resulting bundle includes:
     - `dualControl` metadata (who requested, who approved, grant signature, case reference)
     - `integrity` hash-chain verification report
     - Decrypted `messages[]` with `attribution`, `attachment.sha256`, and full `history[]`
   - Canonical bundle JSON is hashed (`SHA-256`), signed with the platform's **Ed25519** custody private key, and stored write-once in **WORM storage** (`S3 Object Lock COMPLIANCE` or read-only `0444` `data/worm/` in local dev).
   - Every request, decision, revocation, and export is appended to the hash-chained `audit_log`.

---

## 2. Independent Verification Procedure (Court / Forensics)

1. Retrieve the platform's public key from `GET /v1/custody/public-key` (or pinned out-of-band certificate).
2. Submit `{ bundle, signature }` to `POST /v1/custody/verify-bundle` — **or** verify offline using Node.js `crypto.verify(null, canonicalJson(bundle), publicKeyPem, Buffer.from(signature, 'base64'))`.
3. Recompute each message's hash chain sequentially from `GENESIS_HASH` to confirm zero missing/altered entries.
