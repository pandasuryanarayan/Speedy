import { all, get, run, tx } from '../../db/index.js';
import { audit } from '../../lib/audit.js';
import { decryptText } from '../../lib/crypto.js';
import { badRequest, forbidden, notFound } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { totalConnections, providerConnectionCount } from '../../lib/presence.js';
import { normalizePlatformRole } from '../../lib/rbac.js';
import { bus, EVENTS } from '../../realtime/bus.js';

export async function createReport(userId, { messageId, reason, details }) {
  const message = await get('SELECT * FROM messages WHERE id = ?', [messageId]);
  if (!message) throw notFound('Message not found');
  const member = await get('SELECT 1 AS x FROM chat_members WHERE chat_id = ? AND user_id = ?', [message.chat_id, userId]);
  if (!member) throw forbidden('You can only report messages you can see');

  const chat = await get('SELECT is_cross_provider FROM chats WHERE id = ?', [message.chat_id]);
  const reporter = await get('SELECT provider_id FROM users WHERE id = ?', [userId]);

  const id = newId();
  await run(
    `INSERT INTO reports (id, reporter_id, provider_id, cross_provider, chat_id, message_id, reason, details, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
    [
      id,
      userId,
      reporter?.provider_id ?? null,
      chat?.is_cross_provider ? 1 : 0,
      message.chat_id,
      messageId,
      String(reason).slice(0, 64),
      (details || '').slice(0, 1000),
      Date.now(),
    ],
  );
  await audit('moderation.reported', { userId, providerId: reporter?.provider_id ?? null, meta: { messageId, reason, crossProvider: Boolean(chat?.is_cross_provider) } });
  return { id, status: 'open' };
}

export async function listReports({ status = 'open', providerId = null, limit = 50 } = {}) {
  const params = [status, status];
  let providerClause = '';
  if (providerId) {
    providerClause = 'AND r.provider_id = ?';
    params.push(providerId);
  }
  params.push(limit);

  const rows = await all(
    `SELECT r.*, u.username AS reporter, u.global_handle AS reporter_handle,
            m.body AS message_body, m.type AS message_type, m.deleted_at
     FROM reports r
     LEFT JOIN users u ON u.id = r.reporter_id
     LEFT JOIN messages m ON m.id = r.message_id
     WHERE (? = 'all' OR r.status = ?) ${providerClause}
     ORDER BY r.created_at DESC LIMIT ?`,
    params,
  );

  return rows.map((r) => {
    let body = null;
    try {
      body = r.message_body ? decryptText(r.message_body) : null;
    } catch {
      body = null;
    }
    return {
      id: r.id,
      providerId: r.provider_id,
      crossProvider: Boolean(r.cross_provider),
      status: r.status,
      reason: r.reason,
      details: r.details,
      reporter: r.reporter_handle || r.reporter,
      chatId: r.chat_id,
      messageId: r.message_id,
      messagePreview: r.deleted_at ? 'Message deleted' : (body || '').slice(0, 300),
      messageType: r.message_type,
      createdAt: r.created_at,
      resolvedAt: r.resolved_at,
      resolution: r.resolution,
    };
  });
}

export async function resolveReport(adminId, reportId, { action }, { providerScope = null } = {}) {
  const report = await get('SELECT * FROM reports WHERE id = ?', [reportId]);
  if (!report) throw notFound('Report not found');
  if (providerScope && report.provider_id !== providerScope) {
    throw forbidden('Cannot resolve reports belonging to another provider');
  }
  if (report.status !== 'open') throw badRequest('That report is already closed');

  const now = Date.now();
  let resolution = 'dismissed';

  if (action === 'remove-message') {
    if (report.message_id) {
      const msg = await get('SELECT * FROM messages WHERE id = ?', [report.message_id]);
      if (msg && !msg.deleted_at) {
        const verRow = await get('SELECT COALESCE(MAX(version), 0) AS v FROM message_history WHERE message_id = ?', [msg.id]);
        await tx(async (t) => {
          await t.execute({
            sql: `INSERT INTO message_history
                    (id, message_id, chat_id, seq, version, previous_body, previous_metadata, previous_hash, edited_by, edited_at, change_type)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'moderation_remove')`,
            args: [newId(), msg.id, msg.chat_id, msg.seq, Number(verRow?.v ?? 0) + 1, msg.body, msg.metadata ?? null, msg.message_hash ?? null, adminId, now],
          });
          await t.execute({
            sql: 'UPDATE messages SET deleted_at = ?, body = NULL, attachment_id = NULL WHERE id = ?',
            args: [now, msg.id],
          });
        });
      }
    }
    resolution = 'message_removed';
  } else if (action === 'disable-user') {
    const message = report.message_id ? await get('SELECT sender_id FROM messages WHERE id = ?', [report.message_id]) : null;
    if (!message?.sender_id) throw badRequest('That message has no author to disable');
    const targetUser = await get('SELECT provider_id FROM users WHERE id = ?', [message.sender_id]);
    if (providerScope && targetUser?.provider_id !== providerScope) {
      throw forbidden('Cannot disable a user belonging to another provider');
    }
    await run('UPDATE users SET is_disabled = 1 WHERE id = ?', [message.sender_id]);
    await run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', [now, message.sender_id]);
    bus.emit(EVENTS.USER_DISCONNECTED, { userId: message.sender_id });
    resolution = 'user_disabled';
  }

  await run('UPDATE reports SET status = ?, resolution = ?, resolved_by = ?, resolved_at = ? WHERE id = ?', [
    action === 'dismiss' ? 'dismissed' : 'resolved',
    resolution,
    adminId,
    now,
    reportId,
  ]);
  await audit(`moderation.${resolution}`, { userId: adminId, providerId: report.provider_id, meta: { reportId, messageId: report.message_id } });
  return { id: reportId, resolution };
}

export async function overview() {
  const [open, resolved, providers, users, chats, messages, pendingLegal] = await Promise.all([
    get("SELECT COUNT(*) AS c FROM reports WHERE status = 'open'"),
    get("SELECT COUNT(*) AS c FROM reports WHERE status != 'open'"),
    get('SELECT COUNT(*) AS c FROM providers'),
    get('SELECT COUNT(*) AS c FROM users'),
    get('SELECT COUNT(*) AS c FROM chats'),
    get('SELECT COUNT(*) AS c FROM messages WHERE deleted_at IS NULL'),
    get("SELECT COUNT(*) AS c FROM legal_access_requests WHERE status = 'pending'"),
  ]);
  return {
    openReports: Number(open.c),
    resolvedReports: Number(resolved.c),
    providers: Number(providers.c),
    users: Number(users.c),
    chats: Number(chats.c),
    messages: Number(messages.c),
    pendingLegalRequests: Number(pendingLegal.c),
    liveConnections: totalConnections(),
  };
}

export async function listUsers(query = '', limit = 50, { providerId = null } = {}) {
  const needle = `%${String(query).toLowerCase()}%`;
  const params = [needle, needle, needle, needle];
  let scope = '';
  if (providerId) {
    scope = 'AND provider_id = ?';
    params.push(providerId);
  }
  params.push(limit);

  const rows = await all(
    `SELECT id, provider_id, username, global_handle, user_type, display_name, email, role, is_disabled, created_at, last_seen_at
     FROM users
     WHERE (LOWER(username) LIKE ? OR LOWER(display_name) LIKE ? OR LOWER(global_handle) LIKE ? OR LOWER(COALESCE(email, '')) LIKE ?)
       ${scope}
     ORDER BY created_at DESC LIMIT ?`,
    params,
  );
  return rows.map((u) => ({
    id: u.id,
    providerId: u.provider_id,
    username: u.username,
    globalHandle: u.global_handle,
    userType: u.user_type,
    displayName: u.display_name,
    email: u.email,
    role: normalizePlatformRole(u.role),
    disabled: Boolean(u.is_disabled),
    createdAt: u.created_at,
    lastSeenAt: u.last_seen_at,
  }));
}

export async function setUserDisabled(adminId, userId, disabled, { providerScope = null } = {}) {
  const user = await get('SELECT id, role, provider_id FROM users WHERE id = ?', [userId]);
  if (!user) throw notFound('User not found');
  if (providerScope && user.provider_id !== providerScope) {
    throw forbidden('Cannot manage users belonging to another provider');
  }
  const role = normalizePlatformRole(user.role);
  if (['super_admin', 'master_admin'].includes(role) && disabled) {
    throw forbidden('Disable another platform administrator from the database, not the API');
  }
  await run('UPDATE users SET is_disabled = ? WHERE id = ?', [disabled ? 1 : 0, userId]);
  if (disabled) {
    await run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', [Date.now(), userId]);
    bus.emit(EVENTS.USER_DISCONNECTED, { userId });
  }
  await audit(disabled ? 'admin.user_disabled' : 'admin.user_enabled', {
    userId: adminId,
    providerId: user.provider_id,
    meta: { target: userId },
  });
  return { id: userId, disabled: Boolean(disabled) };
}

export async function setUserRole(actor, userId, role) {
  const user = await get('SELECT id, role, provider_id FROM users WHERE id = ?', [userId]);
  if (!user) throw notFound('User not found');
  await run('UPDATE users SET role = ?, updated_at = ? WHERE id = ?', [role, Date.now(), userId]);
  await audit('admin.user_role_changed', {
    userId: actor.id,
    actorRole: actor.role,
    providerId: user.provider_id,
    meta: { target: userId, from: user.role, to: role },
  });
  return { id: userId, role };
}

export async function setChatFrozen(adminId, chatId, frozen) {
  const chat = await get('SELECT id FROM chats WHERE id = ?', [chatId]);
  if (!chat) throw notFound('Chat not found');
  const now = Date.now();
  await run('UPDATE chats SET frozen_at = ?, frozen_by = ?, updated_at = ? WHERE id = ?', [
    frozen ? now : null,
    frozen ? adminId : null,
    now,
    chatId,
  ]);
  bus.emit(EVENTS.CHAT_FROZEN, { chatId, frozen: Boolean(frozen) });
  await audit(frozen ? 'admin.chat_frozen' : 'admin.chat_unfrozen', { userId: adminId, meta: { chatId } });
  return { chatId, frozen: Boolean(frozen) };
}

export async function forceDisconnectUser(adminId, userId) {
  await run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', [Date.now(), userId]);
  bus.emit(EVENTS.USER_DISCONNECTED, { userId });
  await audit('admin.user_disconnected', { userId: adminId, meta: { target: userId } });
  return { userId, disconnected: true };
}

export async function forceDisconnectProvider(adminId, providerId) {
  const liveBefore = providerConnectionCount(providerId);
  bus.emit(EVENTS.PROVIDER_SUSPENDED, { providerId });
  await audit('admin.provider_disconnected', { userId: adminId, providerId, meta: { liveBefore } });
  return { providerId, disconnected: true, liveConnectionsBefore: liveBefore };
}

export async function listAuditLogs({ providerId = null, action = null, limit = 100 } = {}) {
  const where = [];
  const args = [];
  if (providerId) {
    where.push('provider_id = ?');
    args.push(providerId);
  }
  if (action) {
    where.push('action = ?');
    args.push(action);
  }
  args.push(Math.min(limit, 500));
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return all(`SELECT * FROM audit_log ${clause} ORDER BY created_at DESC LIMIT ?`, args);
}
