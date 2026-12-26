/**
 * Platform Admin Console (Layer 1 RBAC: master_admin, super_admin, compliance_officer, platform_support).
 * Fixed operational dashboard — never per-provider branded. Strict CSP & dual-control enforced.
 */
import { h, icon } from '../dom.js';
import { api, getAccessToken } from '../api.js';
import { confirmDialog, openModal } from './modals.js';
import { toast, toastError } from './toast.js';
import {
  copyText,
  downloadBlob,
  downloadCsv,
  downloadJson,
  emptyState,
  fmtDate,
  fmtNum,
  fmtShortId,
  kpiCard,
  pill,
  secretBanner,
} from './console-utils.js';

const PLATFORM_ROLE_LABELS = {
  master_admin: 'Master Admin',
  super_admin: 'Super Admin',
  compliance_officer: 'Compliance Officer',
  platform_support: 'Platform Support',
  admin: 'Super Admin',
};

const ALL_PLATFORM_ROLES = ['user', 'platform_support', 'compliance_officer', 'super_admin', 'master_admin'];

const FEATURE_KEYS = ['groups', 'channels', 'reactions', 'attachments', 'calls', 'bots', 'crossProvider'];

export function createAdminConsole({ state, onBackToChat, onOpenPortal, onOpenSecurity, onToggleTheme, themeLabel }) {
  const rawRole = state.user?.role || 'user';
  const role = rawRole === 'admin' ? 'super_admin' : rawRole;
  const isMaster = role === 'master_admin';
  const isSuper = role === 'super_admin' || isMaster;
  const isCompliance = role === 'compliance_officer';
  const canModerate = isSuper;
  const canSeeModeration = isSuper || isCompliance;
  const canSeeCustody = isSuper || isCompliance;
  const canSeeAudit = isSuper || isCompliance;
  const canManageProviders = isSuper;
  const canRequestCustody = role === 'super_admin' || isCompliance;
  const canExportCustody = role === 'super_admin' || isCompliance;

  const tabs = [
    { id: 'overview', label: 'Overview', icon: 'activity', show: true },
    { id: 'providers', label: 'Providers', icon: 'globe', show: true },
    { id: 'users', label: 'Users & Chats', icon: 'users', show: true },
    { id: 'moderation', label: 'Moderation', icon: 'flag', show: canSeeModeration },
    { id: 'custody', label: 'Chain of Custody', icon: 'shield', show: canSeeCustody },
    { id: 'audit', label: 'Audit Log', icon: 'layers', show: canSeeAudit },
  ].filter((t) => t.show);

  let activeTab = 'overview';
  let providersCache = [];
  let healthData = null;

  const titleEl = h('h2', { text: 'Overview' });
  const healthEl = h('span', { class: 'status-pill pill-neutral', text: 'Checking health…' });
  const contentEl = h('div', { class: 'ws-content' });
  const navButtons = new Map();

  const navEl = h(
    'nav',
    { class: 'ws-nav', 'aria-label': 'Platform admin navigation' },
    ...tabs.map((tab) => {
      const btn = h(
        'button',
        {
          type: 'button',
          class: 'ws-nav-item',
          'aria-current': String(tab.id === activeTab),
          onclick: () => switchTab(tab.id),
        },
        h('span', { class: 'icon-slot', html: icon(tab.icon) }),
        tab.label,
      );
      navButtons.set(tab.id, btn);
      return btn;
    }),
  );

  const themeBtn = h('button', {
    type: 'button',
    class: 'btn btn-sm btn-ghost',
    text: `Theme: ${themeLabel ? themeLabel() : 'System'}`,
    onclick: () => {
      onToggleTheme?.();
      themeBtn.textContent = `Theme: ${themeLabel ? themeLabel() : 'System'}`;
    },
  });

  const el = h(
    'div',
    { class: 'workspace' },
    h(
      'aside',
      { class: 'ws-sidebar' },
      h(
        'div',
        { class: 'ws-brand' },
        h('span', { class: 'ws-brand-mark', html: icon('shield') }),
        h(
          'div',
          {},
          h('div', { class: 'ws-brand-title', text: 'Platform Admin' }),
          h('div', { class: 'ws-brand-sub', text: 'Speedy Core Control Plane' }),
        ),
      ),
      navEl,
      h(
        'div',
        { class: 'ws-sidebar-foot' },
        state.myProviders?.length
          ? h('button', { type: 'button', class: 'btn btn-sm', onclick: onOpenPortal }, 'Developer Portal')
          : null,
        h('button', { type: 'button', class: 'btn btn-sm', onclick: onOpenSecurity }, 'My Security'),
        themeBtn,
        h('button', { type: 'button', class: 'btn btn-sm btn-primary', onclick: onBackToChat }, 'Back to Chat'),
      ),
    ),
    h(
      'main',
      { class: 'ws-main' },
      h(
        'header',
        { class: 'ws-header' },
        titleEl,
        h(
          'div',
          { class: 'ws-header-meta' },
          healthEl,
          pill(PLATFORM_ROLE_LABELS[role] || role, isMaster ? 'warning' : 'brand'),
          h('span', { class: 'small muted', text: state.user?.globalHandle || `@${state.user?.username || ''}` }),
        ),
      ),
      contentEl,
    ),
  );

  async function refreshHealth() {
    try {
      const res = await fetch('/healthz', { credentials: 'same-origin' });
      const data = await res.json();
      healthData = data;
      const ok = res.ok && data.status === 'ok';
      healthEl.className = `status-pill ${ok ? 'pill-success' : 'pill-danger'}`;
      healthEl.textContent = ok
        ? `Healthy · ${data.db} · ${data.storage}${data.redis ? ' · redis' : ''} · up ${data.uptime}s`
        : 'Degraded';
    } catch {
      healthEl.className = 'status-pill pill-danger';
      healthEl.textContent = 'Health unreachable';
    }
  }

  async function ensureProviders() {
    try {
      const data = await api.get('/v1/admin/providers');
      providersCache = data.providers || [];
    } catch {
      providersCache = [];
    }
    return providersCache;
  }

  function switchTab(id) {
    activeTab = id;
    const meta = tabs.find((t) => t.id === id);
    titleEl.textContent = meta?.label || id;
    for (const [key, btn] of navButtons.entries()) {
      btn.setAttribute('aria-current', String(key === id));
    }
    renderTab();
  }

  async function renderTab() {
    contentEl.replaceChildren(emptyState('Loading…'));
    try {
      if (activeTab === 'overview') await renderOverview();
      else if (activeTab === 'providers') await renderProviders();
      else if (activeTab === 'users') await renderUsersAndChats();
      else if (activeTab === 'moderation') await renderModeration();
      else if (activeTab === 'custody') await renderCustody();
      else if (activeTab === 'audit') await renderAuditLog();
    } catch (err) {
      contentEl.replaceChildren(h('div', { class: 'ws-card' }, h('p', { class: 'muted', text: err.message || 'Failed to load section' })));
    }
  }

  /* ------------------------------- 1. Overview ------------------------------- */
  async function renderOverview() {
    let windowDays = 30;
    const kpiWrap = h('div', { class: 'kpi-grid' });
    const usageBody = h('div');
    const daysSelect = h(
      'select',
      { class: 'select-input compact', 'aria-label': 'Usage window' },
      h('option', { value: '7', text: 'Last 7 days' }),
      h('option', { value: '30', text: 'Last 30 days', selected: true }),
      h('option', { value: '90', text: 'Last 90 days' }),
    );
    let lastRows = [];

    const loadUsage = async () => {
      try {
        const usage = await api.get(`/v1/admin/usage?days=${windowDays}`);
        lastRows = usage.providers || [];
        if (!lastRows.length) {
          usageBody.replaceChildren(emptyState('No provider usage recorded yet.'));
          return;
        }
        const maxMsgs = Math.max(1, ...lastRows.map((p) => Number(p.messagesSent || 0)));
        usageBody.replaceChildren(
          h(
            'div',
            { class: 'ws-table-wrap' },
            h(
              'table',
              { class: 'ws-table' },
              h(
                'thead',
                {},
                h(
                  'tr',
                  {},
                  h('th', { text: 'Provider' }),
                  h('th', { text: 'Plan' }),
                  h('th', { text: 'Messages' }),
                  h('th', { text: 'Cross-App' }),
                  h('th', { text: 'Webhooks' }),
                  h('th', { text: 'Storage (bytes)' }),
                  h('th', { text: 'Volume' }),
                ),
              ),
              h(
                'tbody',
                {},
                ...lastRows.map((p) =>
                  h(
                    'tr',
                    {},
                    h('td', {}, h('strong', { text: p.name }), h('div', { class: 'small muted', text: p.slug })),
                    h('td', {}, pill(p.planTier || 'standard', 'brand')),
                    h('td', { text: fmtNum(p.messagesSent) }),
                    h('td', { text: fmtNum(p.crossAppMessages) }),
                    h('td', { text: fmtNum(p.webhookDeliveries) }),
                    h('td', { text: fmtNum(p.storageBytes) }),
                    h('td', {}, h('progress', { class: 'usage-progress', value: String(p.messagesSent || 0), max: String(maxMsgs) })),
                  ),
                ),
              ),
            ),
          ),
        );
      } catch (err) {
        usageBody.replaceChildren(emptyState(err.message));
      }
    };

    const [overview] = await Promise.all([api.get('/v1/admin/overview'), refreshHealth()]);
    kpiWrap.replaceChildren(
      kpiCard('Providers', fmtNum(overview.providers), 'Registered client apps'),
      kpiCard('Users', fmtNum(overview.users), 'Across all providers'),
      kpiCard('Chats', fmtNum(overview.chats), 'Direct, groups & channels'),
      kpiCard('Messages', fmtNum(overview.messages), 'Active hash-chained'),
      kpiCard('Live Sockets', fmtNum(overview.liveConnections), 'Connected right now'),
      kpiCard('Open Reports', fmtNum(overview.openReports), `${fmtNum(overview.resolvedReports)} resolved`),
      kpiCard('Legal Requests', fmtNum(overview.pendingLegalRequests), 'Awaiting master_admin'),
    );

    daysSelect.addEventListener('change', () => {
      windowDays = Number(daysSelect.value) || 30;
      loadUsage();
    });

    const usageCard = h(
      'section',
      { class: 'ws-card' },
      h(
        'div',
        { class: 'ws-card-head' },
        h('h3', { text: 'Cross-Provider Usage Leaderboard' }),
        h(
          'div',
          { class: 'ws-card-actions' },
          daysSelect,
          h('button', {
            type: 'button',
            class: 'btn btn-sm',
            text: 'Export CSV',
            onclick: () => downloadCsv(
              lastRows,
              [
                { label: 'Slug', key: 'slug' },
                { label: 'Name', key: 'name' },
                { label: 'Plan', key: 'planTier' },
                { label: 'Messages', key: 'messagesSent' },
                { label: 'CrossAppMessages', key: 'crossAppMessages' },
                { label: 'WebhookDeliveries', key: 'webhookDeliveries' },
                { label: 'StorageBytes', key: 'storageBytes' },
              ],
              `speedy-platform-usage-${windowDays}d.csv`,
            ),
          }),
          h('button', {
            type: 'button',
            class: 'btn btn-sm',
            text: 'Export JSON',
            onclick: () => downloadJson({ windowDays, exportedAt: new Date().toISOString(), providers: lastRows }, `speedy-platform-usage-${windowDays}d.json`),
          }),
        ),
      ),
      role === 'compliance_officer'
        ? h('div', { class: 'ws-note', text: 'Usage billing metrics are restricted to platform_support, super_admin, and master_admin.' })
        : usageBody,
    );

    contentEl.replaceChildren(
      kpiWrap,
      healthData
        ? h(
            'div',
            { class: 'ws-note' },
            `Core rail running v${healthData.version} · DB: ${healthData.db} · Storage: ${healthData.storage} · Redis: ${healthData.redis ? 'enabled' : 'single-instance'} · Dual-Control enforces that message plaintext is never displayed here without a master_admin-approved grant.`,
          )
        : null,
      usageCard,
    );
    if (role !== 'compliance_officer') await loadUsage();
  }

  /* ------------------------------ 2. Providers ------------------------------ */
  async function renderProviders() {
    const secretSlot = h('div');
    const tableSlot = h('div');

    const loadTable = async () => {
      const list = await ensureProviders();
      if (!list.length) {
        tableSlot.replaceChildren(emptyState('No providers registered.'));
        return;
      }
      tableSlot.replaceChildren(
        h(
          'div',
          { class: 'ws-table-wrap' },
          h(
            'table',
            { class: 'ws-table' },
            h(
              'thead',
              {},
              h(
                'tr',
                {},
                h('th', { text: 'Provider' }),
                h('th', { text: 'Auth / Plan' }),
                h('th', { text: 'Status' }),
                h('th', { text: 'Cross-App' }),
                h('th', { text: 'Quotas' }),
                h('th', { text: 'Key Prefix' }),
                canManageProviders ? h('th', { text: 'Actions' }) : null,
              ),
            ),
            h(
              'tbody',
              {},
              ...list.map((p) =>
                h(
                  'tr',
                  {},
                  h('td', {}, h('strong', { text: p.name }), h('div', { class: 'small muted', text: `${p.slug} · ${p.domain}` })),
                  h('td', {}, pill(p.authMode, p.authMode === 'byoa' ? 'brand' : 'neutral'), ' ', pill(p.planTier, 'neutral')),
                  h('td', {}, pill(p.status, p.status === 'active' ? 'success' : 'danger')),
                  h('td', {}, pill(p.crossProviderEnabled ? 'Enabled' : 'Disabled', p.crossProviderEnabled ? 'success' : 'warning')),
                  h('td', { class: 'small', text: `${fmtNum(p.rateLimitRpm)} rpm · ${fmtNum(p.maxConnections)} conn · ${Math.round((p.maxUploadBytes || 0) / 1048576)} MB` }),
                  h('td', {}, h('code', { text: p.apiKeyPrefix || '—' })),
                  canManageProviders
                    ? h(
                        'td',
                        {},
                        h(
                          'div',
                          { class: 'ws-row-actions' },
                          h('button', { type: 'button', class: 'btn btn-sm', text: 'Edit', onclick: () => openEditProviderModal(p, loadTable) }),
                          h('button', {
                            type: 'button',
                            class: p.status === 'active' ? 'btn btn-sm btn-danger' : 'btn btn-sm',
                            text: p.status === 'active' ? 'Suspend' : 'Resume',
                            onclick: async () => {
                              const next = p.status === 'active' ? 'suspended' : 'active';
                              const ok = await confirmDialog({
                                title: next === 'suspended' ? 'Suspend provider' : 'Resume provider',
                                message: next === 'suspended'
                                  ? `Suspend "${p.name}"? Non-admin connections for this provider will be blocked.`
                                  : `Re-activate "${p.name}"?`,
                                confirmText: next === 'suspended' ? 'Suspend' : 'Resume',
                                danger: next === 'suspended',
                              });
                              if (!ok) return;
                              try {
                                await api.patch(`/v1/admin/providers/${p.id}`, { status: next });
                                toast(`Provider ${next}`);
                                loadTable();
                              } catch (err) {
                                toastError(err);
                              }
                            },
                          }),
                          h('button', {
                            type: 'button',
                            class: 'btn btn-sm btn-danger',
                            text: 'Kick sockets',
                            onclick: async () => {
                              const ok = await confirmDialog({
                                title: 'Force-disconnect sockets',
                                message: `Disconnect all live Socket.IO connections for "${p.name}" immediately?`,
                                confirmText: 'Disconnect',
                                danger: true,
                              });
                              if (!ok) return;
                              try {
                                const res = await api.post(`/v1/admin/providers/${p.id}/disconnect`, {});
                                toast(`Disconnected ${res.liveConnectionsBefore || 0} live connection(s)`);
                              } catch (err) {
                                toastError(err);
                              }
                            },
                          }),
                        ),
                      )
                    : null,
                ),
              ),
            ),
          ),
        ),
      );
    };

    const openCreateProviderModal = () => {
      const slugIn = h('input', { class: 'input', placeholder: 'acme-chat', required: 'true' });
      const nameIn = h('input', { class: 'input', placeholder: 'Acme Chat App', required: 'true' });
      const domainIn = h('input', { class: 'input', placeholder: 'acme.chat', required: 'true' });
      const authModeIn = h('select', { class: 'select-input' }, h('option', { value: 'hosted', text: 'Hosted Auth (default)' }), h('option', { value: 'byoa', text: 'BYOA (token exchange)' }));
      const planIn = h('select', { class: 'select-input' }, ...['sandbox', 'free', 'standard', 'pro', 'enterprise'].map((t) => h('option', { value: t, text: t, selected: t === 'standard' })));
      const originsIn = h('input', { class: 'input', placeholder: 'https://app.acme.chat, http://localhost:5173' });
      const webhookIn = h('input', { class: 'input', placeholder: 'https://api.acme.chat/webhooks/speedy' });
      const rpmIn = h('input', { class: 'input', type: 'number', value: '600', min: '10' });
      const connIn = h('input', { class: 'input', type: 'number', value: '10000', min: '10' });
      const uploadMbIn = h('input', { class: 'input', type: 'number', value: '10', min: '1', max: '100' });
      const retentionIn = h('input', { class: 'input', type: 'number', placeholder: 'Optional days' });
      const crossIn = h('input', { type: 'checkbox', checked: true });
      const sandboxIn = h('input', { type: 'checkbox' });
      const errEl = h('span', { class: 'field-error' });

      const ref = openModal({
        title: 'Register New Provider',
        wide: true,
        body: h(
          'div',
          { class: 'ws-form-grid' },
          h('label', { class: 'field' }, h('span', { text: 'Slug' }), slugIn),
          h('label', { class: 'field' }, h('span', { text: 'Display Name' }), nameIn),
          h('label', { class: 'field' }, h('span', { text: 'Handle Domain' }), domainIn),
          h('label', { class: 'field' }, h('span', { text: 'Auth Mode' }), authModeIn),
          h('label', { class: 'field' }, h('span', { text: 'Plan Tier' }), planIn),
          h('label', { class: 'field' }, h('span', { text: 'Rate Limit (RPM)' }), rpmIn),
          h('label', { class: 'field' }, h('span', { text: 'Max Connections' }), connIn),
          h('label', { class: 'field' }, h('span', { text: 'Max Upload (MB)' }), uploadMbIn),
          h('label', { class: 'field' }, h('span', { text: 'Retention (days)' }), retentionIn),
          h('label', { class: 'field ws-form-full' }, h('span', { text: 'Allowed CORS Origins (comma-separated)' }), originsIn),
          h('label', { class: 'field ws-form-full' }, h('span', { text: 'Webhook URL (optional)' }), webhookIn),
          h('label', { class: 'toggle-row' }, crossIn, 'Allow cross-provider messaging'),
          h('label', { class: 'toggle-row' }, sandboxIn, 'Sandbox provider'),
          h('div', { class: 'ws-form-full' }, errEl),
        ),
        footer: [
          h('button', { type: 'button', class: 'btn btn-ghost', text: 'Cancel', onclick: () => ref.close() }),
          h('button', {
            type: 'button',
            class: 'btn btn-primary',
            text: 'Create Provider',
            onclick: async () => {
              errEl.textContent = '';
              try {
                const payload = {
                  slug: slugIn.value.trim(),
                  name: nameIn.value.trim(),
                  domain: domainIn.value.trim(),
                  authMode: authModeIn.value,
                  planTier: planIn.value,
                  allowedOrigins: originsIn.value.split(',').map((s) => s.trim()).filter(Boolean),
                  webhookUrl: webhookIn.value.trim() || null,
                  rateLimitRpm: Number(rpmIn.value) || 600,
                  maxConnections: Number(connIn.value) || 10000,
                  maxUploadBytes: (Number(uploadMbIn.value) || 10) * 1024 * 1024,
                  crossProviderEnabled: crossIn.checked,
                  isSandbox: sandboxIn.checked,
                  retentionDays: retentionIn.value ? Number(retentionIn.value) : null,
                };
                const res = await api.post('/v1/admin/providers', payload);
                ref.close();
                secretSlot.replaceChildren(
                  secretBanner({
                    title: `Provider "${res.provider.name}" created — save these secrets now`,
                    note: 'These credentials are shown only once and are stored as hashes server-side.',
                    items: [
                      { label: 'Primary API Key', value: res.apiKey },
                      { label: 'Sandbox Key', value: res.sandboxKey },
                      { label: 'Webhook Secret', value: res.webhookSecret },
                    ],
                  }),
                );
                toast('Provider created');
                loadTable();
              } catch (err) {
                errEl.textContent = err.details?.[0]?.message || err.message;
              }
            },
          }),
        ],
      });
    };

    const openEditProviderModal = (p, onDone) => {
      const nameIn = h('input', { class: 'input', value: p.name });
      const authIn = h('select', { class: 'select-input' }, h('option', { value: 'hosted', text: 'hosted', selected: p.authMode === 'hosted' }), h('option', { value: 'byoa', text: 'byoa', selected: p.authMode === 'byoa' }));
      const planIn = h('select', { class: 'select-input' }, ...['sandbox', 'free', 'standard', 'pro', 'enterprise', 'platform'].map((t) => h('option', { value: t, text: t, selected: p.planTier === t })));
      const rpmIn = h('input', { class: 'input', type: 'number', value: String(p.rateLimitRpm || 600) });
      const connIn = h('input', { class: 'input', type: 'number', value: String(p.maxConnections || 10000) });
      const uploadMbIn = h('input', { class: 'input', type: 'number', value: String(Math.round((p.maxUploadBytes || 10485760) / 1048576)) });
      const maxGrpIn = h('input', { class: 'input', type: 'number', value: String(p.maxGroupMembers || 256) });
      const retentionIn = h('input', { class: 'input', type: 'number', value: p.retentionDays ? String(p.retentionDays) : '' });
      const crossIn = h('input', { type: 'checkbox', checked: Boolean(p.crossProviderEnabled) });
      const flagInputs = {};
      for (const k of FEATURE_KEYS) {
        flagInputs[k] = h('input', { type: 'checkbox', checked: p.featureFlags?.[k] !== false });
      }
      const errEl = h('span', { class: 'field-error' });

      const ref = openModal({
        title: `Edit ${p.name}`,
        wide: true,
        body: h(
          'div',
          { class: 'ws-form-grid' },
          h('label', { class: 'field' }, h('span', { text: 'Display Name' }), nameIn),
          h('label', { class: 'field' }, h('span', { text: 'Auth Mode' }), authIn),
          h('label', { class: 'field' }, h('span', { text: 'Plan Tier' }), planIn),
          h('label', { class: 'field' }, h('span', { text: 'Rate Limit (RPM)' }), rpmIn),
          h('label', { class: 'field' }, h('span', { text: 'Max Connections' }), connIn),
          h('label', { class: 'field' }, h('span', { text: 'Max Upload (MB)' }), uploadMbIn),
          h('label', { class: 'field' }, h('span', { text: 'Max Group Members' }), maxGrpIn),
          h('label', { class: 'field' }, h('span', { text: 'Retention (days)' }), retentionIn),
          h('div', { class: 'ws-form-full' }, h('label', { class: 'toggle-row' }, crossIn, 'Cross-provider messaging enabled')),
          h(
            'div',
            { class: 'ws-form-full' },
            h('div', { class: 'small muted', text: 'Feature flags' }),
            h('div', { class: 'toggle-grid' }, ...FEATURE_KEYS.map((k) => h('label', { class: 'toggle-row' }, flagInputs[k], k))),
          ),
          h('div', { class: 'ws-form-full' }, errEl),
        ),
        footer: [
          h('button', { type: 'button', class: 'btn btn-ghost', text: 'Cancel', onclick: () => ref.close() }),
          h('button', {
            type: 'button',
            class: 'btn btn-primary',
            text: 'Save Changes',
            onclick: async () => {
              errEl.textContent = '';
              try {
                const featureFlags = {};
                for (const k of FEATURE_KEYS) featureFlags[k] = flagInputs[k].checked;
                await api.patch(`/v1/admin/providers/${p.id}`, {
                  name: nameIn.value.trim(),
                  authMode: authIn.value,
                  planTier: planIn.value,
                  rateLimitRpm: Number(rpmIn.value),
                  maxConnections: Number(connIn.value),
                  maxUploadBytes: Number(uploadMbIn.value) * 1024 * 1024,
                  maxGroupMembers: Number(maxGrpIn.value),
                  retentionDays: retentionIn.value ? Number(retentionIn.value) : null,
                  crossProviderEnabled: crossIn.checked,
                  featureFlags,
                });
                toast('Provider updated');
                ref.close();
                onDone();
              } catch (err) {
                errEl.textContent = err.details?.[0]?.message || err.message;
              }
            },
          }),
        ],
      });
    };

    contentEl.replaceChildren(
      secretSlot,
      h(
        'section',
        { class: 'ws-card' },
        h(
          'div',
          { class: 'ws-card-head' },
          h('h3', { text: 'Registered Client Providers' }),
          h(
            'div',
            { class: 'ws-card-actions' },
            h('button', { type: 'button', class: 'btn btn-sm', text: 'Refresh', onclick: loadTable }),
            canManageProviders ? h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: '+ New Provider', onclick: openCreateProviderModal }) : null,
          ),
        ),
        tableSlot,
      ),
    );
    await loadTable();
  }

  /* ---------------------------- 3. Users & Chats ---------------------------- */
  async function renderUsersAndChats() {
    const providers = await ensureProviders();
    const userSearch = h('input', { class: 'input', placeholder: 'Search handle, name, email…' });
    const userProvSel = h(
      'select',
      { class: 'select-input compact' },
      h('option', { value: '', text: 'All providers' }),
      ...providers.map((p) => h('option', { value: p.id, text: `${p.name} (${p.domain})` })),
    );
    const usersTableSlot = h('div');

    const chatSearch = h('input', { class: 'input', placeholder: 'Search chat title or UUID…' });
    const chatProvSel = h(
      'select',
      { class: 'select-input compact' },
      h('option', { value: '', text: 'All providers' }),
      ...providers.map((p) => h('option', { value: p.id, text: p.domain })),
    );
    const chatCrossChk = h('input', { type: 'checkbox' });
    const chatsTableSlot = h('div');

    const loadUsers = async () => {
      if (role === 'compliance_officer') {
        usersTableSlot.replaceChildren(h('div', { class: 'ws-note', text: 'Global user directory requires platform_support, super_admin, or master_admin.' }));
        return;
      }
      const params = new URLSearchParams();
      if (userSearch.value.trim()) params.set('q', userSearch.value.trim());
      if (userProvSel.value) params.set('providerId', userProvSel.value);
      const data = await api.get(`/v1/admin/users?${params.toString()}`);
      const users = data.users || [];
      if (!users.length) {
        usersTableSlot.replaceChildren(emptyState('No users matched.'));
        return;
      }
      usersTableSlot.replaceChildren(
        h(
          'div',
          { class: 'ws-table-wrap' },
          h(
            'table',
            { class: 'ws-table' },
            h(
              'thead',
              {},
              h('tr', {}, h('th', { text: 'User' }), h('th', { text: 'Provider' }), h('th', { text: 'Role' }), h('th', { text: 'Status' }), h('th', { text: 'Last Seen' }), canModerate ? h('th', { text: 'Actions' }) : null),
            ),
            h(
              'tbody',
              {},
              ...users.map((u) =>
                h(
                  'tr',
                  {},
                  h('td', {}, h('strong', { text: u.displayName }), h('div', { class: 'small muted', text: u.globalHandle || `@${u.username}` })),
                  h('td', { class: 'small', text: providers.find((p) => p.id === u.providerId)?.domain || fmtShortId(u.providerId) }),
                  h('td', {}, pill(u.role, u.role === 'master_admin' ? 'warning' : u.role !== 'user' ? 'brand' : 'neutral')),
                  h('td', {}, pill(u.disabled ? 'Disabled' : 'Active', u.disabled ? 'danger' : 'success')),
                  h('td', { class: 'small', text: fmtDate(u.lastSeenAt) }),
                  canModerate
                    ? h(
                        'td',
                        {},
                        h(
                          'div',
                          { class: 'ws-row-actions' },
                          h('button', {
                            type: 'button',
                            class: u.disabled ? 'btn btn-sm' : 'btn btn-sm btn-danger',
                            text: u.disabled ? 'Enable' : 'Disable',
                            onclick: async () => {
                              try {
                                await api.post(`/v1/admin/users/${u.id}/disable`, { disabled: !u.disabled });
                                toast(u.disabled ? 'User enabled' : 'User disabled');
                                loadUsers();
                              } catch (err) {
                                toastError(err);
                              }
                            },
                          }),
                          h('button', {
                            type: 'button',
                            class: 'btn btn-sm',
                            text: 'Kick',
                            onclick: async () => {
                              try {
                                await api.post(`/v1/admin/users/${u.id}/disconnect`, {});
                                toast('User sessions revoked & disconnected');
                              } catch (err) {
                                toastError(err);
                              }
                            },
                          }),
                          isMaster
                            ? h('button', {
                                type: 'button',
                                class: 'btn btn-sm',
                                text: 'Role',
                                onclick: () => {
                                  const sel = h(
                                    'select',
                                    { class: 'select-input' },
                                    ...ALL_PLATFORM_ROLES.map((r) => h('option', { value: r, text: r, selected: r === u.role })),
                                  );
                                  const rModal = openModal({
                                    title: `Assign role — ${u.globalHandle || u.username}`,
                                    body: [
                                      h('p', { class: 'small muted', text: 'Only master_admin can change Layer-1 platform roles.' }),
                                      h('label', { class: 'field' }, h('span', { text: 'Platform role' }), sel),
                                    ],
                                    footer: [
                                      h('button', { type: 'button', class: 'btn btn-ghost', text: 'Cancel', onclick: () => rModal.close() }),
                                      h('button', {
                                        type: 'button',
                                        class: 'btn btn-primary',
                                        text: 'Update Role',
                                        onclick: async () => {
                                          try {
                                            await api.patch(`/v1/admin/users/${u.id}/role`, { role: sel.value });
                                            toast('Platform role updated');
                                            rModal.close();
                                            loadUsers();
                                          } catch (err) {
                                            toastError(err);
                                          }
                                        },
                                      }),
                                    ],
                                  });
                                },
                              })
                            : null,
                        ),
                      )
                    : null,
                ),
              ),
            ),
          ),
        ),
      );
    };

    const loadChats = async () => {
      const params = new URLSearchParams();
      if (chatSearch.value.trim()) params.set('q', chatSearch.value.trim());
      if (chatProvSel.value) params.set('providerId', chatProvSel.value);
      if (chatCrossChk.checked) params.set('crossProvider', 'true');
      const data = await api.get(`/v1/admin/chats?${params.toString()}`);
      const chats = data.chats || [];
      if (!chats.length) {
        chatsTableSlot.replaceChildren(emptyState('No conversations matched.'));
        return;
      }
      chatsTableSlot.replaceChildren(
        h(
          'div',
          { class: 'ws-table-wrap' },
          h(
            'table',
            { class: 'ws-table' },
            h(
              'thead',
              {},
              h('tr', {}, h('th', { text: 'Chat (metadata only)' }), h('th', { text: 'Type / Consent' }), h('th', { text: 'Providers' }), h('th', { text: 'Seq / Members' }), h('th', { text: 'Status' }), h('th', { text: 'Actions' })),
            ),
            h(
              'tbody',
              {},
              ...chats.map((c) =>
                h(
                  'tr',
                  {},
                  h('td', {}, h('strong', { text: c.title || 'Direct Conversation' }), h('div', { class: 'small muted' }, h('code', { text: c.id }))),
                  h('td', {}, pill(c.type, 'neutral'), c.isCrossProvider ? ' ' : '', c.isCrossProvider ? pill('cross-app', 'brand') : null, ' ', pill(c.consentStatus, c.consentStatus === 'pending' ? 'warning' : 'success')),
                  h('td', { class: 'small', text: (c.providers || []).map((p) => p.domain || p.name).join(', ') || '—' }),
                  h('td', { class: 'small', text: `seq ${fmtNum(c.seq)} · ${fmtNum(c.memberCount)} members` }),
                  h('td', {}, pill(c.frozen ? 'Frozen' : 'Active', c.frozen ? 'danger' : 'success')),
                  h(
                    'td',
                    {},
                    h(
                      'div',
                      { class: 'ws-row-actions' },
                      h('button', { type: 'button', class: 'btn btn-sm', text: 'Copy ID', onclick: () => copyText(c.id, 'Chat ID copied') }),
                      canModerate
                        ? h('button', {
                            type: 'button',
                            class: c.frozen ? 'btn btn-sm' : 'btn btn-sm btn-danger',
                            text: c.frozen ? 'Unfreeze' : 'Freeze',
                            onclick: async () => {
                              try {
                                await api.post(`/v1/admin/chats/${c.id}/freeze`, { frozen: !c.frozen });
                                toast(c.frozen ? 'Chat unfrozen' : 'Chat frozen');
                                loadChats();
                              } catch (err) {
                                toastError(err);
                              }
                            },
                          })
                        : null,
                      canSeeCustody
                        ? h('button', {
                            type: 'button',
                            class: 'btn btn-sm',
                            text: 'Verify',
                            onclick: async () => {
                              try {
                                const report = await api.get(`/v1/custody/verify/${c.id}`);
                                openModal({
                                  title: `Hash-chain report (${report.intact ? 'INTACT' : 'ISSUES'})`,
                                  wide: true,
                                  body: h('div', { class: 'ws-result-box', text: JSON.stringify(report, null, 2) }),
                                });
                              } catch (err) {
                                toastError(err);
                              }
                            },
                          })
                        : null,
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    };

    contentEl.replaceChildren(
      h(
        'section',
        { class: 'ws-card' },
        h(
          'div',
          { class: 'ws-card-head' },
          h('h3', { text: 'Global Users Directory' }),
          h(
            'div',
            { class: 'ws-card-actions' },
            userSearch,
            userProvSel,
            h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Filter', onclick: loadUsers }),
          ),
        ),
        usersTableSlot,
      ),
      h(
        'section',
        { class: 'ws-card' },
        h(
          'div',
          { class: 'ws-card-head' },
          h('h3', { text: 'Global Chats Directory (Metadata Only — No Plaintext)' }),
          h(
            'div',
            { class: 'ws-card-actions' },
            chatSearch,
            chatProvSel,
            h('label', { class: 'toggle-row' }, chatCrossChk, 'Cross-app only'),
            h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Filter', onclick: loadChats }),
          ),
        ),
        chatsTableSlot,
      ),
    );
    await Promise.all([loadUsers(), loadChats()]);
  }

  /* ----------------------------- 4. Moderation ----------------------------- */
  async function renderModeration() {
    const providers = await ensureProviders();
    const statusSel = h('select', { class: 'select-input compact' }, ...['open', 'resolved', 'dismissed', 'all'].map((s) => h('option', { value: s, text: s, selected: s === 'open' })));
    const provSel = h(
      'select',
      { class: 'select-input compact' },
      h('option', { value: '', text: 'All providers' }),
      ...providers.map((p) => h('option', { value: p.id, text: p.domain })),
    );
    const crossChk = h('input', { type: 'checkbox' });
    const listSlot = h('div');

    const load = async () => {
      const params = new URLSearchParams({ status: statusSel.value });
      if (provSel.value) params.set('providerId', provSel.value);
      const data = await api.get(`/v1/admin/reports?${params.toString()}`);
      let reports = data.reports || [];
      if (crossChk.checked) reports = reports.filter((r) => r.crossProvider);
      if (!reports.length) {
        listSlot.replaceChildren(emptyState('No reports found for this filter.'));
        return;
      }
      listSlot.replaceChildren(
        ...reports.map((r) =>
          h(
            'div',
            { class: 'report-card' },
            h(
              'div',
              { class: 'report-head' },
              pill(r.reason, 'warning'),
              pill(r.status, r.status === 'open' ? 'danger' : 'success'),
              r.crossProvider ? pill('cross-provider', 'brand') : null,
              h('span', { class: 'small muted', text: `${r.reporter || 'unknown'} · ${fmtDate(r.createdAt)}` }),
            ),
            h('p', { class: 'report-body', text: r.messagePreview || '(no text preview)' }),
            r.details ? h('p', { class: 'small muted', text: r.details }) : null,
            r.status === 'open' && canModerate
              ? h(
                  'div',
                  { class: 'report-actions' },
                  h('button', { type: 'button', class: 'btn btn-sm', text: 'Dismiss', onclick: () => resolve(r.id, 'dismiss') }),
                  h('button', { type: 'button', class: 'btn btn-sm', text: 'Remove Message', onclick: () => resolve(r.id, 'remove-message') }),
                  h('button', { type: 'button', class: 'btn btn-sm btn-danger', text: 'Disable Author', onclick: () => resolve(r.id, 'disable-user') }),
                )
              : r.resolution
                ? h('div', { class: 'small muted', text: `Resolution: ${r.resolution}` })
                : null,
          ),
        ),
      );
    };

    const resolve = async (id, action) => {
      try {
        await api.post(`/v1/admin/reports/${id}/resolve`, { action });
        toast('Report resolved');
        load();
      } catch (err) {
        toastError(err);
      }
    };

    contentEl.replaceChildren(
      h(
        'section',
        { class: 'ws-card' },
        h(
          'div',
          { class: 'ws-card-head' },
          h('h3', { text: 'Global Moderation Queue' }),
          h(
            'div',
            { class: 'ws-card-actions' },
            statusSel,
            provSel,
            h('label', { class: 'toggle-row' }, crossChk, 'Cross-app only'),
            h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Apply', onclick: load }),
          ),
        ),
        listSlot,
      ),
    );
    await load();
  }

  /* -------------------------- 5. Chain of Custody -------------------------- */
  async function renderCustody() {
    const verifyChatIn = h('input', { class: 'input', placeholder: 'Chat UUID to verify hash chain' });
    const verifyOut = h('div');

    const reqChatIn = h('input', { class: 'input', placeholder: 'Chat UUID' });
    const reqCaseIn = h('input', { class: 'input', placeholder: 'CASE-2026-001' });
    const reqFromIn = h('input', { class: 'input', type: 'number', placeholder: 'From seq (optional)' });
    const reqToIn = h('input', { class: 'input', type: 'number', placeholder: 'To seq (optional)' });
    const reqDurIn = h('input', { class: 'input', type: 'number', value: '120', min: '15', max: '480' });
    const reqReasonIn = h('textarea', { class: 'textarea', placeholder: 'Legal justification (min 10 characters)' });

    const requestsSlot = h('div');
    const grantsSlot = h('div');
    const exportsSlot = h('div');
    const pubKeySlot = h('div');

    const bundleJsonIn = h('textarea', { class: 'textarea', placeholder: 'Paste exported bundle envelope JSON ({ bundle, signature })' });
    const bundleOut = h('div');

    const loadAll = async () => {
      const [reqs, grants, exps, pubKey] = await Promise.all([
        api.get('/v1/custody/requests?status=all'),
        api.get('/v1/custody/grants'),
        api.get('/v1/custody/exports'),
        api.get('/v1/custody/public-key'),
      ]);

      pubKeySlot.replaceChildren(
        h('div', { class: 'small muted', text: `Key ID: ${pubKey.keyId} · Algorithm: ${pubKey.algorithm}${pubKey.ephemeral ? ' · EPHEMERAL' : ''}` }),
        h('pre', { class: 'code-block', text: pubKey.publicKeyPem }),
      );

      const requestRows = reqs.requests || [];
      requestsSlot.replaceChildren(
        requestRows.length
          ? h(
              'div',
              { class: 'ws-table-wrap' },
              h(
                'table',
                { class: 'ws-table' },
                h('thead', {}, h('tr', {}, h('th', { text: 'Case' }), h('th', { text: 'Chat' }), h('th', { text: 'Requester' }), h('th', { text: 'Duration' }), h('th', { text: 'Status' }), isMaster ? h('th', { text: 'Decision' }) : null)),
                h(
                  'tbody',
                  {},
                  ...requestRows.map((r) =>
                    h(
                      'tr',
                      {},
                      h('td', {}, h('strong', { text: r.caseReference }), h('div', { class: 'small muted', text: r.reason })),
                      h('td', {}, h('code', { text: fmtShortId(r.chatId, 14) })),
                      h('td', { class: 'small', text: r.requesterHandle || fmtShortId(r.requestedBy) }),
                      h('td', { class: 'small', text: `${r.durationMinutes} min` }),
                      h('td', {}, pill(r.status, r.status === 'approved' ? 'success' : r.status === 'pending' ? 'warning' : 'danger')),
                      isMaster
                        ? h(
                            'td',
                            {},
                            r.status === 'pending'
                              ? h(
                                  'div',
                                  { class: 'ws-row-actions' },
                                  h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Approve', onclick: () => openDecisionModal(r, 'approve') }),
                                  h('button', { type: 'button', class: 'btn btn-sm btn-danger', text: 'Deny', onclick: () => openDecisionModal(r, 'deny') }),
                                )
                              : h('span', { class: 'small muted', text: r.deciderHandle || 'decided' }),
                          )
                        : null,
                    ),
                  ),
                ),
              ),
            )
          : emptyState('No legal access requests yet.'),
      );

      const grantRows = grants.grants || [];
      grantsSlot.replaceChildren(
        grantRows.length
          ? h(
              'div',
              { class: 'ws-table-wrap' },
              h(
                'table',
                { class: 'ws-table' },
                h('thead', {}, h('tr', {}, h('th', { text: 'Case' }), h('th', { text: 'Chat' }), h('th', { text: 'Expires' }), h('th', { text: 'Uses' }), h('th', { text: 'Status' }), h('th', { text: 'Actions' }))),
                h(
                  'tbody',
                  {},
                  ...grantRows.map((g) =>
                    h(
                      'tr',
                      {},
                      h('td', {}, h('strong', { text: g.caseReference }), h('div', { class: 'small muted' }, h('code', { text: fmtShortId(g.id, 14) }))),
                      h('td', {}, h('code', { text: fmtShortId(g.chatId, 14) })),
                      h('td', { class: 'small', text: fmtDate(g.expiresAt) }),
                      h('td', { text: fmtNum(g.usesCount) }),
                      h('td', {}, pill(g.active ? 'Active' : g.revokedAt ? 'Revoked' : 'Expired', g.active ? 'success' : 'danger')),
                      h(
                        'td',
                        {},
                        h(
                          'div',
                          { class: 'ws-row-actions' },
                          g.active && canExportCustody && g.granteeId === state.user?.id
                            ? h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Export JSON', onclick: () => runExport(g.id, 'json', g.caseReference) })
                            : null,
                          g.active && canExportCustody && g.granteeId === state.user?.id
                            ? h('button', { type: 'button', class: 'btn btn-sm', text: 'Export HTML', onclick: () => runExport(g.id, 'html', g.caseReference) })
                            : null,
                          g.active && isMaster
                            ? h('button', {
                                type: 'button',
                                class: 'btn btn-sm btn-danger',
                                text: 'Revoke',
                                onclick: async () => {
                                  try {
                                    await api.post(`/v1/custody/grants/${g.id}/revoke`, {});
                                    toast('Grant revoked');
                                    loadAll();
                                  } catch (err) {
                                    toastError(err);
                                  }
                                },
                              })
                            : null,
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            )
          : emptyState('No decryption grants issued yet.'),
      );

      const exportRows = exps.exports || [];
      exportsSlot.replaceChildren(
        exportRows.length
          ? h(
              'div',
              { class: 'ws-table-wrap' },
              h(
                'table',
                { class: 'ws-table' },
                h('thead', {}, h('tr', {}, h('th', { text: 'Case' }), h('th', { text: 'Messages' }), h('th', { text: 'SHA-256' }), h('th', { text: 'WORM Key' }), h('th', { text: 'Created' }))),
                h(
                  'tbody',
                  {},
                  ...exportRows.map((e) =>
                    h(
                      'tr',
                      {},
                      h('td', {}, h('strong', { text: e.caseReference })),
                      h('td', { text: fmtNum(e.messageCount) }),
                      h('td', {}, h('code', { text: fmtShortId(e.bundleSha256, 18) })),
                      h('td', {}, h('code', { text: e.wormStorageKey || '—' })),
                      h('td', { class: 'small', text: fmtDate(e.createdAt) }),
                    ),
                  ),
                ),
              ),
            )
          : emptyState('No evidence bundles exported yet.'),
      );
    };

    const openDecisionModal = (reqRow, decision) => {
      const noteIn = h('input', { class: 'input', placeholder: 'Optional approval/denial note' });
      const totpIn = h('input', { class: 'input', placeholder: '6-digit TOTP code (required if MFA enabled)', inputmode: 'numeric', maxlength: '16' });
      const errEl = h('span', { class: 'field-error' });
      const dModal = openModal({
        title: `${decision === 'approve' ? 'Approve' : 'Deny'} request — ${reqRow.caseReference}`,
        body: [
          h('p', { class: 'small muted', text: `Chat: ${reqRow.chatId} · Duration: ${reqRow.durationMinutes} min` }),
          decision === 'approve' ? h('label', { class: 'field' }, h('span', { text: 'Master Admin TOTP / Backup Code' }), totpIn) : null,
          h('label', { class: 'field' }, h('span', { text: 'Decision note' }), noteIn),
          errEl,
        ],
        footer: [
          h('button', { type: 'button', class: 'btn btn-ghost', text: 'Cancel', onclick: () => dModal.close() }),
          h('button', {
            type: 'button',
            class: `btn ${decision === 'approve' ? 'btn-primary' : 'btn-danger'}`,
            text: decision === 'approve' ? 'Approve & Sign Grant' : 'Deny Request',
            onclick: async () => {
              errEl.textContent = '';
              try {
                await api.post(`/v1/custody/requests/${reqRow.id}/decide`, {
                  decision,
                  note: noteIn.value.trim() || undefined,
                  totpCode: totpIn.value.trim() || undefined,
                });
                toast(`Request ${decision === 'approve' ? 'approved' : 'denied'}`);
                dModal.close();
                loadAll();
              } catch (err) {
                errEl.textContent = err.message;
              }
            },
          }),
        ],
      });
    };

    const runExport = async (grantId, format, caseRef) => {
      try {
        if (format === 'html') {
          const res = await fetch('/v1/custody/exports', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${getAccessToken()}`,
            },
            body: JSON.stringify({ grantId, format: 'html' }),
          });
          if (!res.ok) throw new Error(`Export failed (HTTP ${res.status})`);
          const html = await res.text();
          downloadBlob(html, `evidence-${caseRef}.html`, 'text/html;charset=utf-8');
        } else {
          const envelope = await api.post('/v1/custody/exports', { grantId, format: 'json' });
          downloadJson(envelope, `evidence-${caseRef}.json`);
        }
        toast('Evidence bundle exported & WORM-archived');
        loadAll();
      } catch (err) {
        toastError(err);
      }
    };

    contentEl.replaceChildren(
      h('div', { class: 'ws-note', text: 'Dual-Control Custody: super_admin & compliance_officer submit requests; ONLY master_admin can approve/deny/revoke. Hash verification exposes zero message plaintext.' }),
      h(
        'div',
        { class: 'ws-split' },
        h(
          'section',
          { class: 'ws-card' },
          h('h3', { text: 'Hash-Chain Integrity Verifier (No Plaintext)' }),
          h(
            'div',
            { class: 'ws-toolbar' },
            verifyChatIn,
            h('button', {
              type: 'button',
              class: 'btn btn-sm btn-primary',
              text: 'Verify Chain',
              onclick: async () => {
                try {
                  const res = await api.get(`/v1/custody/verify/${encodeURIComponent(verifyChatIn.value.trim())}`);
                  verifyOut.replaceChildren(h('div', { class: 'ws-result-box', text: JSON.stringify(res, null, 2) }));
                } catch (err) {
                  verifyOut.replaceChildren(h('span', { class: 'field-error', text: err.message }));
                }
              },
            }),
          ),
          verifyOut,
        ),
        canRequestCustody
          ? h(
              'section',
              { class: 'ws-card' },
              h('h3', { text: 'Request Legal Break-Glass Access' }),
              h(
                'div',
                { class: 'ws-form-grid' },
                h('label', { class: 'field' }, h('span', { text: 'Chat ID' }), reqChatIn),
                h('label', { class: 'field' }, h('span', { text: 'Case Reference' }), reqCaseIn),
                h('label', { class: 'field' }, h('span', { text: 'Seq From' }), reqFromIn),
                h('label', { class: 'field' }, h('span', { text: 'Seq To' }), reqToIn),
                h('label', { class: 'field' }, h('span', { text: 'Grant Duration (min)' }), reqDurIn),
                h('label', { class: 'field ws-form-full' }, h('span', { text: 'Reason' }), reqReasonIn),
              ),
              h('button', {
                type: 'button',
                class: 'btn btn-sm btn-primary',
                text: 'Submit to master_admin',
                onclick: async () => {
                  try {
                    const body = {
                      chatId: reqChatIn.value.trim(),
                      caseReference: reqCaseIn.value.trim(),
                      reason: reqReasonIn.value.trim(),
                      durationMinutes: Number(reqDurIn.value) || 120,
                    };
                    if (reqFromIn.value) body.seqFrom = Number(reqFromIn.value);
                    if (reqToIn.value) body.seqTo = Number(reqToIn.value);
                    await api.post('/v1/custody/requests', body);
                    toast('Access request submitted');
                    reqReasonIn.value = '';
                    loadAll();
                  } catch (err) {
                    toastError(err);
                  }
                },
              }),
            )
          : h(
              'section',
              { class: 'ws-card' },
              h('h3', { text: 'Master Admin Approval Authority' }),
              h('p', { class: 'small muted', text: 'As master_admin you approve, deny, or revoke requests submitted by super_admin or compliance_officer below. Separation of duties blocks self-approval.' }),
            ),
      ),
      h('section', { class: 'ws-card' }, h('div', { class: 'ws-card-head' }, h('h3', { text: 'Access Requests' }), h('button', { type: 'button', class: 'btn btn-sm', text: 'Refresh', onclick: loadAll })), requestsSlot),
      h('section', { class: 'ws-card' }, h('h3', { text: 'Signed Decryption Grants' }), grantsSlot),
      h('section', { class: 'ws-card' }, h('h3', { text: 'WORM-Archived Evidence Exports' }), exportsSlot),
      h(
        'div',
        { class: 'ws-split' },
        h('section', { class: 'ws-card' }, h('h3', { text: 'Ed25519 Signing Public Key' }), pubKeySlot),
        h(
          'section',
          { class: 'ws-card' },
          h('h3', { text: 'Verify Evidence Bundle Signature' }),
          bundleJsonIn,
          h('button', {
            type: 'button',
            class: 'btn btn-sm btn-primary',
            text: 'Verify Signature',
            onclick: async () => {
              try {
                const parsed = JSON.parse(bundleJsonIn.value);
                const res = await api.post('/v1/custody/verify-bundle', {
                  bundle: parsed.bundle || parsed,
                  signature: parsed.signature,
                  publicKeyPem: parsed.publicKeyPem,
                });
                bundleOut.replaceChildren(h('div', { class: 'ws-result-box', text: JSON.stringify(res, null, 2) }));
              } catch (err) {
                bundleOut.replaceChildren(h('span', { class: 'field-error', text: err.message }));
              }
            },
          }),
          bundleOut,
        ),
      ),
    );
    await loadAll();
  }

  /* ------------------------------ 6. Audit Log ------------------------------ */
  async function renderAuditLog() {
    const providers = await ensureProviders();
    const provSel = h(
      'select',
      { class: 'select-input compact' },
      h('option', { value: '', text: 'All providers' }),
      ...providers.map((p) => h('option', { value: p.id, text: p.domain })),
    );
    const actionIn = h('input', { class: 'input', placeholder: 'Action filter (e.g. custody.access_approved)' });
    const limitIn = h('select', { class: 'select-input compact' }, ...['50', '100', '250', '500'].map((n) => h('option', { value: n, text: `${n} rows`, selected: n === '100' })));
    const tableSlot = h('div');
    let entries = [];

    const load = async () => {
      const params = new URLSearchParams({ limit: limitIn.value });
      if (provSel.value) params.set('providerId', provSel.value);
      if (actionIn.value.trim()) params.set('action', actionIn.value.trim());
      const data = await api.get(`/v1/admin/audit-log?${params.toString()}`);
      entries = data.entries || [];
      if (!entries.length) {
        tableSlot.replaceChildren(emptyState('No audit log entries matched.'));
        return;
      }
      tableSlot.replaceChildren(
        h(
          'div',
          { class: 'ws-table-wrap' },
          h(
            'table',
            { class: 'ws-table' },
            h('thead', {}, h('tr', {}, h('th', { text: 'Time' }), h('th', { text: 'Action' }), h('th', { text: 'Actor Role' }), h('th', { text: 'Provider' }), h('th', { text: 'Entry Hash' }), h('th', { text: 'Meta' }))),
            h(
              'tbody',
              {},
              ...entries.map((e) =>
                h(
                  'tr',
                  {},
                  h('td', { class: 'small', text: fmtDate(e.createdAt) }),
                  h('td', {}, h('code', { text: e.action })),
                  h('td', {}, pill(e.actorRole || 'system', 'neutral')),
                  h('td', { class: 'small', text: providers.find((p) => p.id === e.providerId)?.domain || fmtShortId(e.providerId) }),
                  h('td', {}, h('code', { text: fmtShortId(e.entryHash, 14), title: e.entryHash || '' })),
                  h('td', { class: 'small', text: e.meta ? JSON.stringify(e.meta).slice(0, 90) : '—' }),
                ),
              ),
            ),
          ),
        ),
      );
    };

    contentEl.replaceChildren(
      h(
        'section',
        { class: 'ws-card' },
        h(
          'div',
          { class: 'ws-card-head' },
          h('h3', { text: 'Immutable Hash-Chained Audit Log' }),
          h(
            'div',
            { class: 'ws-card-actions' },
            provSel,
            actionIn,
            limitIn,
            h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Apply', onclick: load }),
            h('button', {
              type: 'button',
              class: 'btn btn-sm',
              text: 'CSV',
              onclick: () => downloadCsv(
                entries,
                [
                  { label: 'CreatedAt', get: (r) => new Date(Number(r.createdAt)).toISOString() },
                  { label: 'Action', key: 'action' },
                  { label: 'ActorRole', key: 'actorRole' },
                  { label: 'UserId', key: 'userId' },
                  { label: 'ProviderId', key: 'providerId' },
                  { label: 'IP', key: 'ip' },
                  { label: 'EntryHash', key: 'entryHash' },
                  { label: 'PrevHash', key: 'prevHash' },
                  { label: 'Meta', get: (r) => (r.meta ? JSON.stringify(r.meta) : '') },
                ],
                'speedy-audit-log.csv',
              ),
            }),
            h('button', {
              type: 'button',
              class: 'btn btn-sm',
              text: 'JSON',
              onclick: () => downloadJson(entries, 'speedy-audit-log.json'),
            }),
          ),
        ),
        tableSlot,
      ),
    );
    await load();
  }

  refreshHealth();
  renderTab();

  return { el, refresh: () => renderTab() };
}
