import config from '../config.js';
import logger from '../lib/logger.js';
import { get, run, closeDb } from './index.js';
import { migrate } from './migrate.js';
import * as auth from '../modules/auth/service.js';
import * as chats from '../modules/chats/service.js';
import * as messages from '../modules/messages/service.js';
import * as providers from '../modules/providers/service.js';

const DEMO_PASSWORD = 'speedy-demo-123';

export async function seed({ quiet = false } = {}) {
  await migrate({ quiet: true });

  const existing = await get('SELECT id FROM users LIMIT 1');
  if (existing) {
    if (!quiet) logger.warn('database already has data, skipping seed');
    return { skipped: true };
  }

  // Create two demo apps ("App A" hosted, "App B" BYOA-capable) to demonstrate cross-provider messaging.
  const appA = await providers.createProvider({
    slug: 'appa',
    name: 'App A Chat',
    domain: 'appa.chat',
    authMode: 'hosted',
    crossProviderEnabled: true,
    allowedOrigins: [config.publicOrigin],
  });
  const appB = await providers.createProvider({
    slug: 'appb',
    name: 'App B Messenger',
    domain: 'appb.chat',
    authMode: 'byoa',
    crossProviderEnabled: true,
    allowedOrigins: [config.publicOrigin],
  });

  // Hosted users on default provider (4 platform roles using the same demo password)
  const defaultPeople = [
    { username: 'master', displayName: 'Master Admin', about: 'Top approval & team authority', role: 'master_admin' },
    { username: 'surya', displayName: 'Suryanarayan Panda', about: 'Super Admin — daily operations', role: 'super_admin' },
    { username: 'dev', displayName: 'Dev Patel', about: 'Compliance Officer — reviews & records', role: 'compliance_officer' },
    { username: 'support', displayName: 'Support Specialist', about: 'Platform Support — monitoring', role: 'platform_support' },
  ];
  const ids = {};
  for (const person of defaultPeople) {
    const result = await auth.register({ ...person, password: DEMO_PASSWORD });
    await run('UPDATE users SET role = ? WHERE id = ?', [person.role, result.user.id]);
    ids[person.username] = result.user.id;
  }

  // Hosted users on App A
  const alice = await auth.register(
    { username: 'alice', displayName: 'Alice Sharma', password: DEMO_PASSWORD },
    { provider: appA.provider },
  );
  const carol = await auth.register(
    { username: 'carol', displayName: 'Carol Iyer', password: DEMO_PASSWORD },
    { provider: appA.provider },
  );
  await providers.addProviderMember(appA.provider.id, alice.user.id, 'provider_owner');
  ids.alice = alice.user.id;
  ids.carol = carol.user.id;

  // BYOA user on App B (exchanged through App B's server key)
  const appBRow = await providers.getProvider(appB.provider.id);
  const bob = await auth.tokenExchange(appBRow, {
    externalUserId: 'ext-bob-001',
    username: 'bob',
    displayName: 'Bob Mehta',
    about: 'On App B Messenger',
  });
  ids.bob = bob.user.id;

  // Cross-provider 1:1 chat between alice@appa.chat and bob@appb.chat
  const crossChat = await chats.createDirectChat(ids.alice, { handle: 'bob@appb.chat' });
  await messages.sendMessage(ids.alice, {
    chatId: crossChat.id,
    type: 'text',
    body: 'Hey Bob! Messaging you from App A straight to App B over Speedy Rail.',
  });
  await chats.respondToMessageRequest(ids.bob, crossChat.id, true);
  await messages.sendMessage(ids.bob, {
    chatId: crossChat.id,
    type: 'text',
    body: 'Works seamlessly across independent apps over one rail!',
  });

  // Cross-provider group chat
  const group = await chats.createGroupChat(ids.surya, {
    title: 'Speedy Core Rail Launch',
    memberIds: [ids.alice, ids.bob, ids.carol],
  });
  await messages.sendMessage(ids.surya, { chatId: group.id, type: 'text', body: 'Welcome everyone across default, App A, and App B.' });

  // Broadcast channel
  const channel = await chats.createChannel(ids.surya, {
    title: 'Platform Status',
    description: 'Read-only announcements from Speedy Core Admin',
    subscriberIds: [ids.alice, ids.bob, ids.carol, ids.dev],
  });
  await messages.sendMessage(ids.surya, { chatId: channel.id, type: 'text', body: 'Speedy 2.0 core switch online.' });

  if (!quiet) {
    logger.info(
      {
        providers: ['default (speedy.local)', 'appa (appa.chat, hosted)', 'appb (appb.chat, byoa)'],
        accounts: ['master@speedy.local', 'surya@speedy.local', 'dev@speedy.local', 'support@speedy.local', 'alice@appa.chat', 'carol@appa.chat', 'bob@appb.chat (byoa)'],
        password: DEMO_PASSWORD,
        appAApiKey: appA.credentials.apiKey,
        appBApiKey: appB.credentials.apiKey,
      },
      'seed complete',
    );
  }
  return { skipped: false };
}

const isMain = process.argv[1] && process.argv[1].endsWith('seed.js');
if (isMain) {
  seed()
    .then(() => closeDb())
    .catch((err) => {
      logger.error({ err }, 'seed failed');
      process.exitCode = 1;
    });
}
