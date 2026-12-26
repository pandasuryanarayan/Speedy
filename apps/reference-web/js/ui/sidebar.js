import { h, avatarEl, icon, fmtListTime, initials, hueFor } from '../dom.js';
import { activeChat } from '../store.js';

const ADMIN_ROLES = ['master_admin', 'super_admin', 'compliance_officer', 'platform_support', 'admin'];

export function createSidebar({
  onSelectChat,
  onNewChat,
  onNewGroup,
  onNewChannel,
  onProfile,
  onFilter,
  onSearch,
  onOpenAdmin,
  onOpenPortal,
}) {
  const meSlot = h('div', { class: 'me-avatar' });
  const meName = h('div', { class: 'me-name truncate' });
  const meSub = h('div', { class: 'me-sub truncate' });
  const navActions = h('div', { class: 'sidebar-actions hidden' });
  const list = h('div', { class: 'chat-list' });
  const searchInput = h('input', {
    class: 'search-input',
    type: 'search',
    placeholder: 'Search chats',
    'aria-label': 'Search chats',
    oninput: (e) => onSearch(e.target.value),
  });

  const chipDefs = [
    ['all', 'All'],
    ['unread', 'Unread'],
    ['groups', 'Groups'],
    ['channels', 'Channels'],
    ['requests', 'Requests'],
  ];
  const chips = chipDefs.map(([key, label]) =>
    h('button', {
      class: 'chip',
      text: label,
      'aria-pressed': String(key === 'all'),
      dataset: { filter: key },
      onclick: () => onFilter(key),
    }),
  );

  const el = h(
    'aside',
    { class: 'sidebar' },
    h(
      'div',
      { class: 'sidebar-head' },
      h('button', { class: 'me', onclick: onProfile, 'aria-label': 'Open your profile' }, meSlot, h('div', { class: 'grow' }, meName, meSub)),
      h('button', { class: 'icon-btn', 'aria-label': 'New channel', title: 'New channel', html: icon('megaphone'), onclick: onNewChannel }),
      h('button', { class: 'icon-btn', 'aria-label': 'New group', title: 'New group', html: icon('users'), onclick: onNewGroup }),
      h('button', { class: 'icon-btn', 'aria-label': 'New chat', title: 'New chat', html: icon('plus'), onclick: onNewChat }),
    ),
    navActions,
    h('div', { class: 'search-wrap' }, h('span', { class: 'icon-slot', html: icon('search') }), searchInput),
    h('div', { class: 'filters' }, ...chips),
    list,
  );

  function chatItem(chat, isActive) {
    const typing = chat.id === activeChat()?.id ? chat._typing : null;
    const isContainer = chat.type === 'group' || chat.type === 'channel';
    const preview = chat.locked
      ? 'Locked chat — PIN required'
      : chat.consentStatus === 'pending'
        ? 'Message request — tap to review'
        : typing
          ? 'typing…'
          : chat.lastMessage?.preview || 'No messages yet';
    const sender = !typing && chat.lastMessage && isContainer ? `${chat.lastMessage.senderName}: ` : '';
    const avatar = isContainer
      ? h('div', { class: 'avatar', dataset: { hue: hueFor(chat.id) }, text: initials(chat.title) })
      : avatarEl({ id: chat.peer?.id, name: chat.title, avatarUrl: chat.avatarUrl, online: chat.peer?.online }, { showPresence: true });

    return h(
      'button',
      {
        class: 'chat-item',
        'aria-current': String(isActive),
        onclick: () => onSelectChat(chat.id),
      },
      avatar,
      h(
        'span',
        { class: 'chat-item-body' },
        h(
          'span',
          { class: 'chat-item-top' },
          h(
            'span',
            { class: 'chat-item-name' },
            chat.title,
            chat.type === 'channel' ? h('span', { class: 'chat-badge-inline', text: 'ch' }) : null,
            chat.isCrossProvider ? h('span', { class: 'chat-badge-inline cross', text: 'cross-app' }) : null,
            chat.consentStatus === 'pending' ? h('span', { class: 'chat-badge-inline pending', text: 'request' }) : null,
            chat.frozen ? h('span', { class: 'chat-badge-inline frozen', text: 'frozen' }) : null,
          ),
          chat.pinned ? h('span', { class: 'chat-flag', title: 'Pinned', html: icon('pin') }) : null,
          chat.locked ? h('span', { class: 'chat-flag', title: 'Locked', html: icon('lock') }) : null,
          h('span', { class: 'chat-item-time', text: chat.lastMessage ? fmtListTime(chat.lastMessage.createdAt) : '' }),
        ),
        h(
          'span',
          { class: 'chat-item-bottom' },
          h('span', { class: `chat-item-preview ${typing ? 'typing' : ''}`.trim(), text: `${sender}${preview}` }),
          chat.unread > 0 && !isActive ? h('span', { class: 'badge', text: chat.unread > 99 ? '99+' : String(chat.unread) }) : null,
        ),
      ),
    );
  }

  function update(state) {
    if (state.user) {
      meSlot.replaceChildren(avatarEl({ id: state.user.id, name: state.user.displayName, avatarUrl: state.user.avatarUrl }));
      meName.textContent = state.user.displayName;
      meSub.textContent = state.user.globalHandle || `@${state.user.username}`;

      const btns = [];
      if (ADMIN_ROLES.includes(state.user.role)) {
        btns.push(
          h('button', { type: 'button', class: 'sidebar-nav-btn', onclick: onOpenAdmin }, h('span', { class: 'icon-slot', html: icon('shield') }), 'Admin Console'),
        );
      }
      if ((state.myProviders || []).length > 0) {
        btns.push(
          h('button', { type: 'button', class: 'sidebar-nav-btn', onclick: onOpenPortal }, h('span', { class: 'icon-slot', html: icon('code') }), 'Dev Portal'),
        );
      }
      navActions.classList.toggle('hidden', btns.length === 0);
      navActions.replaceChildren(...btns);
    }

    const reqCount = state.chats.filter((c) => c.consentStatus === 'pending').length;
    for (const chip of chips) {
      const f = chip.dataset.filter;
      chip.setAttribute('aria-pressed', String(f === state.filter));
      if (f === 'requests') chip.textContent = reqCount > 0 ? `Requests (${reqCount})` : 'Requests';
    }
    if (document.activeElement !== searchInput && searchInput.value !== state.query) searchInput.value = state.query;

    const query = state.query.trim().toLowerCase();
    const chats = state.chats.filter((c) => {
      if (state.filter === 'requests') {
        if (c.consentStatus !== 'pending') return false;
      } else if (state.filter === 'unread') {
        if (!c.unread) return false;
      } else if (state.filter === 'groups') {
        if (c.type !== 'group') return false;
      } else if (state.filter === 'channels') {
        if (c.type !== 'channel') return false;
      } else if (c.consentStatus === 'rejected') {
        return false;
      }
      if (!query) return true;
      return (
        c.title.toLowerCase().includes(query) ||
        (c.peer?.globalHandle || '').toLowerCase().includes(query) ||
        (c.lastMessage?.preview || '').toLowerCase().includes(query)
      );
    });

    if (!chats.length) {
      list.replaceChildren(
        h('div', {
          class: 'empty-list',
          text: query
            ? 'No chats match your search'
            : state.filter === 'requests'
              ? 'No pending message requests'
              : state.filter === 'channels'
                ? 'No channels yet — create one with the megaphone button'
                : state.filter === 'all'
                  ? 'No chats yet — start one with the + button'
                  : 'Nothing here yet',
        }),
      );
      return;
    }

    list.replaceChildren(...chats.map((chat) => chatItem(chat, chat.id === state.activeChatId)));
  }

  return { el, update };
}
