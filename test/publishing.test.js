import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRestrictedJql, matchingLevelNames } from '../src/lib/jql.js';
import {
  authorOrgsOf,
  canManagePublished,
  effectiveOrgs,
  isAuthor,
  normaliseTargets,
  PublishInputError,
  publishedFor,
  shareModeOf,
} from '../src/lib/publishing.js';

const all = ['SG', 'Acme Ltd', 'Globex'];

test('author orgs default to SG; explicit empty list disables', () => {
  assert.deepEqual(authorOrgsOf({}), ['SG']);
  assert.deepEqual(authorOrgsOf({ authorOrgs: [] }), []);
  assert.deepEqual(authorOrgsOf({ authorOrgs: ['SG', 'Ops'] }), ['SG', 'Ops']);
});

test('author check uses real memberships', () => {
  assert.equal(isAuthor(['SG'], ['SG']), true);
  assert.equal(isAuthor(['Acme Ltd'], ['SG']), false);
  assert.equal(isAuthor([], ['SG']), false);
});

test('without view-as, a request runs with the caller own orgs', () => {
  assert.deepEqual(effectiveOrgs({ callerOrgNames: ['Acme Ltd'], authorOrgs: ['SG'], allOrgNames: all }), {
    orgs: ['Acme Ltd'],
    viewingAs: null,
  });
});

test('view-as: authors get exactly the target org; customers are refused', () => {
  assert.deepEqual(effectiveOrgs({ viewAs: 'Acme Ltd', callerOrgNames: ['SG'], authorOrgs: ['SG'], allOrgNames: all }), {
    orgs: ['Acme Ltd'],
    viewingAs: 'Acme Ltd',
  });
  assert.throws(
    () => effectiveOrgs({ viewAs: 'Globex', callerOrgNames: ['Acme Ltd'], authorOrgs: ['SG'], allOrgNames: all }),
    PublishInputError,
  );
  assert.throws(
    () => effectiveOrgs({ viewAs: 'Nope', callerOrgNames: ['SG'], authorOrgs: ['SG'], allOrgNames: all }),
    /does not exist/,
  );
  assert.throws(() => effectiveOrgs({ viewAs: ['SG'], callerOrgNames: ['SG'], authorOrgs: ['SG'], allOrgNames: all }));
});

test('a filter published by SG for Acme runs with the viewer scope, not the author scope', () => {
  const levels = ['SG', 'Acme Ltd', 'Globex'];
  const published = { jql: 'status = Open', targets: ['Acme Ltd'] };
  const acmeView = buildRestrictedJql({
    customerJql: published.jql,
    projectKeys: ['SUP'],
    levelNames: matchingLevelNames(['Acme Ltd'], levels),
  });
  assert.match(acmeView, /level in \("Acme Ltd"\)/);
  assert.doesNotMatch(acmeView, /SG|Globex/);
});

test('publish targets are validated', () => {
  assert.deepEqual(normaliseTargets(['Acme Ltd', 'Acme Ltd'], all), ['Acme Ltd']);
  assert.throws(() => normaliseTargets([], all), /at least one/);
  assert.throws(() => normaliseTargets(['Hacker Org'], all), /Unknown/);
  assert.throws(() => normaliseTargets('Acme Ltd', all), PublishInputError);
});

test('published filters are listed only for target orgs', () => {
  const p = [
    { id: '1', targets: ['Acme Ltd'] },
    { id: '2', targets: ['Globex', 'Acme Ltd'] },
    { id: '3', targets: ['Globex'] },
  ];
  assert.deepEqual(publishedFor(p, ['Acme Ltd']).map((f) => f.id), ['1', '2']);
  assert.deepEqual(publishedFor(p, ['SG']).map((f) => f.id), []);
});

test('share mode and ownership', () => {
  assert.equal(shareModeOf({ shareMode: 'publish' }), 'publish');
  assert.equal(shareModeOf({ share: true }), 'org');
  assert.equal(shareModeOf({ shareMode: 'everyone' }), 'private');
  assert.equal(canManagePublished({ ownerAccountId: 'a' }, 'a'), true);
  assert.equal(canManagePublished({ ownerAccountId: 'a' }, 'b'), false);
  assert.equal(canManagePublished(null, 'a'), false);
});
