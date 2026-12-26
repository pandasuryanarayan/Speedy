import { DEFAULT_PROVIDER_DOMAIN, DEFAULT_PROVIDER_ID, DEFAULT_PROVIDER_SLUG } from '../config.js';

/**
 * Native PostgreSQL production schema.
 * Epoch millisecond timestamps use BIGINT for exact API parity with SQLite.
 * For horizontal write scale, `messages` and `usage_events` can be range-partitioned
 * by `created_at` or hash-partitioned by `chat_id` in Phase 5+ operations.
 */
export const POSTGRES_MIGRATIONS = [
  // 1 - full multi-provider core schema (Phase 1)
  `
  CREATE TABLE IF NOT EXISTS providers (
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
    webhook_paused_at      BIGINT,
    max_connections        INTEGER NOT NULL DEFAULT 10000,
    rate_limit_rpm         INTEGER NOT NULL DEFAULT 600,
    max_upload_bytes       BIGINT NOT NULL DEFAULT 10485760,
    max_group_members      INTEGER NOT NULL DEFAULT 256,
    cross_provider_enabled INTEGER NOT NULL DEFAULT 1,
    feature_flags          TEXT NOT NULL DEFAULT '{}',
    push_config            TEXT NOT NULL DEFAULT '{}',
    retention_days         INTEGER,
    created_at             BIGINT NOT NULL,
    updated_at             BIGINT NOT NULL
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
    (EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT,
    (EXTRACT(EPOCH FROM NOW()) * 1000)::BIGINT
  ) ON CONFLICT (id) DO NOTHING;

  CREATE TABLE IF NOT EXISTS users (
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
    locked_until         BIGINT,
    last_seen_at         BIGINT,
    created_at           BIGINT NOT NULL,
    updated_at           BIGINT NOT NULL,
    email                TEXT,
    email_lower          TEXT,
    email_verified_at    BIGINT,
    email_hash           TEXT,
    phone_hash           TEXT,
    locale               TEXT NOT NULL DEFAULT 'en',
    totp_secret          TEXT,
    totp_enabled_at      BIGINT,
    backup_codes         TEXT,
    pin_hash             TEXT,
    UNIQUE (provider_id, username_lower)
  );
  CREATE INDEX IF NOT EXISTS idx_users_provider ON users(provider_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_provider_email ON users(provider_id, email_lower) WHERE email_lower IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_users_provider_external ON users(provider_id, external_user_id) WHERE external_user_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_users_phone_hash ON users(phone_hash) WHERE phone_hash IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_users_email_hash ON users(email_hash) WHERE email_hash IS NOT NULL;

  CREATE TABLE IF NOT EXISTS sessions (
    id                TEXT PRIMARY KEY,
    user_id           TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider_id       TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER_ID}',
    auth_method       TEXT NOT NULL DEFAULT 'password',
    family_id         TEXT NOT NULL,
    token_hash        TEXT NOT NULL UNIQUE,
    user_agent        TEXT,
    ip                TEXT,
    created_at        BIGINT NOT NULL,
    last_used_at      BIGINT NOT NULL,
    expires_at        BIGINT NOT NULL,
    family_started_at BIGINT,
    revoked_at        BIGINT,
    replaced_by       TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_family ON sessions(family_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_provider ON sessions(provider_id);

  CREATE TABLE IF NOT EXISTS attachments (
    id              TEXT PRIMARY KEY,
    owner_id        TEXT REFERENCES users(id) ON DELETE SET NULL,
    provider_id     TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER_ID}',
    storage_backend TEXT NOT NULL DEFAULT 'local',
    storage_key     TEXT NOT NULL UNIQUE,
    original_name   TEXT NOT NULL,
    mime            TEXT NOT NULL,
    size            BIGINT NOT NULL,
    sha256          TEXT NOT NULL,
    encrypted       INTEGER NOT NULL DEFAULT 0,
    created_at      BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_attachments_provider ON attachments(provider_id);

  CREATE TABLE IF NOT EXISTS chats (
    id                   TEXT PRIMARY KEY,
    type                 TEXT NOT NULL CHECK (type IN ('direct', 'group', 'channel')),
    title                TEXT,
    description          TEXT,
    avatar_attachment_id TEXT,
    direct_key           TEXT UNIQUE,
    created_by           TEXT REFERENCES users(id) ON DELETE SET NULL,
    seq                  BIGINT NOT NULL DEFAULT 0,
    is_cross_provider    INTEGER NOT NULL DEFAULT 0,
    consent_status       TEXT NOT NULL DEFAULT 'accepted' CHECK (consent_status IN ('accepted', 'pending', 'rejected')),
    requested_by         TEXT,
    retention_days       INTEGER,
    frozen_at            BIGINT,
    frozen_by            TEXT,
    last_message_hash    TEXT,
    created_at           BIGINT NOT NULL,
    updated_at           BIGINT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS chat_members (
    chat_id       TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    user_id       TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider_id   TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER_ID}',
    role          TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member', 'subscriber')),
    joined_at     BIGINT NOT NULL,
    last_read_seq BIGINT NOT NULL DEFAULT 0,
    last_read_at  BIGINT,
    muted         INTEGER NOT NULL DEFAULT 0,
    pinned        INTEGER NOT NULL DEFAULT 0,
    locked        INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (chat_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_chat_members_user ON chat_members(user_id);
  CREATE INDEX IF NOT EXISTS idx_chat_members_provider ON chat_members(provider_id);

  CREATE TABLE IF NOT EXISTS messages (
    id                   TEXT PRIMARY KEY,
    chat_id              TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    seq                  BIGINT NOT NULL,
    sender_id            TEXT REFERENCES users(id) ON DELETE SET NULL,
    sender_provider_id   TEXT,
    sender_session_id    TEXT,
    type                 TEXT NOT NULL DEFAULT 'text',
    content_type         TEXT NOT NULL DEFAULT 'text',
    body                 TEXT,
    metadata             TEXT,
    attachment_id        TEXT REFERENCES attachments(id) ON DELETE SET NULL,
    reply_to_id          TEXT,
    client_id            TEXT,
    prev_hash            TEXT,
    message_hash         TEXT,
    stream_status        TEXT NOT NULL DEFAULT 'complete',
    is_encrypted_payload INTEGER NOT NULL DEFAULT 1,
    created_at           BIGINT NOT NULL,
    edited_at            BIGINT,
    deleted_at           BIGINT,
    UNIQUE (chat_id, seq)
  );
  CREATE INDEX IF NOT EXISTS idx_messages_chat_seq ON messages(chat_id, seq DESC);
  CREATE INDEX IF NOT EXISTS idx_messages_sender ON messages(sender_id);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_client ON messages(chat_id, client_id) WHERE client_id IS NOT NULL;

  CREATE TABLE IF NOT EXISTS message_receipts (
    message_id   TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    delivered_at BIGINT,
    read_at      BIGINT,
    PRIMARY KEY (message_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS reactions (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji      TEXT NOT NULL,
    created_at BIGINT NOT NULL,
    PRIMARY KEY (message_id, user_id, emoji)
  );

  CREATE TABLE IF NOT EXISTS message_hides (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at BIGINT NOT NULL,
    PRIMARY KEY (message_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS message_mentions (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    PRIMARY KEY (message_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_message_mentions_user ON message_mentions(user_id);

  CREATE TABLE IF NOT EXISTS blocks (
    blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at BIGINT NOT NULL,
    PRIMARY KEY (blocker_id, blocked_id)
  );

  CREATE TABLE IF NOT EXISTS email_tokens (
    id         TEXT PRIMARY KEY,
    user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind       TEXT NOT NULL CHECK (kind IN ('verify', 'reset')),
    token_hash TEXT NOT NULL UNIQUE,
    expires_at BIGINT NOT NULL,
    used_at    BIGINT,
    created_at BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_email_tokens_user ON email_tokens(user_id);

  CREATE TABLE IF NOT EXISTS reports (
    id             TEXT PRIMARY KEY,
    reporter_id    TEXT REFERENCES users(id) ON DELETE SET NULL,
    provider_id    TEXT,
    cross_provider INTEGER NOT NULL DEFAULT 0,
    chat_id        TEXT REFERENCES chats(id) ON DELETE SET NULL,
    message_id     TEXT REFERENCES messages(id) ON DELETE SET NULL,
    reason         TEXT NOT NULL,
    details        TEXT,
    status         TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'dismissed')),
    resolution     TEXT,
    resolved_by    TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at     BIGINT NOT NULL,
    resolved_at    BIGINT
  );
  CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status, created_at DESC);

  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id           TEXT PRIMARY KEY,
    user_id      TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider_id  TEXT NOT NULL DEFAULT '${DEFAULT_PROVIDER_ID}',
    platform     TEXT NOT NULL DEFAULT 'web',
    device_token TEXT,
    endpoint     TEXT NOT NULL UNIQUE,
    p256dh       TEXT NOT NULL,
    auth         TEXT NOT NULL,
    created_at   BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(user_id);

  CREATE TABLE IF NOT EXISTS audit_log (
    id          TEXT PRIMARY KEY,
    user_id     TEXT,
    provider_id TEXT,
    actor_role  TEXT,
    action      TEXT NOT NULL,
    ip          TEXT,
    user_agent  TEXT,
    meta        TEXT,
    prev_hash   TEXT,
    entry_hash  TEXT,
    created_at  BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at DESC);
  `,
  // 2 - RBAC & dual-control tables (Phase 2)
  `
  CREATE TABLE IF NOT EXISTS provider_members (
    provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role        TEXT NOT NULL CHECK (role IN ('provider_owner', 'provider_dev', 'provider_moderator')),
    created_at  BIGINT NOT NULL,
    PRIMARY KEY (provider_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_provider_members_user ON provider_members(user_id);

  CREATE TABLE IF NOT EXISTS legal_access_requests (
    id               TEXT PRIMARY KEY,
    requested_by     TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    chat_id          TEXT NOT NULL REFERENCES chats(id) ON DELETE RESTRICT,
    seq_from         BIGINT,
    seq_to           BIGINT,
    case_reference   TEXT NOT NULL,
    reason           TEXT NOT NULL,
    duration_minutes INTEGER NOT NULL DEFAULT 120,
    status           TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied', 'expired', 'revoked')),
    decided_by       TEXT REFERENCES users(id) ON DELETE SET NULL,
    decided_at       BIGINT,
    decision_note    TEXT,
    created_at       BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_legal_requests_status ON legal_access_requests(status, created_at DESC);

  CREATE TABLE IF NOT EXISTS legal_access_grants (
    id              TEXT PRIMARY KEY,
    request_id      TEXT NOT NULL UNIQUE REFERENCES legal_access_requests(id) ON DELETE RESTRICT,
    grantee_id      TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    master_admin_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    chat_id         TEXT NOT NULL REFERENCES chats(id) ON DELETE RESTRICT,
    seq_from        BIGINT,
    seq_to          BIGINT,
    case_reference  TEXT NOT NULL,
    granted_at      BIGINT NOT NULL,
    expires_at      BIGINT NOT NULL,
    revoked_at      BIGINT,
    uses_count      INTEGER NOT NULL DEFAULT 0,
    grant_signature TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_legal_grants_grantee ON legal_access_grants(grantee_id, chat_id, expires_at);
  `,
  // 3 - outbox, custody history, legal exports, webhooks, WORM (Phase 3)
  `
  CREATE TABLE IF NOT EXISTS outbox_events (
    id            TEXT PRIMARY KEY,
    event_type    TEXT NOT NULL,
    provider_id   TEXT,
    chat_id       TEXT,
    payload       TEXT NOT NULL,
    status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'published', 'failed')),
    attempts      INTEGER NOT NULL DEFAULT 0,
    next_retry_at BIGINT NOT NULL DEFAULT 0,
    last_error    TEXT,
    created_at    BIGINT NOT NULL,
    published_at  BIGINT
  );
  CREATE INDEX IF NOT EXISTS idx_outbox_pending ON outbox_events(status, next_retry_at, created_at);

  CREATE TABLE IF NOT EXISTS message_history (
    id                TEXT PRIMARY KEY,
    message_id        TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    chat_id           TEXT NOT NULL,
    seq               BIGINT NOT NULL,
    version           INTEGER NOT NULL,
    previous_body     TEXT,
    previous_metadata TEXT,
    previous_hash     TEXT,
    edited_by         TEXT,
    edited_at         BIGINT NOT NULL,
    change_type       TEXT NOT NULL CHECK (change_type IN ('edit', 'delete', 'moderation_remove'))
  );
  CREATE INDEX IF NOT EXISTS idx_message_history_msg ON message_history(message_id, version);

  CREATE TABLE IF NOT EXISTS legal_exports (
    id               TEXT PRIMARY KEY,
    grant_id         TEXT NOT NULL REFERENCES legal_access_grants(id) ON DELETE RESTRICT,
    exported_by      TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    chat_id          TEXT NOT NULL,
    case_reference   TEXT NOT NULL,
    seq_from         BIGINT,
    seq_to           BIGINT,
    bundle_sha256    TEXT NOT NULL,
    signature        TEXT NOT NULL,
    signing_key_id   TEXT NOT NULL,
    worm_storage_key TEXT,
    message_count    INTEGER NOT NULL DEFAULT 0,
    created_at       BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_legal_exports_chat ON legal_exports(chat_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS webhook_deliveries (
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
    next_retry_at    BIGINT NOT NULL DEFAULT 0,
    created_at       BIGINT NOT NULL,
    delivered_at     BIGINT
  );
  CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_provider ON webhook_deliveries(provider_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_pending ON webhook_deliveries(status, next_retry_at);

  CREATE TABLE IF NOT EXISTS worm_archives (
    id            TEXT PRIMARY KEY,
    resource_type TEXT NOT NULL,
    resource_id   TEXT NOT NULL,
    sha256        TEXT NOT NULL,
    signature     TEXT NOT NULL,
    storage_key   TEXT NOT NULL UNIQUE,
    created_at    BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_worm_archives_resource ON worm_archives(resource_type, resource_id);
  `,
  // 4 - usage metering, calls, bots (Phase 4 & 5)
  `
  CREATE TABLE IF NOT EXISTS provider_usage_daily (
    provider_id        TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    day                TEXT NOT NULL,
    active_users       INTEGER NOT NULL DEFAULT 0,
    messages_sent      INTEGER NOT NULL DEFAULT 0,
    cross_app_messages INTEGER NOT NULL DEFAULT 0,
    storage_bytes      BIGINT NOT NULL DEFAULT 0,
    webhook_deliveries INTEGER NOT NULL DEFAULT 0,
    updated_at         BIGINT NOT NULL,
    PRIMARY KEY (provider_id, day)
  );

  CREATE TABLE IF NOT EXISTS usage_events (
    id          TEXT PRIMARY KEY,
    provider_id TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    user_id     TEXT,
    metric      TEXT NOT NULL,
    delta       BIGINT NOT NULL DEFAULT 1,
    meta        TEXT,
    created_at  BIGINT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_usage_events_provider_time ON usage_events(provider_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS call_sessions (
    id           TEXT PRIMARY KEY,
    chat_id      TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    initiator_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    call_type    TEXT NOT NULL DEFAULT 'audio' CHECK (call_type IN ('audio', 'video')),
    status       TEXT NOT NULL DEFAULT 'ringing' CHECK (status IN ('ringing', 'active', 'ended', 'missed')),
    started_at   BIGINT NOT NULL,
    ended_at     BIGINT
  );
  CREATE INDEX IF NOT EXISTS idx_calls_chat ON call_sessions(chat_id, started_at DESC);

  CREATE TABLE IF NOT EXISTS bot_configs (
    user_id      TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    provider_id  TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
    webhook_url  TEXT,
    api_key_hash TEXT,
    streaming    INTEGER NOT NULL DEFAULT 1,
    description  TEXT,
    created_at   BIGINT NOT NULL,
    updated_at   BIGINT NOT NULL
  );
  `,
];
