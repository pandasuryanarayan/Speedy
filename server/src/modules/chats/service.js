import { all, get, insertIgnore, run, tx } from '../../db/index.js';
import { audit } from '../../lib/audit.js';
import { decryptText } from '../../lib/crypto.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { attachmentUrl, toUserDTO } from '../../lib/dto.js';
import { hashPassword, verifyPassword } from '../../lib/password.js';
import { signChatUnlock, verifyChatUnlock } from '../../lib/signed.js';
import { CHAT_ROLES } from '../../lib/rbac.js';
import { bus, EVENTS } from '../../realtime/bus.js';
import { isBlockedBetween } from '../users/service.js';
import config from '../../config.js';

const USER_COLS = 'u.id, u.provider_id, u.username, u.global_handle, u.user_type, u.display_name, u.about, u.avatar_attachment_id, u.last_seen_at, u.role';

export async function getChat(chatId) {
  const chat = await get('SELECT * FROM chats WHERE id = ?', [chatId]);
  if (!chat) throw notFound('Chat not found');
  return chat;
}

export async function assertMember(chatId, userId) {
  const member = await get('SELECT * FROM chat_members WHERE chat_id = ? AND user_id = ?', [chatId, userId]);
  if (!member) throw forbidden('You are not a member of this chat');
  return member;
}

export async function memberIds(chatId) {
  const rows = await all('SELECT user_id FROM chat_members WHERE chat_id = ?', [chatId]);
  return rows.map((r) => r.user_id);
}

export async function memberCount(chatId) {
  const row = await get('SELECT COUNT(*) AS c FROM chat_members WHERE chat_id = ?', [chatId]);
  return Number(row?.c ?? 0);
}

export async function directPeer(chatId, userId) {
  const row = await get(
    `SELECT ${USER_COLS} FROM chat_members cm JOIN users u ON u.id = cm.user_id
     WHERE cm.chat_id = ? AND cm.user_id != ? LIMIT 1`,
    [chatId, userId],
  );
  return row ? toUserDTO(row, { viewerId: userId }) : null;
}

function previewOf(chatRow) {
  if (!chatRow?.last_id) return '';
  if (chatRow.last_deleted) return 'This message was deleted';
  if (chatRow.last_type === 'image') return 'Photo';
  if (chatRow.last_type === 'file') return 'Attachment';
  if (chatRow.last_type === 'system') return chatRow.last_seq === 1 ? 'Created' : 'System message';
  if (chatRow.last_type === 'poll') return 'Poll';
  if (chatRow.last_type === 'payment') return 'Payment card';
  if (chatRow.last_type === 'location') return 'Location';
  if (chatRow.last_type === 'card') return 'Card';
  try {
    return (decryptText(chatRow.last_body) || '').slice(0, 120);
  } catch {
    return '';
  }
}

export async function listChats(userId) {
  const chats = await all(
    `SELECT c.id, c.type, c.title, c.description, c.avatar_attachment_id, c.seq,
            c.is_cross_provider, c.consent_status, c.requested_by, c.retention_days, c.frozen_at,
            c.created_at, c.updated_at,
            cm.role, cm.last_read_seq, cm.last_read_at, cm.muted, cm.pinned, cm.locked,
            lm.id AS last_id, lm.seq AS last_seq, lm.type AS last_type, lm.body AS last_body,
            lm.created_at AS last_at, lm.sender_id AS last_sender, lm.deleted_at AS last_deleted,
            (SELECT COUNT(*) FROM messages m
              WHERE m.chat_id = c.id AND m.seq > cm.last_read_seq
                AND m.sender_id != ? AND m.deleted_at IS NULL
                AND m.id NOT IN (SELECT message_id FROM message_hides WHERE user_id = ?)) AS unread
     FROM chat_members cm
     JOIN chats c ON c.id = cm.chat_id
     LEFT JOIN messages lm ON lm.id = (
       SELECT id FROM messages WHERE chat_id = c.id
         AND id NOT IN (SELECT message_id FROM message_hides WHERE user_id = ?)
       ORDER BY seq DESC LIMIT 1)
     WHERE cm.user_id = ?
     ORDER BY cm.pinned DESC, COALESCE(lm.created_at, c.created_at) DESC`,
    [userId, userId, userId, userId],
  );

  if (!chats.length) return [];

  const ids = chats.map((c) => c.id);
  const placeholders = ids.map(() => '?').join(',');
  const members = await all(
    `SELECT cm.chat_id, ${USER_COLS} FROM chat_members cm JOIN users u ON u.id = cm.user_id
     WHERE cm.chat_id IN (${placeholders})`,
    ids,
  );

  const byChat = new Map();
  for (const m of members) {
    if (!byChat.has(m.chat_id)) byChat.set(m.chat_id, []);
    byChat.get(m.chat_id).push(toUserDTO(m, { viewerId: userId }));
  }

  const senderIds = [...new Set(chats.map((c) => c.last_sender).filter(Boolean))];
  const senders = senderIds.length
    ? await all(`SELECT id, display_name FROM users WHERE id IN (${senderIds.map(() => '?').join(',')})`, senderIds)
    : [];
  const senderName = new Map(senders.map((s) => [s.id, s.display_name]));

  return chats.map((c) => {
    const chatMembers = byChat.get(c.id) || [];
    const others = chatMembers.filter((m) => m.id !== userId);
    const peer = c.type === 'direct' ? others[0] ?? null : null;
    return {
      id: c.id,
      type: c.type,
      title: c.type === 'direct' ? peer?.displayName || 'Unknown' : c.title,
      description: c.description ?? null,
      avatarUrl: c.type === 'direct' ? peer?.avatarUrl ?? null : attachmentUrl(c.avatar_attachment_id, userId),
      peer,
      members: chatMembers,
      role: c.role,
      isCrossProvider: Boolean(c.is_cross_provider),
      consentStatus: c.consent_status || 'accepted',
      requestedBy: c.requested_by ?? null,
      retentionDays: c.retention_days ?? null,
      frozen: Boolean(c.frozen_at),
      frozenAt: c.frozen_at ?? null,
      muted: Boolean(c.muted),
      pinned: Boolean(c.pinned),
      locked: Boolean(c.locked),
      unread: Number(c.unread ?? 0),
      lastReadSeq: Number(c.last_read_seq ?? 0),
      createdAt: c.created_at,
      updatedAt: c.updated_at,
      lastMessage: c.locked
        ? null
        : c.last_id
        ? {
            id: c.last_id,
            seq: Number(c.last_seq),
            type: c.last_type,
            preview: previewOf(c),
            createdAt: c.last_at,
            senderId: c.last_sender,
            senderName: c.last_sender === userId ? 'You' : senderName.get(c.last_sender) || 'Unknown',
          }
        : null,
    };
  });
}

export async function getChatDetail(userId, chatId) {
  const chat = await getChat(chatId);
  const member = await assertMember(chatId, userId);
  const rows = await all(
    `SELECT cm.role, cm.joined_at, cm.last_read_seq, cm.muted, cm.pinned, cm.locked, ${USER_COLS}
     FROM chat_members cm JOIN users u ON u.id = cm.user_id
     WHERE cm.chat_id = ?
     ORDER BY CASE cm.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 WHEN 'member' THEN 2 ELSE 3 END, u.display_name`,
    [chatId],
  );
  const members = rows.map((r) => ({ ...toUserDTO(r, { viewerId: userId }), role: r.role, joinedAt: r.joined_at, muted: Boolean(r.muted) }));
  const peer = chat.type === 'direct' ? members.find((m) => m.id !== userId) ?? null : null;

  let blockedByMe = false;
  let blockedMe = false;
  if (peer) {
    const rowsBlocked = await all(
      `SELECT blocker_id FROM blocks
       WHERE (blocker_id = ? AND blocked_id = ?) OR (blocker_id = ? AND blocked_id = ?)`,
      [userId, peer.id, peer.id, userId],
    );
    blockedByMe = rowsBlocked.some((r) => r.blocker_id === userId);
    blockedMe = rowsBlocked.some((r) => r.blocker_id === peer.id);
  }

  return {
    id: chat.id,
    type: chat.type,
    title: chat.type === 'direct' ? peer?.displayName || 'Unknown' : chat.title,
    description: chat.description ?? null,
    avatarUrl: chat.type === 'direct' ? peer?.avatarUrl ?? null : attachmentUrl(chat.avatar_attachment_id, userId),
    peer,
    members,
    myRole: member.role,
    isCrossProvider: Boolean(chat.is_cross_provider),
    consentStatus: chat.consent_status || 'accepted',
    requestedBy: chat.requested_by ?? null,
    retentionDays: chat.retention_days ?? null,
    frozen: Boolean(chat.frozen_at),
    frozenAt: chat.frozen_at ?? null,
    seq: Number(chat.seq ?? 0),
    muted: Boolean(member.muted),
    pinned: Boolean(member.pinned),
    locked: Boolean(member.locked),
    blockedByMe,
    blockedMe,
    createdAt: chat.created_at,
  };
}

/**
 * Create or return a 1:1 conversation across same-app OR cross-app providers.
 * Cross-provider first contact enters `consent_status = 'pending'` so the
 * recipient can accept or reject message requests (spam protection).
 */
export async function createDirectChat(userId, targetOrHandle) {
  const me = await get('SELECT id, provider_id, user_type FROM users WHERE id = ? AND is_disabled = 0', [userId]);
  if (!me) throw notFound('User not found');
  if (me.user_type === 'bot') throw forbidden('Bots cannot initiate direct conversations');

  let other;
  if (typeof targetOrHandle === 'object') {
    if (targetOrHandle.handle) {
      const handle = String(targetOrHandle.handle).replace(/^@/, '').trim().toLowerCase();
      other = await get('SELECT id, provider_id, display_name FROM users WHERE global_handle = ? AND is_disabled = 0', [handle]);
    } else {
      other = await get('SELECT id, provider_id, display_name FROM users WHERE id = ? AND is_disabled = 0', [targetOrHandle.userId]);
    }
  } else {
    other = await get('SELECT id, provider_id, display_name FROM users WHERE id = ? AND is_disabled = 0', [targetOrHandle]);
  }

  if (!other) throw notFound('User not found');
  if (userId === other.id) throw badRequest('Pick someone else to chat with');
  if (await isBlockedBetween(userId, other.id)) throw forbidden('You cannot message this user');

  const isCrossProvider = me.provider_id !== other.provider_id;
  if (isCrossProvider) {
    const [pA, pB] = await Promise.all([
      get('SELECT cross_provider_enabled, status FROM providers WHERE id = ?', [me.provider_id]),
      get('SELECT cross_provider_enabled, status FROM providers WHERE id = ?', [other.provider_id]),
    ]);
    if (pA?.status !== 'active' || pB?.status !== 'active') throw forbidden('Provider is not active');
    if (!pA.cross_provider_enabled || !pB.cross_provider_enabled) {
      throw forbidden('Cross-provider messaging is disabled for one of these apps');
    }
  }

  const directKey = [userId, other.id].sort().join(':');
  const existing = await get('SELECT id FROM chats WHERE direct_key = ?', [directKey]);
  if (existing) return getChatDetail(userId, existing.id);

  const chatId = newId();
  const now = Date.now();
  const consentStatus = isCrossProvider ? 'pending' : 'accepted';

  await tx(async (t) => {
    await t.execute({
      sql: `INSERT INTO chats
              (id, type, direct_key, created_by, seq, is_cross_provider, consent_status, requested_by, created_at, updated_at)
            VALUES (?, 'direct', ?, ?, 0, ?, ?, ?, ?, ?)`,
      args: [chatId, directKey, userId, isCrossProvider ? 1 : 0, consentStatus, isCrossProvider ? userId : null, now, now],
    });
    await t.execute({
      sql: 'INSERT INTO chat_members (chat_id, user_id, provider_id, role, joined_at) VALUES (?, ?, ?, ?, ?)',
      args: [chatId, userId, me.provider_id, 'member', now],
    });
    await t.execute({
      sql: 'INSERT INTO chat_members (chat_id, user_id, provider_id, role, joined_at) VALUES (?, ?, ?, ?, ?)',
      args: [chatId, other.id, other.provider_id, 'member', now],
    });
  });

  const detail = await getChatDetail(userId, chatId);
  if (isCrossProvider) {
    bus.emit(EVENTS.CHAT_REQUEST, { chatId, fromUserId: userId, toUserId: other.id, memberIds: [userId, other.id] });
  }
  bus.emit(EVENTS.CHAT_NEW, { chatId, memberIds: [userId, other.id] });
  return detail;
}

export async function respondToMessageRequest(userId, chatId, accept) {
  const chat = await getChat(chatId);
  await assertMember(chatId, userId);
  if (chat.consent_status !== 'pending') {
    return { id: chatId, consentStatus: chat.consent_status };
  }
  if (chat.requested_by === userId) {
    throw forbidden('Only the recipient can accept or reject this message request');
  }
  const next = accept ? 'accepted' : 'rejected';
  await run('UPDATE chats SET consent_status = ?, updated_at = ? WHERE id = ?', [next, Date.now(), chatId]);
  const members = await memberIds(chatId);
  await audit(accept ? 'chat.request_accepted' : 'chat.request_rejected', { userId, meta: { chatId } });
  bus.emit(EVENTS.CHAT_UPDATED, { chatId, memberIds: members });
  return { id: chatId, consentStatus: next };
}

export async function createGroupChat(userId, { title, description, memberIds: requested }) {
  const me = await get('SELECT provider_id FROM users WHERE id = ?', [userId]);
  const unique = [...new Set(requested.filter((id) => id !== userId))];
  if (!unique.length) throw badRequest('Add at least one other member');
  if (unique.length + 1 > config.maxGroupMembers) throw badRequest('Group is too large');

  const placeholders = unique.map(() => '?').join(',');
  const found = await all(`SELECT id, provider_id FROM users WHERE id IN (${placeholders}) AND is_disabled = 0`, unique);
  if (found.length !== unique.length) throw badRequest('Some members could not be found');

  const providerSet = new Set([me.provider_id, ...found.map((u) => u.provider_id)]);
  const isCrossProvider = providerSet.size > 1;
  const chatId = newId();
  const now = Date.now();

  await tx(async (t) => {
    await t.execute({
      sql: `INSERT INTO chats
              (id, type, title, description, created_by, seq, is_cross_provider, consent_status, created_at, updated_at)
            VALUES (?, 'group', ?, ?, ?, 0, ?, 'accepted', ?, ?)`,
      args: [chatId, title, description ?? null, userId, isCrossProvider ? 1 : 0, now, now],
    });
    await t.execute({
      sql: 'INSERT INTO chat_members (chat_id, user_id, provider_id, role, joined_at) VALUES (?, ?, ?, ?, ?)',
      args: [chatId, userId, me.provider_id, 'owner', now],
    });
    for (const u of found) {
      await t.execute({
        sql: 'INSERT INTO chat_members (chat_id, user_id, provider_id, role, joined_at) VALUES (?, ?, ?, ?, ?)',
        args: [chatId, u.id, u.provider_id, 'member', now],
      });
    }
    await t.execute({
      sql: `INSERT INTO messages (id, chat_id, seq, sender_id, type, content_type, body, created_at)
            VALUES (?, ?, 1, NULL, 'system', 'system', NULL, ?)`,
      args: [newId(), chatId, now],
    });
    await t.execute({ sql: 'UPDATE chats SET seq = 1 WHERE id = ?', args: [chatId] });
  });

  await audit('chat.group_created', { userId, meta: { chatId, size: unique.length + 1, isCrossProvider } });
  const detail = await getChatDetail(userId, chatId);
  bus.emit(EVENTS.CHAT_NEW, { chatId, memberIds: [userId, ...unique] });
  return detail;
}

/** 1-to-many broadcast channel: only owner/admin can publish; subscribers read & react. */
export async function createChannel(userId, { title, description, subscriberIds = [] }) {
  const me = await get('SELECT provider_id FROM users WHERE id = ?', [userId]);
  const unique = [...new Set(subscriberIds.filter((id) => id !== userId))];
  const found = unique.length
    ? await all(
        `SELECT id, provider_id FROM users WHERE id IN (${unique.map(() => '?').join(',')}) AND is_disabled = 0`,
        unique,
      )
    : [];

  const providerSet = new Set([me.provider_id, ...found.map((u) => u.provider_id)]);
  const chatId = newId();
  const now = Date.now();

  await tx(async (t) => {
    await t.execute({
      sql: `INSERT INTO chats
              (id, type, title, description, created_by, seq, is_cross_provider, consent_status, created_at, updated_at)
            VALUES (?, 'channel', ?, ?, ?, 0, ?, 'accepted', ?, ?)`,
      args: [chatId, title, description ?? null, userId, providerSet.size > 1 ? 1 : 0, now, now],
    });
    await t.execute({
      sql: 'INSERT INTO chat_members (chat_id, user_id, provider_id, role, joined_at) VALUES (?, ?, ?, ?, ?)',
      args: [chatId, userId, me.provider_id, CHAT_ROLES.OWNER, now],
    });
    for (const u of found) {
      await t.execute({
        sql: 'INSERT INTO chat_members (chat_id, user_id, provider_id, role, joined_at) VALUES (?, ?, ?, ?, ?)',
        args: [chatId, u.id, u.provider_id, CHAT_ROLES.SUBSCRIBER, now],
      });
    }
  });

  await audit('chat.channel_created', { userId, meta: { chatId, subscribers: found.length } });
  const detail = await getChatDetail(userId, chatId);
  bus.emit(EVENTS.CHAT_NEW, { chatId, memberIds: [userId, ...found.map((u) => u.id)] });
  return detail;
}

async function requireAdmin(chatId, userId) {
  const member = await assertMember(chatId, userId);
  if (!['owner', 'admin'].includes(member.role)) throw forbidden('Only group admins can do that');
  return member;
}

export async function updateChat(userId, chatId, { title, description, retentionDays }) {
  const chat = await getChat(chatId);
  if (chat.type === 'direct' && retentionDays === undefined) throw badRequest('Only groups and channels can be renamed');
  if (chat.type !== 'direct') await requireAdmin(chatId, userId);
  else await assertMember(chatId, userId);

  const fields = [];
  const args = [];
  if (title !== undefined) {
    fields.push('title = ?');
    args.push(title);
  }
  if (description !== undefined) {
    fields.push('description = ?');
    args.push(description);
  }
  if (retentionDays !== undefined) {
    fields.push('retention_days = ?');
    args.push(retentionDays);
  }
  if (fields.length) {
    fields.push('updated_at = ?');
    args.push(Date.now(), chatId);
    await run(`UPDATE chats SET ${fields.join(', ')} WHERE id = ?`, args);
  }
  const members = await memberIds(chatId);
  bus.emit(EVENTS.CHAT_UPDATED, { chatId, memberIds: members });
  return getChatDetail(userId, chatId);
}

export async function addMembers(userId, chatId, requested, role = null) {
  const chat = await getChat(chatId);
  if (chat.type === 'direct') throw badRequest('Only groups and channels have members');
  await requireAdmin(chatId, userId);

  const current = await memberIds(chatId);
  const unique = [...new Set(requested)].filter((id) => !current.includes(id));
  if (!unique.length) throw conflict('Those people are already in the group');
  if (chat.type === 'group' && current.length + unique.length > config.maxGroupMembers) {
    throw badRequest('Group is too large');
  }

  const placeholders = unique.map(() => '?').join(',');
  const found = await all(`SELECT id, provider_id FROM users WHERE id IN (${placeholders}) AND is_disabled = 0`, unique);
  if (found.length !== unique.length) throw badRequest('Some members could not be found');

  const assignRole = role || (chat.type === 'channel' ? CHAT_ROLES.SUBSCRIBER : CHAT_ROLES.MEMBER);
  const now = Date.now();
  const ignoreSql = insertIgnore('chat_members', ['chat_id', 'user_id', 'provider_id', 'role', 'joined_at'], ['chat_id', 'user_id']);
  for (const u of found) {
    await run(ignoreSql, [chatId, u.id, u.provider_id, assignRole, now]);
  }
  // Recalculate cross-provider flag
  const distinctProviders = await all('SELECT DISTINCT provider_id FROM chat_members WHERE chat_id = ?', [chatId]);
  if (distinctProviders.length > 1) {
    await run('UPDATE chats SET is_cross_provider = 1 WHERE id = ?', [chatId]);
  }

  await audit('chat.members_added', { userId, meta: { chatId, count: unique.length } });
  bus.emit(EVENTS.CHAT_UPDATED, { chatId, memberIds: [...current, ...unique] });
  return getChatDetail(userId, chatId);
}

export async function removeMember(userId, chatId, targetId) {
  const chat = await getChat(chatId);
  if (chat.type === 'direct') throw badRequest('Only groups and channels have members');
  const me = await requireAdmin(chatId, userId);
  if (targetId === userId) return leaveChat(userId, chatId);

  const target = await get('SELECT role FROM chat_members WHERE chat_id = ? AND user_id = ?', [chatId, targetId]);
  if (!target) throw notFound('That person is not in this group');
  if (target.role === 'owner') throw forbidden('The group owner cannot be removed');

  await run('DELETE FROM chat_members WHERE chat_id = ? AND user_id = ?', [chatId, targetId]);
  await audit('chat.member_removed', { userId, meta: { chatId, targetId, by: me.role } });
  const members = await memberIds(chatId);
  bus.emit(EVENTS.CHAT_UPDATED, { chatId, memberIds: [...members, targetId] });
  return getChatDetail(userId, chatId);
}

export async function setRole(userId, chatId, targetId, role) {
  const chat = await getChat(chatId);
  if (chat.type === 'direct') throw badRequest('Only groups and channels have roles');
  const me = await assertMember(chatId, userId);
  if (me.role !== 'owner') throw forbidden('Only the group owner can change roles');
  if (!['admin', 'member', 'subscriber'].includes(role)) throw badRequest('Invalid role');

  const target = await get('SELECT role FROM chat_members WHERE chat_id = ? AND user_id = ?', [chatId, targetId]);
  if (!target) throw notFound('That person is not in this group');
  if (target.role === 'owner') throw forbidden('The owner role cannot be changed');

  await run('UPDATE chat_members SET role = ? WHERE chat_id = ? AND user_id = ?', [role, chatId, targetId]);
  const members = await memberIds(chatId);
  bus.emit(EVENTS.CHAT_UPDATED, { chatId, memberIds: members });
  return getChatDetail(userId, chatId);
}

export async function leaveChat(userId, chatId) {
  const chat = await getChat(chatId);
  const member = await assertMember(chatId, userId);

  if (chat.type === 'direct') {
    await run('DELETE FROM chat_members WHERE chat_id = ? AND user_id = ?', [chatId, userId]);
    const remaining = await memberCount(chatId);
    if (remaining === 0) await run('DELETE FROM chats WHERE id = ?', [chatId]);
    return { left: true, chatDeleted: remaining === 0 };
  }

  await run('DELETE FROM chat_members WHERE chat_id = ? AND user_id = ?', [chatId, userId]);
  if (member.role === 'owner') {
    const next = await get(
      "SELECT user_id FROM chat_members WHERE chat_id = ? ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, joined_at LIMIT 1",
      [chatId],
    );
    if (next) await run("UPDATE chat_members SET role = 'owner' WHERE chat_id = ? AND user_id = ?", [chatId, next.user_id]);
  }
  const members = await memberIds(chatId);
  if (!members.length) await run('DELETE FROM chats WHERE id = ?', [chatId]);
  else bus.emit(EVENTS.CHAT_UPDATED, { chatId, memberIds: [...members, userId] });
  return { left: true };
}

export async function setMuted(userId, chatId, muted) {
  await assertMember(chatId, userId);
  await run('UPDATE chat_members SET muted = ? WHERE chat_id = ? AND user_id = ?', [muted ? 1 : 0, chatId, userId]);
  return { muted: Boolean(muted) };
}

export async function setPinned(userId, chatId, pinned) {
  await assertMember(chatId, userId);
  await run('UPDATE chat_members SET pinned = ? WHERE chat_id = ? AND user_id = ?', [pinned ? 1 : 0, chatId, userId]);
  return { pinned: Boolean(pinned) };
}

export async function setLocked(userId, chatId, { locked, pin }) {
  await assertMember(chatId, userId);
  const user = await get('SELECT id, pin_hash FROM users WHERE id = ?', [userId]);

  if (locked) {
    if (!user.pin_hash) {
      if (!/^\d{4,6}$/.test(String(pin || ''))) {
        throw badRequest('Choose a 4 to 6 digit PIN for locked chats');
      }
      await run('UPDATE users SET pin_hash = ? WHERE id = ?', [await hashPassword(String(pin)), userId]);
    }
    await run('UPDATE chat_members SET locked = 1 WHERE chat_id = ? AND user_id = ?', [chatId, userId]);
    await audit('chat.locked', { userId, meta: { chatId } });
    return { locked: true };
  }

  if (!(await checkPin(user, pin))) throw new AppError(401, 'bad_pin', 'That PIN is not correct');
  await run('UPDATE chat_members SET locked = 0 WHERE chat_id = ? AND user_id = ?', [chatId, userId]);
  await audit('chat.unlocked_permanently', { userId, meta: { chatId } });
  return { locked: false };
}

async function checkPin(user, pin) {
  if (!user?.pin_hash || !pin) return false;
  return verifyPassword(String(pin), user.pin_hash);
}

export async function unlockChat(userId, chatId, { pin }) {
  const member = await assertMember(chatId, userId);
  if (!member.locked) return { unlockToken: null, alreadyOpen: true };

  const user = await get('SELECT id, pin_hash FROM users WHERE id = ?', [userId]);
  if (!(await checkPin(user, pin))) {
    await audit('chat.unlock_failed', { userId, meta: { chatId } });
    throw new AppError(401, 'bad_pin', 'That PIN is not correct');
  }

  await audit('chat.unlocked', { userId, meta: { chatId } });
  return { unlockToken: signChatUnlock(chatId, userId) };
}

export function assertUnlocked(member, chatId, userId, unlockToken) {
  if (!member.locked) return;
  if (verifyChatUnlock(chatId, userId, unlockToken)) return;
  throw new AppError(423, 'chat_locked', 'This chat is locked. Enter your PIN to open it.');
}
