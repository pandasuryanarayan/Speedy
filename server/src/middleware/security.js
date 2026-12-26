import helmet from 'helmet';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import config from '../config.js';
import { all, get } from '../db/index.js';
import { AppError, tooManyRequests } from '../lib/errors.js';
import { timingSafeEqualString } from '../lib/crypto.js';

export const securityHeaders = helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      'default-src': ["'self'"],
      'base-uri': ["'self'"],
      'script-src': ["'self'"],
      'style-src': ["'self'"],
      'img-src': ["'self'", 'data:', 'blob:'],
      'media-src': ["'self'", 'blob:'],
      'font-src': ["'self'"],
      'connect-src': ["'self'", 'ws:', 'wss:', '*'],
      'object-src': ["'none'"],
      'frame-ancestors': ["'none'"],
      'form-action': ["'self'"],
      'manifest-src': ["'self'"],
      ...(config.isProd ? { 'upgrade-insecure-requests': [] } : {}),
    },
  },
  crossOriginEmbedderPolicy: false,
  crossOriginOpenerPolicy: { policy: 'same-origin' },
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  referrerPolicy: { policy: 'no-referrer' },
  hsts: config.isProd ? { maxAge: 31_536_000, includeSubDomains: true, preload: true } : false,
  frameguard: { action: 'deny' },
  noSniff: true,
  hidePoweredBy: true,
});

/* ----------------------- Dynamic per-provider CORS ------------------------- */

let originCache = { at: 0, origins: new Set() };
const ORIGIN_CACHE_TTL_MS = 15_000;

export function invalidateOriginCache() {
  originCache = { at: 0, origins: new Set() };
}

async function getAllowedOrigins() {
  const now = Date.now();
  if (originCache.at + ORIGIN_CACHE_TTL_MS > now && originCache.origins.size > 0) {
    return originCache.origins;
  }
  const set = new Set([config.publicOrigin]);
  try {
    const rows = await all("SELECT allowed_origins FROM providers WHERE status = 'active'");
    for (const row of rows) {
      const list = JSON.parse(row.allowed_origins || '[]');
      if (Array.isArray(list)) {
        for (const o of list) {
          if (typeof o === 'string' && o.trim()) set.add(o.trim().replace(/\/$/, ''));
        }
      }
    }
  } catch {
    /* DB not ready yet during startup */
  }
  originCache = { at: now, origins: set };
  return set;
}

export async function isOriginAllowed(origin) {
  if (!origin) return true;
  const normalised = origin.replace(/\/$/, '');
  if (normalised === config.publicOrigin) return true;
  const allowed = await getAllowedOrigins();
  return allowed.has(normalised);
}

/**
 * Dynamic per-provider CORS & origin enforcement.
 * Replaces the single-origin lock-in so registered provider web/mobile apps
 * can call `/v1` directly while unknown cross-site browser origins are blocked.
 */
export async function dynamicCors(req, res, next) {
  try {
    const origin = req.get('origin');
    const normalized = origin ? origin.replace(/\/$/, '') : null;

    if (normalized) {
      const allowed = await isOriginAllowed(normalized);
      if (!allowed) {
        return next(new AppError(403, 'bad_origin', 'Cross-origin request blocked: origin not registered for any active provider'));
      }
      res.set('Access-Control-Allow-Origin', normalized);
      res.set('Access-Control-Allow-Credentials', 'true');
      res.set('Vary', 'Origin');
      res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.set(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, X-CSRF-Token, X-Provider-Key, X-Provider-Slug, X-Chat-Unlock, X-Request-Id',
      );
    }

    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }

    if (!normalized && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
      const secFetchSite = req.get('sec-fetch-site');
      if (secFetchSite && !['same-origin', 'same-site', 'none'].includes(secFetchSite)) {
        return next(new AppError(403, 'bad_origin', 'Cross-site request blocked'));
      }
    }

    res.set('Cache-Control', 'no-store');
    next();
  } catch (err) {
    next(err);
  }
}

/** Double-submit CSRF token for the cookie-authenticated refresh endpoint. */
export function csrfProtection(req, res, next) {
  const cookie = req.cookies?.[config.csrfCookieName];
  const header = req.get('x-csrf-token');
  if (!cookie || !header || !timingSafeEqualString(cookie, header)) {
    return next(new AppError(403, 'csrf_failed', 'Invalid or missing CSRF token'));
  }
  next();
}

const limiterDefaults = {
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (req, res, next) => next(tooManyRequests()),
};

export const globalLimiter = rateLimit({
  ...limiterDefaults,
  windowMs: 60_000,
  limit: 300,
  keyGenerator: (req) => `${req.get('x-provider-slug') || 'default'}:${ipKeyGenerator(req.ip || '')}`,
});

export const authLimiter = rateLimit({
  ...limiterDefaults,
  windowMs: 15 * 60_000,
  limit: 20,
  skipSuccessfulRequests: true,
});

export const writeLimiter = rateLimit({
  ...limiterDefaults,
  windowMs: 60_000,
  limit: 90,
});

export const uploadLimiter = rateLimit({
  ...limiterDefaults,
  windowMs: 60 * 60_000,
  limit: 60,
});

/* ---------------- Dynamic per-provider RPM limiter ----------------------- */

const providerBuckets = new Map(); // providerId -> { count, resetAt }

export function resetProviderRateLimits() {
  providerBuckets.clear();
}

export async function providerRateLimiter(req, res, next) {
  const providerId = req.provider?.id || req.user?.provider_id;
  if (!providerId) return next();
  try {
    const provider = req.provider || (await get('SELECT id, rate_limit_rpm, status FROM providers WHERE id = ?', [providerId]));
    if (!provider) return next();
    if (provider.status === 'suspended') {
      return next(new AppError(403, 'provider_suspended', 'This provider has been suspended by platform administration'));
    }
    const rpm = Number(provider.rate_limit_rpm || 600);
    const now = Date.now();
    const bucket = providerBuckets.get(providerId) || { count: 0, resetAt: now + 60_000 };
    if (now >= bucket.resetAt) {
      bucket.count = 0;
      bucket.resetAt = now + 60_000;
    }
    bucket.count += 1;
    providerBuckets.set(providerId, bucket);
    res.set('X-RateLimit-Limit', String(rpm));
    res.set('X-RateLimit-Remaining', String(Math.max(0, rpm - bucket.count)));
    if (bucket.count > rpm) {
      return next(tooManyRequests('Provider rate limit exceeded'));
    }
    next();
  } catch (err) {
    next(err);
  }
}

// Keep alias export for any legacy import
export const sameOriginOnly = dynamicCors;
