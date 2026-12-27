/**
 * Speedy 2.0 Platform Tests (Phases 1-5):
 * - Pluggable DB / PostgreSQL SQL portability
 * - Multi-provider isolation, dynamic CORS, /v1 + deprecated /api alias
 * - Hosted Auth + BYOA token-exchange + dual-key rotation
 * - Cross-provider discovery (handles/SHA-256) + message-request consent gate
 * - Broadcast channels (subscriber read-only) + rich structured messages
 * - Transactional Outbox + HMAC webhook signing/verification + circuit/replay
 * - 4-layer RBAC + Kill-switches (freeze chat, suspend provider)
 * - Dual-Control Chain of Custody (master_admin -> super_admin) + Ed25519 + WORM
 * - Headless JS/TS SDK (@speedy-chat/sdk) + S3 SigV4 presigning
 * - Usage analytics + WebRTC ICE/calls + streaming bots + safety link checks
 */
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'speedy-v2-test-'));
process.env.NODE_ENV = 'test';
process.env.DATA_DIR = tmpDir;
process.env.UPLOAD_DIR = path.join(tmpDir, 'uploads');
process.env.WORM_DIR = path.join(tmpDir, 'worm');
process.env.PORT = '0';
process.env.MASTER_ADMIN_USERNAMES = 'rootmaster';
process.env.SUPER_ADMIN_USERNAMES = 'opsadmin';

const { migrate } = await import('../src/db/migrate.js');
const { all, get, run } = await import('../src/db/index.js');
const { convertPlaceholders, normalizeRow, splitStatements } = await import('../src/db/sql.js');
const { createApp } = await import('../src/app.js');
const { createRealtime } = await import('../src/realtime/io.js');
const { drainOutboxBatch } = await import('../src/realtime/outbox.js');
const { signWebhookPayload } = await import('../src/modules/webhooks/service.js');
const { createS3Storage } = await import('../src/lib/storage/s3.js');
const { scanMessageSafety } = await import('../src/lib/safety.js');
const { SpeedyClient } = await import('../../packages/sdk-js/src/index.js');

let server;
let baseUrl;
let masterToken;
let superToken;
let appA;
let appB;
let aliceAToken;
let aliceAUser;
let bobBToken;
let bobBUser;
let crossChatId;

async function api(pathname, { method = 'GET', body, token, headers = {} } = {}) {
  const h = { Accept: 'application/json', ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) {
    h['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  const res = await fetch(`${baseUrl}${pathname}`, { method, headers: h, body });
  const isJson = (res.headers.get('content-type') || '').includes('json');
  const json = isJson ? await res.json().catch(() => null) : await res.text();
  return { status: res.status, data: isJson ? json?.data : json, error: isJson ? json?.error : null, headers: res.headers };
}

before(async () => {
  await migrate({ quiet: true });
  server = http.createServer(createApp());
  createRealtime(server);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  // Bootstrap master_admin and super_admin
  const m = await api('/v1/auth/register', {
    method: 'POST',
    body: { username: 'rootmaster', displayName: 'Master Admin', password: 'strong-master-password' },
  });
  assert.equal(m.status, 201);
  await run("UPDATE users SET role = 'master_admin' WHERE id = ?", [m.data.user.id]);
  const mLogin = await api('/v1/auth/login', {
    method: 'POST',
    body: { username: 'rootmaster', password: 'strong-master-password' },
  });
  masterToken = mLogin.data.accessToken;

  const s = await api('/v1/auth/register', {
    method: 'POST',
    body: { username: 'opsadmin', displayName: 'Super Admin', password: 'strong-super-password' },
  });
  assert.equal(s.status, 201);
  await run("UPDATE users SET role = 'super_admin' WHERE id = ?", [s.data.user.id]);
  const sLogin = await api('/v1/auth/login', {
    method: 'POST',
    body: { username: 'opsadmin', password: 'strong-super-password' },
  });
  superToken = sLogin.data.accessToken;
});

after(async () => {
  server.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Phase 1: PostgreSQL SQL portability helpers work accurately', () => {
  const sql = "SELECT * FROM users WHERE username = ? AND note = 'why?' AND provider_id = ?";
  assert.equal(convertPlaceholders(sql), "SELECT * FROM users WHERE username = $1 AND note = 'why?' AND provider_id = $2");

  const stmts = splitStatements("CREATE TABLE t (a TEXT); -- comment;\nINSERT INTO t VALUES ('x;y');");
  assert.equal(stmts.length, 2);

  const row = normalizeRow({ seq: '42', c: '7', created_at: '1700000000000', name: 'ok' });
  assert.equal(row.seq, 42);
  assert.equal(row.c, 7);
  assert.equal(row.created_at, 1700000000000);
  assert.equal(row.name, 'ok');
});

test('Phase 1: /v1 metadata and deprecated /api alias headers', async () => {
  const v1 = await api('/v1');
  assert.equal(v1.status, 200);
  assert.equal(v1.data.apiVersion, 'v1');
  assert.equal(v1.data.db, 'sqlite');

  const legacy = await api('/api/auth/me', { token: superToken });
  assert.equal(legacy.status, 200);
  assert.equal(legacy.headers.get('deprecation'), 'true');
  assert.ok(legacy.headers.get('link')?.includes('/v1'));
});

test('Phase 1 & 2: Provider registration, dynamic CORS, and same username across apps', async () => {
  const createA = await api('/v1/admin/providers', {
    method: 'POST',
    token: superToken,
    body: {
      slug: 'appa',
      name: 'App A',
      domain: 'appa.chat',
      authMode: 'hosted',
      allowedOrigins: ['https://appa.example.com'],
    },
  });
  assert.equal(createA.status, 201);
  appA = createA.data;

  const createB = await api('/v1/admin/providers', {
    method: 'POST',
    token: superToken,
    body: {
      slug: 'appb',
      name: 'App B',
      domain: 'appb.chat',
      authMode: 'byoa',
      allowedOrigins: ['https://appb.example.com'],
    },
  });
  assert.equal(createB.status, 201);
  appB = createB.data;

  // Dynamic CORS allows App A origin and rejects unknown origin
  const okCors = await api('/v1/auth/me', { token: superToken, headers: { Origin: 'https://appa.example.com' } });
  assert.equal(okCors.status, 200);
  assert.equal(okCors.headers.get('access-control-allow-origin'), 'https://appa.example.com');

  const badCors = await api('/v1/auth/me', { token: superToken, headers: { Origin: 'https://evil.example.net' } });
  assert.equal(badCors.status, 403);

  // Register alice on App A (Hosted Auth)
  const phoneHash = crypto.createHash('sha256').update('+919999900001').digest('hex');
  const regA = await api('/v1/auth/register', {
    method: 'POST',
    headers: { 'X-Provider-Slug': 'appa' },
    body: { username: 'alice', displayName: 'Alice A', password: 'strong-alice-password', phoneHash },
  });
  assert.equal(regA.status, 201);
  assert.equal(regA.data.user.globalHandle, 'alice@appa.chat');
  aliceAToken = regA.data.accessToken;
  aliceAUser = regA.data.user;

  // Same username "alice" is allowed on App B via BYOA token-exchange!
  const exAliceB = await api('/v1/auth/token-exchange', {
    method: 'POST',
    headers: { 'X-Provider-Key': appB.credentials.apiKey },
    body: { externalUserId: 'b-alice-1', username: 'alice', displayName: 'Alice B' },
  });
  assert.equal(exAliceB.status, 200);
  assert.equal(exAliceB.data.user.globalHandle, 'alice@appb.chat');

  // Hosted register is rejected on BYOA provider
  const blockedReg = await api('/v1/auth/register', {
    method: 'POST',
    headers: { 'X-Provider-Slug': 'appb' },
    body: { username: 'charlie', displayName: 'Charlie', password: 'strong-charlie-pass' },
  });
  assert.equal(blockedReg.status, 403);

  // Provision Bob on App B via BYOA
  const exBob = await api('/v1/auth/token-exchange', {
    method: 'POST',
    headers: { 'X-Provider-Key': appB.credentials.apiKey },
    body: { externalUserId: 'b-bob-1', username: 'bob', displayName: 'Bob B' },
  });
  assert.equal(exBob.status, 200);
  assert.equal(exBob.data.user.globalHandle, 'bob@appb.chat');
  bobBToken = exBob.data.accessToken;
  bobBUser = exBob.data.user;
});

test('Phase 2: Dual-key zero-downtime API key rotation and portal RBAC isolation', async () => {
  // Assign alice as provider_owner of App A only
  const assign = await api(`/v1/portal/providers/${appA.provider.id}/members`, {
    method: 'POST',
    token: superToken,
    body: { userId: aliceAUser.id, role: 'provider_owner' },
  });
  assert.equal(assign.status, 201);

  // Alice can access App A portal, NOT App B portal
  const okPortal = await api(`/v1/portal/providers/${appA.provider.id}`, { token: aliceAToken });
  assert.equal(okPortal.status, 200);
  const deniedPortal = await api(`/v1/portal/providers/${appB.provider.id}`, { token: aliceAToken });
  assert.equal(deniedPortal.status, 403);

  // Rotate App B key (old key still works as secondary until revoked)
  const oldKey = appB.credentials.apiKey;
  const rot = await api(`/v1/portal/providers/${appB.provider.id}/keys/rotate`, {
    method: 'POST',
    token: superToken,
  });
  assert.equal(rot.status, 200);
  const newKey = rot.data.apiKey;

  const stillWorks = await api('/v1/auth/token-exchange', {
    method: 'POST',
    headers: { 'X-Provider-Key': oldKey },
    body: { externalUserId: 'b-bob-1', displayName: 'Bob B' },
  });
  assert.equal(stillWorks.status, 200);

  await api(`/v1/portal/providers/${appB.provider.id}/keys/revoke-secondary`, { method: 'POST', token: superToken });
  const revoked = await api('/v1/auth/token-exchange', {
    method: 'POST',
    headers: { 'X-Provider-Key': oldKey },
    body: { externalUserId: 'b-bob-1', displayName: 'Bob B' },
  });
  assert.equal(revoked.status, 401);

  const newWorks = await api('/v1/auth/token-exchange', {
    method: 'POST',
    headers: { 'X-Provider-Key': newKey },
    body: { externalUserId: 'b-bob-1', displayName: 'Bob B' },
  });
  assert.equal(newWorks.status, 200);
  appB.credentials.apiKey = newKey;
});

test('Phase 3: Cross-app lookup, message request consent gate, outbox, hash chain & history', async () => {
  const phoneHash = crypto.createHash('sha256').update('+919999900001').digest('hex');
  const lookup = await api('/v1/users/lookup', {
    method: 'POST',
    token: bobBToken,
    body: { handles: ['alice@appa.chat'], phoneHashes: [phoneHash] },
  });
  assert.equal(lookup.status, 200);
  assert.equal(lookup.data.users.length, 1);
  assert.equal(lookup.data.users[0].globalHandle, 'alice@appa.chat');

  // Alice (App A) starts cross-app DM with Bob (App B) by handle
  const direct = await api('/v1/chats/direct', {
    method: 'POST',
    token: aliceAToken,
    body: { handle: 'bob@appb.chat' },
  });
  assert.equal(direct.status, 201);
  assert.equal(direct.data.chat.isCrossProvider, true);
  assert.equal(direct.data.chat.consentStatus, 'pending');
  crossChatId = direct.data.chat.id;

  // Send initial message (creates outbox event + SHA-256 hash chain)
  const msg1 = await api(`/v1/chats/${crossChatId}/messages`, {
    method: 'POST',
    token: aliceAToken,
    body: { type: 'text', body: 'Original evidence message #1' },
  });
  assert.equal(msg1.status, 201);
  assert.match(msg1.data.message.messageHash, /^[a-f0-9]{64}$/);

  const outboxRows = await all('SELECT * FROM outbox_events WHERE chat_id = ?', [crossChatId]);
  assert.ok(outboxRows.length >= 1);
  await drainOutboxBatch(10);
  const drained = await get('SELECT status FROM outbox_events WHERE id = ?', [outboxRows[0].id]);
  assert.equal(drained.status, 'published');

  // Edit msg1 -> original ciphertext preserved in message_history
  const edited = await api(`/v1/messages/${msg1.data.message.id}`, {
    method: 'PATCH',
    token: aliceAToken,
    body: { body: 'Edited message #1' },
  });
  assert.equal(edited.status, 200);
  const hist = await all('SELECT * FROM message_history WHERE message_id = ?', [msg1.data.message.id]);
  assert.equal(hist.length, 1);
  assert.equal(hist[0].change_type, 'edit');

  // Bob accepts message request and replies with a structured card (payment type removed)
  const acc = await api(`/v1/chats/${crossChatId}/accept`, { method: 'POST', token: bobBToken });
  assert.equal(acc.status, 200);
  assert.equal(acc.data.consentStatus, 'accepted');

  const rejectedPay = await api(`/v1/chats/${crossChatId}/messages`, {
    method: 'POST',
    token: bobBToken,
    body: { type: 'payment', body: 'Removed type', metadata: { amount: 100 } },
  });
  assert.equal(rejectedPay.status, 422);

  const msg2 = await api(`/v1/chats/${crossChatId}/messages`, {
    method: 'POST',
    token: bobBToken,
    body: { type: 'card', body: 'Order update', metadata: { title: 'Dispatch #123', subtitle: 'Confirmed' } },
  });
  assert.equal(msg2.status, 201);
  assert.equal(msg2.data.message.metadata.title, 'Dispatch #123');
  assert.equal(msg2.data.message.prevHash, msg1.data.message.messageHash);

  // Hash-chain integrity check passes without exposing plaintext
  const verify = await api(`/v1/custody/verify/${crossChatId}`, { token: superToken });
  assert.equal(verify.status, 200);
  assert.equal(verify.data.intact, true);
  assert.equal(verify.data.verifiedHashedMessages, 2);
});

test('Phase 3: Dual-Control (master_admin -> super_admin) Chain of Custody & WORM export', async () => {
  // super_admin requests legal access
  const reqRes = await api('/v1/custody/requests', {
    method: 'POST',
    token: superToken,
    body: {
      chatId: crossChatId,
      caseReference: 'CASE-2026-IND-99',
      reason: 'Court warrant verification test for cross-app evidence',
      durationMinutes: 60,
    },
  });
  assert.equal(reqRes.status, 201);
  const requestId = reqRes.data.request.id;

  // super_admin CANNOT approve their own request!
  const selfApprove = await api(`/v1/custody/requests/${requestId}/decide`, {
    method: 'POST',
    token: superToken,
    body: { decision: 'approve' },
  });
  assert.equal(selfApprove.status, 403);

  // master_admin approves request -> issues Ed25519 signed time-bound grant
  const approve = await api(`/v1/custody/requests/${requestId}/decide`, {
    method: 'POST',
    token: masterToken,
    body: { decision: 'approve', note: 'Verified court order' },
  });
  assert.equal(approve.status, 200);
  const grantId = approve.data.grant.grantId;

  // Export decrypted signed bundle as super_admin
  const exp = await api('/v1/custody/exports', {
    method: 'POST',
    token: superToken,
    body: { grantId, format: 'json' },
  });
  assert.equal(exp.status, 201);
  assert.equal(exp.data.bundle.integrity.intact, true);
  assert.equal(exp.data.bundle.messages.length, 2);
  assert.equal(exp.data.bundle.messages[0].history[0].previousBody, 'Original evidence message #1');
  assert.equal(exp.data.bundle.dualControl.approvedByMasterAdminId !== undefined, true);

  // Independently verify Ed25519 signature using public key
  const pubKey = await api('/v1/custody/public-key');
  const verified = await api('/v1/custody/verify-bundle', {
    method: 'POST',
    body: { bundle: exp.data.bundle, signature: exp.data.signature, publicKeyPem: pubKey.data.publicKeyPem },
  });
  assert.equal(verified.status, 200);
  assert.equal(verified.data.valid, true);

  // Tampering with bundle breaks signature verification
  const tampered = { ...exp.data.bundle, caseReference: 'FORGED' };
  const badVerify = await api('/v1/custody/verify-bundle', {
    method: 'POST',
    body: { bundle: tampered, signature: exp.data.signature },
  });
  assert.equal(badVerify.data.valid, false);

  // master_admin revokes grant -> subsequent export blocked
  const rev = await api(`/v1/custody/grants/${grantId}/revoke`, { method: 'POST', token: masterToken });
  assert.equal(rev.status, 200);
  const afterRevoke = await api('/v1/custody/exports', {
    method: 'POST',
    token: superToken,
    body: { grantId },
  });
  assert.equal(afterRevoke.status, 403);
});

test('Phase 4 & 5: Headless JS SDK, channels, bots, WebRTC calls, safety check, freeze & usage', async () => {
  // Channel creation: subscriber cannot post
  const ch = await api('/v1/chats/channel', {
    method: 'POST',
    token: aliceAToken,
    body: { title: 'App A Updates', subscriberIds: [bobBUser.id] },
  });
  assert.equal(ch.status, 201);
  const ownerPost = await api(`/v1/chats/${ch.data.chat.id}/messages`, {
    method: 'POST',
    token: aliceAToken,
    body: { type: 'text', body: 'Official release announcement' },
  });
  assert.equal(ownerPost.status, 201);
  const subPost = await api(`/v1/chats/${ch.data.chat.id}/messages`, {
    method: 'POST',
    token: bobBToken,
    body: { type: 'text', body: 'Trying to spam channel' },
  });
  assert.equal(subPost.status, 403);

  // Headless JS SDK after_seq catch-up sync
  const sdk = new SpeedyClient({ baseUrl, accessToken: bobBToken });
  const synced = await sdk.syncSinceLastSeq(crossChatId);
  assert.equal(synced.messages.length, 2);
  assert.equal(sdk.syncCache.getLastSeq(crossChatId), 2);
  const delta = await sdk.syncSinceLastSeq(crossChatId);
  assert.equal(delta.messages.length, 0);

  // Safety scanner catches raw IP phishing links
  assert.equal(scanMessageSafety('click http://192.168.1.5/login.exe now').safe, false);
  assert.equal(scanMessageSafety('visit https://speedy.chat/docs').safe, true);

  // Webhook HMAC signature format
  const sig = signWebhookPayload('whsec_test', 1700000000, '{"ok":true}');
  assert.match(sig, /^t=1700000000,v1=[a-f0-9]{64}$/);

  // S3 SigV4 presign helper generates signed URL
  const s3 = createS3Storage({
    s3Endpoint: 'https://minio.local',
    s3Region: 'ap-south-1',
    s3Bucket: 'speedy-media',
    s3AccessKeyId: 'testkey',
    s3SecretAccessKey: 'testsecret',
  });
  const presigned = await s3.createPresignedUploadUrl('appa/file.png');
  assert.ok(presigned.url.includes('X-Amz-Signature='));

  // Admin freeze chat kill-switch
  const freeze = await api(`/v1/admin/chats/${crossChatId}/freeze`, {
    method: 'POST',
    token: superToken,
    body: { frozen: true },
  });
  assert.equal(freeze.status, 200);
  const frozenSend = await api(`/v1/chats/${crossChatId}/messages`, {
    method: 'POST',
    token: aliceAToken,
    body: { type: 'text', body: 'blocked while frozen' },
  });
  assert.equal(frozenSend.status, 423);

  // WebRTC ICE servers & call session
  const ice = await api('/v1/calls/ice-servers', { token: aliceAToken });
  assert.equal(ice.status, 200);
  assert.ok(ice.data.iceServers.length >= 1);
  const call = await api('/v1/calls', { method: 'POST', token: aliceAToken, body: { chatId: crossChatId, callType: 'video' } });
  assert.equal(call.status, 201);

  // First-class bot provisioning & message sending
  const botRes = await api(`/v1/portal/providers/${appA.provider.id}/bots`, {
    method: 'POST',
    token: aliceAToken,
    body: { username: 'helperbot', displayName: 'Helper Bot', streaming: true },
  });
  assert.equal(botRes.status, 201);
  await api(`/v1/chats/${ch.data.chat.id}/members`, {
    method: 'POST',
    token: aliceAToken,
    body: { memberIds: [botRes.data.bot.id], role: 'admin' },
  });
  const botMsg = await api('/v1/bots/messages', {
    method: 'POST',
    headers: { 'X-Bot-Key': botRes.data.apiKey },
    body: { chatId: ch.data.chat.id, type: 'text', body: 'Bot streaming reply', streamStatus: 'streaming' },
  });
  assert.equal(botMsg.status, 201);

  // Usage analytics rollup
  const usageRes = await api(`/v1/portal/providers/${appA.provider.id}/usage`, { token: aliceAToken });
  assert.equal(usageRes.status, 200);
  assert.ok(usageRes.data.totals.messagesSent >= 1);
});

test('Admin & Developer Portal API contracts, metadata-only chats, pushMeta & delivery fan-out', async () => {
  // 1. Public provider selector endpoint (no secrets exposed)
  const pub = await api('/v1/providers/public');
  assert.equal(pub.status, 200);
  assert.ok(Array.isArray(pub.data.providers));
  const appAPublic = pub.data.providers.find((p) => p.slug === 'appa');
  assert.ok(appAPublic);
  assert.equal(appAPublic.domain, 'appa.chat');
  assert.equal('apiKeyPrefix' in appAPublic, false);
  assert.equal('webhookSecret' in appAPublic, false);
  assert.equal('planTier' in appAPublic, false);

  // 2. my-providers returns platform_override for super_admin and scoped role for provider_owner
  const superMine = await api('/v1/portal/my-providers', { token: superToken });
  assert.equal(superMine.status, 200);
  assert.ok(superMine.data.providers.some((p) => p.slug === 'appa' && p.role === 'platform_override'));
  assert.ok(superMine.data.providers.some((p) => p.slug === 'appb' && p.role === 'platform_override'));

  const aliceMine = await api('/v1/portal/my-providers', { token: aliceAToken });
  assert.equal(aliceMine.status, 200);
  assert.equal(aliceMine.data.providers.length, 1);
  assert.equal(aliceMine.data.providers[0].id, appA.provider.id);
  assert.equal(aliceMine.data.providers[0].role, 'provider_owner');
  assert.equal('planTier' in aliceMine.data.providers[0], false);

  // 3. Sandbox key rotation returns sk_test_... once
  const rotSb = await api(`/v1/portal/providers/${appA.provider.id}/sandbox-key/rotate`, {
    method: 'POST',
    token: aliceAToken,
    body: {},
  });
  assert.equal(rotSb.status, 200);
  assert.match(rotSb.data.sandboxKey, /^sk_test_/);

  // 4. Push config returns safe pushMeta without leaking vapidPrivateKey
  const savedPush = await api(`/v1/portal/providers/${appA.provider.id}`, {
    method: 'PATCH',
    token: aliceAToken,
    body: {
      pushConfig: {
        vapidPublicKey: 'BPUBLICKEY12345',
        vapidPrivateKey: 'SECRETPRIVATEKEY999',
        vapidSubject: 'mailto:ops@appa.chat',
        fcmProjectId: 'appa-fcm',
        apnsTopic: 'chat.appa.ios',
      },
    },
  });
  assert.equal(savedPush.status, 200);
  assert.equal(savedPush.data.provider.pushMeta.vapidPublicKey, 'BPUBLICKEY12345');
  assert.equal(savedPush.data.provider.pushMeta.hasVapidPrivateKey, true);
  assert.equal('vapidPrivateKey' in savedPush.data.provider.pushMeta, false);
  assert.equal(JSON.stringify(savedPush.data).includes('SECRETPRIVATEKEY999'), false);

  // 5. Handle-based team invite & provider-scoped user list
  const carolReg = await api('/v1/auth/register', {
    method: 'POST',
    body: { username: 'carolmod', displayName: 'Carol Mod', password: 'strong-password-123', providerSlug: 'appa' },
  });
  assert.equal(carolReg.status, 201);
  const invite = await api(`/v1/portal/providers/${appA.provider.id}/members`, {
    method: 'POST',
    token: aliceAToken,
    body: { handle: 'carolmod@appa.chat', role: 'provider_moderator' },
  });
  assert.equal(invite.status, 201);

  const provUsers = await api(`/v1/portal/providers/${appA.provider.id}/users`, { token: carolReg.data.accessToken });
  assert.equal(provUsers.status, 200);
  assert.ok(provUsers.data.users.every((u) => u.providerId === appA.provider.id));
  assert.ok(provUsers.data.users.some((u) => u.globalHandle === 'alice@appa.chat'));

  // Provider moderator cannot disable users in App B
  const crossBan = await api(`/v1/portal/providers/${appA.provider.id}/users/${bobBUser.id}/disable`, {
    method: 'POST',
    token: carolReg.data.accessToken,
    body: { disabled: true },
  });
  assert.equal(crossBan.status, 403);

  // 6. Admin chats endpoint returns provider attribution & metadata ONLY (ZERO plaintext!)
  const adminChats = await api('/v1/admin/chats?crossProvider=true', { token: superToken });
  assert.equal(adminChats.status, 200);
  const foundCross = adminChats.data.chats.find((c) => c.id === crossChatId);
  assert.ok(foundCross);
  assert.equal(foundCross.isCrossProvider, true);
  assert.equal(foundCross.frozen, true);
  assert.equal(foundCross.memberCount, 2);
  const domains = foundCross.providers.map((p) => p.domain).sort();
  assert.deepEqual(domains, ['appa.chat', 'appb.chat']);
  const rawChatsJson = JSON.stringify(adminChats.data);
  assert.equal(rawChatsJson.includes('Original evidence message #1'), false);
  assert.equal(rawChatsJson.includes('Edited message #1'), false);

  // 7. Audit log & Custody exports return normalized camelCase DTOs
  const auditRes = await api('/v1/admin/audit-log?limit=20', { token: superToken });
  assert.equal(auditRes.status, 200);
  assert.ok(auditRes.data.entries.length > 0);
  const sampleEntry = auditRes.data.entries[0];
  assert.ok('entryHash' in sampleEntry && 'prevHash' in sampleEntry && 'createdAt' in sampleEntry && 'actorRole' in sampleEntry);

  const exportsRes = await api('/v1/custody/exports', { token: superToken });
  assert.equal(exportsRes.status, 200);
  assert.ok(exportsRes.data.exports.length >= 1);
  const sampleExp = exportsRes.data.exports[0];
  assert.ok('bundleSha256' in sampleExp && 'wormStorageKey' in sampleExp && 'messageCount' in sampleExp);

  // 8. Dual-room fan-out test: verify MESSAGE_NEW targets chat room + every member's user room
  const { bus, EVENTS } = await import('../src/realtime/bus.js');
  const dummyServer = http.createServer();
  const testIo = createRealtime(dummyServer);
  const targetedRooms = [];
  const origTo = testIo.to.bind(testIo);
  testIo.to = (room) => {
    targetedRooms.push(room);
    const chain = {
      to: (nextRoom) => {
        targetedRooms.push(nextRoom);
        return chain;
      },
      emit: () => {},
    };
    return chain;
  };
  bus.emit(EVENTS.MESSAGE_NEW, {
    chatId: crossChatId,
    memberIds: [aliceAUser.id, bobBUser.id],
    senderId: aliceAUser.id,
    mentions: [],
    message: { id: 'm-test', type: 'text', body: 'hi', sender: { displayName: 'Alice' } },
  });
  testIo.to = origTo;
  testIo.cleanup();
  testIo.close();
  assert.ok(targetedRooms.includes(`chat:${crossChatId}`));
  assert.ok(targetedRooms.includes(`user:${bobBUser.id}`));
  assert.ok(targetedRooms.includes(`user:${aliceAUser.id}`));
});

test('SERVICE_ROLE isolation separates public, portal, admin APIs and static web apps', async () => {
  assert.throws(() => createApp({ serviceRole: 'invalid-role' }), /Invalid serviceRole/);

  const startIsolated = async (role) => {
    const srv = http.createServer(createApp({ serviceRole: role }));
    await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${srv.address().port}`;
    return {
      url,
      close: () => new Promise((resolve) => srv.close(resolve)),
      get: async (p, token) => {
        const res = await fetch(`${url}${p}`, {
          redirect: 'manual',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        return { status: res.status, location: res.headers.get('location'), text: await res.text() };
      },
    };
  };

  // 1. public role: chat only (portal, admin, custody return 404)
  const pubSrv = await startIsolated('public');
  try {
    assert.equal((await pubSrv.get('/healthz')).status, 200);
    assert.equal((await pubSrv.get('/v1/chats', aliceAToken)).status, 200);
    assert.equal((await pubSrv.get('/v1/providers/public')).status, 200);
    assert.equal((await pubSrv.get('/v1/portal/my-providers', aliceAToken)).status, 404);
    assert.equal((await pubSrv.get('/v1/admin/overview', superToken)).status, 404);
    assert.equal((await pubSrv.get('/v1/custody/public-key')).status, 404);
    const pubHtml = await pubSrv.get('/');
    assert.equal(pubHtml.status, 200);
    assert.ok(pubHtml.text.includes('./css/chat.css'));
    assert.equal(pubHtml.text.includes('console.css'), false);
    assert.equal(pubHtml.text.includes('Platform Admin'), false);
    assert.equal(pubHtml.text.includes('Developer Portal'), false);
  } finally {
    await pubSrv.close();
  }

  // 2. portal role: provider portal only (admin, custody, chats return 404)
  const portalSrv = await startIsolated('portal');
  try {
    assert.equal((await portalSrv.get('/v1/portal/my-providers', aliceAToken)).status, 200);
    assert.equal((await portalSrv.get('/v1/providers/public')).status, 200);
    assert.equal((await portalSrv.get('/v1/admin/overview', superToken)).status, 404);
    assert.equal((await portalSrv.get('/v1/custody/public-key')).status, 404);
    assert.equal((await portalSrv.get('/v1/chats', aliceAToken)).status, 404);
    const portalHtml = await portalSrv.get('/');
    assert.equal(portalHtml.status, 200);
    assert.ok(portalHtml.text.includes('Speedy Developer Portal'));
    assert.equal(portalHtml.text.includes('chat.css'), false);
    assert.equal(portalHtml.text.includes('Platform Admin'), false);
  } finally {
    await portalSrv.close();
  }

  // 3. admin role: admin & custody only (portal, chats, public providers return 404)
  const adminSrv = await startIsolated('admin');
  try {
    assert.equal((await adminSrv.get('/v1/admin/overview', superToken)).status, 200);
    assert.equal((await adminSrv.get('/v1/custody/public-key')).status, 200);
    assert.equal((await adminSrv.get('/v1/portal/my-providers', aliceAToken)).status, 404);
    assert.equal((await adminSrv.get('/v1/chats', superToken)).status, 404);
    assert.equal((await adminSrv.get('/v1/providers/public')).status, 404);
    const adminHtml = await adminSrv.get('/');
    assert.equal(adminHtml.status, 200);
    assert.ok(adminHtml.text.includes('Speedy Admin Console'));
    assert.ok(adminHtml.text.includes('./css/admin.css'));
    assert.equal(adminHtml.text.includes('chat.css'), false);
    assert.equal(adminHtml.text.includes('Developer Portal'), false);
  } finally {
    await adminSrv.close();
  }

  // 4. all role: serves 3 strictly isolated apps on /, /portal/, /admin/ + shared assets
  const allSrv = await startIsolated('all');
  try {
    const rPortal = await allSrv.get('/portal');
    assert.equal(rPortal.status, 302);
    assert.equal(rPortal.location, '/portal/');
    const rAdmin = await allSrv.get('/admin');
    assert.equal(rAdmin.status, 302);
    assert.equal(rAdmin.location, '/admin/');
    assert.ok((await allSrv.get('/portal/')).text.includes('Speedy Developer Portal'));
    assert.ok((await allSrv.get('/admin/')).text.includes('Speedy Admin Console'));
    assert.ok((await allSrv.get('/')).text.includes('./css/chat.css'));
    assert.equal((await allSrv.get('/shared/css/base.css')).status, 200);
    assert.equal((await allSrv.get('/shared/css/console.css')).status, 200);
  } finally {
    await allSrv.close();
  }
});

test('Nested admin hierarchy: platform_support ⊂ compliance_officer ⊂ super_admin ⊂ master_admin', async () => {
  const mkOperator = async (username, role) => {
    const res = await api('/v1/auth/register', {
      method: 'POST',
      body: { username, displayName: username, password: 'StrongPassword!123' },
    });
    assert.equal(res.status, 201);
    await api(`/v1/admin/users/${res.data.user.id}/role`, {
      method: 'PATCH',
      token: masterToken,
      body: { role },
    });
    const login = await api('/v1/auth/login', {
      method: 'POST',
      body: { username, password: 'StrongPassword!123' },
    });
    return { id: res.data.user.id, token: login.data.accessToken };
  };

  const support = await mkOperator('hier_support', 'platform_support');
  const compliance = await mkOperator('hier_compliance', 'compliance_officer');

  // Level 4 (Platform Support): overview, providers, usage, users, chats allowed; reports/audit/custody blocked
  assert.equal((await api('/v1/admin/overview', { token: support.token })).status, 200);
  assert.equal((await api('/v1/admin/providers', { token: support.token })).status, 200);
  assert.equal((await api('/v1/admin/usage', { token: support.token })).status, 200);
  assert.equal((await api('/v1/admin/users', { token: support.token })).status, 200);
  assert.equal((await api('/v1/admin/chats', { token: support.token })).status, 200);
  assert.equal((await api('/v1/admin/reports', { token: support.token })).status, 403);
  assert.equal((await api('/v1/admin/audit-log', { token: support.token })).status, 403);
  assert.equal((await api('/v1/custody/requests', { token: support.token })).status, 403);

  // Level 3 (Compliance Officer): strictly includes everything Support has + reports/audit/custody; mutating ops blocked
  assert.equal((await api('/v1/admin/overview', { token: compliance.token })).status, 200);
  assert.equal((await api('/v1/admin/providers', { token: compliance.token })).status, 200);
  assert.equal((await api('/v1/admin/usage', { token: compliance.token })).status, 200);
  assert.equal((await api('/v1/admin/users', { token: compliance.token })).status, 200);
  assert.equal((await api('/v1/admin/chats', { token: compliance.token })).status, 200);
  assert.equal((await api('/v1/admin/reports', { token: compliance.token })).status, 200);
  assert.equal((await api('/v1/admin/audit-log', { token: compliance.token })).status, 200);
  assert.equal((await api('/v1/custody/requests', { token: compliance.token })).status, 200);
  assert.equal((await api(`/v1/admin/users/${support.id}/disable`, { method: 'POST', token: compliance.token, body: { disabled: true } })).status, 403);
  assert.equal((await api(`/v1/admin/users/${support.id}/role`, { method: 'PATCH', token: compliance.token, body: { role: 'super_admin' } })).status, 403);

  // Level 2 (Super Admin): cannot assign roles
  assert.equal((await api(`/v1/admin/users/${support.id}/role`, { method: 'PATCH', token: superToken, body: { role: 'compliance_officer' } })).status, 403);

  // Level 1 (Master Admin): adminsOnly filter returns only platform staff accounts
  const teamRes = await api('/v1/admin/users?adminsOnly=true', { token: masterToken });
  assert.equal(teamRes.status, 200);
  const roles = new Set(teamRes.data.users.map((u) => u.role));
  assert.equal(roles.has('user'), false);
  assert.ok(roles.has('master_admin'));
  assert.ok(roles.has('super_admin'));
  assert.ok(roles.has('compliance_officer'));
  assert.ok(roles.has('platform_support'));
});



