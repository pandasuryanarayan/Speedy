/**
 * Speedy Admin Console — Nested Hierarchy UI
 * Master Admin > Super Admin > Compliance Officer > Platform Support
 *
 * Every user-facing label refers to client apps as "Instant Chat Platforms"
 * and uses clear, everyday language with technical details tucked away.
 */
import { h, icon } from '/shared/js/dom.js';
import { api, getAccessToken } from '/shared/js/api.js';
import { confirmDialog, openModal } from '/shared/js/ui/modals.js';
import { toast, toastError } from '/shared/js/ui/toast.js';
import {
  copyText,
  downloadBlob,
  downloadCsv,
  downloadJson,
  emptyState,
  fmtDate,
  fmtNum,
  fmtShortId,
  pill,
  secretBanner,
} from '/shared/js/ui/console-utils.js';

const ROLE_META = {
  master_admin: {
    rank: 4,
    level: 'Level 1',
    label: 'Master Admin',
    shortDesc: 'Full access, approvals & team roles',
    welcome: 'You have full control over every Instant Chat Platform, including approving private message reviews and assigning admin team roles.',
    icon: 'crown',
  },
  super_admin: {
    rank: 3,
    level: 'Level 2',
    label: 'Super Admin',
    shortDesc: 'Platforms, accounts, chats & reports',
    welcome: 'You manage day-to-day operations across all Instant Chat Platforms, user accounts, locked chats, and safety reports.',
    icon: 'shield',
  },
  compliance_officer: {
    rank: 2,
    level: 'Level 3',
    label: 'Compliance Officer',
    shortDesc: 'Safety reports, checks & activity history',
    welcome: 'You review safety reports, check message integrity, request legal reviews, and inspect the activity history.',
    icon: 'flag',
  },
  platform_support: {
    rank: 1,
    level: 'Level 4',
    label: 'Platform Support',
    shortDesc: 'View-only monitoring access',
    welcome: 'You have a read-only view of platform health, Instant Chat Platforms, activity numbers, and the people directory.',
    icon: 'eye',
  },
};

const HIERARCHY_LEVELS = [
  {
    id: 'master_admin',
    rank: 4,
    level: 'Level 1 · Highest',
    title: 'Master Admin',
    desc: 'Includes everything below, plus final approval and team controls.',
    items: ['Approve or deny message reviews', 'Revoke active permissions', 'Manage admin team roles'],
  },
  {
    id: 'super_admin',
    rank: 3,
    level: 'Level 2',
    title: 'Super Admin',
    desc: 'Includes everything below, plus day-to-day controls.',
    items: ['Add, edit & pause Instant Chat Platforms', 'Pause accounts & sign out users', 'Lock chats & handle safety reports'],
  },
  {
    id: 'compliance_officer',
    rank: 2,
    level: 'Level 3',
    title: 'Compliance Officer',
    desc: 'Includes everything below, plus review & record tools.',
    items: ['View safety reports', 'Check chat integrity & request reviews', 'Search & export activity history'],
  },
  {
    id: 'platform_support',
    rank: 1,
    level: 'Level 4 · View Only',
    title: 'Platform Support',
    desc: 'Base monitoring view available to all admin roles.',
    items: ['Overview numbers & activity', 'Instant Chat Platforms list', 'People & chats list (no message text)'],
  },
];

const ASSIGNABLE_ROLES = [
  { value: 'master_admin', label: 'Master Admin (Level 1 — Full + Approvals & Team)' },
  { value: 'super_admin', label: 'Super Admin (Level 2 — Daily Controls)' },
  { value: 'compliance_officer', label: 'Compliance Officer (Level 3 — Reviews & Records)' },
  { value: 'platform_support', label: 'Platform Support (Level 4 — View Only)' },
  { value: 'user', label: 'Standard User (No Admin Access)' },
];

const ROLE_DISPLAY = {
  master_admin: 'Master Admin',
  super_admin: 'Super Admin',
  admin: 'Super Admin',
  compliance_officer: 'Compliance Officer',
  platform_support: 'Platform Support',
  user: 'User',
};

const FEATURE_OPTIONS = [
  { key: 'groups', label: 'Group Chats' },
  { key: 'channels', label: 'Broadcast Channels' },
  { key: 'reactions', label: 'Emoji Reactions' },
  { key: 'attachments', label: 'File & Photo Sharing' },
  { key: 'calls', label: 'Voice & Video Calls' },
  { key: 'bots', label: 'Automated Bots' },
  { key: 'crossProvider', label: 'Cross-Platform Chat' },
];

const ACTION_LABELS = {
  'provider.created': 'Added Instant Chat Platform',
  'provider.updated': 'Updated Instant Chat Platform',
  'provider.key_rotated': 'Replaced live key',
  'provider.sandbox_key_rotated': 'Replaced test key',
  'provider.webhook_secret_rotated': 'Replaced webhook signing key',
  'provider.disconnected': 'Disconnected platform traffic',
  'provider.member_assigned': 'Updated platform team member',
  'admin.user_disabled': 'Paused user account',
  'admin.user_enabled': 'Restored user account',
  'admin.user_disconnected': 'Signed out user everywhere',
  'admin.user_role_changed': 'Changed admin role',
  'admin.chat_frozen': 'Locked conversation',
  'admin.chat_unfrozen': 'Unlocked conversation',
  'moderation.reported': 'New safety report submitted',
  'moderation.dismissed': 'Dismissed safety report',
  'moderation.message_removed': 'Removed reported message',
  'moderation.user_disabled': 'Paused reported user',
  'custody.access_requested': 'Requested private chat review',
  'custody.access_approved': 'Approved private chat review',
  'custody.access_denied': 'Denied private chat review',
  'custody.access_revoked': 'Revoked active permission',
  'custody.evidence_exported': 'Saved case report',
};

function friendlyAction(raw) {
  return ACTION_LABELS[raw] || String(raw || 'Activity').replace(/[._]/g, ' ');
}

function friendlyAuthMode(mode) {
  return mode === 'byoa' ? 'App handles sign-in' : 'Speedy handles sign-in';
}

function friendlyStatus(status) {
  if (status === 'active') return 'Active';
  if (status === 'suspended') return 'Paused';
  if (status === 'pending') return 'Waiting';
  if (status === 'approved') return 'Approved';
  if (status === 'denied') return 'Denied';
  if (status === 'revoked') return 'Revoked';
  if (status === 'expired') return 'Expired';
  if (status === 'resolved') return 'Handled';
  if (status === 'dismissed') return 'Dismissed';
  if (status === 'open') return 'Open';
  return status || '—';
}

function friendlyChatType(type) {
  if (type === 'direct') return 'Direct chat';
  if (type === 'group') return 'Group';
  if (type === 'channel') return 'Broadcast channel';
  return type || 'Chat';
}

function roleBadgeTone(r) {
  if (r === 'master_admin') return 'warning';
  if (r === 'super_admin' || r === 'admin') return 'brand';
  if (r === 'compliance_officer') return 'success';
  return 'neutral';
}

function techDetails(summaryText, content) {
  return h('details', { class: 'tech-details' }, h('summary', { text: summaryText }), content);
}

export function createAdminConsole({ user, onOpenSecurity, onToggleTheme, themeLabel, onLogout }) {
  const rawRole = user?.role || 'platform_support';
  const role = rawRole === 'admin' ? 'super_admin' : (ROLE_META[rawRole] ? rawRole : 'platform_support');
  const meta = ROLE_META[role];
  const rank = meta.rank;

  const isMaster = rank >= 4;
  const isSuper = rank >= 3;
  const isCompliance = rank >= 2;
  const canRequestReview = role === 'super_admin' || role === 'compliance_officer';
  const canExportReport = role === 'super_admin' || role === 'compliance_officer';

  // Nested navigation groups ordered from base monitoring -> compliance -> master controls
  const navGroups = [
    {
      id: 'monitoring',
      title: 'Monitoring',
      sub: 'All roles',
      show: true,
      items: [
        { id: 'overview', label: 'Overview', sub: 'Summary, health, and your access level', icon: 'activity' },
        { id: 'platforms', label: 'Instant Chat Platforms', sub: isSuper ? 'Manage connected chat apps & limits' : 'View connected chat apps & limits', icon: 'globe' },
        { id: 'people', label: 'People & Chats', sub: 'Private message text stays hidden here', icon: 'users' },
      ],
    },
    {
      id: 'compliance',
      title: 'Review & Records',
      sub: 'Level 3 & up',
      show: isCompliance,
      items: [
        { id: 'reports', label: 'Safety Reports', sub: isSuper ? 'Review and resolve flagged messages' : 'View flagged messages (read-only)', icon: 'flag' },
        { id: 'reviews', label: 'Message Reviews', sub: 'Check integrity & request legal access', icon: 'shield' },
        { id: 'history', label: 'Activity History', sub: 'Record of actions across the platform', icon: 'layers' },
      ],
    },
    {
      id: 'master',
      title: 'Master Controls',
      sub: 'Level 1 only',
      show: isMaster,
      items: [
        { id: 'approvals', label: 'Approvals', sub: 'Approve, deny, or revoke private chat requests', icon: 'crown', badge: true },
        { id: 'team', label: 'Admin Team', sub: 'Manage who holds each admin role', icon: 'key' },
      ],
    },
  ].filter((g) => g.show);

  const allTabs = navGroups.flatMap((g) => g.items);

  let activeTab = 'overview';
  let platformsCache = [];
  let healthData = null;

  const titleEl = h('h2', { text: 'Overview' });
  const subEl = h('p', { text: allTabs[0].sub });
  const healthEl = h('span', { class: 'status-pill pill-neutral', text: 'Checking system…' });
  const approvalBadgeEl = h('span', { class: 'nav-badge hidden', text: '0' });
  const contentEl = h('div', { class: 'ws-content' });
  const navButtons = new Map();

  const navEl = h(
    'nav',
    { class: 'ws-nav-groups', 'aria-label': 'Admin sections' },
    ...navGroups.map((group) =>
      h(
        'div',
        { class: 'ws-nav-group', 'data-tier': group.id },
        h(
          'div',
          { class: 'ws-nav-group-label' },
          h('span', { text: group.title }),
          h('span', { class: 'ws-nav-group-sub', text: group.sub }),
        ),
        ...group.items.map((item) => {
          const btn = h(
            'button',
            {
              type: 'button',
              class: 'ws-nav-item',
              'aria-current': String(item.id === activeTab),
              onclick: () => switchTab(item.id),
            },
            h('span', { class: 'icon-slot', html: icon(item.icon) }),
            h('span', { text: item.label }),
            item.badge ? approvalBadgeEl : null,
          );
          navButtons.set(item.id, btn);
          return btn;
        }),
      ),
    ),
  );

  const themeBtn = h('button', {
    type: 'button',
    class: 'btn btn-sm btn-ghost',
    text: `Theme: ${themeLabel ? themeLabel() : 'Light'}`,
    onclick: () => {
      onToggleTheme?.();
      themeBtn.textContent = `Theme: ${themeLabel ? themeLabel() : 'Light'}`;
    },
  });

  const el = h(
    'div',
    { class: 'workspace admin-workspace', 'data-role': role },
    h(
      'aside',
      { class: 'ws-sidebar' },
      h(
        'div',
        { class: 'ws-brand' },
        h('span', { class: 'ws-brand-mark', html: icon(meta.icon) }),
        h(
          'div',
          {},
          h('div', { class: 'ws-brand-title', text: 'Speedy Admin' }),
          h('div', { class: 'ws-brand-sub', text: 'Instant Chat Platforms' }),
        ),
      ),
      h(
        'div',
        { class: 'admin-role-card' },
        h(
          'div',
          { class: 'admin-role-card-top' },
          h('strong', { text: meta.label }),
          h('span', { class: 'admin-role-level', text: meta.level }),
        ),
        h('span', { text: meta.shortDesc }),
      ),
      navEl,
      h(
        'div',
        { class: 'ws-sidebar-foot' },
        h(
          'div',
          { class: 'admin-user-chip' },
          h('strong', { text: user?.displayName || user?.username || 'Admin' }),
          h('span', { text: user?.globalHandle || `@${user?.username || ''}` }),
        ),
        h('button', { type: 'button', class: 'btn btn-sm', onclick: onOpenSecurity }, 'Account Security'),
        themeBtn,
        h('button', { type: 'button', class: 'btn btn-sm btn-danger', onclick: onLogout }, 'Sign out'),
      ),
    ),
    h(
      'main',
      { class: 'ws-main' },
      h(
        'header',
        { class: 'ws-header' },
        h('div', { class: 'admin-header-title' }, titleEl, subEl),
        h(
          'div',
          { class: 'ws-header-meta' },
          healthEl,
          h('span', { class: 'role-pill', text: `${meta.label} · ${meta.level}` }),
        ),
      ),
      contentEl,
    ),
  );

  function updatePendingBadge(count) {
    const n = Number(count || 0);
    approvalBadgeEl.textContent = String(n);
    approvalBadgeEl.classList.toggle('hidden', n <= 0);
  }

  async function refreshHealth() {
    try {
      const res = await fetch('/healthz', { credentials: 'same-origin' });
      const data = await res.json();
      healthData = data;
      const ok = res.ok && data.status === 'ok';
      healthEl.className = `status-pill ${ok ? 'pill-success' : 'pill-danger'}`;
      healthEl.textContent = ok ? 'System Online' : 'Needs Attention';
    } catch {
      healthEl.className = 'status-pill pill-danger';
      healthEl.textContent = 'Connection Issue';
    }
  }

  async function ensurePlatforms() {
    try {
      const data = await api.get('/v1/admin/providers');
      platformsCache = data.providers || [];
    } catch {
      platformsCache = [];
    }
    return platformsCache;
  }

  function switchTab(id) {
    const found = allTabs.find((t) => t.id === id);
    if (!found) return;
    activeTab = id;
    titleEl.textContent = found.label;
    subEl.textContent = found.sub;
    for (const [key, btn] of navButtons.entries()) {
      btn.setAttribute('aria-current', String(key === id));
    }
    renderTab();
  }

  async function renderTab() {
    contentEl.replaceChildren(emptyState('Loading…'));
    try {
      if (activeTab === 'overview') await renderOverview();
      else if (activeTab === 'platforms') await renderPlatforms();
      else if (activeTab === 'people') await renderPeopleAndChats();
      else if (activeTab === 'reports') await renderSafetyReports();
      else if (activeTab === 'reviews') await renderMessageReviews();
      else if (activeTab === 'history') await renderActivityHistory();
      else if (activeTab === 'approvals') await renderApprovals();
      else if (activeTab === 'team') await renderAdminTeam();
    } catch (err) {
      contentEl.replaceChildren(
        h('div', { class: 'ws-card' }, h('p', { class: 'muted', text: err.message || 'Could not load this section right now.' })),
      );
    }
  }

  function renderNestedAccessMap() {
    const buildLevel = (idx) => {
      const lvl = HIERARCHY_LEVELS[idx];
      const stateClass = lvl.rank === rank ? 'is-current' : lvl.rank < rank ? 'is-included' : 'is-locked';
      const stateLabel = lvl.rank === rank ? 'Your role' : lvl.rank < rank ? 'Included' : 'Higher level';
      const statePillClass = lvl.rank === rank ? 'nest-state-current' : lvl.rank < rank ? 'nest-state-included' : 'nest-state-locked';
      return h(
        'div',
        { class: `nest-box ${stateClass}` },
        h(
          'div',
          { class: 'nest-head' },
          h('div', { class: 'nest-title' }, h('strong', { text: lvl.title }), h('span', { class: 'small muted', text: lvl.level })),
          h('span', { class: `nest-state-pill ${statePillClass}`, text: stateLabel }),
        ),
        h('p', { class: 'nest-sub', text: lvl.desc }),
        h('div', { class: 'nest-items' }, ...lvl.items.map((text) => h('span', { class: 'nest-tag', text }))),
        idx + 1 < HIERARCHY_LEVELS.length ? buildLevel(idx + 1) : null,
      );
    };

    return h(
      'section',
      { class: 'ws-card' },
      h(
        'div',
        { class: 'ws-card-head' },
        h('h3', { text: 'How Admin Access Fits Together' }),
        h('span', { class: 'small muted', text: 'Each higher role includes everything inside the levels below it' }),
      ),
      buildLevel(0),
    );
  }

  function clickableKpi(label, value, sub, targetTab) {
    return h(
      'button',
      {
        type: 'button',
        class: 'kpi-card clickable',
        onclick: () => switchTab(targetTab),
      },
      h('span', { class: 'kpi-label', text: label }),
      h('strong', { class: 'kpi-value', text: value }),
      sub ? h('span', { class: 'kpi-sub', text: sub }) : null,
    );
  }

  /* ------------------------------- 1. Overview ------------------------------- */
  async function renderOverview() {
    let windowDays = 30;
    const kpiWrap = h('div', { class: 'kpi-grid' });
    const usageBody = h('div');
    const daysSelect = h(
      'select',
      { class: 'select-input compact', 'aria-label': 'Time range' },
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
          usageBody.replaceChildren(emptyState('No activity recorded yet.'));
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
                  h('th', { text: 'Instant Chat Platform' }),
                  h('th', { text: 'Messages Sent' }),
                  h('th', { text: 'Between Platforms' }),
                  h('th', { text: 'Alerts Delivered' }),
                  h('th', { text: 'File Storage (bytes)' }),
                  h('th', { text: 'Share' }),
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
    updatePendingBadge(overview.pendingLegalRequests);

    const kpis = [
      clickableKpi('Chat Platforms', fmtNum(overview.providers), 'Connected apps', 'platforms'),
      clickableKpi('People', fmtNum(overview.users), 'Across all platforms', 'people'),
      clickableKpi('Conversations', fmtNum(overview.chats), 'Direct, groups & channels', 'people'),
      clickableKpi('Messages', fmtNum(overview.messages), 'Stored safely', 'platforms'),
      kpiCard('Online Now', fmtNum(overview.liveConnections), 'Connected right now'),
    ];
    if (isCompliance) {
      kpis.push(clickableKpi('Safety Reports', fmtNum(overview.openReports), `${fmtNum(overview.resolvedReports)} handled`, 'reports'));
      kpis.push(clickableKpi(
        isMaster ? 'Waiting Approvals' : 'Open Review Requests',
        fmtNum(overview.pendingLegalRequests),
        isMaster ? 'Ready for your decision' : 'Waiting for Master Admin',
        isMaster ? 'approvals' : 'reviews',
      ));
    }
    kpiWrap.replaceChildren(...kpis);

    const quickActions = [];
    if (isMaster) {
      quickActions.push(h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: `Review Approvals (${fmtNum(overview.pendingLegalRequests)})`, onclick: () => switchTab('approvals') }));
      quickActions.push(h('button', { type: 'button', class: 'btn btn-sm', text: 'Manage Admin Team', onclick: () => switchTab('team') }));
    } else if (isSuper) {
      quickActions.push(h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Manage Chat Platforms', onclick: () => switchTab('platforms') }));
      quickActions.push(h('button', { type: 'button', class: 'btn btn-sm', text: 'Handle Safety Reports', onclick: () => switchTab('reports') }));
    } else if (isCompliance) {
      quickActions.push(h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Open Safety Reports', onclick: () => switchTab('reports') }));
      quickActions.push(h('button', { type: 'button', class: 'btn btn-sm', text: 'Message Reviews', onclick: () => switchTab('reviews') }));
    } else {
      quickActions.push(h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'View Chat Platforms', onclick: () => switchTab('platforms') }));
      quickActions.push(h('button', { type: 'button', class: 'btn btn-sm', text: 'Browse People & Chats', onclick: () => switchTab('people') }));
    }

    const welcomeCard = h(
      'section',
      { class: 'role-welcome' },
      h('div', {}, h('h3', { text: `Signed in as ${meta.label} (${meta.level})` }), h('p', { text: meta.welcome })),
      h('div', { class: 'role-welcome-actions' }, ...quickActions),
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
        h('h3', { text: 'Activity by Instant Chat Platform' }),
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
                { label: 'ShortCode', key: 'slug' },
                { label: 'Platform', key: 'name' },
                { label: 'MessagesSent', key: 'messagesSent' },
                { label: 'BetweenPlatforms', key: 'crossAppMessages' },
                { label: 'AlertsDelivered', key: 'webhookDeliveries' },
                { label: 'StorageBytes', key: 'storageBytes' },
              ],
              `speedy-platform-activity-${windowDays}d.csv`,
            ),
          }),
          h('button', {
            type: 'button',
            class: 'btn btn-sm',
            text: 'Export JSON',
            onclick: () => downloadJson({ windowDays, exportedAt: new Date().toISOString(), platforms: lastRows }, `speedy-platform-activity-${windowDays}d.json`),
          }),
        ),
      ),
      usageBody,
    );

    const sysNote = healthData
      ? techDetails(
          'System status details',
          h('div', {
            class: 'small muted',
            text: `Version ${healthData.version} · Database: ${healthData.db} · Storage: ${healthData.storage} · Real-time cache: ${healthData.redis ? 'Redis enabled' : 'Single server'} · Private messages remain locked unless Master Admin approves a request.`,
          }),
        )
      : null;

    contentEl.replaceChildren(welcomeCard, kpiWrap, renderNestedAccessMap(), usageCard, sysNote);
    await loadUsage();
  }

  /* ----------------------- 2. Instant Chat Platforms ------------------------ */
  async function renderPlatforms() {
    const secretSlot = h('div');
    const tableSlot = h('div');

    const loadTable = async () => {
      const list = await ensurePlatforms();
      if (!list.length) {
        tableSlot.replaceChildren(emptyState('No Instant Chat Platforms have been added yet.'));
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
                h('th', { text: 'Instant Chat Platform' }),
                h('th', { text: 'Sign-In Method' }),
                h('th', { text: 'Status' }),
                h('th', { text: 'Cross-Platform Chat' }),
                h('th', { text: 'Limits' }),
                isSuper ? h('th', { text: 'Actions' }) : null,
              ),
            ),
            h(
              'tbody',
              {},
              ...list.map((p) =>
                h(
                  'tr',
                  {},
                  h('td', {}, h('strong', { text: p.name }), h('div', { class: 'small muted', text: `${p.domain} · ${p.slug}` })),
                  h('td', {}, pill(friendlyAuthMode(p.authMode), p.authMode === 'byoa' ? 'brand' : 'neutral')),
                  h('td', {}, pill(friendlyStatus(p.status), p.status === 'active' ? 'success' : 'danger')),
                  h('td', {}, pill(p.crossProviderEnabled ? 'Allowed' : 'Blocked', p.crossProviderEnabled ? 'success' : 'warning')),
                  h('td', { class: 'small', text: `${fmtNum(p.rateLimitRpm)} msgs/min · ${fmtNum(p.maxConnections)} live · ${Math.round((p.maxUploadBytes || 0) / 1048576)} MB files` }),
                  isSuper
                    ? h(
                        'td',
                        {},
                        h(
                          'div',
                          { class: 'ws-row-actions' },
                          h('button', { type: 'button', class: 'btn btn-sm', text: 'Edit', onclick: () => openEditPlatformModal(p, loadTable) }),
                          h('button', {
                            type: 'button',
                            class: p.status === 'active' ? 'btn btn-sm btn-danger' : 'btn btn-sm',
                            text: p.status === 'active' ? 'Pause' : 'Resume',
                            onclick: async () => {
                              const next = p.status === 'active' ? 'suspended' : 'active';
                              const ok = await confirmDialog({
                                title: next === 'suspended' ? 'Pause Instant Chat Platform' : 'Resume Instant Chat Platform',
                                message: next === 'suspended'
                                  ? `Pause "${p.name}"? Its users won't be able to connect or send messages until you resume it.`
                                  : `Allow "${p.name}" to connect again?`,
                                confirmText: next === 'suspended' ? 'Pause' : 'Resume',
                                danger: next === 'suspended',
                              });
                              if (!ok) return;
                              try {
                                await api.patch(`/v1/admin/providers/${p.id}`, { status: next });
                                toast(next === 'suspended' ? 'Platform paused' : 'Platform resumed');
                                loadTable();
                              } catch (err) {
                                toastError(err);
                              }
                            },
                          }),
                          h('button', {
                            type: 'button',
                            class: 'btn btn-sm btn-danger',
                            text: 'Disconnect Live',
                            onclick: async () => {
                              const ok = await confirmDialog({
                                title: 'Disconnect live traffic',
                                message: `Sign out all live connections for "${p.name}" right now?`,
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

    const openCreatePlatformModal = () => {
      const slugIn = h('input', { class: 'input', placeholder: 'acme-chat', required: 'true' });
      const nameIn = h('input', { class: 'input', placeholder: 'Acme Chat', required: 'true' });
      const domainIn = h('input', { class: 'input', placeholder: 'acme.chat', required: 'true' });
      const authModeIn = h(
        'select',
        { class: 'select-input' },
        h('option', { value: 'hosted', text: 'Speedy handles sign-in (Recommended)' }),
        h('option', { value: 'byoa', text: 'The app handles its own sign-in' }),
      );
      const originsIn = h('input', { class: 'input', placeholder: 'https://app.acme.chat' });
      const webhookIn = h('input', { class: 'input', placeholder: 'https://api.acme.chat/events' });
      const rpmIn = h('input', { class: 'input', type: 'number', value: '600', min: '10' });
      const connIn = h('input', { class: 'input', type: 'number', value: '10000', min: '10' });
      const uploadMbIn = h('input', { class: 'input', type: 'number', value: '10', min: '1', max: '100' });
      const retentionIn = h('input', { class: 'input', type: 'number', placeholder: 'Keep forever if empty' });
      const crossIn = h('input', { type: 'checkbox', checked: true });
      const sandboxIn = h('input', { type: 'checkbox' });
      const errEl = h('span', { class: 'field-error' });

      const ref = openModal({
        title: 'Add Instant Chat Platform',
        wide: true,
        body: h(
          'div',
          { class: 'ws-form-grid' },
          h('label', { class: 'field' }, h('span', { text: 'Platform Name' }), nameIn),
          h('label', { class: 'field' }, h('span', { text: 'Short Code' }), slugIn),
          h('label', { class: 'field' }, h('span', { text: 'Domain' }), domainIn),
          h('label', { class: 'field' }, h('span', { text: 'Sign-In Method' }), authModeIn),
          h('label', { class: 'field' }, h('span', { text: 'Messages per Minute' }), rpmIn),
          h('label', { class: 'field' }, h('span', { text: 'Max Live Connections' }), connIn),
          h('label', { class: 'field' }, h('span', { text: 'Max File Size (MB)' }), uploadMbIn),
          h('label', { class: 'field' }, h('span', { text: 'Keep Messages (days)' }), retentionIn),
          h('label', { class: 'field ws-form-full' }, h('span', { text: 'Allowed Website Addresses (comma-separated)' }), originsIn),
          h('label', { class: 'field ws-form-full' }, h('span', { text: 'Event Callback Address (optional)' }), webhookIn),
          h('label', { class: 'toggle-row' }, crossIn, 'Can chat with other platforms'),
          h('label', { class: 'toggle-row' }, sandboxIn, 'Mark as test environment'),
          h('div', { class: 'ws-form-full' }, errEl),
        ),
        footer: [
          h('button', { type: 'button', class: 'btn btn-ghost', text: 'Cancel', onclick: () => ref.close() }),
          h('button', {
            type: 'button',
            class: 'btn btn-primary',
            text: 'Add Platform',
            onclick: async () => {
              errEl.textContent = '';
              try {
                const payload = {
                  slug: slugIn.value.trim(),
                  name: nameIn.value.trim(),
                  domain: domainIn.value.trim(),
                  authMode: authModeIn.value,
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
                    title: `"${res.provider.name}" added — save these connection keys now`,
                    note: 'These keys are shown only once for security. Copy them to a safe place.',
                    items: [
                      { label: 'Live Key', value: res.apiKey },
                      { label: 'Test Key', value: res.sandboxKey },
                      { label: 'Signing Key', value: res.webhookSecret },
                    ],
                  }),
                );
                toast('Instant Chat Platform added');
                loadTable();
              } catch (err) {
                errEl.textContent = err.details?.[0]?.message || err.message;
              }
            },
          }),
        ],
      });
    };

    const openEditPlatformModal = (p, onDone) => {
      const nameIn = h('input', { class: 'input', value: p.name });
      const authIn = h(
        'select',
        { class: 'select-input' },
        h('option', { value: 'hosted', text: 'Speedy handles sign-in', selected: p.authMode === 'hosted' }),
        h('option', { value: 'byoa', text: 'The app handles its own sign-in', selected: p.authMode === 'byoa' }),
      );
      const rpmIn = h('input', { class: 'input', type: 'number', value: String(p.rateLimitRpm || 600) });
      const connIn = h('input', { class: 'input', type: 'number', value: String(p.maxConnections || 10000) });
      const uploadMbIn = h('input', { class: 'input', type: 'number', value: String(Math.round((p.maxUploadBytes || 10485760) / 1048576)) });
      const maxGrpIn = h('input', { class: 'input', type: 'number', value: String(p.maxGroupMembers || 256) });
      const retentionIn = h('input', { class: 'input', type: 'number', value: p.retentionDays ? String(p.retentionDays) : '' });
      const crossIn = h('input', { type: 'checkbox', checked: Boolean(p.crossProviderEnabled) });
      const flagInputs = {};
      for (const f of FEATURE_OPTIONS) {
        flagInputs[f.key] = h('input', { type: 'checkbox', checked: p.featureFlags?.[f.key] !== false });
      }
      const errEl = h('span', { class: 'field-error' });

      const ref = openModal({
        title: `Edit ${p.name}`,
        wide: true,
        body: h(
          'div',
          { class: 'ws-form-grid' },
          h('label', { class: 'field' }, h('span', { text: 'Platform Name' }), nameIn),
          h('label', { class: 'field' }, h('span', { text: 'Sign-In Method' }), authIn),
          h('label', { class: 'field' }, h('span', { text: 'Messages per Minute' }), rpmIn),
          h('label', { class: 'field' }, h('span', { text: 'Max Live Connections' }), connIn),
          h('label', { class: 'field' }, h('span', { text: 'Max File Size (MB)' }), uploadMbIn),
          h('label', { class: 'field' }, h('span', { text: 'Max Group Size' }), maxGrpIn),
          h('label', { class: 'field' }, h('span', { text: 'Keep Messages (days)' }), retentionIn),
          h('div', { class: 'ws-form-full' }, h('label', { class: 'toggle-row' }, crossIn, 'Allow chat with other platforms')),
          h(
            'div',
            { class: 'ws-form-full' },
            h('div', { class: 'small muted', text: 'Enabled features' }),
            h('div', { class: 'toggle-grid' }, ...FEATURE_OPTIONS.map((f) => h('label', { class: 'toggle-row' }, flagInputs[f.key], f.label))),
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
                for (const f of FEATURE_OPTIONS) featureFlags[f.key] = flagInputs[f.key].checked;
                await api.patch(`/v1/admin/providers/${p.id}`, {
                  name: nameIn.value.trim(),
                  authMode: authIn.value,
                  rateLimitRpm: Number(rpmIn.value),
                  maxConnections: Number(connIn.value),
                  maxUploadBytes: Number(uploadMbIn.value) * 1024 * 1024,
                  maxGroupMembers: Number(maxGrpIn.value),
                  retentionDays: retentionIn.value ? Number(retentionIn.value) : null,
                  crossProviderEnabled: crossIn.checked,
                  featureFlags,
                });
                toast('Platform settings saved');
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
      !isSuper ? h('div', { class: 'ws-note', text: 'View-only list: Super Admin and Master Admin can add, edit, pause, or disconnect Instant Chat Platforms.' }) : null,
      secretSlot,
      h(
        'section',
        { class: 'ws-card' },
        h(
          'div',
          { class: 'ws-card-head' },
          h('h3', { text: 'Connected Instant Chat Platforms' }),
          h(
            'div',
            { class: 'ws-card-actions' },
            h('button', { type: 'button', class: 'btn btn-sm', text: 'Refresh', onclick: loadTable }),
            isSuper ? h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: '+ Add Platform', onclick: openCreatePlatformModal }) : null,
          ),
        ),
        tableSlot,
      ),
    );
    await loadTable();
  }

  /* ---------------------------- 3. People & Chats ---------------------------- */
  async function renderPeopleAndChats() {
    const platforms = await ensurePlatforms();
    let subView = 'people';

    const peopleBtn = h('button', { type: 'button', class: 'subtab', role: 'tab', 'aria-selected': 'true', text: 'People' });
    const chatsBtn = h('button', { type: 'button', class: 'subtab', role: 'tab', 'aria-selected': 'false', text: 'Conversations' });
    const viewSlot = h('div');

    const userSearch = h('input', { class: 'input', placeholder: 'Search name, handle, or email…' });
    const userPlatSel = h(
      'select',
      { class: 'select-input compact' },
      h('option', { value: '', text: 'All platforms' }),
      ...platforms.map((p) => h('option', { value: p.id, text: `${p.name}` })),
    );
    const usersTableSlot = h('div');

    const chatSearch = h('input', { class: 'input', placeholder: 'Search chat name or ID…' });
    const chatPlatSel = h(
      'select',
      { class: 'select-input compact' },
      h('option', { value: '', text: 'All platforms' }),
      ...platforms.map((p) => h('option', { value: p.id, text: p.name })),
    );
    const chatCrossChk = h('input', { type: 'checkbox' });
    const chatsTableSlot = h('div');

    const loadUsers = async () => {
      const params = new URLSearchParams();
      if (userSearch.value.trim()) params.set('q', userSearch.value.trim());
      if (userPlatSel.value) params.set('providerId', userPlatSel.value);
      const data = await api.get(`/v1/admin/users?${params.toString()}`);
      const users = data.users || [];
      if (!users.length) {
        usersTableSlot.replaceChildren(emptyState('No people matched your search.'));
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
              h('tr', {}, h('th', { text: 'Person' }), h('th', { text: 'Chat Platform' }), h('th', { text: 'Role' }), h('th', { text: 'Status' }), h('th', { text: 'Last Active' }), isSuper ? h('th', { text: 'Actions' }) : null),
            ),
            h(
              'tbody',
              {},
              ...users.map((u) =>
                h(
                  'tr',
                  {},
                  h('td', {}, h('strong', { text: u.displayName }), h('div', { class: 'small muted', text: u.globalHandle || `@${u.username}` })),
                  h('td', { class: 'small', text: platforms.find((p) => p.id === u.providerId)?.name || fmtShortId(u.providerId) }),
                  h('td', {}, pill(ROLE_DISPLAY[u.role] || 'User', roleBadgeTone(u.role))),
                  h('td', {}, pill(u.disabled ? 'Paused' : 'Active', u.disabled ? 'danger' : 'success')),
                  h('td', { class: 'small', text: fmtDate(u.lastSeenAt) }),
                  isSuper
                    ? h(
                        'td',
                        {},
                        h(
                          'div',
                          { class: 'ws-row-actions' },
                          h('button', {
                            type: 'button',
                            class: u.disabled ? 'btn btn-sm' : 'btn btn-sm btn-danger',
                            text: u.disabled ? 'Restore' : 'Pause',
                            onclick: async () => {
                              try {
                                await api.post(`/v1/admin/users/${u.id}/disable`, { disabled: !u.disabled });
                                toast(u.disabled ? 'Account restored' : 'Account paused');
                                loadUsers();
                              } catch (err) {
                                toastError(err);
                              }
                            },
                          }),
                          h('button', {
                            type: 'button',
                            class: 'btn btn-sm',
                            text: 'Sign out',
                            onclick: async () => {
                              try {
                                await api.post(`/v1/admin/users/${u.id}/disconnect`, {});
                                toast('User signed out everywhere');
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

    const loadChats = async () => {
      const params = new URLSearchParams();
      if (chatSearch.value.trim()) params.set('q', chatSearch.value.trim());
      if (chatPlatSel.value) params.set('providerId', chatPlatSel.value);
      if (chatCrossChk.checked) params.set('crossProvider', 'true');
      const data = await api.get(`/v1/admin/chats?${params.toString()}`);
      const chats = data.chats || [];
      if (!chats.length) {
        chatsTableSlot.replaceChildren(emptyState('No conversations matched your filter.'));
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
              h('tr', {}, h('th', { text: 'Conversation' }), h('th', { text: 'Type' }), h('th', { text: 'Chat Platforms' }), h('th', { text: 'Size' }), h('th', { text: 'Status' }), h('th', { text: 'Actions' })),
            ),
            h(
              'tbody',
              {},
              ...chats.map((c) =>
                h(
                  'tr',
                  {},
                  h('td', {}, h('strong', { text: c.title || 'Private Conversation' }), h('div', { class: 'small muted', text: `ID: ${fmtShortId(c.id, 14)}` })),
                  h('td', {}, pill(friendlyChatType(c.type), 'neutral'), c.isCrossProvider ? ' ' : '', c.isCrossProvider ? pill('Across platforms', 'brand') : null, ' ', pill(friendlyStatus(c.consentStatus), c.consentStatus === 'pending' ? 'warning' : 'success')),
                  h('td', { class: 'small', text: (c.providers || []).map((p) => p.name || p.domain).join(', ') || '—' }),
                  h('td', { class: 'small', text: `${fmtNum(c.seq)} msgs · ${fmtNum(c.memberCount)} people` }),
                  h('td', {}, pill(c.frozen ? 'Locked' : 'Open', c.frozen ? 'danger' : 'success')),
                  h(
                    'td',
                    {},
                    h(
                      'div',
                      { class: 'ws-row-actions' },
                      h('button', { type: 'button', class: 'btn btn-sm', text: 'Copy ID', onclick: () => copyText(c.id, 'Conversation ID copied') }),
                      isSuper
                        ? h('button', {
                            type: 'button',
                            class: c.frozen ? 'btn btn-sm' : 'btn btn-sm btn-danger',
                            text: c.frozen ? 'Unlock' : 'Lock',
                            onclick: async () => {
                              try {
                                await api.post(`/v1/admin/chats/${c.id}/freeze`, { frozen: !c.frozen });
                                toast(c.frozen ? 'Conversation unlocked' : 'Conversation locked');
                                loadChats();
                              } catch (err) {
                                toastError(err);
                              }
                            },
                          })
                        : null,
                      isCompliance
                        ? h('button', {
                            type: 'button',
                            class: 'btn btn-sm',
                            text: 'Check Integrity',
                            onclick: async () => {
                              try {
                                const report = await api.get(`/v1/custody/verify/${c.id}`);
                                openModal({
                                  title: report.intact ? 'Conversation looks untampered' : 'Integrity issue found',
                                  wide: true,
                                  body: [
                                    h(
                                      'div',
                                      { class: `check-banner ${report.intact ? 'ok' : 'warn'}` },
                                      h(
                                        'div',
                                        {},
                                        h('strong', { text: report.intact ? 'All checked messages are intact.' : 'One or more message records need review.' }),
                                        h('span', { text: `Checked ${fmtNum(report.verifiedHashedMessages || 0)} message records without reading any message text.` }),
                                      ),
                                    ),
                                    techDetails('Technical verification report', h('div', { class: 'ws-result-box', text: JSON.stringify(report, null, 2) })),
                                  ],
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

    const drawSub = () => {
      peopleBtn.setAttribute('aria-selected', String(subView === 'people'));
      chatsBtn.setAttribute('aria-selected', String(subView === 'chats'));
      if (subView === 'people') {
        viewSlot.replaceChildren(
          h(
            'section',
            { class: 'ws-card' },
            h(
              'div',
              { class: 'ws-card-head' },
              h('h3', { text: 'People Directory' }),
              h(
                'div',
                { class: 'ws-card-actions' },
                userSearch,
                userPlatSel,
                h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Search', onclick: loadUsers }),
              ),
            ),
            isMaster ? h('div', { class: 'small muted', text: 'To change admin team roles, open Master Controls → Admin Team.' }) : null,
            usersTableSlot,
          ),
        );
      } else {
        viewSlot.replaceChildren(
          h(
            'section',
            { class: 'ws-card' },
            h(
              'div',
              { class: 'ws-card-head' },
              h('h3', { text: 'Conversations Directory' }),
              h(
                'div',
                { class: 'ws-card-actions' },
                chatSearch,
                chatPlatSel,
                h('label', { class: 'toggle-row' }, chatCrossChk, 'Across platforms only'),
                h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Filter', onclick: loadChats }),
              ),
            ),
            h('div', { class: 'ws-note', text: 'For privacy, message text is never displayed here. Only basic conversation info is shown.' }),
            chatsTableSlot,
          ),
        );
      }
    };

    peopleBtn.addEventListener('click', () => {
      subView = 'people';
      drawSub();
    });
    chatsBtn.addEventListener('click', () => {
      subView = 'chats';
      drawSub();
    });

    contentEl.replaceChildren(h('div', { class: 'subtabs', role: 'tablist' }, peopleBtn, chatsBtn), viewSlot);
    drawSub();
    await Promise.all([loadUsers(), loadChats()]);
  }

  /* ---------------------------- 4. Safety Reports ---------------------------- */
  async function renderSafetyReports() {
    const platforms = await ensurePlatforms();
    const statusSel = h(
      'select',
      { class: 'select-input compact' },
      h('option', { value: 'open', text: 'Open', selected: true }),
      h('option', { value: 'resolved', text: 'Handled' }),
      h('option', { value: 'dismissed', text: 'Dismissed' }),
      h('option', { value: 'all', text: 'All' }),
    );
    const platSel = h(
      'select',
      { class: 'select-input compact' },
      h('option', { value: '', text: 'All platforms' }),
      ...platforms.map((p) => h('option', { value: p.id, text: p.name })),
    );
    const crossChk = h('input', { type: 'checkbox' });
    const listSlot = h('div');

    const load = async () => {
      const params = new URLSearchParams({ status: statusSel.value });
      if (platSel.value) params.set('providerId', platSel.value);
      const data = await api.get(`/v1/admin/reports?${params.toString()}`);
      let reports = data.reports || [];
      if (crossChk.checked) reports = reports.filter((r) => r.crossProvider);
      if (!reports.length) {
        listSlot.replaceChildren(emptyState('No safety reports match this filter.'));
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
              pill(friendlyStatus(r.status), r.status === 'open' ? 'danger' : 'success'),
              r.crossProvider ? pill('Across platforms', 'brand') : null,
              h('span', { class: 'small muted', text: `Reported by ${r.reporter || 'unknown'} · ${fmtDate(r.createdAt)}` }),
            ),
            h('p', { class: 'report-body', text: r.messagePreview || '(no message text attached)' }),
            r.details ? h('p', { class: 'small muted', text: r.details }) : null,
            r.status === 'open' && isSuper
              ? h(
                  'div',
                  { class: 'report-actions' },
                  h('button', { type: 'button', class: 'btn btn-sm', text: 'Dismiss', onclick: () => resolve(r.id, 'dismiss') }),
                  h('button', { type: 'button', class: 'btn btn-sm', text: 'Remove Message', onclick: () => resolve(r.id, 'remove-message') }),
                  h('button', { type: 'button', class: 'btn btn-sm btn-danger', text: 'Pause Author', onclick: () => resolve(r.id, 'disable-user') }),
                )
              : r.resolution
                ? h('div', { class: 'small muted', text: `Result: ${String(r.resolution).replace(/_/g, ' ')}` })
                : null,
          ),
        ),
      );
    };

    const resolve = async (id, action) => {
      try {
        await api.post(`/v1/admin/reports/${id}/resolve`, { action });
        toast('Safety report updated');
        load();
      } catch (err) {
        toastError(err);
      }
    };

    contentEl.replaceChildren(
      !isSuper ? h('div', { class: 'ws-note', text: 'View-only mode: Super Admin or Master Admin resolves or dismisses open safety reports.' }) : null,
      h(
        'section',
        { class: 'ws-card' },
        h(
          'div',
          { class: 'ws-card-head' },
          h('h3', { text: 'Safety Reports Across All Platforms' }),
          h(
            'div',
            { class: 'ws-card-actions' },
            statusSel,
            platSel,
            h('label', { class: 'toggle-row' }, crossChk, 'Across platforms only'),
            h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Apply', onclick: load }),
          ),
        ),
        listSlot,
      ),
    );
    await load();
  }

  /* --------------------------- 5. Message Reviews ---------------------------- */
  async function renderMessageReviews() {
    const verifyChatIn = h('input', { class: 'input', placeholder: 'Paste Conversation ID' });
    const verifyOut = h('div');

    const reqChatIn = h('input', { class: 'input', placeholder: 'Conversation ID' });
    const reqCaseIn = h('input', { class: 'input', placeholder: 'CASE-2026-001' });
    const reqFromIn = h('input', { class: 'input', type: 'number', placeholder: 'Optional start #' });
    const reqToIn = h('input', { class: 'input', type: 'number', placeholder: 'Optional end #' });
    const reqDurIn = h('input', { class: 'input', type: 'number', value: '120', min: '15', max: '480' });
    const reqReasonIn = h('textarea', { class: 'textarea', placeholder: 'Why do you need access? (min 10 characters)' });

    const requestsSlot = h('div');
    const grantsSlot = h('div');
    const exportsSlot = h('div');
    const pubKeySlot = h('div');

    const bundleJsonIn = h('textarea', { class: 'textarea', placeholder: 'Paste exported report JSON to check authenticity' });
    const bundleOut = h('div');

    const loadAll = async () => {
      const [reqs, grants, exps, pubKey] = await Promise.all([
        api.get('/v1/custody/requests?status=all'),
        api.get('/v1/custody/grants'),
        api.get('/v1/custody/exports'),
        api.get('/v1/custody/public-key'),
      ]);

      const requestRows = reqs.requests || [];
      updatePendingBadge(requestRows.filter((r) => r.status === 'pending').length);

      pubKeySlot.replaceChildren(
        h('div', { class: 'small muted', text: `Key: ${pubKey.keyId}${pubKey.ephemeral ? ' (temporary)' : ''}` }),
        h('pre', { class: 'code-block', text: pubKey.publicKeyPem }),
      );

      requestsSlot.replaceChildren(
        requestRows.length
          ? h(
              'div',
              { class: 'ws-table-wrap' },
              h(
                'table',
                { class: 'ws-table' },
                h('thead', {}, h('tr', {}, h('th', { text: 'Case' }), h('th', { text: 'Conversation' }), h('th', { text: 'Requested By' }), h('th', { text: 'Time Limit' }), h('th', { text: 'Status' }))),
                h(
                  'tbody',
                  {},
                  ...requestRows.map((r) =>
                    h(
                      'tr',
                      {},
                      h('td', {}, h('strong', { text: r.caseReference }), h('div', { class: 'small muted', text: r.reason })),
                      h('td', { class: 'small', text: fmtShortId(r.chatId, 14) }),
                      h('td', { class: 'small', text: r.requesterHandle || fmtShortId(r.requestedBy) }),
                      h('td', { class: 'small', text: `${r.durationMinutes} min` }),
                      h('td', {}, pill(friendlyStatus(r.status), r.status === 'approved' ? 'success' : r.status === 'pending' ? 'warning' : 'danger')),
                    ),
                  ),
                ),
              ),
            )
          : emptyState('No private message review requests yet.'),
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
                h('thead', {}, h('tr', {}, h('th', { text: 'Case' }), h('th', { text: 'Conversation' }), h('th', { text: 'Expires' }), h('th', { text: 'Downloads' }), h('th', { text: 'Status' }), canExportReport ? h('th', { text: 'Export' }) : null)),
                h(
                  'tbody',
                  {},
                  ...grantRows.map((g) =>
                    h(
                      'tr',
                      {},
                      h('td', {}, h('strong', { text: g.caseReference })),
                      h('td', { class: 'small', text: fmtShortId(g.chatId, 14) }),
                      h('td', { class: 'small', text: fmtDate(g.expiresAt) }),
                      h('td', { text: fmtNum(g.usesCount) }),
                      h('td', {}, pill(g.active ? 'Active' : g.revokedAt ? 'Revoked' : 'Expired', g.active ? 'success' : 'danger')),
                      canExportReport
                        ? h(
                            'td',
                            {},
                            g.active && g.granteeId === user?.id
                              ? h(
                                  'div',
                                  { class: 'ws-row-actions' },
                                  h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Download JSON', onclick: () => runExport(g.id, 'json', g.caseReference) }),
                                  h('button', { type: 'button', class: 'btn btn-sm', text: 'Printable HTML', onclick: () => runExport(g.id, 'html', g.caseReference) }),
                                )
                              : h('span', { class: 'small muted', text: g.active ? 'Assigned to another admin' : '—' }),
                          )
                        : null,
                    ),
                  ),
                ),
              ),
            )
          : emptyState('No approved permissions yet.'),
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
                h('thead', {}, h('tr', {}, h('th', { text: 'Case' }), h('th', { text: 'Messages' }), h('th', { text: 'Saved On' }), h('th', { text: 'Verification Stamp' }))),
                h(
                  'tbody',
                  {},
                  ...exportRows.map((e) =>
                    h(
                      'tr',
                      {},
                      h('td', {}, h('strong', { text: e.caseReference })),
                      h('td', { text: fmtNum(e.messageCount) }),
                      h('td', { class: 'small', text: fmtDate(e.createdAt) }),
                      h('td', {}, h('code', { text: fmtShortId(e.bundleSha256, 16) })),
                    ),
                  ),
                ),
              ),
            )
          : emptyState('No case reports saved yet.'),
      );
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
          downloadBlob(html, `case-report-${caseRef}.html`, 'text/html;charset=utf-8');
        } else {
          const envelope = await api.post('/v1/custody/exports', { grantId, format: 'json' });
          downloadJson(envelope, `case-report-${caseRef}.json`);
        }
        toast('Case report saved and downloaded');
        loadAll();
      } catch (err) {
        toastError(err);
      }
    };

    contentEl.replaceChildren(
      h('div', { class: 'ws-note', text: 'Private messages stay locked by default. Checking integrity never displays message text. Viewing or downloading a private chat requires approval from Master Admin.' }),
      h(
        'div',
        { class: 'ws-split' },
        h(
          'section',
          { class: 'ws-card' },
          h('h3', { text: 'Check If a Chat Was Changed' }),
          h('p', { class: 'small muted', text: 'Confirms message records are untouched without showing what was written.' }),
          h(
            'div',
            { class: 'ws-toolbar' },
            verifyChatIn,
            h('button', {
              type: 'button',
              class: 'btn btn-sm btn-primary',
              text: 'Check Now',
              onclick: async () => {
                try {
                  const res = await api.get(`/v1/custody/verify/${encodeURIComponent(verifyChatIn.value.trim())}`);
                  verifyOut.replaceChildren(
                    h(
                      'div',
                      { class: `check-banner ${res.intact ? 'ok' : 'warn'}` },
                      h(
                        'div',
                        {},
                        h('strong', { text: res.intact ? 'Verified — nothing has been altered.' : 'Warning — check technical report.' }),
                        h('span', { text: `${fmtNum(res.verifiedHashedMessages || 0)} message records checked.` }),
                      ),
                    ),
                    techDetails('See raw verification report', h('div', { class: 'ws-result-box', text: JSON.stringify(res, null, 2) })),
                  );
                } catch (err) {
                  verifyOut.replaceChildren(h('span', { class: 'field-error', text: err.message }));
                }
              },
            }),
          ),
          verifyOut,
        ),
        canRequestReview
          ? h(
              'section',
              { class: 'ws-card' },
              h('h3', { text: 'Request Permission to Review a Chat' }),
              h(
                'div',
                { class: 'ws-form-grid' },
                h('label', { class: 'field' }, h('span', { text: 'Conversation ID' }), reqChatIn),
                h('label', { class: 'field' }, h('span', { text: 'Case Reference' }), reqCaseIn),
                h('label', { class: 'field' }, h('span', { text: 'From Message # (optional)' }), reqFromIn),
                h('label', { class: 'field' }, h('span', { text: 'To Message # (optional)' }), reqToIn),
                h('label', { class: 'field' }, h('span', { text: 'Access Duration (minutes)' }), reqDurIn),
                h('label', { class: 'field ws-form-full' }, h('span', { text: 'Reason' }), reqReasonIn),
              ),
              h('button', {
                type: 'button',
                class: 'btn btn-sm btn-primary',
                text: 'Send to Master Admin',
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
                    toast('Request sent to Master Admin');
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
              h('h3', { text: 'Approval Decisions' }),
              h('p', { class: 'small muted', text: 'As Master Admin, review pending requests and revoke active permissions in Master Controls → Approvals. No single person can request and self-approve the same chat.' }),
              h('div', {}, h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Go to Approvals', onclick: () => switchTab('approvals') })),
            ),
      ),
      h('section', { class: 'ws-card' }, h('div', { class: 'ws-card-head' }, h('h3', { text: 'Review Requests' }), h('button', { type: 'button', class: 'btn btn-sm', text: 'Refresh', onclick: loadAll })), requestsSlot),
      h('section', { class: 'ws-card' }, h('h3', { text: 'Approved Permissions' }), grantsSlot),
      h('section', { class: 'ws-card' }, h('h3', { text: 'Saved Case Reports' }), exportsSlot),
      techDetails(
        'Advanced verification tools (public key & report checker)',
        h(
          'div',
          { class: 'ws-split' },
          h('div', {}, h('div', { class: 'small muted', text: 'Public signing key' }), pubKeySlot),
          h(
            'div',
            { class: 'field' },
            h('span', { text: 'Check a downloaded report JSON' }),
            bundleJsonIn,
            h('button', {
              type: 'button',
              class: 'btn btn-sm btn-primary',
              text: 'Verify File',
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
      ),
    );
    await loadAll();
  }

  /* --------------------------- 6. Activity History --------------------------- */
  async function renderActivityHistory() {
    const platforms = await ensurePlatforms();
    const platSel = h(
      'select',
      { class: 'select-input compact' },
      h('option', { value: '', text: 'All platforms' }),
      ...platforms.map((p) => h('option', { value: p.id, text: p.name })),
    );
    const actionIn = h('input', { class: 'input', placeholder: 'Filter by event code (optional)' });
    const limitIn = h('select', { class: 'select-input compact' }, ...['50', '100', '250', '500'].map((n) => h('option', { value: n, text: `${n} latest`, selected: n === '100' })));
    const tableSlot = h('div');
    let entries = [];

    const load = async () => {
      const params = new URLSearchParams({ limit: limitIn.value });
      if (platSel.value) params.set('providerId', platSel.value);
      if (actionIn.value.trim()) params.set('action', actionIn.value.trim());
      const data = await api.get(`/v1/admin/audit-log?${params.toString()}`);
      entries = data.entries || [];
      if (!entries.length) {
        tableSlot.replaceChildren(emptyState('No activity found for this filter.'));
        return;
      }
      tableSlot.replaceChildren(
        h(
          'div',
          { class: 'ws-table-wrap' },
          h(
            'table',
            { class: 'ws-table' },
            h('thead', {}, h('tr', {}, h('th', { text: 'When' }), h('th', { text: 'What Happened' }), h('th', { text: 'Done By' }), h('th', { text: 'Chat Platform' }), h('th', { text: 'Details' }))),
            h(
              'tbody',
              {},
              ...entries.map((e) =>
                h(
                  'tr',
                  {},
                  h('td', { class: 'small', text: fmtDate(e.createdAt) }),
                  h('td', {}, h('strong', { text: friendlyAction(e.action) }), h('div', { class: 'small muted', text: e.action })),
                  h('td', {}, pill(ROLE_DISPLAY[e.actorRole] || e.actorRole || 'System', roleBadgeTone(e.actorRole))),
                  h('td', { class: 'small', text: platforms.find((p) => p.id === e.providerId)?.name || 'All / System' }),
                  h('td', { class: 'small', text: e.meta ? JSON.stringify(e.meta).slice(0, 80) : '—' }),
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
          h('h3', { text: 'Permanent Activity History' }),
          h(
            'div',
            { class: 'ws-card-actions' },
            platSel,
            actionIn,
            limitIn,
            h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Apply', onclick: load }),
            h('button', {
              type: 'button',
              class: 'btn btn-sm',
              text: 'Export CSV',
              onclick: () => downloadCsv(
                entries,
                [
                  { label: 'When', get: (r) => new Date(Number(r.createdAt)).toISOString() },
                  { label: 'Summary', get: (r) => friendlyAction(r.action) },
                  { label: 'EventCode', key: 'action' },
                  { label: 'Role', key: 'actorRole' },
                  { label: 'PlatformId', key: 'providerId' },
                  { label: 'Hash', key: 'entryHash' },
                  { label: 'Details', get: (r) => (r.meta ? JSON.stringify(r.meta) : '') },
                ],
                'speedy-activity-history.csv',
              ),
            }),
            h('button', {
              type: 'button',
              class: 'btn btn-sm',
              text: 'Export JSON',
              onclick: () => downloadJson(entries, 'speedy-activity-history.json'),
            }),
          ),
        ),
        tableSlot,
      ),
    );
    await load();
  }

  /* ----------------------- 7. Approvals (Master Admin) ----------------------- */
  async function renderApprovals() {
    const pendingSlot = h('div');
    const grantsSlot = h('div');

    const openDecisionModal = (reqRow, decision) => {
      const noteIn = h('input', { class: 'input', placeholder: 'Optional note explaining your decision' });
      const totpIn = h('input', { class: 'input', placeholder: '6-digit authenticator code (if turned on)', inputmode: 'numeric', maxlength: '16' });
      const errEl = h('span', { class: 'field-error' });
      const dModal = openModal({
        title: `${decision === 'approve' ? 'Approve' : 'Deny'} request — ${reqRow.caseReference}`,
        body: [
          h('p', { class: 'small muted', text: `Requested by ${reqRow.requesterHandle || 'Admin'} · Access window: ${reqRow.durationMinutes} min` }),
          decision === 'approve' ? h('label', { class: 'field' }, h('span', { text: '6-digit security code (if enabled on your account)' }), totpIn) : null,
          h('label', { class: 'field' }, h('span', { text: 'Note' }), noteIn),
          errEl,
        ],
        footer: [
          h('button', { type: 'button', class: 'btn btn-ghost', text: 'Cancel', onclick: () => dModal.close() }),
          h('button', {
            type: 'button',
            class: `btn ${decision === 'approve' ? 'btn-primary' : 'btn-danger'}`,
            text: decision === 'approve' ? 'Approve Request' : 'Deny Request',
            onclick: async () => {
              errEl.textContent = '';
              try {
                await api.post(`/v1/custody/requests/${reqRow.id}/decide`, {
                  decision,
                  note: noteIn.value.trim() || undefined,
                  totpCode: totpIn.value.trim() || undefined,
                });
                toast(decision === 'approve' ? 'Request approved' : 'Request denied');
                dModal.close();
                load();
              } catch (err) {
                errEl.textContent = err.message;
              }
            },
          }),
        ],
      });
    };

    const load = async () => {
      const [reqs, grants] = await Promise.all([
        api.get('/v1/custody/requests?status=all'),
        api.get('/v1/custody/grants'),
      ]);
      const allReqs = reqs.requests || [];
      const pending = allReqs.filter((r) => r.status === 'pending');
      updatePendingBadge(pending.length);

      pendingSlot.replaceChildren(
        pending.length
          ? h(
              'div',
              { class: 'ws-table-wrap' },
              h(
                'table',
                { class: 'ws-table' },
                h('thead', {}, h('tr', {}, h('th', { text: 'Case' }), h('th', { text: 'Requested By' }), h('th', { text: 'Reason' }), h('th', { text: 'Duration' }), h('th', { text: 'Decision' }))),
                h(
                  'tbody',
                  {},
                  ...pending.map((r) =>
                    h(
                      'tr',
                      {},
                      h('td', {}, h('strong', { text: r.caseReference }), h('div', { class: 'small muted', text: `Chat ${fmtShortId(r.chatId, 12)}` })),
                      h('td', { class: 'small', text: r.requesterHandle || fmtShortId(r.requestedBy) }),
                      h('td', { class: 'small', text: r.reason }),
                      h('td', { class: 'small', text: `${r.durationMinutes} min` }),
                      h(
                        'td',
                        {},
                        h(
                          'div',
                          { class: 'ws-row-actions' },
                          h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Approve', onclick: () => openDecisionModal(r, 'approve') }),
                          h('button', { type: 'button', class: 'btn btn-sm btn-danger', text: 'Deny', onclick: () => openDecisionModal(r, 'deny') }),
                        ),
                      ),
                    ),
                  ),
                ),
              ),
            )
          : emptyState('No requests are waiting for your approval right now.'),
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
                h('thead', {}, h('tr', {}, h('th', { text: 'Case' }), h('th', { text: 'Conversation' }), h('th', { text: 'Expires' }), h('th', { text: 'Downloads' }), h('th', { text: 'Status' }), h('th', { text: 'Control' }))),
                h(
                  'tbody',
                  {},
                  ...grantRows.map((g) =>
                    h(
                      'tr',
                      {},
                      h('td', {}, h('strong', { text: g.caseReference })),
                      h('td', { class: 'small', text: fmtShortId(g.chatId, 14) }),
                      h('td', { class: 'small', text: fmtDate(g.expiresAt) }),
                      h('td', { text: fmtNum(g.usesCount) }),
                      h('td', {}, pill(g.active ? 'Active' : g.revokedAt ? 'Revoked' : 'Expired', g.active ? 'success' : 'danger')),
                      h(
                        'td',
                        {},
                        g.active
                          ? h('button', {
                              type: 'button',
                              class: 'btn btn-sm btn-danger',
                              text: 'Revoke Now',
                              onclick: async () => {
                                try {
                                  await api.post(`/v1/custody/grants/${g.id}/revoke`, {});
                                  toast('Permission revoked');
                                  load();
                                } catch (err) {
                                  toastError(err);
                                }
                              },
                            })
                          : h('span', { class: 'small muted', text: 'Closed' }),
                      ),
                    ),
                  ),
                ),
              ),
            )
          : emptyState('No approved permissions recorded yet.'),
      );
    };

    contentEl.replaceChildren(
      h('div', { class: 'ws-note', text: 'Only Master Admin can approve, deny, or revoke private chat review permissions. Nobody can approve their own request.' }),
      h('section', { class: 'ws-card' }, h('div', { class: 'ws-card-head' }, h('h3', { text: 'Waiting for Your Decision' }), h('button', { type: 'button', class: 'btn btn-sm', text: 'Refresh', onclick: load })), pendingSlot),
      h('section', { class: 'ws-card' }, h('h3', { text: 'Active & Past Permissions' }), grantsSlot),
    );
    await load();
  }

  /* ----------------------- 8. Admin Team (Master Admin) ---------------------- */
  async function renderAdminTeam() {
    const summarySlot = h('div', { class: 'team-summary-grid' });
    const teamSlot = h('div');
    const searchIn = h('input', { class: 'input', placeholder: 'Find any user to promote (name or email)…' });
    const searchSlot = h('div');

    const openRoleModal = (u, onSaved) => {
      const sel = h(
        'select',
        { class: 'select-input' },
        ...ASSIGNABLE_ROLES.map((opt) => h('option', { value: opt.value, text: opt.label, selected: opt.value === u.role })),
      );
      const rModal = openModal({
        title: `Change role — ${u.displayName}`,
        body: [
          h('p', { class: 'small muted', text: `${u.globalHandle || u.username}. Each higher role automatically includes access to the levels below it.` }),
          h('label', { class: 'field' }, h('span', { text: 'Admin role' }), sel),
        ],
        footer: [
          h('button', { type: 'button', class: 'btn btn-ghost', text: 'Cancel', onclick: () => rModal.close() }),
          h('button', {
            type: 'button',
            class: 'btn btn-primary',
            text: 'Save Role',
            onclick: async () => {
              try {
                await api.patch(`/v1/admin/users/${u.id}/role`, { role: sel.value });
                toast('Admin role updated');
                rModal.close();
                onSaved();
              } catch (err) {
                toastError(err);
              }
            },
          }),
        ],
      });
    };

    const loadTeam = async () => {
      const data = await api.get('/v1/admin/users?adminsOnly=true');
      const members = (data.users || []).sort((a, b) => (ROLE_META[b.role]?.rank || 0) - (ROLE_META[a.role]?.rank || 0));

      const counts = { master_admin: 0, super_admin: 0, compliance_officer: 0, platform_support: 0 };
      for (const m of members) {
        if (counts[m.role] !== undefined) counts[m.role] += 1;
      }

      summarySlot.replaceChildren(
        ...HIERARCHY_LEVELS.map((lvl) =>
          h(
            'div',
            { class: 'team-summary-card' },
            h('strong', { text: lvl.title }),
            h('div', { class: 'count', text: String(counts[lvl.id] || 0) }),
            h('span', { text: lvl.level }),
          ),
        ),
      );

      teamSlot.replaceChildren(
        members.length
          ? h(
              'div',
              { class: 'ws-table-wrap' },
              h(
                'table',
                { class: 'ws-table' },
                h('thead', {}, h('tr', {}, h('th', { text: 'Admin' }), h('th', { text: 'Role' }), h('th', { text: 'Access Level' }), h('th', { text: 'Status' }), h('th', { text: 'Action' }))),
                h(
                  'tbody',
                  {},
                  ...members.map((u) =>
                    h(
                      'tr',
                      {},
                      h('td', {}, h('strong', { text: u.displayName }), h('div', { class: 'small muted', text: u.globalHandle || `@${u.username}` })),
                      h('td', {}, pill(ROLE_DISPLAY[u.role] || u.role, roleBadgeTone(u.role))),
                      h('td', { class: 'small', text: ROLE_META[u.role]?.level || '—' }),
                      h('td', {}, pill(u.disabled ? 'Paused' : 'Active', u.disabled ? 'danger' : 'success')),
                      h('td', {}, h('button', { type: 'button', class: 'btn btn-sm', text: 'Change Role', onclick: () => openRoleModal(u, loadTeam) })),
                    ),
                  ),
                ),
              ),
            )
          : emptyState('No admin team accounts found.'),
      );
    };

    const runPromoteSearch = async () => {
      const q = searchIn.value.trim();
      if (!q) {
        searchSlot.replaceChildren();
        return;
      }
      const data = await api.get(`/v1/admin/users?q=${encodeURIComponent(q)}`);
      const users = (data.users || []).slice(0, 10);
      if (!users.length) {
        searchSlot.replaceChildren(emptyState('No matching accounts found.'));
        return;
      }
      searchSlot.replaceChildren(
        h(
          'div',
          { class: 'ws-table-wrap' },
          h(
            'table',
            { class: 'ws-table' },
            h('thead', {}, h('tr', {}, h('th', { text: 'Account' }), h('th', { text: 'Current Role' }), h('th', { text: 'Action' }))),
            h(
              'tbody',
              {},
              ...users.map((u) =>
                h(
                  'tr',
                  {},
                  h('td', {}, h('strong', { text: u.displayName }), h('div', { class: 'small muted', text: u.globalHandle || `@${u.username}` })),
                  h('td', {}, pill(ROLE_DISPLAY[u.role] || 'User', roleBadgeTone(u.role))),
                  h('td', {}, h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Assign Role', onclick: () => openRoleModal(u, () => { loadTeam(); runPromoteSearch(); }) })),
                ),
              ),
            ),
          ),
        ),
      );
    };

    contentEl.replaceChildren(
      h('div', { class: 'ws-note', text: 'Only Master Admin can assign or change admin roles. Every higher level automatically includes all tools inside the levels below it.' }),
      summarySlot,
      h('section', { class: 'ws-card' }, h('div', { class: 'ws-card-head' }, h('h3', { text: 'Current Admin Team' }), h('button', { type: 'button', class: 'btn btn-sm', text: 'Refresh', onclick: loadTeam })), teamSlot),
      h(
        'section',
        { class: 'ws-card' },
        h(
          'div',
          { class: 'ws-card-head' },
          h('h3', { text: 'Promote Someone to Admin' }),
          h('div', { class: 'ws-card-actions' }, searchIn, h('button', { type: 'button', class: 'btn btn-sm btn-primary', text: 'Search', onclick: runPromoteSearch })),
        ),
        searchSlot,
      ),
    );
    await loadTeam();
  }

  refreshHealth();
  renderTab();

  return { el, refresh: () => renderTab() };
}
