import { Router } from 'express';
import { asyncHandler } from '../../lib/errors.js';
import { requireAuth } from '../../middleware/auth.js';
import { getPushConfigForProvider, removeSubscription, saveSubscription } from '../../lib/push.js';

export const pushRouter = Router();
pushRouter.use(requireAuth);

pushRouter.get(
  '/key',
  asyncHandler(async (req, res) => {
    const cfg = await getPushConfigForProvider(req.user.provider_id);
    res.json({ data: { enabled: cfg.enabled, publicKey: cfg.publicKey, customProviderKey: cfg.custom } });
  }),
);

pushRouter.post(
  '/subscribe',
  asyncHandler(async (req, res) => {
    const result = await saveSubscription(req.user.id, req.body?.subscription, {
      providerId: req.user.provider_id,
      platform: req.body?.platform || 'web',
      deviceToken: req.body?.deviceToken || null,
    });
    res.status(201).json({ data: result || { id: null } });
  }),
);

pushRouter.delete(
  '/subscribe',
  asyncHandler(async (req, res) => {
    await removeSubscription(req.user.id, String(req.body?.endpoint || ''));
    res.status(204).end();
  }),
);
