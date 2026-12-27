/** Dedicated Admin sign-in view with the 4 hierarchical roles and plain-English guidance. */
import { h, icon } from '/shared/js/dom.js';
import { api, setAccessToken } from '/shared/js/api.js';

const DEMO_PASSWORD = 'speedy-demo-123';

const ADMIN_ROLES = [
  {
    id: 'master_admin',
    level: 'Level 1',
    name: 'Master Admin',
    handle: 'master@speedy.local',
    icon: 'crown',
    desc: 'Full control, approves private message reviews, and manages admin roles',
  },
  {
    id: 'super_admin',
    level: 'Level 2',
    name: 'Super Admin',
    handle: 'surya@speedy.local',
    icon: 'shield',
    desc: 'Manages Instant Chat Platforms, accounts, locked chats, and safety reports',
  },
  {
    id: 'compliance_officer',
    level: 'Level 3',
    name: 'Compliance Officer',
    handle: 'dev@speedy.local',
    icon: 'flag',
    desc: 'Reviews safety reports, activity history, and message checks (view-only)',
  },
  {
    id: 'platform_support',
    level: 'Level 4',
    name: 'Platform Support',
    handle: 'support@speedy.local',
    icon: 'eye',
    desc: 'Views overview numbers, Instant Chat Platforms, and people (read-only)',
  },
];

export function createAdminAuthView({ onAuthenticated }) {
  let mfaToken = null;
  let selectedRole = 'master_admin';

  const title = h('h2', { text: 'Admin Sign In' });
  const subtitle = h('p', { class: 'sub', text: 'Choose one of the 4 admin roles below or enter your sign-in details.' });
  const username = h('input', {
    class: 'input',
    name: 'username',
    id: 'admin-username',
    autocomplete: 'username',
    placeholder: 'master@speedy.local',
    value: ADMIN_ROLES[0].handle,
    required: 'true',
  });
  const password = h('input', {
    class: 'input',
    name: 'password',
    id: 'admin-password',
    type: 'password',
    autocomplete: 'current-password',
    placeholder: 'Enter password',
    value: DEMO_PASSWORD,
    required: 'true',
  });
  const mfaCode = h('input', {
    class: 'input pin-input',
    name: 'mfaCode',
    id: 'admin-mfa-code',
    inputmode: 'numeric',
    autocomplete: 'one-time-code',
    placeholder: '123456',
    maxlength: '16',
  });

  const usernameField = h('label', { class: 'field' }, h('span', { text: 'Admin account' }), username);
  const passwordField = h('label', { class: 'field' }, h('span', { text: 'Password' }), password);
  const mfaField = h('label', { class: 'field hidden' }, h('span', { text: '6-digit verification code' }), mfaCode);
  const errorEl = h('span', { class: 'field-error' });
  const submitBtn = h('button', { class: 'btn btn-primary btn-block', type: 'submit', text: 'Sign in as Master Admin' });
  const resetBtn = h('button', { type: 'button', class: 'hidden', text: 'Back to role selection' });

  const roleButtons = new Map();

  const selectRole = (roleMeta) => {
    selectedRole = roleMeta.id;
    username.value = roleMeta.handle;
    password.value = DEMO_PASSWORD;
    errorEl.textContent = '';
    for (const [id, btn] of roleButtons.entries()) {
      btn.setAttribute('aria-pressed', String(id === roleMeta.id));
    }
    if (!mfaToken) {
      submitBtn.textContent = `Sign in as ${roleMeta.name}`;
    }
  };

  const rolePicker = h(
    'div',
    { class: 'role-picker' },
    h(
      'div',
      { class: 'role-picker-label' },
      h('span', { text: 'Select an admin role' }),
      h('span', { class: 'role-picker-demo' }, 'Demo password: ', h('code', { text: DEMO_PASSWORD })),
    ),
    ...ADMIN_ROLES.map((r) => {
      const btn = h(
        'button',
        {
          type: 'button',
          class: 'role-choice',
          'data-role': r.id,
          'aria-pressed': String(r.id === selectedRole),
          onclick: () => selectRole(r),
        },
        h('span', { class: 'role-choice-icon', html: icon(r.icon) }),
        h(
          'span',
          { class: 'role-choice-body' },
          h(
            'span',
            { class: 'role-choice-top' },
            h('span', { class: 'role-choice-name', text: r.name }),
            h('span', { class: 'role-choice-level', text: r.level }),
          ),
          h('div', { class: 'role-choice-desc', text: r.desc }),
        ),
        h('span', { class: 'role-choice-handle', text: r.handle }),
      );
      roleButtons.set(r.id, btn);
      return btn;
    }),
  );

  const form = h('form', { class: 'admin-auth-form', novalidate: 'true' }, usernameField, passwordField, mfaField, errorEl, submitBtn);

  const reset = () => {
    mfaToken = null;
    title.textContent = 'Admin Sign In';
    subtitle.textContent = 'Choose one of the 4 admin roles below or enter your sign-in details.';
    rolePicker.classList.remove('hidden');
    usernameField.classList.remove('hidden');
    passwordField.classList.remove('hidden');
    mfaField.classList.add('hidden');
    resetBtn.classList.add('hidden');
    const current = ADMIN_ROLES.find((r) => r.id === selectedRole) || ADMIN_ROLES[0];
    submitBtn.textContent = `Sign in as ${current.name}`;
    errorEl.textContent = '';
  };
  resetBtn.addEventListener('click', reset);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorEl.textContent = '';
    submitBtn.disabled = true;
    try {
      if (mfaToken) {
        submitBtn.textContent = 'Checking code…';
        const data = await api.post('/v1/auth/mfa/verify', { mfaToken, code: mfaCode.value.trim() }, { auth: false });
        setAccessToken(data.accessToken);
        onAuthenticated(data.user);
        return;
      }
      submitBtn.textContent = 'Signing in…';
      const data = await api.login({ username: username.value.trim(), password: password.value });
      if (data?.mfaRequired && data?.mfaToken) {
        mfaToken = data.mfaToken;
        title.textContent = 'Extra Verification';
        subtitle.textContent = 'Enter the 6-digit code from your authenticator app or a backup code.';
        rolePicker.classList.add('hidden');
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
      const current = ADMIN_ROLES.find((r) => r.id === selectedRole);
      submitBtn.textContent = mfaToken ? 'Verify & sign in' : `Sign in as ${current ? current.name : 'Admin'}`;
    }
  });

  const hierarchyPreview = h(
    'div',
    { class: 'auth-nest', 'aria-label': 'Admin access levels from highest to lowest' },
    h(
      'div',
      { class: 'auth-nest-head' },
      h('span', { text: 'Master Admin' }),
      h('span', { class: 'auth-nest-badge', text: 'Level 1 · Highest' }),
    ),
    h('div', { class: 'auth-nest-desc', text: 'Everything below + approves private chat reviews & manages admin team roles.' }),
    h(
      'div',
      { class: 'auth-nest-super' },
      h(
        'div',
        { class: 'auth-nest-head' },
        h('span', { text: 'Super Admin' }),
        h('span', { class: 'auth-nest-badge', text: 'Level 2' }),
      ),
      h('div', { class: 'auth-nest-desc', text: 'Everything below + adds, edits, pauses platforms, accounts, chats & handles reports.' }),
      h(
        'div',
        { class: 'auth-nest-compliance' },
        h(
          'div',
          { class: 'auth-nest-head' },
          h('span', { text: 'Compliance Officer' }),
          h('span', { class: 'auth-nest-badge', text: 'Level 3' }),
        ),
        h('div', { class: 'auth-nest-desc', text: 'Everything below + views safety reports, activity history & checks message integrity.' }),
        h(
          'div',
          { class: 'auth-nest-support' },
          h(
            'div',
            { class: 'auth-nest-head' },
            h('span', { text: 'Platform Support' }),
            h('span', { class: 'auth-nest-badge', text: 'Level 4 · View Only' }),
          ),
          h('div', { class: 'auth-nest-desc', text: 'Sees overview totals, Instant Chat Platforms & people list (no message text).' }),
        ),
      ),
    ),
  );

  const el = h(
    'div',
    { class: 'admin-auth' },
    h(
      'section',
      { class: 'admin-auth-brand' },
      h('div', { class: 'admin-auth-logo' }, h('span', { class: 'admin-auth-mark', html: icon('shield') }), 'Speedy Admin'),
      h(
        'div',
        { class: 'admin-auth-intro' },
        h('h1', { text: 'Manage all Instant Chat Platforms in one place.' }),
        h('p', { text: 'Each admin level fits inside the one above it—so everyone sees only the tools built for their job, with private chats protected by default.' }),
      ),
      hierarchyPreview,
      h('div', { class: 'admin-auth-foot', text: 'Restricted to authorized Speedy Admin staff only.' }),
    ),
    h(
      'section',
      { class: 'admin-auth-panel' },
      h(
        'div',
        { class: 'admin-auth-card' },
        h('div', {}, title, subtitle),
        rolePicker,
        form,
        h('div', { class: 'auth-switch' }, resetBtn),
      ),
    ),
  );

  return { el, focus: () => submitBtn.focus() };
}
