/** Generic reusable modals shared across all Speedy web apps (strict CSP safe). */
import { h, icon } from '../dom.js';
import { api } from '../api.js';
import { toast, toastError } from './toast.js';

let openCount = 0;

export function openModal({ title, body, footer, wide = false, onClose }) {
  const close = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onKey);
    openCount = Math.max(0, openCount - 1);
    onClose?.();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };

  const modal = h(
    'div',
    { class: `modal ${wide ? 'wide' : ''}`.trim(), role: 'dialog', 'aria-modal': 'true' },
    h(
      'div',
      { class: 'modal-head' },
      h('h3', { text: title }),
      h('button', { class: 'icon-btn', 'aria-label': 'Close', html: icon('x'), onclick: close }),
    ),
    h('div', { class: 'modal-body' }, body),
    footer ? h('div', { class: 'modal-foot' }, footer) : null,
  );

  const backdrop = h('div', { class: 'modal-backdrop' }, modal);
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop) close();
  });
  document.body.append(backdrop);
  document.addEventListener('keydown', onKey);
  openCount += 1;
  setTimeout(() => (modal.querySelector('input, textarea') || modal.querySelector('.modal-foot .btn-primary') || modal.querySelector('button'))?.focus(), 30);
  return { close, modal };
}

export const anyModalOpen = () => openCount > 0;

export function confirmDialog({ title, message, confirmText = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (value) => {
      if (done) return;
      done = true;
      ref.close();
      resolve(value);
    };
    const ref = openModal({
      title,
      body: h('p', { class: 'muted', text: message }),
      footer: [
        h('button', { class: 'btn btn-ghost', text: 'Cancel', onclick: () => finish(false) }),
        h('button', { class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, text: confirmText, onclick: () => finish(true) }),
      ],
      onClose: () => finish(false),
    });
  });
}

export function promptDialog({ title, label, value = '', placeholder = '', confirmText = 'Save', maxLength = 64 }) {
  return new Promise((resolve) => {
    let done = false;
    const input = h('input', { class: 'input', value, placeholder, maxlength: String(maxLength) });
    const finish = (val) => {
      if (done) return;
      done = true;
      ref.close();
      resolve(val);
    };
    const submit = () => {
      const text = input.value.trim();
      if (text) finish(text);
    };
    const ref = openModal({
      title,
      body: h('label', { class: 'field' }, h('span', { text: label }), input),
      footer: [
        h('button', { class: 'btn btn-ghost', text: 'Cancel', onclick: () => finish(null) }),
        h('button', { class: 'btn btn-primary', text: confirmText, onclick: submit }),
      ],
      onClose: () => finish(null),
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });
    setTimeout(() => input.select(), 40);
  });
}

export function passwordDialog({ title, message, confirmText = 'Confirm', danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const input = h('input', { class: 'input', type: 'password', placeholder: 'Account password', autocomplete: 'current-password' });
    const finish = (val) => {
      if (done) return;
      done = true;
      ref.close();
      resolve(val);
    };
    const submit = () => {
      if (input.value) finish(input.value);
    };
    const ref = openModal({
      title,
      body: [h('p', { class: 'muted', text: message }), h('label', { class: 'field' }, h('span', { text: 'Password' }), input)],
      footer: [
        h('button', { class: 'btn btn-ghost', text: 'Cancel', onclick: () => finish(null) }),
        h('button', { class: `btn ${danger ? 'btn-danger' : 'btn-primary'}`, text: confirmText, onclick: submit }),
      ],
      onClose: () => finish(null),
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });
  });
}

export async function sessionsModal() {
  const list = h('div', { class: 'modal-list' }, h('p', { class: 'muted', text: 'Loading…' }));
  const ref = openModal({
    title: 'Active sessions',
    body: [h('p', { class: 'muted', text: 'Devices signed in to your account. Revoke anything you do not recognise.' }), list],
    footer: [
      h('button', {
        class: 'btn btn-danger',
        text: 'Sign out everywhere',
        onclick: async () => {
          const ok = await confirmDialog({
            title: 'Sign out everywhere',
            message: 'Revoke all active sessions on every device including this one?',
            confirmText: 'Sign out all',
            danger: true,
          });
          if (!ok) return;
          try {
            await api.post('/v1/auth/logout-all', {});
            toast('Signed out of all devices');
            setTimeout(() => location.reload(), 500);
          } catch (err) {
            toastError(err);
          }
        },
      }),
      h('button', { class: 'btn btn-primary', text: 'Done', onclick: () => ref.close() }),
    ],
  });

  const load = async () => {
    try {
      const data = await api.get('/v1/auth/sessions');
      list.replaceChildren(
        ...data.sessions.map((s) =>
          h(
            'div',
            { class: 'info-row' },
            h(
              'span',
              { class: 'grow' },
              h('span', { class: 'name', text: s.current ? 'This device' : (s.userAgent || 'Unknown device').slice(0, 60) }),
              h('span', { class: 'sub', text: `${s.ip || 'unknown ip'} · active ${new Date(s.lastUsedAt).toLocaleString()}` }),
            ),
            s.current
              ? h('span', { class: 'role-tag', text: 'current' })
              : h('button', {
                  class: 'btn btn-sm btn-danger',
                  text: 'Revoke',
                  onclick: async () => {
                    await api.del(`/v1/auth/sessions/${s.id}`).catch(toastError);
                    load();
                  },
                }),
          ),
        ),
      );
    } catch (err) {
      list.replaceChildren(h('p', { class: 'muted', text: err.message }));
    }
  };
  load();
}

export function securityModal({ onChanged } = {}) {
  const body = h('div', { class: 'modal-lead muted', text: 'Loading…' });
  const ref = openModal({
    title: 'My Security',
    body,
    footer: [
      h('button', {
        class: 'btn btn-ghost',
        text: 'Active sessions',
        onclick: () => {
          ref.close();
          sessionsModal();
        },
      }),
      h('button', { class: 'btn btn-primary', text: 'Done', onclick: () => ref.close() }),
    ],
  });

  const renderState = async () => {
    try {
      const data = await api.get('/v1/auth/mfa');
      const { mfa } = data;
      if (mfa.policy === 'off') {
        body.replaceChildren(h('p', { class: 'muted', text: 'Two-factor authentication is disabled on this instance.' }));
        return;
      }
      if (mfa.enabled) {
        const password = h('input', { class: 'input', type: 'password', placeholder: 'Account password' });
        const error = h('span', { class: 'field-error' });
        body.replaceChildren(
          h('p', { class: 'modal-lead muted', text: `Two-factor authentication is on. ${mfa.backupCodesRemaining} backup codes left.` }),
          h('label', { class: 'field' }, h('span', { text: 'Confirm with your password to turn it off' }), password),
          error,
          h('button', {
            class: 'btn btn-danger',
            text: 'Turn off two-factor',
            onclick: async () => {
              try {
                await api.post('/v1/auth/mfa/disable', { password: password.value });
                toast('Two-factor disabled');
                onChanged?.();
                renderState();
              } catch (err) {
                error.textContent = err.message;
              }
            },
          }),
        );
        return;
      }

      const start = await api.post('/v1/auth/mfa/setup', {});
      const code = h('input', { class: 'input', placeholder: '123456', inputmode: 'numeric', maxlength: '6' });
      const error = h('span', { class: 'field-error' });
      const codes = h('div');
      body.replaceChildren(
        h('p', { class: 'modal-lead muted', text: 'Add this secret to your authenticator app, then enter the 6-digit code it shows.' }),
        h('code', { class: 'secret-box', text: start.secret }),
        h('p', { class: 'muted small', text: start.uri }),
        h('label', { class: 'field' }, h('span', { text: 'Verification code' }), code),
        error,
        h('button', {
          class: 'btn btn-primary',
          text: 'Enable two-factor',
          onclick: async () => {
            try {
              const result = await api.post('/v1/auth/mfa/enable', { code: code.value.trim() });
              codes.replaceChildren(
                h('h5', { class: 'muted', text: 'Save these backup codes — each works once' }),
                h('div', { class: 'backup-codes' }, ...result.backupCodes.map((c) => h('code', { text: c }))),
              );
              toast('Two-factor enabled');
              onChanged?.();
            } catch (err) {
              error.textContent = err.message;
            }
          },
        }),
        codes,
      );
    } catch (err) {
      body.replaceChildren(h('p', { class: 'muted', text: err.message }));
    }
  };

  renderState();
  return ref;
}
