import { newId } from './ids.js';
import { get, run } from '../db/index.js';
import { computeAuditHash, GENESIS_HASH } from './crypto.js';
import logger from './logger.js';
import { sendAlert, shouldAlert } from './alerts.js';

let lastHashCache = null;

/**
 * Security- and compliance-relevant events with tamper-evident hash chaining.
 * Never put secrets or message bodies in here.
 */
export async function audit(action, { userId = null, providerId = null, actorRole = null, req = null, meta = null } = {}) {
  const now = Date.now();
  const id = newId();
  const ip = req?.ip ?? null;
  const userAgent = req?.get?.('user-agent')?.slice(0, 255) ?? null;
  const metaJson = meta ? JSON.stringify(meta).slice(0, 2000) : null;
  const resolvedProviderId = providerId ?? req?.provider?.id ?? req?.user?.provider_id ?? null;
  const resolvedActorRole = actorRole ?? req?.user?.role ?? null;

  try {
    let prevHash = lastHashCache;
    if (!prevHash) {
      const latest = await get('SELECT entry_hash FROM audit_log WHERE entry_hash IS NOT NULL ORDER BY created_at DESC LIMIT 1');
      prevHash = latest?.entry_hash || GENESIS_HASH;
    }
    const entryHash = computeAuditHash({
      prevHash,
      id,
      userId,
      providerId: resolvedProviderId,
      actorRole: resolvedActorRole,
      action,
      ip,
      meta: metaJson,
      createdAt: now,
    });
    await run(
      `INSERT INTO audit_log (id, user_id, provider_id, actor_role, action, ip, user_agent, meta, prev_hash, entry_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id, userId, resolvedProviderId, resolvedActorRole, action, ip, userAgent, metaJson, prevHash, entryHash, now],
    );
    lastHashCache = entryHash;
  } catch (err) {
    logger.warn({ err, action }, 'failed to write audit entry');
  }

  logger.info({ action, userId, providerId: resolvedProviderId, actorRole: resolvedActorRole, ip }, 'audit');
  if (shouldAlert(action)) {
    void sendAlert(action, { userId, ip, meta: meta ?? null });
  }
}

export function resetAuditHashCache() {
  lastHashCache = null;
}
