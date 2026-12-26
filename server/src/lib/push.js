import webpush from 'web-push';
import config, { DEFAULT_PROVIDER_ID } from '../config.js';
import { all, get, run } from '../db/index.js';
import { newId } from './ids.js';
import logger from './logger.js';

export const isPushConfigured = () => Boolean(config.push.publicKey && config.push.privateKey);

function parsePushConfig(raw) {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return {};
  }
}

export async function getPushConfigForProvider(providerId) {
  if (providerId) {
    const prov = await get('SELECT push_config, name FROM providers WHERE id = ?', [providerId]);
    const cfg = parsePushConfig(prov?.push_config);
    if (cfg.vapidPublicKey && cfg.vapidPrivateKey) {
      return {
        enabled: true,
        publicKey: cfg.vapidPublicKey,
        privateKey: cfg.vapidPrivateKey,
        subject: cfg.vapidSubject || config.push.subject,
        appName: prov.name || 'Speedy',
        custom: true,
      };
    }
  }
  return {
    enabled: isPushConfigured(),
    publicKey: config.push.publicKey || null,
    privateKey: config.push.privateKey || null,
    subject: config.push.subject,
    appName: 'Speedy',
    custom: false,
  };
}

export async function saveSubscription(userId, subscription, { providerId = DEFAULT_PROVIDER_ID, platform = 'web', deviceToken = null } = {}) {
  if (!subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) return null;
  const existing = await get('SELECT id FROM push_subscriptions WHERE endpoint = ?', [subscription.endpoint]);
  if (existing) {
    await run(
      'UPDATE push_subscriptions SET user_id = ?, provider_id = ?, platform = ?, device_token = ?, p256dh = ?, auth = ? WHERE id = ?',
      [userId, providerId, platform, deviceToken, subscription.keys.p256dh, subscription.keys.auth, existing.id],
    );
    return { id: existing.id };
  }
  const id = newId();
  await run(
    'INSERT INTO push_subscriptions (id, user_id, provider_id, platform, device_token, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [id, userId, providerId, platform, deviceToken, subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth, Date.now()],
  );
  return { id };
}

export async function removeSubscription(userId, endpoint) {
  await run('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?', [endpoint, userId]);
}

/** Sends Web Push notifications using each recipient provider's own VAPID keys when configured. */
export async function pushToUsers(userIds, payload) {
  if (!userIds.length) return { sent: 0 };

  const placeholders = userIds.map(() => '?').join(',');
  const subs = await all(`SELECT * FROM push_subscriptions WHERE user_id IN (${placeholders})`, userIds);
  if (!subs.length) return { sent: 0 };

  const cfgCache = new Map();
  let sent = 0;

  await Promise.all(
    subs.map(async (sub) => {
      try {
        if (!cfgCache.has(sub.provider_id)) {
          cfgCache.set(sub.provider_id, await getPushConfigForProvider(sub.provider_id));
        }
        const cfg = cfgCache.get(sub.provider_id);
        if (!cfg.enabled) return;

        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          JSON.stringify({ ...payload, appName: cfg.appName }),
          {
            TTL: 3600,
            vapidDetails: {
              subject: cfg.subject,
              publicKey: cfg.publicKey,
              privateKey: cfg.privateKey,
            },
          },
        );
        sent += 1;
      } catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) {
          await run('DELETE FROM push_subscriptions WHERE id = ?', [sub.id]);
        } else {
          logger.warn({ err: err.message, providerId: sub.provider_id }, 'push delivery failed');
        }
      }
    }),
  );

  return { sent };
}
