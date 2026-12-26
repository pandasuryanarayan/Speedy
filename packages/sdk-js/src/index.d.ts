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
  register(input: { username: string; displayName: string; password: string; email?: string; phoneHash?: string }): Promise<any>;
  login(input: { username: string; password: string }): Promise<any>;
  exchangeUserToken(input: { externalUserId: string; username?: string; displayName: string; about?: string; emailHash?: string; phoneHash?: string; userType?: 'user' | 'bot' | 'guest' }): Promise<any>;
  me(): Promise<any>;
  lookupUsers(input: { handles?: string[]; phoneHashes?: string[]; emailHashes?: string[] }): Promise<any>;
  searchUsers(q?: string, options?: { scope?: 'provider' | 'global'; limit?: number }): Promise<any>;
  listChats(): Promise<any>;
  startDirectChat(input: { userId?: string; handle?: string }): Promise<any>;
  createGroup(input: { title: string; description?: string; memberIds: string[] }): Promise<any>;
  createChannel(input: { title: string; description?: string; subscriberIds?: string[] }): Promise<any>;
  acceptRequest(chatId: string): Promise<any>;
  rejectRequest(chatId: string): Promise<any>;
  listMessages(chatId: string, options?: { before?: number; afterSeq?: number; limit?: number }): Promise<any>;
  syncSinceLastSeq(chatId: string, limit?: number): Promise<any>;
  sendMessage(chatId: string, payload: SendMessagePayload): Promise<any>;
  sendOrQueue(chatId: string, payload: SendMessagePayload): Promise<any>;
  flushQueue(): Promise<any>;
  markRead(chatId: string, seq: number): Promise<any>;
  getIceServers(): Promise<any>;
  startCall(chatId: string, callType?: 'audio' | 'video'): Promise<any>;
}

export default SpeedyClient;
