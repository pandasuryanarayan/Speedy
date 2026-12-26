import crypto from 'node:crypto';
import config, { DEFAULT_PROVIDER_ID } from '../../config.js';
import { get, run } from '../../db/index.js';
import { badRequest, forbidden, notFound } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { sniffMime, safeFileName } from '../../lib/files.js';
import { normaliseImage } from '../../lib/images.js';
import { scanBuffer } from '../../lib/scan.js';
import { audit } from '../../lib/audit.js';
import { toAttachmentDTO } from '../../lib/dto.js';
import { getStorage } from '../../lib/storage/index.js';
import { recordUsage } from '../usage/service.js';

const EXT_BY_MIME = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
  'application/octet-stream': 'bin',
};

export async function storeUpload({ userId, providerId = DEFAULT_PROVIDER_ID, file }) {
  if (!file || !file.buffer?.length) throw badRequest('No file received');

  const provider = await get('SELECT max_upload_bytes FROM providers WHERE id = ?', [providerId]);
  const limit = Number(provider?.max_upload_bytes || config.maxUploadBytes);
  if (file.buffer.length > limit) {
    throw badRequest(`File exceeds provider upload limit (${Math.round(limit / (1024 * 1024))} MB)`);
  }

  let payload = file.buffer;
  let mime = sniffMime(file.buffer) ?? 'application/octet-stream';

  if (mime.startsWith('image/')) {
    const normalised = await normaliseImage(payload, mime);
    payload = normalised.buffer;
    mime = normalised.mime;
  }

  const scan = await scanBuffer(payload);
  if (!scan.clean) {
    await audit('security.malware_detected', { userId, providerId, meta: { signature: scan.signature } });
    throw badRequest('That file was rejected by the malware scanner');
  }

  const originalName = safeFileName(file.originalname);
  const id = newId();
  const ext = EXT_BY_MIME[mime] ?? 'bin';
  // Provider-prefixed key for clean multi-tenant isolation in S3 or local storage.
  const storageKey = `${providerId}/${id}.${ext}`;
  const storage = getStorage();

  await storage.putObject(storageKey, payload, { encrypt: true, contentType: mime });

  const digest = crypto.createHash('sha256').update(payload).digest('hex');
  await run(
    `INSERT INTO attachments (id, owner_id, provider_id, storage_backend, storage_key, original_name, mime, size, sha256, created_at, encrypted)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
    [id, userId, providerId, storage.backend, storageKey, originalName, mime, payload.length, digest, Date.now()],
  );

  void recordUsage(providerId, 'storage_bytes', { userId, delta: payload.length });
  const row = await get('SELECT * FROM attachments WHERE id = ?', [id]);
  return toAttachmentDTO(row, userId);
}

/** Optional direct-to-S3 presigned upload URL when STORAGE_BACKEND=s3. */
export async function requestPresignedUpload({ userId, providerId = DEFAULT_PROVIDER_ID, filename, mime, size }) {
  const storage = getStorage();
  const ext = EXT_BY_MIME[mime] ?? 'bin';
  const id = newId();
  const storageKey = `${providerId}/${id}.${ext}`;
  const presigned = await storage.createPresignedUploadUrl(storageKey);
  if (!presigned) {
    return { mode: 'multipart', uploadUrl: '/v1/attachments', storageBackend: storage.backend };
  }
  await run(
    `INSERT INTO attachments (id, owner_id, provider_id, storage_backend, storage_key, original_name, mime, size, sha256, created_at, encrypted)
     VALUES (?, ?, ?, 's3', ?, ?, ?, ?, '', ?, 0)`,
    [id, userId, providerId, storageKey, safeFileName(filename), mime, size, Date.now()],
  );
  return { mode: 'presigned', attachmentId: id, ...presigned };
}

export async function getAttachmentForUser(attachmentId, userId) {
  const row = await get('SELECT * FROM attachments WHERE id = ?', [attachmentId]);
  if (!row) throw notFound('Attachment not found');

  const owned = row.owner_id === userId;
  const shared = await get(
    `SELECT 1 AS x FROM messages m
     JOIN chat_members cm ON cm.chat_id = m.chat_id
     WHERE m.attachment_id = ? AND cm.user_id = ? LIMIT 1`,
    [attachmentId, userId],
  );
  const isAvatar = await get('SELECT 1 AS x FROM users WHERE avatar_attachment_id = ? LIMIT 1', [attachmentId]);

  if (!owned && !shared && !isAvatar) throw forbidden('You do not have access to this file');
  return { row };
}

export async function readAttachmentBytes(row) {
  const storage = getStorage();
  return storage.getObject(row.storage_key, { encrypted: Boolean(row.encrypted) });
}

export async function deleteOrphanUpload(userId, attachmentId) {
  const row = await get('SELECT * FROM attachments WHERE id = ? AND owner_id = ?', [attachmentId, userId]);
  if (!row) throw notFound('Upload not found');
  const used = await get('SELECT 1 AS x FROM messages WHERE attachment_id = ? LIMIT 1', [attachmentId]);
  if (used) throw badRequest('This file is already part of a conversation');
  await run('DELETE FROM attachments WHERE id = ?', [attachmentId]);
  await getStorage().deleteObject(row.storage_key);
}
