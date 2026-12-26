import crypto from 'node:crypto';
import config from '../../config.js';
import { decryptBuffer, encryptBuffer } from '../crypto.js';

function hmac(key, data) {
  return crypto.createHmac('sha256', key).update(data).digest();
}

function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function signingKey(secret, dateStamp, region, service = 's3') {
  const kDate = hmac(`AWS4${secret}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  return hmac(kService, 'aws4_request');
}

function amzDates(now = new Date()) {
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

/**
 * Dependency-free S3-compatible storage adapter using AWS Signature V4.
 * Works with AWS S3, Cloudflare R2, MinIO, Backblaze B2, and GCS S3-interop.
 */
export function createS3Storage(opts = {}) {
  const {
    s3Endpoint = config.storage.s3Endpoint,
    s3Region = config.storage.s3Region,
    s3Bucket = config.storage.s3Bucket,
    s3WormBucket = config.storage.s3WormBucket || config.storage.s3Bucket,
    s3AccessKeyId = config.storage.s3AccessKeyId,
    s3SecretAccessKey = config.storage.s3SecretAccessKey,
    s3ForcePathStyle = config.storage.s3ForcePathStyle,
    presignTtlSeconds = config.storage.presignTtlSeconds,
  } = opts;

  function objectUrl(bucket, key) {
    const cleanKey = String(key).replace(/^\/+/, '').split('/').map(encodeURIComponent).join('/');
    if (s3Endpoint) {
      const base = new URL(s3Endpoint);
      if (s3ForcePathStyle) {
        return new URL(`/${bucket}/${cleanKey}`, base);
      }
      base.hostname = `${bucket}.${base.hostname}`;
      base.pathname = `/${cleanKey}`;
      return base;
    }
    return new URL(`https://${bucket}.s3.${s3Region}.amazonaws.com/${cleanKey}`);
  }

  function signHeaders({ method, url, payloadHash, extraHeaders = {} }) {
    const { amzDate, dateStamp } = amzDates();
    const headers = {
      host: url.host,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
      ...extraHeaders,
    };
    const sortedKeys = Object.keys(headers).map((k) => k.toLowerCase()).sort();
    const lowerMap = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
    const canonicalHeaders = sortedKeys.map((k) => `${k}:${lowerMap[k]}\n`).join('');
    const signedHeaders = sortedKeys.join(';');
    const canonicalRequest = [method, url.pathname, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
    const scope = `${dateStamp}/${s3Region}/s3/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
    const signature = crypto
      .createHmac('sha256', signingKey(s3SecretAccessKey, dateStamp, s3Region))
      .update(stringToSign)
      .digest('hex');
    return {
      ...headers,
      Authorization: `AWS4-HMAC-SHA256 Credential=${s3AccessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    };
  }

  function presign({ method, bucket = s3Bucket, key, expiresSeconds = presignTtlSeconds }) {
    const url = objectUrl(bucket, key);
    const { amzDate, dateStamp } = amzDates();
    const scope = `${dateStamp}/${s3Region}/s3/aws4_request`;
    const params = new URLSearchParams({
      'X-Amz-Algorithm': 'AWS4-HMAC-SHA256',
      'X-Amz-Credential': `${s3AccessKeyId}/${scope}`,
      'X-Amz-Date': amzDate,
      'X-Amz-Expires': String(expiresSeconds),
      'X-Amz-SignedHeaders': 'host',
    });
    const sortedParams = [...params.entries()].sort(([a], [b]) => a.localeCompare(b));
    const canonicalQuery = sortedParams.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');
    const canonicalRequest = [method, url.pathname, canonicalQuery, `host:${url.host}\n`, 'host', 'UNSIGNED-PAYLOAD'].join('\n');
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
    const signature = crypto
      .createHmac('sha256', signingKey(s3SecretAccessKey, dateStamp, s3Region))
      .update(stringToSign)
      .digest('hex');
    url.search = `${canonicalQuery}&X-Amz-Signature=${signature}`;
    return url.toString();
  }

  return {
    backend: 's3',
    presign,

    async putObject(storageKey, buffer, { encrypt = true, contentType = 'application/octet-stream' } = {}) {
      const data = encrypt ? encryptBuffer(buffer) : buffer;
      const url = objectUrl(s3Bucket, storageKey);
      const headers = signHeaders({
        method: 'PUT',
        url,
        payloadHash: sha256Hex(data),
        extraHeaders: { 'content-type': contentType },
      });
      const res = await fetch(url, { method: 'PUT', headers, body: data });
      if (!res.ok) throw new Error(`S3 putObject failed (${res.status})`);
      return { backend: 's3', storageKey, encrypted: encrypt };
    },

    async getObject(storageKey, { encrypted = true } = {}) {
      const url = objectUrl(s3Bucket, storageKey);
      const headers = signHeaders({ method: 'GET', url, payloadHash: sha256Hex('') });
      const res = await fetch(url, { method: 'GET', headers });
      if (!res.ok) throw new Error(`S3 getObject failed (${res.status})`);
      const buf = Buffer.from(await res.arrayBuffer());
      return encrypted ? decryptBuffer(buf) : buf;
    },

    async deleteObject(storageKey) {
      const url = objectUrl(s3Bucket, storageKey);
      const headers = signHeaders({ method: 'DELETE', url, payloadHash: sha256Hex('') });
      await fetch(url, { method: 'DELETE', headers }).catch(() => {});
    },

    async putWormObject(storageKey, buffer, { retainDays = 3650 } = {}) {
      const url = objectUrl(s3WormBucket, storageKey);
      const retainUntil = new Date(Date.now() + retainDays * 86_400_000).toISOString();
      const headers = signHeaders({
        method: 'PUT',
        url,
        payloadHash: sha256Hex(buffer),
        extraHeaders: {
          'content-type': 'application/json',
          'x-amz-object-lock-mode': 'COMPLIANCE',
          'x-amz-object-lock-retain-until-date': retainUntil,
        },
      });
      const res = await fetch(url, { method: 'PUT', headers, body: buffer });
      if (!res.ok) throw new Error(`S3 putWormObject failed (${res.status})`);
      return { backend: 's3-worm', storageKey, retainUntil };
    },

    async getWormObject(storageKey) {
      const url = objectUrl(s3WormBucket, storageKey);
      const headers = signHeaders({ method: 'GET', url, payloadHash: sha256Hex('') });
      const res = await fetch(url, { method: 'GET', headers });
      if (!res.ok) throw new Error(`S3 getWormObject failed (${res.status})`);
      return Buffer.from(await res.arrayBuffer());
    },

    async createPresignedUploadUrl(storageKey, { expiresSeconds = presignTtlSeconds } = {}) {
      return {
        url: presign({ method: 'PUT', bucket: s3Bucket, key: storageKey, expiresSeconds }),
        method: 'PUT',
        storageKey,
        expiresIn: expiresSeconds,
      };
    },
  };
}
