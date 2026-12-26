import { all, get, run } from '../../db/index.js';
import { audit } from '../../lib/audit.js';
import { randomToken, sha256 } from '../../lib/crypto.js';
import { conflict, notFound } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { bus, EVENTS } from '../../realtime/bus.js';
import * as messages from '../messages/service.js';

export async function createBot(providerId, input, actor = {}) {
  const provider = await get('SELECT * FROM providers WHERE id = ?', [providerId]);
  if (!provider) throw notFound('Provider not found');

  const existing = await get('SELECT id FROM users WHERE provider_id = ? AND username_lower = ?', [providerId, input.username]);
  if (existing) throw conflict('A user or bot with that username already exists for this provider');

  const botId = newId();
  const now = Date.now();
  const botKey = `bot_${randomToken(24)}`;
  const globalHandle = `${input.username}@${provider.domain}`;

  await run(
    `INSERT INTO users (
       id, provider_id, username, username_lower, global_handle, user_type,
       display_name, about, password_hash, role, created_at, updated_at, last_seen_at
     ) VALUES (?, ?, ?, ?, ?, 'bot', ?, ?, NULL, 'user', ?, ?, ?)`,
    [botId, providerId, input.username, input.username, globalHandle, input.displayName, input.description || '', now, now, now],
  );

  await run(
    `INSERT INTO bot_configs (user_id, provider_id, webhook_url, api_key_hash, streaming, description, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [botId, providerId, input.webhookUrl ?? null, sha256(botKey), input.streaming === false ? 0 : 1, input.description || '', now, now],
  );

  await audit('bot.created', { userId: actor.userId, providerId, req: actor.req, meta: { botId, handle: globalHandle } });

  return {
    bot: {
      id: botId,
      providerId,
      username: input.username,
      globalHandle,
      displayName: input.displayName,
      userType: 'bot',
      streaming: input.streaming !== false,
      webhookUrl: input.webhookUrl ?? null,
    },
    apiKey: botKey,
  };
}

export async function listBots(providerId) {
  const rows = await all(
    `SELECT u.id, u.provider_id, u.username, u.global_handle, u.display_name, u.is_disabled,
            b.webhook_url, b.streaming, b.description, b.created_at
     FROM bot_configs b JOIN users u ON u.id = b.user_id
     WHERE b.provider_id = ?
     ORDER BY b.created_at DESC`,
    [providerId],
  );
  return rows.map((r) => ({
    id: r.id,
    providerId: r.provider_id,
    username: r.username,
    globalHandle: r.global_handle,
    displayName: r.display_name,
    disabled: Boolean(r.is_disabled),
    webhookUrl: r.webhook_url,
    streaming: Boolean(r.streaming),
    description: r.description,
    createdAt: r.created_at,
  }));
}

/**
 * Push a streaming chunk for an AI/bot message so UIs can display live typing
 * tokens before the final message update persists the completed text.
 */
export async function emitBotStreamChunk(botUserId, { chatId, messageId, delta, done = false }) {
  const memberRows = await all('SELECT user_id FROM chat_members WHERE chat_id = ?', [chatId]);
  bus.emit(EVENTS.MESSAGE_STREAM, {
    chatId,
    messageId,
    senderId: botUserId,
    memberIds: memberRows.map((m) => m.user_id),
    delta,
    done: Boolean(done),
    at: Date.now(),
  });
  if (done && delta !== undefined) {
    return messages.editMessage(botUserId, messageId, delta, { streamStatus: 'complete' });
  }
  return { chatId, messageId, done: Boolean(done) };
}
