import { Router } from 'express';
import { asyncHandler } from '../../lib/errors.js';
import { parse, schemas } from '../../lib/validate.js';
import { PLATFORM_ROLES } from '../../lib/rbac.js';
import { invalidateSessionCache, requireAdmin, requireAuth, requireMasterAdmin, requirePlatformRole } from '../../middleware/auth.js';
import { writeLimiter } from '../../middleware/security.js';
import * as moderation from './service.js';
import * as providers from '../providers/service.js';
import * as usage from '../usage/service.js';

export const reportsRouter = Router();
reportsRouter.use(requireAuth);

reportsRouter.post(
  '/',
  writeLimiter,
  asyncHandler(async (req, res) => {
    const input = parse(schemas.createReport, req.body);
    res.status(201).json({ data: await moderation.createReport(req.user.id, input) });
  }),
);

export const adminRouter = Router();
adminRouter.use(requireAuth);

adminRouter.get(
  '/overview',
  requirePlatformRole(
    PLATFORM_ROLES.MASTER_ADMIN,
    PLATFORM_ROLES.SUPER_ADMIN,
    PLATFORM_ROLES.COMPLIANCE_OFFICER,
    PLATFORM_ROLES.PLATFORM_SUPPORT,
  ),
  asyncHandler(async (req, res) => {
    res.json({ data: await moderation.overview() });
  }),
);

adminRouter.get(
  '/reports',
  requirePlatformRole(
    PLATFORM_ROLES.MASTER_ADMIN,
    PLATFORM_ROLES.SUPER_ADMIN,
    PLATFORM_ROLES.COMPLIANCE_OFFICER,
  ),
  asyncHandler(async (req, res) => {
    const status = ['open', 'resolved', 'dismissed', 'all'].includes(req.query.status) ? req.query.status : 'open';
    const providerId = req.query.providerId ? String(req.query.providerId) : null;
    res.json({ data: { reports: await moderation.listReports({ status, providerId }) } });
  }),
);

adminRouter.post(
  '/reports/:id/resolve',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const input = parse(schemas.resolveReport, req.body);
    res.json({ data: await moderation.resolveReport(req.user.id, req.params.id, input) });
  }),
);

adminRouter.get(
  '/users',
  requirePlatformRole(
    PLATFORM_ROLES.MASTER_ADMIN,
    PLATFORM_ROLES.SUPER_ADMIN,
    PLATFORM_ROLES.COMPLIANCE_OFFICER,
    PLATFORM_ROLES.PLATFORM_SUPPORT,
  ),
  asyncHandler(async (req, res) => {
    const providerId = req.query.providerId ? String(req.query.providerId) : null;
    const adminsOnly = req.query.adminsOnly === 'true' || req.query.adminsOnly === '1';
    res.json({ data: { users: await moderation.listUsers(String(req.query.q || ''), 50, { providerId, adminsOnly }) } });
  }),
);

adminRouter.post(
  '/users/:id/disable',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await moderation.setUserDisabled(req.user.id, req.params.id, Boolean(req.body?.disabled));
    invalidateSessionCache();
    res.json({ data: result });
  }),
);

adminRouter.patch(
  '/users/:id/role',
  requireMasterAdmin,
  asyncHandler(async (req, res) => {
    const { role } = parse(schemas.setUserRole, req.body);
    res.json({ data: await moderation.setUserRole(req.user, req.params.id, role) });
  }),
);

adminRouter.post(
  '/users/:id/disconnect',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await moderation.forceDisconnectUser(req.user.id, req.params.id);
    invalidateSessionCache();
    res.json({ data: result });
  }),
);

adminRouter.get(
  '/chats',
  requirePlatformRole(
    PLATFORM_ROLES.MASTER_ADMIN,
    PLATFORM_ROLES.SUPER_ADMIN,
    PLATFORM_ROLES.COMPLIANCE_OFFICER,
    PLATFORM_ROLES.PLATFORM_SUPPORT,
  ),
  asyncHandler(async (req, res) => {
    const q = String(req.query.q || '');
    const providerId = req.query.providerId ? String(req.query.providerId) : null;
    const crossProviderOnly = req.query.crossProvider === 'true' || req.query.crossProvider === '1';
    const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
    res.json({ data: { chats: await moderation.listChatsForAdmin({ q, providerId, crossProviderOnly, limit }) } });
  }),
);

adminRouter.post(
  '/chats/:id/freeze',
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json({ data: await moderation.setChatFrozen(req.user.id, req.params.id, req.body?.frozen !== false) });
  }),
);

/* ---- Super-Admin Provider Registry & Kill-Switches ---- */

adminRouter.get(
  '/providers',
  requirePlatformRole(
    PLATFORM_ROLES.MASTER_ADMIN,
    PLATFORM_ROLES.SUPER_ADMIN,
    PLATFORM_ROLES.PLATFORM_SUPPORT,
    PLATFORM_ROLES.COMPLIANCE_OFFICER,
  ),
  asyncHandler(async (req, res) => {
    res.json({ data: { providers: await providers.listProviders() } });
  }),
);

adminRouter.post(
  '/providers',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const input = parse(schemas.createProvider, req.body);
    res.status(201).json({ data: await providers.createProvider(input, { userId: req.user.id, role: req.user.role, req }) });
  }),
);

adminRouter.patch(
  '/providers/:id',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const input = parse(schemas.updateProvider, req.body);
    res.json({ data: { provider: await providers.updateProvider(req.params.id, input, { userId: req.user.id, role: req.user.role, req }) } });
  }),
);

adminRouter.post(
  '/providers/:id/disconnect',
  requireAdmin,
  asyncHandler(async (req, res) => {
    res.json({ data: await moderation.forceDisconnectProvider(req.user.id, req.params.id) });
  }),
);

adminRouter.get(
  '/usage',
  requirePlatformRole(
    PLATFORM_ROLES.MASTER_ADMIN,
    PLATFORM_ROLES.SUPER_ADMIN,
    PLATFORM_ROLES.COMPLIANCE_OFFICER,
    PLATFORM_ROLES.PLATFORM_SUPPORT,
  ),
  asyncHandler(async (req, res) => {
    const days = Math.min(Math.max(Number(req.query.days) || 30, 1), 365);
    res.json({ data: { providers: await usage.getPlatformUsageSummary({ days }), windowDays: days } });
  }),
);

adminRouter.get(
  '/audit-log',
  requirePlatformRole(
    PLATFORM_ROLES.MASTER_ADMIN,
    PLATFORM_ROLES.SUPER_ADMIN,
    PLATFORM_ROLES.COMPLIANCE_OFFICER,
  ),
  asyncHandler(async (req, res) => {
    const providerId = req.query.providerId ? String(req.query.providerId) : null;
    const action = req.query.action ? String(req.query.action) : null;
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
    res.json({ data: { entries: await moderation.listAuditLogs({ providerId, action, limit }) } });
  }),
);
