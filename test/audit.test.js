import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditEntry, auditKey, auditLine, selectAudit } from '../src/lib/audit.js';

const at = Date.UTC(2026, 11, 10, 9, 0, 0);

test('an entry is normalised; email addresses are masked and long text is cut', () => {
  const entry = auditEntry({
    at,
    accountId: 'abc',
    org: 'Acme',
    mode: 'read-user',
    action: 'search',
    target: `reporter = jane.doe@example.com AND ${'x'.repeat(300)}`,
    result: 'error',
    detail: 'Dedicated user portal-acme@example.com: HTTP 401',
  });
  assert.equal(entry.at, '2026-12-10T09:00:00.000Z');
  assert.equal(entry.target.length, 200);
  assert.ok(entry.target.startsWith('reporter = [email] AND'));
  assert.equal(entry.detail, 'Dedicated user [email]: HTTP 401');
  assert.deepEqual(auditEntry({ at, action: 'panel' }), {
    at: '2026-12-10T09:00:00.000Z',
    accountId: null,
    org: null,
    mode: null,
    action: 'panel',
    target: null,
    result: 'ok',
    detail: null,
  });
});

test('keys sort newest first', () => {
  const keys = [auditKey(at, 'a'), auditKey(at + 1000, 'b'), auditKey(at - 1000, 'c')].sort();
  assert.deepEqual(keys.map((k) => k.slice(-1)), ['b', 'a', 'c']);
});

test('the log line names action, result and the filled-in parts', () => {
  const line = auditLine(auditEntry({ at, accountId: 'abc', org: 'Acme', mode: 'read-user', action: 'panel', target: 'SGSD-1' }));
  assert.equal(line, 'AUDIT access: panel ok org="Acme" mode="read-user" account="abc" target="SGSD-1"');
});

test('entries are listed newest first, by organization, up to the limit', () => {
  const e = (minute, org) => auditEntry({ at: at + minute * 60000, org, action: 'panel' });
  const entries = [e(1, 'Acme'), e(3, 'Globex'), e(2, 'Acme'), null];
  assert.deepEqual(selectAudit(entries).map((x) => x.org), ['Globex', 'Acme', 'Acme']);
  assert.deepEqual(selectAudit(entries, { org: 'Acme' }).map((x) => x.at.slice(14, 16)), ['02', '01']);
  assert.equal(selectAudit(entries, { limit: 1 }).length, 1);
});
