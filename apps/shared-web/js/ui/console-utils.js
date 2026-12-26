/** Shared utilities for the Admin Console and Developer Portal (strict CSP safe). */
import { h, icon } from '../dom.js';
import { toast } from './toast.js';

export function downloadBlob(content, filename, mime = 'application/json;charset=utf-8') {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export function downloadJson(data, filename) {
  downloadBlob(JSON.stringify(data, null, 2), filename, 'application/json;charset=utf-8');
}

function csvCell(value) {
  const raw = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  // Neutralise spreadsheet formula injection for exported operational data.
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function downloadCsv(rows, columns, filename) {
  const header = columns.map((c) => csvCell(c.label)).join(',');
  const body = rows.map((row) => columns.map((c) => csvCell(typeof c.get === 'function' ? c.get(row) : row[c.key])).join(','));
  downloadBlob([header, ...body].join('\n'), filename, 'text/csv;charset=utf-8');
}

export async function copyText(text, label = 'Copied to clipboard') {
  try {
    await navigator.clipboard.writeText(String(text));
    toast(label);
  } catch {
    toast('Could not copy automatically — select and copy manually', { type: 'error' });
  }
}

export function fmtDate(ts) {
  if (!ts) return '—';
  const d = new Date(Number(ts));
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleString();
}

export function fmtNum(n) {
  return Number(n || 0).toLocaleString();
}

export function fmtShortId(id, len = 10) {
  if (!id) return '—';
  const s = String(id);
  return s.length > len ? `${s.slice(0, len)}…` : s;
}

export function pill(label, tone = 'neutral') {
  return h('span', { class: `status-pill pill-${tone}`, text: String(label) });
}

export function kpiCard(label, value, sub = '') {
  return h(
    'div',
    { class: 'kpi-card' },
    h('span', { class: 'kpi-label', text: label }),
    h('span', { class: 'kpi-value', text: String(value) }),
    sub ? h('span', { class: 'kpi-sub', text: sub }) : null,
  );
}

/** Displays newly rotated/created secrets ONCE with copy buttons and dismiss. */
export function secretBanner({ title, note, items, onDismiss }) {
  const wrap = h(
    'div',
    { class: 'secret-banner', role: 'alert' },
    h(
      'div',
      { class: 'secret-banner-head' },
      h('span', { class: 'icon-slot', html: icon('key') }),
      h('strong', { text: title }),
      h('button', {
        type: 'button',
        class: 'icon-btn',
        'aria-label': 'Dismiss secret banner',
        html: icon('x'),
        onclick: () => {
          wrap.remove();
          onDismiss?.();
        },
      }),
    ),
    note ? h('p', { class: 'small muted', text: note }) : null,
    h(
      'div',
      { class: 'secret-items' },
      ...items
        .filter((item) => item && item.value)
        .map((item) =>
          h(
            'div',
            { class: 'secret-item' },
            h('span', { class: 'small muted', text: item.label }),
            h('code', { class: 'secret-code', text: item.value }),
            h('button', {
              type: 'button',
              class: 'btn btn-sm',
              onclick: () => copyText(item.value, `${item.label} copied`),
            }, 'Copy'),
          ),
        ),
    ),
  );
  return wrap;
}

export function emptyState(text) {
  return h('div', { class: 'ws-empty', text });
}
