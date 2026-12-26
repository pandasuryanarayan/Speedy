import { Server } from 'socket.io';
import config from '../config.js';
import logger from '../lib/logger.js';
import { all, get, run } from '../db/index.js';
import { isOnline, markOffline, markOnline, providerConnectionCount } from '../lib/presence.js';
import { pushToUsers } from '../lib/push.js';
import { verifyAccessToken } from '../lib/tokens.js';
import { AppError } from '../lib/errors.js';
import { parse, schemas } from '../lib/validate.js';
import { isOriginAllowed } from '../middleware/security.js';
import * as messages from '../modules/messages/service.js';
import { queueWebhookEvent } from '../modules/webhooks/service.js';
import { bus, EVENTS } from './bus.js';
import { onOutboxEvent } from './outbox.js';

const SOCKET_BUDGET = { points: 30, windowMs: 10_000 };
const TYPING_DEBOUNCE_MS = 3_000;

function takeToken(socket) {
  const now = Date.now();
  const bucket = socket.data.bucket;
  if (now - bucket.resetAt > SOCKET_BUDGET.windowMs) {
    bucket.resetAt = now;
    bucket.left = SOCKET_BUDGET.points;
  }
  if (bucket.left <= 0) return false;
  bucket.left -= 1;
  return true;
}

async function chatIdsFor(userId) {
  const rows = await all('SELECT chat_id FROM chat_members WHERE user_id = ?', [userId]);
  return rows.map((r) => r.chat_id);
}

async function broadcastPresence(io, userId, online) {
  const chatIds = await chatIdsFor(userId);
  for (const chatId of chatIds) {
    io.to(`chat:${chatId}`).emit('presence', { userId, online, lastSeenAt: online ? null : Date.now() });
  }
}

function attachRedisAdapter(io) {
  if (!config.redisUrl) return;
  void (async () => {
    try {
      const { createAdapter } = await import('@socket.io/redis-adapter');
      const { createClient } = await import('redis');
      const pub = createClient({ url: config.redisUrl });
      const sub = pub.duplicate();
      await Promise.all([pub.connect(), sub.connect()]);
      io.adapter(createAdapter(pub, sub));
      logger.info('socket.io redis adapter attached');
    } catch (err) {
      logger.error({ err }, 'redis adapter failed - staying single-instance');
    }
  })();
}

export function createRealtime(httpServer) {
  const io = new Server(httpServer, {
    path: '/socket.io',
    serveClient: true,
    maxHttpBufferSize: 256 * 1024,
    pingInterval: 25_000,
    pingTimeout: 20_000,
    cors: {
      origin: (origin, callback) => {
        isOriginAllowed(origin)
          .then((ok) => callback(null, ok))
          .catch(() => callback(null, false));
      },
      credentials: true,
      methods: ['GET', 'POST'],
    },
  });

  attachRedisAdapter(io);

  // Wire outbox relay to outbound provider webhooks (durable delivery after DB commit).
  const detachOutbox = onOutboxEvent(async ({ eventType, chatId, payload }) => {
    if (eventType === 'message.created' && Array.isArray(payload.memberIds)) {
      const recipients = await all(
        `SELECT DISTINCT provider_id FROM chat_members WHERE chat_id = ?`,
        [chatId],
      );
      for (const r of recipients) {
        await queueWebhookEvent(r.provider_id, eventType, {
          messageId: payload.messageId,
          chatId: payload.chatId,
          seq: payload.seq,
          senderId: payload.senderId,
          senderProviderId: payload.senderProviderId,
          isCrossProvider: payload.isCrossProvider,
          type: payload.type,
          contentType: payload.contentType,
          messageHash: payload.messageHash,
          createdAt: payload.createdAt,
        });
      }
    }
  });

  io.use(async (socket, next) => {
    try {
      const token = socket.handshake.auth?.token || socket.handshake.headers?.authorization?.split(' ')[1];
      if (!token) throw new AppError(401, 'unauthorized', 'Missing token');

      const claims = await verifyAccessToken(token);
      const session = await get('SELECT revoked_at, expires_at, user_id FROM sessions WHERE id = ?', [claims.sessionId]);
      if (!session || session.revoked_at || Number(session.expires_at) <= Date.now() || session.user_id !== claims.userId) {
        throw new AppError(401, 'unauthorized', 'Session expired');
      }
      const user = await get('SELECT id, provider_id, username, global_handle, display_name, user_type, role, is_disabled FROM users WHERE id = ?', [claims.userId]);
      if (!user || user.is_disabled) throw new AppError(401, 'unauthorized', 'Account unavailable');

      const provider = await get('SELECT id, status, max_connections FROM providers WHERE id = ?', [user.provider_id]);
      if (provider?.status === 'suspended' && !['super_admin', 'master_admin'].includes(user.role)) {
        throw new AppError(403, 'provider_suspended', 'Provider suspended');
      }
      if (provider && providerConnectionCount(provider.id) >= Number(provider.max_connections || 10000)) {
        throw new AppError(429, 'connection_limit', 'Provider connection limit reached');
      }

      socket.data.user = user;
      socket.data.providerId = user.provider_id;
      socket.data.sessionId = claims.sessionId;
      socket.data.chats = new Set();
      socket.data.typingAt = new Map();
      socket.data.bucket = { left: SOCKET_BUDGET.points, resetAt: Date.now() };
      next();
    } catch (err) {
      next(new Error(err?.message || 'Unauthorized'));
    }
  });

  io.on('connection', async (socket) => {
    const userId = socket.data.user.id;
    const providerId = socket.data.providerId;
    try {
      socket.join(`user:${userId}`);
      socket.join(`provider:${providerId}`);
      for (const chatId of await chatIdsFor(userId)) {
        socket.join(`chat:${chatId}`);
        socket.data.chats.add(chatId);
      }
      const firstConnection = markOnline(userId, providerId);
      socket.emit('ready', {
        userId,
        providerId,
        globalHandle: socket.data.user.global_handle,
        chats: [...socket.data.chats],
      });
      if (firstConnection) await broadcastPresence(io, userId, true);
    } catch (err) {
      logger.error({ err, userId }, 'socket setup failed');
    }

    const ack = (cb) => (payload) => {
      if (typeof cb === 'function') cb(payload);
    };

    socket.on('chat:join', async ({ chatId } = {}, cb) => {
      try {
        const member = await get('SELECT 1 AS x FROM chat_members WHERE chat_id = ? AND user_id = ?', [chatId, userId]);
        if (!member) throw new AppError(403, 'forbidden', 'Not a member of this chat');
        socket.join(`chat:${chatId}`);
        socket.data.chats.add(chatId);
        ack(cb)({ ok: true });
      } catch (err) {
        ack(cb)({ ok: false, error: { code: err.code ?? 'error', message: err.message } });
      }
    });

    socket.on('message:send', async (input, cb) => {
      try {
        if (!takeToken(socket)) throw new AppError(429, 'rate_limited', 'You are sending messages too quickly');
        const payload = parse(schemas.sendMessage, input);
        payload.unlockToken = payload.unlock;
        const message = await messages.sendMessage(userId, payload, { sessionId: socket.data.sessionId });
        ack(cb)({ ok: true, message });
      } catch (err) {
        if (!(err instanceof AppError)) logger.error({ err }, 'socket message:send failed');
        ack(cb)({
          ok: false,
          error: { code: err.code ?? 'error', message: err.message ?? 'Could not send message' },
        });
      }
    });

    socket.on('message:read', async (input, cb) => {
      try {
        const payload = parse(schemas.markRead.extend({ chatId: schemas.sendMessage.shape.chatId }), input);
        const result = await messages.markRead(userId, payload.chatId, payload);
        ack(cb)({ ok: true, ...result });
      } catch (err) {
        ack(cb)({ ok: false, error: { code: err.code ?? 'error', message: err.message } });
      }
    });

    // Debounced typing indicator: max 1 event per 3s per user per chat.
    socket.on('typing', ({ chatId, isTyping } = {}) => {
      if (!chatId || !socket.data.chats.has(chatId)) return;
      const now = Date.now();
      const last = socket.data.typingAt.get(chatId) || 0;
      if (isTyping && now - last < TYPING_DEBOUNCE_MS) return;
      socket.data.typingAt.set(chatId, now);
      socket.to(`chat:${chatId}`).emit('typing', { chatId, userId, isTyping: Boolean(isTyping) });
    });

    // WebRTC call signaling relay (audio/video).
    for (const signalEvent of ['call:offer', 'call:answer', 'call:ice', 'call:hangup']) {
      socket.on(signalEvent, ({ chatId, callId, targetUserId, data } = {}, cb) => {
        if (!chatId || !socket.data.chats.has(chatId)) {
          return ack(cb)({ ok: false, error: { code: 'forbidden', message: 'Not a member of this chat' } });
        }
        const packet = { chatId, callId, fromUserId: userId, data: data ?? null, at: Date.now() };
        if (targetUserId) io.to(`user:${targetUserId}`).emit(signalEvent, packet);
        else socket.to(`chat:${chatId}`).emit(signalEvent, packet);
        ack(cb)({ ok: true });
      });
    }

    socket.on('disconnect', async () => {
      try {
        const lastGone = markOffline(userId, providerId);
        if (lastGone) {
          await run('UPDATE users SET last_seen_at = ? WHERE id = ?', [Date.now(), userId]);
          await broadcastPresence(io, userId, false);
        }
      } catch (err) {
        logger.warn({ err, userId }, 'socket disconnect cleanup failed');
      }
    });
  });

  // Helper: target both chat room and every member's user room; Socket.IO deduplicates per socket,
  // guaranteeing delivery even if a recipient just joined from another provider before calling chat:join.
  const fanOut = (chatId, memberIds = []) => {
    let target = io.to(`chat:${chatId}`);
    for (const id of memberIds) {
      if (id) target = target.to(`user:${id}`);
    }
    return target;
  };

  // Domain events -> socket fan-out
  bus.on(EVENTS.MESSAGE_NEW, ({ chatId, message, memberIds = [], senderId, mentions = [] }) => {
    fanOut(chatId, memberIds).emit('message:new', { message });

    const offline = memberIds.filter((id) => id !== senderId && !isOnline(id));
    if (!offline.length) return;
    const preview =
      message.type === 'text'
        ? String(message.body || '').slice(0, 140)
        : message.type === 'image'
          ? 'Photo'
          : message.type === 'file'
            ? 'Attachment'
            : `New ${message.type}`;
    const mentionedOffline = offline.filter((id) => mentions.includes(id));
    void pushToUsers(offline, {
      title: message.sender?.displayName || 'Speedy',
      body: mentionedOffline.length ? `${preview} (mentioned you)` : preview,
      chatId,
      url: '/',
    });
  });
  bus.on(EVENTS.MESSAGE_UPDATED, ({ chatId, memberIds = [], message }) => {
    fanOut(chatId, memberIds).emit('message:updated', { message });
  });
  bus.on(EVENTS.MESSAGE_DELETED, ({ chatId, memberIds = [], messageId, deletedAt }) => {
    fanOut(chatId, memberIds).emit('message:deleted', { chatId, messageId, deletedAt });
  });
  bus.on(EVENTS.MESSAGE_STREAM, (payload) => {
    fanOut(payload.chatId, payload.memberIds || []).emit('message:stream', payload);
  });
  bus.on(EVENTS.RECEIPT_UPDATE, (payload) => {
    fanOut(payload.chatId, payload.userIds || []).emit('receipt:update', payload);
  });
  bus.on(EVENTS.CHAT_NEW, async ({ chatId, memberIds }) => {
    for (const memberId of memberIds) {
      io.in(`user:${memberId}`).socketsJoin(`chat:${chatId}`);
      io.to(`user:${memberId}`).emit('chat:new', { chatId });
    }
  });
  bus.on(EVENTS.CHAT_REQUEST, ({ chatId, fromUserId, toUserId }) => {
    io.in(`user:${toUserId}`).socketsJoin(`chat:${chatId}`);
    io.to(`user:${toUserId}`).emit('chat:request', { chatId, fromUserId });
  });
  bus.on(EVENTS.CHAT_UPDATED, ({ chatId, memberIds }) => {
    for (const memberId of memberIds) {
      io.in(`user:${memberId}`).socketsJoin(`chat:${chatId}`);
    }
    fanOut(chatId, memberIds).emit('chat:updated', { chatId });
  });
  bus.on(EVENTS.CHAT_FROZEN, ({ chatId, frozen, memberIds = [] }) => {
    fanOut(chatId, memberIds).emit('chat:frozen', { chatId, frozen });
  });

  // Kill-switch enforcement: admin suspends provider or bans user immediately.
  bus.on(EVENTS.USER_DISCONNECTED, ({ userId }) => {
    io.to(`user:${userId}`).emit('session:revoked', { reason: 'admin_disconnect' });
    io.in(`user:${userId}`).disconnectSockets(true);
  });
  bus.on(EVENTS.PROVIDER_SUSPENDED, ({ providerId }) => {
    io.to(`provider:${providerId}`).emit('provider:suspended', { providerId });
    io.in(`provider:${providerId}`).disconnectSockets(true);
  });

  // Helper for graceful shutdown: jittered reconnect avoids thundering herd.
  io.broadcastJitteredReconnect = () => {
    const jitterMs = 1000 + Math.floor(Math.random() * 14_000);
    io.emit('server:reconnect', { retryAfterMs: jitterMs, reason: 'server_restart' });
  };
  io.cleanup = () => detachOutbox();

  return io;
}
