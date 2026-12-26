import { OfflineQueue, LocalSyncCache } from './queue.js';

export class SpeedySdkError extends Error {
  constructor(status, code, message, details = null) {
    super(message);
    this.name = 'SpeedySdkError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Headless JavaScript/TypeScript client for the Speedy 2.0 Core Chat Rail.
 * Works in Browsers, Node.js 22+, and React Native.
 */
export class SpeedyClient {
  /**
   * @param {object} options
   * @param {string} options.baseUrl Core rail base URL, e.g. "https://rail.example.com"
   * @param {string} [options.providerSlug] Provider slug for Hosted Auth (e.g. "appa")
   * @param {string} [options.providerKey] Server-only API key (for BYOA tokenExchange)
   * @param {string} [options.accessToken] Pre-issued bearer token (from BYOA backend)
   * @param {Storage} [options.storage] Optional storage backend for offline queue & seq cache
   */
  constructor({ baseUrl, providerSlug = null, providerKey = null, accessToken = null, storage = null, fetchImpl = globalThis.fetch } = {}) {
    if (!baseUrl) throw new Error('baseUrl is required');
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.providerSlug = providerSlug;
    this.providerKey = providerKey;
    this.accessToken = accessToken;
    this.fetchImpl = fetchImpl;
    this.queue = new OfflineQueue({ storage });
    this.syncCache = new LocalSyncCache({ storage });
  }

  setAccessToken(token) {
    this.accessToken = token;
  }

  async request(path, { method = 'GET', body, headers = {}, auth = true } = {}) {
    const reqHeaders = { Accept: 'application/json', ...headers };
    if (this.providerSlug) reqHeaders['X-Provider-Slug'] = this.providerSlug;
    if (this.providerKey) reqHeaders['X-Provider-Key'] = this.providerKey;
    if (auth && this.accessToken) reqHeaders.Authorization = `Bearer ${this.accessToken}`;
    if (body !== undefined) reqHeaders['Content-Type'] = 'application/json';

    const res = await this.fetchImpl(`${this.baseUrl}/v1${path}`, {
      method,
      headers: reqHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const isJson = (res.headers.get('content-type') || '').includes('json');
    const payload = isJson ? await res.json().catch(() => null) : null;
    if (!res.ok) {
      const err = payload?.error || {};
      throw new SpeedySdkError(res.status, err.code || `http_${res.status}`, err.message || 'Request failed', err.details);
    }
    return payload?.data ?? null;
  }

  /* ---- Hosted Auth ---- */
  async register({ username, displayName, password, email, phoneHash }) {
    const data = await this.request('/auth/register', {
      method: 'POST',
      auth: false,
      body: { username, displayName, password, email, phoneHash, providerSlug: this.providerSlug || undefined },
    });
    if (data?.accessToken) this.accessToken = data.accessToken;
    return data;
  }

  async login({ username, password }) {
    const data = await this.request('/auth/login', {
      method: 'POST',
      auth: false,
      body: { username, password, providerSlug: this.providerSlug || undefined },
    });
    if (data?.accessToken) this.accessToken = data.accessToken;
    return data;
  }

  /* ---- BYOA (server-side only; never embed providerKey in browsers!) ---- */
  async exchangeUserToken({ externalUserId, username, displayName, about, emailHash, phoneHash, userType = 'user' }) {
    return this.request('/auth/token-exchange', {
      method: 'POST',
      auth: false,
      body: { externalUserId, username, displayName, about, emailHash, phoneHash, userType },
    });
  }

  me() {
    return this.request('/auth/me');
  }

  /* ---- Cross-App Discovery ---- */
  lookupUsers({ handles, phoneHashes, emailHashes }) {
    return this.request('/users/lookup', { method: 'POST', body: { handles, phoneHashes, emailHashes } });
  }

  searchUsers(q = '', { scope = 'global', limit = 10 } = {}) {
    return this.request(`/users/search?q=${encodeURIComponent(q)}&scope=${scope}&limit=${limit}`);
  }

  /* ---- Chats & Channels ---- */
  listChats() {
    return this.request('/chats');
  }

  startDirectChat({ userId, handle }) {
    return this.request('/chats/direct', { method: 'POST', body: { userId, handle } });
  }

  createGroup({ title, description, memberIds }) {
    return this.request('/chats/group', { method: 'POST', body: { title, description, memberIds } });
  }

  createChannel({ title, description, subscriberIds = [] }) {
    return this.request('/chats/channel', { method: 'POST', body: { title, description, subscriberIds } });
  }

  acceptRequest(chatId) {
    return this.request(`/chats/${chatId}/accept`, { method: 'POST' });
  }

  rejectRequest(chatId) {
    return this.request(`/chats/${chatId}/reject`, { method: 'POST' });
  }

  /* ---- Messages & Sequence Catch-Up Sync ---- */
  async listMessages(chatId, { before, afterSeq, limit = 40 } = {}) {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (before != null) qs.set('before', String(before));
    if (afterSeq != null) qs.set('after_seq', String(afterSeq));
    const data = await this.request(`/chats/${chatId}/messages?${qs.toString()}`);
    for (const msg of data?.messages || []) {
      this.syncCache.setLastSeq(chatId, msg.seq);
    }
    return data;
  }

  /** Pull every message received since the client's last synced `seq`. */
  syncSinceLastSeq(chatId, limit = 100) {
    return this.listMessages(chatId, { afterSeq: this.syncCache.getLastSeq(chatId), limit });
  }

  async sendMessage(chatId, payload) {
    const data = await this.request(`/chats/${chatId}/messages`, { method: 'POST', body: payload });
    if (data?.message?.seq) this.syncCache.setLastSeq(chatId, data.message.seq);
    return data.message;
  }

  sendOrQueue(chatId, payload) {
    const entry = this.queue.enqueue({ chatId, ...payload });
    return this.sendMessage(chatId, entry).then((msg) => {
      this.queue.remove(entry.clientId);
      return msg;
    });
  }

  flushQueue() {
    return this.queue.flush((item) => this.sendMessage(item.chatId, item));
  }

  markRead(chatId, seq) {
    return this.request(`/chats/${chatId}/read`, { method: 'POST', body: { seq } });
  }

  /* ---- Calls ---- */
  getIceServers() {
    return this.request('/calls/ice-servers');
  }

  startCall(chatId, callType = 'audio') {
    return this.request('/calls', { method: 'POST', body: { chatId, callType } });
  }
}

export { OfflineQueue, LocalSyncCache };
export default SpeedyClient;
