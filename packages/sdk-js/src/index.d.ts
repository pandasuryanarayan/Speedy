export interface SpeedyClientOptions {
  baseUrl: string;
  providerSlug?: string | null;
  providerKey?: string | null;
  accessToken?: string | null;
  storage?: Storage | null;
  fetchImpl?: typeof fetch;
}

export interface SendMessagePayload {
  type?: 'text' | 'image' | 'file' | 'card' | 'poll' | 'payment' | 'location';
  contentType?: string;
  body?: string;
  metadata?: Record<string, unknown>;
  attachmentId?: string;
  replyToId?: string;
  clientId?: string;
}

export class SpeedySdkError extends Error {
  status: number;
  code: string;
  details: unknown;
}

export class OfflineQueue {
  constructor(options?: { storage?: Storage | null; storageKey?: string });
  enqueue(messagePayload: SendMessagePayload & { chatId: string }): SendMessagePayload & { chatId: string; clientId: string; queuedAt: number; attempts: number };
  list(): Array<Record<string, unknown>>;
  remove(clientId: string): void;
  flush(sendFn: (item: Record<string, unknown>) => Promise<unknown>): Promise<Array<{ clientId: string; ok: boolean; message?: unknown; error?: unknown }>>;
}

export class LocalSyncCache {
  constructor(options?: { storage?: Storage | null; prefix?: string });
  getLastSeq(chatId: string): number;
  setLastSeq(chatId: string, seq: number): void;
}

export class SpeedyClient {
  baseUrl: string;
  providerSlug: string | null;
  providerKey: string | null;
  accessToken: string | null;
  queue: OfflineQueue;
  syncCache: LocalSyncCache;

  constructor(options: SpeedyClientOptions);
  setAccessToken(token: string | null): void;
  request<T = any>(path: string, options?: { method?: string; body?: unknown; headers?: Record<string, string>; auth?: boolean }): Promise<T>;
  getPublicProviders(): Promise<any>;
  register(input: { username: string; displayName: string; password: string; email?: string; phoneHash?: string }): Promise<any>;
  login(input: { username: string; password: string }): Promise<any>;
  verifyMfa(input: { mfaToken: string; code: string }): Promise<any>;
  refresh(options?: { csrfToken?: string }): Promise<any>;
  logout(): Promise<any>;
  logoutAll(): Promise<any>;
  listSessions(): Promise<any>;
  revokeSession(sessionId: string): Promise<any>;
  exchangeUserToken(input: { externalUserId: string; username?: string; displayName: string; about?: string; emailHash?: string; phoneHash?: string; userType?: 'user' | 'bot' | 'guest' }): Promise<any>;
  me(): Promise<any>;
  updateProfile(patch: { displayName?: string; about?: string | null; locale?: string; phoneHash?: string | null }): Promise<any>;
  exportMyData(): Promise<any>;
  deleteAccount(password: string): Promise<any>;
  lookupUsers(input: { handles?: string[]; phoneHashes?: string[]; emailHashes?: string[] }): Promise<any>;
  searchUsers(q?: string, options?: { scope?: 'provider' | 'global'; limit?: number }): Promise<any>;
  listBlocked(): Promise<any>;
  blockUser(userId: string): Promise<any>;
  unblockUser(userId: string): Promise<any>;
  listChats(): Promise<any>;
  getChat(chatId: string): Promise<any>;
  updateChat(chatId: string, patch: { title?: string; description?: string | null; retentionDays?: number | null }): Promise<any>;
  startDirectChat(input: { userId?: string; handle?: string }): Promise<any>;
  createGroup(input: { title: string; description?: string; memberIds: string[] }): Promise<any>;
  createChannel(input: { title: string; description?: string; subscriberIds?: string[] }): Promise<any>;
  leaveChat(chatId: string): Promise<any>;
  pinChat(chatId: string, pinned: boolean): Promise<any>;
  muteChat(chatId: string, muted: boolean): Promise<any>;
  lockChat(chatId: string, input: { locked: boolean; pin?: string }): Promise<any>;
  unlockChat(chatId: string, pin: string): Promise<any>;
  acceptRequest(chatId: string): Promise<any>;
  rejectRequest(chatId: string): Promise<any>;
  listMessages(chatId: string, options?: { before?: number; afterSeq?: number; limit?: number; unlockToken?: string }): Promise<any>;
  syncSinceLastSeq(chatId: string, limit?: number): Promise<any>;
  searchMessages(chatId: string, q: string, options?: { unlockToken?: string }): Promise<any>;
  listMedia(chatId: string, options?: { type?: 'image' | 'file'; limit?: number; unlockToken?: string }): Promise<any>;
  sendMessage(chatId: string, payload: SendMessagePayload, options?: { unlockToken?: string }): Promise<any>;
  editMessage(messageId: string, body: string, options?: { metadata?: Record<string, unknown>; streamStatus?: 'complete' | 'streaming' }): Promise<any>;
  deleteMessage(messageId: string): Promise<any>;
  hideMessage(messageId: string): Promise<any>;
  react(messageId: string, emoji: string): Promise<any>;
  sendOrQueue(chatId: string, payload: SendMessagePayload): Promise<any>;
  flushQueue(): Promise<any>;
  markRead(chatId: string, seq: number): Promise<any>;
  reportMessage(input: { messageId: string; reason: 'spam' | 'abuse' | 'harassment' | 'illegal' | 'other'; details?: string }): Promise<any>;
  getIceServers(): Promise<any>;
  startCall(chatId: string, callType?: 'audio' | 'video'): Promise<any>;
  updateCallStatus(callId: string, status: 'active' | 'ended' | 'missed'): Promise<any>;
  listCallHistory(chatId: string): Promise<any>;
}

export default SpeedyClient;
