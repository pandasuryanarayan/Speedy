import config from '../config.js';
import logger from '../lib/logger.js';
import { initDb, getDialect, getSchemaVersion, applyMigration, closeDb } from './index.js';
import { splitStatements } from './sql.js';
import { SQLITE_MIGRATIONS } from './schema.sqlite.js';
import { POSTGRES_MIGRATIONS } from './schema.postgres.js';

export { splitStatements };

export async function migrate({ quiet = false } = {}) {
  await initDb();
  const dialect = getDialect();
  const migrations = dialect === 'postgres' ? POSTGRES_MIGRATIONS : SQLITE_MIGRATIONS;
  const current = await getSchemaVersion();

  if (current >= migrations.length) {
    if (!quiet) logger.info({ dialect, version: current }, 'database up to date');
    return current;
  }

  for (let idx = current; idx < migrations.length; idx += 1) {
    const version = idx + 1;
    await applyMigration(version, migrations[idx]);
    if (!quiet) logger.info({ dialect, version }, 'migration applied');
  }
  return migrations.length;
}

const isMain = process.argv[1] && process.argv[1].endsWith('migrate.js');
if (isMain) {
  migrate()
    .then((v) => {
      logger.info({ dialect: getDialect(), schemaVersion: v, db: getDialect() === 'sqlite' ? config.dbFile : 'postgres' }, 'migrations complete');
      return closeDb();
    })
    .catch((err) => {
      logger.error({ err }, 'migration failed');
      process.exitCode = 1;
    });
}
