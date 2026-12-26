import config from '../config.js';
import { createSqliteAdapter } from './adapters/sqlite.js';
import { createPostgresAdapter } from './adapters/postgres.js';
import { insertIgnoreSql } from './sql.js';

function createAdapter() {
  if (config.db.client === 'postgres') {
    return createPostgresAdapter(config.db);
  }
  return createSqliteAdapter({ file: config.db.sqliteFile });
}

const adapter = createAdapter();

export const db = adapter.client;
export const getDialect = () => adapter.dialect;
export const initDb = () => adapter.init();
export const all = (sql, args = []) => adapter.all(sql, args);
export const get = (sql, args = []) => adapter.get(sql, args);
export const run = (sql, args = []) => adapter.run(sql, args);
export const tx = (fn) => adapter.tx(fn);
export const healthCheck = () => adapter.healthCheck();
export const closeDb = () => adapter.close();
export const getSchemaVersion = () => adapter.getSchemaVersion();
export const applyMigration = (version, script) => adapter.applyMigration(version, script);
export const insertIgnore = (table, columns, conflictColumns = []) =>
  insertIgnoreSql(adapter.dialect, table, columns, conflictColumns);

export default {
  db,
  adapter,
  getDialect,
  initDb,
  all,
  get,
  run,
  tx,
  healthCheck,
  closeDb,
  getSchemaVersion,
  applyMigration,
  insertIgnore,
};
