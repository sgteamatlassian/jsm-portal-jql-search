import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRestrictedJql,
  isIssueVisible,
  JqlRejectedError,
  matchingLevelNames,
  splitCustomerJql,
} from '../src/lib/jql.js';

const scope = { projectKeys: ['SUP'], levelNames: ['Acme Ltd'] };

test('wraps customer JQL and keeps ORDER BY at the end', () => {
  assert.equal(
    buildRestrictedJql({ customerJql: 'status = Open OR priority = High ORDER BY created ASC', ...scope }),
    'project in ("SUP") AND level in ("Acme Ltd") AND (status = Open OR priority = High) ORDER BY created ASC',
  );
});

test('empty JQL lists everything in scope with default order', () => {
  assert.equal(
    buildRestrictedJql({ customerJql: '  ', ...scope }),
    'project in ("SUP") AND level in ("Acme Ltd") ORDER BY updated DESC',
  );
});

test('ORDER BY only', () => {
  assert.deepEqual(splitCustomerJql('order by key'), { where: '', orderBy: 'key' });
});

test('rejects attempts to break out of the wrapper', () => {
  for (const evil of ['x = 1) OR (y = 2', 'a = 1)) OR ((b = 2', ') OR project is not EMPTY OR (', 'summary ~ "oops']) {
    assert.throws(() => splitCustomerJql(evil), JqlRejectedError, evil);
  }
});

test('parentheses and ORDER BY inside strings are ignored', () => {
  assert.deepEqual(splitCustomerJql('summary ~ "a) OR (b order by x"'), {
    where: 'summary ~ "a) OR (b order by x"',
    orderBy: '',
  });
  assert.deepEqual(splitCustomerJql("summary ~ 'it\\'s (fine)' ORDER BY cf[10010] DESC"), {
    where: "summary ~ 'it\\'s (fine)'",
    orderBy: 'cf[10010] DESC',
  });
});

test('ORDER BY cannot smuggle conditions', () => {
  assert.throws(() => splitCustomerJql('status = Open ORDER BY created, (key)'), JqlRejectedError);
});

test('org/level names are escaped', () => {
  assert.equal(
    buildRestrictedJql({ customerJql: '', projectKeys: ['SUP'], levelNames: ['Say "hi" \\ co'] }),
    'project in ("SUP") AND level in ("Say \\"hi\\" \\\\ co") ORDER BY updated DESC',
  );
});

test('no matching level means no query', () => {
  assert.equal(buildRestrictedJql({ customerJql: '', projectKeys: ['SUP'], levelNames: [] }), null);
});

test('level match is exact', () => {
  assert.deepEqual(matchingLevelNames(['Acme Ltd', 'Other'], ['acme ltd', 'Acme Ltd', 'Internal']), ['Acme Ltd']);
});

test('post-filter drops issues outside scope', () => {
  const issue = (level, project = 'SUP') => ({
    fields: { security: level ? { name: level } : null, project: { key: project } },
  });
  assert.equal(isIssueVisible(issue('Acme Ltd'), scope), true);
  assert.equal(isIssueVisible(issue(null), scope), false);
  assert.equal(isIssueVisible(issue('Internal'), scope), false);
  assert.equal(isIssueVisible(issue('Acme Ltd', 'DEV'), scope), false);
});

test('with a dedicated user the customer JQL runs without the project and level wrapper', () => {
  const scope = { readUser: true };
  assert.equal(buildRestrictedJql({ customerJql: 'status = Open', ...scope }), '(status = Open) ORDER BY updated DESC');
  assert.equal(
    buildRestrictedJql({ customerJql: 'a = b OR c = d ORDER BY key ASC', ...scope }),
    '(a = b OR c = d) ORDER BY key ASC',
  );
  // No customer JQL: Jira still gets a restriction.
  assert.equal(buildRestrictedJql({ customerJql: '', ...scope }), '(project is not EMPTY) ORDER BY updated DESC');
  assert.match(buildRestrictedJql({ customerJql: 'a = b ORDER BY key', ...scope, orderBy: 'created ASC' }), /ORDER BY created ASC$/);
  // The wrapper is gone, the break-out checks are not.
  assert.throws(() => buildRestrictedJql({ customerJql: 'a = b) OR (c = d', ...scope }), JqlRejectedError);
  assert.throws(() => buildRestrictedJql({ customerJql: 'a = "b', ...scope }), JqlRejectedError);
});

test('with a dedicated user every returned ticket counts as visible', () => {
  assert.equal(isIssueVisible({ key: 'PR-1', fields: { project: { key: 'PR' } } }, { readUser: true }), true);
  assert.equal(isIssueVisible({ fields: {} }, { readUser: true }), false);
  // readUser must be exactly true; anything else falls back to the rules (here: none).
  assert.equal(isIssueVisible({ key: 'PR-1', fields: { project: { key: 'PR' } } }, { readUser: 'yes' }), false);
});
