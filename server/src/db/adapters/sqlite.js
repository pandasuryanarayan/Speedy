import { createClient } from '@libsql/client';
import logger from '../../lib/logger.js';
import { normalizeArgs, splitStatements } from '../sql.js';

export function createSqliteAdapter({ file }) {
  const client = createClient({
    url: `file:${file}`,
    intMode: 'number',
  });

  let ready = null;

  function init() {
    if (!ready) {
      ready = (async () => {
        await client.execute('PRAGMA journal_mode = WAL');
        await client.execute('PRAGMA foreign_keys = ON');
        await client.execute('PRAGMA busy_timeout = 5000');
        await client.execute('PRAGMA synchronous = NORMAL');
        logger.debug({ file, dialect: 'sqlite' }, 'sqlite adapter ready');
      })();
    }
    return ready;
  }

  async function all(sql, args = []) {
    const res = await client.execute({ sql, args: normalizeArgs(args) });
    return res.rows;
  }

  async function get(sql, args = []) {
    const res = await client.execute({ sql, args: normalizeArgs(args) });
    return res.rows[0] ?? null;
  }

  async function run(sql, args = []) {
    const res = await client.execute({ sql, args: normalizeArgs(args) });
    return { changes: res.rowsAffected, lastId: Number(res.lastInsertRowid ?? 0) };
  }

  async function tx(fn) {
    const t = await client.transaction('write');
    const wrapper = {
      dialect: 'sqlite',
      async execute(input, maybeArgs) {
        const sql = typeof input === 'string' ? input : input.sql;
        const args = typeof input === 'string' ? maybeArgs ?? [] : input.args ?? [];
        return t.execute({ sql, args: normalizeArgs(args) });
      },
      async all(sql, args = []) {
        const res = await t.execute({ sql, args: normalizeArgs(args) });
        return res.rows;
      },
      async get(sql, args = []) {
        const res = await t.execute({ sql, args: normalizeArgs(args) });
        return res.rows[0] ?? null;
      },
      async run(sql, args = []) {
        const res = await t.execute({ sql, args: normalizeArgs(args) });
        return { changes: res.rowsAffected, lastId: Number(res.lastInsertRowid ?? 0) };
      },
    };
    try {
      const result = await fn(wrapper);
      await t.commit();
      return result;
    } catch (err) {
      try {
        await t.rollback();
      } catch {
        /* already rolled back */
      }
      throw err;
    }
  }

  async function applyMigration(version, script) {
    const statements = splitStatements(script);
    // Migrations that rebuild tables (e.g. dropping UNIQUE constraints) disable
    // FK checks transiently inside a dedicated executeSequence before committing.
    const needsFkOff = script.includes('-- PRAGMA:FK_OFF');
    if (needsFkOff) {
      await client.execute('PRAGMA foreign_keys = OFF');
    }
    const t = await client.transaction('write');
    try {
      for (const statement of statements) {
        await t.execute(statement);
      }
      await t.execute(`PRAGMA user_version = ${version}`);
      await t.commit();
    } catch (err) {
      try {
        await t.rollback();
      } catch {
        /* already rolled back */
      }
      throw err;
    } finally {
      if (needsFkOff) {
        await client.execute('PRAGMA foreign_keys = ON');
      }
    }
  }

  async function getSchemaVersion() {
    const row = await get('PRAGMA user_version');
    return Number(row?.user_version ?? 0);
  }

  async function healthCheck() {
    await get('SELECT 1 AS ok');
    return { ok: true, dialect: 'sqlite' };
  }

  async function close() {
    client.close();
  }

  return {
    dialect: 'sqlite',
    client,
    init,
    all,
    get,
    run,
    tx,
    applyMigration,
    getSchemaVersion,
    healthCheck,
    close,
  };
}
