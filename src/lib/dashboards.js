// Dashboards: a name + ordered gadgets. Each gadget carries its OWN copy of the JQL (taken from a filter
// when it is added), so a published dashboard keeps working when the source filter changes or is deleted.
// Gadgets are a "Filter results" table or one of the chart types from charts.js.
// Whoever opens a dashboard runs every gadget with their own scope; storing a dashboard never widens access.
// Pure helpers, no Forge imports, unit-testable.
import { GADGET_TYPES, GadgetInputError, normaliseGadgets } from './charts.js';
import { splitCustomerJql } from './jql.js';

export const MAX_DASHBOARD_GADGETS = 12;
export const MAX_DASHBOARDS_PER_USER = 30;
export const MAX_SHARED_DASHBOARDS = 300;
export const MAX_COLUMNS = 20;
export const PAGE_SIZES = [10, 20, 50];
const MAX_NAME = 80;
const MAX_TITLE = 80;

export class DashboardInputError extends Error {}

/**
 * Standard table columns. `fields`: Jira fields to request; `sort`: JQL ORDER BY field (null = not sortable).
 * Value shapes (see cellValue): text, date, user, list, status, type, links.
 */
export const STANDARD_COLUMNS = {
  type: { label: 'Work type', fields: ['issuetype'], sort: 'issuetype' },
  key: { label: 'Key', fields: [], sort: 'key' },
  summary: { label: 'Summary', fields: ['summary'], sort: 'summary' },
  priority: { label: 'Priority', fields: ['priority'], sort: 'priority' },
  status: { label: 'Status', fields: ['status'], sort: 'status' },
  requestType: { label: 'Request type', fields: (ctx) => (ctx.requestTypeField ? [ctx.requestTypeField] : []), sort: null },
  created: { label: 'Created', fields: ['created'], sort: 'created' },
  updated: { label: 'Updated', fields: ['updated'], sort: 'updated' },
  resolved: { label: 'Resolved', fields: ['resolutiondate'], sort: 'resolved' },
  dueDate: { label: 'Due', fields: ['duedate'], sort: 'due' },
  reporter: { label: 'Reporter', fields: ['reporter'], sort: 'reporter' },
  assignee: { label: 'Assignee', fields: ['assignee'], sort: 'assignee' },
  resolution: { label: 'Resolution', fields: ['resolution'], sort: 'resolution' },
  project: { label: 'Project', fields: ['project'], sort: 'project' },
  fixVersions: { label: 'Fix versions', fields: ['fixVersions'], sort: 'fixVersion' },
  components: { label: 'Components', fields: ['components'], sort: 'component' },
  labels: { label: 'Labels', fields: ['labels'], sort: null },
  links: { label: 'Links', fields: ['issuelinks'], sort: null },
};

export const DEFAULT_COLUMNS = [
  'type', 'key', 'summary', 'priority', 'status', 'created', 'updated', 'assignee', 'fixVersions', 'components', 'links', 'labels',
];

/** Always requested: needed for the visibility re-check, links and icons. */
export const BASE_FIELDS = ['security', 'project', 'issuetype', 'status'];

/** Columns a viewer may pick: standard + admin-approved custom fields ({ id, name }). */
export function availableColumns(ctx) {
  return [
    ...Object.entries(STANDARD_COLUMNS)
      .filter(([id]) => id !== 'requestType' || ctx.requestTypeField)
      .map(([id, c]) => ({ id, label: c.label, sortable: Boolean(c.sort) })),
    ...(ctx.customFields ?? []).map((c) => ({ id: c.id, label: c.name, sortable: true, ...(c.asset ? { asset: true } : {}) })),
  ];
}

const isCustomColumn = (id, ctx) => (ctx.customFields ?? []).some((c) => c.id === id);
const isAssetColumn = (id, ctx) => (ctx.customFields ?? []).some((c) => c.id === id && c.asset);

/** Names of an asset field's values, one per asset: ['AEGIS', 'UPAM']. */
export function assetValueNames(raw) {
  if (raw === null || raw === undefined || raw === '') return [];
  return (Array.isArray(raw) ? raw : [raw]).map(customCell).filter(Boolean);
}

/** JQL ORDER BY for a validated sort, built only from the whitelist above. */
export function orderByFor(sort, ctx) {
  if (!sort?.column) return null;
  const dir = sort.dir === 'asc' ? 'ASC' : 'DESC';
  const std = STANDARD_COLUMNS[sort.column];
  if (std?.sort) return `${std.sort} ${dir}`;
  const m = /^customfield_(\d+)$/.exec(sort.column);
  if (m && isCustomColumn(sort.column, ctx)) return `cf[${m[1]}] ${dir}`;
  return null;
}

/** Jira fields needed to render the given columns. */
export function tableFields(columns, ctx) {
  const out = new Set(BASE_FIELDS);
  for (const id of columns) {
    const std = STANDARD_COLUMNS[id];
    if (std) (typeof std.fields === 'function' ? std.fields(ctx) : std.fields).forEach((f) => out.add(f));
    else if (isCustomColumn(id, ctx)) out.add(id);
  }
  return [...out];
}

const names = (arr) => (arr ?? []).map((x) => x?.name ?? x?.value).filter(Boolean);

/** Plain value of one custom field for a table cell (select, multi, cascading, user, number, text, date). */
export function customCell(raw) {
  if (raw === null || raw === undefined || raw === '') return '';
  if (Array.isArray(raw)) return raw.map(customCell).filter(Boolean).join(', ');
  if (typeof raw === 'object') {
    if (raw.type === 'doc') return adfToText(raw).slice(0, 300);
    const base = raw.value ?? raw.name ?? raw.displayName ?? raw.key ?? raw.title ?? '';
    return raw.child?.value ? `${base} › ${raw.child.value}` : String(base);
  }
  return String(raw);
}

/** Atlassian Document Format → plain text (paragraphs as lines). */
export function adfToText(node) {
  if (!node || typeof node !== 'object') return '';
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'mention') return node.attrs?.text ?? '';
  if (node.type === 'emoji') return node.attrs?.text ?? node.attrs?.shortName ?? '';
  if (node.type === 'inlineCard') return node.attrs?.url ?? '';
  const inner = (node.content ?? []).map(adfToText).join('');
  return ['paragraph', 'heading', 'listItem', 'codeBlock', 'blockquote', 'rule'].includes(node.type) ? `${inner}\n` : inner;
}

/** Cell value for one column of one issue (links are resolved by the caller). */
export function cellValue(id, issue, ctx) {
  const f = issue.fields ?? {};
  switch (id) {
    case 'type': return { name: f.issuetype?.name ?? '', id: f.issuetype?.id ?? null };
    case 'key': return issue.key;
    case 'summary': return f.summary ?? '';
    case 'priority': return f.priority?.name ?? '';
    case 'status': return { name: f.status?.name ?? '', category: f.status?.statusCategory?.key ?? '' };
    case 'requestType': return ctx.requestTypeField ? f[ctx.requestTypeField]?.requestType?.name ?? '' : '';
    case 'created': return f.created ?? null;
    case 'updated': return f.updated ?? null;
    case 'resolved': return f.resolutiondate ?? null;
    case 'dueDate': return f.duedate ?? null;
    case 'reporter': return f.reporter?.displayName ?? '';
    case 'assignee': return f.assignee?.displayName ?? '';
    case 'resolution': return f.resolution?.name ?? '';
    case 'project': return f.project?.name ?? '';
    case 'fixVersions': return names(f.fixVersions);
    case 'components': return names(f.components);
    case 'labels': return f.labels ?? [];
    case 'links': return [];
    default:
      if (!isCustomColumn(id, ctx)) return '';
      // Asset fields: one entry per asset, shown as tags.
      return isAssetColumn(id, ctx) ? assetValueNames(f[id]) : customCell(f[id]);
  }
}

/** Linked work items of an issue: [{ key, done }] (visibility is checked by the caller). */
export function linkedIssues(issue) {
  const out = [];
  for (const l of issue.fields?.issuelinks ?? []) {
    const o = l.outwardIssue ?? l.inwardIssue;
    if (o?.key && /^[A-Z][A-Z0-9_]+-\d+$/.test(o.key)) {
      out.push({ key: o.key, done: o.fields?.status?.statusCategory?.key === 'done' });
    }
  }
  return out;
}

/**
 * Linked tickets for the ticket view: [{ key, relation, summary, type: { name, id }, status: { name, category }, done }].
 * `relation` is the link as read from this ticket ("blocks", "is blocked by"). The caller shows only
 * the ones the viewer may see.
 */
export function linkedIssueDetails(issue) {
  const out = [];
  for (const l of issue.fields?.issuelinks ?? []) {
    const o = l.outwardIssue ?? l.inwardIssue;
    if (!o?.key || !/^[A-Z][A-Z0-9_]+-\d+$/.test(o.key)) continue;
    const category = o.fields?.status?.statusCategory?.key ?? '';
    out.push({
      key: o.key,
      relation: (l.outwardIssue ? l.type?.outward : l.type?.inward) ?? '',
      summary: o.fields?.summary ?? '',
      type: { name: o.fields?.issuetype?.name ?? '', id: o.fields?.issuetype?.id ?? null },
      status: { name: o.fields?.status?.name ?? '', category },
      done: category === 'done',
    });
  }
  return out;
}

function cleanJql(jql, where) {
  const s = String(jql ?? '').trim();
  try {
    splitCustomerJql(s);
  } catch (e) {
    throw new DashboardInputError(`${where}: ${e.message}`);
  }
  return s;
}

/** Validate one table gadget's settings. */
export function normaliseTable(g, ctx, where = 'Gadget') {
  const allowed = new Set(availableColumns(ctx).map((c) => c.id));
  const cols = Array.isArray(g.columns) && g.columns.length ? g.columns : DEFAULT_COLUMNS;
  const columns = [...new Set(cols)].filter((c) => allowed.has(c));
  if (!columns.length) throw new DashboardInputError(`${where}: choose at least one column.`);
  if (columns.length > MAX_COLUMNS) throw new DashboardInputError(`${where}: at most ${MAX_COLUMNS} columns.`);
  const sort = g.sort?.column && orderByFor(g.sort, ctx) ? { column: g.sort.column, dir: g.sort.dir === 'asc' ? 'asc' : 'desc' } : null;
  const pageSize = PAGE_SIZES.includes(g.pageSize) ? g.pageSize : 10;
  return { columns, ...(sort ? { sort } : {}), pageSize };
}

/**
 * Validate a whole dashboard. `allowedChartFieldIds` = chart group-by fields (charts.js).
 * Returns { name, gadgets: [{ id, type, title, jql, width, ...type settings }] }.
 */
export function normaliseDashboard({ name, gadgets }, ctx, allowedChartFieldIds) {
  const cleanName = String(name ?? '').trim();
  if (!cleanName) throw new DashboardInputError('Please give the dashboard a name.');
  if (cleanName.length > MAX_NAME) throw new DashboardInputError(`Dashboard names can have at most ${MAX_NAME} characters.`);
  if (gadgets !== undefined && !Array.isArray(gadgets)) throw new DashboardInputError('Invalid gadget list.');
  const list = gadgets ?? [];
  if (list.length > MAX_DASHBOARD_GADGETS) throw new DashboardInputError(`At most ${MAX_DASHBOARD_GADGETS} gadgets per dashboard.`);
  const ids = new Set();
  const out = list.map((g, i) => {
    const where = `Gadget ${i + 1}`;
    let id = typeof g?.id === 'string' && /^[\w-]{1,64}$/.test(g.id) ? g.id : `g${i + 1}`;
    if (ids.has(id)) id = `g${i + 1}-${ids.size}`;
    ids.add(id);
    const title = String(g?.title ?? '').trim().slice(0, MAX_TITLE);
    const base = { id, type: g?.type, title, jql: cleanJql(g?.jql, where), width: g?.width === 'half' ? 'half' : 'full' };
    if (g?.type === 'table') return { ...base, ...normaliseTable(g, ctx, where) };
    if (!GADGET_TYPES.includes(g?.type)) throw new DashboardInputError(`${where}: unknown gadget type.`);
    try {
      const [chart] = normaliseGadgets([{ ...g, id }], allowedChartFieldIds);
      return { ...base, ...chart, id };
    } catch (e) {
      if (e instanceof GadgetInputError) throw new DashboardInputError(e.message.replace(/^Gadget 1/, where));
      throw e;
    }
  });
  return { name: cleanName, gadgets: out };
}
