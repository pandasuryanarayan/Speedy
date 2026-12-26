import fs from 'node:fs/promises';
import path from 'node:path';
import config from '../../config.js';
import { decryptBuffer, encryptBuffer } from '../crypto.js';
import { forbidden } from '../errors.js';

function assertSafeKey(baseDir, storageKey) {
  const resolvedBase = path.resolve(baseDir);
  const fullPath = path.resolve(resolvedBase, storageKey);
  if (!fullPath.startsWith(resolvedBase + path.sep) && fullPath !== resolvedBase) {
    throw forbidden('Invalid storage path');
  }
  return fullPath;
}

export function createLocalStorage({ uploadDir = config.uploadDir, wormDir = config.wormDir } = {}) {
  return {
    backend: 'local',

    async putObject(storageKey, buffer, { encrypt = true } = {}) {
      const target = assertSafeKey(uploadDir, storageKey);
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o750 });
      const data = encrypt ? encryptBuffer(buffer) : buffer;
      await fs.writeFile(target, data, { mode: 0o600, flag: 'wx' });
      return { backend: 'local', storageKey, encrypted: encrypt };
    },

    async getObject(storageKey, { encrypted = true } = {}) {
      const target = assertSafeKey(uploadDir, storageKey);
      const raw = await fs.readFile(target);
      return encrypted ? decryptBuffer(raw) : raw;
    },

    async deleteObject(storageKey) {
      const target = assertSafeKey(uploadDir, storageKey);
      await fs.unlink(target).catch(() => {});
    },

    async putWormObject(storageKey, buffer) {
      const target = assertSafeKey(wormDir, storageKey);
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o750 });
      // Write-once: `wx` fails if object already exists; mode 0444 marks read-only.
      await fs.writeFile(target, buffer, { mode: 0o444, flag: 'wx' });
      return { backend: 'local-worm', storageKey };
    },

    async getWormObject(storageKey) {
      const target = assertSafeKey(wormDir, storageKey);
      return fs.readFile(target);
    },

    async createPresignedUploadUrl() {
      return null; // Local backend uses multipart POST /v1/attachments
    },
  };
}
