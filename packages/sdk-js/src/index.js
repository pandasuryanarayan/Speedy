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

  /* ---- Hosted Auth, MFA & Sessions ---- */
  getPublicProviders() {
    return this.request('/providers/public', { auth: false });
  }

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

  async verifyMfa({ mfaToken, code }) {
    const data = await this.request('/auth/mfa/verify', { method: 'POST', auth: false, body: { mfaToken, code } });
    if (data?.accessToken) this.accessToken = data.accessToken;
    return data;
  }

  async refresh({ csrfToken } = {}) {
    const headers = csrfToken ? { 'X-CSRF-Token': csrfToken } : {};
    const data = await this.request('/auth/refresh', { method: 'POST', auth: false, headers });
    if (data?.accessToken) this.accessToken = data.accessToken;
    return data;
  }

  logout() {
    return this.request('/auth/logout', { method: 'POST' }).finally(() => {
      this.accessToken = null;
    });
  }

  logoutAll() {
    return this.request('/auth/logout-all', { method: 'POST' }).finally(() => {
      this.accessToken = null;
    });
  }

  listSessions() {
    return this.request('/auth/sessions');
  }

  revokeSession(sessionId) {
    return this.request(`/auth/sessions/${sessionId}`, { method: 'DELETE' });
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

  updateProfile(patch) {
    return this.request('/users/me', { method: 'PATCH', body: patch });
  }

  exportMyData() {
    return this.request('/users/me/export');
  }

  deleteAccount(password) {
    return this.request('/users/me', { method: 'DELETE', body: { password } });
  }

  /* ---- Cross-App Discovery & Blocks ---- */
  lookupUsers({ handles, phoneHashes, emailHashes }) {
    return this.request('/users/lookup', { method: 'POST', body: { handles, phoneHashes, emailHashes } });
  }

  searchUsers(q = '', { scope = 'global', limit = 10 } = {}) {
    return this.request(`/users/search?q=${encodeURIComponent(q)}&scope=${scope}&limit=${limit}`);
  }

  listBlocked() {
    return this.request('/users/blocked');
  }

  blockUser(userId) {
    return this.request(`/users/${userId}/block`, { method: 'POST', body: {} });
  }

  unblockUser(userId) {
    return this.request(`/users/${userId}/block`, { method: 'DELETE' });
  }

  /* ---- Chats & Channels ---- */
  listChats() {
    return this.request('/chats');
  }

  getChat(chatId) {
    return this.request(`/chats/${chatId}`);
  }

  updateChat(chatId, patch) {
    return this.request(`/chats/${chatId}`, { method: 'PATCH', body: patch });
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

  leaveChat(chatId) {
    return this.request(`/chats/${chatId}/leave`, { method: 'POST', body: {} });
  }

  pinChat(chatId, pinned) {
    return this.request(`/chats/${chatId}/pin`, { method: 'PATCH', body: { pinned: Boolean(pinned) } });
  }

  muteChat(chatId, muted) {
    return this.request(`/chats/${chatId}/mute`, { method: 'PATCH', body: { muted: Boolean(muted) } });
  }

  lockChat(chatId, { locked, pin }) {
    return this.request(`/chats/${chatId}/lock`, { method: 'POST', body: { locked: Boolean(locked), pin } });
  }

  unlockChat(chatId, pin) {
    return this.request(`/chats/${chatId}/unlock`, { method: 'POST', body: { pin } });
  }

  acceptRequest(chatId) {
    return this.request(`/chats/${chatId}/accept`, { method: 'POST' });
  }

  rejectRequest(chatId) {
    return this.request(`/chats/${chatId}/reject`, { method: 'POST' });
  }

  /* ---- Messages & Sequence Catch-Up Sync ---- */
  async listMessages(chatId, { before, afterSeq, limit = 40, unlockToken } = {}) {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (before != null) qs.set('before', String(before));
    if (afterSeq != null) qs.set('after_seq', String(afterSeq));
    const headers = unlockToken ? { 'X-Chat-Unlock': unlockToken } : {};
    const data = await this.request(`/chats/${chatId}/messages?${qs.toString()}`, { headers });
    for (const msg of data?.messages || []) {
      this.syncCache.setLastSeq(chatId, msg.seq);
    }
    return data;
  }

  /** Pull every message received since the client's last synced `seq`. */
  syncSinceLastSeq(chatId, limit = 100) {
    return this.listMessages(chatId, { afterSeq: this.syncCache.getLastSeq(chatId), limit });
  }

  searchMessages(chatId, q, { unlockToken } = {}) {
    const headers = unlockToken ? { 'X-Chat-Unlock': unlockToken } : {};
    return this.request(`/chats/${chatId}/search?q=${encodeURIComponent(q)}`, { headers });
  }

  listMedia(chatId, { type = 'image', limit = 60, unlockToken } = {}) {
    const headers = unlockToken ? { 'X-Chat-Unlock': unlockToken } : {};
    return this.request(`/chats/${chatId}/media?type=${encodeURIComponent(type)}&limit=${limit}`, { headers });
  }

  async sendMessage(chatId, payload, { unlockToken } = {}) {
    const headers = unlockToken ? { 'X-Chat-Unlock': unlockToken } : {};
    const data = await this.request(`/chats/${chatId}/messages`, { method: 'POST', body: payload, headers });
    if (data?.message?.seq) this.syncCache.setLastSeq(chatId, data.message.seq);
    return data.message;
  }

  editMessage(messageId, body, { metadata, streamStatus } = {}) {
    return this.request(`/messages/${messageId}`, { method: 'PATCH', body: { body, metadata, streamStatus } });
  }

  deleteMessage(messageId) {
    return this.request(`/messages/${messageId}`, { method: 'DELETE' });
  }

  hideMessage(messageId) {
    return this.request(`/messages/${messageId}/hide`, { method: 'POST', body: {} });
  }

  react(messageId, emoji) {
    return this.request(`/messages/${messageId}/reactions`, { method: 'POST', body: { emoji } });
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

  /* ---- Reports & Safety ---- */
  reportMessage({ messageId, reason, details }) {
    return this.request('/reports', { method: 'POST', body: { messageId, reason, details } });
  }

  /* ---- Calls ---- */
  getIceServers() {
    return this.request('/calls/ice-servers');
  }

  startCall(chatId, callType = 'audio') {
    return this.request('/calls', { method: 'POST', body: { chatId, callType } });
  }

  updateCallStatus(callId, status) {
    return this.request(`/calls/${callId}/status`, { method: 'POST', body: { status } });
  }

  listCallHistory(chatId) {
    return this.request(`/calls/chats/${chatId}`);
  }
}

export { OfflineQueue, LocalSyncCache };
export default SpeedyClient;
