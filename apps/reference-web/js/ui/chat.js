import { h, avatarEl, icon, fmtTime, fmtDay, sameDay, fmtLastSeen, fmtBytes, initials, hueFor } from '../dom.js';
import { lightbox } from './modals.js';
import { fetchAttachmentBlob } from '../api.js';

const imageCache = new Map();

function imageNode(attachment) {
  const img = h('img', {
    src: attachment.url,
    alt: attachment.name,
    loading: 'lazy',
    onclick: () => lightbox(img.src),
  });
  img.addEventListener('error', async () => {
    if (img.dataset.recovered) return;
    img.dataset.recovered = '1';
    try {
      let url = imageCache.get(attachment.id);
      if (!url) {
        const blob = await fetchAttachmentBlob(attachment.id);
        url = URL.createObjectURL(blob);
        imageCache.set(attachment.id, url);
      }
      img.src = url;
    } catch {
      /* leave alt text */
    }
  });
  return img;
}

const QUICK_EMOJI = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
const EMOJI_PALETTE = ['😀', '😄', '😊', '😉', '😍', '😘', '😎', '🤩', '😅', '😢', '😭', '😡', '🤔', '🙃', '😴', '👍', '👎', '👏', '🙏', '💪', '🔥', '✨', '🎉', '❤️', '💜', '✅', '📌', '🚀'];

export function createChatPane(handlers) {
  const head = h('div', { class: 'chat-head hidden' });
  const bannerEl = h('div', { class: 'hidden' });
  const searchBarEl = h('div', { class: 'hidden' });
  const messagesEl = h('div', { class: 'messages', role: 'log', 'aria-live': 'polite' });
  const emptyEl = h('div', { class: 'chat-empty' });
  const composerEl = h('form', { class: 'composer hidden' });
  const pane = h('main', { class: 'chat-pane' }, head, bannerEl, searchBarEl, messagesEl, emptyEl, composerEl);

  let currentChatId = null;
  let typingFlag = false;
  let typingTimer = null;

  /* ------------------------------- header ------------------------------- */
  function renderHead(state) {
    const chat = state.chat;
    if (!chat) {
      head.classList.add('hidden');
      return;
    }
    head.classList.remove('hidden');
    const isMulti = chat.type === 'group' || chat.type === 'channel';
    const avatar = isMulti
      ? h('div', { class: 'avatar', dataset: { hue: hueFor(chat.id) }, text: initials(chat.title) })
      : avatarEl({ id: chat.peer?.id, name: chat.title, avatarUrl: chat.avatarUrl, online: chat.peer?.online }, { showPresence: true });

    const typingUsers = [...(state.typing.get(chat.id) || [])].filter((id) => id !== state.user.id);
    const sub = typingUsers.length
      ? 'typing…'
      : chat.type === 'channel'
        ? `${chat.members.length} subscribers`
        : chat.type === 'group'
          ? `${chat.members.length} members`
          : chat.peer?.online
            ? `${chat.peer?.globalHandle || 'online'} · online`
            : `${chat.peer?.globalHandle ? `${chat.peer.globalHandle} · ` : ''}${fmtLastSeen(chat.peer?.lastSeenAt)}`;

    head.replaceChildren(
      h('button', { class: 'icon-btn mobile-only', 'aria-label': 'Back', html: icon('back'), onclick: handlers.onBack }),
      avatar,
      h(
        'div',
        { class: 'who', onclick: handlers.onOpenInfo },
        h(
          'div',
          { class: 'who-name' },
          chat.title,
          chat.type === 'channel' ? h('span', { class: 'chat-badge-inline', text: 'Channel' }) : null,
          chat.isCrossProvider ? h('span', { class: 'chat-badge-inline cross', text: 'Cross-App' }) : null,
          chat.frozen ? h('span', { class: 'chat-badge-inline frozen', text: 'Frozen' }) : null,
        ),
        h('div', { class: `who-sub ${typingUsers.length ? 'typing' : ''}`.trim(), text: sub }),
      ),
      h('button', { class: 'icon-btn', 'aria-label': 'Search messages', title: 'Search messages', html: icon('search'), onclick: handlers.onToggleSearch }),
      !isMulti ? h('button', { class: 'icon-btn', 'aria-label': 'Audio call', title: 'Audio call', html: icon('phone'), onclick: () => handlers.onStartCall?.('audio') }) : null,
      !isMulti ? h('button', { class: 'icon-btn', 'aria-label': 'Video call', title: 'Video call', html: icon('video'), onclick: () => handlers.onStartCall?.('video') }) : null,
      h('button', { class: 'icon-btn', 'aria-label': 'Shared media', title: 'Shared media', html: icon('image'), onclick: handlers.onGallery }),
      h('button', { class: 'icon-btn', 'aria-label': 'Chat info', title: 'Chat info', html: icon('info'), onclick: handlers.onOpenInfo }),
    );
  }

  /* ------------------------------ banners ------------------------------ */
  function renderBanners(state) {
    const chat = state.chat;
    if (!chat) {
      bannerEl.className = 'hidden';
      bannerEl.replaceChildren();
      searchBarEl.className = 'hidden';
      searchBarEl.replaceChildren();
      return;
    }

    const banners = [];
    if (chat.frozen) {
      banners.push(
        h(
          'div',
          { class: 'chat-banner frozen' },
          h('span', { class: 'icon-slot', html: icon('lock') }),
          h('span', { text: 'This conversation has been frozen by Platform Administration. Sending is disabled.' }),
        ),
      );
    }
    if (chat.consentStatus === 'pending') {
      const isRecipient = chat.requestedBy !== state.user?.id;
      banners.push(
        h(
          'div',
          { class: 'chat-banner request' },
          h('span', { class: 'icon-slot', html: icon('globe') }),
          h('span', {
            class: 'grow',
            text: isRecipient
              ? `Cross-provider message request from ${chat.peer?.globalHandle || chat.title}. Accept to reply.`
              : 'Cross-provider message request pending recipient acceptance.',
          }),
          isRecipient
            ? h(
                'div',
                { class: 'banner-actions' },
                h('button', { type: 'button', class: 'btn btn-sm btn-danger', text: 'Reject', onclick: () => handlers.onRejectRequest?.(chat.id) }),
                h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Accept', onclick: () => handlers.onAcceptRequest?.(chat.id) }),
              )
            : null,
        ),
      );
    }
    if (banners.length) {
      bannerEl.className = '';
      bannerEl.replaceChildren(...banners);
    } else {
      bannerEl.className = 'hidden';
      bannerEl.replaceChildren();
    }

    if (state.searchOpen) {
      const input = h('input', {
        class: 'input',
        type: 'search',
        placeholder: 'Search messages in this chat…',
        value: state.searchQuery || '',
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          handlers.onSearchMessages?.(input.value.trim());
        }
      });
      const hits = state.searchResults;
      searchBarEl.className = '';
      searchBarEl.replaceChildren(
        h(
          'div',
          { class: 'chat-banner search-bar' },
          input,
          h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Search', onclick: () => handlers.onSearchMessages?.(input.value.trim()) }),
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close search', html: icon('x'), onclick: handlers.onToggleSearch }),
        ),
        hits !== null
          ? h(
              'div',
              { class: 'search-results-bar' },
              hits.length
                ? hits.map((m) =>
                    h(
                      'button',
                      {
                        type: 'button',
                        class: 'search-hit',
                        onclick: () => {
                          const el = messagesEl.querySelector(`[data-id="${m.id}"]`);
                          el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        },
                      },
                      h('strong', { text: m.sender?.displayName || 'User' }),
                      h('span', { class: 'grow truncate', text: m.body || `[${m.type}]` }),
                      h('span', { class: 'small muted', text: fmtDay(m.createdAt) }),
                    ),
                  )
                : h('span', { class: 'small muted', text: 'No matching messages found.' }),
            )
          : null,
      );
    } else {
      searchBarEl.className = 'hidden';
      searchBarEl.replaceChildren();
    }
  }

  /* ------------------------------ messages ------------------------------ */
  function tickNode(message, state) {
    if (message.failed) return h('span', { class: 'tick failed', html: icon('alert'), title: 'Not sent' });
    if (message.pending) return h('span', { class: 'tick pending', html: icon('clock'), title: 'Waiting to send' });
    if (message.sender?.id !== state.user.id) return null;
    const status = message.receipts?.status || 'sent';
    if (status === 'sent') return h('span', { class: 'tick', html: icon('check'), title: 'Sent' });
    return h('span', { class: `tick ${status === 'read' ? 'read' : ''}`.trim(), html: icon('checks'), title: status === 'read' ? 'Read' : 'Delivered' });
  }

  function textWithMentions(message, state) {
    const streamed = state.streams?.get(message.id);
    const text = streamed !== undefined ? streamed : message.body || '';
    const members = state.chat?.members || [];
    const byUsername = new Map(members.map((m) => [m.username.toLowerCase(), m]));
    const byHandle = new Map(members.filter((m) => m.globalHandle).map((m) => [m.globalHandle.toLowerCase(), m]));
    if (!text.includes('@') || (!byUsername.size && !byHandle.size)) return h('span', { text });

    const fragment = document.createDocumentFragment();
    const pattern = /@([a-zA-Z0-9._]+(?:@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})?)/g;
    let cursor = 0;
    let match;
    while ((match = pattern.exec(text)) !== null) {
      const token = match[1].toLowerCase();
      const member = byHandle.get(token) || byUsername.get(token);
      if (!member) continue;
      if (match.index > cursor) fragment.append(document.createTextNode(text.slice(cursor, match.index)));
      const mine = member.id === state.user.id;
      fragment.append(h('span', { class: `mention ${mine ? 'mention-me' : ''}`.trim(), text: match[0] }));
      cursor = match.index + match[0].length;
    }
    if (cursor < text.length) fragment.append(document.createTextNode(text.slice(cursor)));
    return fragment;
  }

  function richCardNode(message) {
    const meta = message.metadata || {};
    if (message.type === 'poll') {
      const opts = Array.isArray(meta.options) ? meta.options : [];
      return h(
        'div',
        { class: 'rich-card' },
        h('span', { class: 'rich-card-type', text: 'Poll' }),
        h('div', { class: 'rich-card-title', text: meta.question || message.body || 'Poll' }),
        ...opts.map((opt) => h('div', { class: 'rich-poll-opt', text: String(opt) })),
      );
    }
    if (message.type === 'payment') {
      return h(
        'div',
        { class: 'rich-card' },
        h('span', { class: 'rich-card-type', text: 'Payment Card' }),
        h('div', { class: 'rich-amount', text: `${meta.currency || 'INR'} ${meta.amount ?? ''}` }),
        meta.reference ? h('div', { class: 'rich-card-sub', text: `Ref: ${meta.reference}` }) : null,
        message.body ? h('div', { class: 'rich-card-sub', text: message.body }) : null,
      );
    }
    if (message.type === 'location') {
      return h(
        'div',
        { class: 'rich-card' },
        h('span', { class: 'rich-card-type', text: 'Location Pin' }),
        h('div', { class: 'rich-card-title', text: meta.label || 'Shared location' }),
        h('div', { class: 'rich-card-sub', text: `${meta.lat ?? ''}, ${meta.lng ?? ''}` }),
      );
    }
    return h(
      'div',
      { class: 'rich-card' },
      h('span', { class: 'rich-card-type', text: 'Structured Card' }),
      h('div', { class: 'rich-card-title', text: meta.title || message.body || 'Card' }),
      meta.subtitle ? h('div', { class: 'rich-card-sub', text: String(meta.subtitle) }) : null,
      meta.description ? h('div', { class: 'rich-card-sub', text: String(meta.description) }) : null,
    );
  }

  function bubbleContent(message, state) {
    const parts = [];

    if (message.replyTo) {
      parts.push(
        h(
          'span',
          { class: 'reply-quote' },
          h('span', { class: 'rq-name', text: message.replyTo.senderName }),
          h('span', { class: 'rq-text', text: message.replyTo.preview }),
        ),
      );
    }

    if (message.deletedAt) {
      parts.push(h('span', { class: 'deleted', text: 'This message was deleted' }));
    } else if (message.type === 'image' && message.attachment) {
      parts.push(h('span', { class: 'bubble-image' }, imageNode(message.attachment)));
      if (message.body) parts.push(h('span', { text: message.body }));
    } else if (message.type === 'file' && message.attachment) {
      parts.push(
        h(
          'button',
          {
            type: 'button',
            class: 'bubble-file',
            title: `Download ${message.attachment.name}`,
            onclick: () => handlers.onDownload(message.attachment),
          },
          h('span', { class: 'file-icon', html: icon('file') }),
          h('span', { class: 'file-meta' }, h('span', { class: 'file-name', text: message.attachment.name }), h('span', { class: 'file-size', text: fmtBytes(message.attachment.size) })),
          h('span', { class: 'file-dl', html: icon('download') }),
        ),
      );
      if (message.body) parts.push(h('span', { text: message.body }));
    } else if (['card', 'poll', 'payment', 'location'].includes(message.type)) {
      parts.push(richCardNode(message));
    } else {
      parts.push(textWithMentions(message, state));
    }

    if (message.streamStatus === 'streaming') {
      parts.push(h('span', { class: 'stream-pill', text: 'streaming…' }));
    }

    const safetyFlags = message.metadata?._safetyFlags;
    if (!message.deletedAt && Array.isArray(safetyFlags) && safetyFlags.length > 0) {
      parts.push(h('div', { class: 'safety-flag', text: `Safety warning: ${safetyFlags.join(', ')}` }));
    }

    const meta = h(
      'span',
      { class: 'bubble-meta' },
      message.editedAt ? h('span', { class: 'bubble-edited', text: 'edited' }) : null,
      h('span', { text: fmtTime(message.createdAt) }),
      tickNode(message, state),
    );
    parts.push(meta);
    return parts;
  }

  function messageNode(message, state) {
    if (message.type === 'system') {
      return h('div', { class: 'msg-system', text: message.seq === 1 ? 'Conversation created' : 'Conversation updated' });
    }

    const mine = message.sender?.id === state.user.id;
    const isMulti = state.chat?.type === 'group' || state.chat?.type === 'channel';
    const node = h('div', { class: `msg ${mine ? 'out' : 'in'}`.trim(), dataset: { id: message.id } });

    if (!mine && isMulti) {
      node.append(h('div', { class: 'msg-avatar' }, avatarEl({ id: message.sender?.id, name: message.sender?.displayName || '?', avatarUrl: message.sender?.avatarUrl })));
    }

    const bubble = h('div', { class: `bubble ${message.deletedAt ? 'deleted' : ''} ${message.type === 'image' ? 'bubble-image-wrap' : ''}`.trim() });
    if (!mine && isMulti && !message.deletedAt) {
      bubble.append(
        h('div', {
          class: 'msg-sender',
          text: `${message.sender?.displayName || 'Unknown'}${message.sender?.userType === 'bot' ? ' · BOT' : ''}`,
        }),
      );
    }
    for (const part of bubbleContent(message, state)) bubble.append(part);

    const group = h('div', { class: 'msg-group' }, bubble);

    if (message.reactions?.length) {
      group.append(
        h(
          'div',
          { class: 'reactions' },
          ...message.reactions.map((r) =>
            h(
              'button',
              {
                class: 'reaction',
                dataset: { mine: String(r.mine) },
                title: r.mine ? 'Remove your reaction' : 'React',
                onclick: () => handlers.onReact(message, r.emoji),
              },
              h('span', { text: r.emoji }),
              r.count > 1 ? h('span', { text: String(r.count) }) : null,
            ),
          ),
        ),
      );
    }

    if (!message.deletedAt) {
      const metaEl = bubble.querySelector('.bubble-meta');
      metaEl?.append(
        h('button', {
          type: 'button',
          class: 'bubble-menu-btn',
          'aria-label': 'Message actions',
          title: 'Message actions',
          html: icon('more'),
          onclick: (event) => {
            event.stopPropagation();
            openMessageMenu(event.currentTarget, message, mine);
          },
        }),
      );
    }

    node.append(group);
    return node;
  }

  function renderMessages(state) {
    const nearBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 140;
    const prevHeight = messagesEl.scrollHeight;
    const prevTop = messagesEl.scrollTop;

    const nodes = [];
    if (state.hasMore) {
      nodes.push(h('button', { class: 'btn btn-sm btn-ghost load-more', text: 'Load earlier messages', onclick: () => handlers.onLoadMore() }));
    }

    let lastDay = null;
    for (const message of state.messages) {
      if (message.type !== 'system') {
        if (!lastDay || !sameDay(lastDay, message.createdAt)) {
          nodes.push(h('div', { class: 'day-sep', text: fmtDay(message.createdAt) }));
          lastDay = message.createdAt;
        }
      }
      nodes.push(messageNode(message, state));
    }

    messagesEl.replaceChildren(...nodes);

    if (nearBottom) messagesEl.scrollTop = messagesEl.scrollHeight;
    else messagesEl.scrollTop = prevTop + (messagesEl.scrollHeight - prevHeight);
  }

  /* ------------------------------ composer ------------------------------ */
  function renderComposer(state) {
    const chat = state.chat;
    if (!chat) {
      composerEl.classList.add('hidden');
      return;
    }
    composerEl.classList.remove('hidden');

    if (chat.frozen) {
      composerEl.replaceChildren(h('div', { class: 'composer-readonly', text: 'Conversation frozen by Platform Administration — read-only.' }));
      composerEl.onsubmit = null;
      return;
    }

    if (chat.type === 'channel' && chat.myRole === 'subscriber') {
      composerEl.replaceChildren(h('div', { class: 'composer-readonly', text: 'Broadcast channel — only channel admins can post messages.' }));
      composerEl.onsubmit = null;
      return;
    }

    if (chat.blockedByMe || chat.blockedMe) {
      composerEl.replaceChildren(
        h(
          'div',
          { class: 'composer-blocked' },
          h('span', {
            class: 'grow',
            text: chat.blockedByMe
              ? `You blocked ${chat.title}. Unblock to send messages.`
              : `${chat.title} has blocked you, so you cannot send messages.`,
          }),
          chat.blockedByMe ? h('button', { type: 'button', class: 'btn btn-sm', text: 'Unblock', onclick: () => handlers.onUnblock?.() }) : null,
        ),
      );
      composerEl.onsubmit = null;
      return;
    }

    const fileInput = h('input', {
      type: 'file',
      class: 'sr-only',
      multiple: 'true',
      onchange: (e) => {
        const files = [...(e.target.files || [])];
        e.target.value = '';
        if (files.length) handlers.onAttach(files);
      },
    });

    const placeholder = chat.title.length > 22 ? 'Message' : `Message ${chat.title}`;
    const textarea = h('textarea', {
      class: 'composer-input',
      placeholder,
      rows: '1',
      maxlength: '4000',
      'aria-label': `Message ${chat.title}`,
    });

    const picker = h('div', { class: 'mention-picker hidden' });
    let pickerQuery = null;

    const closePicker = () => {
      pickerQuery = null;
      picker.classList.add('hidden');
      picker.replaceChildren();
    };

    const insertMention = (member) => {
      const value = textarea.value;
      const caret = textarea.selectionStart ?? value.length;
      const before = value.slice(0, caret).replace(/@([a-zA-Z0-9._@]*)$/, '');
      const after = value.slice(caret);
      const token = `@${member.globalHandle || member.username} `;
      textarea.value = before + token + after;
      textarea.focus();
      textarea.selectionStart = textarea.selectionEnd = (before + token).length;
      closePicker();
      textarea.dispatchEvent(new Event('input'));
    };

    const updatePicker = () => {
      if (!state.chat || (state.chat.type !== 'group' && state.chat.type !== 'channel')) return closePicker();
      const caret = textarea.selectionStart ?? 0;
      const before = textarea.value.slice(0, caret);
      const match = /(?:^|\s)@([a-zA-Z0-9._@]{0,40})$/.exec(before);
      if (!match) return closePicker();

      pickerQuery = match[1].toLowerCase();
      const candidates = state.chat.members
        .filter((m) => m.id !== state.user.id)
        .filter((m) => !pickerQuery || m.username.toLowerCase().includes(pickerQuery) || (m.globalHandle || '').toLowerCase().includes(pickerQuery) || m.displayName.toLowerCase().includes(pickerQuery))
        .slice(0, 6);

      if (!candidates.length) return closePicker();

      picker.replaceChildren(
        ...candidates.map((member) =>
          h(
            'button',
            { type: 'button', 'aria-selected': 'false', onmousedown: (e) => { e.preventDefault(); insertMention(member); } },
            h('span', { class: 'name', text: member.displayName }),
            h('span', { class: 'handle', text: member.globalHandle || `@${member.username}` }),
          ),
        ),
      );
      picker.classList.remove('hidden');
    };

    textarea.addEventListener('input', () => {
      textarea.style.height = 'auto';
      textarea.style.height = `${Math.min(textarea.scrollHeight, 160)}px`;
      updatePicker();
      if (!typingFlag) {
        typingFlag = true;
        handlers.onTyping(true);
      }
      clearTimeout(typingTimer);
      typingTimer = setTimeout(() => {
        typingFlag = false;
        handlers.onTyping(false);
      }, 1800);
    });

    textarea.addEventListener('keydown', (e) => {
      if (pickerQuery !== null && !picker.classList.contains('hidden')) {
        if (e.key === 'Escape') {
          e.preventDefault();
          return closePicker();
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          e.preventDefault();
          const first = picker.querySelector('button');
          if (first) first.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
          return undefined;
        }
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        submit();
      }
    });

    const submit = () => {
      const text = textarea.value.trim();
      const attachments = state.pendingAttachments || [];
      if (!text && !attachments.length) return;
      handlers.onSend({ text, attachments });
      textarea.value = '';
      textarea.style.height = 'auto';
      clearTimeout(typingTimer);
      typingFlag = false;
      handlers.onTyping(false);
      textarea.focus();
    };

    const emojiBar = h('div', { class: 'emoji-bar hidden' });
    emojiBar.replaceChildren(
      ...EMOJI_PALETTE.map((emoji) =>
        h('button', {
          type: 'button',
          text: emoji,
          onclick: () => {
            const start = textarea.selectionStart ?? textarea.value.length;
            textarea.value = `${textarea.value.slice(0, start)}${emoji}${textarea.value.slice(textarea.selectionEnd ?? start)}`;
            textarea.focus();
            textarea.selectionStart = textarea.selectionEnd = start + emoji.length;
            textarea.dispatchEvent(new Event('input'));
          },
        }),
      ),
    );

    const rows = [];
    if (state.replyTo) {
      rows.push(
        h(
          'div',
          { class: 'composer-reply' },
          h(
            'span',
            { class: 'grow' },
            h('span', { class: 'rq-name', text: `Replying to ${state.replyTo.sender?.displayName || 'message'}` }),
            h('span', { class: 'rq-text', text: state.replyTo.deletedAt ? 'This message was deleted' : state.replyTo.type === 'text' ? state.replyTo.body : state.replyTo.type === 'image' ? 'Photo' : 'Attachment' }),
          ),
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Cancel reply', html: icon('x'), onclick: handlers.onCancelReply }),
        ),
      );
    }

    const pending = state.pendingAttachments || [];
    if (pending.length) {
      rows.push(
        h(
          'div',
          { class: 'attach-previews' },
          ...pending.map((att, index) =>
            h(
              'div',
              { class: 'attach-preview' },
              att.isImage ? h('img', { src: att.url, alt: att.name }) : h('span', { class: 'file-icon', html: icon('file') }),
              h('span', { class: 'grow' }, h('span', { class: 'file-name', text: att.name }), h('span', { class: 'file-size', text: fmtBytes(att.size) })),
              h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Remove ${att.name}`, html: icon('x'), onclick: () => handlers.onCancelAttachment?.(index) }),
            ),
          ),
          h('span', { class: 'attach-hint', text: `${pending.length} of ${handlers.maxAttachments || 4} ready — sent as separate messages` }),
        ),
      );
    }

    rows.push(picker);
    rows.push(emojiBar);
    rows.push(
      h(
        'div',
        { class: 'composer-row' },
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Attach a file', title: 'Attach', html: icon('clip'), onclick: () => fileInput.click() }),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Send rich card', title: 'Rich message (poll, payment, location, card)', html: icon('zap'), onclick: () => handlers.onOpenRichMessage?.() }),
        textarea,
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Emoji', title: 'Emoji', html: icon('smile'), onclick: () => emojiBar.classList.toggle('hidden') }),
        h('button', { type: 'submit', class: 'send-btn', 'aria-label': 'Send message', html: icon('send') }),
        fileInput,
      ),
    );

    composerEl.replaceChildren(...rows);
    composerEl.onsubmit = (e) => {
      e.preventDefault();
      submit();
    };
  }

  /* ------------------------------ menus ------------------------------ */
  function closeMenus() {
    document.querySelectorAll('.menu').forEach((m) => m.remove());
  }
  document.addEventListener('click', (e) => {
    const target = e.target;
    if (target instanceof Element && (target.closest('.menu') || target.closest('.bubble-menu-btn'))) return;
    closeMenus();
  });
  document.addEventListener('scroll', closeMenus, true);

  function openMenu(anchor, items) {
    closeMenus();
    const rect = anchor.getBoundingClientRect();
    const menu = h('div', { class: 'menu', role: 'menu' }, ...items);
    document.body.append(menu);
    const width = menu.offsetWidth;
    const height = menu.offsetHeight;
    const left = Math.min(Math.max(8, rect.left - width / 2), window.innerWidth - width - 8);
    const top = rect.top - height - 8 < 8 ? rect.bottom + 8 : rect.top - height - 8;
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    return menu;
  }

  function openMessageMenu(anchor, message, mine) {
    const items = [];
    if (!message.deletedAt) {
      items.push(
        h(
          'div',
          { class: 'menu-emoji' },
          ...QUICK_EMOJI.map((emoji) =>
            h('button', {
              type: 'button',
              text: emoji,
              title: `React with ${emoji}`,
              onclick: () => {
                closeMenus();
                handlers.onReact(message, emoji);
              },
            }),
          ),
        ),
        h('div', { class: 'menu-sep' }),
      );
    }

    items.push(
      h('button', { type: 'button', html: `${icon('reply')}<span>Reply</span>`, onclick: () => { closeMenus(); handlers.onReply(message); } }),
    );
    if (message.type === 'text' && !message.deletedAt) {
      items.push(
        h('button', {
          type: 'button',
          html: `${icon('edit')}<span>Copy text</span>`,
          onclick: async () => {
            closeMenus();
            try {
              await navigator.clipboard.writeText(message.body || '');
              handlers.onNotify?.('Copied to clipboard');
            } catch {
              handlers.onNotify?.('Could not copy', 'error');
            }
          },
        }),
      );
    }
    if (!mine && !message.deletedAt) {
      items.push(h('div', { class: 'menu-sep' }));
      items.push(
        h('button', { type: 'button', class: 'danger', html: `${icon('flag')}<span>Report message</span>`, onclick: () => { closeMenus(); handlers.onReport?.(message); } }),
      );
    }
    if (!message.deletedAt) {
      items.push(
        h('button', { type: 'button', class: 'danger', html: `${icon('trash')}<span>Delete for me</span>`, onclick: () => { closeMenus(); handlers.onHide(message); } }),
      );
    }
    if (mine && !message.deletedAt) {
      items.push(h('div', { class: 'menu-sep' }));
      if (message.type === 'text') {
        items.push(h('button', { type: 'button', html: `${icon('edit')}<span>Edit message</span>`, onclick: () => { closeMenus(); handlers.onEdit(message); } }));
      }
      items.push(h('button', { type: 'button', class: 'danger', html: `${icon('trash')}<span>Delete for everyone</span>`, onclick: () => { closeMenus(); handlers.onDelete(message); } }));
    }
    openMenu(anchor, items);
  }

  /* ------------------------------ public ------------------------------ */
  function renderEmpty(state) {
    if (state.chat) {
      emptyEl.classList.add('hidden');
      messagesEl.classList.remove('hidden');
      return;
    }
    messagesEl.classList.add('hidden');
    emptyEl.classList.remove('hidden');
    emptyEl.replaceChildren(
      h('div', { class: 'art', html: icon('chat') }),
      h('h3', { text: 'Your messages, instantly' }),
      h('p', { text: 'Pick a conversation on the left, or start a cross-provider chat. Everything is encrypted at rest and hash-chained.' }),
      h('button', { class: 'btn btn-primary', text: 'Start a chat', onclick: handlers.onNewChat }),
    );
  }

  function update(state) {
    const chatChanged = state.chat?.id !== currentChatId;
    currentChatId = state.chat?.id || null;
    renderEmpty(state);
    renderHead(state);
    renderBanners(state);
    renderComposer(state);
    if (state.chat) renderMessages(state);
    if (chatChanged) {
      messagesEl.scrollTop = messagesEl.scrollHeight;
    }
  }

  return {
    el: pane,
    update,
    scrollToBottom: () => {
      messagesEl.scrollTop = messagesEl.scrollHeight;
    },
    isNearBottom: () => messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 140,
    focusComposer: () => composerEl.querySelector('textarea')?.focus(),
  };
}
