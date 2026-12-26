import { all, get, run } from '../../db/index.js';
import { decryptText } from '../../lib/crypto.js';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors.js';
import { verifyPassword } from '../../lib/password.js';
import { audit } from '../../lib/audit.js';
import { toUserDTO } from '../../lib/dto.js';
import { isOnline } from '../../lib/presence.js';
import { getStorage } from '../../lib/storage/index.js';

const PUBLIC_COLUMNS =
  'id, provider_id, username, global_handle, user_type, display_name, about, avatar_attachment_id, last_seen_at, created_at, role';

export async function searchUsers(query, selfId, limit = 10, { scope = 'global', providerId = null } = {}) {
  const needle = `%${String(query || '').toLowerCase()}%`;
  const exact = String(query || '').toLowerCase();
  const scopeFilter = scope === 'provider' && providerId ? 'AND provider_id = ?' : '';
  const args = [selfId, needle, needle, needle, selfId];
  if (scopeFilter) args.push(providerId);
  args.push(exact, exact, limit);

  const rows = await all(
    `SELECT ${PUBLIC_COLUMNS} FROM users
     WHERE id != ? AND is_disabled = 0
       AND (LOWER(username) LIKE ? OR LOWER(display_name) LIKE ? OR LOWER(global_handle) LIKE ?)
       AND id NOT IN (SELECT blocked_id FROM blocks WHERE blocker_id = ?)
       ${scopeFilter}
     ORDER BY CASE WHEN LOWER(global_handle) = ? OR LOWER(username) = ? THEN 0 ELSE 1 END, global_handle
     LIMIT ?`,
    args,
  );
  return rows.map((r) => toUserDTO(r, { viewerId: selfId }));
}

const USER_ALIAS_COLUMNS =
  'u.id, u.provider_id, u.username, u.global_handle, u.user_type, u.display_name, u.about, u.avatar_attachment_id, u.last_seen_at, u.created_at, u.role';

/**
 * Blinded cross-app contact discovery (global handle resolution + privacy-preserving
 * SHA-256 phone/email hash lookup). Never dumps another provider's user directory.
 */
export async function lookupUsers({ handles = [], phoneHashes = [], emailHashes = [] }, viewerId) {
  const results = new Map();

  if (handles.length) {
    const clean = handles.map((h) => h.replace(/^@/, '').toLowerCase());
    const ph = clean.map(() => '?').join(',');
    const rows = await all(
      `SELECT ${USER_ALIAS_COLUMNS} FROM users u
       JOIN providers p ON p.id = u.provider_id
       WHERE u.is_disabled = 0 AND p.status = 'active' AND u.global_handle IN (${ph})`,
      clean,
    );
    for (const r of rows) results.set(r.id, toUserDTO(r, { viewerId }));
  }

  if (phoneHashes.length) {
    const clean = phoneHashes.map((h) => h.toLowerCase());
    const ph = clean.map(() => '?').join(',');
    const rows = await all(
      `SELECT ${USER_ALIAS_COLUMNS} FROM users u
       JOIN providers p ON p.id = u.provider_id
       WHERE u.is_disabled = 0 AND p.status = 'active' AND p.cross_provider_enabled = 1 AND u.phone_hash IN (${ph})`,
      clean,
    );
    for (const r of rows) results.set(r.id, toUserDTO(r, { viewerId }));
  }

  if (emailHashes.length) {
    const clean = emailHashes.map((h) => h.toLowerCase());
    const ph = clean.map(() => '?').join(',');
    const rows = await all(
      `SELECT ${USER_ALIAS_COLUMNS} FROM users u
       JOIN providers p ON p.id = u.provider_id
       WHERE u.is_disabled = 0 AND p.status = 'active' AND p.cross_provider_enabled = 1 AND u.email_hash IN (${ph})`,
      clean,
    );
    for (const r of rows) results.set(r.id, toUserDTO(r, { viewerId }));
  }

  return [...results.values()];
}

export async function getPublicUser(id, viewerId = null) {
  const row = await get(`SELECT ${PUBLIC_COLUMNS} FROM users WHERE id = ? AND is_disabled = 0`, [id]);
  if (!row) throw notFound('User not found');
  return toUserDTO(row, { viewerId });
}

export async function getUserByHandle(handle) {
  const clean = String(handle || '').replace(/^@/, '').trim().toLowerCase();
  return get(`SELECT ${PUBLIC_COLUMNS} FROM users WHERE global_handle = ? AND is_disabled = 0`, [clean]);
}

export async function updateProfile(userId, { displayName, about, locale, phoneHash }) {
  const fields = [];
  const args = [];
  if (displayName !== undefined) {
    fields.push('display_name = ?');
    args.push(displayName);
  }
  if (about !== undefined) {
    fields.push('about = ?');
    args.push(about ?? '');
  }
  if (locale !== undefined) {
    fields.push('locale = ?');
    args.push(locale);
  }
  if (phoneHash !== undefined) {
    fields.push('phone_hash = ?');
    args.push(phoneHash ? phoneHash.toLowerCase() : null);
  }
  if (!fields.length) throw badRequest('Nothing to update');
  fields.push('updated_at = ?');
  args.push(Date.now(), userId);
  await run(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`, args);
  const row = await get('SELECT * FROM users WHERE id = ?', [userId]);
  return toUserDTO(row, { self: true, viewerId: userId });
}

export async function setAvatar(userId, attachmentId) {
  const attachment = await get('SELECT id FROM attachments WHERE id = ? AND owner_id = ?', [attachmentId, userId]);
  if (!attachment) throw notFound('Upload not found');
  await run('UPDATE users SET avatar_attachment_id = ?, updated_at = ? WHERE id = ?', [attachmentId, Date.now(), userId]);
  const row = await get('SELECT * FROM users WHERE id = ?', [userId]);
  return toUserDTO(row, { self: true, viewerId: userId });
}

export async function blockUser(userId, targetId, req) {
  if (userId === targetId) throw badRequest('You cannot block yourself');
  const target = await get('SELECT id FROM users WHERE id = ?', [targetId]);
  if (!target) throw notFound('User not found');
  const existing = await get('SELECT 1 AS x FROM blocks WHERE blocker_id = ? AND blocked_id = ?', [userId, targetId]);
  if (existing) throw conflict('User already blocked');
  await run('INSERT INTO blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)', [userId, targetId, Date.now()]);
  await audit('user.blocked', { userId, req, meta: { targetId } });
}

export async function unblockUser(userId, targetId) {
  await run('DELETE FROM blocks WHERE blocker_id = ? AND blocked_id = ?', [userId, targetId]);
}

export async function listBlocked(userId) {
  const rows = await all(
    `SELECT u.id, u.provider_id, u.username, u.global_handle, u.user_type, u.display_name, u.about, u.avatar_attachment_id, u.last_seen_at, b.created_at
     FROM blocks b JOIN users u ON u.id = b.blocked_id
     WHERE b.blocker_id = ? ORDER BY b.created_at DESC`,
    [userId],
  );
  return rows.map((r) => ({ ...toUserDTO(r, { viewerId: userId }), blockedAt: r.created_at }));
}

export async function isBlockedBetween(a, b) {
  const row = await get(
    'SELECT 1 AS x FROM blocks WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?) LIMIT 1',
    [a, b, b, a],
  );
  return Boolean(row);
}

export function presenceOf(userId) {
  return { online: isOnline(userId) };
}

/* ------------------------- data portability & erasure ------------------------- */

function safeBody(payload) {
  if (!payload) return null;
  try {
    return decryptText(payload);
  } catch {
    return null;
  }
}

export async function exportUserData(userId) {
  const user = await get('SELECT * FROM users WHERE id = ?', [userId]);
  if (!user) throw notFound('User not found');

  const memberships = await all(
    `SELECT cm.chat_id, cm.role, cm.joined_at, c.type, c.title, c.is_cross_provider
     FROM chat_members cm JOIN chats c ON c.id = cm.chat_id
     WHERE cm.user_id = ? ORDER BY cm.joined_at`,
    [userId],
  );

  const chats = [];
  for (const membership of memberships) {
    const rows = await all(
      `SELECT m.id, m.seq, m.sender_id, m.type, m.content_type, m.body, m.message_hash, m.created_at, m.edited_at, m.deleted_at,
              u.username AS sender_username, u.global_handle AS sender_handle
       FROM messages m LEFT JOIN users u ON u.id = m.sender_id
       WHERE m.chat_id = ? ORDER BY m.seq`,
      [membership.chat_id],
    );
    const members = await all(
      'SELECT u.username, u.global_handle, u.display_name FROM chat_members cm JOIN users u ON u.id = cm.user_id WHERE cm.chat_id = ?',
      [membership.chat_id],
    );
    chats.push({
      id: membership.chat_id,
      type: membership.type,
      title: membership.title,
      isCrossProvider: Boolean(membership.is_cross_provider),
      myRole: membership.role,
      joinedAt: membership.joined_at,
      members: members.map((m) => ({ username: m.username, globalHandle: m.global_handle, displayName: m.display_name })),
      messages: rows.map((m) => ({
        id: m.id,
        seq: Number(m.seq),
        sender: m.sender_username ?? null,
        senderHandle: m.sender_handle ?? null,
        type: m.type,
        contentType: m.content_type,
        body: m.deleted_at ? null : safeBody(m.body),
        messageHash: m.message_hash,
        createdAt: m.created_at,
        editedAt: m.edited_at,
        deletedAt: m.deleted_at,
      })),
    });
  }

  const attachments = await all(
    'SELECT id, original_name, mime, size, sha256, created_at FROM attachments WHERE owner_id = ?',
    [userId],
  );

  return {
    exportedAt: new Date().toISOString(),
    profile: {
      id: user.id,
      providerId: user.provider_id,
      username: user.username,
      globalHandle: user.global_handle,
      displayName: user.display_name,
      about: user.about,
      locale: user.locale,
      createdAt: user.created_at,
      lastSeenAt: user.last_seen_at,
    },
    chats,
    attachments: attachments.map((a) => ({
      id: a.id,
      name: a.original_name,
      mime: a.mime,
      size: Number(a.size),
      sha256: a.sha256,
      createdAt: a.created_at,
    })),
  };
}

/**
 * Right to erasure. Removes profile, sessions, memberships, and uploaded files.
 * Messages stay intact with `sender_id = NULL` so conversation `seq` and
 * Chain of Custody hash chains remain unbroken for remaining participants.
 */
export async function deleteAccount(userId, password, req) {
  const user = await get('SELECT provider_id, password_hash FROM users WHERE id = ?', [userId]);
  if (!user) throw notFound('User not found');
  if (user.password_hash) {
    const ok = password ? await verifyPassword(password, user.password_hash) : false;
    if (!ok) throw new AppError(401, 'bad_password', 'That password is not correct');
  }

  const storage = getStorage();
  const files = await all('SELECT storage_key FROM attachments WHERE owner_id = ?', [userId]);
  await run('DELETE FROM attachments WHERE owner_id = ?', [userId]);
  for (const file of files) {
    await storage.deleteObject(file.storage_key);
  }

  await run('DELETE FROM users WHERE id = ?', [userId]);
  await run('DELETE FROM chats WHERE id NOT IN (SELECT chat_id FROM chat_members)');

  await audit('account.deleted', { userId, providerId: user.provider_id, req, meta: { files: files.length } });
  return { deleted: true };
}
