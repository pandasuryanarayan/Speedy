/** Dedicated Platform Operator sign-in view (zero provider signup or end-user references). */
import { h, icon } from '/shared/js/dom.js';
import { api, setAccessToken } from '/shared/js/api.js';

const FEATURES = [
  'Central provider registry, quotas, CORS, and instant kill-switches',
  'Metadata-only global chats directory — zero plaintext leakage',
  'Dual-control Ed25519 custody (master_admin -> super_admin)',
  'Immutable SHA-256 hash-chained audit trail with CSV/JSON exports',
];

export function createAdminAuthView({ onAuthenticated }) {
  let mfaToken = null;

  const title = h('h2', { text: 'Platform Admin' });
  const subtitle = h('p', { class: 'sub', text: 'Authorized Layer-1 operators only (MFA enforced where configured).' });
  const username = h('input', { class: 'input', name: 'username', autocomplete: 'username', placeholder: 'master@speedy.local', required: 'true' });
  const password = h('input', { class: 'input', name: 'password', type: 'password', autocomplete: 'current-password', placeholder: 'Password', required: 'true' });
  const mfaCode = h('input', { class: 'input pin-input', name: 'mfaCode', inputmode: 'numeric', autocomplete: 'one-time-code', placeholder: '123456', maxlength: '16' });

  const usernameField = h('label', { class: 'field' }, h('span', { text: 'Operator handle' }), username);
  const passwordField = h('label', { class: 'field' }, h('span', { text: 'Password' }), password);
  const mfaField = h('label', { class: 'field hidden' }, h('span', { text: 'Authenticator / backup code' }), mfaCode);
  const errorEl = h('span', { class: 'field-error' });
  const submitBtn = h('button', { class: 'btn btn-primary btn-block', type: 'submit', text: 'Sign in to Control Plane' });
  const resetBtn = h('button', { type: 'button', class: 'hidden', text: 'Start over' });

  const form = h('form', { novalidate: 'true' }, usernameField, passwordField, mfaField, errorEl, submitBtn);

  const reset = () => {
    mfaToken = null;
    title.textContent = 'Platform Admin';
    subtitle.textContent = 'Authorized Layer-1 operators only (MFA enforced where configured).';
    usernameField.classList.remove('hidden');
    passwordField.classList.remove('hidden');
    mfaField.classList.add('hidden');
    resetBtn.classList.add('hidden');
    submitBtn.textContent = 'Sign in to Control Plane';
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
      const data = await api.login({ username: username.value.trim(), password: password.value });
      if (data?.mfaRequired && data?.mfaToken) {
        mfaToken = data.mfaToken;
        title.textContent = 'Two-factor check';
        subtitle.textContent = 'Enter the 6-digit code from your authenticator app or a backup code.';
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
      submitBtn.textContent = mfaToken ? 'Verify & sign in' : 'Sign in to Control Plane';
    }
  });

  const el = h(
    'div',
    { class: 'auth' },
    h(
      'section',
      { class: 'auth-brand' },
      h('div', { class: 'auth-logo' }, h('span', { class: 'mark', html: icon('shield') }), 'Platform Admin'),
      h(
        'div',
        { class: 'auth-copy' },
        h('h1', { text: 'Central control plane for the core rail.' }),
        h('p', { text: 'Restricted operational console for master_admin, super_admin, compliance_officer, and platform_support roles.' }),
        h('ul', { class: 'auth-points' }, ...FEATURES.map((f) => h('li', {}, h('span', { html: icon('check') }), f))),
      ),
      h('div', { class: 'auth-foot', text: 'Speedy Platform Control Plane · Restricted Internal Access' }),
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
          h('strong', { text: 'Demo operators ' }),
          '(password ',
          h('code', { text: 'speedy-demo-123' }),
          '): ',
          h('code', { text: 'master@speedy.local' }),
          ', ',
          h('code', { text: 'surya@speedy.local' }),
          ', ',
          h('code', { text: 'dev@speedy.local' }),
        ),
      ),
    ),
  );

  return { el, focus: () => username.focus() };
}
