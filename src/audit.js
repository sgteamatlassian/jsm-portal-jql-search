// Audit log storage: one KVS entry per event (deleted by Forge after AUDIT_TTL_DAYS) plus a line in the app log.
import { kvs, WhereConditions } from '@forge/kvs';
import { randomUUID } from 'crypto';
import { AUDIT_PREFIX, AUDIT_TTL_DAYS, auditEntry, auditKey, auditLine, selectAudit } from './lib/audit.js';

const PAGE = 100;
const MAX_SCANNED = 1000;

/** Record an event (see lib/audit.js auditEntry). Never throws: a failed write must not break the request. */
export async function audit(event) {
  const at = Date.now();
  const entry = auditEntry({ ...event, at });
  console.info(auditLine(entry));
  try {
    await kvs.set(auditKey(at, randomUUID().slice(0, 8)), entry, { ttl: { value: AUDIT_TTL_DAYS, unit: 'DAYS' } });
  } catch (e) {
    console.warn(`audit: storing the entry failed: ${e.message}`);
  }
}

/** The newest entries (of one organization, if given). Looks at the newest MAX_SCANNED entries at most. */
export async function readAudit({ org = null, limit = 200 } = {}) {
  const entries = [];
  let cursor;
  let scanned = 0;
  do {
    let query = kvs.query().where('key', WhereConditions.beginsWith(AUDIT_PREFIX)).limit(PAGE);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany();
    entries.push(...page.results.map((r) => r.value));
    scanned += page.results.length;
    cursor = page.results.length ? page.nextCursor : undefined;
  } while (cursor && scanned < MAX_SCANNED && selectAudit(entries, { org, limit }).length < limit);
  return { entries: selectAudit(entries, { org, limit }), truncated: Boolean(cursor) };
}
