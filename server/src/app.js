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

function buildApiRouter() {
  const api = express.Router();
  api.use(dynamicCors, globalLimiter, providerRateLimiter);

  api.use('/auth', authRouter);
  api.use('/users', usersRouter);
  api.use('/chats', chatsRouter);
  api.use('/attachments', attachmentsRouter);
  api.use('/reports', reportsRouter);
  api.use('/admin', adminRouter);
  api.use('/push', pushRouter);
  api.use('/providers', publicProvidersRouter);
  api.use('/portal', portalRouter);
  api.use('/custody', custodyRouter);
  api.use('/calls', callsRouter);
  api.use('/bots', botsRouter);
  api.use('/', messagesRouter);

  api.use(notFoundHandler);
  return api;
}

export function createApp() {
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
        uptime: Math.round(process.uptime()),
        env: config.nodeEnv,
        db: dbHealth.dialect,
        storage: config.storage.backend,
        redis: Boolean(config.redisUrl),
      });
    } catch {
      res.status(503).json({ status: 'degraded', db: getDialect() });
    }
  });

  app.get('/v1', (req, res) => {
    res.json({
      data: {
        name: 'Speedy Core Chat Rail',
        version: pkg.version,
        apiVersion: 'v1',
        db: getDialect(),
        storage: config.storage.backend,
        crossProviderDefault: config.security.globalCrossProviderDefault,
        authModes: ['hosted', 'byoa'],
      },
    });
  });

  app.use(express.json({ limit: '128kb' }));
  app.use(cookieParser());

  const apiRouter = buildApiRouter();

  // Primary versioned API surface
  app.use('/v1', apiRouter);

  // Backwards-compatible alias for Speedy 1.x clients (deprecated in favour of /v1)
  app.use(
    '/api',
    (req, res, next) => {
      res.set('Deprecation', 'true');
      res.set('Link', '</v1>; rel="successor-version"');
      next();
    },
    apiRouter,
  );

  // Optional standalone Reference Demo Web App (set SERVE_REFERENCE_APP=false for pure headless mode)
  if (config.serveReferenceApp && fs.existsSync(config.publicDir)) {
    app.use(
      express.static(config.publicDir, {
        index: false,
        etag: true,
        setHeaders(res, filePath) {
          if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
          else res.setHeader('Cache-Control', 'public, max-age=3600');
        },
      }),
    );

    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      if (req.path.startsWith('/socket.io')) return next();
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(config.publicDir, 'index.html'));
    });
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  logger.debug({ dialect: getDialect(), serveReferenceApp: config.serveReferenceApp }, 'express app created');
  return app;
}

export default createApp;
