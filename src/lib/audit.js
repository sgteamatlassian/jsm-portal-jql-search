// Audit log entries for troubleshooting access. Pure, no Forge imports, unit-testable.
// An entry never holds a token; email addresses in free text are masked.

export const AUDIT_TTL_DAYS = 30;
export const AUDIT_PREFIX = 'audit:';
const MAX_TEXT = 200;
const MAX_TIME = 9999999999999; // keys count down from here, so a key listing starts with the newest entry
const EMAIL = /[^\s@"'<>()]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/g;

const text = (value) => {
  if (value === undefined || value === null || value === '') return null;
  const s = String(value).replace(EMAIL, '[email]').replace(/\s+/g, ' ').trim();
  return s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT - 1)}…` : s;
};

/**
 * at: ms since epoch; accountId: who called; org: the organization the request ran for; mode: read-user |
 * own | denied | admin; action: what was done (e.g. "panel", "search", "check-access"); target: ticket key
 * or search text; result: ok | denied | error; detail: reason or error text.
 */
export function auditEntry({ at, accountId, org, mode, action, target, result, detail }) {
  return {
    at: new Date(at).toISOString(),
    accountId: text(accountId),
    org: text(org),
    mode: text(mode),
    action: text(action) ?? 'unknown',
    target: text(target),
    result: text(result) ?? 'ok',
    detail: text(detail),
  };
}

/** Storage key; `suffix` keeps entries of the same millisecond apart. */
export function auditKey(at, suffix) {
  return `${AUDIT_PREFIX}${String(MAX_TIME - at).padStart(13, '0')}:${suffix}`;
}

/** One line for `forge logs`. */
export function auditLine(e) {
  const part = (label, value) => (value ? ` ${label}=${JSON.stringify(value)}` : '');
  return `AUDIT access: ${e.action} ${e.result}${part('org', e.org)}${part('mode', e.mode)}${part('account', e.accountId)}${part('target', e.target)}${part('detail', e.detail)}`;
}

/** Newest first, optionally only one organization, at most `limit`. */
export function selectAudit(entries, { org = null, limit = 200 } = {}) {
  return entries
    .filter((e) => e?.at && (!org || e.org === org))
    .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
    .slice(0, limit);
}
