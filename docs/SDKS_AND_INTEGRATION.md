# SDKs & Provider Integration Guide (`docs/SDKS_AND_INTEGRATION.md`)

Providers integrate with **Speedy 2.0** while keeping **100% control over their UI**. All connections terminate on the central Admin-controlled core rail.

---

## 1. Three Ways to Integrate

| Integration Mode | Best For | What You Use |
| --- | --- | --- |
| **Headless Client SDK (`@speedy-chat/sdk`)** | Web, React Native, custom mobile apps | [`packages/sdk-js`](../packages/sdk-js) + Socket.IO |
| **Server-to-Server REST + Signed Webhooks** | Existing backends (BYOA, notifications, automation) | `POST /v1/auth/token-exchange` + `X-Speedy-Signature` webhook verification |
| **Reference Demo UI** | Fast prototype / white-label starting point | [`apps/reference-web`](../apps/reference-web) |

Mobile SDK protocol specifications (Flutter/Dart, Kotlin/Android, Swift/iOS) live in [`packages/sdks/README.md`](../packages/sdks/README.md).

---

## 2. Onboarding a New Provider (Sandbox → Production)

1. Super-Admin registers the provider via `POST /v1/admin/providers`:
   - Receives `apiKey` (`sk_live_...`), `sandboxKey` (`sk_test_...`), and `webhookSecret` (`whsec_...`) **once**.
2. Add your frontend origin(s) to `allowedOrigins` so dynamic CORS allows browser requests.
3. Choose `authMode`:
   - **`hosted` (Default):** Your users call `POST /v1/auth/register` & `/login` with `X-Provider-Slug: yourapp`.
   - **`byoa` (Optional):** Your backend calls `POST /v1/auth/token-exchange` with `X-Provider-Key` and hands the resulting `accessToken` to your client app.
4. Rotate keys with zero downtime using `POST /v1/portal/providers/:providerId/keys/rotate` (old primary remains active as secondary until revoked).

---

## 3. Verifying Outbound Webhooks (Node.js Example)

```js
import crypto from 'node:crypto';

export function verifySpeedyWebhook(rawBody, signatureHeader, webhookSecret) {
  const parts = Object.fromEntries(signatureHeader.split(',').map((kv) => kv.split('=')));
  const expected = crypto
    .createHmac('sha256', webhookSecret)
    .update(`${parts.t}.${rawBody}`)
    .digest('hex');
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(parts.v1 || ''));
}
```
