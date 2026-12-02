import { invoke, router } from '@forge/bridge';

/** invoke() that never throws: errors come back as { error }. */
export const call = async (name, payload) => {
  try {
    return (await invoke(name, payload)) ?? {};
  } catch (e) {
    return { error: 'The request failed. Please try again.' };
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
