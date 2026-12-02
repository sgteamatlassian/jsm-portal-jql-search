// Pure helpers for wrapping customer-supplied JQL with enforced restrictions.
// No Forge imports here so this file can be unit-tested with plain Node.

export const MAX_JQL_LENGTH = 2000;
export const DEFAULT_ORDER_BY = 'updated DESC';

export class JqlRejectedError extends Error {}

/** Quote a value as a JQL string literal. */
export function quoteJql(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * Scan customer JQL once, tracking string literals and parenthesis depth.
 * Rejects input that could escape the "( ... )" wrapper (unbalanced or
 * prematurely closed parentheses, unterminated strings) and splits off a
 * top-level ORDER BY clause.
 *
 * Returns { where, orderBy } (both trimmed strings, possibly empty).
 */
export function splitCustomerJql(input) {
  const jql = String(input ?? '').trim();
  if (jql.length > MAX_JQL_LENGTH) {
    throw new JqlRejectedError(`JQL is too long (max ${MAX_JQL_LENGTH} characters).`);
  }

  let depth = 0;
  let quote = null; // '"' or "'"
  let orderByAt = -1;

  for (let i = 0; i < jql.length; i++) {
    const ch = jql[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(') { depth++; continue; }
    if (ch === ')') {
      depth--;
      if (depth < 0) throw new JqlRejectedError('JQL has an unexpected ")".');
      continue;
    }
    if (
      depth === 0 && orderByAt === -1 && (ch === 'o' || ch === 'O') &&
      (i === 0 || /[\s)]/.test(jql[i - 1])) &&
      /^order\s+by\b/i.test(jql.slice(i))
    ) {
      orderByAt = i;
    }
  }
  if (quote) throw new JqlRejectedError('JQL has an unterminated string.');
  if (depth !== 0) throw new JqlRejectedError('JQL has unbalanced parentheses.');

  if (orderByAt === -1) return { where: jql, orderBy: '' };
  const where = jql.slice(0, orderByAt).trim();
  const orderBy = jql.slice(orderByAt).replace(/^order\s+by\s*/i, '').trim();
  if (!orderBy) throw new JqlRejectedError('ORDER BY needs at least one field.');
  if (/[()]/.test(orderBy.replace(/cf\[\d+\]/gi, ''))) {
    throw new JqlRejectedError('ORDER BY may not contain parentheses.');
  }
  return { where, orderBy };
}

/**
 * Build the JQL that is actually executed:
 *   project in (...) AND level in (...) AND (<customer where>) ORDER BY ...
 * Returns null when the customer can see nothing (no projects / no levels).
 */
export function buildRestrictedJql({ customerJql, projectKeys, levelNames }) {
  if (!projectKeys?.length || !levelNames?.length) return null;
  const { where, orderBy } = splitCustomerJql(customerJql);
  const parts = [
    `project in (${projectKeys.map(quoteJql).join(', ')})`,
    `level in (${levelNames.map(quoteJql).join(', ')})`,
  ];
  if (where) parts.push(`(${where})`);
  return `${parts.join(' AND ')} ORDER BY ${orderBy || DEFAULT_ORDER_BY}`;
}

/**
 * Security levels the customer may see: levels whose name exactly equals the
 * name of one of the customer's organizations.
 */
export function matchingLevelNames(orgNames, levelNames) {
  const orgs = new Set(orgNames);
  return [...new Set(levelNames)].filter((name) => orgs.has(name));
}

/** Defence in depth: re-check each returned issue against the same rule. */
export function isIssueVisible(issue, { projectKeys, levelNames }) {
  const level = issue?.fields?.security?.name;
  const project = issue?.fields?.project?.key;
  return Boolean(level && project && levelNames.includes(level) && projectKeys.includes(project));
}
