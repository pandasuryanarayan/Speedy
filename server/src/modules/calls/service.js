import crypto from 'node:crypto';
import config from '../../config.js';
import { all, get, run } from '../../db/index.js';
import { forbidden, notFound } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { assertMember } from '../chats/service.js';

/** Generate short-lived coturn-compatible HMAC TURN credentials alongside STUN. */
export function getIceServers(userId) {
  const servers = config.rtc.stunUrls.map((url) => ({ urls: url }));
  if (config.rtc.turnUrls.length && config.rtc.turnSecret) {
    const expiry = Math.floor(Date.now() / 1000) + config.rtc.turnTtlSeconds;
    const username = `${expiry}:${userId}`;
    const credential = crypto.createHmac('sha1', config.rtc.turnSecret).update(username).digest('base64');
    servers.push({ urls: config.rtc.turnUrls, username, credential });
  }
  return { iceServers: servers, ttlSeconds: config.rtc.turnTtlSeconds };
}

export async function startCall(userId, { chatId, callType = 'audio' }) {
  await assertMember(chatId, userId);
  const id = newId();
  const now = Date.now();
  await run(
    'INSERT INTO call_sessions (id, chat_id, initiator_id, call_type, status, started_at) VALUES (?, ?, ?, ?, ?, ?)',
    [id, chatId, userId, callType, 'ringing', now],
  );
  return { id, chatId, initiatorId: userId, callType, status: 'ringing', startedAt: now };
}

export async function updateCallStatus(userId, callId, status) {
  const call = await get('SELECT * FROM call_sessions WHERE id = ?', [callId]);
  if (!call) throw notFound('Call session not found');
  await assertMember(call.chat_id, userId);
  if (!['active', 'ended', 'missed'].includes(status)) throw forbidden('Invalid call state');
  const endedAt = status === 'ended' || status === 'missed' ? Date.now() : null;
  await run('UPDATE call_sessions SET status = ?, ended_at = COALESCE(?, ended_at) WHERE id = ?', [status, endedAt, callId]);
  return { id: callId, chatId: call.chat_id, status, endedAt };
}

export async function listCallHistory(userId, chatId, limit = 20) {
  await assertMember(chatId, userId);
  return all(
    'SELECT id, chat_id, initiator_id, call_type, status, started_at, ended_at FROM call_sessions WHERE chat_id = ? ORDER BY started_at DESC LIMIT ?',
    [chatId, Math.min(limit, 50)],
  );
}
