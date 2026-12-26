import { EventEmitter } from 'node:events';

/**
 * Internal event bus. HTTP, socket, and outbox handlers publish domain events
 * here and the realtime layer fans them out, so business logic stays
 * completely decoupled from Socket.IO and webhook transports.
 */
export const bus = new EventEmitter();
bus.setMaxListeners(100);

export const EVENTS = Object.freeze({
  MESSAGE_NEW: 'message:new',
  MESSAGE_UPDATED: 'message:updated',
  MESSAGE_DELETED: 'message:deleted',
  MESSAGE_STREAM: 'message:stream',
  RECEIPT_UPDATE: 'receipt:update',
  CHAT_NEW: 'chat:new',
  CHAT_UPDATED: 'chat:updated',
  CHAT_REQUEST: 'chat:request',
  CHAT_FROZEN: 'chat:frozen',
  PRESENCE: 'presence',
  TYPING: 'typing',
  CALL_SIGNAL: 'call:signal',
  USER_DISCONNECTED: 'user:disconnected',
  PROVIDER_SUSPENDED: 'provider:suspended',
  OUTBOX_COMMITTED: 'outbox:committed',
});
