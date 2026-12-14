import { invoke, router } from '@forge/bridge';

/** invoke() that never throws: errors come back as { error }. */
export const call = async (name, payload) => {
  try {
    return (await invoke(name, payload)) ?? {};
  } catch (e) {
    return { error: 'The request failed. Please try again.' };
  }
};

/** The link a customer can open to see a ticket in the read-only view (index.jsx, LinkOpener). */
export const customerLink = (siteUrl, key) => {
  const site = String(siteUrl ?? '').replace(/\/$/, '');
  return site ? `${site}/servicedesk/customer/portals?ticket=${encodeURIComponent(key)}` : '';
};

/**
 * Copies text to the clipboard: true if it worked. Inside the app's frame the clipboard is often closed to
 * scripts, so the older way through a selected field is tried as well (pass the field showing the text).
 */
export const copyText = async (text, field) => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // fall through to the selected field
  }
  try {
    if (!field) return false;
    field.focus();
    field.select();
    return document.execCommand('copy');
  } catch {
    return false;
  }
};

export const openUrl = (e, url) => {
  e?.preventDefault();
  if (url) router.navigate(url);
};

export const dateTime = (iso) =>
  iso
    ? new Date(iso).toLocaleString(undefined, {
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : '';

export const dateOnly = (iso) => (iso ? new Date(iso).toLocaleDateString() : '');

export const newId = () => `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const GADGET_TYPES = [
  { value: 'table', label: 'Filter results (table)' },
  { value: 'pie', label: 'Pie chart' },
  { value: 'donut', label: 'Donut chart' },
  { value: 'bar', label: 'Bar chart' },
  { value: 'hbar', label: 'Horizontal bar chart' },
  { value: 'stacked', label: 'Two-dimensional (stacked bar)' },
  { value: 'timeline', label: 'Created vs resolved over time' },
];

export const typeLabel = (t) => GADGET_TYPES.find((o) => o.value === t)?.label ?? t;

/** "2 days ago" for the last week, as Jira shows it; older dates in full. */
export function relativeTime(iso, now = Date.now()) {
  if (!iso) return '';
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return '';
  const minutes = Math.floor((now - then) / 60000);
  const count = (n, unit) => `${n} ${unit}${n === 1 ? '' : 's'} ago`;
  if (minutes < 1) return 'just now';
  if (minutes < 60) return count(minutes, 'minute');
  if (minutes < 60 * 24) return count(Math.floor(minutes / 60), 'hour');
  const days = Math.floor(minutes / (60 * 24));
  if (days === 1) return 'yesterday';
  if (days < 7) return count(days, 'day');
  return new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** "MR" for "Maya Rodriguez". */
export const initials = (name) =>
  String(name ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0])
    .filter((c, i, all) => i === 0 || i === all.length - 1)
    .join('')
    .toUpperCase() || '?';

/** "11 Dec 2026, 16:15", as in Jira's lists. */
export const shortDateTime = (iso) =>
  iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';

/** A stable colour number (0–7) for a person's name, for the initials circle in lists. */
export function nameColour(name) {
  let h = 0;
  for (const ch of String(name ?? '')) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h % 8;
}
