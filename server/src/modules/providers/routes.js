import { Router } from 'express';
import { asyncHandler, notFound } from '../../lib/errors.js';
import { parse, schemas } from '../../lib/validate.js';
import {
  requireAuth,
  requireProviderDev,
  requireProviderModerator,
  requireProviderOwner,
} from '../../middleware/auth.js';
import * as providers from './service.js';
import * as webhooks from '../webhooks/service.js';
import * as usage from '../usage/service.js';
import * as moderation from '../moderation/service.js';
import * as bots from '../bots/service.js';

/**
 * Developer Portal / Provider Control Plane (Layer 2 RBAC).
 * Strictly scoped to `:providerId`; providers can never read another provider's
 * data or override platform-level connection/kill-switch rules.
 */
export const publicProvidersRouter = Router();

publicProvidersRouter.get(
  '/public',
  asyncHandler(async (req, res) => {
    res.json({ data: { providers: await providers.listPublicProviders() } });
  }),
);

export const portalRouter = Router();
portalRouter.use(requireAuth);

portalRouter.get(
  '/my-providers',
  asyncHandler(async (req, res) => {
    res.json({ data: { providers: await providers.listMyProviders(req.user) } });
  }),
);

portalRouter.get(
  '/providers/:providerId',
  requireProviderDev,
  asyncHandler(async (req, res) => {
    res.json({ data: { provider: await providers.getProviderDTO(req.params.providerId) } });
  }),
);

portalRouter.patch(
  '/providers/:providerId',
  requireProviderOwner,
  asyncHandler(async (req, res) => {
    const input = parse(schemas.updateProvider, req.body);
    // Providers cannot unsuspend themselves or change their own plan tier/quotas.
    delete input.status;
    delete input.planTier;
    delete input.maxConnections;
    delete input.rateLimitRpm;
    delete input.maxUploadBytes;
    res.json({
      data: {
        provider: await providers.updateProvider(req.params.providerId, input, {
          userId: req.user.id,
          role: req.providerRole,
          req,
        }),
      },
    });
  }),
);

portalRouter.post(
  '/providers/:providerId/keys/rotate',
  requireProviderOwner,
  asyncHandler(async (req, res) => {
    res.json({
      data: await providers.rotateApiKey(req.params.providerId, {
        userId: req.user.id,
        role: req.providerRole,
        req,
      }),
    });
  }),
);

portalRouter.post(
  '/providers/:providerId/keys/revoke-secondary',
  requireProviderOwner,
  asyncHandler(async (req, res) => {
    res.json({
      data: await providers.revokeSecondaryKey(req.params.providerId, {
        userId: req.user.id,
        role: req.providerRole,
        req,
      }),
    });
  }),
);

portalRouter.post(
  '/providers/:providerId/sandbox-key/rotate',
  requireProviderOwner,
  asyncHandler(async (req, res) => {
    res.json({
      data: await providers.rotateSandboxKey(req.params.providerId, {
        userId: req.user.id,
        role: req.providerRole,
        req,
      }),
    });
  }),
);

portalRouter.post(
  '/providers/:providerId/webhook-secret/rotate',
  requireProviderOwner,
  asyncHandler(async (req, res) => {
    res.json({
      data: await providers.rotateWebhookSecret(req.params.providerId, {
        userId: req.user.id,
        role: req.providerRole,
        req,
      }),
    });
  }),
);

portalRouter.get(
  '/providers/:providerId/webhooks/deliveries',
  requireProviderDev,
  asyncHandler(async (req, res) => {
    const status = ['pending', 'delivered', 'failed', 'dead_letter', 'all'].includes(req.query.status)
      ? req.query.status
      : 'all';
    res.json({ data: { deliveries: await webhooks.listDeliveries(req.params.providerId, { status }) } });
  }),
);

portalRouter.post(
  '/providers/:providerId/webhooks/deliveries/:deliveryId/replay',
  requireProviderDev,
  asyncHandler(async (req, res) => {
    const result = await webhooks.replayDelivery(req.params.providerId, req.params.deliveryId);
    if (!result) throw notFound('Webhook delivery not found');
    res.json({ data: result });
  }),
);

portalRouter.get(
  '/providers/:providerId/usage',
  requireProviderDev,
  asyncHandler(async (req, res) => {
    const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 365);
    res.json({ data: await usage.getProviderUsage(req.params.providerId, { days }) });
  }),
);

portalRouter.get(
  '/providers/:providerId/members',
  requireProviderOwner,
  asyncHandler(async (req, res) => {
    res.json({ data: { members: await providers.listProviderMembers(req.params.providerId) } });
  }),
);

portalRouter.post(
  '/providers/:providerId/members',
  requireProviderOwner,
  asyncHandler(async (req, res) => {
    const input = parse(schemas.addProviderMember, req.body);
    res.status(201).json({
      data: await providers.addProviderMember(req.params.providerId, input.userId || input.handle, input.role, {
        userId: req.user.id,
        role: req.providerRole,
        req,
      }),
    });
  }),
);

portalRouter.delete(
  '/providers/:providerId/members/:userId',
  requireProviderOwner,
  asyncHandler(async (req, res) => {
    res.json({
      data: await providers.removeProviderMember(req.params.providerId, req.params.userId, {
        userId: req.user.id,
        role: req.providerRole,
        req,
      }),
    });
  }),
);

/* ---- Provider-scoped users & moderation (cannot override platform super_admin) --- */

portalRouter.get(
  '/providers/:providerId/users',
  requireProviderModerator,
  asyncHandler(async (req, res) => {
    const q = String(req.query.q || '');
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    res.json({ data: { users: await moderation.listUsers(q, limit, { providerId: req.params.providerId }) } });
  }),
);

portalRouter.get(
  '/providers/:providerId/reports',
  requireProviderModerator,
  asyncHandler(async (req, res) => {
    const status = ['open', 'resolved', 'dismissed', 'all'].includes(req.query.status) ? req.query.status : 'open';
    res.json({ data: { reports: await moderation.listReports({ status, providerId: req.params.providerId }) } });
  }),
);

portalRouter.post(
  '/providers/:providerId/reports/:reportId/resolve',
  requireProviderModerator,
  asyncHandler(async (req, res) => {
    const input = parse(schemas.resolveReport, req.body);
    res.json({
      data: await moderation.resolveReport(req.user.id, req.params.reportId, input, {
        providerScope: req.params.providerId,
      }),
    });
  }),
);

portalRouter.post(
  '/providers/:providerId/users/:userId/disable',
  requireProviderModerator,
  asyncHandler(async (req, res) => {
    res.json({
      data: await moderation.setUserDisabled(req.user.id, req.params.userId, Boolean(req.body?.disabled), {
        providerScope: req.params.providerId,
      }),
    });
  }),
);

/* ---- Provider-scoped bots ---- */

portalRouter.get(
  '/providers/:providerId/bots',
  requireProviderDev,
  asyncHandler(async (req, res) => {
    res.json({ data: { bots: await bots.listBots(req.params.providerId) } });
  }),
);

portalRouter.post(
  '/providers/:providerId/bots',
  requireProviderOwner,
  asyncHandler(async (req, res) => {
    const input = parse(schemas.createBot, req.body);
    res.status(201).json({ data: await bots.createBot(req.params.providerId, input, { userId: req.user.id, req }) });
  }),
);
