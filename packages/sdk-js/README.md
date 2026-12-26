# `@speedy-chat/sdk` (Headless JS/TS SDK)

Official headless client SDK for the **Speedy 2.0 Core Chat Rail**.
Works with **Web browsers**, **Node.js 22+**, and **React Native** — bring your own UI.

## Quick Start (Hosted Auth)

```js
import { SpeedyClient } from '@speedy-chat/sdk';

const speedy = new SpeedyClient({
  baseUrl: 'https://rail.example.com',
  providerSlug: 'appa',
});

await speedy.login({ username: 'alice', password: 'strong-password-123' });

// Start a cross-app chat (App A -> App B) using global handle
const { chat } = await speedy.startDirectChat({ handle: 'bob@appb.chat' });

// Send with offline queue & idempotent clientId
await speedy.sendOrQueue(chat.id, { type: 'text', body: 'Hello from App A!' });

// Catch up after reconnect using monotonic sequence number
const missed = await speedy.syncSinceLastSeq(chat.id);
```

## Quick Start (BYOA — Server Side Only)

> Never embed `providerKey` (`sk_live_...` / `sk_test_...`) in client-side code!

```js
const serverClient = new SpeedyClient({
  baseUrl: 'https://rail.example.com',
  providerKey: process.env.SPEEDY_PROVIDER_KEY,
});

const session = await serverClient.exchangeUserToken({
  externalUserId: 'my-db-user-42',
  displayName: 'Bob Mehta',
});
// Return session.accessToken to your mobile/web app, then:
// appClient.setAccessToken(session.accessToken)
```
