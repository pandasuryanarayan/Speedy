import config from '../../config.js';
import { all, get, insertIgnore, run } from '../../db/index.js';
import { audit } from '../../lib/audit.js';
import { randomToken, sha256 } from '../../lib/crypto.js';
import { toProviderDTO } from '../../lib/dto.js';
import { conflict, notFound } from '../../lib/errors.js';
import { newId } from '../../lib/ids.js';
import { invalidateOriginCache } from '../../middleware/security.js';
import { bus, EVENTS } from '../../realtime/bus.js';

const DEFAULT_FLAGS = {
  groups: true,
  channels: true,
  reactions: true,
  attachments: true,
  calls: true,
  bots: true,
  crossProvider: config.security.globalCrossProviderDefault,
};

function makeApiKey(prefix = 'sk_live') {
  const secret = `${prefix}_${randomToken(24)}`;
  return { raw: secret, hash: sha256(secret), prefix: secret.slice(0, 12) };
}

export async function createProvider(input, actor = {}) {
  const existing = await get('SELECT id FROM providers WHERE slug = ? OR domain = ?', [input.slug, input.domain]);
  if (existing) throw conflict('A provider with that slug or domain already exists');

  const id = newId();
  const now = Date.now();
  const primary = makeApiKey(input.isSandbox ? 'sk_test' : 'sk_live');
  const sandbox = makeApiKey('sk_test');
  const webhookSecret = `whsec_${randomToken(24)}`;
  const flags = { ...DEFAULT_FLAGS, ...(input.featureFlags || {}) };

  await run(
    `INSERT INTO providers (
       id, slug, name, domain, auth_mode, status, plan_tier,
       api_key_primary_hash, api_key_secondary_hash, api_key_prefix, sandbox_key_hash,
       is_sandbox, allowed_origins, webhook_url, webhook_secret,
       max_connections, rate_limit_rpm, max_upload_bytes, max_group_members,
       cross_provider_enabled, feature_flags, push_config, retention_days, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?)`,
    [
      id,
      input.slug,
      input.name,
      input.domain,
      input.authMode || 'hosted',
      input.planTier || 'standard',
      primary.hash,
      primary.prefix,
      sandbox.hash,
      input.isSandbox ? 1 : 0,
      JSON.stringify(input.allowedOrigins || []),
      input.webhookUrl ?? null,
      webhookSecret,
      input.maxConnections ?? 10000,
      input.rateLimitRpm ?? 600,
      input.maxUploadBytes ?? config.maxUploadBytes,
      input.maxGroupMembers ?? config.maxGroupMembers,
      input.crossProviderEnabled === false ? 0 : 1,
      JSON.stringify(flags),
      input.retentionDays ?? null,
      now,
      now,
    ],
  );

  invalidateOriginCache();
  await audit('admin.provider_created', {
    userId: actor.userId,
    providerId: id,
    actorRole: actor.role,
    req: actor.req,
    meta: { slug: input.slug, domain: input.domain, authMode: input.authMode || 'hosted' },
  });

  const row = await get('SELECT * FROM providers WHERE id = ?', [id]);
  return {
    provider: toProviderDTO(row, { includeSecrets: true }),
    credentials: {
      apiKey: primary.raw,
      sandboxKey: sandbox.raw,
      webhookSecret,
      note: 'Store these securely now; raw keys are hashed and will not be shown again.',
    },
  };
}

export async function listProviders() {
  const rows = await all('SELECT * FROM providers ORDER BY created_at ASC');
  return rows.map((r) => toProviderDTO(r, { includeSecrets: true }));
}

export async function getProvider(idOrSlug) {
  const row = await get('SELECT * FROM providers WHERE id = ? OR slug = ? OR domain = ?', [idOrSlug, idOrSlug, idOrSlug]);
  if (!row) throw notFound('Provider not found');
  return row;
}

export async function getProviderDTO(idOrSlug) {
  return toProviderDTO(await getProvider(idOrSlug), { includeSecrets: true });
}

export async function updateProvider(providerId, input, actor = {}) {
  const existing = await getProvider(providerId);
  const fields = [];
  const args = [];

  const map = {
    name: ['name', input.name],
    authMode: ['auth_mode', input.authMode],
    status: ['status', input.status],
    planTier: ['plan_tier', input.planTier],
    webhookUrl: ['webhook_url', input.webhookUrl],
    maxConnections: ['max_connections', input.maxConnections],
    rateLimitRpm: ['rate_limit_rpm', input.rateLimitRpm],
    maxUploadBytes: ['max_upload_bytes', input.maxUploadBytes],
    maxGroupMembers: ['max_group_members', input.maxGroupMembers],
    retentionDays: ['retention_days', input.retentionDays],
  };

  for (const [, [col, val]] of Object.entries(map)) {
    if (val !== undefined) {
      fields.push(`${col} = ?`);
      args.push(val);
    }
  }
  if (input.allowedOrigins !== undefined) {
    fields.push('allowed_origins = ?');
    args.push(JSON.stringify(input.allowedOrigins));
  }
  if (input.crossProviderEnabled !== undefined) {
    fields.push('cross_provider_enabled = ?');
    args.push(input.crossProviderEnabled ? 1 : 0);
  }
  if (input.featureFlags !== undefined) {
    const merged = { ...DEFAULT_FLAGS, ...JSON.parse(existing.feature_flags || '{}'), ...input.featureFlags };
    fields.push('feature_flags = ?');
    args.push(JSON.stringify(merged));
  }
  if (input.pushConfig !== undefined) {
    const merged = { ...JSON.parse(existing.push_config || '{}'), ...input.pushConfig };
    fields.push('push_config = ?');
    args.push(JSON.stringify(merged));
  }
  if (input.webhookUrl !== undefined) {
    fields.push('webhook_paused_at = NULL, webhook_failures = 0');
  }

  if (fields.length) {
    fields.push('updated_at = ?');
    args.push(Date.now(), existing.id);
    await run(`UPDATE providers SET ${fields.join(', ')} WHERE id = ?`, args);
  }

  invalidateOriginCache();

  if (input.status === 'suspended' && existing.status !== 'suspended') {
    bus.emit(EVENTS.PROVIDER_SUSPENDED, { providerId: existing.id });
    await audit('admin.provider_suspended', { userId: actor.userId, providerId: existing.id, actorRole: actor.role, req: actor.req });
  } else if (input.status === 'active' && existing.status === 'suspended') {
    await audit('admin.provider_resumed', { userId: actor.userId, providerId: existing.id, actorRole: actor.role, req: actor.req });
  } else {
    await audit('provider.updated', { userId: actor.userId, providerId: existing.id, actorRole: actor.role, req: actor.req, meta: { fields: Object.keys(input) } });
  }

  return toProviderDTO(await getProvider(existing.id), { includeSecrets: true });
}

/**
 * Dual-key zero-downtime rotation: moves current primary to secondary and mints
 * a new primary key so running provider backends never drop requests.
 */
export async function rotateApiKey(providerId, actor = {}) {
  const existing = await getProvider(providerId);
  const next = makeApiKey(existing.is_sandbox ? 'sk_test' : 'sk_live');
  await run(
    `UPDATE providers
       SET api_key_secondary_hash = api_key_primary_hash,
           api_key_primary_hash = ?,
           api_key_prefix = ?,
           updated_at = ?
     WHERE id = ?`,
    [next.hash, next.prefix, Date.now(), existing.id],
  );
  await audit('provider.api_key_rotated', { userId: actor.userId, providerId: existing.id, actorRole: actor.role, req: actor.req });
  return {
    providerId: existing.id,
    apiKey: next.raw,
    apiKeyPrefix: next.prefix,
    note: 'Previous primary key remains active as secondary until the next rotation or revoke.',
  };
}

export async function revokeSecondaryKey(providerId, actor = {}) {
  const existing = await getProvider(providerId);
  await run('UPDATE providers SET api_key_secondary_hash = NULL, updated_at = ? WHERE id = ?', [Date.now(), existing.id]);
  await audit('provider.secondary_key_revoked', { userId: actor.userId, providerId: existing.id, actorRole: actor.role, req: actor.req });
  return { revoked: true };
}

export async function rotateWebhookSecret(providerId, actor = {}) {
  const existing = await getProvider(providerId);
  const secret = `whsec_${randomToken(24)}`;
  await run('UPDATE providers SET webhook_secret = ?, updated_at = ? WHERE id = ?', [secret, Date.now(), existing.id]);
  await audit('provider.webhook_secret_rotated', { userId: actor.userId, providerId: existing.id, actorRole: actor.role, req: actor.req });
  return { providerId: existing.id, webhookSecret: secret };
}

export async function rotateSandboxKey(providerId, actor = {}) {
  const existing = await getProvider(providerId);
  const next = makeApiKey('sk_test');
  await run('UPDATE providers SET sandbox_key_hash = ?, updated_at = ? WHERE id = ?', [next.hash, Date.now(), existing.id]);
  await audit('provider.sandbox_key_rotated', { userId: actor.userId, providerId: existing.id, actorRole: actor.role, req: actor.req });
  return {
    providerId: existing.id,
    sandboxKey: next.raw,
    note: 'Store this sandbox key securely now; raw keys are hashed and will not be shown again.',
  };
}

export async function listPublicProviders() {
  const rows = await all(
    `SELECT id, slug, name, domain, auth_mode, cross_provider_enabled
     FROM providers WHERE status = 'active' ORDER BY created_at ASC`,
  );
  return rows.map((r) => ({
    id: r.id,
    slug: r.slug,
    name: r.name,
    domain: r.domain,
    authMode: r.auth_mode,
    crossProviderEnabled: Boolean(r.cross_provider_enabled),
  }));
}

export async function listMyProviders(user) {
  if (!user) return [];
  if (['super_admin', 'master_admin'].includes(user.role)) {
    const rows = await all('SELECT * FROM providers ORDER BY created_at ASC');
    return rows.map((r) => ({
      id: r.id,
      providerId: r.id,
      slug: r.slug,
      name: r.name,
      domain: r.domain,
      authMode: r.auth_mode,
      status: r.status,
      planTier: r.plan_tier,
      role: 'platform_override',
    }));
  }
  const rows = await all(
    `SELECT p.*, pm.role AS member_role
     FROM provider_members pm
     JOIN providers p ON p.id = pm.provider_id
     WHERE pm.user_id = ?
     ORDER BY p.created_at ASC`,
    [user.id],
  );
  return rows.map((r) => ({
    id: r.id,
    providerId: r.id,
    slug: r.slug,
    name: r.name,
    domain: r.domain,
    authMode: r.auth_mode,
    status: r.status,
    planTier: r.plan_tier,
    role: r.member_role,
  }));
}

export async function addProviderMember(providerId, userIdOrHandle, role, actor = {}) {
  const provider = await getProvider(providerId);
  let user;
  if (typeof userIdOrHandle === 'string' && userIdOrHandle.includes('@')) {
    const handle = userIdOrHandle.replace(/^@/, '').trim().toLowerCase();
    user = await get('SELECT id, username, global_handle FROM users WHERE global_handle = ?', [handle]);
  } else {
    user = await get('SELECT id, username, global_handle FROM users WHERE id = ?', [userIdOrHandle]);
  }
  if (!user) throw notFound('User not found');

  const sql = insertIgnore('provider_members', ['provider_id', 'user_id', 'role', 'created_at'], ['provider_id', 'user_id']);
  await run(sql, [provider.id, user.id, role, Date.now()]);
  await run('UPDATE provider_members SET role = ? WHERE provider_id = ? AND user_id = ?', [role, provider.id, user.id]);
  await audit('provider.member_assigned', {
    userId: actor.userId,
    providerId: provider.id,
    actorRole: actor.role,
    req: actor.req,
    meta: { targetUserId: user.id, role },
  });
  return { providerId: provider.id, userId: user.id, globalHandle: user.global_handle, role };
}

export async function listProviderMembers(providerId) {
  const rows = await all(
    `SELECT pm.role, pm.created_at, u.id, u.username, u.global_handle, u.display_name
     FROM provider_members pm JOIN users u ON u.id = pm.user_id
     WHERE pm.provider_id = ? ORDER BY pm.created_at ASC`,
    [providerId],
  );
  return rows.map((r) => ({
    userId: r.id,
    username: r.username,
    globalHandle: r.global_handle,
    displayName: r.display_name,
    role: r.role,
    createdAt: r.created_at,
  }));
}

export async function removeProviderMember(providerId, userId, actor = {}) {
  await run('DELETE FROM provider_members WHERE provider_id = ? AND user_id = ?', [providerId, userId]);
  await audit('provider.member_removed', {
    userId: actor.userId,
    providerId,
    actorRole: actor.role,
    req: actor.req,
    meta: { targetUserId: userId },
  });
  return { removed: true };
}
