import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(fileURLToPath(new URL('../../', import.meta.url)));

const nodeEnv = (process.env.NODE_ENV || 'development').toLowerCase();
const isProd = nodeEnv === 'production';

function ensureDir(target) {
  fs.mkdirSync(target, { recursive: true, mode: 0o750 });
  return target;
}

const dataDir = ensureDir(path.resolve(projectRoot, process.env.DATA_DIR || 'data'));
const uploadDir = ensureDir(path.resolve(projectRoot, process.env.UPLOAD_DIR || path.join(dataDir, 'uploads')));
const wormDir = ensureDir(path.resolve(projectRoot, process.env.WORM_DIR || path.join(dataDir, 'worm')));

/**
 * Secrets: required in production, auto-generated (and persisted with 0600)
 * in development so `npm start` works on a fresh clone without ceremony.
 */
function loadSecrets() {
  const fromEnv = {
    jwt: process.env.JWT_SECRET?.trim(),
    message: process.env.MESSAGE_KEY?.trim(),
    custodyPrivate: process.env.CUSTODY_SIGNING_PRIVATE_KEY?.trim(),
    custodyPublic: process.env.CUSTODY_SIGNING_PUBLIC_KEY?.trim(),
  };

  if (isProd) {
    const problems = [];
    if (!fromEnv.jwt || fromEnv.jwt.length < 32) problems.push('JWT_SECRET (>= 32 chars)');
    if (!fromEnv.message) problems.push('MESSAGE_KEY (base64, 32 bytes)');
    if (problems.length) {
      throw new Error(`Refusing to start in production without: ${problems.join(', ')}`);
    }
    let custodyPrivateKey = fromEnv.custodyPrivate ? fromEnv.custodyPrivate.replace(/\\n/g, '\n') : null;
    let custodyPublicKey = fromEnv.custodyPublic ? fromEnv.custodyPublic.replace(/\\n/g, '\n') : null;
    if (!custodyPrivateKey || !custodyPublicKey) {
      // Allow booting without external Ed25519 keys only if not configured; warn via custody service
      // or generate ephemeral keys for non-custody deployments.
      const pair = crypto.generateKeyPairSync('ed25519', {
        publicKeyEncoding: { type: 'spki', format: 'pem' },
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      });
      custodyPrivateKey = custodyPrivateKey || pair.privateKey;
      custodyPublicKey = custodyPublicKey || pair.publicKey;
    }
    return {
      jwtSecret: fromEnv.jwt,
      messageKey: fromEnv.message,
      custodyPrivateKey,
      custodyPublicKey,
      custodyKeysEphemeral: !fromEnv.custodyPrivate,
    };
  }

  const file = path.join(dataDir, '.dev-secrets.json');
  const store = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  let dirty = false;

  if (!fromEnv.jwt && !store.jwtSecret) {
    store.jwtSecret = crypto.randomBytes(48).toString('base64url');
    dirty = true;
  }
  if (!fromEnv.message && !store.messageKey) {
    store.messageKey = crypto.randomBytes(32).toString('base64');
    dirty = true;
  }
  if (!fromEnv.custodyPrivate && !store.custodyPrivateKey) {
    const pair = crypto.generateKeyPairSync('ed25519', {
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    store.custodyPrivateKey = pair.privateKey;
    store.custodyPublicKey = pair.publicKey;
    dirty = true;
  }
  if (dirty) fs.writeFileSync(file, JSON.stringify(store, null, 2), { mode: 0o600 });

  return {
    jwtSecret: fromEnv.jwt || store.jwtSecret,
    messageKey: fromEnv.message || store.messageKey,
    custodyPrivateKey: fromEnv.custodyPrivate ? fromEnv.custodyPrivate.replace(/\\n/g, '\n') : store.custodyPrivateKey,
    custodyPublicKey: fromEnv.custodyPublic ? fromEnv.custodyPublic.replace(/\\n/g, '\n') : store.custodyPublicKey,
    custodyKeysEphemeral: false,
  };
}

const secrets = loadSecrets();

const port = Number.parseInt(process.env.PORT || '3000', 10);
const publicOrigin = (process.env.PUBLIC_ORIGIN || `http://localhost:${port}`).replace(/\/$/, '');

const databaseUrl = (process.env.DATABASE_URL || '').trim();
const requestedDbClient = (process.env.DB_CLIENT || '').trim().toLowerCase();
const dbClient = requestedDbClient
  ? requestedDbClient
  : databaseUrl.startsWith('postgres://') || databaseUrl.startsWith('postgresql://')
    ? 'postgres'
    : 'sqlite';

const defaultPublicDir = path.join(projectRoot, 'apps', 'reference-web');
const legacyPublicDir = path.join(projectRoot, 'public');
const resolvedPublicDir = fs.existsSync(defaultPublicDir) ? defaultPublicDir : legacyPublicDir;
const sharedPublicDir = path.join(projectRoot, 'apps', 'shared-web');
const portalPublicDir = path.join(projectRoot, 'apps', 'portal-web');
const adminPublicDir = path.join(projectRoot, 'apps', 'admin-web');

const VALID_SERVICE_ROLES = ['all', 'public', 'portal', 'admin'];
const rawServiceRole = (process.env.SERVICE_ROLE || 'all').trim().toLowerCase();
if (!VALID_SERVICE_ROLES.includes(rawServiceRole)) {
  throw new Error(`Invalid SERVICE_ROLE "${rawServiceRole}". Must be one of: ${VALID_SERVICE_ROLES.join(', ')}`);
}

const csvList = (value) =>
  (value || '')
    .split(',')
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);

export const DEFAULT_PROVIDER_ID = '00000000-0000-4000-8000-000000000001';
export const DEFAULT_PROVIDER_SLUG = 'default';
export const DEFAULT_PROVIDER_DOMAIN = (process.env.DEFAULT_PROVIDER_DOMAIN || 'speedy.local').toLowerCase();

export const config = Object.freeze({
  projectRoot,
  nodeEnv,
  isProd,
  isTest: nodeEnv === 'test',
  serviceRole: rawServiceRole,
  port,
  publicOrigin,
  dataDir,
  uploadDir,
  wormDir,
  dbFile: path.join(dataDir, 'speedy.db'),
  publicDir: resolvedPublicDir,
  sharedPublicDir,
  portalPublicDir,
  adminPublicDir,
  serveReferenceApp: (process.env.SERVE_REFERENCE_APP || 'true') !== 'false',
  servePortalApp: (process.env.SERVE_PORTAL_APP || 'true') !== 'false',
  serveAdminApp: (process.env.SERVE_ADMIN_APP || 'true') !== 'false',

  // ---- Pluggable database layer (sqlite | postgres) -----------------------
  db: Object.freeze({
    client: dbClient === 'postgresql' ? 'postgres' : dbClient,
    url: databaseUrl,
    sqliteFile: path.join(dataDir, 'speedy.db'),
    poolMax: Number.parseInt(process.env.PG_POOL_MAX || '20', 10),
    idleTimeoutMs: Number.parseInt(process.env.PG_IDLE_TIMEOUT_MS || '30000', 10),
    connectionTimeoutMs: Number.parseInt(process.env.PG_CONNECT_TIMEOUT_MS || '5000', 10),
    ssl: (process.env.PG_SSL || 'false') === 'true',
  }),

  // ---- Pluggable object storage (local | s3) ------------------------------
  storage: Object.freeze({
    backend: (process.env.STORAGE_BACKEND || 'local').toLowerCase() === 's3' ? 's3' : 'local',
    s3Endpoint: process.env.S3_ENDPOINT || '',
    s3Region: process.env.S3_REGION || 'us-east-1',
    s3Bucket: process.env.S3_BUCKET || '',
    s3WormBucket: process.env.S3_WORM_BUCKET || '',
    s3AccessKeyId: process.env.S3_ACCESS_KEY_ID || '',
    s3SecretAccessKey: process.env.S3_SECRET_ACCESS_KEY || '',
    s3ForcePathStyle: (process.env.S3_FORCE_PATH_STYLE || 'true') !== 'false',
    presignTtlSeconds: Number.parseInt(process.env.S3_PRESIGN_TTL || '900', 10),
  }),

  // ---- Default provider / tenant ------------------------------------------
  defaultProvider: Object.freeze({
    id: DEFAULT_PROVIDER_ID,
    slug: DEFAULT_PROVIDER_SLUG,
    name: process.env.DEFAULT_PROVIDER_NAME || 'Speedy Default',
    domain: DEFAULT_PROVIDER_DOMAIN,
  }),

  // ---- Secrets & crypto ---------------------------------------------------
  jwtSecret: secrets.jwtSecret,
  messageKey: secrets.messageKey,
  custody: Object.freeze({
    privateKeyPem: secrets.custodyPrivateKey,
    publicKeyPem: secrets.custodyPublicKey,
    keyId: process.env.CUSTODY_KEY_ID || 'speedy-custody-ed25519-v1',
    ephemeral: secrets.custodyKeysEphemeral,
    defaultGrantMinutes: Number.parseInt(process.env.CUSTODY_GRANT_MINUTES || '120', 10),
    maxGrantMinutes: Number.parseInt(process.env.CUSTODY_MAX_GRANT_MINUTES || '480', 10),
    requireMfaForApproval: (process.env.CUSTODY_REQUIRE_MFA || (isProd ? 'true' : 'false')) === 'true',
  }),

  jwtIssuer: 'speedy',
  jwtAudience: 'speedy-api',
  accessTokenTtl: Number.parseInt(process.env.ACCESS_TOKEN_TTL || '900', 10), // 15 minutes
  refreshTokenTtl: Number.parseInt(process.env.REFRESH_TOKEN_TTL || String(60 * 60 * 24 * 30), 10), // 30 days
  sessionIdleMs: Number.parseInt(process.env.SESSION_IDLE_MINUTES || '30', 10) * 60_000,
  sessionAbsoluteMs: Number.parseInt(process.env.SESSION_ABSOLUTE_DAYS || '30', 10) * 24 * 60 * 60_000,

  trustProxy: process.env.TRUST_PROXY ? Number.parseInt(process.env.TRUST_PROXY, 10) : 0,
  logLevel: process.env.LOG_LEVEL || (isProd ? 'info' : 'debug'),

  maxUploadBytes: Number.parseInt(process.env.MAX_UPLOAD_BYTES || String(10 * 1024 * 1024), 10),
  messagePageSize: 40,
  maxMessageLength: 4000,
  maxGroupMembers: 256,

  // Brute-force protection for login endpoint.
  maxLoginAttempts: 5,
  lockoutMs: 15 * 60 * 1000,
  scrypt: { N: 32768, r: 8, p: 1, keylen: 64, maxmem: 128 * 1024 * 1024 },

  // ---- Configurable auth policy & RBAC boot sync --------------------------
  auth: Object.freeze({
    allowRegistration: (process.env.ALLOW_REGISTRATION || 'true') !== 'false',
    requireEmailVerification: (process.env.REQUIRE_EMAIL_VERIFICATION || 'false') === 'true',
    mfaPolicy: ['off', 'optional', 'required'].includes(process.env.MFA_POLICY || '')
      ? process.env.MFA_POLICY
      : 'optional',
    adminUsernames: csvList(process.env.ADMIN_USERNAMES),
    masterAdminUsernames: csvList(process.env.MASTER_ADMIN_USERNAMES),
    superAdminUsernames: csvList(process.env.SUPER_ADMIN_USERNAMES),
    complianceUsernames: csvList(process.env.COMPLIANCE_USERNAMES),
    supportUsernames: csvList(process.env.SUPPORT_USERNAMES),
  }),

  smtp: Object.freeze({
    host: process.env.SMTP_HOST || '',
    port: Number.parseInt(process.env.SMTP_PORT || '587', 10),
    secure: process.env.SMTP_SECURE === 'true',
    user: process.env.SMTP_USER || '',
    pass: process.env.SMTP_PASS || '',
    from: process.env.SMTP_FROM || 'Speedy <no-reply@localhost>',
  }),

  security: Object.freeze({
    hibpEnabled: (process.env.HIBP_ENABLED || (nodeEnv === 'test' ? 'false' : 'true')) !== 'false',
    clamavHost: process.env.CLAMAV_HOST || '',
    clamavPort: Number.parseInt(process.env.CLAMAV_PORT || '3310', 10),
    alertWebhook: process.env.ALERT_WEBHOOK_URL || '',
    globalCrossProviderDefault: (process.env.CROSS_PROVIDER_DEFAULT || 'true') !== 'false',
    enableSafetyLinkCheck: (process.env.SAFETY_LINK_CHECK || 'true') !== 'false',
  }),

  webhooks: Object.freeze({
    timeoutMs: Number.parseInt(process.env.WEBHOOK_TIMEOUT_MS || '5000', 10),
    maxAttempts: Number.parseInt(process.env.WEBHOOK_MAX_ATTEMPTS || '5', 10),
    circuitBreakerThreshold: Number.parseInt(process.env.WEBHOOK_CIRCUIT_THRESHOLD || '10', 10),
    pollIntervalMs: Number.parseInt(process.env.OUTBOX_POLL_INTERVAL_MS || '250', 10),
  }),

  redisUrl: process.env.REDIS_URL || '',

  push: Object.freeze({
    publicKey: process.env.VAPID_PUBLIC_KEY || '',
    privateKey: process.env.VAPID_PRIVATE_KEY || '',
    subject: process.env.VAPID_SUBJECT || 'mailto:admin@localhost',
  }),

  rtc: Object.freeze({
    stunUrls: (process.env.STUN_URLS || 'stun:stun.l.google.com:19302').split(',').map((s) => s.trim()).filter(Boolean),
    turnUrls: (process.env.TURN_URLS || '').split(',').map((s) => s.trim()).filter(Boolean),
    turnSecret: process.env.TURN_SECRET || '',
    turnTtlSeconds: Number.parseInt(process.env.TURN_TTL_SECONDS || '3600', 10),
  }),

  cookieName: 'speedy_rt',
  csrfCookieName: 'speedy_csrf',
  cookiePath: '/',
});

export default config;
