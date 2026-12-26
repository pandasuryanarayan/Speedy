import config from '../../config.js';
import { all, get, run } from '../../db/index.js';
import { hmacSha256 } from '../../lib/crypto.js';
import { newId } from '../../lib/ids.js';
import { assertPublicUrl } from '../../lib/safe-fetch.js';
import { audit } from '../../lib/audit.js';
import logger from '../../lib/logger.js';
import { recordUsage } from '../usage/service.js';

/**
 * Outbound signed webhook delivery with SSRF guard, exponential backoff,
 * circuit breaker (auto-pauses failing endpoints), dead-letter queue, and replay.
 */
export async function queueWebhookEvent(providerId, eventType, data) {
  if (!providerId) return null;
  const provider = await get(
    'SELECT id, webhook_url, webhook_secret, webhook_paused_at, status FROM providers WHERE id = ?',
    [providerId],
  );
  if (!provider || !provider.webhook_url || provider.webhook_paused_at || provider.status !== 'active') {
    return null;
  }

  const eventId = newId();
  const deliveryId = newId();
  const payload = JSON.stringify({
    id: eventId,
    type: eventType,
    providerId,
    timestamp: Date.now(),
    data,
  });

  await run(
    `INSERT INTO webhook_deliveries
       (id, provider_id, event_id, event_type, url, payload, status, attempts, next_retry_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, 0, ?)`,
    [deliveryId, providerId, eventId, eventType, provider.webhook_url, payload, Date.now()],
  );
  return { deliveryId, eventId };
}

export function signWebhookPayload(secret, timestamp, rawBody) {
  const sig = hmacSha256(secret || '', `${timestamp}.${rawBody}`);
  return `t=${timestamp},v1=${sig}`;
}

export async function deliverWebhook(deliveryId, { skipSsrfCheck = false } = {}) {
  const row = await get('SELECT * FROM webhook_deliveries WHERE id = ?', [deliveryId]);
  if (!row) return null;

  const provider = await get('SELECT id, webhook_secret, webhook_failures FROM providers WHERE id = ?', [row.provider_id]);
  if (!provider) return null;

  const timestamp = Math.floor(Date.now() / 1000);
  const signature = signWebhookPayload(provider.webhook_secret || '', timestamp, row.payload);
  const attempts = Number(row.attempts) + 1;

  try {
    if (!skipSsrfCheck && config.isProd) {
      await assertPublicUrl(row.url);
    } else if (!skipSsrfCheck && !config.isTest) {
      await assertPublicUrl(row.url);
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.webhooks.timeoutMs);
    let res;
    try {
      res = await fetch(row.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'Speedy-Webhooks/2.0',
          'x-speedy-event': row.event_type,
          'x-speedy-event-id': row.event_id,
          'x-speedy-timestamp': String(timestamp),
          'x-speedy-signature': signature,
        },
        body: row.payload,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    if (res.ok) {
      await run(
        "UPDATE webhook_deliveries SET status = 'delivered', attempts = ?, last_status_code = ?, last_error = NULL, delivered_at = ? WHERE id = ?",
        [attempts, res.status, Date.now(), deliveryId],
      );
      await run('UPDATE providers SET webhook_failures = 0 WHERE id = ?', [row.provider_id]);
      await recordUsage(row.provider_id, 'webhook_delivery', { delta: 1 });
      return { delivered: true, statusCode: res.status };
    }
    throw new Error(`HTTP ${res.status}`);
  } catch (err) {
    const isDead = attempts >= config.webhooks.maxAttempts;
    const backoffMs = Math.min(3_600_000, 5_000 * 2 ** attempts);
    await run(
      'UPDATE webhook_deliveries SET status = ?, attempts = ?, last_error = ?, next_retry_at = ? WHERE id = ?',
      [isDead ? 'dead_letter' : 'failed', attempts, String(err?.message || err).slice(0, 500), Date.now() + backoffMs, deliveryId],
    );

    const totalFailures = Number(provider.webhook_failures || 0) + 1;
    if (totalFailures >= config.webhooks.circuitBreakerThreshold) {
      await run('UPDATE providers SET webhook_failures = ?, webhook_paused_at = ? WHERE id = ?', [
        totalFailures,
        Date.now(),
        row.provider_id,
      ]);
      await audit('webhook.circuit_opened', { providerId: row.provider_id, meta: { url: row.url, totalFailures } });
      logger.warn({ providerId: row.provider_id, url: row.url }, 'webhook circuit breaker opened');
    } else {
      await run('UPDATE providers SET webhook_failures = ? WHERE id = ?', [totalFailures, row.provider_id]);
    }
    return { delivered: false, error: String(err?.message || err), deadLetter: isDead };
  }
}

export async function processPendingWebhooks(limit = 25) {
  const now = Date.now();
  const rows = await all(
    `SELECT id FROM webhook_deliveries
     WHERE status IN ('pending', 'failed') AND next_retry_at <= ?
     ORDER BY created_at ASC LIMIT ?`,
    [now, limit],
  );
  const results = [];
  for (const row of rows) {
    results.push(await deliverWebhook(row.id));
  }
  return results;
}

export async function listDeliveries(providerId, { status = 'all', limit = 50 } = {}) {
  const rows = await all(
    `SELECT id, event_id, event_type, url, status, attempts, last_status_code, last_error, created_at, delivered_at
     FROM webhook_deliveries
     WHERE provider_id = ? AND (? = 'all' OR status = ?)
     ORDER BY created_at DESC LIMIT ?`,
    [providerId, status, status, Math.min(limit, 200)],
  );
  return rows.map((r) => ({
    id: r.id,
    eventId: r.event_id,
    eventType: r.event_type,
    url: r.url,
    status: r.status,
    attempts: Number(r.attempts),
    lastStatusCode: r.last_status_code,
    lastError: r.last_error,
    createdAt: r.created_at,
    deliveredAt: r.delivered_at,
  }));
}

export async function replayDelivery(providerId, deliveryId) {
  const row = await get('SELECT * FROM webhook_deliveries WHERE id = ? AND provider_id = ?', [deliveryId, providerId]);
  if (!row) return null;
  await run("UPDATE webhook_deliveries SET status = 'pending', next_retry_at = 0 WHERE id = ?", [deliveryId]);
  await run('UPDATE providers SET webhook_paused_at = NULL, webhook_failures = 0 WHERE id = ?', [providerId]);
  return deliverWebhook(deliveryId);
}
