/** End-user chat modals (generic dialogs/security/sessions imported from /shared/js/ui/modals.js). */
import { h, avatarEl, icon, debounce, fmtBytes } from '/shared/js/dom.js';
import { api, exportMyData } from '/shared/js/api.js';
import { toast, toastError } from '/shared/js/ui/toast.js';
import {
  openModal,
  anyModalOpen,
  confirmDialog,
  promptDialog,
  passwordDialog,
  sessionsModal,
  securityModal,
} from '/shared/js/ui/modals.js';

export { openModal, anyModalOpen, confirmDialog, promptDialog, passwordDialog, sessionsModal, securityModal };

/** Searchable people picker: new chat, new group, add members/subscribers. */
export function peoplePicker({ title, confirmText = 'Start chat', excludeIds = [], multi = false, initial = [] }) {
  return new Promise((resolve) => {
    const selected = new Map();
    const chips = h('div', { class: 'selected-chips hidden' });
    const results = h('div', { class: 'modal-list' });
    const search = h('input', { class: 'input', placeholder: 'Search name, username, or exact handle (alice@appa.chat)', autocomplete: 'off' });
    const confirmBtn = h('button', { class: 'btn btn-primary', text: confirmText, disabled: true });
    let lastResults = [];
    let ref;

    const syncConfirm = () => {
      confirmBtn.disabled = selected.size === 0;
      confirmBtn.textContent = selected.size > 1 ? `${confirmText} (${selected.size})` : confirmText;
    };

    const renderChips = () => {
      chips.replaceChildren(
        ...[...selected.values()].map((user) =>
          h(
            'span',
            { class: 'selected-chip' },
            avatarEl({ id: user.id, name: user.displayName, avatarUrl: user.avatarUrl }),
            user.displayName,
            h('button', {
              type: 'button',
              'aria-label': `Remove ${user.displayName}`,
              html: icon('x'),
              onclick: () => {
                selected.delete(user.id);
                renderChips();
                syncConfirm();
                renderResults(lastResults);
              },
            }),
          ),
        ),
      );
      chips.classList.toggle('hidden', selected.size === 0);
    };

    const renderResults = (users) => {
      lastResults = users;
      const visible = users.filter((u) => !excludeIds.includes(u.id));
      if (!visible.length) {
        results.replaceChildren(h('p', { class: 'muted empty-list', text: 'No people found' }));
        return;
      }
      results.replaceChildren(
        ...visible.map((user) => {
          const isSelected = selected.has(user.id);
          return h(
            'button',
            {
              type: 'button',
              class: 'pick-row',
              dataset: { selected: String(isSelected) },
              onclick: () => {
                if (multi) {
                  if (isSelected) selected.delete(user.id);
                  else selected.set(user.id, user);
                } else {
                  selected.clear();
                  selected.set(user.id, user);
                }
                renderChips();
                syncConfirm();
                renderResults(lastResults);
              },
            },
            avatarEl({ id: user.id, name: user.displayName, avatarUrl: user.avatarUrl, online: user.online }, { showPresence: true }),
            h('span', { class: 'grow' }, h('span', { class: 'name', text: user.displayName }), h('span', { class: 'sub', text: user.globalHandle || `@${user.username}` })),
            h('span', { class: 'pick-check', html: isSelected ? icon('check') : '' }),
          );
        }),
      );
    };

    const doSearch = debounce(async (q) => {
      try {
        const clean = q.replace(/^@/, '');
        if (clean.includes('@')) {
          const [lookupRes, searchRes] = await Promise.all([
            api.post('/v1/users/lookup', { handles: [clean] }).catch(() => ({ users: [] })),
            api.get(`/v1/users/search?q=${encodeURIComponent(clean)}&limit=20&scope=global`).catch(() => ({ users: [] })),
          ]);
          const byId = new Map();
          for (const u of [...(lookupRes.users || []), ...(searchRes.users || [])]) byId.set(u.id, u);
          renderResults([...byId.values()]);
          return;
        }
        const data = await api.get(`/v1/users/search?q=${encodeURIComponent(clean)}&limit=20&scope=global`);
        renderResults(data.users || []);
      } catch (err) {
        toastError(err);
      }
    }, 220);

    search.addEventListener('input', () => doSearch(search.value.trim()));

    const finish = (ids) => {
      ref?.close();
      resolve(ids);
    };

    confirmBtn.addEventListener('click', () => finish([...selected.keys()]));

    ref = openModal({
      title,
      body: [chips, h('div', { class: 'field' }, search), results],
      footer: [h('button', { class: 'btn btn-ghost', text: 'Cancel', onclick: () => finish([]) }), confirmBtn],
      wide: true,
      onClose: () => resolve([]),
    });

    if (initial.length) {
      initial.forEach((u) => selected.set(u.id, u));
      renderChips();
      syncConfirm();
    }
    doSearch('');
  });
}

export function unlockModal({ heading = 'Locked chat', title, message, onSubmit, confirmText = 'Unlock' }) {
  return new Promise((resolve) => {
    let done = false;
    let busy = false;
    const input = h('input', {
      class: 'input pin-input',
      type: 'password',
      inputmode: 'numeric',
      autocomplete: 'off',
      maxlength: '6',
      placeholder: '4 to 6 digits',
    });
    input.addEventListener('input', () => {
      input.value = input.value.replace(/\D/g, '').slice(0, 6);
    });
    const error = h('span', { class: 'field-error' });
    const submitBtn = h('button', { class: 'btn btn-primary', text: confirmText });

    const finish = (value) => {
      if (done) return;
      done = true;
      ref.close();
      resolve(value);
    };

    const submit = async () => {
      if (busy) return;
      const pin = input.value.trim();
      if (!/^\d{4,6}$/.test(pin)) {
        error.textContent = 'Enter your 4 to 6 digit PIN';
        return;
      }
      busy = true;
      submitBtn.disabled = true;
      submitBtn.textContent = 'Checking…';
      error.textContent = '';
      try {
        await onSubmit(pin);
        finish(true);
      } catch (err) {
        error.textContent = err?.message || 'That did not work';
        input.select();
      } finally {
        busy = false;
        submitBtn.disabled = false;
        submitBtn.textContent = confirmText;
      }
    };

    submitBtn.addEventListener('click', submit);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });

    const ref = openModal({
      title: heading,
      body: [
        h('p', { class: 'modal-lead muted', text: message || `“${title}” is locked. Enter your PIN to open it.` }),
        h('label', { class: 'field' }, h('span', { text: 'PIN' }), input),
        error,
      ],
      footer: [h('button', { class: 'btn btn-ghost', text: 'Cancel', onclick: () => finish(false) }), submitBtn],
      onClose: () => finish(false),
    });
  });
}

export function lightbox(src) {
  const close = () => {
    box.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => e.key === 'Escape' && close();
  const box = h(
    'div',
    { class: 'lightbox', onclick: (e) => e.target === box && close() },
    h('button', { class: 'icon-btn', 'aria-label': 'Close image', html: icon('x'), onclick: close }),
    h('img', { src, alt: 'Shared image' }),
  );
  document.body.append(box);
  document.addEventListener('keydown', onKey);
}

export function profileModal({ state, onUpdated, onLogout, onNotifications, onSecurity, onTheme, themeLabel }) {
  const nameInput = h('input', { class: 'input', value: state.user.displayName, maxlength: '48' });
  const aboutInput = h('input', {
    class: 'input',
    value: state.user.about || '',
    maxlength: '140',
    placeholder: 'Hey there! I am using Speedy.',
  });
  const errorEl = h('span', { class: 'field-error' });
  const hero = h('div', { class: 'info-hero' });
  let ref;

  const reopen = () => profileModal({ state, onUpdated, onLogout, onNotifications, onSecurity, onTheme, themeLabel });

  const renderHero = () => {
    const avatar = avatarEl({ id: state.user.id, name: state.user.displayName, avatarUrl: state.user.avatarUrl });
    avatar.classList.add('xl');
    const picker = h('input', {
      type: 'file',
      accept: 'image/png,image/jpeg,image/webp,image/gif',
      class: 'sr-only',
      onchange: async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          if (file.size > 10 * 1024 * 1024) throw new Error('Image must be under 10 MB');
          const attachment = await api.upload(file);
          const data = await api.put('/v1/users/me/avatar', { attachmentId: attachment.id });
          state.user = { ...state.user, ...data.user };
          onUpdated?.(data.user);
          renderHero();
          toast('Photo updated');
        } catch (err) {
          toastError(err);
        }
      },
    });
    hero.replaceChildren(
      avatar,
      h('h4', { text: state.user.displayName }),
      h('p', { class: 'muted', text: state.user.globalHandle || `@${state.user.username}` }),
      h('label', { class: 'btn btn-sm btn-ghost' }, h('span', { html: icon('camera') }), 'Change photo', picker),
    );
  };
  renderHero();

  const save = async () => {
    errorEl.textContent = '';
    try {
      const data = await api.patch('/v1/users/me', {
        displayName: nameInput.value.trim(),
        about: aboutInput.value.trim(),
      });
      state.user = { ...state.user, ...data.user };
      onUpdated?.(data.user);
      toast('Profile saved');
      ref.close();
    } catch (err) {
      errorEl.textContent = err.message;
    }
  };

  ref = openModal({
    title: 'Your profile',
    wide: true,
    body: [
      hero,
      h('label', { class: 'field' }, h('span', { text: 'Display name' }), nameInput),
      h('label', { class: 'field' }, h('span', { text: 'About' }), aboutInput),
      errorEl,
      h(
        'div',
        { class: 'info-section' },
        h('h5', { text: 'Preferences' }),
        h(
          'div',
          { class: 'info-row' },
          h('span', { class: 'grow' }, h('span', { class: 'name', text: 'Appearance' }), h('span', { class: 'sub', text: 'Light, dark, or follow your system' })),
          h('button', { class: 'btn btn-sm', text: themeLabel ? themeLabel() : 'System', onclick: () => { onTheme?.(); ref.close(); reopen(); } }),
        ),
      ),
      h(
        'div',
        { class: 'info-section' },
        h('h5', { text: 'Account & Security' }),
        h(
          'div',
          { class: 'info-row' },
          h('span', { class: 'grow' },
            h('span', { class: 'name', text: 'Email' }),
            h('span', { class: 'sub', text: state.user.email ? `${state.user.email}${state.user.emailVerified ? ' · verified' : ' · unverified'}` : 'Not set — needed for password reset' }),
          ),
          h('button', {
            class: 'btn btn-sm',
            text: state.user.email ? 'Change' : 'Add',
            onclick: async () => {
              const email = await promptDialog({ title: 'Email address', label: 'We use it only for verification and password reset', value: state.user.email || '', placeholder: 'you@example.com', confirmText: 'Save', maxLength: 160 });
              if (!email) return;
              try {
                const data = await api.patch('/v1/auth/email', { email });
                state.user = { ...state.user, ...data.user };
                onUpdated?.(data.user);
                toast('Email saved — check your inbox to confirm');
                ref.close();
                reopen();
              } catch (err) { toastError(err); }
            },
          }),
        ),
        h(
          'div',
          { class: 'info-row' },
          h('span', { class: 'grow' },
            h('span', { class: 'name', text: 'Two-factor authentication' }),
            h('span', { class: 'sub', text: state.user.mfaEnabled ? 'Enabled' : 'Add a second step at sign-in' }),
          ),
          h('button', { class: 'btn btn-sm', text: state.user.mfaEnabled ? 'Manage' : 'Enable', onclick: () => onSecurity?.() }),
        ),
        h(
          'div',
          { class: 'info-row' },
          h('span', { class: 'grow' }, h('span', { class: 'name', text: 'Notifications' }), h('span', { class: 'sub', text: 'Browser alerts when you are away' })),
          h('button', { class: 'btn btn-sm', text: 'Enable', onclick: () => onNotifications?.() }),
        ),
        h(
          'button',
          { class: 'btn btn-sm', onclick: () => { ref.close(); sessionsModal(); } },
          h('span', { class: 'icon-slot', html: icon('key') }),
          ' Active sessions',
        ),
        h(
          'button',
          {
            class: 'btn btn-sm',
            onclick: async () => {
              try {
                await exportMyData();
                toast('Export downloaded');
              } catch (err) {
                toastError(err);
              }
            },
          },
          h('span', { class: 'icon-slot', html: icon('download') }),
          ' Export my data',
        ),
        h(
          'button',
          {
            class: 'btn btn-sm btn-danger',
            onclick: async () => {
              ref.close();
              const password = await passwordDialog({
                title: 'Delete account',
                message: 'This permanently deletes your profile, sessions, memberships and uploaded files. Enter your account password to confirm.',
                confirmText: 'Delete my account',
                danger: true,
              });
              if (!password) return;
              try {
                await api.del('/v1/users/me', { password });
                toast('Account deleted');
                setTimeout(() => location.reload(), 900);
              } catch (err) {
                toastError(err);
              }
            },
          },
          h('span', { class: 'icon-slot', html: icon('trash') }),
          ' Delete account',
        ),
      ),
    ],
    footer: [
      h('button', { class: 'btn btn-ghost', text: 'Sign out', onclick: onLogout }),
      h('button', { class: 'btn btn-primary', text: 'Save changes', onclick: save }),
    ],
  });
}

export function galleryModal({ chat, onOpenImage, onDownload, unlockHeaders }) {
  let tab = 'image';
  const tabs = h('div', { class: 'gallery-tabs' });
  const panel = h('div', { class: 'modal-lead muted', text: 'Loading…' });

  const ref = openModal({
    title: `Shared in ${chat.title}`,
    body: [tabs, panel],
    wide: true,
    footer: [h('button', { class: 'btn btn-primary', text: 'Done', onclick: () => ref.close() })],
  });

  const renderTabs = () => {
    tabs.replaceChildren(
      ...[['image', 'Photos'], ['file', 'Files']].map(([value, label]) =>
        h('button', {
          class: 'chip',
          'aria-pressed': String(tab === value),
          text: label,
          onclick: () => {
            if (tab === value) return;
            tab = value;
            renderTabs();
            load();
          },
        }),
      ),
    );
  };

  const load = async () => {
    panel.replaceChildren(h('p', { class: 'muted', text: 'Loading…' }));
    try {
      const data = await api.get(`/v1/chats/${chat.id}/media?type=${tab}&limit=60`, { headers: unlockHeaders });
      const items = data.items || [];
      if (!items.length) {
        panel.replaceChildren(h('p', { class: 'gallery-empty', text: tab === 'image' ? 'No photos shared yet' : 'No files shared yet' }));
        return;
      }
      if (tab === 'image') {
        panel.replaceChildren(
          h('div', { class: 'gallery' }, ...items.map((item) => h('button', { class: 'gallery-item', title: item.attachment.name, onclick: () => onOpenImage(item.attachment.url) }, h('img', { src: item.attachment.url, alt: item.attachment.name, loading: 'lazy' })))),
        );
        return;
      }
      panel.replaceChildren(
        ...items.map((item) =>
          h(
            'button',
            { class: 'file-row', onclick: () => onDownload(item.attachment) },
            h('span', { class: 'file-icon', html: icon('file') }),
            h('span', { class: 'meta' }, h('span', { class: 'name', text: item.attachment.name }), h('span', { class: 'sub', text: `${fmtBytes(item.attachment.size)} · ${new Date(item.createdAt).toLocaleDateString()}` })),
            h('span', { class: 'file-dl', html: icon('download') }),
          ),
        ),
      );
    } catch (err) {
      panel.replaceChildren(h('p', { class: 'muted', text: err.message }));
    }
  };

  renderTabs();
  load();
  return ref;
}

export function reportModal({ message }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      ref.close();
      resolve(value);
    };
    const reasons = [
      ['spam', 'Spam or scam'],
      ['abuse', 'Abusive content'],
      ['harassment', 'Harassment'],
      ['illegal', 'Illegal content'],
      ['other', 'Something else'],
    ];
    const ref = openModal({
      title: 'Report message',
      body: [
        h('p', { class: 'modal-lead muted', text: 'Reports are reviewed by safety moderators. The message author is not told.' }),
        h('div', { class: 'report-reasons' }, ...reasons.map(([value, label]) => h('button', { class: 'btn btn-block', text: label, onclick: () => finish({ reason: value, message }) }))),
      ],
      footer: [h('button', { class: 'btn btn-ghost', text: 'Cancel', onclick: () => finish(null) })],
      onClose: () => finish(null),
    });
  });
}

export function groupInfoModal({ chat, me, onChanged, onLeft }) {
  const body = h('div');
  let ref;

  const render = (detail) => {
    const isAdmin = ['owner', 'admin'].includes(detail.myRole);
    const isChannel = detail.type === 'channel';

    const memberRow = (m) => {
      const actions = [];
      if (isAdmin && m.id !== me.id) {
        actions.push(
          h('button', {
            class: 'icon-btn',
            'aria-label': `Remove ${m.displayName}`,
            html: icon('userMinus'),
            onclick: async () => {
              const ok = await confirmDialog({ title: 'Remove member', message: `Remove ${m.displayName} from ${detail.title}?`, confirmText: 'Remove', danger: true });
              if (!ok) return;
              try {
                const data = await api.del(`/v1/chats/${detail.id}/members/${m.id}`);
                render(data.chat);
                onChanged?.();
              } catch (err) {
                toastError(err);
              }
            },
          }),
        );
      }
      if (detail.myRole === 'owner' && m.role !== 'owner' && m.id !== me.id) {
        actions.push(
          h('button', {
            class: 'icon-btn',
            'aria-label': 'Toggle admin',
            html: icon('crown'),
            onclick: async () => {
              try {
                const data = await api.patch(`/v1/chats/${detail.id}/members/${m.id}`, { role: m.role === 'admin' ? 'member' : 'admin' });
                render(data.chat);
              } catch (err) {
                toastError(err);
              }
            },
          }),
        );
      }
      return h(
        'div',
        { class: 'info-row' },
        avatarEl({ id: m.id, name: m.displayName, avatarUrl: m.avatarUrl, online: m.online }, { showPresence: true }),
        h('span', { class: 'grow' }, h('span', { class: 'name', text: m.displayName }), h('span', { class: 'sub', text: m.globalHandle || `@${m.username}` })),
        m.role !== 'member' ? h('span', { class: `role-tag ${m.role}`, text: m.role }) : null,
        ...actions,
      );
    };

    const groupAvatar = avatarEl({ id: detail.id, name: detail.title });
    groupAvatar.classList.add('xl');

    body.replaceChildren(
      h('div', { class: 'info-hero' }, groupAvatar, h('h4', { text: detail.title }), h('p', { class: 'muted', text: `${detail.members.length} ${isChannel ? 'subscribers & admins' : 'members'} · created ${new Date(detail.createdAt).toLocaleDateString()}` })),
      h('div', { class: 'info-section' }, h('h5', { text: isChannel ? 'Subscribers & Admins' : 'Members' }), ...detail.members.map(memberRow)),
      h(
        'div',
        { class: 'info-section' },
        h(
          'div',
          { class: 'composer-row' },
          isAdmin
            ? h('button', {
                class: 'btn btn-sm',
                onclick: async () => {
                  const ids = await peoplePicker({ title: isChannel ? 'Add subscribers' : 'Add members', confirmText: 'Add', multi: true, excludeIds: detail.members.map((m) => m.id) });
                  if (!ids.length) return;
                  try {
                    const data = await api.post(`/v1/chats/${detail.id}/members`, isChannel ? { memberIds: ids, role: 'subscriber' } : { memberIds: ids });
                    render(data.chat);
                    onChanged?.();
                    toast(isChannel ? 'Subscribers added' : 'Members added');
                  } catch (err) {
                    toastError(err);
                  }
                },
              }, h('span', { class: 'icon-slot', html: icon('userPlus') }), 'Add')
            : null,
          h('button', {
            class: 'btn btn-sm btn-danger',
            text: isChannel ? 'Leave channel' : 'Leave group',
            onclick: async () => {
              const ok = await confirmDialog({ title: isChannel ? 'Leave channel' : 'Leave group', message: `Leave ${detail.title}?`, confirmText: 'Leave', danger: true });
              if (!ok) return;
              try {
                await api.post(`/v1/chats/${detail.id}/leave`, {});
                ref.close();
                onLeft?.(detail.id);
              } catch (err) {
                toastError(err);
              }
            },
          }),
        ),
      ),
    );
  };

  render(chat);
  const isChannelInit = chat.type === 'channel';

  ref = openModal({
    title: isChannelInit ? 'Channel info' : 'Group info',
    body,
    footer: [
      h('button', {
        class: 'btn',
        text: 'Rename',
        onclick: async () => {
          const title = await promptDialog({ title: isChannelInit ? 'Rename channel' : 'Rename group', label: isChannelInit ? 'Channel name' : 'Group name', value: chat.title });
          if (!title) return;
          try {
            const data = await api.patch(`/v1/chats/${chat.id}`, { title });
            render(data.chat);
            onChanged?.();
          } catch (err) {
            toastError(err);
          }
        },
      }),
      h('button', { class: 'btn btn-primary', text: 'Done', onclick: () => ref.close() }),
    ],
  });
}

export function richMessageModal() {
  return new Promise((resolve) => {
    let done = false;
    const finish = (val) => {
      if (done) return;
      done = true;
      ref.close();
      resolve(val);
    };
    const typeSel = h(
      'select',
      { class: 'select-input' },
      h('option', { value: 'poll', text: 'Poll' }),
      h('option', { value: 'payment', text: 'Payment Card' }),
      h('option', { value: 'location', text: 'Location Pin' }),
      h('option', { value: 'card', text: 'Structured Card' }),
    );
    const fieldsEl = h('div', { class: 'rich-form-grid' });
    const errEl = h('span', { class: 'field-error' });
    let inputs = {};

    const renderFields = () => {
      const t = typeSel.value;
      errEl.textContent = '';
      if (t === 'poll') {
        inputs = {
          question: h('input', { class: 'input', placeholder: 'Where should we meet?' }),
          options: h('textarea', { class: 'textarea', placeholder: 'One option per line\nOption A\nOption B' }),
        };
        fieldsEl.replaceChildren(
          h('label', { class: 'field' }, h('span', { text: 'Question' }), inputs.question),
          h('label', { class: 'field' }, h('span', { text: 'Options (one per line)' }), inputs.options),
        );
      } else if (t === 'payment') {
        inputs = {
          amount: h('input', { class: 'input', type: 'number', placeholder: '500' }),
          currency: h('input', { class: 'input', value: 'INR', maxlength: '6' }),
          reference: h('input', { class: 'input', placeholder: 'TXN-2026-01' }),
          note: h('input', { class: 'input', placeholder: 'Optional note' }),
        };
        fieldsEl.replaceChildren(
          h('label', { class: 'field' }, h('span', { text: 'Amount' }), inputs.amount),
          h('label', { class: 'field' }, h('span', { text: 'Currency' }), inputs.currency),
          h('label', { class: 'field' }, h('span', { text: 'Reference' }), inputs.reference),
          h('label', { class: 'field' }, h('span', { text: 'Note' }), inputs.note),
        );
      } else if (t === 'location') {
        inputs = {
          label: h('input', { class: 'input', placeholder: 'Office HQ' }),
          lat: h('input', { class: 'input', type: 'number', step: 'any', value: '12.9716' }),
          lng: h('input', { class: 'input', type: 'number', step: 'any', value: '77.5946' }),
        };
        fieldsEl.replaceChildren(
          h('label', { class: 'field' }, h('span', { text: 'Label' }), inputs.label),
          h('label', { class: 'field' }, h('span', { text: 'Latitude' }), inputs.lat),
          h('label', { class: 'field' }, h('span', { text: 'Longitude' }), inputs.lng),
        );
      } else {
        inputs = {
          title: h('input', { class: 'input', placeholder: 'Card title' }),
          subtitle: h('input', { class: 'input', placeholder: 'Subtitle' }),
          description: h('textarea', { class: 'textarea', placeholder: 'Details…' }),
        };
        fieldsEl.replaceChildren(
          h('label', { class: 'field' }, h('span', { text: 'Title' }), inputs.title),
          h('label', { class: 'field' }, h('span', { text: 'Subtitle' }), inputs.subtitle),
          h('label', { class: 'field' }, h('span', { text: 'Description' }), inputs.description),
        );
      }
    };

    typeSel.addEventListener('change', renderFields);
    renderFields();

    const submit = () => {
      const t = typeSel.value;
      if (t === 'poll') {
        const question = inputs.question.value.trim();
        const options = inputs.options.value.split('\n').map((s) => s.trim()).filter(Boolean);
        if (!question || options.length < 2) {
          errEl.textContent = 'Enter a question and at least 2 options.';
          return;
        }
        finish({ type: 'poll', body: question, metadata: { question, options } });
      } else if (t === 'payment') {
        const amount = Number(inputs.amount.value);
        if (!Number.isFinite(amount) || amount <= 0) {
          errEl.textContent = 'Enter a valid amount.';
          return;
        }
        finish({ type: 'payment', body: inputs.note.value.trim(), metadata: { amount, currency: inputs.currency.value.trim() || 'INR', reference: inputs.reference.value.trim() || undefined } });
      } else if (t === 'location') {
        const lat = Number(inputs.lat.value);
        const lng = Number(inputs.lng.value);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
          errEl.textContent = 'Enter valid coordinates.';
          return;
        }
        finish({ type: 'location', body: inputs.label.value.trim() || 'Location', metadata: { label: inputs.label.value.trim() || 'Shared location', lat, lng } });
      } else {
        const title = inputs.title.value.trim();
        if (!title) {
          errEl.textContent = 'Enter a card title.';
          return;
        }
        finish({ type: 'card', body: title, metadata: { title, subtitle: inputs.subtitle.value.trim() || undefined, description: inputs.description.value.trim() || undefined } });
      }
    };

    const ref = openModal({
      title: 'Send Rich Message',
      body: [h('label', { class: 'field' }, h('span', { text: 'Message type' }), typeSel), fieldsEl, errEl],
      footer: [h('button', { class: 'btn btn-ghost', text: 'Cancel', onclick: () => finish(null) }), h('button', { class: 'btn btn-primary', text: 'Send', onclick: submit })],
      onClose: () => finish(null),
    });
  });
}
