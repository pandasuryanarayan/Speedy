import { h, icon } from '../dom.js';
import { api, setAccessToken } from '../api.js';

const FEATURES = [
  'Real-time cross-provider messaging with delivery and read receipts',
  'Groups, broadcast channels, structured cards, and streaming bots',
  'Encrypted at rest with SHA-256 hash chaining & dual-control custody',
  'Hardened sessions: rotating tokens, TOTP MFA, rate limits, audit log',
];

export function createAuthView({ onAuthenticated }) {
  let mode = 'login';
  let mfaToken = null;

  const title = h('h2', { text: 'Welcome back' });
  const subtitle = h('p', { class: 'sub', text: 'Sign in with your username or global handle (user@domain).' });
  const providerSelect = h('select', { class: 'select-input', name: 'providerSlug', 'aria-label': 'Provider workspace' }, h('option', { value: 'default', text: 'Speedy Default (speedy.local)' }));
  const providerField = h('label', { class: 'field' }, h('span', { text: 'Provider app' }), providerSelect);
  const username = h('input', { class: 'input', name: 'username', autocomplete: 'username', placeholder: 'alice@appa.chat or username', required: 'true' });
  const displayName = h('input', { class: 'input', name: 'displayName', autocomplete: 'name', placeholder: 'Your name', maxlength: '48' });
  const password = h('input', { class: 'input', name: 'password', type: 'password', autocomplete: 'current-password', placeholder: 'At least 10 characters', required: 'true' });
  const mfaCode = h('input', { class: 'input pin-input', name: 'mfaCode', inputmode: 'numeric', autocomplete: 'one-time-code', placeholder: '123456', maxlength: '16' });

  const usernameField = h('label', { class: 'field' }, h('span', { text: 'Username or handle' }), username);
  const nameField = h('label', { class: 'field hidden' }, h('span', { text: 'Your name' }), displayName);
  const passwordField = h('label', { class: 'field' }, h('span', { text: 'Password' }), password);
  const mfaField = h('label', { class: 'field hidden' }, h('span', { text: 'Authenticator / backup code' }), mfaCode);

  const errorEl = h('span', { class: 'field-error' });
  const submitBtn = h('button', { class: 'btn btn-primary btn-block', type: 'submit', text: 'Sign in' });
  const switchBtn = h('button', { type: 'button', text: 'Create an account' });

  // Populate hosted providers for clean multi-tenant login/signup.
  fetch('/v1/providers/public', { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : null))
    .then((json) => {
      const list = json?.data?.providers || [];
      if (!list.length) return;
      providerSelect.replaceChildren(
        ...list.map((p) =>
          h('option', {
            value: p.slug,
            text: `${p.name} (${p.domain})${p.authMode === 'byoa' ? ' · BYOA' : ''}`,
            selected: p.slug === 'default',
          }),
        ),
      );
    })
    .catch(() => {
      /* fallback to default */
    });

  const form = h(
    'form',
    { novalidate: 'true' },
    providerField,
    usernameField,
    nameField,
    passwordField,
    mfaField,
    errorEl,
    submitBtn,
  );

  const setMfaChallenge = (token) => {
    mfaToken = token;
    title.textContent = 'Two-factor check';
    subtitle.textContent = 'Enter the 6-digit code from your authenticator app or a backup code.';
    providerField.classList.add('hidden');
    usernameField.classList.add('hidden');
    nameField.classList.add('hidden');
    passwordField.classList.add('hidden');
    mfaField.classList.remove('hidden');
    submitBtn.textContent = 'Verify & sign in';
    switchBtn.textContent = 'Start over';
    mfaCode.value = '';
    errorEl.textContent = '';
    setTimeout(() => mfaCode.focus(), 20);
  };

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

      submitBtn.textContent = mode === 'login' ? 'Signing in…' : 'Creating account…';
      const userValue = username.value.trim();
      const selectedSlug = providerSelect.value || 'default';
      const payload =
        mode === 'login'
          ? { username: userValue, password: password.value, ...(userValue.includes('@') ? {} : { providerSlug: selectedSlug }) }
          : { username: userValue, displayName: displayName.value.trim() || userValue, password: password.value, providerSlug: selectedSlug };

      const data = mode === 'login' ? await api.login(payload) : await api.register(payload);
      if (data?.mfaRequired && data?.mfaToken) {
        setMfaChallenge(data.mfaToken);
        return;
      }
      setAccessToken(data.accessToken);
      onAuthenticated(data.user);
    } catch (err) {
      if (err.details?.length) errorEl.textContent = err.details[0].message;
      else errorEl.textContent = err.message;
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = mfaToken ? 'Verify & sign in' : mode === 'login' ? 'Sign in' : 'Create account';
    }
  });

  const setMode = (next) => {
    mode = next;
    mfaToken = null;
    const isLogin = mode === 'login';
    title.textContent = isLogin ? 'Welcome back' : 'Create your account';
    subtitle.textContent = isLogin
      ? 'Sign in with your username or global handle (user@domain).'
      : 'Pick a provider app and create a hosted account.';
    submitBtn.textContent = isLogin ? 'Sign in' : 'Create account';
    password.setAttribute('autocomplete', isLogin ? 'current-password' : 'new-password');
    providerField.classList.remove('hidden');
    usernameField.classList.remove('hidden');
    passwordField.classList.remove('hidden');
    mfaField.classList.add('hidden');
    nameField.classList.toggle('hidden', isLogin);
    switchBtn.textContent = isLogin ? 'Create an account' : 'I already have an account';
    errorEl.textContent = '';
  };

  switchBtn.addEventListener('click', () => {
    if (mfaToken) setMode('login');
    else setMode(mode === 'login' ? 'register' : 'login');
  });

  const el = h(
    'div',
    { class: 'auth' },
    h(
      'section',
      { class: 'auth-brand' },
      h('div', { class: 'auth-logo' }, h('span', { class: 'mark', html: icon('chat') }), 'Speedy'),
      h(
        'div',
        { class: 'auth-copy' },
        h('h1', { text: 'One core rail. Any chat experience.' }),
        h('p', { text: 'Admin-controlled, multi-provider messaging with dual-control chain of custody and hardened realtime delivery.' }),
        h('ul', { class: 'auth-points' }, ...FEATURES.map((f) => h('li', {}, h('span', { html: icon('check') }), f))),
      ),
      h('div', { class: 'auth-foot', text: 'Speedy · All Rights Reserved · Core Messaging Rail' }),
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
        h('div', { class: 'auth-switch' }, switchBtn),
        h(
          'div',
          { class: 'auth-demo' },
          h('strong', { text: 'Seeded demo accounts ' }),
          '(password ',
          h('code', { text: 'speedy-demo-123' }),
          '): ',
          h('code', { text: 'master@speedy.local' }),
          ', ',
          h('code', { text: 'surya@speedy.local' }),
          ', ',
          h('code', { text: 'dev@speedy.local' }),
          ', ',
          h('code', { text: 'alice@appa.chat' }),
          ', ',
          h('code', { text: 'carol@appa.chat' }),
        ),
      ),
    ),
  );

  return { el, setMode, focus: () => username.focus() };
}
