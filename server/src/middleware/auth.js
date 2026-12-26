import config from '../config.js';
import { get, run } from '../db/index.js';
import { AppError, forbidden, unauthorized } from '../lib/errors.js';
import { verifyAccessToken } from '../lib/tokens.js';
import { toUserDTO } from '../lib/dto.js';
import { sha256 } from '../lib/crypto.js';
import {
  hasPlatformRole,
  hasProviderRole,
  isMasterAdmin,
  normalizePlatformRole,
  PLATFORM_ROLES,
  PROVIDER_ROLES,
} from '../lib/rbac.js';

const SESSION_CACHE_TTL = 30_000;
const cache = new Map(); // sessionId -> { active, userId, providerId, checkedAt }

export function invalidateSessionCache(sessionId) {
  if (sessionId) cache.delete(sessionId);
  else cache.clear();
}

async function loadSession(sessionId) {
  const cached = cache.get(sessionId);
  const now = Date.now();
  if (cached && cached.checkedAt + SESSION_CACHE_TTL > now) return cached;

  const row = await get(
    'SELECT id, user_id, provider_id, auth_method, revoked_at, expires_at, last_used_at, family_started_at FROM sessions WHERE id = ?',
    [sessionId],
  );

  const idleExpired = Boolean(row) && now - Number(row.last_used_at ?? now) > config.sessionIdleMs;
  const absoluteExpired = Boolean(row) && now - Number(row.family_started_at ?? row.created_at ?? now) > config.sessionAbsoluteMs;

  if (row && !row.revoked_at && (idleExpired || absoluteExpired)) {
    await run('UPDATE sessions SET revoked_at = ? WHERE id = ?', [now, sessionId]).catch(() => {});
  }

  const active = Boolean(row) && !row.revoked_at && Number(row.expires_at) > now && !idleExpired && !absoluteExpired;
  if (active) {
    await run('UPDATE sessions SET last_used_at = ? WHERE id = ?', [now, sessionId]).catch(() => {});
  }

  const entry = {
    active,
    userId: row?.user_id ?? null,
    providerId: row?.provider_id ?? null,
    authMethod: row?.auth_method ?? 'password',
    checkedAt: now,
  };
  cache.set(sessionId, entry);
  return entry;
}

function bearerToken(req) {
  const header = req.get('authorization') || '';
  const [scheme, token] = header.split(' ');
  if (!token || scheme.toLowerCase() !== 'bearer') return null;
  return token;
}

/**
 * Verifies the access token, live session row, user status, AND owning provider status
 * so suspending a provider immediately locks out its active sessions.
 */
export async function authenticateRequest(req) {
  const token = bearerToken(req);
  if (!token) return null;

  let claims;
  try {
    claims = await verifyAccessToken(token);
  } catch {
    return null;
  }

  const session = await loadSession(claims.sessionId);
  if (!session.active || session.userId !== claims.userId) return null;

  const user = await get('SELECT * FROM users WHERE id = ?', [claims.userId]);
  if (!user || user.is_disabled) return null;

  const provider = await get('SELECT * FROM providers WHERE id = ?', [user.provider_id]);
  if (provider && provider.status === 'suspended' && !hasPlatformRole(user, [PLATFORM_ROLES.MASTER_ADMIN, PLATFORM_ROLES.SUPER_ADMIN])) {
    throw new AppError(403, 'provider_suspended', 'This provider has been suspended');
  }

  return { user, provider, sessionId: claims.sessionId, authMethod: session.authMethod };
}

export async function requireAuth(req, res, next) {
  try {
    const auth = await authenticateRequest(req);
    if (!auth) throw unauthorized('Session expired');
    if (auth.user.is_disabled) throw forbidden('This account has been disabled');

    req.user = auth.user;
    req.user.role = normalizePlatformRole(auth.user.role);
    req.provider = auth.provider;
    req.userDTO = toUserDTO(auth.user, { self: true, viewerId: auth.user.id });
    req.sessionId = auth.sessionId;
    req.authMethod = auth.authMethod;
    next();
  } catch (err) {
    next(err);
  }
}

export const optionalAuth = (req, res, next) => (bearerToken(req) ? requireAuth(req, res, next) : next());

/** Layer 1 RBAC: require one of the given platform roles. */
export function requirePlatformRole(...roles) {
  return (req, res, next) => {
    if (!hasPlatformRole(req.user, roles)) {
      return next(new AppError(403, 'forbidden', 'Insufficient platform privileges'));
    }
    next();
  };
}

/** Operational admin guard (`super_admin` or `master_admin`). */
export const requireAdmin = requirePlatformRole(PLATFORM_ROLES.SUPER_ADMIN, PLATFORM_ROLES.MASTER_ADMIN);

/** Root custodian guard (`master_admin` only — approves legal break-glass decryption). */
export function requireMasterAdmin(req, res, next) {
  if (!isMasterAdmin(req.user)) {
    return next(new AppError(403, 'master_admin_required', 'Master administrator authorization required'));
  }
  next();
}

/**
 * Layer 2 RBAC: require a provider-scoped role on `req.params.providerId` (or
 * `req.provider.id`). `super_admin` and `master_admin` may also administer providers.
 */
export function requireProviderRole(...roles) {
  return async (req, res, next) => {
    try {
      const targetProviderId = req.params.providerId || req.params.id || req.provider?.id;
      if (!targetProviderId) return next(forbidden('Provider context required'));

      if (hasPlatformRole(req.user, [PLATFORM_ROLES.SUPER_ADMIN, PLATFORM_ROLES.MASTER_ADMIN])) {
        req.providerRole = 'platform_override';
        req.targetProviderId = targetProviderId;
        return next();
      }

      const member = await get('SELECT role FROM provider_members WHERE provider_id = ? AND user_id = ?', [
        targetProviderId,
        req.user.id,
      ]);
      if (!member || !hasProviderRole(member.role, roles)) {
        return next(new AppError(403, 'forbidden', 'Insufficient provider permissions'));
      }
      req.providerRole = member.role;
      req.targetProviderId = targetProviderId;
      next();
    } catch (err) {
      next(err);
    }
  };
}

export const requireProviderOwner = requireProviderRole(PROVIDER_ROLES.OWNER);
export const requireProviderDev = requireProviderRole(PROVIDER_ROLES.OWNER, PROVIDER_ROLES.DEV);
export const requireProviderModerator = requireProviderRole(PROVIDER_ROLES.OWNER, PROVIDER_ROLES.MODERATOR);

/**
 * Authenticate server-to-server provider calls via `X-Provider-Key` (supports
 * primary key, secondary key for zero-downtime rotation, and sandbox test keys).
 */
export async function requireProviderApiKey(req, res, next) {
  try {
    const rawKey = req.get('x-provider-key') || '';
    if (!rawKey) return next(unauthorized('Missing X-Provider-Key header'));

    const hash = sha256(rawKey);
    const provider = await get(
      `SELECT * FROM providers
       WHERE api_key_primary_hash = ? OR api_key_secondary_hash = ? OR sandbox_key_hash = ?
       LIMIT 1`,
      [hash, hash, hash],
    );
    if (!provider) return next(unauthorized('Invalid provider API key'));
    if (provider.status === 'suspended') {
      return next(new AppError(403, 'provider_suspended', 'This provider has been suspended'));
    }

    req.provider = provider;
    req.isSandboxKey = provider.sandbox_key_hash === hash;
    next();
  } catch (err) {
    next(err);
  }
}

/** Optional provider context resolver via `X-Provider-Slug` or `X-Provider-Key`. */
export async function resolveProviderContext(req, res, next) {
  try {
    const rawKey = req.get('x-provider-key');
    if (rawKey) {
      const hash = sha256(rawKey);
      const byKey = await get(
        `SELECT * FROM providers
         WHERE api_key_primary_hash = ? OR api_key_secondary_hash = ? OR sandbox_key_hash = ?
         LIMIT 1`,
        [hash, hash, hash],
      );
      if (byKey) {
        req.provider = byKey;
        req.isSandboxKey = byKey.sandbox_key_hash === hash;
        return next();
      }
    }
    const slug = (req.get('x-provider-slug') || req.body?.providerSlug || '').trim().toLowerCase();
    if (slug) {
      const bySlug = await get('SELECT * FROM providers WHERE slug = ?', [slug]);
      if (!bySlug) return next(new AppError(404, 'provider_not_found', 'Unknown provider'));
      if (bySlug.status === 'suspended') {
        return next(new AppError(403, 'provider_suspended', 'This provider has been suspended'));
      }
      req.provider = bySlug;
      return next();
    }
    const fallback = await get('SELECT * FROM providers WHERE id = ?', [config.defaultProvider.id]);
    req.provider = fallback;
    next();
  } catch (err) {
    next(err);
  }
}
