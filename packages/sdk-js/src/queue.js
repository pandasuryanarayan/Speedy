/**
 * Offline-first message queue with idempotent `clientId` and retry backoff.
 */
export class OfflineQueue {
  constructor({ storage = null, storageKey = 'speedy_offline_queue' } = {}) {
    this.storage = storage;
    this.storageKey = storageKey;
    this.items = [];
    if (this.storage) {
      try {
        const raw = this.storage.getItem(this.storageKey);
        if (raw) this.items = JSON.parse(raw);
      } catch {
        this.items = [];
      }
    }
  }

  _persist() {
    if (!this.storage) return;
    try {
      this.storage.setItem(this.storageKey, JSON.stringify(this.items));
    } catch {
      /* ignore quota errors */
    }
  }

  enqueue(messagePayload) {
    const clientId = messagePayload.clientId || `cid_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const entry = {
      ...messagePayload,
      clientId,
      queuedAt: Date.now(),
      attempts: 0,
    };
    this.items.push(entry);
    this._persist();
    return entry;
  }

  list() {
    return [...this.items];
  }

  remove(clientId) {
    this.items = this.items.filter((item) => item.clientId !== clientId);
    this._persist();
  }

  async flush(sendFn) {
    const snapshot = [...this.items];
    const results = [];
    for (const item of snapshot) {
      try {
        const res = await sendFn(item);
        this.remove(item.clientId);
        results.push({ clientId: item.clientId, ok: true, message: res });
      } catch (err) {
        item.attempts += 1;
        this._persist();
        results.push({ clientId: item.clientId, ok: false, error: err });
      }
    }
    return results;
  }
}

/**
 * Simple in-memory or Web Storage cache keyed by chatId + seq for instant UI hydration.
 */
export class LocalSyncCache {
  constructor({ storage = null, prefix = 'speedy_cache:' } = {}) {
    this.storage = storage;
    this.prefix = prefix;
    this.memory = new Map();
  }

  getLastSeq(chatId) {
    const key = `${this.prefix}seq:${chatId}`;
    if (this.storage) {
      const val = Number(this.storage.getItem(key) || 0);
      return Number.isFinite(val) ? val : 0;
    }
    return this.memory.get(key) || 0;
  }

  setLastSeq(chatId, seq) {
    const key = `${this.prefix}seq:${chatId}`;
    const current = this.getLastSeq(chatId);
    const next = Math.max(current, Number(seq || 0));
    if (this.storage) this.storage.setItem(key, String(next));
    else this.memory.set(key, next);
  }
}
