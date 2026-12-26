import config from '../../config.js';
import { all, get, run } from '../../db/index.js';
import { audit } from '../../lib/audit.js';
import {
  canonicalJson,
  computeMessageHash,
  decryptText,
  GENESIS_HASH,
  sha256,
  signEd25519,
  verifyEd25519,
} from '../../lib/crypto.js';
import { AppError, badRequest, forbidden, notFound } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { getStorage } from '../../lib/storage/index.js';
import { verifyToken } from '../../lib/totp.js';

function safeDecrypt(ciphertext) {
  if (!ciphertext) return null;
  try {
    return decryptText(ciphertext);
  } catch {
    return null;
  }
}

export function getPublicSigningKey() {
  return {
    keyId: config.custody.keyId,
    algorithm: 'Ed25519',
    publicKeyPem: config.custody.publicKeyPem,
    ephemeral: Boolean(config.custody.ephemeral),
  };
}

/* --------------------- 1. Dual-Control Request & Grant -------------------- */

export async function createAccessRequest(requester, input, req = null) {
  const chat = await get('SELECT id FROM chats WHERE id = ?', [input.chatId]);
  if (!chat) throw notFound('Chat not found');

  if (input.seqFrom && input.seqTo && input.seqFrom > input.seqTo) {
    throw badRequest('seqFrom must be less than or equal to seqTo');
  }

  const maxMinutes = config.custody.maxGrantMinutes;
  const durationMinutes = Math.min(Math.max(input.durationMinutes || config.custody.defaultGrantMinutes, 15), maxMinutes);
  const id = newId();
  const now = Date.now();

  await run(
    `INSERT INTO legal_access_requests
       (id, requested_by, chat_id, seq_from, seq_to, case_reference, reason, duration_minutes, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
    [id, requester.id, input.chatId, input.seqFrom ?? null, input.seqTo ?? null, input.caseReference, input.reason, durationMinutes, now],
  );

  await audit('custody.access_requested', {
    userId: requester.id,
    actorRole: requester.role,
    req,
    meta: { requestId: id, chatId: input.chatId, caseReference: input.caseReference, durationMinutes },
  });

  return {
    id,
    status: 'pending',
    requestedBy: requester.id,
    chatId: input.chatId,
    seqFrom: input.seqFrom ?? null,
    seqTo: input.seqTo ?? null,
    caseReference: input.caseReference,
    durationMinutes,
    createdAt: now,
  };
}

export async function listAccessRequests({ status = 'all', limit = 50 } = {}) {
  const rows = await all(
    `SELECT r.*, u.global_handle AS requester_handle, u.username AS requester_username,
            d.global_handle AS decider_handle
     FROM legal_access_requests r
     LEFT JOIN users u ON u.id = r.requested_by
     LEFT JOIN users d ON d.id = r.decided_by
     WHERE (? = 'all' OR r.status = ?)
     ORDER BY r.created_at DESC LIMIT ?`,
    [status, status, limit],
  );
  return rows.map((r) => ({
    id: r.id,
    requestedBy: r.requested_by,
    requesterHandle: r.requester_handle || r.requester_username,
    chatId: r.chat_id,
    seqFrom: r.seq_from,
    seqTo: r.seq_to,
    caseReference: r.case_reference,
    reason: r.reason,
    durationMinutes: Number(r.duration_minutes),
    status: r.status,
    decidedBy: r.decided_by,
    deciderHandle: r.decider_handle,
    decidedAt: r.decided_at,
    decisionNote: r.decision_note,
    createdAt: r.created_at,
  }));
}

/**
 * Only `master_admin` can approve or deny. Enforces dual-control separation
 * (a master_admin cannot approve their own request) and verifies TOTP MFA
 * whenever enabled or mandated by CUSTODY_REQUIRE_MFA.
 */
export async function decideAccessRequest(masterAdmin, requestId, { decision, note, totpCode }, req = null) {
  const request = await get('SELECT * FROM legal_access_requests WHERE id = ?', [requestId]);
  if (!request) throw notFound('Legal access request not found');
  if (request.status !== 'pending') throw badRequest(`Request is already ${request.status}`);
  if (request.requested_by === masterAdmin.id) {
    throw forbidden('Dual-control violation: you cannot approve your own access request');
  }

  if (decision === 'approve') {
    const mustCheckMfa = config.custody.requireMfaForApproval || Boolean(masterAdmin.totp_enabled_at);
    if (mustCheckMfa) {
      if (!masterAdmin.totp_enabled_at || !masterAdmin.totp_secret) {
        throw forbidden('Enable MFA on the master_admin account before approving decryption grants');
      }
      if (!totpCode || !verifyToken(masterAdmin.totp_secret, totpCode)) {
        throw new AppError(401, 'mfa_required', 'Valid master_admin TOTP code is required to approve');
      }
    }
  }

  const now = Date.now();
  const status = decision === 'approve' ? 'approved' : 'denied';
  await run(
    'UPDATE legal_access_requests SET status = ?, decided_by = ?, decided_at = ?, decision_note = ? WHERE id = ?',
    [status, masterAdmin.id, now, note ?? null, requestId],
  );

  if (decision === 'deny') {
    await audit('custody.access_denied', {
      userId: masterAdmin.id,
      actorRole: masterAdmin.role,
      req,
      meta: { requestId, caseReference: request.case_reference },
    });
    return { requestId, status: 'denied', grant: null };
  }

  const grantId = newId();
  const expiresAt = now + Number(request.duration_minutes) * 60_000;
  const grantPayload = {
    grantId,
    requestId,
    granteeId: request.requested_by,
    masterAdminId: masterAdmin.id,
    chatId: request.chat_id,
    seqFrom: request.seq_from ?? null,
    seqTo: request.seq_to ?? null,
    caseReference: request.case_reference,
    grantedAt: now,
    expiresAt,
  };
  const grantSignature = signEd25519(canonicalJson(grantPayload));

  await run(
    `INSERT INTO legal_access_grants
       (id, request_id, grantee_id, master_admin_id, chat_id, seq_from, seq_to, case_reference, granted_at, expires_at, uses_count, grant_signature)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    [
      grantId,
      requestId,
      request.requested_by,
      masterAdmin.id,
      request.chat_id,
      request.seq_from ?? null,
      request.seq_to ?? null,
      request.case_reference,
      now,
      expiresAt,
      grantSignature,
    ],
  );

  await audit('custody.access_approved', {
    userId: masterAdmin.id,
    actorRole: masterAdmin.role,
    req,
    meta: { requestId, grantId, granteeId: request.requested_by, chatId: request.chat_id, caseReference: request.case_reference, expiresAt },
  });

  return {
    requestId,
    status: 'approved',
    grant: { ...grantPayload, signature: grantSignature, keyId: config.custody.keyId },
  };
}

export async function revokeGrant(masterAdmin, grantId, req = null) {
  const grant = await get('SELECT * FROM legal_access_grants WHERE id = ?', [grantId]);
  if (!grant) throw notFound('Grant not found');
  const now = Date.now();
  await run('UPDATE legal_access_grants SET revoked_at = ? WHERE id = ?', [now, grantId]);
  await run("UPDATE legal_access_requests SET status = 'revoked' WHERE id = ?", [grant.request_id]);
  await audit('custody.access_revoked', {
    userId: masterAdmin.id,
    actorRole: masterAdmin.role,
    req,
    meta: { grantId, chatId: grant.chat_id, caseReference: grant.case_reference },
  });
  return { grantId, revokedAt: now };
}

export async function listGrants({ limit = 50 } = {}) {
  const rows = await all('SELECT * FROM legal_access_grants ORDER BY granted_at DESC LIMIT ?', [limit]);
  return rows.map((g) => ({
    id: g.id,
    requestId: g.request_id,
    granteeId: g.grantee_id,
    masterAdminId: g.master_admin_id,
    chatId: g.chat_id,
    seqFrom: g.seq_from,
    seqTo: g.seq_to,
    caseReference: g.case_reference,
    grantedAt: g.granted_at,
    expiresAt: g.expires_at,
    revokedAt: g.revoked_at,
    active: !g.revoked_at && Number(g.expires_at) > Date.now(),
    usesCount: Number(g.uses_count),
    signature: g.grant_signature,
  }));
}

async function assertValidGrant(actor, grantId) {
  const grant = await get('SELECT * FROM legal_access_grants WHERE id = ?', [grantId]);
  if (!grant) throw notFound('Legal access grant not found');
  if (grant.grantee_id !== actor.id) {
    throw forbidden('This decryption grant belongs to a different administrator');
  }
  if (grant.revoked_at) throw forbidden('This decryption grant has been revoked by master_admin');
  if (Number(grant.expires_at) <= Date.now()) {
    await run("UPDATE legal_access_requests SET status = 'expired' WHERE id = ?", [grant.request_id]);
    throw forbidden('This decryption grant has expired');
  }
  const expectedPayload = {
    grantId: grant.id,
    requestId: grant.request_id,
    granteeId: grant.grantee_id,
    masterAdminId: grant.master_admin_id,
    chatId: grant.chat_id,
    seqFrom: grant.seq_from ?? null,
    seqTo: grant.seq_to ?? null,
    caseReference: grant.case_reference,
    grantedAt: Number(grant.granted_at),
    expiresAt: Number(grant.expires_at),
  };
  if (!verifyEd25519(canonicalJson(expectedPayload), grant.grant_signature)) {
    throw forbidden('Grant cryptographic signature check failed');
  }
  return grant;
}

/* ---------------- 2. Hash-Chain Verification (No Plaintext!) -------------- */

export async function verifyChatChain(chatId) {
  const chat = await get('SELECT id, seq, last_message_hash FROM chats WHERE id = ?', [chatId]);
  if (!chat) throw notFound('Chat not found');

  const rows = await all(
    `SELECT m.*, a.sha256 AS attachment_sha256
     FROM messages m
     LEFT JOIN attachments a ON a.id = m.attachment_id
     WHERE m.chat_id = ?
     ORDER BY m.seq ASC`,
    [chatId],
  );

  const issues = [];
  let expectedPrev = GENESIS_HASH;
  let verifiedCount = 0;

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const seq = Number(row.seq);
    // System creation message in groups predates chaining (message_hash null)
    if (!row.message_hash) {
      if (row.type !== 'system') {
        issues.push({ seq, messageId: row.id, issue: 'missing_message_hash' });
      }
      continue;
    }

    if ((row.prev_hash || GENESIS_HASH) !== expectedPrev) {
      issues.push({ seq, messageId: row.id, issue: 'prev_hash_mismatch', expected: expectedPrev, actual: row.prev_hash });
    }

    // If edited or deleted, the original ciphertext was archived in message_history v1.
    const historyV1 = await get(
      'SELECT previous_body, previous_metadata, previous_hash FROM message_history WHERE message_id = ? AND version = 1',
      [row.id],
    );
    const originalBodyCipher = historyV1 ? historyV1.previous_body : row.body;
    const originalMeta = historyV1 ? historyV1.previous_metadata : row.metadata;
    const plaintext = safeDecrypt(originalBodyCipher);

    const recomputed = computeMessageHash({
      prevHash: row.prev_hash || GENESIS_HASH,
      chatId: row.chat_id,
      seq,
      senderId: row.sender_id,
      senderProviderId: row.sender_provider_id,
      type: row.type,
      contentType: row.content_type || row.type,
      bodyPlaintext: plaintext,
      metadataJson: originalMeta,
      attachmentSha256: row.attachment_sha256 ?? null,
      createdAt: row.created_at,
    });

    if (recomputed !== row.message_hash) {
      issues.push({ seq, messageId: row.id, issue: 'hash_digest_mismatch', expected: recomputed, actual: row.message_hash });
    } else {
      verifiedCount += 1;
    }
    expectedPrev = row.message_hash;
  }

  // Detect sequence gaps (ignoring zero-message chats)
  for (let i = 1; i < rows.length; i += 1) {
    if (Number(rows[i].seq) !== Number(rows[i - 1].seq) + 1) {
      issues.push({ seq: Number(rows[i].seq), issue: 'sequence_gap', previousSeq: Number(rows[i - 1].seq) });
    }
  }

  return {
    chatId,
    intact: issues.length === 0,
    totalMessages: rows.length,
    verifiedHashedMessages: verifiedCount,
    latestHash: chat.last_message_hash || GENESIS_HASH,
    issues,
    verifiedAt: new Date().toISOString(),
  };
}

/* --------------- 3. Signed Evidence Export & WORM Archival ---------------- */

export async function exportEvidenceBundle(superAdmin, grantId, { format = 'json' } = {}, req = null) {
  const grant = await assertValidGrant(superAdmin, grantId);
  const chat = await get('SELECT * FROM chats WHERE id = ?', [grant.chat_id]);
  if (!chat) throw notFound('Chat not found');

  const conditions = ['m.chat_id = ?'];
  const args = [grant.chat_id];
  if (grant.seq_from != null) {
    conditions.push('m.seq >= ?');
    args.push(grant.seq_from);
  }
  if (grant.seq_to != null) {
    conditions.push('m.seq <= ?');
    args.push(grant.seq_to);
  }

  const rows = await all(
    `SELECT m.*, u.global_handle AS sender_handle, u.username AS sender_username, u.display_name AS sender_name,
            p.domain AS sender_provider_domain, s.ip AS sender_ip, s.user_agent AS sender_user_agent, s.auth_method AS sender_auth_method,
            a.original_name AS attachment_name, a.mime AS attachment_mime, a.size AS attachment_size, a.sha256 AS attachment_sha256
     FROM messages m
     LEFT JOIN users u ON u.id = m.sender_id
     LEFT JOIN providers p ON p.id = m.sender_provider_id
     LEFT JOIN sessions s ON s.id = m.sender_session_id
     LEFT JOIN attachments a ON a.id = m.attachment_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY m.seq ASC`,
    args,
  );

  const decryptedMessages = [];
  for (const r of rows) {
    const historyRows = await all(
      'SELECT version, change_type, previous_body, previous_metadata, previous_hash, edited_by, edited_at FROM message_history WHERE message_id = ? ORDER BY version ASC',
      [r.id],
    );
    decryptedMessages.push({
      id: r.id,
      seq: Number(r.seq),
      timestampUtc: new Date(Number(r.created_at)).toISOString(),
      epochMs: Number(r.created_at),
      type: r.type,
      contentType: r.content_type,
      body: safeDecrypt(r.body),
      metadata: r.metadata ? JSON.parse(r.metadata) : null,
      deletedAt: r.deleted_at ? new Date(Number(r.deleted_at)).toISOString() : null,
      editedAt: r.edited_at ? new Date(Number(r.edited_at)).toISOString() : null,
      prevHash: r.prev_hash,
      messageHash: r.message_hash,
      attribution: {
        senderId: r.sender_id,
        senderHandle: r.sender_handle || r.sender_username || null,
        senderName: r.sender_name || null,
        senderProviderId: r.sender_provider_id,
        senderProviderDomain: r.sender_provider_domain,
        sessionId: r.sender_session_id,
        authMethod: r.sender_auth_method,
        ip: r.sender_ip,
        userAgent: r.sender_user_agent,
      },
      attachment: r.attachment_id
        ? {
            id: r.attachment_id,
            name: r.attachment_name,
            mime: r.attachment_mime,
            size: Number(r.attachment_size),
            sha256: r.attachment_sha256,
          }
        : null,
      history: historyRows.map((h) => ({
        version: Number(h.version),
        changeType: h.change_type,
        previousBody: safeDecrypt(h.previous_body),
        previousMetadata: h.previous_metadata ? JSON.parse(h.previous_metadata) : null,
        previousHash: h.previous_hash,
        editedBy: h.edited_by,
        editedAtUtc: new Date(Number(h.edited_at)).toISOString(),
      })),
    });
  }

  const chainReport = await verifyChatChain(grant.chat_id);
  const exportId = newId();
  const exportedAt = new Date().toISOString();

  const bundle = {
    schemaVersion: 'speedy-evidence-bundle/1.0',
    complianceNotice: 'Technical hash-chain and Ed25519 custody export supporting Section 63 BSA 2023 / Section 65B certificate workflows.',
    exportId,
    exportedAtUtc: exportedAt,
    caseReference: grant.case_reference,
    dualControl: {
      grantId: grant.id,
      requestId: grant.request_id,
      requestedBySuperAdminId: superAdmin.id,
      approvedByMasterAdminId: grant.master_admin_id,
      grantedAtUtc: new Date(Number(grant.granted_at)).toISOString(),
      expiresAtUtc: new Date(Number(grant.expires_at)).toISOString(),
      grantSignature: grant.grant_signature,
    },
    chat: {
      id: chat.id,
      type: chat.type,
      title: chat.title,
      isCrossProvider: Boolean(chat.is_cross_provider),
      currentSeq: Number(chat.seq),
      seqRange: { from: grant.seq_from ?? null, to: grant.seq_to ?? null },
    },
    integrity: chainReport,
    messages: decryptedMessages,
  };

  const canonical = canonicalJson(bundle);
  const bundleSha256 = sha256(canonical);
  const signature = signEd25519(canonical);

  // Persist immutable WORM archive
  const wormKey = `evidence/${exportId}.json`;
  const storage = getStorage();
  await storage.putWormObject(
    wormKey,
    Buffer.from(JSON.stringify({ bundle, bundleSha256, signature, keyId: config.custody.keyId }, null, 2)),
  );

  await run(
    `INSERT INTO worm_archives (id, resource_type, resource_id, sha256, signature, storage_key, created_at)
     VALUES (?, 'legal_export', ?, ?, ?, ?, ?)`,
    [newId(), exportId, bundleSha256, signature, wormKey, Date.now()],
  );
  await run(
    `INSERT INTO legal_exports
       (id, grant_id, exported_by, chat_id, case_reference, seq_from, seq_to, bundle_sha256, signature, signing_key_id, worm_storage_key, message_count, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      exportId,
      grant.id,
      superAdmin.id,
      grant.chat_id,
      grant.case_reference,
      grant.seq_from ?? null,
      grant.seq_to ?? null,
      bundleSha256,
      signature,
      config.custody.keyId,
      wormKey,
      decryptedMessages.length,
      Date.now(),
    ],
  );
  await run('UPDATE legal_access_grants SET uses_count = uses_count + 1 WHERE id = ?', [grant.id]);

  await audit('custody.bundle_exported', {
    userId: superAdmin.id,
    actorRole: superAdmin.role,
    req,
    meta: { exportId, grantId: grant.id, chatId: grant.chat_id, caseReference: grant.case_reference, bundleSha256, messageCount: decryptedMessages.length },
  });

  const envelope = {
    bundle,
    bundleSha256,
    signature,
    signingKeyId: config.custody.keyId,
    algorithm: 'Ed25519',
    wormStorageKey: wormKey,
  };

  if (format === 'html') {
    return { ...envelope, html: renderEvidenceHtml(envelope) };
  }
  return envelope;
}

export function verifyEvidenceBundle({ bundle, signature, publicKeyPem }) {
  const canonical = canonicalJson(bundle);
  const digest = sha256(canonical);
  const valid = verifyEd25519(canonical, signature, publicKeyPem || config.custody.publicKeyPem);
  return { valid, bundleSha256: digest, algorithm: 'Ed25519' };
}

export async function listExports({ limit = 50 } = {}) {
  const rows = await all('SELECT * FROM legal_exports ORDER BY created_at DESC LIMIT ?', [limit]);
  return rows.map((r) => ({
    id: r.id,
    grantId: r.grant_id,
    exportedBy: r.exported_by,
    chatId: r.chat_id,
    caseReference: r.case_reference,
    seqFrom: r.seq_from ?? null,
    seqTo: r.seq_to ?? null,
    bundleSha256: r.bundle_sha256,
    signature: r.signature,
    signingKeyId: r.signing_key_id,
    wormStorageKey: r.worm_storage_key,
    messageCount: Number(r.message_count || 0),
    createdAt: r.created_at,
  }));
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderEvidenceHtml(envelope) {
  const { bundle, bundleSha256, signature, signingKeyId } = envelope;
  const rows = bundle.messages
    .map(
      (m) => `<tr>
<td>${escapeHtml(m.seq)}</td>
<td>${escapeHtml(m.timestampUtc)}</td>
<td>${escapeHtml(m.attribution.senderHandle || m.attribution.senderId || 'system')}</td>
<td>${escapeHtml(m.body ?? (m.attachment ? `[${m.attachment.name}]` : `[${m.type}]`))}</td>
<td><code>${escapeHtml((m.messageHash || '').slice(0, 16))}…</code></td>
</tr>`,
    )
    .join('\n');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Evidence Bundle ${escapeHtml(bundle.caseReference)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:960px;margin:24px auto;padding:0 16px;color:#111}
table{width:100%;border-collapse:collapse;margin-top:16px}th,td{border:1px solid #d1d5db;padding:8px;font-size:13px;text-align:left}
.meta{background:#f3f4f6;padding:12px;border-radius:8px;font-size:13px;word-break:break-all}</style></head>
<body><h1>Chain of Custody Evidence Report</h1>
<div class="meta"><strong>Case:</strong> ${escapeHtml(bundle.caseReference)}<br>
<strong>Export ID:</strong> ${escapeHtml(bundle.exportId)} | <strong>Exported:</strong> ${escapeHtml(bundle.exportedAtUtc)}<br>
<strong>Requested By (super_admin):</strong> ${escapeHtml(bundle.dualControl.requestedBySuperAdminId)}<br>
<strong>Approved By (master_admin):</strong> ${escapeHtml(bundle.dualControl.approvedByMasterAdminId)}<br>
<strong>Integrity Intact:</strong> ${escapeHtml(bundle.integrity.intact)}<br>
<strong>SHA-256:</strong> <code>${escapeHtml(bundleSha256)}</code><br>
<strong>Ed25519 Signature (${escapeHtml(signingKeyId)}):</strong> <code>${escapeHtml(signature)}</code></div>
<table><thead><tr><th>Seq</th><th>UTC Timestamp</th><th>Sender Handle</th><th>Content</th><th>Message Hash</th></tr></thead>
<tbody>${rows}</tbody></table></body></html>`;
}
