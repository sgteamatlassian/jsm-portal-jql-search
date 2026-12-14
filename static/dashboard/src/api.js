import { invoke, router } from '@forge/bridge';

/** invoke() that never throws: errors come back as { error }. */
export const call = async (name, payload) => {
  try {
    return (await invoke(name, payload)) ?? {};
  } catch (e) {
    return { error: 'The request failed. Please try again.' };
  }
};

// --- A ticket in a new browser tab -------------------------------------------------------------------------
// The read-only ticket view has no address of its own. So the key is left in the browser's storage and a
// portal page is opened in a new tab; there the app's footer module (index.jsx, TabOpener) picks the key up
// and opens the view. Both frames are this same resource, so they share the storage.
const HANDOFF_KEY = 'open-ticket';
const HANDOFF_MAX_AGE_MS = 60000;
const tabContext = { viewAs: '', home: '/servicedesk/customer/portals' };
/** Reporting tells here which organization is viewed and which portal page a new tab should load. */
export const setTabContext = (next) => Object.assign(tabContext, next);

// Several tickets can be clicked before their tabs have loaded, so the keys wait in a list; every new tab
// takes the oldest one that is still fresh.
const readHandoffs = () => {
  const list = JSON.parse(window.localStorage.getItem(HANDOFF_KEY) || '[]');
  return (Array.isArray(list) ? list : []).filter((h) => h && Date.now() - h.at <= HANDOFF_MAX_AGE_MS);
};

export const openInNewTab = (key) => {
  try {
    window.localStorage.setItem(HANDOFF_KEY, JSON.stringify([...readHandoffs(), { key, viewAs: tabContext.viewAs, at: Date.now() }]));
  } catch {
    return; // no storage: nothing to hand over
  }
  // The key in the address is for the reader only (tab, history, bookmarks show which ticket it is); the
  // portal ignores it and the app can't read it, the handover above is what opens the ticket.
  router.open(`${tabContext.home}?ticket=${encodeURIComponent(key)}`).catch(() => {});
};

/** The ticket a new tab was opened for, once: { key, viewAs } or null. */
export const takeHandoff = () => {
  try {
    const [first, ...rest] = readHandoffs();
    if (rest.length) window.localStorage.setItem(HANDOFF_KEY, JSON.stringify(rest));
    else window.localStorage.removeItem(HANDOFF_KEY);
    if (!first || typeof first.key !== 'string' || !/^[A-Z][A-Z0-9_]*-\d+$/.test(first.key)) return null;
    return { key: first.key, viewAs: typeof first.viewAs === 'string' ? first.viewAs : '' };
  } catch {
    return null;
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
