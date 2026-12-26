/** Isolated Developer Portal entrypoint — strictly provider-scoped, zero admin or chat code. */
import { h } from '/shared/js/dom.js';
import { api, refreshSession, setAccessToken } from '/shared/js/api.js';
import { securityModal } from '/shared/js/ui/modals.js';
import { toast } from '/shared/js/ui/toast.js';
import * as theme from '/shared/js/theme.js';
import { createPortalAuthView } from './auth.js';
import { createDeveloperPortal } from './portal.js';

const root = document.getElementById('root');

function cycleTheme() {
  toast(`Theme: ${theme.cycle()}`);
}

async function logout() {
  try {
    await api.logout();
  } catch {
    /* ignore */
  }
  setAccessToken(null);
  showAuth();
}

function showAuth() {
  const view = createPortalAuthView({
    onAuthenticated: (user) => startPortal(user),
  });
  root.replaceChildren(view.el);
  view.focus();
}

function showDenied(user) {
  root.replaceChildren(
    h(
      'div',
      { class: 'gate-wrap' },
      h(
        'div',
        { class: 'gate-card' },
        h('h2', { text: 'Provider access required' }),
        h('p', { text: `Signed in as ${user.globalHandle || user.username}, which is not assigned to any provider team workspace.` }),
        h('button', { type: 'button', class: 'btn btn-primary btn-block', text: 'Sign out', onclick: logout }),
      ),
    ),
  );
}

async function startPortal(user) {
  root.replaceChildren(h('div', { class: 'gate-wrap' }, h('p', { class: 'muted', text: 'Loading provider workspace…' })));
  try {
    const res = await api.get('/v1/portal/my-providers');
    const myProviders = res.providers || [];
    if (!myProviders.length) return showDenied(user);
    const portal = createDeveloperPortal({
      user,
      myProviders,
      onOpenSecurity: () => securityModal(),
      onToggleTheme: cycleTheme,
      themeLabel: theme.label,
      onLogout: logout,
    });
    root.replaceChildren(portal.el);
  } catch {
    showAuth();
  }
}

async function boot() {
  theme.apply();
  root.replaceChildren(h('div', { class: 'gate-wrap' }, h('p', { class: 'muted', text: 'Loading Developer Portal…' })));
  if (!document.cookie.includes('speedy_csrf')) return showAuth();
  try {
    const data = await refreshSession();
    setAccessToken(data.accessToken);
    await startPortal(data.user);
  } catch {
    showAuth();
  }
}

boot();
