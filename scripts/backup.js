#!/usr/bin/env node
/**
 * Online backup for SQLite deployments (uploads + WORM archives + manifest).
 * For PostgreSQL deployments, use `pg_dump` alongside object storage snapshots.
 */
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import config from '../server/src/config.js';
import { db, getDialect, closeDb } from '../server/src/db/index.js';

const arg = (name, fallback) => {
  const index = process.argv.indexOf(name);
  return index !== -1 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
};

const sha256File = async (file) => {
  const hash = crypto.createHash('sha256');
  hash.update(await fs.readFile(file));
  return hash.digest('hex');
};

async function countFilesRecursive(dir) {
  let count = 0;
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) count += await countFilesRecursive(path.join(dir, entry.name));
    else count += 1;
  }
  return count;
}

export async function runBackup({ out, keep = 7, quiet = false } = {}) {
  if (getDialect() !== 'sqlite') {
    throw new Error('scripts/backup.js is for SQLite. For PostgreSQL, run pg_dump $DATABASE_URL.');
  }
  const outRoot = path.resolve(out || path.join(config.dataDir, 'backups'));
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(outRoot, stamp);
  await fs.mkdir(dir, { recursive: true });

  const dbTarget = path.join(dir, 'speedy.db');
  await db.execute(`VACUUM INTO '${dbTarget.replace(/'/g, "''")}'`);

  let uploads = 0;
  try {
    const dest = path.join(dir, 'uploads');
    await fs.cp(config.uploadDir, dest, { recursive: true });
    uploads = await countFilesRecursive(dest);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  let wormFiles = 0;
  try {
    const dest = path.join(dir, 'worm');
    await fs.cp(config.wormDir, dest, { recursive: true });
    wormFiles = await countFilesRecursive(dest);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  const stat = await fs.stat(dbTarget);
  const manifest = {
    createdAt: new Date().toISOString(),
    dialect: 'sqlite',
    version: config.nodeEnv,
    database: { file: 'speedy.db', bytes: stat.size, sha256: await sha256File(dbTarget) },
    uploads: { files: uploads },
    worm: { files: wormFiles },
  };
  await fs.writeFile(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));

  const entries = (await fs.readdir(outRoot, { withFileTypes: true }))
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
    .reverse();
  for (const stale of entries.slice(keep)) {
    await fs.rm(path.join(outRoot, stale), { recursive: true, force: true });
  }

  if (!quiet) {
    console.log(`backup written: ${dir}`);
    console.log(`  database ${(stat.size / 1024).toFixed(1)} KB, ${uploads} uploads, ${wormFiles} worm files`);
  }
  return { dir, manifest };
}

const isMain = process.argv[1] && process.argv[1].endsWith('backup.js');
if (isMain) {
  runBackup({ out: arg('--out'), keep: Number(arg('--keep') || 7) })
    .then(() => closeDb())
    .catch((err) => {
      console.error('backup failed:', err.message);
      process.exitCode = 1;
    });
}
