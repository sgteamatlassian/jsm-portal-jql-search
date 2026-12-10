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
 * Visibility rules of a scope. A scope is either the classic { projectKeys, levelNames } or
 * { rules: [{ projectKeys, levelNames }] } where levelNames === null means "any security level"
 * and allowNoLevel === true additionally allows tickets without a security level (a dedicated user's
 * grant). Rules without projects, or with neither levels nor allowNoLevel, grant nothing and are dropped.
 */
export function scopeRules(scope) {
  const rules = Array.isArray(scope?.rules)
    ? scope.rules
    : [{ projectKeys: scope?.projectKeys ?? [], levelNames: scope?.levelNames ?? [] }];
  return rules.filter((r) => r?.projectKeys?.length && (r.levelNames === null || r.levelNames?.length || r.allowNoLevel === true));
}

function ruleClause(rule) {
  const project = `project in (${rule.projectKeys.map(quoteJql).join(', ')})`;
  if (rule.levelNames === null) return project;
  const levels = rule.levelNames.length ? `level in (${rule.levelNames.map(quoteJql).join(', ')})` : '';
  if (rule.allowNoLevel !== true) return `${project} AND ${levels}`;
  return levels ? `${project} AND (level is EMPTY OR ${levels})` : `${project} AND level is EMPTY`;
}

/** What runs when the customer gave no JQL and the search runs as a dedicated user: Jira needs some restriction. */
export const ANY_TICKET = 'project is not EMPTY';

/**
 * Build the JQL that is actually executed:
 *   <scope> AND (<customer where>) ORDER BY ...
 * with <scope> = project in (...) AND level in (...)            (one rule)
 *             or ((project in (...) AND level in (...)) OR (project in (...)))   (several rules)
 * `orderBy` (server-built, from a whitelist) overrides the customer's ORDER BY.
 * Returns null when the customer can see nothing.
 *
 * A scope with readUser === true runs as the organization's dedicated Jira user. Jira's own permissions and
 * security levels are then the only limit, so there is no project or level wrapper:
 *   (<customer where>) ORDER BY ...
 * The customer JQL is still checked and wrapped, so it stays one clause.
 */
export function buildRestrictedJql({ customerJql, orderBy: orderOverride, ...scope }) {
  if (scope.readUser === true) {
    const { where, orderBy } = splitCustomerJql(customerJql);
    return `(${where || ANY_TICKET}) ORDER BY ${orderOverride || orderBy || DEFAULT_ORDER_BY}`;
  }
  const rules = scopeRules(scope);
  if (!rules.length) return null;
  const { where, orderBy } = splitCustomerJql(customerJql);
  const scopePart = rules.length === 1 ? ruleClause(rules[0]) : `(${rules.map((r) => `(${ruleClause(r)})`).join(' OR ')})`;
  const parts = [scopePart];
  if (where) parts.push(`(${where})`);
  return `${parts.join(' AND ')} ORDER BY ${orderOverride || orderBy || DEFAULT_ORDER_BY}`;
}

/**
 * Security levels the customer may see: levels whose name exactly equals the
 * name of one of the customer's organizations.
 */
export function matchingLevelNames(orgNames, levelNames) {
  const orgs = new Set(orgNames);
  return [...new Set(levelNames)].filter((name) => orgs.has(name));
}

/**
 * Defence in depth: re-check each returned issue against the same rules. With a dedicated user (readUser)
 * Jira already returned only what that user may see, so there is nothing to re-check.
 */
export function isIssueVisible(issue, scope) {
  if (scope?.readUser === true) return Boolean(issue?.key);
  const level = issue?.fields?.security?.name;
  const project = issue?.fields?.project?.key;
  if (!project) return false;
  return scopeRules(scope).some(
    (r) =>
      r.projectKeys.includes(project) &&
      (r.levelNames === null || (level ? r.levelNames.includes(level) : r.allowNoLevel === true)),
  );
}
