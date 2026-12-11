// Suggestions for the JQL field in Reporting. Pure helpers, no Forge imports; used by the page and by tests.
//
// jqlContext() works out what is being typed at the cursor (a field, an operator, a value, AND/OR, an ORDER BY
// field or direction); suggestionsFor() picks matching entries from the suggestion data the backend sent for
// the viewer; applySuggestion() puts one into the text. Unusual queries (WAS, CHANGED, functions with
// arguments) simply get no suggestion: the field stays a plain text field.

export const MAX_SUGGESTIONS = 12;
export const MAX_VALUES_PER_FIELD = 300;

const EQUALITY = ['=', '!=', 'in', 'not in', 'is', 'is not'];
export const OPERATORS = {
  list: EQUALITY,
  text: ['~', '!~', 'is', 'is not'],
  date: ['>=', '<=', '>', '<', '=', 'is', 'is not'],
  key: ['=', '!=', 'in', 'not in', '>', '>=', '<', '<='],
  any: ['=', '!=', '~', '!~', 'in', 'not in', '>', '>=', '<', '<=', 'is', 'is not'],
};

const DATE_VALUES = ['-1d', '-7d', '-30d', 'startOfDay()', 'startOfWeek()', 'startOfMonth()', 'startOfYear()', 'now()'];

/**
 * System fields offered to customers. `source` names the value list in the suggestion data
 * (see buildSuggestData); `values` are fixed values. People fields are left out on purpose.
 */
export const SYSTEM_FIELDS = [
  { name: 'project', kind: 'list', source: 'projects' },
  { name: 'status', kind: 'list', source: 'statuses' },
  { name: 'statusCategory', kind: 'list', values: ['To Do', 'In Progress', 'Done'] },
  { name: 'issuetype', kind: 'list', source: 'types', aliases: ['type'] },
  { name: 'priority', kind: 'list', source: 'priorities' },
  { name: 'resolution', kind: 'list', source: 'resolutions', extra: ['Unresolved'] },
  { name: 'component', kind: 'list', source: 'components' },
  { name: 'fixVersion', kind: 'list', source: 'versions' },
  { name: 'affectedVersion', kind: 'list', source: 'versions' },
  { name: 'labels', kind: 'list' },
  { name: 'summary', kind: 'text' },
  { name: 'description', kind: 'text' },
  { name: 'text', kind: 'text' },
  { name: 'key', kind: 'key', aliases: ['issuekey', 'issue', 'id'] },
  { name: 'created', kind: 'date', values: DATE_VALUES },
  { name: 'updated', kind: 'date', values: DATE_VALUES },
  { name: 'resolved', kind: 'date', values: DATE_VALUES, aliases: ['resolutiondate'] },
  { name: 'due', kind: 'date', values: DATE_VALUES, aliases: ['duedate'] },
];

const clean = (list, max = MAX_VALUES_PER_FIELD) =>
  [...new Set((list ?? []).map((v) => String(v ?? '').trim()).filter(Boolean))]
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }))
    .slice(0, max);

/**
 * Suggestion data for one viewer: { fields: [{ name, kind, values, aliases }] }.
 * lists: { projects, statuses, types, priorities, resolutions, components, versions } (arrays of names; a missing
 * list means "no value suggestions for that field"). customFields: admin-approved fields [{ id, name, values? }];
 * values are given for asset fields (the assets of the viewer's organization); onlyType names the one work
 * type a field is for (see jqlAllowsWorkType).
 */
export function buildSuggestData({ lists = {}, customFields = [] } = {}) {
  const fields = SYSTEM_FIELDS.map((f) => ({
    name: f.name,
    kind: f.kind,
    aliases: f.aliases ?? [],
    // Fixed values keep their order; lists from Jira are sorted.
    values: f.values ? [...f.values] : [...(f.extra ?? []), ...clean(f.source ? lists[f.source] : [])],
  }));
  const taken = new Set(fields.flatMap((f) => [f.name, ...f.aliases]).map((n) => n.toLowerCase()));
  for (const c of customFields ?? []) {
    const name = String(c?.name ?? '').trim();
    const m = /^customfield_(\d+)$/.exec(String(c?.id ?? ''));
    if (!name || !m || taken.has(name.toLowerCase())) continue;
    taken.add(name.toLowerCase());
    const values = clean(c.values);
    fields.push({ name, kind: values.length ? 'list' : 'any', aliases: [`cf[${m[1]}]`], values, ...(c.onlyType ? { onlyType: String(c.onlyType) } : {}) });
  }
  return { fields };
}

const BARE = /^[A-Za-z0-9_.\-]+$/;
// Values that start with a digit are quoted: Jira would read a bare number as an id, not as a name.
const BARE_VALUE = /^(?:[A-Za-z_][A-Za-z0-9_.]*|-\d+[dwmyh]|[A-Za-z]+\(\))$/;
const RESERVED = new Set(['and', 'or', 'not', 'in', 'is', 'was', 'changed', 'order', 'by', 'empty', 'null', 'asc', 'desc']);
const quote = (s) => `"${String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
/** A field name or value as it must be written in JQL. */
export const jqlWord = (s, value = false) =>
  (value ? BARE_VALUE : BARE).test(s) && !RESERVED.has(String(s).toLowerCase()) ? String(s) : quote(s);

const unquote = (s) => {
  const t = String(s ?? '');
  if (!/^["']/.test(t)) return t;
  const q = t[0];
  const body = t.endsWith(q) && t.length > 1 ? t.slice(1, -1) : t.slice(1);
  return body.replace(/\\(.)/g, '$1');
};

/** Tokens of `text`: { type: 'word' | 'string' | 'op' | '(' | ')' | ',', text, start, end, open? }. */
function tokenize(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      i += 1;
    } else if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < text.length && text[j] !== ch) j += text[j] === '\\' ? 2 : 1;
      const closed = j < text.length;
      const end = closed ? j + 1 : text.length;
      out.push({ type: 'string', text: text.slice(i, end), start: i, end, open: !closed });
      i = end;
    } else if ('(),'.includes(ch)) {
      out.push({ type: ch, text: ch, start: i, end: i + 1 });
      i += 1;
    } else if ('=!~<>'.includes(ch)) {
      let j = i;
      while (j < text.length && '=!~<>'.includes(text[j])) j += 1;
      out.push({ type: 'op', text: text.slice(i, j), start: i, end: j });
      i = j;
    } else {
      let j = i;
      while (j < text.length && !/[\s(),=!~<>"']/.test(text[j])) j += 1;
      out.push({ type: 'word', text: text.slice(i, j), start: i, end: j });
      i = j;
    }
  }
  return out;
}

const NOTHING = { kind: null };

/**
 * Whether a query leaves room for tickets of the given work type: true unless it names work types
 * (issuetype / type =, in) and none of them is this one, or it rules this one out (!=, not in). Used to hide
 * fields that are for one work type only; it is a reading of the text, not a full JQL evaluation.
 */
export function jqlAllowsWorkType(text, workType) {
  const want = String(workType ?? '').toLowerCase();
  const tokens = tokenize(String(text ?? ''));
  const value = (t) => (t && (t.type === 'word' || t.type === 'string') ? unquote(t.text).toLowerCase() : null);
  let named = false;
  let included = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const name = value(tokens[i]);
    if (name !== 'issuetype' && name !== 'type') continue;
    let j = i + 1;
    let negative = false;
    let values = [];
    if (tokens[j]?.type === 'op' && (tokens[j].text === '=' || tokens[j].text === '!=')) {
      negative = tokens[j].text === '!=';
      values = [value(tokens[j + 1])];
    } else {
      if (value(tokens[j]) === 'not') {
        negative = true;
        j += 1;
      }
      if (value(tokens[j]) !== 'in' || tokens[j + 1]?.type !== '(') continue;
      for (j += 2; j < tokens.length && tokens[j].type !== ')'; j += 1) if (tokens[j].type !== ',') values.push(value(tokens[j]));
    }
    values = values.filter(Boolean);
    if (!values.length) continue;
    if (negative) {
      if (values.includes(want)) return false;
    } else {
      named = true;
      if (values.includes(want)) included = true;
    }
  }
  return !named || included;
}

/**
 * What is being typed at `cursor` in `text`:
 * { kind: 'field' | 'operator' | 'value' | 'keyword' | 'orderField' | 'orderDir' | null,
 *   field, prefix, from, to, empty, afterNot }.
 * from..to is the part of the text a suggestion replaces (the word being typed, possibly nothing).
 * `empty` is true after IS / IS NOT (only EMPTY fits); `afterNot` after a lone NOT in the operator position.
 */
export function jqlContext(text, cursor = String(text ?? '').length) {
  const src = String(text ?? '');
  const at = Math.max(0, Math.min(cursor, src.length));
  const tokens = tokenize(src.slice(0, at));
  let partial = null;
  const last = tokens[tokens.length - 1];
  if (last && last.end === at && (last.type === 'word' || (last.type === 'string' && last.open) || last.type === 'op')) {
    partial = tokens.pop();
  }

  let state = 'field';
  let field = null;
  let empty = false;
  let afterNot = false;
  let depth = 0; // parentheses of a function call inside a value
  for (const t of tokens) {
    const word = t.type === 'word' ? t.text.toLowerCase() : null;
    if (state === 'call') {
      if (t.type === '(') depth += 1;
      else if (t.type === ')') depth -= 1;
      if (depth === 0) state = 'keyword';
      continue;
    }
    switch (state) {
      case 'field':
        if (t.type === '(' || word === 'not') break;
        if (word === 'order') state = 'by';
        else if (t.type === 'word' || t.type === 'string') {
          field = unquote(t.text);
          empty = false;
          afterNot = false;
          state = 'operator';
        } else return NOTHING;
        break;
      case 'by':
        if (word !== 'by') return NOTHING;
        state = 'orderField';
        break;
      case 'operator':
        if (t.type === 'op') state = 'value';
        else if (word === 'in' ) state = 'listOpen';
        else if (word === 'not' && !afterNot) afterNot = true;
        else if (word === 'is') {
          empty = true;
          state = 'value';
        } else state = 'unknown';
        break;
      case 'listOpen':
        if (t.type !== '(') return NOTHING;
        state = 'listValue';
        break;
      case 'listValue':
        if (t.type === 'word' || t.type === 'string') state = 'listSep';
        else if (t.type === ')') state = 'keyword';
        else return NOTHING;
        break;
      case 'listSep':
        if (t.type === ',') state = 'listValue';
        else if (t.type === ')') state = 'keyword';
        else if (t.type === '(') {
          depth = 1;
          state = 'callInList';
        } else return NOTHING;
        break;
      case 'callInList':
        if (t.type === '(') depth += 1;
        else if (t.type === ')') depth -= 1;
        if (depth === 0) state = 'listSep';
        break;
      case 'value':
        if (empty && word === 'not') break;
        if (t.type === 'word' || t.type === 'string') state = 'keyword';
        else return NOTHING;
        break;
      case 'keyword':
        if (word === 'and' || word === 'or') state = 'field';
        else if (word === 'order') state = 'by';
        else if (t.type === '(') {
          depth = 1;
          state = 'call';
        } else if (t.type !== ')') state = 'unknown';
        break;
      case 'orderField':
        if (t.type === 'word' || t.type === 'string') state = 'orderDir';
        else return NOTHING;
        break;
      case 'orderDir':
        if (word === 'asc' || word === 'desc') state = 'orderSep';
        else if (t.type === ',') state = 'orderField';
        else return NOTHING;
        break;
      case 'orderSep':
        if (t.type !== ',') return NOTHING;
        state = 'orderField';
        break;
      default: // unknown: wait for the next AND / OR
        if (word === 'and' || word === 'or') state = 'field';
        else if (word === 'order') state = 'by';
    }
  }

  // An operator being typed ("!" on the way to "!=") belongs to the operator position only.
  if (partial?.type === 'op' && state !== 'operator') return NOTHING;
  const kind = {
    field: 'field',
    operator: 'operator',
    value: 'value',
    listValue: 'value',
    keyword: 'keyword',
    orderField: 'orderField',
    orderDir: 'orderDir',
    orderSep: null,
  }[state];
  if (!kind) return NOTHING;
  return {
    kind,
    field: ['operator', 'value'].includes(kind) ? field : null,
    prefix: partial ? unquote(partial.text) : '',
    from: partial ? partial.start : at,
    to: at,
    empty: kind === 'value' && empty,
    afterNot: kind === 'operator' && afterNot,
  };
}

const findField = (data, name) => {
  const n = String(name ?? '').toLowerCase();
  return (data?.fields ?? []).find((f) => f.name.toLowerCase() === n || (f.aliases ?? []).some((a) => a.toLowerCase() === n));
};

/** Entries that start with the prefix first, then those that contain it; nothing when only an exact match is left. */
function matching(entries, prefix) {
  const p = String(prefix ?? '').toLowerCase();
  const starts = [];
  const contains = [];
  for (const e of entries) {
    const l = e.label.toLowerCase();
    if (l.startsWith(p)) starts.push(e);
    else if (p && l.includes(p)) contains.push(e);
  }
  const out = [...starts, ...contains].slice(0, MAX_SUGGESTIONS);
  return out.length === 1 && out[0].label.toLowerCase() === p ? [] : out;
}

/**
 * Suggestions for a context: [{ label, insert, hint? }]. text: the whole query; fields that are for one work
 * type only are left out (with their values) when the query names another work type.
 */
export function suggestionsFor(context, data, text = '') {
  if (!context?.kind) return [];
  const usable = (f) => !f?.onlyType || jqlAllowsWorkType(text, f.onlyType);
  const fields = (data?.fields ?? []).filter(usable);
  switch (context.kind) {
    case 'field':
      return matching(
        fields.map((f) => ({ label: f.name, insert: jqlWord(f.name) })),
        context.prefix,
      );
    case 'orderField':
      return matching(
        fields.filter((f) => f.name !== 'text' && f.name !== 'labels').map((f) => ({ label: f.name, insert: jqlWord(f.name) })),
        context.prefix,
      );
    case 'orderDir':
      return matching([{ label: 'ASC', insert: 'ASC' }, { label: 'DESC', insert: 'DESC' }], context.prefix);
    case 'keyword':
      return matching(['AND', 'OR', 'ORDER BY'].map((k) => ({ label: k, insert: k })), context.prefix);
    case 'operator': {
      const kind = findField(data, context.field)?.kind ?? 'any';
      const ops = context.afterNot ? ['in'] : OPERATORS[kind] ?? OPERATORS.any;
      return matching(ops.map((o) => ({ label: o, insert: o === 'in' || o === 'not in' ? `${o} (` : o })), context.prefix);
    }
    case 'value': {
      if (context.empty) return matching([{ label: 'EMPTY', insert: 'EMPTY' }], context.prefix);
      const f = findField(data, context.field);
      if (!usable(f)) return [];
      return matching(
        (f?.values ?? []).map((v) => ({ label: v, insert: jqlWord(v, true) })),
        context.prefix,
      );
    }
    default:
      return [];
  }
}

/** Put a suggestion into the text: { text, cursor }. A space follows unless one is there or a list was opened. */
export function applySuggestion(text, context, insert) {
  const src = String(text ?? '');
  const before = src.slice(0, context.from);
  const after = src.slice(context.to);
  const gap = insert.endsWith('(') || /^[\s,)]/.test(after) ? '' : ' ';
  const head = `${before}${insert}${gap}`;
  return { text: `${head}${after}`, cursor: head.length };
}
