# Multi-Platform SDK Contract (Flutter, Kotlin, Swift)

All Speedy client SDKs implement the same thin headless contract over **`/v1` REST** + **`/socket.io` WebSocket** so every mobile and web app connects directly to the central Admin-controlled rail.

| Target | Status | Package / Location | Transport |
| --- | --- | --- | --- |
| **JS / TS** (Web, Node, React Native) | Implemented | [`packages/sdk-js`](../sdk-js) | `fetch` + Socket.IO client |
| **Flutter (Dart)** | Spec Ready | `packages/sdk-flutter` (planned) | `http` / `dio` + `socket_io_client` + Drift/SQLite cache |
| **Kotlin (Android)** | Spec Ready | `packages/sdk-kotlin` (planned) | OkHttp + Socket.IO Java + Room cache |
| **Swift (iOS)** | Spec Ready | `packages/sdk-swift` (planned) | URLSession + Socket.IO-Client-Swift + SwiftData/SQLite cache |

## Required SDK Capabilities (Parity Checklist)

Every mobile SDK must expose:

1. **Auth:** `register()`, `login()`, `setAccessToken()`, single-flight refresh.
2. **Discovery:** `lookupUsers(handles | phoneHashes | emailHashes)`.
3. **Chats & Channels:** `listChats()`, `startDirectChat(handle)`, `createGroup()`, `createChannel()`, `acceptRequest()`, `rejectRequest()`.
4. **Reliable Messaging:**
   - Idempotent `clientId` on every outbound send.
   - Local offline outbox persisted to SQLite/Room/SwiftData.
   - Reconnect catch-up using `GET /v1/chats/:id/messages?after_seq=<lastSeq>`.
   - Respect `server:reconnect` `{ retryAfterMs }` jitter before reconnecting.
5. **Realtime Events:** `ready`, `message:new`, `message:updated`, `message:deleted`, `message:stream`, `receipt:update`, `typing`, `presence`, `chat:new`, `chat:request`, `chat:updated`, `chat:frozen`, `session:revoked`, `provider:suspended`.
6. **Calls:** `getIceServers()`, `startCall()`, and WebRTC signaling (`call:offer`, `call:answer`, `call:ice`, `call:hangup`).
7. **Push Notifications:** Register FCM (Android) / APNs (iOS) tokens via `POST /v1/push/subscribe` with `{ platform: 'fcm' | 'apns', deviceToken }`.
