import pg from 'pg';
import logger from '../../lib/logger.js';
import { convertPlaceholders, normalizeArgs, normalizeRow, splitStatements } from '../sql.js';

const { Pool } = pg;

/**
 * Production PostgreSQL adapter backed by pg.Pool.
 * Supports `?` positional placeholders (converted cleanly to `$1, $2, ...`),
 * transactions, read-replica-friendly queries, and versioned `schema_migrations`.
 */
export function createPostgresAdapter({ url, poolMax = 20, idleTimeoutMs = 30_000, connectionTimeoutMs = 5_000, ssl = false }) {
  if (!url) {
    throw new Error('DATABASE_URL is required when DB_CLIENT=postgres');
  }

  const pool = new Pool({
    connectionString: url,
    max: poolMax,
    idleTimeoutMillis: idleTimeoutMs,
    connectionTimeoutMillis: connectionTimeoutMs,
    ssl: ssl ? { rejectUnauthorized: true } : false,
  });

  pool.on('error', (err) => {
    logger.error({ err }, 'postgres pool idle client error');
  });

  let ready = null;

  function init() {
    if (!ready) {
      ready = (async () => {
        await pool.query('SELECT 1 AS ok');
        await pool.query(`
          CREATE TABLE IF NOT EXISTS schema_migrations (
            version     INTEGER PRIMARY KEY,
            applied_at  BIGINT NOT NULL
          )
        `);
        logger.info({ dialect: 'postgres', poolMax, ssl }, 'postgres adapter ready');
      })();
    }
    return ready;
  }

  async function all(sql, args = []) {
    const res = await pool.query(convertPlaceholders(sql), normalizeArgs(args));
    return res.rows.map(normalizeRow);
  }

  async function get(sql, args = []) {
    const res = await pool.query(convertPlaceholders(sql), normalizeArgs(args));
    return res.rows[0] ? normalizeRow(res.rows[0]) : null;
  }

  async function run(sql, args = []) {
    const res = await pool.query(convertPlaceholders(sql), normalizeArgs(args));
    return { changes: res.rowCount ?? 0, lastId: 0, rows: res.rows.map(normalizeRow) };
  }

  async function tx(fn) {
    const client = await pool.connect();
    const wrapper = {
      dialect: 'postgres',
      async execute(input, maybeArgs) {
        const sql = typeof input === 'string' ? input : input.sql;
        const args = typeof input === 'string' ? maybeArgs ?? [] : input.args ?? [];
        const res = await client.query(convertPlaceholders(sql), normalizeArgs(args));
        return { rows: res.rows.map(normalizeRow), rowsAffected: res.rowCount ?? 0 };
      },
      async all(sql, args = []) {
        const res = await client.query(convertPlaceholders(sql), normalizeArgs(args));
        return res.rows.map(normalizeRow);
      },
      async get(sql, args = []) {
        const res = await client.query(convertPlaceholders(sql), normalizeArgs(args));
        return res.rows[0] ? normalizeRow(res.rows[0]) : null;
      },
      async run(sql, args = []) {
        const res = await client.query(convertPlaceholders(sql), normalizeArgs(args));
        return { changes: res.rowCount ?? 0, lastId: 0, rows: res.rows.map(normalizeRow) };
      },
    };
    try {
      await client.query('BEGIN');
      const result = await fn(wrapper);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* already rolled back */
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async function getSchemaVersion() {
    const row = await get('SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations');
    return Number(row?.version ?? 0);
  }

  async function applyMigration(version, script) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const statement of splitStatements(script)) {
        await client.query(statement);
      }
      await client.query('INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)', [version, Date.now()]);
      await client.query('COMMIT');
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        /* already rolled back */
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async function healthCheck() {
    await get('SELECT 1 AS ok');
    return { ok: true, dialect: 'postgres' };
  }

  async function close() {
    await pool.end();
  }

  return {
    dialect: 'postgres',
    client: pool,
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
