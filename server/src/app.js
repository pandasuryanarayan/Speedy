import express from 'express';
import cookieParser from 'cookie-parser';
import fs from 'node:fs';
import pinoHttp from 'pino-http';
import path from 'node:path';
import config from './config.js';
import logger from './lib/logger.js';
import { getDialect, healthCheck } from './db/index.js';
import { requestContext } from './middleware/requestContext.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';
import { dynamicCors, globalLimiter, providerRateLimiter, securityHeaders } from './middleware/security.js';
import { authRouter } from './modules/auth/routes.js';
import { usersRouter } from './modules/users/routes.js';
import { chatsRouter } from './modules/chats/routes.js';
import { messagesRouter } from './modules/messages/routes.js';
import { attachmentsRouter } from './modules/attachments/routes.js';
import { adminRouter, reportsRouter } from './modules/moderation/routes.js';
import { pushRouter } from './modules/notifications/routes.js';
import { portalRouter, publicProvidersRouter } from './modules/providers/routes.js';
import { custodyRouter } from './modules/custody/routes.js';
import { callsRouter } from './modules/calls/routes.js';
import { botsRouter } from './modules/bots/routes.js';

const pkg = JSON.parse(fs.readFileSync(path.join(config.projectRoot, 'package.json'), 'utf8'));

const VALID_ROLES = new Set(['all', 'public', 'portal', 'admin']);

function staticOptions() {
  return {
    index: false,
    etag: true,
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
      else res.setHeader('Cache-Control', 'public, max-age=3600');
    },
  };
}

function mountStaticSpa(app, mountPath, dir, { excludePrefixes = [] } = {}) {
  if (!fs.existsSync(dir)) return false;
  if (mountPath === '/') {
    app.use(express.static(dir, staticOptions()));
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      if (excludePrefixes.some((p) => req.path === p || req.path.startsWith(`${p}/`))) return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(dir, 'index.html'));
    });
  } else {
    app.use((req, res, next) => {
      if ((req.method === 'GET' || req.method === 'HEAD') && req.path === mountPath) {
        return res.redirect(302, `${mountPath}/`);
      }
      return next();
    });
    app.use(mountPath, express.static(dir, staticOptions()));
    app.use(mountPath, (req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(dir, 'index.html'));
    });
  }
  return true;
}

function buildApiRouter(serviceRole) {
  const api = express.Router();
  api.use(dynamicCors, globalLimiter, providerRateLimiter);

  const allowPublic = serviceRole === 'all' || serviceRole === 'public';
  const allowPortal = serviceRole === 'all' || serviceRole === 'portal';
  const allowAdmin = serviceRole === 'all' || serviceRole === 'admin';

  // Auth is required on every surface so each isolated app can sign in independently.
  api.use('/auth', authRouter);

  if (allowPublic || allowPortal) {
    api.use('/providers', publicProvidersRouter);
  }
  if (allowPortal) {
    api.use('/portal', portalRouter);
  }
  if (allowAdmin) {
    api.use('/admin', adminRouter);
    api.use('/custody', custodyRouter);
  }
  if (allowPublic) {
    api.use('/users', usersRouter);
    api.use('/chats', chatsRouter);
    api.use('/attachments', attachmentsRouter);
    api.use('/reports', reportsRouter);
    api.use('/push', pushRouter);
    api.use('/calls', callsRouter);
    api.use('/bots', botsRouter);
    api.use('/', messagesRouter);
  }

  api.use(notFoundHandler);
  return api;
}

export function createApp({ serviceRole = config.serviceRole } = {}) {
  const role = String(serviceRole || 'all').toLowerCase();
  if (!VALID_ROLES.has(role)) {
    throw new Error(`Invalid serviceRole "${role}". Must be all, public, portal, or admin.`);
  }

  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.set('etag', 'strong');

  app.use(requestContext);
  app.use(securityHeaders);
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => req.id,
      quietReqLogger: true,
      autoLogging: {
        ignore: (req) =>
          req.url === '/healthz' || req.url.startsWith('/assets') || req.url.endsWith('.css') || req.url.endsWith('.js'),
      },
      customLogLevel: (req, res, err) => (err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'debug'),
    }),
  );

  app.get('/healthz', async (req, res) => {
    try {
      const dbHealth = await healthCheck();
      res.json({
        status: 'ok',
        version: pkg.version,
        serviceRole: role,
        uptime: Math.round(process.uptime()),
        env: config.nodeEnv,
        db: dbHealth.dialect,
        storage: config.storage.backend,
        redis: Boolean(config.redisUrl),
      });
    } catch {
      res.status(503).json({ status: 'degraded', serviceRole: role, db: getDialect() });
    }
  });

  app.get('/v1', (req, res) => {
    res.json({
      data: {
        name: 'Speedy Core Chat Rail',
        version: pkg.version,
        apiVersion: 'v1',
        serviceRole: role,
        db: getDialect(),
        storage: config.storage.backend,
        crossProviderDefault: config.security.globalCrossProviderDefault,
        authModes: ['hosted', 'byoa'],
      },
    });
  });

  app.use(express.json({ limit: '128kb' }));
  app.use(cookieParser());

  const apiRouter = buildApiRouter(role);

  // Primary versioned API surface
  app.use('/v1', apiRouter);

  // Backwards-compatible alias for Speedy 1.x clients (deprecated in favour of /v1)
  if (role === 'all' || role === 'public') {
    app.use(
      '/api',
      (req, res, next) => {
        res.set('Deprecation', 'true');
        res.set('Link', '</v1>; rel="successor-version"');
        next();
      },
      apiRouter,
    );
  }

  // Shared static design tokens & generic helpers used by the isolated frontends.
  const anyUiEnabled =
    (role === 'all' && (config.serveReferenceApp || config.servePortalApp || config.serveAdminApp)) ||
    (role === 'public' && config.serveReferenceApp) ||
    (role === 'portal' && config.servePortalApp) ||
    (role === 'admin' && config.serveAdminApp);

  if (anyUiEnabled && fs.existsSync(config.sharedPublicDir)) {
    app.use('/shared', express.static(config.sharedPublicDir, staticOptions()));
  }

  if (role === 'portal') {
    if (config.servePortalApp) mountStaticSpa(app, '/', config.portalPublicDir, { excludePrefixes: ['/v1', '/shared'] });
  } else if (role === 'admin') {
    if (config.serveAdminApp) mountStaticSpa(app, '/', config.adminPublicDir, { excludePrefixes: ['/v1', '/shared'] });
  } else if (role === 'public') {
    if (config.serveReferenceApp) {
      mountStaticSpa(app, '/', config.publicDir, { excludePrefixes: ['/v1', '/api', '/socket.io', '/shared'] });
    }
  } else {
    // role === 'all': convenient single-server mode serving 3 strictly separated apps.
    if (config.servePortalApp) mountStaticSpa(app, '/portal', config.portalPublicDir);
    if (config.serveAdminApp) mountStaticSpa(app, '/admin', config.adminPublicDir);
    if (config.serveReferenceApp) {
      mountStaticSpa(app, '/', config.publicDir, {
        excludePrefixes: ['/v1', '/api', '/socket.io', '/shared', '/portal', '/admin'],
      });
    }
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  logger.debug(
    { dialect: getDialect(), serviceRole: role, serveReferenceApp: config.serveReferenceApp },
    'express app created',
  );
  return app;
}

export default createApp;
