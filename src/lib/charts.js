// Pure helpers for gadgets/charts (no Forge imports, unit-testable).

export const MAX_GADGETS = 6;
export const CHART_ISSUE_CAP = 1000;
export const GADGET_TYPES = ['pie', 'donut', 'bar', 'hbar', 'stacked', 'timeline'];
export const PERIODS = ['day', 'week', 'month'];
// Pie/donut: the default palette starts repeating colors around 9–10 slices (seen on the sandbox).
const MAX_SLICES = { pie: 8, donut: 8, bar: 15, hbar: 15 };
const STACK_X = 10;
const STACK_SERIES = 8;
const MAX_BUCKETS = 60;
export const OTHER = 'Other';
export const MAX_CONDITIONS = 3;
export const MAX_CONDITION_VALUES = 50;
export const CONDITION_OPS = ['in', 'notIn'];
export const NONE = 'None';

export class GadgetInputError extends Error {}

/**
 * Standard group-by fields. `fields` = Jira fields to request; `extract` returns the value(s) of one issue.
 * `requestType` needs the site-specific field id, passed in via ctx.
 */
export const STANDARD_FIELDS = {
  workType: { label: 'Work type', fields: ['issuetype'], extract: (f) => f.issuetype?.name },
  status: { label: 'Status', fields: ['status'], extract: (f) => f.status?.name },
  statusCategory: { label: 'Status category', fields: ['status'], extract: (f) => f.status?.statusCategory?.name },
  priority: { label: 'Priority', fields: ['priority'], extract: (f) => f.priority?.name },
  requestType: {
    label: 'Request type',
    fields: (ctx) => (ctx.requestTypeField ? [ctx.requestTypeField] : []),
    extract: (f, ctx) => (ctx.requestTypeField ? f[ctx.requestTypeField]?.requestType?.name : undefined),
  },
  reporter: { label: 'Reporter', fields: ['reporter'], extract: (f) => f.reporter?.displayName },
  assignee: { label: 'Assignee', fields: ['assignee'], extract: (f) => f.assignee?.displayName ?? 'Unassigned' },
  project: { label: 'Project', fields: ['project'], extract: (f) => f.project?.name },
  resolution: { label: 'Resolution', fields: ['resolution'], extract: (f) => f.resolution?.name ?? 'Unresolved' },
  createdMonth: { label: 'Created (month)', fields: ['created'], extract: (f) => f.created?.slice(0, 7) },
};

/** Generic value extraction for custom fields (select, multi-select, cascading, user, labels, text, number). */
export function customFieldValues(raw) {
  if (raw === null || raw === undefined || raw === '') return [NONE];
  if (Array.isArray(raw)) {
    const vals = raw.flatMap((v) => customFieldValues(v)).filter((v) => v !== NONE);
    return vals.length ? vals : [NONE];
  }
  if (typeof raw === 'object') {
    const base = raw.value ?? raw.name ?? raw.displayName ?? raw.key ?? raw.title;
    if (base === undefined) return [NONE];
    return [raw.child?.value ? `${base} › ${raw.child.value}` : String(base)];
  }
  return [String(raw)];
}

/** Resolve a field id (standard key or custom field id) to { label, fields, values(issueFields) }. */
export function resolveField(id, ctx) {
  const std = STANDARD_FIELDS[id];
  if (std) {
    const fields = typeof std.fields === 'function' ? std.fields(ctx) : std.fields;
    return {
      label: std.label,
      fields,
      values: (f) => {
        const v = std.extract(f, ctx);
        return [v === undefined || v === null || v === '' ? NONE : String(v)];
      },
    };
  }
  const custom = (ctx.customFields ?? []).find((c) => c.id === id);
  if (!custom) return null;
  return { label: custom.name, fields: [id], values: (f) => customFieldValues(f[id]) };
}

/** Validate a gadget list against the allowed field ids. */
export function normaliseGadgets(gadgets, allowedFieldIds) {
  if (gadgets === undefined || gadgets === null) return [];
  if (!Array.isArray(gadgets)) throw new GadgetInputError('Invalid gadget list.');
  if (gadgets.length > MAX_GADGETS) throw new GadgetInputError(`At most ${MAX_GADGETS} gadgets per filter.`);
  const allowed = new Set(allowedFieldIds);
  return gadgets.map((g, i) => {
    const n = i + 1;
    if (!GADGET_TYPES.includes(g?.type)) throw new GadgetInputError(`Gadget ${n}: unknown chart type.`);
    const out = { id: typeof g.id === 'string' && g.id ? g.id.slice(0, 64) : `g${n}`, type: g.type };
    if (g.type === 'timeline') {
      out.period = PERIODS.includes(g.period) ? g.period : 'week';
    } else {
      if (!allowed.has(g.field)) throw new GadgetInputError(`Gadget ${n}: choose a field to group by.`);
      out.field = g.field;
      if (g.type === 'stacked') {
        if (!allowed.has(g.field2)) throw new GadgetInputError(`Gadget ${n}: choose a second field.`);
        if (g.field2 === g.field) throw new GadgetInputError(`Gadget ${n}: pick two different fields.`);
        out.field2 = g.field2;
      }
    }
    const conditions = normaliseConditions(g.conditions, allowed, n);
    if (conditions.length) out.conditions = conditions;
    return out;
  });
}

/**
 * Per-gadget conditions, e.g. [{ field: 'status', op: 'notIn', values: ['Closed'] }] (AND-combined).
 * They are applied while counting, on tickets the viewer may already see, so they can only narrow a chart.
 */
export function normaliseConditions(conditions, allowed, n = 1) {
  if (conditions === undefined || conditions === null) return [];
  if (!Array.isArray(conditions)) throw new GadgetInputError(`Gadget ${n}: invalid conditions.`);
  if (conditions.length > MAX_CONDITIONS) {
    throw new GadgetInputError(`Gadget ${n}: at most ${MAX_CONDITIONS} conditions.`);
  }
  return conditions.map((c) => {
    if (!allowed.has(c?.field)) throw new GadgetInputError(`Gadget ${n}: choose a field for each condition.`);
    if (!CONDITION_OPS.includes(c.op)) throw new GadgetInputError(`Gadget ${n}: invalid condition.`);
    if (!Array.isArray(c.values) || !c.values.length) {
      throw new GadgetInputError(`Gadget ${n}: choose at least one value for each condition.`);
    }
    if (c.values.length > MAX_CONDITION_VALUES) {
      throw new GadgetInputError(`Gadget ${n}: at most ${MAX_CONDITION_VALUES} values per condition.`);
    }
    const values = [...new Set(c.values.filter((v) => typeof v === 'string').map((v) => v.slice(0, 200)))];
    if (!values.length) throw new GadgetInputError(`Gadget ${n}: invalid condition values.`);
    return { field: c.field, op: c.op, values };
  });
}

/** Keep only issues matching all conditions. */
export function applyConditions(issues, conditions, ctx) {
  if (!conditions?.length) return issues;
  const resolved = conditions.map((c) => ({ ...c, f: resolveField(c.field, ctx), set: new Set(c.values) }));
  return issues.filter(({ fields }) =>
    resolved.every((c) => {
      if (!c.f) return true; // field no longer available: ignore the condition
      const has = c.f.values(fields).some((v) => c.set.has(v));
      return c.op === 'in' ? has : !has;
    }),
  );
}

/** Human-readable condition text, e.g. 'Status is not Closed, Done'. */
export function describeConditions(conditions, ctx) {
  return (conditions ?? [])
    .map((c) => `${resolveField(c.field, ctx)?.label ?? c.field} ${c.op === 'in' ? 'is' : 'is not'} ${c.values.join(', ')}`)
    .join(' and ');
}

/** Distinct values of a field in the given issues, most frequent first (for the condition editor). */
export function distinctValues(issues, fieldId, ctx, limit = 100) {
  const f = resolveField(fieldId, ctx);
  if (!f) return [];
  return [...countMap(issues, f.values).entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([value, count]) => ({ value, count }));
}

/** Jira fields needed to compute all gadgets. */
export function requiredFields(gadgets, ctx) {
  const set = new Set(['project', 'security']);
  for (const g of gadgets) {
    if (g.type === 'timeline') {
      set.add('created');
      set.add('resolutiondate');
      (g.conditions ?? []).forEach((c) => resolveField(c.field, ctx)?.fields.forEach((f) => set.add(f)));
      continue;
    }
    for (const id of [g.field, g.field2, ...(g.conditions ?? []).map((c) => c.field)].filter(Boolean)) {
      resolveField(id, ctx)?.fields.forEach((f) => set.add(f));
    }
  }
  return [...set];
}

function countMap(issues, valuesOf) {
  const m = new Map();
  for (const issue of issues) {
    for (const v of new Set(valuesOf(issue.fields))) m.set(v, (m.get(v) ?? 0) + 1);
  }
  return m;
}

/** Sorted [{label, value}] with the tail folded into "Other". */
export function topCounts(map, limit) {
  const sorted = [...map.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (sorted.length <= limit) return sorted.map(([label, value]) => ({ label, value }));
  const head = sorted.slice(0, limit - 1).map(([label, value]) => ({ label, value }));
  const rest = sorted.slice(limit - 1).reduce((s, [, v]) => s + v, 0);
  return [...head, { label: OTHER, value: rest }];
}

function bucketOf(iso, period) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  if (period === 'month') return `${y}-${m}`;
  if (period === 'day') return `${y}-${m}-${String(d.getUTCDate()).padStart(2, '0')}`;
  const monday = new Date(Date.UTC(y, d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7)));
  return monday.toISOString().slice(0, 10);
}

function nextBucket(key, period) {
  if (period === 'month') {
    const [y, m] = key.split('-').map(Number);
    return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
  }
  const d = new Date(`${key}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + (period === 'day' ? 1 : 7));
  return d.toISOString().slice(0, 10);
}

/** Created vs resolved per period. Returns rows {x, y, series} for a LineChart. */
export function timeline(issues, period) {
  const created = new Map();
  const resolved = new Map();
  for (const { fields: f } of issues) {
    const c = f.created && bucketOf(f.created, period);
    if (c) created.set(c, (created.get(c) ?? 0) + 1);
    const r = f.resolutiondate && bucketOf(f.resolutiondate, period);
    if (r) resolved.set(r, (resolved.get(r) ?? 0) + 1);
  }
  const keys = [...created.keys(), ...resolved.keys()].sort();
  if (!keys.length) return { rows: [], truncated: false };
  const all = [];
  for (let k = keys[0]; k <= keys[keys.length - 1]; k = nextBucket(k, period)) all.push(k);
  const truncated = all.length > MAX_BUCKETS;
  const shown = truncated ? all.slice(-MAX_BUCKETS) : all;
  const rows = shown.flatMap((x) => [
    { x, y: created.get(x) ?? 0, series: 'Created' },
    { x, y: resolved.get(x) ?? 0, series: 'Resolved' },
  ]);
  return { rows, truncated };
}

/** Compute one gadget's chart data from already-visibility-filtered issues. */
export function computeGadget(gadget, issues, ctx) {
  const result = computeGadgetCore(gadget, applyConditions(issues, gadget.conditions, ctx), ctx);
  if (!gadget.conditions?.length) return result;
  const only = `Only tickets where ${describeConditions(gadget.conditions, ctx)}.`;
  return { ...result, note: result.note ? `${only} ${result.note}` : only };
}

function computeGadgetCore(gadget, issues, ctx) {
  if (gadget.type === 'timeline') {
    const { rows, truncated } = timeline(issues, gadget.period);
    return {
      ...gadget,
      title: `Created vs resolved (per ${gadget.period})`,
      rows,
      note: truncated ? `Showing the last ${MAX_BUCKETS} ${gadget.period}s.` : null,
    };
  }
  const f1 = resolveField(gadget.field, ctx);
  if (!f1) return { ...gadget, title: 'Unknown field', rows: [], note: 'This field is no longer available.' };

  if (gadget.type === 'stacked') {
    const f2 = resolveField(gadget.field2, ctx);
    if (!f2) return { ...gadget, title: 'Unknown field', rows: [], note: 'This field is no longer available.' };
    const xTop = new Set(topCounts(countMap(issues, f1.values), STACK_X).map((r) => r.label));
    const sTop = new Set(topCounts(countMap(issues, f2.values), STACK_SERIES).map((r) => r.label));
    const cells = new Map();
    for (const { fields } of issues) {
      for (const xv of new Set(f1.values(fields))) {
        const x = xTop.has(xv) ? xv : OTHER;
        for (const sv of new Set(f2.values(fields))) {
          const s = sTop.has(sv) ? sv : OTHER;
          const k = `${x}\u0000${s}`;
          cells.set(k, (cells.get(k) ?? 0) + 1);
        }
      }
    }
    const rows = [...cells.entries()]
      .map(([k, y]) => {
        const [x, series] = k.split('\u0000');
        return { x, series, y };
      })
      .sort((a, b) => a.x.localeCompare(b.x) || a.series.localeCompare(b.series));
    return { ...gadget, title: `${f1.label} by ${f2.label}`, rows, note: null };
  }

  const counts = topCounts(countMap(issues, f1.values), MAX_SLICES[gadget.type]);
  const rows = counts.map((r) => ({ key: r.label, label: r.label, value: r.value, x: r.label, y: r.value }));
  return { ...gadget, title: f1.label, rows, note: null };
}
