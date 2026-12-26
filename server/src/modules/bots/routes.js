import { Router } from 'express';
import { get } from '../../db/index.js';
import { sha256 } from '../../lib/crypto.js';
import { asyncHandler, unauthorized } from '../../lib/errors.js';
import { parse, schemas } from '../../lib/validate.js';
import * as messages from '../messages/service.js';
import * as bots from './service.js';

export const botsRouter = Router();

async function requireBotKey(req, res, next) {
  try {
    const raw = req.get('x-bot-key') || '';
    if (!raw) throw unauthorized('Missing X-Bot-Key header');
    const row = await get(
      `SELECT u.id, u.provider_id, u.is_disabled, b.streaming
       FROM bot_configs b JOIN users u ON u.id = b.user_id
       WHERE b.api_key_hash = ?`,
      [sha256(raw)],
    );
    if (!row || row.is_disabled) throw unauthorized('Invalid or disabled bot key');
    req.bot = row;
    next();
  } catch (err) {
    next(err);
  }
}

botsRouter.use(requireBotKey);

botsRouter.post(
  '/messages',
  asyncHandler(async (req, res) => {
    const input = parse(schemas.sendMessage, req.body);
    const msg = await messages.sendMessage(req.bot.id, { ...input, streamStatus: input.streamStatus || 'complete' });
    res.status(201).json({ data: { message: msg } });
  }),
);

botsRouter.post(
  '/stream',
  asyncHandler(async (req, res) => {
    const { chatId, messageId, delta, done } = req.body ?? {};
    const result = await bots.emitBotStreamChunk(req.bot.id, { chatId, messageId, delta, done });
    res.json({ data: result });
  }),
);
