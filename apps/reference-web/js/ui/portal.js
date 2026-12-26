/**
 * Provider Developer Portal (Layer 2 RBAC: provider_owner, provider_dev, provider_moderator, platform_override).
 * Fixed operational dashboard — strictly scoped to the selected providerId.
 */
import { h, icon } from '../dom.js';
import { api } from '../api.js';
import { confirmDialog } from './modals.js';
import { toast, toastError } from './toast.js';
import {
  copyText,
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

const FEATURE_KEYS = ['groups', 'channels', 'reactions', 'attachments', 'calls', 'bots', 'crossProvider'];

function normalizeProvRole(entry) {
  return entry?.role || 'provider_dev';
}

export function createDeveloperPortal({ state, onBackToChat, onOpenAdmin, onOpenSecurity, onToggleTheme, themeLabel }) {
  const myProviders = state.myProviders || [];
  let selectedId = myProviders[0]?.id || myProviders[0]?.providerId || null;
  let providerDetail = null;
  let activeTab = 'settings';

  const getSelectedMeta = () => myProviders.find((p) => (p.id || p.providerId) === selectedId) || null;
  const getRole = () => normalizeProvRole(getSelectedMeta());
  const isOwner = () => ['provider_owner', 'platform_override'].includes(getRole());
  const isDev = () => ['provider_dev', 'provider_owner', 'platform_override'].includes(getRole());
  const isMod = () => ['provider_moderator', 'provider_owner', 'platform_override'].includes(getRole());

  const titleEl = h('h2', { text: 'Developer Portal' });
  const badgesEl = h('div', { class: 'ws-header-meta' });
  const contentEl = h('div', { class: 'ws-content' });
  const navEl = h('nav', { class: 'ws-nav', 'aria-label': 'Developer portal navigation' });

  const providerSel = h(
    'select',
    { class: 'select-input', 'aria-label': 'Select provider' },
    ...myProviders.map((p) =>
      h('option', {
        value: p.id || p.providerId,
        text: `${p.name} (${p.domain})`,
        selected: (p.id || p.providerId) === selectedId,
      }),
    ),
  );

  providerSel.addEventListener('change', async () => {
    selectedId = providerSel.value;
    providerDetail = null;
    ensureValidTab();
    rebuildNav();
    await loadProviderHeader();
    renderTab();
  });

  const themeBtn = h('button', {
    type: 'button',
    class: 'btn btn-sm btn-ghost',
    text: `Theme: ${themeLabel ? themeLabel() : 'System'}`,
    onclick: () => {
      onToggleTheme?.();
      themeBtn.textContent = `Theme: ${themeLabel ? themeLabel() : 'System'}`;
    },
  });

  const canOpenAdmin = ['master_admin', 'super_admin', 'compliance_officer', 'platform_support', 'admin'].includes(state.user?.role);

  const el = h(
    'div',
    { class: 'workspace' },
    h(
      'aside',
      { class: 'ws-sidebar' },
      h(
        'div',
        { class: 'ws-brand' },
        h('span', { class: 'ws-brand-mark', html: icon('code') }),
        h(
          'div',
          {},
          h('div', { class: 'ws-brand-title', text: 'Developer Portal' }),
          h('div', { class: 'ws-brand-sub', text: 'Provider Integration Plane' }),
        ),
      ),
      myProviders.length > 0 ? h('label', { class: 'field' }, h('span', { text: 'Active Provider' }), providerSel) : null,
      navEl,
      h(
        'div',
        { class: 'ws-sidebar-foot' },
        canOpenAdmin ? h('button', { type: 'button', class: 'btn btn-sm', onclick: onOpenAdmin }, 'Platform Admin') : null,
        h('button', { type: 'button', class: 'btn btn-sm', onclick: onOpenSecurity }, 'My Security'),
        themeBtn,
        h('button', { type: 'button', class: 'btn btn-sm btn-primary', onclick: onBackToChat }, 'Back to Chat'),
      ),
    ),
    h(
      'main',
      { class: 'ws-main' },
      h('header', { class: 'ws-header' }, titleEl, badgesEl),
      contentEl,
    ),
  );

  function getTabs() {
    return [
      { id: 'settings', label: 'Settings & Auth', icon: 'settings', show: isDev() },
      { id: 'keys', label: 'API Keys & SDK', icon: 'key', show: isDev() },
      { id: 'webhooks', label: 'Webhooks', icon: 'webhook', show: isDev() },
      { id: 'usage', label: 'Usage & Analytics', icon: 'barChart', show: isDev() },
      { id: 'team', label: 'Team RBAC', icon: 'users', show: isOwner() },
      { id: 'bots', label: 'Bots', icon: 'bot', show: isDev() },
      { id: 'moderation', label: 'App Moderation', icon: 'flag', show: isMod() },
    ].filter((t) => t.show);
  }

  function ensureValidTab() {
    const allowed = getTabs();
    if (!allowed.some((t) => t.id === activeTab)) {
      activeTab = allowed[0]?.id || 'settings';
    }
  }

  function rebuildNav() {
    const tabs = getTabs();
    navEl.replaceChildren(
      ...tabs.map((tab) =>
        h(
          'button',
          {
            type: 'button',
            class: 'ws-nav-item',
            'aria-current': String(tab.id === activeTab),
            onclick: () => {
              activeTab = tab.id;
              rebuildNav();
              renderTab();
            },
          },
          h('span', { class: 'icon-slot', html: icon(tab.icon) }),
          tab.label,
        ),
      ),
    );
    const meta = tabs.find((t) => t.id === activeTab);
    titleEl.textContent = meta?.label || 'Developer Portal';
  }

  async function loadProviderHeader() {
    const meta = getSelectedMeta();
    if (!selectedId || !meta) {
      badgesEl.replaceChildren();
      return;
    }
    if (isDev()) {
      try {
        const res = await api.get(`/v1/portal/providers/${selectedId}`);
        providerDetail = res.provider;
      } catch {
        providerDetail = meta;
      }
    } else {
      providerDetail = meta;
    }
    const p = providerDetail || meta;
    badgesEl.replaceChildren(
      pill(p.status || 'active', p.status === 'suspended' ? 'danger' : 'success'),
      pill(p.authMode || 'hosted', p.authMode === 'byoa' ? 'brand' : 'neutral'),
      pill(getRole(), 'warning'),
    );
  }

  async function renderTab() {
    if (!selectedId) {
      contentEl.replaceChildren(emptyState('You do not have access to any provider workspaces yet.'));
      return;
    }
    contentEl.replaceChildren(emptyState('Loading…'));
    try {
      if (activeTab === 'settings') await renderSettings();
      else if (activeTab === 'keys') await renderKeys();
      else if (activeTab === 'webhooks') await renderWebhooks();
      else if (activeTab === 'usage') await renderUsage();
      else if (activeTab === 'team') await renderTeam();
      else if (activeTab === 'bots') await renderBots();
      else if (activeTab === 'moderation') await renderModeration();
    } catch (err) {
      contentEl.replaceChildren(h('div', { class: 'ws-card' }, h('p', { class: 'muted', text: err.message })));
    }
  }

  /* --------------------------- 1. Settings & Auth --------------------------- */
  async function renderSettings() {
    const res = await api.get(`/v1/portal/providers/${selectedId}`);
    const p = res.provider;
    providerDetail = p;
    const editable = isOwner();

    const nameIn = h('input', { class: 'input', value: p.name, disabled: !editable });
    const authIn = h(
      'select',
      { class: 'select-input', disabled: !editable },
      h('option', { value: 'hosted', text: 'hosted (Speedy manages passwords & MFA)', selected: p.authMode === 'hosted' }),
      h('option', { value: 'byoa', text: 'byoa (Bring Your Own Auth token-exchange)', selected: p.authMode === 'byoa' }),
    );
    const originsIn = h('textarea', {
      class: 'textarea',
      value: (p.allowedOrigins || []).join('\n'),
      placeholder: 'https://app.example.com\nhttp://localhost:5173',
      disabled: !editable,
    });
    const retentionIn = h('input', { class: 'input', type: 'number', value: p.retentionDays ? String(p.retentionDays) : '', placeholder: 'Leave empty to keep forever', disabled: !editable });
    const crossIn = h('input', { type: 'checkbox', checked: Boolean(p.crossProviderEnabled), disabled: !editable });

    const flagInputs = {};
    for (const k of FEATURE_KEYS) {
      flagInputs[k] = h('input', { type: 'checkbox', checked: p.featureFlags?.[k] !== false, disabled: !editable });
    }

    const pushMeta = p.pushMeta || {};
    const vapidPubIn = h('input', { class: 'input', value: pushMeta.vapidPublicKey || '', placeholder: 'Base64url VAPID public key', disabled: !editable });
    const vapidPrivIn = h('input', { class: 'input', type: 'password', placeholder: pushMeta.hasVapidPrivateKey ? 'Saved (enter to replace)' : 'Optional VAPID private key', disabled: !editable });
    const vapidSubIn = h('input', { class: 'input', value: pushMeta.vapidSubject || '', placeholder: 'mailto:ops@yourdomain.com', disabled: !editable });
    const fcmIn = h('input', { class: 'input', value: pushMeta.fcmProjectId || '', placeholder: 'my-fcm-project', disabled: !editable });
    const apnsIn = h('input', { class: 'input', value: pushMeta.apnsTopic || '', placeholder: 'com.company.app', disabled: !editable });

    const saveBtn = h('button', {
      type: 'button',
      class: 'btn btn-primary',
      text: 'Save Settings',
      onclick: async () => {
        try {
          const featureFlags = {};
          for (const k of FEATURE_KEYS) featureFlags[k] = flagInputs[k].checked;
          const pushConfig = {
            vapidPublicKey: vapidPubIn.value.trim(),
            vapidSubject: vapidSubIn.value.trim(),
            fcmProjectId: fcmIn.value.trim(),
            apnsTopic: apnsIn.value.trim(),
          };
          if (vapidPrivIn.value.trim()) pushConfig.vapidPrivateKey = vapidPrivIn.value.trim();

          await api.patch(`/v1/portal/providers/${selectedId}`, {
            name: nameIn.value.trim(),
            authMode: authIn.value,
            allowedOrigins: originsIn.value.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean),
            retentionDays: retentionIn.value ? Number(retentionIn.value) : null,
            crossProviderEnabled: crossIn.checked,
            featureFlags,
            pushConfig,
          });
          toast('Provider settings saved');
          await loadProviderHeader();
          renderSettings();
        } catch (err) {
          toastError(err);
        }
      },
    });

    contentEl.replaceChildren(
      !editable ? h('div', { class: 'ws-note', text: 'Read-only view: provider_owner role is required to save settings or push credentials.' }) : null,
      h(
        'section',
        { class: 'ws-card' },
        h('div', { class: 'ws-card-head' }, h('h3', { text: 'Application Identity & Auth' }), pill(`domain: ${p.domain}`, 'brand'), pill(`plan: ${p.planTier}`, 'neutral')),
        h(
          'div',
          { class: 'ws-form-grid' },
          h('label', { class: 'field' }, h('span', { text: 'Application Name' }), nameIn),
          h('label', { class: 'field' }, h('span', { text: 'Authentication Mode' }), authIn),
          h('label', { class: 'field' }, h('span', { text: 'Default Retention (days)' }), retentionIn),
          h('label', { class: 'field' }, h('span', { text: 'Quotas (Platform-Managed)' }), h('input', { class: 'input', value: `${fmtNum(p.rateLimitRpm)} rpm · ${fmtNum(p.maxConnections)} conn`, disabled: true })),
          h('label', { class: 'field ws-form-full' }, h('span', { text: 'Allowed CORS Origins (one per line)' }), originsIn),
          h('div', { class: 'ws-form-full' }, h('label', { class: 'toggle-row' }, crossIn, 'Enable cross-provider discovery & messaging')),
        ),
      ),
      h(
        'section',
        { class: 'ws-card' },
        h('h3', { text: 'Feature Flags' }),
        h('div', { class: 'toggle-grid' }, ...FEATURE_KEYS.map((k) => h('label', { class: 'toggle-row' }, flagInputs[k], k))),
      ),
      h(
        'section',
        { class: 'ws-card' },
        h(
          'div',
          { class: 'ws-card-head' },
          h('h3', { text: 'Push Branding (Per-Provider VAPID / FCM / APNs)' }),
          pushMeta.hasVapidPrivateKey ? pill('Private key saved', 'success') : pill('No private key', 'neutral'),
        ),
        h(
          'div',
          { class: 'ws-form-grid' },
          h('label', { class: 'field ws-form-full' }, h('span', { text: 'VAPID Public Key' }), vapidPubIn),
          h('label', { class: 'field' }, h('span', { text: 'VAPID Private Key' }), vapidPrivIn),
          h('label', { class: 'field' }, h('span', { text: 'VAPID Subject' }), vapidSubIn),
          h('label', { class: 'field' }, h('span', { text: 'FCM Project ID' }), fcmIn),
          h('label', { class: 'field' }, h('span', { text: 'APNs Topic' }), apnsIn),
        ),
      ),
      editable ? h('div', { class: 'ws-toolbar' }, saveBtn) : null,
    );
  }

  /* --------------------------- 2. API Keys & SDK --------------------------- */
  async function renderKeys() {
    const res = await api.get(`/v1/portal/providers/${selectedId}`);
    const p = res.provider;
    const secretSlot = h('div');
    const editable = isOwner();

    const origin = window.location.origin;
    const sdkSnippet = `import { SpeedyClient } from '@speedy-chat/sdk';

const client = new SpeedyClient({
  baseUrl: '${origin}',
  providerSlug: '${p.slug}',
});

await client.login({ username: 'alice', password: 'your-password' });
await client.connectSocket();
client.on('message:new', ({ message }) => console.log(message.body));`;

    const byoaSnippet = `// Server-to-server BYOA token exchange (never expose X-Provider-Key in browsers!)
const res = await fetch('${origin}/v1/auth/token-exchange', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    'X-Provider-Key': process.env.SPEEDY_API_KEY,
  },
  body: JSON.stringify({
    externalUserId: 'your-db-user-id',
    username: 'bob',
    displayName: 'Bob Smith',
  }),
});
const { data } = await res.json();
// Return data.accessToken & data.refreshToken to your client UI.`;

    contentEl.replaceChildren(
      secretSlot,
      h(
        'section',
        { class: 'ws-card' },
        h('div', { class: 'ws-card-head' }, h('h3', { text: 'API Keys & Zero-Downtime Dual Rotation' }), h('code', { text: p.apiKeyPrefix || '—' })),
        h('p', { class: 'small muted', text: 'Rotating promotes your current primary key to secondary so running servers do not drop traffic during rollout. Revoke the secondary key once deployment completes.' }),
        h(
          'div',
          { class: 'ws-row-actions' },
          pill(p.hasPrimaryKey ? 'Primary active' : 'No primary', p.hasPrimaryKey ? 'success' : 'neutral'),
          pill(p.hasSecondaryKey ? 'Secondary active' : 'No secondary', p.hasSecondaryKey ? 'warning' : 'neutral'),
          pill(p.hasSandboxKey ? 'Sandbox active' : 'No sandbox', p.hasSandboxKey ? 'brand' : 'neutral'),
        ),
        editable
          ? h(
              'div',
              { class: 'ws-row-actions' },
              h('button', {
                type: 'button',
                class: 'btn btn-sm btn-primary',
                text: 'Rotate Primary Key',
                onclick: async () => {
                  const ok = await confirmDialog({
                    title: 'Rotate primary API key',
                    message: 'A new primary key will be generated immediately. Your current primary key stays valid as the secondary key until revoked.',
                    confirmText: 'Rotate',
                  });
                  if (!ok) return;
                  try {
                    const out = await api.post(`/v1/portal/providers/${selectedId}/keys/rotate`, {});
                    secretSlot.replaceChildren(
                      secretBanner({
                        title: 'New primary API key generated — copy now',
                        note: 'Your previous primary key is now active as secondary until you revoke it.',
                        items: [{ label: 'Primary API Key', value: out.apiKey }],
                      }),
                    );
                    toast('Primary key rotated');
                    loadProviderHeader();
                  } catch (err) {
                    toastError(err);
                  }
                },
              }),
              h('button', {
                type: 'button',
                class: 'btn btn-sm btn-danger',
                text: 'Revoke Secondary Key',
                onclick: async () => {
                  try {
                    await api.post(`/v1/portal/providers/${selectedId}/keys/revoke-secondary`, {});
                    toast('Secondary key revoked');
                    renderKeys();
                  } catch (err) {
                    toastError(err);
                  }
                },
              }),
              h('button', {
                type: 'button',
                class: 'btn btn-sm',
                text: 'Rotate Sandbox Key',
                onclick: async () => {
                  try {
                    const out = await api.post(`/v1/portal/providers/${selectedId}/sandbox-key/rotate`, {});
                    secretSlot.replaceChildren(
                      secretBanner({
                        title: 'New sandbox key generated — copy now',
                        note: 'Sandbox keys (sk_test_...) are isolated from production traffic.',
                        items: [{ label: 'Sandbox Key', value: out.sandboxKey }],
                      }),
                    );
                    toast('Sandbox key rotated');
                  } catch (err) {
                    toastError(err);
                  }
                },
              }),
            )
          : h('div', { class: 'ws-note', text: 'Only provider_owner can rotate or revoke API keys.' }),
      ),
      h(
        'section',
        { class: 'ws-card' },
        h('div', { class: 'ws-card-head' }, h('h3', { text: 'Quickstart: @speedy-chat/sdk' }), h('button', { type: 'button', class: 'btn btn-sm', text: 'Copy', onclick: () => copyText(sdkSnippet, 'SDK snippet copied') })),
        h('pre', { class: 'code-block', text: sdkSnippet }),
      ),
      h(
        'section',
        { class: 'ws-card' },
        h('div', { class: 'ws-card-head' }, h('h3', { text: 'Quickstart: BYOA Token Exchange' }), h('button', { type: 'button', class: 'btn btn-sm', text: 'Copy', onclick: () => copyText(byoaSnippet, 'BYOA snippet copied') })),
        h('pre', { class: 'code-block', text: byoaSnippet }),
      ),
    );
  }

  /* ------------------------------ 3. Webhooks ------------------------------ */
  async function renderWebhooks() {
    const res = await api.get(`/v1/portal/providers/${selectedId}`);
    const p = res.provider;
    const editable = isOwner();
    const secretSlot = h('div');
    const urlIn = h('input', { class: 'input', value: p.webhookUrl || '', placeholder: 'https://api.yourdomain.com/webhooks/speedy', disabled: !editable });
    const statusSel = h('select', { class: 'select-input compact' }, ...['all', 'pending', 'delivered', 'failed', 'dead_letter'].map((s) => h('option', { value: s, text: s })));
    const deliveriesSlot = h('div');

    const loadDeliveries = async () => {
      const data = await api.get(`/v1/portal/providers/${selectedId}/webhooks/deliveries?status=${statusSel.value}`);
      const rows = data.deliveries || [];
      if (!rows.length) {
        deliveriesSlot.replaceChildren(emptyState('No webhook deliveries yet.'));
        return;
      }
      deliveriesSlot.replaceChildren(
        h(
          'div',
          { class: 'ws-table-wrap' },
          h(
            'table',
            { class: 'ws-table' },
            h('thead', {}, h('tr', {}, h('th', { text: 'Event' }), h('th', { text: 'Status' }), h('th', { text: 'Attempts' }), h('th', { text: 'HTTP / Error' }), h('th', { text: 'Created' }), h('th', { text: 'Actions' }))),
            h(
              'tbody',
              {},
              ...rows.map((d) =>
                h(
                  'tr',
                  {},
                  h('td', {}, h('code', { text: d.eventType }), h('div', { class: 'small muted', text: fmtShortId(d.eventId, 12) })),
                  h('td', {}, pill(d.status, d.status === 'delivered' ? 'success' : d.status === 'pending' ? 'warning' : 'danger')),
                  h('td', { text: String(d.attempts) }),
                  h('td', { class: 'small', text: d.lastStatusCode ? `HTTP ${d.lastStatusCode}` : d.lastError || '—' }),
                  h('td', { class: 'small', text: fmtDate(d.createdAt) }),
                  h(
                    'td',
                    {},
                    h('button', {
                      type: 'button',
                      class: 'btn btn-sm',
                      text: 'Replay',
                      onclick: async () => {
                        try {
                          const out = await api.post(`/v1/portal/providers/${selectedId}/webhooks/deliveries/${d.id}/replay`, {});
                          toast(out.delivered ? 'Webhook delivered' : `Retry failed: ${out.error || 'error'}`, { type: out.delivered ? 'info' : 'error' });
                          loadDeliveries();
                        } catch (err) {
                          toastError(err);
                        }
                      },
                    }),
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    };

    contentEl.replaceChildren(
      secretSlot,
      h(
        'section',
        { class: 'ws-card' },
        h(
          'div',
          { class: 'ws-card-head' },
          h('h3', { text: 'Outbound HMAC-Signed Webhooks' }),
          p.webhookPausedAt ? pill('Circuit breaker OPEN', 'danger') : pill('Circuit closed', 'success'),
          pill(`Failures: ${p.webhookFailures || 0}`, (p.webhookFailures || 0) > 0 ? 'warning' : 'neutral'),
        ),
        h('div', { class: 'ws-toolbar' }, urlIn, editable ? h('button', {
          type: 'button',
          class: 'btn btn-sm btn-primary',
          text: 'Save URL',
          onclick: async () => {
            try {
              await api.patch(`/v1/portal/providers/${selectedId}`, { webhookUrl: urlIn.value.trim() || null });
              toast('Webhook URL saved');
            } catch (err) {
              toastError(err);
            }
          },
        }) : null, editable ? h('button', {
          type: 'button',
          class: 'btn btn-sm',
          text: 'Rotate Signing Secret',
          onclick: async () => {
            try {
              const out = await api.post(`/v1/portal/providers/${selectedId}/webhook-secret/rotate`, {});
              secretSlot.replaceChildren(
                secretBanner({
                  title: 'New webhook HMAC secret generated — copy now',
                  note: 'Verify X-Speedy-Signature using HMAC-SHA256 over "<timestamp>.<rawBody>".',
                  items: [{ label: 'Webhook Secret', value: out.webhookSecret }],
                }),
              );
              toast('Webhook secret rotated');
            } catch (err) {
              toastError(err);
            }
          },
        }) : null),
      ),
      h(
        'section',
        { class: 'ws-card' },
        h(
          'div',
          { class: 'ws-card-head' },
          h('h3', { text: 'Delivery Inspector & Dead-Letter Queue' }),
          h('div', { class: 'ws-card-actions' }, statusSel, h('button', { type: 'button', class: 'btn btn-sm', text: 'Refresh', onclick: loadDeliveries })),
        ),
        deliveriesSlot,
      ),
    );
    statusSel.addEventListener('change', loadDeliveries);
    await loadDeliveries();
  }

  /* -------------------------- 4. Usage & Analytics -------------------------- */
  async function renderUsage() {
    let days = 30;
    const daysSel = h(
      'select',
      { class: 'select-input compact' },
      h('option', { value: '7', text: 'Last 7 days' }),
      h('option', { value: '30', text: 'Last 30 days', selected: true }),
      h('option', { value: '90', text: 'Last 90 days' }),
    );
    const kpiSlot = h('div', { class: 'kpi-grid' });
    const tableSlot = h('div');
    let latest = null;

    const load = async () => {
      const data = await api.get(`/v1/portal/providers/${selectedId}/usage?days=${days}`);
      latest = data;
      const t = data.totals || {};
      kpiSlot.replaceChildren(
        kpiCard('MAU', fmtNum(t.monthlyActiveUsers), `${days}d window`),
        kpiCard('Peak DAU', fmtNum(t.peakDailyActiveUsers), 'Highest daily active'),
        kpiCard('Messages Sent', fmtNum(t.messagesSent), 'All chats & channels'),
        kpiCard('Cross-App', fmtNum(t.crossAppMessages), 'Inter-provider volume'),
        kpiCard('Webhooks', fmtNum(t.webhookDeliveries), 'Delivered events'),
        kpiCard('Storage', `${Math.round((t.storageBytes || 0) / 1024)} KB`, `${fmtNum(t.storageBytes)} bytes`),
      );
      const daily = data.daily || [];
      if (!daily.length) {
        tableSlot.replaceChildren(emptyState('No daily usage data recorded yet.'));
        return;
      }
      const maxMsgs = Math.max(1, ...daily.map((d) => Number(d.messagesSent || 0)));
      tableSlot.replaceChildren(
        h(
          'div',
          { class: 'usage-bar-wrap' },
          ...daily.slice(0, 14).map((d) =>
            h(
              'div',
              { class: 'usage-bar-row' },
              h('code', { text: d.day }),
              h('progress', { class: 'usage-progress', value: String(d.messagesSent || 0), max: String(maxMsgs) }),
              h('span', { class: 'small muted', text: `${fmtNum(d.messagesSent)} msgs` }),
            ),
          ),
        ),
        h(
          'div',
          { class: 'ws-table-wrap' },
          h(
            'table',
            { class: 'ws-table' },
            h('thead', {}, h('tr', {}, h('th', { text: 'Day' }), h('th', { text: 'DAU' }), h('th', { text: 'Messages' }), h('th', { text: 'Cross-App' }), h('th', { text: 'Webhooks' }), h('th', { text: 'Storage (bytes)' }))),
            h(
              'tbody',
              {},
              ...daily.map((d) =>
                h('tr', {}, h('td', {}, h('code', { text: d.day })), h('td', { text: fmtNum(d.activeUsers) }), h('td', { text: fmtNum(d.messagesSent) }), h('td', { text: fmtNum(d.crossAppMessages) }), h('td', { text: fmtNum(d.webhookDeliveries) }), h('td', { text: fmtNum(d.storageBytes) })),
              ),
            ),
          ),
        ),
      );
    };

    daysSel.addEventListener('change', () => {
      days = Number(daysSel.value) || 30;
      load();
    });

    contentEl.replaceChildren(
      h(
        'section',
        { class: 'ws-card' },
        h(
          'div',
          { class: 'ws-card-head' },
          h('h3', { text: 'Provider Usage Metering' }),
          h(
            'div',
            { class: 'ws-card-actions' },
            daysSel,
            h('button', {
              type: 'button',
              class: 'btn btn-sm',
              text: 'CSV',
              onclick: () => latest && downloadCsv(
                latest.daily || [],
                [
                  { label: 'Day', key: 'day' },
                  { label: 'ActiveUsers', key: 'activeUsers' },
                  { label: 'MessagesSent', key: 'messagesSent' },
                  { label: 'CrossAppMessages', key: 'crossAppMessages' },
                  { label: 'WebhookDeliveries', key: 'webhookDeliveries' },
                  { label: 'StorageBytes', key: 'storageBytes' },
                ],
                `speedy-usage-${selectedId}-${days}d.csv`,
              ),
            }),
            h('button', { type: 'button', class: 'btn btn-sm', text: 'JSON', onclick: () => latest && downloadJson(latest, `speedy-usage-${selectedId}-${days}d.json`) }),
          ),
        ),
        kpiSlot,
        tableSlot,
      ),
    );
    await load();
  }

  /* ------------------------------ 5. Team RBAC ------------------------------ */
  async function renderTeam() {
    const idOrHandleIn = h('input', { class: 'input', placeholder: 'Global handle (carol@appa.chat) or User UUID' });
    const roleSel = h(
      'select',
      { class: 'select-input compact' },
      h('option', { value: 'provider_dev', text: 'provider_dev' }),
      h('option', { value: 'provider_moderator', text: 'provider_moderator' }),
      h('option', { value: 'provider_owner', text: 'provider_owner' }),
    );
    const listSlot = h('div');

    const load = async () => {
      const data = await api.get(`/v1/portal/providers/${selectedId}/members`);
      const members = data.members || [];
      if (!members.length) {
        listSlot.replaceChildren(emptyState('No explicit team members assigned yet.'));
        return;
      }
      listSlot.replaceChildren(
        h(
          'div',
          { class: 'ws-table-wrap' },
          h(
            'table',
            { class: 'ws-table' },
            h('thead', {}, h('tr', {}, h('th', { text: 'Member' }), h('th', { text: 'Handle' }), h('th', { text: 'Role' }), h('th', { text: 'Actions' }))),
            h(
              'tbody',
              {},
              ...members.map((m) =>
                h(
                  'tr',
                  {},
                  h('td', {}, h('strong', { text: m.displayName || m.username || fmtShortId(m.userId) })),
                  h('td', { class: 'small', text: m.globalHandle || m.username || fmtShortId(m.userId) }),
                  h('td', {}, pill(m.role, m.role === 'provider_owner' ? 'warning' : 'brand')),
                  h(
                    'td',
                    {},
                    h('button', {
                      type: 'button',
                      class: 'btn btn-sm btn-danger',
                      text: 'Remove',
                      onclick: async () => {
                        try {
                          await api.del(`/v1/portal/providers/${selectedId}/members/${m.userId}`);
                          toast('Member removed');
                          load();
                        } catch (err) {
                          toastError(err);
                        }
                      },
                    }),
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
        h('h3', { text: 'Invite Team Member (Layer-2 Provider RBAC)' }),
        h(
          'div',
          { class: 'ws-toolbar' },
          idOrHandleIn,
          roleSel,
          h('button', {
            type: 'button',
            class: 'btn btn-sm btn-primary',
            text: 'Add / Update Role',
            onclick: async () => {
              const raw = idOrHandleIn.value.trim();
              if (!raw) return;
              const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(raw);
              try {
                await api.post(`/v1/portal/providers/${selectedId}/members`, {
                  ...(isUuid ? { userId: raw } : { handle: raw }),
                  role: roleSel.value,
                });
                idOrHandleIn.value = '';
                toast('Team member saved');
                load();
              } catch (err) {
                toastError(err);
              }
            },
          }),
        ),
        listSlot,
      ),
    );
    await load();
  }

  /* -------------------------------- 6. Bots -------------------------------- */
  async function renderBots() {
    const secretSlot = h('div');
    const listSlot = h('div');
    const usernameIn = h('input', { class: 'input', placeholder: 'support_bot' });
    const nameIn = h('input', { class: 'input', placeholder: 'Support Assistant' });
    const descIn = h('input', { class: 'input', placeholder: 'Automated helper bot' });
    const webhookIn = h('input', { class: 'input', placeholder: 'https://bot.yourdomain.com/hook' });
    const streamChk = h('input', { type: 'checkbox', checked: true });

    const load = async () => {
      const data = await api.get(`/v1/portal/providers/${selectedId}/bots`);
      const bots = data.bots || [];
      if (!bots.length) {
        listSlot.replaceChildren(emptyState('No bots created for this provider yet.'));
        return;
      }
      listSlot.replaceChildren(
        h(
          'div',
          { class: 'ws-table-wrap' },
          h(
            'table',
            { class: 'ws-table' },
            h('thead', {}, h('tr', {}, h('th', { text: 'Bot' }), h('th', { text: 'Handle' }), h('th', { text: 'Streaming' }), h('th', { text: 'Webhook' }), h('th', { text: 'Status' }))),
            h(
              'tbody',
              {},
              ...bots.map((b) =>
                h(
                  'tr',
                  {},
                  h('td', {}, h('strong', { text: b.displayName }), h('div', { class: 'small muted', text: b.description || '' })),
                  h('td', {}, h('code', { text: b.globalHandle })),
                  h('td', {}, pill(b.streaming ? 'Enabled' : 'Off', b.streaming ? 'brand' : 'neutral')),
                  h('td', { class: 'small', text: b.webhookUrl || '—' }),
                  h('td', {}, pill(b.disabled ? 'Disabled' : 'Active', b.disabled ? 'danger' : 'success')),
                ),
              ),
            ),
          ),
        ),
      );
    };

    contentEl.replaceChildren(
      secretSlot,
      isOwner()
        ? h(
            'section',
            { class: 'ws-card' },
            h('h3', { text: 'Create Bot Account' }),
            h(
              'div',
              { class: 'ws-form-grid' },
              h('label', { class: 'field' }, h('span', { text: 'Bot Username' }), usernameIn),
              h('label', { class: 'field' }, h('span', { text: 'Display Name' }), nameIn),
              h('label', { class: 'field' }, h('span', { text: 'Description' }), descIn),
              h('label', { class: 'field' }, h('span', { text: 'Webhook URL (optional)' }), webhookIn),
              h('label', { class: 'toggle-row' }, streamChk, 'Enable live token streaming'),
            ),
            h('button', {
              type: 'button',
              class: 'btn btn-sm btn-primary',
              text: 'Create Bot',
              onclick: async () => {
                try {
                  const res = await api.post(`/v1/portal/providers/${selectedId}/bots`, {
                    username: usernameIn.value.trim(),
                    displayName: nameIn.value.trim(),
                    description: descIn.value.trim() || undefined,
                    webhookUrl: webhookIn.value.trim() || null,
                    streaming: streamChk.checked,
                  });
                  secretSlot.replaceChildren(
                    secretBanner({
                      title: `Bot "${res.bot.globalHandle}" created — save its API key`,
                      note: 'Authenticate bot stream requests using X-Bot-Key. Shown once.',
                      items: [{ label: 'Bot API Key', value: res.apiKey }],
                    }),
                  );
                  usernameIn.value = '';
                  nameIn.value = '';
                  toast('Bot created');
                  load();
                } catch (err) {
                  toastError(err);
                }
              },
            }),
          )
        : null,
      h('section', { class: 'ws-card' }, h('h3', { text: 'Registered Bots' }), listSlot),
    );
    await load();
  }

  /* --------------------------- 7. App Moderation --------------------------- */
  async function renderModeration() {
    const statusSel = h('select', { class: 'select-input compact' }, ...['open', 'resolved', 'dismissed', 'all'].map((s) => h('option', { value: s, text: s, selected: s === 'open' })));
    const reportsSlot = h('div');
    const userSearch = h('input', { class: 'input', placeholder: 'Search provider users…' });
    const usersSlot = h('div');

    const loadReports = async () => {
      const data = await api.get(`/v1/portal/providers/${selectedId}/reports?status=${statusSel.value}`);
      const reports = data.reports || [];
      if (!reports.length) {
        reportsSlot.replaceChildren(emptyState('No reports for this provider.'));
        return;
      }
      reportsSlot.replaceChildren(
        ...reports.map((r) =>
          h(
            'div',
            { class: 'report-card' },
            h('div', { class: 'report-head' }, pill(r.reason, 'warning'), pill(r.status, r.status === 'open' ? 'danger' : 'success'), r.crossProvider ? pill('cross-provider', 'brand') : null, h('span', { class: 'small muted', text: `${r.reporter || 'unknown'} · ${fmtDate(r.createdAt)}` })),
            h('p', { class: 'report-body', text: r.messagePreview || '(no text preview)' }),
            r.status === 'open'
              ? h(
                  'div',
                  { class: 'report-actions' },
                  h('button', { type: 'button', class: 'btn btn-sm', text: 'Dismiss', onclick: () => resolve(r.id, 'dismiss') }),
                  h('button', { type: 'button', class: 'btn btn-sm', text: 'Remove Message', onclick: () => resolve(r.id, 'remove-message') }),
                  h('button', { type: 'button', class: 'btn btn-sm btn-danger', text: 'Disable Author', onclick: () => resolve(r.id, 'disable-user') }),
                )
              : null,
          ),
        ),
      );
    };

    const resolve = async (id, action) => {
      try {
        await api.post(`/v1/portal/providers/${selectedId}/reports/${id}/resolve`, { action });
        toast('Report resolved');
        loadReports();
      } catch (err) {
        toastError(err);
      }
    };

    const loadUsers = async () => {
      const q = userSearch.value.trim();
      const data = await api.get(`/v1/portal/providers/${selectedId}/users${q ? `?q=${encodeURIComponent(q)}` : ''}`);
      const users = data.users || [];
      if (!users.length) {
        usersSlot.replaceChildren(emptyState('No users matched in this provider.'));
        return;
      }
      usersSlot.replaceChildren(
        h(
          'div',
          { class: 'ws-table-wrap' },
          h(
            'table',
            { class: 'ws-table' },
            h('thead', {}, h('tr', {}, h('th', { text: 'User' }), h('th', { text: 'Handle' }), h('th', { text: 'Type' }), h('th', { text: 'Status' }), h('th', { text: 'Actions' }))),
            h(
              'tbody',
              {},
              ...users.map((u) =>
                h(
                  'tr',
                  {},
                  h('td', {}, h('strong', { text: u.displayName })),
                  h('td', { class: 'small', text: u.globalHandle || `@${u.username}` }),
                  h('td', {}, pill(u.userType || 'user', 'neutral')),
                  h('td', {}, pill(u.disabled ? 'Disabled' : 'Active', u.disabled ? 'danger' : 'success')),
                  h(
                    'td',
                    {},
                    u.role === 'user'
                      ? h('button', {
                          type: 'button',
                          class: u.disabled ? 'btn btn-sm' : 'btn btn-sm btn-danger',
                          text: u.disabled ? 'Enable' : 'Disable',
                          onclick: async () => {
                            try {
                              await api.post(`/v1/portal/providers/${selectedId}/users/${u.id}/disable`, { disabled: !u.disabled });
                              toast(u.disabled ? 'User enabled' : 'User disabled');
                              loadUsers();
                            } catch (err) {
                              toastError(err);
                            }
                          },
                        })
                      : h('span', { class: 'small muted', text: 'platform role' }),
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    };

    contentEl.replaceChildren(
      h('div', { class: 'ws-note', text: 'Provider-scoped moderation cannot view or modify users/reports from other apps or override platform super_admin suspensions.' }),
      h(
        'section',
        { class: 'ws-card' },
        h('div', { class: 'ws-card-head' }, h('h3', { text: 'Provider Reports Queue' }), h('div', { class: 'ws-card-actions' }, statusSel, h('button', { type: 'button', class: 'btn btn-sm', text: 'Refresh', onclick: loadReports }))),
        reportsSlot,
      ),
      h(
        'section',
        { class: 'ws-card' },
        h('div', { class: 'ws-card-head' }, h('h3', { text: 'Provider Users' }), h('div', { class: 'ws-card-actions' }, userSearch, h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Search', onclick: loadUsers }))),
        usersSlot,
      ),
    );
    statusSel.addEventListener('change', loadReports);
    await Promise.all([loadReports(), loadUsers()]);
  }

  ensureValidTab();
  rebuildNav();
  loadProviderHeader().then(() => renderTab());

  return { el, refresh: () => renderTab() };
}
