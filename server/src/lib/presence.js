import config from '../config.js';
import logger from './logger.js';

/**
 * Presence registry supporting both in-memory single-node and Redis-backed
 * multi-instance deployments, isolated per `providerId:userId` plus a fast
 * user-level online view.
 */
const connections = new Map(); // userId -> count
const providerConnections = new Map(); // providerId -> count
const userProvider = new Map(); // userId -> providerId
let redisClient = null;

export async function initPresenceStore() {
  if (!config.redisUrl || redisClient) return;
  try {
    const { createClient } = await import('redis');
    const client = createClient({ url: config.redisUrl });
    client.on('error', (err) => logger.warn({ err: err.message }, 'redis presence error'));
    await client.connect();
    redisClient = client;
    logger.info('redis presence store connected');
  } catch (err) {
    logger.warn({ err: err.message }, 'redis presence unavailable, falling back to in-memory');
  }
}

export async function closePresenceStore() {
  if (redisClient) {
    await redisClient.quit().catch(() => {});
    redisClient = null;
  }
}

export function markOnline(userId, providerId = 'default') {
  const next = (connections.get(userId) || 0) + 1;
  connections.set(userId, next);
  userProvider.set(userId, providerId);
  providerConnections.set(providerId, (providerConnections.get(providerId) || 0) + 1);
  if (redisClient) {
    void redisClient.hIncrBy(`speedy:presence:${providerId}`, userId, 1).catch(() => {});
  }
  return next === 1;
}

export function markOffline(userId, providerId = null) {
  const pid = providerId || userProvider.get(userId) || 'default';
  const current = connections.get(userId) || 0;
  const provCount = providerConnections.get(pid) || 0;
  if (provCount <= 1) providerConnections.delete(pid);
  else providerConnections.set(pid, provCount - 1);

  if (redisClient) {
    void redisClient.hIncrBy(`speedy:presence:${pid}`, userId, -1).then((val) => {
      if (val <= 0) return redisClient.hDel(`speedy:presence:${pid}`, userId);
    }).catch(() => {});
  }

  if (current <= 1) {
    connections.delete(userId);
    userProvider.delete(userId);
    return current > 0;
  }
  connections.set(userId, current - 1);
  return false;
}

export const isOnline = (userId) => (connections.get(userId) || 0) > 0;

export const providerConnectionCount = (providerId) => providerConnections.get(providerId) || 0;

export const totalConnections = () => {
  let sum = 0;
  for (const c of connections.values()) sum += c;
  return sum;
};

export function onlineAmong(userIds = []) {
  return userIds.filter((id) => isOnline(id));
}
