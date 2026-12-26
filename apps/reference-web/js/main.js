import { h, debounce } from './dom.js';
import { api, setAccessToken, refreshSession, ApiError, downloadAttachment } from './api.js';
import { state, setState, subscribe, emit, bumpUnread } from './store.js';
import { createAuthView } from './ui/auth.js';
import { createSidebar } from './ui/sidebar.js';
import { createChatPane } from './ui/chat.js';
import { createInfoPanel } from './ui/info.js';
import { createAdminConsole } from './ui/admin.js';
import { createDeveloperPortal } from './ui/portal.js';
import {
  profileModal, peoplePicker, promptDialog, confirmDialog, groupInfoModal,
  anyModalOpen, unlockModal, securityModal, reportModal, galleryModal, lightbox,
  richMessageModal,
} from './ui/modals.js';
import { toast, toastError } from './ui/toast.js';
import { connectSocket, emitAsync, getSocket } from './socket.js';
import * as outbox from './queue.js';
import * as theme from './theme.js';
import * as notify from './notify.js';

const root = document.getElementById('root');
const LAST_CHAT_KEY = 'speedy.lastChat';

let sidebar;
let chatPane;
let infoPanel;
let shell;
let subscribed = false;
let callOverlay = null;
let callState = null;

/* ------------------------------- auth ------------------------------- */
function showAuth() {
  endCall({ notifyPeer: false });
  localStorage.removeItem(LAST_CHAT_KEY);
  setState({ user: null, myProviders: [], view: 'chat', chats: [], chat: null, messages: [], activeChatId: null });
  document.title = 'Speedy';
  const view = createAuthView({
    onAuthenticated: async (user) => {
      await startApp(user);
      toast(`Welcome, ${user.displayName.split(' ')[0]}`);
    },
  });
  root.replaceChildren(view.el);
  view.focus();
}

async function logout() {
  endCall({ notifyPeer: false });
  try {
    await api.logout();
  } catch {
    /* ignore */
  }
  try {
    getSocket()?.disconnect();
  } catch {
    /* ignore */
  }
  setAccessToken(null);
  location.reload();
}

/* ----------------------------- workspace views ----------------------------- */
function openAdminConsole() {
  setState({ view: 'admin' }, { silent: true });
  const adminView = createAdminConsole({
    state,
    onBackToChat: returnToChat,
    onOpenPortal: openDeveloperPortal,
    onOpenSecurity: () => securityModal({ state, onChanged: refreshMe }),
    onToggleTheme: cycleTheme,
    themeLabel: theme.label,
  });
  root.replaceChildren(adminView.el);
}

function openDeveloperPortal() {
  setState({ view: 'portal' }, { silent: true });
  const portalView = createDeveloperPortal({
    state,
    onBackToChat: returnToChat,
    onOpenAdmin: openAdminConsole,
    onOpenSecurity: () => securityModal({ state, onChanged: refreshMe }),
    onToggleTheme: cycleTheme,
    themeLabel: theme.label,
  });
  root.replaceChildren(portalView.el);
}

async function returnToChat() {
  setState({ view: 'chat' }, { silent: true });
  root.replaceChildren(shell);
  render(state);
  await refreshChats();
}

async function refreshMe() {
  try {
    const d = await api.get('/v1/auth/me');
    setState({ user: d.user });
  } catch {
    /* ignore */
  }
}

async function loadMyProviders() {
  try {
    const data = await api.get('/v1/portal/my-providers');
    setState({ myProviders: data.providers || [] });
  } catch {
    setState({ myProviders: [] });
  }
}

/* ------------------------------- shell ------------------------------- */
function buildShell() {
  sidebar = createSidebar({
    onSelectChat: openChat,
    onNewChat: newChat,
    onNewGroup: newGroup,
    onNewChannel: newChannel,
    onProfile: openProfile,
    onFilter: (filter) => setState({ filter }),
    onSearch: (query) => setState({ query }),
    onOpenAdmin: openAdminConsole,
    onOpenPortal: openDeveloperPortal,
  });

  chatPane = createChatPane({
    onSend: sendMessage,
    onTyping: (isTyping) => {
      const socket = window.__speedySocket;
      if (socket && state.activeChatId) socket.emit('typing', { chatId: state.activeChatId, isTyping });
    },
    onReply: (message) => {
      setState({ replyTo: message });
      chatPane.focusComposer();
    },
    onCancelReply: () => setState({ replyTo: null }),
    onEdit: editMessage,
    onDelete: deleteMessage,
    onReact: reactToMessage,
    onOpenInfo: openInfo,
    onBack: closeChat,
    onLoadMore: loadOlder,
    onAttach,
    onDownload: (attachment) => downloadAttachment(attachment).catch(toastError),
    onUnblock: () => {
      if (state.chat) unblockPeer(state.chat);
    },
    onReport: reportMessage,
    onHide: hideMessageForMe,
    onGallery: openGallery,
    onCancelAttachment: (index) => setState({ pendingAttachments: (state.pendingAttachments || []).filter((_, i) => i !== index) }),
    onNewChat: newChat,
    onNotify: (message, type) => toast(message, { type }),
    onAcceptRequest: (chatId) => respondToRequest(chatId, true),
    onRejectRequest: (chatId) => respondToRequest(chatId, false),
    onToggleSearch: () => setState({ searchOpen: !state.searchOpen, searchResults: null, searchQuery: '' }),
    onSearchMessages: searchInChat,
    onOpenRichMessage: openRichMessage,
    onStartCall: (callType) => startOutgoingCall(callType),
  });

  infoPanel = createInfoPanel({
    onClose: () => setState({ panelOpen: false }),
    onChanged: () => refreshChats(),
    onLeft: (chatId) => {
      setState({ panelOpen: false });
      if (state.activeChatId === chatId) closeChat();
      refreshChats();
    },
    onBlocked: (chatId) => refreshChatDetail(chatId),
    onUnblocked: (chatId) => refreshChatDetail(chatId),
    onPin: togglePin,
    onLock: toggleLock,
    onGallery: openGallery,
    onManage: () => {
      if (state.chat?.type === 'group' || state.chat?.type === 'channel') {
        groupInfoModal({
          chat: state.chat,
          me: state.user,
          onChanged: async () => {
            await refreshChats();
            if (state.activeChatId) await openChat(state.activeChatId, { keepScroll: true });
          },
          onLeft: (chatId) => {
            if (state.activeChatId === chatId) closeChat();
            refreshChats();
          },
        });
      }
    },
  });

  shell = h('div', { class: 'app' }, sidebar.el, chatPane.el, infoPanel.el);
  root.replaceChildren(shell);

  if (!subscribed) {
    subscribe(render);
    subscribed = true;
  }
  render(state);
}

function render(current) {
  if (current.view !== 'chat') return;
  sidebar?.update(current);
  chatPane?.update(current);
  infoPanel?.render(current);
  infoPanel?.el.classList.toggle('hidden', !current.panelOpen);
  shell?.classList.toggle('with-panel', Boolean(current.panelOpen));
  shell?.classList.toggle('chat-open', Boolean(current.activeChatId));
  bumpUnread();
}

/* ------------------------------- data ------------------------------- */
async function refreshChats() {
  try {
    const data = await api.get('/v1/chats');
    setState({ chats: data.chats });
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return showAuth();
    toastError(err);
  }
}

const refreshChatsSoon = debounce(refreshChats, 250);

const chatHeaders = (chatId) => {
  const token = state.unlocks.get(chatId);
  return token ? { 'X-Chat-Unlock': token } : {};
};

/** A locked chat needs the 4-6 digit PIN before messages are fetched. */
async function ensureUnlocked(chat) {
  if (!chat.locked || state.unlocks.has(chat.id)) return true;
  return unlockModal({
    title: chat.title,
    onSubmit: async (pin) => {
      const res = await api.post(`/v1/chats/${chat.id}/unlock`, { pin });
      if (res.unlockToken) state.unlocks.set(chat.id, res.unlockToken);
    },
  });
}

async function openChat(chatId, { keepScroll = false } = {}) {
  try {
    const detail = await api.get(`/v1/chats/${chatId}`);
    if (!(await ensureUnlocked(detail.chat))) return;

    const page = await api.get(`/v1/chats/${chatId}/messages?limit=40`, { headers: chatHeaders(chatId) });
    setState({
      activeChatId: chatId,
      chat: detail.chat,
      messages: page.messages,
      hasMore: page.hasMore,
      cursor: page.nextCursor,
      replyTo: null,
      pendingAttachments: [],
      searchOpen: false,
      searchQuery: '',
      searchResults: null,
    });
    localStorage.setItem(LAST_CHAT_KEY, chatId);
    window.__speedySocket?.emit('chat:join', { chatId });
    markRead();
    if (!keepScroll) chatPane.scrollToBottom();
    const entry = state.chats.find((c) => c.id === chatId);
    if (entry && entry.unread) {
      setState({ chats: state.chats.map((c) => (c.id === chatId ? { ...c, unread: 0 } : c)) });
    }
  } catch (err) {
    toastError(err);
  }
}

/** Catch-up sync after socket reconnect using `after_seq` so no messages are missed. */
async function syncActiveChat() {
  const chatId = state.activeChatId;
  if (!chatId || !state.messages.length) return;
  const maxSeq = state.messages
    .filter((m) => Number.isFinite(m.seq) && m.seq < Number.MAX_SAFE_INTEGER - 10)
    .reduce((max, m) => Math.max(max, m.seq), 0);
  if (!maxSeq) return;
  try {
    const page = await api.get(`/v1/chats/${chatId}/messages?after_seq=${maxSeq}&limit=100`, {
      headers: chatHeaders(chatId),
    });
    if (page.messages?.length) {
      const existing = new Set(state.messages.map((m) => m.id));
      const added = page.messages.filter((m) => !existing.has(m.id));
      if (added.length) {
        setState({ messages: [...state.messages, ...added].sort((a, b) => a.seq - b.seq) });
        markRead();
      }
    }
  } catch {
    /* ignore transient sync failures */
  }
}

function closeChat() {
  setState({ activeChatId: null, chat: null, messages: [], panelOpen: false, searchOpen: false, searchResults: null });
  localStorage.removeItem(LAST_CHAT_KEY);
}

async function loadOlder() {
  if (!state.cursor || state.loadingMessages) return;
  setState({ loadingMessages: true });
  try {
    const page = await api.get(`/v1/chats/${state.activeChatId}/messages?before=${state.cursor}&limit=40`, {
      headers: chatHeaders(state.activeChatId),
    });
    const existing = new Set(state.messages.map((m) => m.id));
    setState({
      messages: [...page.messages.filter((m) => !existing.has(m.id)), ...state.messages],
      hasMore: page.hasMore,
      cursor: page.nextCursor,
      loadingMessages: false,
    });
  } catch (err) {
    setState({ loadingMessages: false });
    toastError(err);
  }
}

async function searchInChat(q) {
  if (!state.activeChatId) return;
  if (!q) return setState({ searchQuery: '', searchResults: null });
  try {
    const data = await api.get(`/v1/chats/${state.activeChatId}/search?q=${encodeURIComponent(q)}`, {
      headers: chatHeaders(state.activeChatId),
    });
    setState({ searchQuery: q, searchResults: data.messages || [] });
  } catch (err) {
    toastError(err);
  }
}

function markRead() {
  const socket = window.__speedySocket;
  const last = [...state.messages].reverse().find((m) => m.sender?.id !== state.user?.id);
  if (!socket || !state.activeChatId) return;
  socket.emit('message:read', { chatId: state.activeChatId, seq: last?.seq });
}

/* ------------------------------- actions ------------------------------- */
async function sendMessage({ text, attachments = [] }) {
  const chatId = state.activeChatId;
  if (!chatId) return;

  const queue = attachments.length ? attachments : [null];
  const replyTo = state.replyTo;
  setState({ pendingAttachments: [], replyTo: null });

  for (let i = 0; i < queue.length; i += 1) {
    // eslint-disable-next-line no-await-in-loop
    await sendOne({ text: i === 0 ? text : '', attachment: queue[i], replyTo: i === 0 ? replyTo : null });
  }
}

async function openRichMessage() {
  if (!state.activeChatId) return;
  const spec = await richMessageModal();
  if (!spec) return;
  await sendOne({ type: spec.type, text: spec.body || '', metadata: spec.metadata, replyTo: state.replyTo });
  setState({ replyTo: null });
}

async function sendOne({ text, attachment, replyTo, type: explicitType, metadata }) {
  const chatId = state.activeChatId;
  if (!chatId) return;
  const clientId = crypto.randomUUID();
  const type = explicitType || (attachment ? (attachment.isImage ? 'image' : 'file') : 'text');
  const payload = {
    chatId,
    clientId,
    type,
    body: text || undefined,
    metadata: metadata || undefined,
    attachmentId: attachment?.id,
    replyToId: replyTo?.id,
    unlock: state.unlocks.get(chatId),
  };

  const optimistic = {
    id: `tmp-${clientId}`,
    clientId,
    chatId,
    seq: Number.MAX_SAFE_INTEGER - 1,
    type,
    body: text || '',
    metadata: metadata || null,
    createdAt: Date.now(),
    editedAt: null,
    deletedAt: null,
    sender: { id: state.user.id, displayName: state.user.displayName, avatarUrl: state.user.avatarUrl },
    attachment: attachment || null,
    replyTo: replyTo ? { id: replyTo.id, senderName: replyTo.sender?.displayName || 'You', preview: replyTo.type === 'text' ? replyTo.body : replyTo.type === 'image' ? 'Photo' : 'Attachment', type: replyTo.type } : null,
    reactions: [],
    receipts: { status: 'sent', delivered: 0, read: 0, total: 0 },
    pending: true,
  };

  setState({ messages: [...state.messages, optimistic] });
  chatPane.scrollToBottom();

  const result = await deliver(payload);

  if (result.ok && result.message) {
    replaceOptimistic(clientId, result.message);
    return;
  }

  if (result.retryable) {
    outbox.enqueue(payload);
    setState({
      messages: state.messages.map((m) => (m.clientId === clientId ? { ...m, pending: true } : m)),
    });
    toast('Offline — queued to send when you reconnect');
    return;
  }

  setState({ messages: state.messages.filter((m) => m.clientId !== clientId) });
  toast(result.error?.message || 'Message failed to send', { type: 'error' });
}

async function deliver(payload) {
  const socketResult = await emitAsync('message:send', payload);
  if (socketResult.ok) return socketResult;

  const code = socketResult.error?.code;
  if (code !== 'offline' && code !== 'timeout') {
    return { ok: false, retryable: false, error: socketResult.error };
  }

  try {
    const data = await api.post(`/v1/chats/${payload.chatId}/messages`, payload, {
      headers: chatHeaders(payload.chatId),
    });
    return { ok: true, message: data.message };
  } catch (err) {
    const retryable = err instanceof ApiError ? err.status >= 500 || err.status === 429 || err.status === 0 : true;
    return { ok: false, retryable, error: { message: err.message } };
  }
}

let flushing = false;
async function flushOutbox() {
  if (flushing || !outbox.size()) return;
  flushing = true;
  try {
    for (const item of outbox.all()) {
      const result = await deliver(item);
      if (result.ok && result.message) {
        outbox.dequeue(item.clientId);
        replaceOptimistic(item.clientId, result.message);
        continue;
      }
      if (!result.retryable) {
        outbox.dequeue(item.clientId);
        setState({ messages: state.messages.filter((m) => m.clientId !== item.clientId) });
        toast(result.error?.message || 'A queued message could not be sent', { type: 'error' });
        continue;
      }
      if (outbox.bump(item.clientId)) {
        outbox.dequeue(item.clientId);
        setState({
          messages: state.messages.map((m) => (m.clientId === item.clientId ? { ...m, pending: false, failed: true } : m)),
        });
        toast('A queued message could not be delivered', { type: 'error' });
      }
      break;
    }
  } finally {
    flushing = false;
  }
}

function replaceOptimistic(clientId, message) {
  const next = [];
  let replaced = false;
  for (const m of state.messages) {
    if (m.clientId === clientId) {
      next.push(message);
      replaced = true;
    } else if (m.id !== message.id) {
      next.push(m);
    }
  }
  if (!replaced) next.push(message);
  setState({ messages: next });
  refreshChatsSoon();
}

async function editMessage(message) {
  const body = await promptDialog({ title: 'Edit message', label: 'New text', value: message.body, confirmText: 'Save', maxLength: 4000 });
  if (!body || body === message.body) return;
  try {
    const data = await api.patch(`/v1/messages/${message.id}`, { body });
    upsertMessage(data.message);
  } catch (err) {
    toastError(err);
  }
}

async function deleteMessage(message) {
  const ok = await confirmDialog({
    title: 'Delete message',
    message: 'This removes the message for everyone in the chat.',
    confirmText: 'Delete',
    danger: true,
  });
  if (!ok) return;
  try {
    await api.del(`/v1/messages/${message.id}`);
    upsertMessage({ ...message, deletedAt: Date.now(), body: '', attachment: null });
  } catch (err) {
    toastError(err);
  }
}

async function reactToMessage(message, emoji) {
  try {
    const data = await api.post(`/v1/messages/${message.id}/reactions`, { emoji });
    upsertMessage(data.message);
  } catch (err) {
    toastError(err);
  }
}

const MAX_ATTACHMENTS = 4;

async function onAttach(files) {
  const list = Array.isArray(files) ? files : [files];
  const current = state.pendingAttachments || [];
  const room = MAX_ATTACHMENTS - current.length;

  if (room <= 0) {
    toast(`You can attach up to ${MAX_ATTACHMENTS} files`, { type: 'error' });
    return;
  }
  if (list.length > room) toast(`Only ${room} more file${room === 1 ? '' : 's'} can be added`);

  for (const file of list.slice(0, room)) {
    if (file.size > 10 * 1024 * 1024) {
      toast(`${file.name} is over 10 MB`, { type: 'error' });
      continue;
    }
    toast(list.length > 1 ? `Uploading ${list.length} files…` : `Uploading ${file.name}…`, { timeout: 6000 });
    try {
      // eslint-disable-next-line no-await-in-loop
      const attachment = await api.upload(file);
      setState({ pendingAttachments: [...(state.pendingAttachments || []), attachment] });
    } catch (err) {
      toastError(err);
    }
  }
}

function upsertMessage(message) {
  if (!message || message.chatId !== state.activeChatId) return;
  if (state.streams.has(message.id) && message.streamStatus !== 'streaming') {
    state.streams.delete(message.id);
  }
  const exists = state.messages.some((m) => m.id === message.id);
  setState({
    messages: exists ? state.messages.map((m) => (m.id === message.id ? message : m)) : [...state.messages, message],
  });
}

async function newChat() {
  const ids = await peoplePicker({ title: 'New chat', confirmText: 'Start chat' });
  if (!ids.length) return;
  try {
    const data = await api.post('/v1/chats/direct', { userId: ids[0] });
    await refreshChats();
    await openChat(data.chat.id);
  } catch (err) {
    toastError(err);
  }
}

async function newGroup() {
  const title = await promptDialog({ title: 'New group', label: 'Group name', placeholder: 'Weekend trip', confirmText: 'Next' });
  if (!title) return;
  const ids = await peoplePicker({ title: `Add members to “${title}”`, confirmText: 'Create group', multi: true });
  if (!ids.length) return;
  try {
    const data = await api.post('/v1/chats/group', { title, memberIds: ids });
    await refreshChats();
    await openChat(data.chat.id);
  } catch (err) {
    toastError(err);
  }
}

async function newChannel() {
  const title = await promptDialog({ title: 'New broadcast channel', label: 'Channel name', placeholder: 'Product Updates', confirmText: 'Next' });
  if (!title) return;
  const description = await promptDialog({ title: 'Channel description', label: 'Short description (optional)', value: 'Broadcast announcements', placeholder: 'News and updates', confirmText: 'Add subscribers', maxLength: 240 });
  const ids = await peoplePicker({ title: `Invite subscribers to “${title}”`, confirmText: 'Create channel', multi: true });
  try {
    const data = await api.post('/v1/chats/channel', { title, description: description || undefined, subscriberIds: ids });
    await refreshChats();
    await openChat(data.chat.id);
  } catch (err) {
    toastError(err);
  }
}

async function respondToRequest(chatId, accept) {
  try {
    await api.post(`/v1/chats/${chatId}/${accept ? 'accept' : 'reject'}`, {});
    toast(accept ? 'Message request accepted' : 'Message request rejected');
    await refreshChats();
    if (accept) {
      await refreshChatDetail(chatId);
    } else {
      closeChat();
    }
  } catch (err) {
    toastError(err);
  }
}

async function refreshChatDetail(chatId) {
  await refreshChats();
  try {
    const detail = await api.get(`/v1/chats/${chatId}`);
    if (state.activeChatId === chatId) setState({ chat: detail.chat });
  } catch (err) {
    toastError(err);
  }
}

async function unblockPeer(chat) {
  try {
    await api.del(`/v1/users/${chat.peer.id}/block`);
    toast(`${chat.title} unblocked`);
    await refreshChatDetail(chat.id);
  } catch (err) {
    toastError(err);
  }
}

async function togglePin(chat) {
  try {
    await api.patch(`/v1/chats/${chat.id}/pin`, { pinned: !chat.pinned });
    await refreshChats();
    const detail = await api.get(`/v1/chats/${chat.id}`);
    setState({ chat: detail.chat });
    toast(chat.pinned ? 'Chat unpinned' : 'Chat pinned to top');
  } catch (err) {
    toastError(err);
  }
}

async function toggleLock(chat) {
  try {
    if (!chat.locked) {
      if (!state.user.pinSet) {
        const created = await unlockModal({
          heading: 'Lock chat',
          title: chat.title,
          message: `Choose a PIN of 4 to 6 digits to lock “${chat.title}”.`,
          confirmText: 'Lock chat',
          onSubmit: async (pin) => {
            const data = await api.post(`/v1/chats/${chat.id}/lock`, { locked: true, pin });
            state.user = { ...state.user, pinSet: true };
            return data;
          },
        });
        if (!created) return;
      } else {
        await api.post(`/v1/chats/${chat.id}/lock`, { locked: true });
      }
      state.unlocks.delete(chat.id);
      setState({ panelOpen: false });
      closeChat();
      await refreshChats();
      toast('Chat locked — your PIN opens it');
      return;
    }

    const removed = await unlockModal({
      heading: 'Remove lock',
      title: chat.title,
      message: `Enter your PIN to remove the lock from “${chat.title}”.`,
      confirmText: 'Remove lock',
      onSubmit: async (pin) => {
        await api.post(`/v1/chats/${chat.id}/lock`, { locked: false, pin });
      },
    });
    if (!removed) return;
    state.unlocks.delete(chat.id);
    toast('Lock removed');
    await refreshChats();
    const detail = await api.get(`/v1/chats/${chat.id}`);
    setState({ chat: detail.chat });
  } catch (err) {
    toastError(err);
  }
}

async function hideMessageForMe(message) {
  try {
    await api.post(`/v1/messages/${message.id}/hide`, {});
    setState({ messages: state.messages.filter((m) => m.id !== message.id) });
    toast('Message removed for you');
  } catch (err) {
    toastError(err);
  }
}

function openGallery() {
  if (!state.chat) return;
  galleryModal({
    chat: state.chat,
    unlockHeaders: chatHeaders(state.chat.id),
    onOpenImage: (url) => lightbox(url),
    onDownload: (attachment) => downloadAttachment(attachment).catch(toastError),
  });
}

async function reportMessage(message) {
  const choice = await reportModal({ message });
  if (!choice) return;
  try {
    await api.post('/v1/reports', { messageId: message.id, reason: choice.reason });
    toast('Report sent to the moderators');
  } catch (err) {
    toastError(err);
  }
}

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

async function enableNotifications() {
  if (!notify.supported()) {
    toast('This browser does not support notifications', { type: 'error' });
    return;
  }
  const result = await notify.request();
  if (result !== 'granted') {
    toast('Notifications were blocked — allow them in the browser settings', { type: 'error' });
    return;
  }
  toast('Notifications enabled for this browser');
  try {
    const { enabled, publicKey } = await api.get('/v1/push/key');
    if (!enabled || !('serviceWorker' in navigator) || !('PushManager' in window)) return;
    const registration = await navigator.serviceWorker.register('/sw.js');
    const existing = await registration.pushManager.getSubscription();
    const subscription = existing || (await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    }));
    await api.post('/v1/push/subscribe', { subscription: subscription.toJSON() });
  } catch {
    /* local notifications still work */
  }
}

function cycleTheme() {
  const next = theme.cycle();
  toast(`Theme: ${next}`);
}

function openProfile() {
  profileModal({
    state,
    onUpdated: (user) => {
      setState({ user: { ...state.user, ...user } });
      refreshChatsSoon();
    },
    onLogout: logout,
    onSecurity: () => {
      document.querySelector('.modal-backdrop')?.remove();
      securityModal({ state, onChanged: refreshMe });
    },
    onNotifications: () => {
      document.querySelector('.modal-backdrop')?.remove();
      enableNotifications();
    },
    onAdmin: openAdminConsole,
    onPortal: openDeveloperPortal,
    onTheme: cycleTheme,
    themeLabel: theme.label,
  });
}

function openInfo() {
  if (!state.chat) return;
  setState({ panelOpen: !state.panelOpen });
}

/* ------------------------------- WebRTC calls ------------------------------- */
function renderCallOverlay(title, statusText, { incoming = false, hasVideo = false, onAccept, onHangup, localStream, remoteStream }) {
  callOverlay?.remove();
  const remoteVideo = h('video', { class: 'call-video', autoplay: 'true', playsinline: 'true' });
  const localVideo = h('video', { class: 'call-video local', autoplay: 'true', playsinline: 'true', muted: 'true' });
  if (remoteStream) remoteVideo.srcObject = remoteStream;
  if (localStream) localVideo.srcObject = localStream;

  callOverlay = h(
    'div',
    { class: 'call-overlay', role: 'dialog', 'aria-label': 'Active call' },
    h('strong', { text: title }),
    h('span', { class: 'small muted', text: statusText }),
    hasVideo ? h('div', { class: 'call-videos' }, remoteVideo, localVideo) : remoteVideo,
    h(
      'div',
      { class: 'call-actions' },
      incoming ? h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Accept', onclick: onAccept }) : null,
      h('button', { type: 'button', class: 'btn btn-sm btn-danger', text: incoming ? 'Decline' : 'Hang up', onclick: onHangup }),
    ),
  );
  if (!hasVideo) remoteVideo.classList.add('sr-only');
  document.body.append(callOverlay);
}

async function createPeerConnection(chatId, callId, targetUserId, callType) {
  const iceData = await api.get('/v1/calls/ice-servers');
  const pc = new RTCPeerConnection({ iceServers: iceData.iceServers || [] });
  const localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: callType === 'video' });
  const remoteStream = new MediaStream();
  localStream.getTracks().forEach((track) => pc.addTrack(track, localStream));
  pc.ontrack = (e) => e.streams[0]?.getTracks().forEach((t) => remoteStream.addTrack(t));
  pc.onicecandidate = (e) => {
    if (e.candidate) {
      getSocket()?.emit('call:ice', { chatId, callId, targetUserId, data: e.candidate });
    }
  };
  return { pc, localStream, remoteStream };
}

async function startOutgoingCall(callType) {
  if (!state.chat || state.chat.type !== 'direct' || !state.chat.peer) return;
  if (callState) return toast('Already in a call', { type: 'error' });
  try {
    const res = await api.post('/v1/calls', { chatId: state.chat.id, callType });
    const call = res.call;
    const targetUserId = state.chat.peer.id;
    const { pc, localStream, remoteStream } = await createPeerConnection(state.chat.id, call.id, targetUserId, callType);
    callState = { id: call.id, chatId: state.chat.id, peerId: targetUserId, callType, pc, localStream, remoteStream };
    renderCallOverlay(state.chat.title, `Calling (${callType})…`, { hasVideo: callType === 'video', localStream, remoteStream, onHangup: () => endCall({ notifyPeer: true }) });
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    getSocket()?.emit('call:offer', { chatId: state.chat.id, callId: call.id, targetUserId, data: { sdp: offer, callType } });
  } catch (err) {
    endCall({ notifyPeer: false });
    toastError(err);
  }
}

async function endCall({ notifyPeer = false } = {}) {
  if (!callState) {
    callOverlay?.remove();
    callOverlay = null;
    return;
  }
  const active = callState;
  callState = null;
  if (notifyPeer) {
    getSocket()?.emit('call:hangup', { chatId: active.chatId, callId: active.id, targetUserId: active.peerId });
  }
  try {
    active.localStream?.getTracks().forEach((t) => t.stop());
    active.pc?.close();
    if (active.id) await api.post(`/v1/calls/${active.id}/status`, { status: 'ended' }).catch(() => {});
  } catch {
    /* ignore */
  }
  callOverlay?.remove();
  callOverlay = null;
}

/* ------------------------------- socket ------------------------------- */
function wireSocket(socket) {
  window.__speedySocket = socket;

  socket.on('connect', () => {
    setState({ socketReady: true });
    if (state.activeChatId) {
      socket.emit('chat:join', { chatId: state.activeChatId });
      void syncActiveChat();
    }
    flushOutbox();
  });
  socket.on('disconnect', () => setState({ socketReady: false }));

  socket.on('message:new', ({ message }) => {
    if (message.chatId === state.activeChatId) {
      if (message.clientId) replaceOptimistic(message.clientId, message);
      else upsertMessage(message);
      if (message.sender?.id !== state.user.id) markRead();
    } else if (message.sender?.id !== state.user.id) {
      notify.notify({
        title: message.sender?.displayName || 'New message',
        body: message.type === 'text' ? String(message.body || '').slice(0, 120) : message.type === 'image' ? 'Photo' : message.type === 'file' ? 'Attachment' : 'New message',
        onClick: () => openChat(message.chatId),
      });
    }
    refreshChatsSoon();
  });

  socket.on('message:updated', ({ message }) => upsertMessage(message));

  socket.on('message:stream', ({ chatId, messageId, delta, done }) => {
    if (chatId !== state.activeChatId || !messageId) return;
    if (done) state.streams.delete(messageId);
    else state.streams.set(messageId, (state.streams.get(messageId) || '') + (delta || ''));
    emit();
  });

  socket.on('message:deleted', ({ chatId, messageId, deletedAt }) => {
    if (chatId !== state.activeChatId) return;
    setState({ messages: state.messages.map((m) => (m.id === messageId ? { ...m, deletedAt, body: '', attachment: null } : m)) });
  });

  socket.on('receipt:update', ({ chatId, seq, readAt }) => {
    if (chatId !== state.activeChatId || !seq) return;
    setState({
      messages: state.messages.map((m) => {
        if (m.sender?.id !== state.user.id || m.seq > seq) return m;
        const status = readAt ? 'read' : m.receipts?.status === 'read' ? 'read' : 'delivered';
        return { ...m, receipts: { ...(m.receipts || {}), status } };
      }),
    });
  });

  socket.on('typing', ({ chatId, userId, isTyping }) => {
    const set = new Set(state.typing.get(chatId) || []);
    if (isTyping) set.add(userId);
    else set.delete(userId);
    state.typing.set(chatId, set);
    emit();
    if (isTyping) {
      socket.__typingTimers = socket.__typingTimers || {};
      clearTimeout(socket.__typingTimers[`${chatId}:${userId}`]);
      socket.__typingTimers[`${chatId}:${userId}`] = setTimeout(() => {
        const next = new Set(state.typing.get(chatId) || []);
        next.delete(userId);
        state.typing.set(chatId, next);
        emit();
      }, 4000);
    }
  });

  socket.on('presence', ({ userId, online, lastSeenAt }) => {
    state.online.set(userId, online);
    const chats = state.chats.map((c) => (c.type === 'direct' && c.peer?.id === userId ? { ...c, peer: { ...c.peer, online, lastSeenAt } } : c));
    let chat = state.chat;
    if (chat) {
      if (chat.type === 'direct' && chat.peer?.id === userId) chat = { ...chat, peer: { ...chat.peer, online, lastSeenAt } };
      chat = { ...chat, members: chat.members.map((m) => (m.id === userId ? { ...m, online, lastSeenAt } : m)) };
    }
    setState({ chats, chat });
  });

  socket.on('chat:new', () => refreshChats());
  socket.on('chat:request', () => {
    toast('New cross-provider message request');
    refreshChats();
  });
  socket.on('chat:frozen', ({ chatId, frozen }) => {
    toast(frozen ? 'A conversation was frozen by Platform Admin' : 'A conversation was unfrozen', { type: frozen ? 'error' : 'info' });
    setState({
      chats: state.chats.map((c) => (c.id === chatId ? { ...c, frozen } : c)),
      chat: state.chat?.id === chatId ? { ...state.chat, frozen } : state.chat,
    });
  });
  socket.on('chat:updated', () => {
    refreshChats();
    if (state.activeChatId) {
      api.get(`/v1/chats/${state.activeChatId}`).then((data) => setState({ chat: data.chat })).catch(() => {});
    }
  });

  socket.on('session:revoked', () => {
    toast('Your session was revoked by an administrator', { type: 'error' });
    setAccessToken(null);
    showAuth();
  });
  socket.on('provider:suspended', () => {
    toast('Your provider app has been suspended by Platform Administration', { type: 'error' });
    setAccessToken(null);
    showAuth();
  });
  socket.on('server:reconnect', ({ retryAfterMs }) => {
    toast(`Server restarting — reconnecting in ~${Math.round((retryAfterMs || 3000) / 1000)}s`);
  });

  // WebRTC incoming signaling
  socket.on('call:offer', ({ chatId, callId, fromUserId, data }) => {
    const callType = data?.callType || 'audio';
    const chatTitle = state.chats.find((c) => c.id === chatId)?.title || 'Incoming call';
    renderCallOverlay(chatTitle, `Incoming ${callType} call`, {
      incoming: true,
      hasVideo: callType === 'video',
      onHangup: () => {
        socket.emit('call:hangup', { chatId, callId, targetUserId: fromUserId });
        endCall({ notifyPeer: false });
      },
      onAccept: async () => {
        try {
          const { pc, localStream, remoteStream } = await createPeerConnection(chatId, callId, fromUserId, callType);
          callState = { id: callId, chatId, peerId: fromUserId, callType, pc, localStream, remoteStream };
          await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          socket.emit('call:answer', { chatId, callId, targetUserId: fromUserId, data: answer });
          await api.post(`/v1/calls/${callId}/status`, { status: 'active' }).catch(() => {});
          renderCallOverlay(chatTitle, `In ${callType} call`, { hasVideo: callType === 'video', localStream, remoteStream, onHangup: () => endCall({ notifyPeer: true }) });
        } catch (err) {
          endCall({ notifyPeer: true });
          toastError(err);
        }
      },
    });
  });

  socket.on('call:answer', async ({ callId, data }) => {
    if (!callState || callState.id !== callId || !data) return;
    try {
      await callState.pc.setRemoteDescription(new RTCSessionDescription(data));
      renderCallOverlay(state.chat?.title || 'Call', `Connected (${callState.callType})`, {
        hasVideo: callState.callType === 'video',
        localStream: callState.localStream,
        remoteStream: callState.remoteStream,
        onHangup: () => endCall({ notifyPeer: true }),
      });
    } catch {
      endCall({ notifyPeer: false });
    }
  });

  socket.on('call:ice', async ({ callId, data }) => {
    if (!callState || callState.id !== callId || !data) return;
    try {
      await callState.pc.addIceCandidate(new RTCIceCandidate(data));
    } catch {
      /* ignore */
    }
  });

  socket.on('call:hangup', ({ callId }) => {
    if (callState?.id === callId || callOverlay) {
      toast('Call ended');
      endCall({ notifyPeer: false });
    }
  });
}

/* ------------------------------- boot ------------------------------- */
async function startApp(user) {
  setState({ user, view: 'chat' });
  buildShell();
  const socket = connectSocket();
  wireSocket(socket);
  await Promise.all([refreshChats(), loadMyProviders()]);
  if (outbox.size()) {
    toast(`${outbox.size()} message${outbox.size() === 1 ? '' : 's'} waiting to send`, { timeout: 4000 });
    flushOutbox();
  }
  const last = localStorage.getItem(LAST_CHAT_KEY);
  if (last && state.chats.some((c) => c.id === last)) openChat(last);
}

async function boot() {
  theme.apply();
  root.replaceChildren(h('div', { class: 'chat-empty' }, h('p', { text: 'Loading Speedy…' })));
  if (!document.cookie.includes('speedy_csrf')) return showAuth();
  try {
    const data = await refreshSession();
    setAccessToken(data.accessToken);
    await startApp(data.user);
  } catch {
    showAuth();
  }
}

document.addEventListener('keydown', (e) => {
  if (state.view !== 'chat') return;
  const typing = ['INPUT', 'TEXTAREA'].includes(document.activeElement?.tagName);
  if (e.key === 'Escape') {
    if (anyModalOpen()) return;
    if (state.searchOpen) setState({ searchOpen: false, searchResults: null });
    else if (state.panelOpen) setState({ panelOpen: false });
    else if (state.replyTo) setState({ replyTo: null });
    else if (state.activeChatId && window.innerWidth <= 860) closeChat();
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    document.querySelector('.search-input')?.focus();
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n' && !typing) {
    e.preventDefault();
    newChat();
  }
});

window.addEventListener('online', () => {
  toast('Back online');
  flushOutbox();
});
window.addEventListener('offline', () => toast('You are offline — messages will retry', { type: 'error' }));

boot();
