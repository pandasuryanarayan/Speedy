import { z } from 'zod';
import { unprocessable } from './errors.js';

/** Parse input with a zod schema, throwing a 422 AppError with field details. */
export function parse(schema, input) {
  const result = schema.safeParse(input ?? {});
  if (!result.success) {
    const details = result.error.issues.map((issue) => ({
      field: issue.path.join('.') || '(root)',
      message: issue.message,
    }));
    throw unprocessable('Please check the highlighted fields', details);
  }
  return result.data;
}

const username = z
  .string()
  .trim()
  .min(3, 'Username must be at least 3 characters')
  .max(24, 'Username must be at most 24 characters')
  .regex(/^[a-zA-Z0-9._]+$/, 'Use letters, numbers, dots and underscores only')
  .transform((v) => v.toLowerCase());

const password = z
  .string()
  .min(10, 'Use at least 10 characters')
  .max(128, 'Password must be at most 128 characters')
  .refine((v) => v.trim().length > 0, 'Password cannot be blank');

const domain = z
  .string()
  .trim()
  .min(3)
  .max(120)
  .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/i, 'Enter a valid domain (e.g. appa.chat)')
  .transform((v) => v.toLowerCase());

const slug = z
  .string()
  .trim()
  .min(2)
  .max(40)
  .regex(/^[a-z0-9-]+$/i, 'Use letters, numbers and hyphens only')
  .transform((v) => v.toLowerCase());

export const schemas = {
  /* ---- Auth (Hosted + BYOA) ---- */
  register: z.object({
    username,
    displayName: z.string().trim().min(1, 'Tell us your name').max(48),
    password,
    email: z.string().trim().email('That does not look like an email address').max(160).optional(),
    phoneHash: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
    providerSlug: slug.optional(),
    locale: z.string().trim().min(2).max(12).optional(),
  }),
  login: z.object({
    username: z.string().trim().min(1).max(128).transform((v) => v.toLowerCase()),
    password: z.string().min(1).max(128),
    providerSlug: slug.optional(),
  }),
  tokenExchange: z.object({
    externalUserId: z.string().trim().min(1).max(128),
    username: username.optional(),
    displayName: z.string().trim().min(1).max(48),
    about: z.string().trim().max(140).optional(),
    emailHash: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
    phoneHash: z.string().regex(/^[a-f0-9]{64}$/i).optional(),
    userType: z.enum(['user', 'bot', 'guest']).default('user'),
    locale: z.string().trim().min(2).max(12).optional(),
  }),
  mfaVerify: z.object({
    mfaToken: z.string().min(10).max(2048),
    code: z.string().trim().min(6).max(16),
  }),
  mfaCode: z.object({ code: z.string().trim().min(6).max(16) }),
  mfaDisable: z.object({ password: z.string().min(1).max(128) }),
  verifyEmail: z.object({ token: z.string().min(10).max(200) }),
  identifier: z.object({ identifier: z.string().trim().min(1).max(160) }),
  resetPassword: z.object({ token: z.string().min(10).max(200), password }),
  setEmail: z.object({ email: z.string().trim().email().max(160).nullable() }),

  /* ---- Providers & Developer Portal ---- */
  createProvider: z.object({
    slug,
    name: z.string().trim().min(2).max(80),
    domain,
    authMode: z.enum(['hosted', 'byoa']).default('hosted'),
    planTier: z.enum(['sandbox', 'free', 'standard', 'pro', 'enterprise']).default('standard'),
    allowedOrigins: z.array(z.string().url()).max(20).default([]),
    webhookUrl: z.string().url().optional().nullable(),
    maxConnections: z.coerce.number().int().min(10).max(1_000_000).default(10000),
    rateLimitRpm: z.coerce.number().int().min(10).max(100_000).default(600),
    maxUploadBytes: z.coerce.number().int().min(1024).max(100 * 1024 * 1024).default(10 * 1024 * 1024),
    maxGroupMembers: z.coerce.number().int().min(2).max(5000).default(256),
    crossProviderEnabled: z.boolean().default(true),
    retentionDays: z.coerce.number().int().min(1).max(3650).nullable().optional(),
    isSandbox: z.boolean().default(false),
    featureFlags: z.record(z.string(), z.boolean()).optional(),
  }),
  updateProvider: z.object({
    name: z.string().trim().min(2).max(80).optional(),
    authMode: z.enum(['hosted', 'byoa']).optional(),
    status: z.enum(['active', 'suspended']).optional(),
    planTier: z.enum(['sandbox', 'free', 'standard', 'pro', 'enterprise', 'platform']).optional(),
    allowedOrigins: z.array(z.string().url()).max(20).optional(),
    webhookUrl: z.string().url().nullable().optional(),
    maxConnections: z.coerce.number().int().min(10).max(1_000_000).optional(),
    rateLimitRpm: z.coerce.number().int().min(10).max(100_000).optional(),
    maxUploadBytes: z.coerce.number().int().min(1024).max(100 * 1024 * 1024).optional(),
    maxGroupMembers: z.coerce.number().int().min(2).max(5000).optional(),
    crossProviderEnabled: z.boolean().optional(),
    retentionDays: z.coerce.number().int().min(1).max(3650).nullable().optional(),
    featureFlags: z.record(z.string(), z.boolean()).optional(),
    pushConfig: z
      .object({
        vapidPublicKey: z.string().max(500).optional(),
        vapidPrivateKey: z.string().max(500).optional(),
        vapidSubject: z.string().max(200).optional(),
        fcmProjectId: z.string().max(120).optional(),
        apnsTopic: z.string().max(200).optional(),
      })
      .optional(),
  }),
  addProviderMember: z
    .object({
      userId: z.string().uuid().optional(),
      handle: z.string().trim().min(3).max(160).optional(),
      role: z.enum(['provider_owner', 'provider_dev', 'provider_moderator']),
    })
    .refine((v) => Boolean(v.userId || v.handle), 'Provide userId or handle'),

  /* ---- Users & Cross-App Discovery ---- */
  updateProfile: z
    .object({
      displayName: z.string().trim().min(1).max(48).optional(),
      about: z.string().trim().max(140).nullable().optional(),
      locale: z.string().trim().min(2).max(12).optional(),
      phoneHash: z.string().regex(/^[a-f0-9]{64}$/i).nullable().optional(),
    })
    .refine(
      (v) => v.displayName !== undefined || v.about !== undefined || v.locale !== undefined || v.phoneHash !== undefined,
      'Nothing to update',
    ),
  lookupUsers: z
    .object({
      handles: z.array(z.string().trim().min(3).max(160)).max(50).optional(),
      phoneHashes: z.array(z.string().regex(/^[a-f0-9]{64}$/i)).max(50).optional(),
      emailHashes: z.array(z.string().regex(/^[a-f0-9]{64}$/i)).max(50).optional(),
    })
    .refine(
      (v) => (v.handles?.length || 0) + (v.phoneHashes?.length || 0) + (v.emailHashes?.length || 0) > 0,
      'Provide at least one handle, phoneHash, or emailHash',
    ),
  searchUsers: z.object({
    q: z.string().trim().max(80).default(''),
    limit: z.coerce.number().int().min(1).max(20).default(10),
    scope: z.enum(['provider', 'global']).default('global'),
  }),

  /* ---- Chats & Channels ---- */
  createDirectChat: z
    .object({
      userId: z.string().uuid().optional(),
      handle: z.string().trim().min(3).max(160).optional(),
    })
    .refine((v) => Boolean(v.userId || v.handle), 'Provide userId or handle'),
  createGroupChat: z.object({
    title: z.string().trim().min(1, 'Name the group').max(64),
    description: z.string().trim().max(240).optional(),
    memberIds: z.array(z.string().uuid()).min(1, 'Add at least one member').max(255),
  }),
  createChannel: z.object({
    title: z.string().trim().min(1, 'Name the channel').max(64),
    description: z.string().trim().max(240).optional(),
    subscriberIds: z.array(z.string().uuid()).max(500).default([]),
  }),
  updateChat: z.object({
    title: z.string().trim().min(1).max(64).optional(),
    description: z.string().trim().max(240).nullable().optional(),
    retentionDays: z.coerce.number().int().min(1).max(3650).nullable().optional(),
  }),
  addMembers: z.object({
    memberIds: z.array(z.string().uuid()).min(1).max(255),
    role: z.enum(['member', 'subscriber', 'admin']).optional(),
  }),

  /* ---- Messages & Streams ---- */
  sendMessage: z.object({
    chatId: z.string().uuid(),
    clientId: z.string().max(64).optional(),
    type: z.enum(['text', 'image', 'file', 'card', 'poll', 'payment', 'location']).default('text'),
    contentType: z.string().trim().min(1).max(64).optional(),
    body: z.string().max(4000).optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
    attachmentId: z.string().uuid().optional(),
    replyToId: z.string().uuid().optional(),
    unlock: z.string().max(200).optional(),
    streamStatus: z.enum(['complete', 'streaming']).optional(),
  }),
  editMessage: z.object({
    body: z.string().trim().min(1).max(4000),
    metadata: z.record(z.string(), z.unknown()).optional(),
    streamStatus: z.enum(['complete', 'streaming']).optional(),
  }),
  react: z.object({ emoji: z.string().min(1).max(16) }),
  listMessages: z.object({
    before: z.coerce.number().int().positive().optional(),
    after_seq: z.coerce.number().int().nonnegative().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(40),
  }),
  searchMessages: z.object({ q: z.string().trim().min(1).max(120) }),
  markRead: z.object({ messageId: z.string().uuid().optional(), seq: z.coerce.number().int().nonnegative().optional() }),

  /* ---- Moderation ---- */
  createReport: z.object({
    messageId: z.string().uuid(),
    reason: z.enum(['spam', 'abuse', 'harassment', 'illegal', 'other']),
    details: z.string().trim().max(1000).optional(),
  }),
  resolveReport: z.object({ action: z.enum(['dismiss', 'remove-message', 'disable-user']) }),
  setUserRole: z.object({
    role: z.enum(['user', 'platform_support', 'compliance_officer', 'super_admin', 'master_admin']),
  }),

  /* ---- Dual-Control Legal Access & Chain of Custody ---- */
  createLegalRequest: z.object({
    chatId: z.string().uuid(),
    seqFrom: z.coerce.number().int().positive().optional(),
    seqTo: z.coerce.number().int().positive().optional(),
    caseReference: z.string().trim().min(3).max(120),
    reason: z.string().trim().min(10).max(1000),
    durationMinutes: z.coerce.number().int().min(15).max(480).default(120),
  }),
  decideLegalRequest: z.object({
    decision: z.enum(['approve', 'deny']),
    note: z.string().trim().max(500).optional(),
    totpCode: z.string().trim().min(6).max(16).optional(),
  }),
  exportEvidence: z.object({
    grantId: z.string().uuid(),
    format: z.enum(['json', 'html']).default('json'),
  }),
  verifyBundle: z.object({
    bundle: z.record(z.string(), z.unknown()),
    signature: z.string().min(16),
    publicKeyPem: z.string().optional(),
  }),

  /* ---- Bots & WebRTC Calls ---- */
  createBot: z.object({
    username,
    displayName: z.string().trim().min(1).max(48),
    description: z.string().trim().max(240).optional(),
    webhookUrl: z.string().url().optional().nullable(),
    streaming: z.boolean().default(true),
  }),
  startCall: z.object({
    chatId: z.string().uuid(),
    callType: z.enum(['audio', 'video']).default('audio'),
  }),
  presignUpload: z.object({
    filename: z.string().trim().min(1).max(160),
    mime: z.string().trim().min(3).max(120).default('application/octet-stream'),
    size: z.coerce.number().int().positive().max(100 * 1024 * 1024),
  }),
};
