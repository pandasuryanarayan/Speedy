/**
 * Dialect-agnostic SQL helpers so domain services stay portable across SQLite
 * and PostgreSQL without importing a heavy ORM.
 */

export function normalizeArgs(args = []) {
  return args.map((v) => {
    if (v === undefined || v === null) return null;
    if (typeof v === 'boolean') return v ? 1 : 0;
    if (typeof v === 'bigint') return Number(v);
    return v;
  });
}

/**
 * Convert positional `?` placeholders to PostgreSQL `$1, $2, ...`, skipping
 * `?` characters inside single- or double-quoted SQL string literals.
 */
export function convertPlaceholders(sql) {
  let out = '';
  let index = 0;
  let quote = null;
  for (let i = 0; i < sql.length; i += 1) {
    const ch = sql[i];
    if (quote) {
      out += ch;
      if (ch === quote) {
        if (sql[i + 1] === quote) {
          out += sql[i + 1];
          i += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === '?') {
      index += 1;
      out += `$${index}`;
      continue;
    }
    out += ch;
  }
  return out;
}

/** Split a SQL script on semicolons that are not inside string literals or comments. */
export function splitStatements(script) {
  const out = [];
  let buf = '';
  let quote = null;
  for (let i = 0; i < script.length; i += 1) {
    const ch = script[i];
    if (!quote && ch === '-' && script[i + 1] === '-') {
      while (i < script.length && script[i] !== '\n') i += 1;
      buf += '\n';
      continue;
    }
    if (quote) {
      buf += ch;
      if (ch === quote) {
        if (script[i + 1] === quote) {
          buf += script[i + 1];
          i += 1;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      buf += ch;
      continue;
    }
    if (ch === ';') {
      if (buf.trim()) out.push(buf.trim());
      buf = '';
      continue;
    }
    buf += ch;
  }
  if (buf.trim()) out.push(buf.trim());
  return out;
}

/** Portable INSERT ... IGNORE helper across SQLite and PostgreSQL. */
export function insertIgnoreSql(dialect, table, columns, conflictColumns = []) {
  const cols = columns.join(', ');
  const placeholders = columns.map(() => '?').join(', ');
  if (dialect === 'postgres') {
    const conflict = conflictColumns.length ? `(${conflictColumns.join(', ')})` : '';
    return `INSERT INTO ${table} (${cols}) VALUES (${placeholders}) ON CONFLICT ${conflict} DO NOTHING`;
  }
  return `INSERT OR IGNORE INTO ${table} (${cols}) VALUES (${placeholders})`;
}

/** Portable GREATEST(a, b) expression (SQLite MAX(a,b) vs Postgres GREATEST). */
export function greatestExpr(a, b) {
  return `CASE WHEN ${a} > ${b} THEN ${a} ELSE ${b} END`;
}

/**
 * Coerce numeric strings returned by `pg` (for BIGINT/COUNT(*)) into JS numbers
 * only when safe, keeping API DTO shapes consistent across SQLite and Postgres.
 */
export function normalizeRow(row) {
  if (!row || typeof row !== 'object') return row;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (typeof v === 'string' && /^-?\d+$/.test(v) && (k === 'c' || k === 'count' || k === 'seq' || k === 'size' || k === 'unread' || k.endsWith('_at') || k.endsWith('_seq') || k.endsWith('_count') || k.endsWith('_bytes'))) {
      const n = Number(v);
      out[k] = Number.isSafeInteger(n) ? n : v;
    } else if (v instanceof Date) {
      out[k] = v.getTime();
    } else {
      out[k] = v;
    }
  }
  return out;
}
