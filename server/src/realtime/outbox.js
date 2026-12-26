import config from '../config.js';
import { all, run } from '../db/index.js';
import { newId } from '../lib/ids.js';
import logger from '../lib/logger.js';
import { bus, EVENTS } from './bus.js';

/**
 * Transactional Outbox helper & background relay worker.
 * Domain services call `recordOutboxEvent(tx, ...)` inside the SAME database
 * transaction as the message write so events are never lost if a process or
 * Redis broker crashes between DB commit and fan-out.
 */
export async function recordOutboxEvent(t, { eventType, providerId = null, chatId = null, payload }) {
  const id = newId();
  const now = Date.now();
  await t.execute({
    sql: `INSERT INTO outbox_events (id, event_type, provider_id, chat_id, payload, status, attempts, next_retry_at, created_at)
          VALUES (?, ?, ?, ?, ?, 'pending', 0, 0, ?)`,
    args: [id, eventType, providerId, chatId, JSON.stringify(payload), now],
  });
  return id;
}

let timer = null;
let webhookTimer = null;
let draining = false;
let webhookDraining = false;
let redisStreamClient = null;
const handlers = new Set();

export function onOutboxEvent(handler) {
  handlers.add(handler);
  return () => handlers.delete(handler);
}

async function runWebhookDrain(limit = 25) {
  if (webhookDraining) return [];
  webhookDraining = true;
  try {
    const { processPendingWebhooks } = await import('../modules/webhooks/service.js');
    return await processPendingWebhooks(limit);
  } catch (err) {
    logger.warn({ err: err?.message }, 'webhook delivery drain failed');
    return [];
  } finally {
    webhookDraining = false;
  }
}

export async function drainOnce({ outboxLimit = 50, webhookLimit = 25, includeWebhooks = true } = {}) {
  const outboxProcessed = await drainOutboxBatch(outboxLimit);
  const webhookResults = includeWebhooks ? await runWebhookDrain(webhookLimit) : [];
  return { outboxProcessed, webhookCount: webhookResults.length };
}

export async function drainOutboxBatch(limit = 50) {
  if (draining) return 0;
  draining = true;
  let processed = 0;
  try {
    const now = Date.now();
    const rows = await all(
      `SELECT * FROM outbox_events
       WHERE status = 'pending' AND next_retry_at <= ?
       ORDER BY created_at ASC LIMIT ?`,
      [now, limit],
    );

    for (const row of rows) {
      let payload;
      try {
        payload = JSON.parse(row.payload);
      } catch {
        await run("UPDATE outbox_events SET status = 'failed', last_error = 'Invalid JSON payload' WHERE id = ?", [row.id]);
        continue;
      }

      try {
        if (redisStreamClient) {
          await redisStreamClient.xAdd('speedy:outbox', '*', {
            id: row.id,
            eventType: row.event_type,
            providerId: row.provider_id || '',
            chatId: row.chat_id || '',
            payload: row.payload,
          });
        }
        for (const handler of handlers) {
          await handler({ id: row.id, eventType: row.event_type, providerId: row.provider_id, chatId: row.chat_id, payload });
        }
        await run("UPDATE outbox_events SET status = 'published', published_at = ? WHERE id = ?", [Date.now(), row.id]);
        processed += 1;
      } catch (err) {
        const attempts = Number(row.attempts) + 1;
        const failed = attempts >= 5;
        const backoffMs = Math.min(60_000, 1000 * 2 ** attempts);
        await run(
          'UPDATE outbox_events SET status = ?, attempts = ?, next_retry_at = ?, last_error = ? WHERE id = ?',
          [failed ? 'failed' : 'pending', attempts, Date.now() + backoffMs, String(err?.message || err).slice(0, 500), row.id],
        );
        logger.warn({ err: err?.message, outboxId: row.id, attempts }, 'outbox relay attempt failed');
      }
    }
  } finally {
    draining = false;
  }
  return processed;
}

export async function startOutboxWorker() {
  if (timer) return;
  if (config.redisUrl && !redisStreamClient) {
    try {
      const { createClient } = await import('redis');
      const client = createClient({ url: config.redisUrl });
      client.on('error', (err) => logger.warn({ err: err.message }, 'redis outbox stream error'));
      await client.connect();
      redisStreamClient = client;
      logger.info('outbox redis stream publisher connected');
    } catch (err) {
      logger.warn({ err: err.message }, 'redis outbox unavailable, continuing with DB relay');
    }
  }

  bus.on(EVENTS.OUTBOX_COMMITTED, () => {
    void drainOutboxBatch();
  });

  timer = setInterval(() => {
    void drainOutboxBatch();
  }, config.webhooks.pollIntervalMs);
  if (timer.unref) timer.unref();

  // Keep unit tests deterministic by only running background HTTP webhook sweeps outside test mode.
  if (!config.isTest) {
    const webhookInterval = Math.max(1000, config.webhooks.pollIntervalMs * 4);
    webhookTimer = setInterval(() => {
      void runWebhookDrain();
    }, webhookInterval);
    if (webhookTimer.unref) webhookTimer.unref();
  }
}

export async function stopOutboxWorker() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  if (webhookTimer) {
    clearInterval(webhookTimer);
    webhookTimer = null;
  }
  if (redisStreamClient) {
    await redisStreamClient.quit().catch(() => {});
    redisStreamClient = null;
  }
}
