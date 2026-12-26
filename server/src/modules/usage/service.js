import { all, get, insertIgnore, run } from '../../db/index.js';
import { newId } from '../../lib/ids.js';
import logger from '../../lib/logger.js';

function todayKey(ts = Date.now()) {
  return new Date(ts).toISOString().slice(0, 10);
}

/**
 * Billing-ready usage metering. Records raw events and maintains fast daily
 * rollups per provider_id without enforcing billing charges yet (Phase 5 ready).
 */
export async function recordUsage(providerId, metric, { userId = null, delta = 1, meta = null } = {}) {
  if (!providerId) return;
  const now = Date.now();
  const day = todayKey(now);

  try {
    await run(
      'INSERT INTO usage_events (id, provider_id, user_id, metric, delta, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [newId(), providerId, userId, metric, delta, meta ? JSON.stringify(meta).slice(0, 500) : null, now],
    );

    const ignoreSql = insertIgnore(
      'provider_usage_daily',
      ['provider_id', 'day', 'active_users', 'messages_sent', 'cross_app_messages', 'storage_bytes', 'webhook_deliveries', 'updated_at'],
      ['provider_id', 'day'],
    );
    await run(ignoreSql, [providerId, day, 0, 0, 0, 0, 0, now]);

    if (metric === 'message_sent') {
      await run(
        'UPDATE provider_usage_daily SET messages_sent = messages_sent + ?, updated_at = ? WHERE provider_id = ? AND day = ?',
        [delta, now, providerId, day],
      );
    } else if (metric === 'cross_app_message') {
      await run(
        'UPDATE provider_usage_daily SET cross_app_messages = cross_app_messages + ?, updated_at = ? WHERE provider_id = ? AND day = ?',
        [delta, now, providerId, day],
      );
    } else if (metric === 'storage_bytes') {
      await run(
        'UPDATE provider_usage_daily SET storage_bytes = storage_bytes + ?, updated_at = ? WHERE provider_id = ? AND day = ?',
        [delta, now, providerId, day],
      );
    } else if (metric === 'webhook_delivery') {
      await run(
        'UPDATE provider_usage_daily SET webhook_deliveries = webhook_deliveries + ?, updated_at = ? WHERE provider_id = ? AND day = ?',
        [delta, now, providerId, day],
      );
    } else if (metric === 'active_user') {
      const row = await get(
        `SELECT COUNT(DISTINCT user_id) AS c FROM usage_events
         WHERE provider_id = ? AND metric = 'active_user' AND created_at >= ?`,
        [providerId, new Date(`${day}T00:00:00.000Z`).getTime()],
      );
      await run(
        'UPDATE provider_usage_daily SET active_users = ?, updated_at = ? WHERE provider_id = ? AND day = ?',
        [Number(row?.c ?? 0), now, providerId, day],
      );
    }
  } catch (err) {
    logger.debug({ err: err.message, providerId, metric }, 'usage metering skipped');
  }
}

export async function getProviderUsage(providerId, { days = 30 } = {}) {
  const sinceDay = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const daily = await all(
    `SELECT day, active_users, messages_sent, cross_app_messages, storage_bytes, webhook_deliveries, updated_at
     FROM provider_usage_daily
     WHERE provider_id = ? AND day >= ?
     ORDER BY day DESC`,
    [providerId, sinceDay],
  );
  const totals = daily.reduce(
    (acc, r) => ({
      messagesSent: acc.messagesSent + Number(r.messages_sent || 0),
      crossAppMessages: acc.crossAppMessages + Number(r.cross_app_messages || 0),
      storageBytes: acc.storageBytes + Number(r.storage_bytes || 0),
      webhookDeliveries: acc.webhookDeliveries + Number(r.webhook_deliveries || 0),
      peakDailyActiveUsers: Math.max(acc.peakDailyActiveUsers, Number(r.active_users || 0)),
    }),
    { messagesSent: 0, crossAppMessages: 0, storageBytes: 0, webhookDeliveries: 0, peakDailyActiveUsers: 0 },
  );
  const sinceMs = new Date(`${sinceDay}T00:00:00.000Z`).getTime();
  const mauRow = await get(
    `SELECT COUNT(DISTINCT user_id) AS c FROM usage_events
     WHERE provider_id = ? AND created_at >= ? AND user_id IS NOT NULL`,
    [providerId, sinceMs],
  );
  totals.monthlyActiveUsers = Number(mauRow?.c ?? 0);

  return {
    providerId,
    windowDays: days,
    totals,
    daily: daily.map((r) => ({
      day: r.day,
      activeUsers: Number(r.active_users || 0),
      messagesSent: Number(r.messages_sent || 0),
      crossAppMessages: Number(r.cross_app_messages || 0),
      storageBytes: Number(r.storage_bytes || 0),
      webhookDeliveries: Number(r.webhook_deliveries || 0),
    })),
  };
}

export async function getPlatformUsageSummary({ days = 30 } = {}) {
  const sinceDay = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const rows = await all(
    `SELECT p.id, p.slug, p.name, p.plan_tier,
            COALESCE(SUM(u.messages_sent), 0) AS messages_sent,
            COALESCE(SUM(u.cross_app_messages), 0) AS cross_app_messages,
            COALESCE(SUM(u.storage_bytes), 0) AS storage_bytes,
            COALESCE(SUM(u.webhook_deliveries), 0) AS webhook_deliveries
     FROM providers p
     LEFT JOIN provider_usage_daily u ON u.provider_id = p.id AND u.day >= ?
     GROUP BY p.id, p.slug, p.name, p.plan_tier
     ORDER BY messages_sent DESC`,
    [sinceDay],
  );
  return rows.map((r) => ({
    providerId: r.id,
    slug: r.slug,
    name: r.name,
    planTier: r.plan_tier,
    messagesSent: Number(r.messages_sent || 0),
    crossAppMessages: Number(r.cross_app_messages || 0),
    storageBytes: Number(r.storage_bytes || 0),
    webhookDeliveries: Number(r.webhook_deliveries || 0),
  }));
}
