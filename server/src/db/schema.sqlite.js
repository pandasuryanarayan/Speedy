import { DEFAULT_PROVIDER_DOMAIN, DEFAULT_PROVIDER_ID, DEFAULT_PROVIDER_SLUG } from '../config.js';

/**
 * SQLite schema versioned with PRAGMA user_version.
 * Migrations 1-6 match Speedy 1.x so existing deployments upgrade seamlessly.
 * Migrations 7-10 transform Speedy into the multi-provider interoperable messaging rail.
 */
export const SQLITE_MIGRATIONS = [
  // 1 - initial schema
  `
  CREATE TABLE users (
    id                  TEXT PRIMARY KEY,
    username            TEXT NOT NULL,
    username_lower      TEXT NOT NULL UNIQUE,
    display_name        TEXT NOT NULL,
    about               TEXT,
    avatar_attachment_id TEXT,
    password_hash       TEXT NOT NULL,
    role                TEXT NOT NULL DEFAULT 'user',
    is_disabled         INTEGER NOT NULL DEFAULT 0,
    failed_attempts     INTEGER NOT NULL DEFAULT 0,
    locked_until        INTEGER,
    last_seen_at        INTEGER,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL
  );

  CREATE TABLE sessions (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    family_id    TEXT NOT NULL,
    token_hash   TEXT NOT NULL UNIQUE,
    user_agent   TEXT,
    ip           TEXT,
    created_at   INTEGER NOT NULL,
    last_used_at INTEGER NOT NULL,
    expires_at   INTEGER NOT NULL,
    revoked_at   INTEGER,
    replaced_by  TEXT
  );
  CREATE INDEX idx_sessions_user ON sessions(user_id);
  CREATE INDEX idx_sessions_family ON sessions(family_id);

  CREATE TABLE chats (
    id                  TEXT PRIMARY KEY,
    type                TEXT NOT NULL CHECK (type IN ('direct', 'group')),
    title               TEXT,
    avatar_attachment_id TEXT,
    direct_key          TEXT UNIQUE,
    created_by          TEXT REFERENCES users(id) ON DELETE SET NULL,
    seq                 INTEGER NOT NULL DEFAULT 0,
    created_at          INTEGER NOT NULL,
    updated_at          INTEGER NOT NULL
  );

  CREATE TABLE chat_members (
    chat_id       TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role          TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member')),
    joined_at     INTEGER NOT NULL,
    last_read_seq INTEGER NOT NULL DEFAULT 0,
    last_read_at  INTEGER,
    muted         INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (chat_id, user_id)
  );
  CREATE INDEX idx_chat_members_user ON chat_members(user_id);

  CREATE TABLE messages (
    id            TEXT PRIMARY KEY,
    chat_id       TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    seq           INTEGER NOT NULL,
    sender_id     TEXT REFERENCES users(id) ON DELETE SET NULL,
    type          TEXT NOT NULL DEFAULT 'text',
    body          TEXT,
    attachment_id TEXT REFERENCES attachments(id) ON DELETE SET NULL,
    reply_to_id   TEXT,
    created_at    INTEGER NOT NULL,
    edited_at     INTEGER,
    deleted_at    INTEGER,
    UNIQUE (chat_id, seq)
  );
  CREATE INDEX idx_messages_chat_seq ON messages(chat_id, seq DESC);
  CREATE INDEX idx_messages_sender ON messages(sender_id);

  CREATE TABLE attachments (
    id            TEXT PRIMARY KEY,
    owner_id      TEXT REFERENCES users(id) ON DELETE SET NULL,
    storage_key   TEXT NOT NULL UNIQUE,
    original_name TEXT NOT NULL,
    mime          TEXT NOT NULL,
    size          INTEGER NOT NULL,
    sha256        TEXT NOT NULL,
    created_at    INTEGER NOT NULL
  );

  CREATE TABLE message_receipts (
    message_id   TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    delivered_at INTEGER,
    read_at      INTEGER,
    PRIMARY KEY (message_id, user_id)
  );

  CREATE TABLE reactions (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji      TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (message_id, user_id, emoji)
  );

  CREATE TABLE blocks (
    blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id)
  );

  CREATE TABLE audit_log (
    id         TEXT PRIMARY KEY,
    user_id    TEXT,
    action     TEXT NOT NULL,
    ip         TEXT,
    user_agent TEXT,
    meta       TEXT,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_audit_created ON audit_log(created_at DESC);
  `,
  // 2 - per-member chat pinning and locking
  `
  ALTER TABLE chat_members ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE chat_members ADD COLUMN locked INTEGER NOT NULL DEFAULT 0;
  `,
  // 3 - session idle/absolute lifetime, encrypted attachments
  `
  ALTER TABLE sessions ADD COLUMN family_started_at INTEGER;
  UPDATE sessions SET family_started_at = created_at WHERE family_started_at IS NULL;
  ALTER TABLE attachments ADD COLUMN encrypted INTEGER NOT NULL DEFAULT 0;
  `,
  // 4 - email identity, MFA, moderation, push subscriptions
  `
  ALTER TABLE users ADD COLUMN email TEXT;
  ALTER TABLE users ADD COLUMN email_lower TEXT;
  ALTER TABLE users ADD COLUMN email_verified_at INTEGER;
  ALTER TABLE users ADD COLUMN totp_secret TEXT;
  ALTER TABLE users ADD COLUMN totp_enabled_at INTEGER;
  ALTER TABLE users ADD COLUMN backup_codes TEXT;
  CREATE UNIQUE INDEX idx_users_email ON users(email_lower) WHERE email_lower IS NOT NULL;

  CREATE TABLE email_tokens (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL CHECK (kind IN ('verify', 'reset')),
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    used_at    INTEGER,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_email_tokens_user ON email_tokens(user_id);

  CREATE TABLE reports (
    id           TEXT PRIMARY KEY,
    reporter_id  TEXT REFERENCES users(id) ON DELETE SET NULL,
    chat_id      TEXT REFERENCES chats(id) ON DELETE SET NULL,
    message_id   TEXT REFERENCES messages(id) ON DELETE SET NULL,
    reason       TEXT NOT NULL,
    details      TEXT,
    status       TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
    resolution   TEXT,
    resolved_by  TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at   INTEGER NOT NULL,
    resolved_at  INTEGER
  );
  CREATE INDEX idx_reports_status ON reports(status, created_at DESC);

  CREATE TABLE push_subscriptions (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    endpoint   TEXT NOT NULL UNIQUE,
    p256dh     TEXT NOT NULL,
    auth       TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX idx_push_user ON push_subscriptions(user_id);
  `,
  // 5 - idempotent sends, per-user message hides, mentions
  `
  ALTER TABLE messages ADD COLUMN client_id TEXT;
  CREATE UNIQUE INDEX idx_messages_client ON messages(chat_id, client_id) WHERE client_id IS NOT NULL;

  CREATE TABLE message_hides (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (message_id, user_id)
  );

  CREATE TABLE message_mentions (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (message_id, user_id)
  );
  CREATE INDEX idx_message_mentions_user ON message_mentions(user_id);
  `,
  // 6 - a PIN for locked chats, separate from the account password
  `
  ALTER TABLE users ADD COLUMN pin_hash TEXT;
  `,
  // 7 - Phase 1: multi-provider core, global handles, channels, metadata, hash chain columns
  `
  -- PRAGMA:FK_OFF
  CREATE TABLE providers (
    id                     TEXT PRIMARY KEY,
    slug                   TEXT NOT NULL UNIQUE,
    name                   TEXT NOT NULL,
    domain                 TEXT NOT NULL UNIQUE,
    auth_mode              TEXT NOT NULL DEFAULT 'hosted' CHECK (auth_mode IN ('hosted', 'byoa')),
    status                 TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
    plan_tier              TEXT NOT NULL DEFAULT 'standard',
    api_key_primary_hash   TEXT,
    api_key_secondary_hash TEXT,
    api_key_prefix         TEXT,
    sandbox_key_hash       TEXT,
    is_sandbox             INTEGER NOT NULL DEFAULT 0,
    allowed_origins        TEXT NOT NULL DEFAULT '[]',
    webhook_url            TEXT,
    webhook_secret         TEXT,
    webhook_failures       INTEGER NOT NULL DEFAULT 0,
    webhook_paused_at      INTEGER,
    max_connections        INTEGER NOT NULL DEFAULT 10000,
    rate_limit_rpm         INTEGER NOT NULL DEFAULT 600,
    max_upload_bytes       INTEGER NOT NULL DEFAULT 10485760,
    max_group_members      INTEGER NOT NULL DEFAULT 256,
    cross_provider_enabled INTEGER NOT NULL DEFAULT 1,
    feature_flags          TEXT NOT NULL DEFAULT '{}',
    push_config            TEXT NOT NULL DEFAULT '{}',
    retention_days         INTEGER,
    created_at             INTEGER NOT NULL,
    updated_at             INTEGER NOT NULL
  );

  INSERT INTO providers (
    id, slug, name, domain, auth_mode, status, plan_tier,
    allowed_origins, cross_provider_enabled, feature_flags, push_config,
    created_at, updated_at
  ) VALUES (
    '${DEFAULT_PROVIDER_ID}', '${DEFAULT_PROVIDER_SLUG}', 'Speedy Default', '${DEFAULT_PROVIDER_DOMAIN}',
    'hosted', 'active', 'platform', '[]', 1,
    '{"groups":true,"channels":true,"reactions":true,"attachments":true,"calls":true,"bots":true,"crossProvider":true}',
    '{}',
    CAST(strftime('%s','now') AS INTEGER) * 1000,
    CAST(strftime('%s','now') AS INTEGER) * 1000
  );

  -- Rebuild users table to scope username uniqueness per (provider_id, username_lower)
  CREATE TABLE users_new (
    id                   TEXT PRIMARY KEY,
    provider_id          TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER_ID}' REFERENCES providers(id) ON DELETE RESTRICT,
    username             TEXT NOT NULL,
    username_lower       TEXT NOT NULL,
    global_handle        TEXT NOT NULL UNIQUE,
    external_user_id     TEXT,
    user_type            TEXT NOT NULL DEFAULT 'user' CHECK (user_type IN ('user', 'bot', 'guest')),
    display_name         TEXT NOT NULL,
    about                TEXT,
    avatar_attachment_id TEXT,
    password_hash        TEXT,
    role                 TEXT NOT NULL DEFAULT 'user',
    is_disabled          INTEGER NOT NULL DEFAULT 0,
    failed_attempts      INTEGER NOT NULL DEFAULT 0,
    locked_until         INTEGER,
    last_seen_at         INTEGER,
    created_at           INTEGER NOT NULL,
    updated_at           INTEGER NOT NULL,
    email                TEXT,
    email_lower          TEXT,
    email_verified_at    INTEGER,
    email_hash           TEXT,
    phone_hash           TEXT,
    locale               TEXT NOT NULL DEFAULT 'en',
    totp_secret          TEXT,
    totp_enabled_at      INTEGER,
    backup_codes         TEXT,
    pin_hash             TEXT,
    UNIQUE (provider_id, username_lower)
  );

  INSERT INTO users_new (
    id, provider_id, username, username_lower, global_handle, external_user_id, user_type,
    display_name, about, avatar_attachment_id, password_hash, role, is_disabled,
    failed_attempts, locked_until, last_seen_at, created_at, updated_at,
    email, email_lower, email_verified_at, totp_secret, totp_enabled_at, backup_codes, pin_hash
  )
  SELECT
    id, '${DEFAULT_PROVIDER_ID}', username, username_lower, username_lower || '@${DEFAULT_PROVIDER_DOMAIN}',
    NULL, 'user', display_name, about, avatar_attachment_id, password_hash,
    CASE WHEN role = 'admin' THEN 'super_admin' ELSE role END,
    is_disabled, failed_attempts, locked_until, last_seen_at, created_at, updated_at,
    email, email_lower, email_verified_at, totp_secret, totp_enabled_at, backup_codes, pin_hash
  FROM users;

  DROP TABLE users;
  ALTER TABLE users_new RENAME TO users;

  CREATE INDEX idx_users_provider ON users(provider_id);
  CREATE UNIQUE INDEX idx_users_provider_email ON users(provider_id, email_lower) WHERE email_lower IS NOT NULL;
  CREATE UNIQUE INDEX idx_users_provider_external ON users(provider_id, external_user_id) WHERE external_user_id IS NOT NULL;
  CREATE INDEX idx_users_phone_hash ON users(phone_hash) WHERE phone_hash IS NOT NULL;
  CREATE INDEX idx_users_email_hash ON users(email_hash) WHERE email_hash IS NOT NULL;

  -- Rebuild chats table to allow 'channel' type plus cross-provider, consent, freeze, and custody columns
  CREATE TABLE chats_new (
    id                   TEXT PRIMARY KEY,
    type                 TEXT NOT NULL CHECK (type IN ('direct', 'group', 'channel')),
    title                TEXT,
    description          TEXT,
    avatar_attachment_id TEXT,
    direct_key           TEXT UNIQUE,
    created_by           TEXT REFERENCES users(id) ON DELETE SET NULL,
    seq                  INTEGER NOT NULL DEFAULT 0,
    is_cross_provider    INTEGER NOT NULL DEFAULT 0,
    consent_status       TEXT NOT NULL DEFAULT 'accepted' CHECK (consent_status IN ('accepted', 'pending', 'rejected')),
    requested_by         TEXT,
    retention_days       INTEGER,
    frozen_at            INTEGER,
    frozen_by            TEXT,
    last_message_hash    TEXT,
    created_at           INTEGER NOT NULL,
    updated_at           INTEGER NOT NULL
  );

  INSERT INTO chats_new (
    id, type, title, avatar_attachment_id, direct_key, created_by, seq, created_at, updated_at
  )
  SELECT id, type, title, avatar_attachment_id, direct_key, created_by, seq, created_at, updated_at FROM chats;

  DROP TABLE chats;
  ALTER TABLE chats_new RENAME TO chats;

  -- Rebuild chat_members to allow 'subscriber' role and track provider_id
  CREATE TABLE chat_members_new (
    chat_id       TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider_id   TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER_ID}',
    role          TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member', 'subscriber')),
    joined_at     INTEGER NOT NULL,
    last_read_seq INTEGER NOT NULL DEFAULT 0,
    last_read_at  INTEGER,
    muted         INTEGER NOT NULL DEFAULT 0,
    pinned        INTEGER NOT NULL DEFAULT 0,
    locked        INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (chat_id, user_id)
  );

  INSERT INTO chat_members_new (
    chat_id, user_id, provider_id, role, joined_at, last_read_seq, last_read_at, muted, pinned, locked
  )
  SELECT cm.chat_id, cm.user_id, COALESCE(u.provider_id, '${DEFAULT_PROVIDER_ID}'),
         cm.role, cm.joined_at, cm.last_read_seq, cm.last_read_at, cm.muted, cm.pinned, cm.locked
  FROM chat_members cm
  LEFT JOIN users u ON u.id = cm.user_id;

  DROP TABLE chat_members;
  ALTER TABLE chat_members_new RENAME TO chat_members;
  CREATE INDEX idx_chat_members_user ON chat_members(user_id);
  CREATE INDEX idx_chat_members_provider ON chat_members(provider_id);

  ALTER TABLE sessions ADD COLUMN provider_id TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER_ID}';
  ALTER TABLE sessions ADD COLUMN auth_method TEXT NOT NULL DEFAULT 'password';
  CREATE INDEX idx_sessions_provider ON sessions(provider_id);

  ALTER TABLE messages ADD COLUMN sender_provider_id TEXT;
  ALTER TABLE messages ADD COLUMN sender_session_id TEXT;
  ALTER TABLE messages ADD COLUMN content_type TEXT NOT NULL DEFAULT 'text';
  ALTER TABLE messages ADD COLUMN metadata TEXT;
  ALTER TABLE messages ADD COLUMN prev_hash TEXT;
  ALTER TABLE messages ADD COLUMN message_hash TEXT;
  ALTER TABLE messages ADD COLUMN stream_status TEXT NOT NULL DEFAULT 'complete';
  ALTER TABLE messages ADD COLUMN is_encrypted_payload INTEGER NOT NULL DEFAULT 1;
  UPDATE messages SET sender_provider_id = '${DEFAULT_PROVIDER_ID}' WHERE sender_provider_id IS NULL AND sender_id IS NOT NULL;
  UPDATE messages SET content_type = type;

  ALTER TABLE attachments ADD COLUMN provider_id TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER_ID}';
  ALTER TABLE attachments ADD COLUMN storage_backend TEXT NOT NULL DEFAULT 'local';
  CREATE INDEX idx_attachments_provider ON attachments(provider_id);

  ALTER TABLE reports ADD COLUMN provider_id TEXT;
  ALTER TABLE reports ADD COLUMN cross_provider INTEGER NOT NULL DEFAULT 0;
  UPDATE reports SET provider_id = '${DEFAULT_PROVIDER_ID}' WHERE provider_id IS NULL;

  ALTER TABLE audit_log ADD COLUMN provider_id TEXT;
  ALTER TABLE audit_log ADD COLUMN actor_role TEXT;
  ALTER TABLE audit_log ADD COLUMN prev_hash TEXT;
  ALTER TABLE audit_log ADD COLUMN entry_hash TEXT;

  ALTER TABLE push_subscriptions ADD COLUMN provider_id TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER_ID}';
  ALTER TABLE push_subscriptions ADD COLUMN platform TEXT NOT NULL DEFAULT 'web';
  ALTER TABLE push_subscriptions ADD COLUMN device_token TEXT;
  `,
  // 8 - Phase 2: provider RBAC & master_admin -> super_admin dual-control tables
  `
  CREATE TABLE provider_members (
    provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role        TEXT NOT NULL CHECK (role IN ('provider_owner', 'provider_dev', 'provider_moderator')),
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (provider_id, user_id)
  );
  CREATE INDEX idx_provider_members_user ON provider_members(user_id);

  CREATE TABLE legal_access_requests (
    id               TEXT PRIMARY KEY,
    requested_by     TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    chat_id          TEXT NOT NULL REFERENCES chats(id) ON DELETE RESTRICT,
    seq_from         INTEGER,
    seq_to           INTEGER,
    case_reference   TEXT NOT NULL,
    reason           TEXT NOT NULL,
    duration_minutes INTEGER NOT NULL DEFAULT 120,
    status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied', 'expired', 'revoked')),
    decided_by       TEXT REFERENCES users(id) ON DELETE SET NULL,
    decided_at       INTEGER,
    decision_note    TEXT,
    created_at       INTEGER NOT NULL
  );
  CREATE INDEX idx_legal_requests_status ON legal_access_requests(status, created_at DESC);

  CREATE TABLE legal_access_grants (
    id              TEXT PRIMARY KEY,
    request_id      TEXT NOT NULL UNIQUE REFERENCES legal_access_requests(id) ON DELETE RESTRICT,
    grantee_id      TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    master_admin_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    chat_id         TEXT NOT NULL REFERENCES chats(id) ON DELETE RESTRICT,
    seq_from        INTEGER,
    seq_to          INTEGER,
    case_reference  TEXT NOT NULL,
    granted_at      INTEGER NOT NULL,
    expires_at      INTEGER NOT NULL,
    revoked_at      INTEGER,
    uses_count      INTEGER NOT NULL DEFAULT 0,
    grant_signature TEXT NOT NULL
  );
  CREATE INDEX idx_legal_grants_grantee ON legal_access_grants(grantee_id, chat_id, expires_at);
  `,
  // 9 - Phase 3: transactional outbox, message history, legal exports, webhooks, WORM archives
  `
  CREATE TABLE outbox_events (
    id            TEXT PRIMARY KEY,
    event_type    TEXT NOT NULL,
    provider_id   TEXT,
    chat_id       TEXT,
    payload       TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'failed')),
    attempts      INTEGER NOT NULL DEFAULT 0,
    next_retry_at INTEGER NOT NULL DEFAULT 0,
    last_error    TEXT,
    created_at    INTEGER NOT NULL,
    published_at  INTEGER
  );
  CREATE INDEX idx_outbox_pending ON outbox_events(status, next_retry_at, created_at);

  CREATE TABLE message_history (
    id                TEXT PRIMARY KEY,
    message_id        TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    chat_id           TEXT NOT NULL,
    seq               INTEGER NOT NULL,
    version           INTEGER NOT NULL,
    previous_body     TEXT,
    previous_metadata TEXT,
    previous_hash     TEXT,
    edited_by         TEXT,
    edited_at         INTEGER NOT NULL,
    change_type       TEXT NOT NULL CHECK (change_type IN ('edit', 'delete', 'moderation_remove'))
  );
  CREATE INDEX idx_message_history_msg ON message_history(message_id, version);

  CREATE TABLE legal_exports (
    id               TEXT PRIMARY KEY,
    grant_id         TEXT NOT NULL REFERENCES legal_access_grants(id) ON DELETE RESTRICT,
    exported_by      TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    chat_id          TEXT NOT NULL,
    case_reference   TEXT NOT NULL,
    seq_from         INTEGER,
    seq_to           INTEGER,
    bundle_sha256    TEXT NOT NULL,
    signature        TEXT NOT NULL,
    signing_key_id   TEXT NOT NULL,
    worm_storage_key TEXT,
    message_count    INTEGER NOT NULL DEFAULT 0,
    created_at       INTEGER NOT NULL
  );
  CREATE INDEX idx_legal_exports_chat ON legal_exports(chat_id, created_at DESC);

  CREATE TABLE webhook_deliveries (
    id               TEXT PRIMARY KEY,
    provider_id      TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    event_id         TEXT NOT NULL,
    event_type       TEXT NOT NULL,
    url              TEXT NOT NULL,
    payload          TEXT NOT NULL,
    status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed', 'dead_letter')),
    attempts         INTEGER NOT NULL DEFAULT 0,
    last_status_code INTEGER,
    last_error       TEXT,
    next_retry_at    INTEGER NOT NULL DEFAULT 0,
    created_at       INTEGER NOT NULL,
    delivered_at     INTEGER
  );
  CREATE INDEX idx_webhook_deliveries_provider ON webhook_deliveries(provider_id, created_at DESC);
  CREATE INDEX idx_webhook_deliveries_pending ON webhook_deliveries(status, next_retry_at);

  CREATE TABLE worm_archives (
    id            TEXT PRIMARY KEY,
    resource_type TEXT NOT NULL,
    resource_id   TEXT NOT NULL,
    sha256        TEXT NOT NULL,
    signature     TEXT NOT NULL,
    storage_key   TEXT NOT NULL UNIQUE,
    created_at    INTEGER NOT NULL
  );
  CREATE INDEX idx_worm_archives_resource ON worm_archives(resource_type, resource_id);
  `,
  // 10 - Phase 4 & 5: usage metering, call sessions, bot metadata
  `
  CREATE TABLE provider_usage_daily (
    provider_id        TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    day                TEXT NOT NULL,
    active_users       INTEGER NOT NULL DEFAULT 0,
    messages_sent      INTEGER NOT NULL DEFAULT 0,
    cross_app_messages INTEGER NOT NULL DEFAULT 0,
    storage_bytes      INTEGER NOT NULL DEFAULT 0,
    webhook_deliveries INTEGER NOT NULL DEFAULT 0,
    updated_at         INTEGER NOT NULL,
    PRIMARY KEY (provider_id, day)
  );

  CREATE TABLE usage_events (
    id          TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    user_id     TEXT,
    metric      TEXT NOT NULL,
    delta       INTEGER NOT NULL DEFAULT 1,
    meta        TEXT,
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX idx_usage_events_provider_time ON usage_events(provider_id, created_at DESC);

  CREATE TABLE call_sessions (
    id           TEXT PRIMARY KEY,
    chat_id      TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    initiator_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    call_type    TEXT NOT NULL DEFAULT 'audio' CHECK (call_type IN ('audio', 'video')),
    status       TEXT NOT NULL DEFAULT 'ringing' CHECK (status IN ('ringing', 'active', 'ended', 'missed')),
    started_at   INTEGER NOT NULL,
    ended_at     INTEGER
  );
  CREATE INDEX idx_calls_chat ON call_sessions(chat_id, started_at DESC);

  CREATE TABLE bot_configs (
    user_id     TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    webhook_url TEXT,
    api_key_hash TEXT,
    streaming   INTEGER NOT NULL DEFAULT 1,
    description TEXT,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  );
  `,
];
