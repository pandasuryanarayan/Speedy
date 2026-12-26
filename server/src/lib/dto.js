import { isOnline } from './presence.js';
import { signAttachmentUrl } from './signed.js';

function safeJson(raw, fallback = null) {
  if (raw == null) return fallback;
  if (typeof raw === 'object') return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/**
 * A URL the browser can load directly (img src, download link). It carries a
 * short-lived signature bound to the viewer because those elements cannot send
 * an Authorization header.
 */
export function attachmentUrl(id, viewerId = null) {
  if (!id) return null;
  const token = viewerId ? signAttachmentUrl(id, viewerId) : null;
  return token ? `/v1/attachments/${id}?t=${token}` : `/v1/attachments/${id}`;
}

export function toProviderDTO(row, { includeSecrets = false } = {}) {
  if (!row) return null;
  const dto = {
    id: row.id,
    slug: row.slug,
    name: row.name,
    domain: row.domain,
    authMode: row.auth_mode,
    status: row.status,
    planTier: row.plan_tier,
    apiKeyPrefix: row.api_key_prefix ?? null,
    isSandbox: Boolean(row.is_sandbox),
    allowedOrigins: safeJson(row.allowed_origins, []),
    webhookUrl: row.webhook_url ?? null,
    webhookFailures: Number(row.webhook_failures ?? 0),
    webhookPausedAt: row.webhook_paused_at ?? null,
    maxConnections: Number(row.max_connections ?? 10000),
    rateLimitRpm: Number(row.rate_limit_rpm ?? 600),
    maxUploadBytes: Number(row.max_upload_bytes ?? 10485760),
    maxGroupMembers: Number(row.max_group_members ?? 256),
    crossProviderEnabled: Boolean(row.cross_provider_enabled),
    featureFlags: safeJson(row.feature_flags, {}),
    pushConfigured: Boolean(safeJson(row.push_config, {})?.vapidPublicKey || safeJson(row.push_config, {})?.fcmProjectId),
    pushMeta: (() => {
      const pc = safeJson(row.push_config, {});
      return {
        vapidPublicKey: pc?.vapidPublicKey || '',
        vapidSubject: pc?.vapidSubject || '',
        fcmProjectId: pc?.fcmProjectId || '',
        apnsTopic: pc?.apnsTopic || '',
        hasVapidPrivateKey: Boolean(pc?.vapidPrivateKey),
      };
    })(),
    retentionDays: row.retention_days ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  if (includeSecrets) {
    dto.hasPrimaryKey = Boolean(row.api_key_primary_hash);
    dto.hasSecondaryKey = Boolean(row.api_key_secondary_hash);
    dto.hasSandboxKey = Boolean(row.sandbox_key_hash);
    dto.hasWebhookSecret = Boolean(row.webhook_secret);
  }
  return dto;
}

export function toUserDTO(row, { self = false, viewerId = null } = {}) {
  if (!row) return null;
  const dto = {
    id: row.id,
    providerId: row.provider_id ?? null,
    username: row.username,
    globalHandle: row.global_handle ?? `${row.username}@speedy.local`,
    userType: row.user_type || 'user',
    displayName: row.display_name,
    about: row.about ?? '',
    avatarUrl: attachmentUrl(row.avatar_attachment_id, viewerId ?? row.id),
    online: isOnline(row.id),
    lastSeenAt: row.last_seen_at ?? null,
  };
  if (self) {
    dto.role = row.role;
    dto.externalUserId = row.external_user_id ?? null;
    dto.locale = row.locale || 'en';
    dto.createdAt = row.created_at;
    dto.email = row.email ?? null;
    dto.emailVerified = Boolean(row.email_verified_at);
    dto.mfaEnabled = Boolean(row.totp_enabled_at);
    dto.pinSet = Boolean(row.pin_hash);
  }
  return dto;
}

export function toAttachmentDTO(row, viewerId = null) {
  if (!row) return null;
  const mime = row.mime || 'application/octet-stream';
  return {
    id: row.id,
    providerId: row.provider_id ?? null,
    name: row.original_name,
    mime,
    size: Number(row.size),
    sha256: row.sha256 ?? null,
    storageBackend: row.storage_backend || 'local',
    url: attachmentUrl(row.id, viewerId ?? row.owner_id),
    isImage: mime.startsWith('image/'),
  };
}

export function toMessageDTO(row, extras = {}, viewerId = null) {
  const {
    sender = null,
    attachment = null,
    replyTo = null,
    reactions = [],
    receipts = null,
    clientId,
    mentions = [],
    mentionsMe = false,
  } = extras;
  return {
    id: row.id,
    chatId: row.chat_id,
    seq: Number(row.seq),
    type: row.type,
    contentType: row.content_type || row.type,
    body: row.body ?? '',
    metadata: safeJson(row.metadata, null),
    senderProviderId: row.sender_provider_id ?? null,
    streamStatus: row.stream_status || 'complete',
    messageHash: row.message_hash ?? null,
    prevHash: row.prev_hash ?? null,
    createdAt: row.created_at,
    editedAt: row.edited_at ?? null,
    deletedAt: row.deleted_at ?? null,
    sender: sender
      ? {
          id: sender.id,
          providerId: sender.provider_id ?? null,
          globalHandle: sender.global_handle ?? null,
          userType: sender.user_type || 'user',
          displayName: sender.display_name,
          username: sender.username,
          avatarUrl: attachmentUrl(sender.avatar_attachment_id, viewerId),
        }
      : null,
    attachment,
    replyTo,
    reactions,
    mentions,
    mentionsMe,
    receipts,
    clientId,
  };
}
