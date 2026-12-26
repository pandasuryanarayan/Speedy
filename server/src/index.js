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
  await initPresenceStore();
  await startOutboxWorker();

  const app = createApp();
  const server = http.createServer(app);
  const io = createRealtime(server);

  server.listen(config.port, () => {
    logger.info(
      {
        port: config.port,
        env: config.nodeEnv,
        origin: config.publicOrigin,
        db: getDialect(),
        storage: config.storage.backend,
        serveReferenceApp: config.serveReferenceApp,
      },
      `Speedy 2.0 core rail is listening on ${config.publicOrigin}`,
    );
  });

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'shutting down gracefully');
    // Jittered reconnect notice avoids thundering-herd spikes across connected apps.
    if (typeof io.broadcastJitteredReconnect === 'function') io.broadcastJitteredReconnect();
    await stopOutboxWorker();
    await closePresenceStore();
    if (typeof io.cleanup === 'function') io.cleanup();
    io.close();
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
