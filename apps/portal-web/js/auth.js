/** Dedicated Provider Team sign-in view (no end-user signup, no admin references). */
import { h, icon } from '/shared/js/dom.js';
import { api, setAccessToken } from '/shared/js/api.js';

const FEATURES = [
  'Zero-downtime dual API key & isolated sandbox key rotation',
  'HMAC-signed outbound webhooks with circuit breaker & replay',
  'Provider-scoped usage analytics, bots, and team RBAC',
  'Moderation queue strictly scoped to your own application',
];

export function createPortalAuthView({ onAuthenticated }) {
  let mfaToken = null;

  const title = h('h2', { text: 'Developer Portal' });
  const subtitle = h('p', { class: 'sub', text: 'Sign in with a provider owner, developer, or moderator account.' });
  const providerSelect = h('select', { class: 'select-input', name: 'providerSlug', 'aria-label': 'Provider workspace' }, h('option', { value: 'default', text: 'Speedy Default (speedy.local)' }));
  const providerField = h('label', { class: 'field' }, h('span', { text: 'Provider app' }), providerSelect);
  const username = h('input', { class: 'input', name: 'username', autocomplete: 'username', placeholder: 'alice@appa.chat or username', required: 'true' });
  const password = h('input', { class: 'input', name: 'password', type: 'password', autocomplete: 'current-password', placeholder: 'Password', required: 'true' });
  const mfaCode = h('input', { class: 'input pin-input', name: 'mfaCode', inputmode: 'numeric', autocomplete: 'one-time-code', placeholder: '123456', maxlength: '16' });

  const usernameField = h('label', { class: 'field' }, h('span', { text: 'Team account handle' }), username);
  const passwordField = h('label', { class: 'field' }, h('span', { text: 'Password' }), password);
  const mfaField = h('label', { class: 'field hidden' }, h('span', { text: 'Authenticator / backup code' }), mfaCode);
  const errorEl = h('span', { class: 'field-error' });
  const submitBtn = h('button', { class: 'btn btn-primary btn-block', type: 'submit', text: 'Sign in to Portal' });
  const resetBtn = h('button', { type: 'button', class: 'hidden', text: 'Start over' });

  fetch('/v1/providers/public', { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : null))
    .then((json) => {
      const list = json?.data?.providers || [];
      if (!list.length) return;
      providerSelect.replaceChildren(
        ...list.map((p) => h('option', { value: p.slug, text: `${p.name} (${p.domain})`, selected: p.slug === 'appa' })),
      );
    })
    .catch(() => {});

  const form = h('form', { novalidate: 'true' }, providerField, usernameField, passwordField, mfaField, errorEl, submitBtn);

  const reset = () => {
    mfaToken = null;
    title.textContent = 'Developer Portal';
    subtitle.textContent = 'Sign in with a provider owner, developer, or moderator account.';
    providerField.classList.remove('hidden');
    usernameField.classList.remove('hidden');
    passwordField.classList.remove('hidden');
    mfaField.classList.add('hidden');
    resetBtn.classList.add('hidden');
    submitBtn.textContent = 'Sign in to Portal';
    errorEl.textContent = '';
  };
  resetBtn.addEventListener('click', reset);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorEl.textContent = '';
    submitBtn.disabled = true;
    try {
      if (mfaToken) {
        submitBtn.textContent = 'Verifying…';
        const data = await api.post('/v1/auth/mfa/verify', { mfaToken, code: mfaCode.value.trim() }, { auth: false });
        setAccessToken(data.accessToken);
        onAuthenticated(data.user);
        return;
      }
      submitBtn.textContent = 'Signing in…';
      const userValue = username.value.trim();
      const data = await api.login({
        username: userValue,
        password: password.value,
        ...(userValue.includes('@') ? {} : { providerSlug: providerSelect.value || 'default' }),
      });
      if (data?.mfaRequired && data?.mfaToken) {
        mfaToken = data.mfaToken;
        title.textContent = 'Two-factor check';
        subtitle.textContent = 'Enter the 6-digit code from your authenticator app or a backup code.';
        providerField.classList.add('hidden');
        usernameField.classList.add('hidden');
        passwordField.classList.add('hidden');
        mfaField.classList.remove('hidden');
        resetBtn.classList.remove('hidden');
        submitBtn.textContent = 'Verify & sign in';
        setTimeout(() => mfaCode.focus(), 20);
        return;
      }
      setAccessToken(data.accessToken);
      onAuthenticated(data.user);
    } catch (err) {
      errorEl.textContent = err.details?.[0]?.message || err.message;
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = mfaToken ? 'Verify & sign in' : 'Sign in to Portal';
    }
  });

  const el = h(
    'div',
    { class: 'auth' },
    h(
      'section',
      { class: 'auth-brand' },
      h('div', { class: 'auth-logo' }, h('span', { class: 'mark', html: icon('code') }), 'Developer Portal'),
      h(
        'div',
        { class: 'auth-copy' },
        h('h1', { text: 'Integrate your app with the core rail.' }),
        h('p', { text: 'Manage API keys, BYOA token exchange, signed webhooks, bots, usage, and app-scoped moderation in complete tenant isolation.' }),
        h('ul', { class: 'auth-points' }, ...FEATURES.map((f) => h('li', {}, h('span', { html: icon('check') }), f))),
      ),
      h('div', { class: 'auth-foot', text: 'Speedy Provider Integration Plane · All Rights Reserved' }),
    ),
    h(
      'section',
      { class: 'auth-panel' },
      h(
        'div',
        { class: 'auth-card' },
        title,
        subtitle,
        form,
        h('div', { class: 'auth-switch' }, resetBtn),
        h(
          'div',
          { class: 'auth-demo' },
          h('strong', { text: 'Demo provider owner: ' }),
          h('code', { text: 'alice@appa.chat' }),
          ' (password ',
          h('code', { text: 'speedy-demo-123' }),
          ')',
        ),
      ),
    ),
  );

  return { el, focus: () => username.focus() };
}
