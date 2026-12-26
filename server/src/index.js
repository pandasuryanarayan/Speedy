import http from 'node:http';
import config from './config.js';
import logger from './lib/logger.js';
import { createApp } from './app.js';
import { createRealtime } from './realtime/io.js';
import { startOutboxWorker, stopOutboxWorker } from './realtime/outbox.js';
import { closePresenceStore, initPresenceStore } from './lib/presence.js';
import { migrate } from './db/migrate.js';
import { closeDb, getDialect, run } from './db/index.js';

async function promoteRoleList(usernames, targetRole) {
  if (!usernames.length) return;
  for (const name of usernames) {
    if (name.includes('@')) {
      await run('UPDATE users SET role = ? WHERE global_handle = ? AND role != ?', [targetRole, name, targetRole]);
    } else {
      await run('UPDATE users SET role = ? WHERE username_lower = ? AND role != ?', [targetRole, name, targetRole]);
    }
  }
  logger.info({ role: targetRole, users: usernames }, 'platform roles synchronised from env');
}

async function promoteConfiguredAdmins() {
  await promoteRoleList(config.auth.supportUsernames, 'platform_support');
  await promoteRoleList(config.auth.complianceUsernames, 'compliance_officer');
  await promoteRoleList([...new Set([...config.auth.adminUsernames, ...config.auth.superAdminUsernames])], 'super_admin');
  await promoteRoleList(config.auth.masterAdminUsernames, 'master_admin');
}

async function main() {
  await migrate({ quiet: true });
  await promoteConfiguredAdmins();

  const needsRealtime = config.serviceRole === 'all' || config.serviceRole === 'public';
  if (needsRealtime) {
    await initPresenceStore();
    await startOutboxWorker();
  }

  const app = createApp({ serviceRole: config.serviceRole });
  const server = http.createServer(app);
  const io = needsRealtime ? createRealtime(server) : null;

  server.listen(config.port, () => {
    const urls =
      config.serviceRole === 'all'
        ? {
            chatUi: config.serveReferenceApp ? `${config.publicOrigin}/` : '(disabled)',
            portalUi: config.servePortalApp ? `${config.publicOrigin}/portal/` : '(disabled)',
            adminUi: config.serveAdminApp ? `${config.publicOrigin}/admin/` : '(disabled)',
          }
        : { ui: `${config.publicOrigin}/` };

    logger.info(
      {
        port: config.port,
        env: config.nodeEnv,
        serviceRole: config.serviceRole,
        origin: config.publicOrigin,
        db: getDialect(),
        storage: config.storage.backend,
        realtime: needsRealtime,
        urls,
      },
      `Speedy 2.0 (${config.serviceRole}) listening on ${config.publicOrigin}`,
    );
  });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down gracefully');
    // Jittered reconnect notice avoids thundering-herd spikes across connected apps.
    if (io && typeof io.broadcastJitteredReconnect === 'function') io.broadcastJitteredReconnect();
    if (needsRealtime) {
      await stopOutboxWorker();
      await closePresenceStore();
    }
    if (io && typeof io.cleanup === 'function') io.cleanup();
    if (io) io.close();
    server.close(async () => {
      await closeDb();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (err) => logger.error({ err }, 'unhandled rejection'));
  process.on('uncaughtException', (err) => {
    logger.fatal({ err }, 'uncaught exception');
    shutdown('uncaughtException');
  });
}

main().catch((err) => {
  logger.fatal({ err }, 'failed to start');
  process.exit(1);
});
