/** Isolated Platform Admin Console entrypoint — zero provider portal or end-user chat code. */
import { h } from '/shared/js/dom.js';
import { api, refreshSession, setAccessToken } from '/shared/js/api.js';
import { securityModal } from '/shared/js/ui/modals.js';
import { toast } from '/shared/js/ui/toast.js';
import * as theme from '/shared/js/theme.js';
import { createAdminAuthView } from './auth.js';
import { createAdminConsole } from './admin.js';

const ALLOWED_ROLES = new Set(['master_admin', 'super_admin', 'compliance_officer', 'platform_support', 'admin']);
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
  const view = createAdminAuthView({
    onAuthenticated: (user) => startAdmin(user),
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
        h('h2', { text: 'Admin access required' }),
        h('p', { text: `You are signed in as ${user.globalHandle || user.username}. Only Master Admin, Super Admin, Compliance Officer, or Platform Support accounts can open this area.` }),
        h('button', { type: 'button', class: 'btn btn-primary btn-block', text: 'Sign out', onclick: logout }),
      ),
    ),
  );
}

function startAdmin(user) {
  if (!ALLOWED_ROLES.has(user?.role)) return showDenied(user);
  const consoleView = createAdminConsole({
    user,
    onOpenSecurity: () => securityModal(),
    onToggleTheme: cycleTheme,
    themeLabel: theme.label,
    onLogout: logout,
  });
  root.replaceChildren(consoleView.el);
}

async function boot() {
  theme.apply();
  root.replaceChildren(h('div', { class: 'gate-wrap' }, h('p', { class: 'muted', text: 'Loading Platform Admin…' })));
  if (!document.cookie.includes('speedy_csrf')) return showAuth();
  try {
    const data = await refreshSession();
    setAccessToken(data.accessToken);
    startAdmin(data.user);
  } catch {
    showAuth();
  }
}

boot();
