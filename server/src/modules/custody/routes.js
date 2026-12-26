import { Router } from 'express';
import { asyncHandler } from '../../lib/errors.js';
import { parse, schemas } from '../../lib/validate.js';
import { PLATFORM_ROLES } from '../../lib/rbac.js';
import { requireAuth, requireMasterAdmin, requirePlatformRole } from '../../middleware/auth.js';
import * as custody from './service.js';

export const custodyRouter = Router();

/** Public key endpoint so courts/forensics can independently verify signed exports. */
custodyRouter.get(
  '/public-key',
  asyncHandler(async (req, res) => {
    res.json({ data: custody.getPublicSigningKey() });
  }),
);

/** Verify any exported bundle JSON + Ed25519 signature (no plaintext logged). */
custodyRouter.post(
  '/verify-bundle',
  asyncHandler(async (req, res) => {
    const input = parse(schemas.verifyBundle, req.body);
    res.json({ data: custody.verifyEvidenceBundle(input) });
  }),
);

custodyRouter.use(requireAuth);

/** Integrity verification does NOT expose message plaintext. */
custodyRouter.get(
  '/verify/:chatId',
  requirePlatformRole(
    PLATFORM_ROLES.MASTER_ADMIN,
    PLATFORM_ROLES.SUPER_ADMIN,
    PLATFORM_ROLES.COMPLIANCE_OFFICER,
  ),
  asyncHandler(async (req, res) => {
    res.json({ data: await custody.verifyChatChain(req.params.chatId) });
  }),
);

/** super_admin submits a break-glass decryption request to master_admin. */
custodyRouter.post(
  '/requests',
  requirePlatformRole(PLATFORM_ROLES.SUPER_ADMIN, PLATFORM_ROLES.COMPLIANCE_OFFICER),
  asyncHandler(async (req, res) => {
    const input = parse(schemas.createLegalRequest, req.body);
    res.status(201).json({ data: { request: await custody.createAccessRequest(req.user, input, req) } });
  }),
);

custodyRouter.get(
  '/requests',
  requirePlatformRole(
    PLATFORM_ROLES.MASTER_ADMIN,
    PLATFORM_ROLES.SUPER_ADMIN,
    PLATFORM_ROLES.COMPLIANCE_OFFICER,
  ),
  asyncHandler(async (req, res) => {
    const status = ['pending', 'approved', 'denied', 'expired', 'revoked', 'all'].includes(req.query.status)
      ? req.query.status
      : 'all';
    res.json({ data: { requests: await custody.listAccessRequests({ status }) } });
  }),
);

/** ONLY master_admin can approve or deny decryption grants. */
custodyRouter.post(
  '/requests/:id/decide',
  requireMasterAdmin,
  asyncHandler(async (req, res) => {
    const input = parse(schemas.decideLegalRequest, req.body);
    res.json({ data: await custody.decideAccessRequest(req.user, req.params.id, input, req) });
  }),
);

custodyRouter.get(
  '/grants',
  requirePlatformRole(
    PLATFORM_ROLES.MASTER_ADMIN,
    PLATFORM_ROLES.SUPER_ADMIN,
    PLATFORM_ROLES.COMPLIANCE_OFFICER,
  ),
  asyncHandler(async (req, res) => {
    res.json({ data: { grants: await custody.listGrants() } });
  }),
);

custodyRouter.post(
  '/grants/:id/revoke',
  requireMasterAdmin,
  asyncHandler(async (req, res) => {
    res.json({ data: await custody.revokeGrant(req.user, req.params.id, req) });
  }),
);

/** super_admin exports decrypted signed bundle ONLY with an active master_admin grant. */
custodyRouter.post(
  '/exports',
  requirePlatformRole(PLATFORM_ROLES.SUPER_ADMIN, PLATFORM_ROLES.COMPLIANCE_OFFICER),
  asyncHandler(async (req, res) => {
    const input = parse(schemas.exportEvidence, req.body);
    const result = await custody.exportEvidenceBundle(req.user, input.grantId, { format: input.format }, req);
    if (input.format === 'html') {
      res.set({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.send(result.html);
    }
    res.status(201).json({ data: result });
  }),
);

custodyRouter.get(
  '/exports',
  requirePlatformRole(
    PLATFORM_ROLES.MASTER_ADMIN,
    PLATFORM_ROLES.SUPER_ADMIN,
    PLATFORM_ROLES.COMPLIANCE_OFFICER,
  ),
  asyncHandler(async (req, res) => {
    res.json({ data: { exports: await custody.listExports() } });
  }),
);
