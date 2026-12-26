import { Router } from 'express';
import { asyncHandler } from '../../lib/errors.js';
import { parse, schemas } from '../../lib/validate.js';
import { requireAuth } from '../../middleware/auth.js';
import * as calls from './service.js';

export const callsRouter = Router();
callsRouter.use(requireAuth);

callsRouter.get(
  '/ice-servers',
  asyncHandler(async (req, res) => {
    res.json({ data: calls.getIceServers(req.user.id) });
  }),
);

callsRouter.post(
  '/',
  asyncHandler(async (req, res) => {
    const input = parse(schemas.startCall, req.body);
    res.status(201).json({ data: { call: await calls.startCall(req.user.id, input) } });
  }),
);

callsRouter.post(
  '/:id/status',
  asyncHandler(async (req, res) => {
    const status = ['active', 'ended', 'missed'].includes(req.body?.status) ? req.body.status : 'ended';
    res.json({ data: { call: await calls.updateCallStatus(req.user.id, req.params.id, status) } });
  }),
);

callsRouter.get(
  '/chats/:chatId',
  asyncHandler(async (req, res) => {
    res.json({ data: { calls: await calls.listCallHistory(req.user.id, req.params.chatId) } });
  }),
);
