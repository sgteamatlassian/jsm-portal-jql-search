import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DENIED, MODE, resolveAccess } from '../src/lib/access.js';
import { mappingWarnings, normaliseOrgMappings } from '../src/lib/mapping.js';

const authorOrgs = ['SG'];
const mappings = [{ id: 'm1', org: 'Acme' }];
const access = (callerOrgNames, licensed, viewingAs = null) => resolveAccess({ callerOrgNames, authorOrgs, mappings, licensed, viewingAs });

test('an organization with a read user uses it for everyone, licensed or not', () => {
  const expected = { mode: MODE.READ_USER, org: 'Acme', mappingId: 'm1' };
  assert.deepEqual(access(['Acme'], false), expected);
  assert.deepEqual(access(['Acme'], true), expected);
});

test('without a read user, licensed callers use their own access and others are denied', () => {
  assert.deepEqual(access(['Globex'], true), { mode: MODE.OWN, org: 'Globex' });
  assert.deepEqual(access(['Globex'], false), { mode: MODE.DENIED, org: 'Globex', reason: DENIED.NO_READ_USER });
});

test('no organization or several organizations are denied', () => {
  assert.deepEqual(access([], true), { mode: MODE.DENIED, org: null, reason: DENIED.NO_ORG });
  assert.deepEqual(access(['Acme', 'Globex'], true), { mode: MODE.DENIED, org: null, reason: DENIED.SEVERAL_ORGS });
});

test('author organization members use their own access, also when they are in other organizations', () => {
  assert.deepEqual(access(['SG'], true), { mode: MODE.OWN, org: 'SG' });
  assert.deepEqual(access(['Acme', 'SG'], true), { mode: MODE.OWN, org: 'SG' });
  assert.equal(access(['SG'], false).mode, MODE.DENIED);
});

test('an author organization never uses a read user, even with a stored mapping', () => {
  const result = resolveAccess({ callerOrgNames: ['SG'], authorOrgs, mappings: [{ id: 'old', org: 'SG' }], licensed: true });
  assert.deepEqual(result, { mode: MODE.OWN, org: 'SG' });
});

test('view-as applies the rule of the viewed organization, for authors only', () => {
  assert.deepEqual(access(['SG'], true, 'Acme'), { mode: MODE.READ_USER, org: 'Acme', mappingId: 'm1' });
  assert.deepEqual(access(['SG'], true, 'Globex'), { mode: MODE.OWN, org: 'Globex' });
  assert.equal(access(['Globex'], true, 'Acme').mode, MODE.DENIED);
});

test('author organizations cannot get a dedicated user', () => {
  const ctx = { knownOrgNames: ['Acme', 'SG'], authorOrgs };
  assert.throws(() => normaliseOrgMappings([{ org: 'SG', email: 'a@b.co', token: 't' }], ctx), /author organization/);
  assert.equal(normaliseOrgMappings([{ org: 'Acme', email: 'a@b.co', token: 't' }], ctx).length, 1);
});

test('check access warns about levels of other organizations, not about a missing own level', () => {
  const allOrgNames = ['Acme', 'Globex', 'SG'];
  assert.deepEqual(mappingWarnings({ org: 'Acme', projectLevels: [{ key: 'PR', levels: ['Acme', 'Public'] }], allOrgNames }), []);
  // The own level is on the service project, which the dedicated user does not need to browse.
  assert.deepEqual(mappingWarnings({ org: 'Acme', projectLevels: [{ key: 'PR', levels: [] }], allOrgNames }), []);
  const others = mappingWarnings({ org: 'Acme', projectLevels: [{ key: 'PR', levels: ['Acme'] }, { key: 'X', levels: ['Globex'] }], allOrgNames });
  assert.equal(others.length, 1);
  assert.match(others[0], /1 other organization\(s\): "Globex"/);
});
