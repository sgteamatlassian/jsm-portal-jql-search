import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRestrictedJql, isIssueVisible } from '../src/lib/jql.js';
import { buildScopeRules, MappingInputError, normaliseOrgMappings } from '../src/lib/mapping.js';

const levels = ['Acme', 'Globex', 'SG'];
const issue = (project, level) => ({ fields: { project: { key: project }, security: level ? { name: level } : null } });

test('without dedicated users the scope is the classic rule', () => {
  const rules = buildScopeRules({ orgs: ['Acme'], baseProjectKeys: ['SUP'], allLevelNames: levels });
  assert.deepEqual(rules, [{ projectKeys: ['SUP'], levelNames: ['Acme'] }]);
  assert.equal(
    buildRestrictedJql({ customerJql: 'status = Open', rules }),
    'project in ("SUP") AND level in ("Acme") AND (status = Open) ORDER BY updated DESC',
  );
});

test('the classic rule needs a project and a level named like the organization', () => {
  assert.deepEqual(buildScopeRules({ orgs: ['Ops'], baseProjectKeys: ['SUP'], allLevelNames: levels }), []);
  assert.deepEqual(buildScopeRules({ orgs: ['Acme'], baseProjectKeys: [], allLevelNames: levels }), []);
  const rules = buildScopeRules({ orgs: ['Acme', 'Globex'], baseProjectKeys: ['SUP', 'SUP'], allLevelNames: levels });
  assert.deepEqual(rules, [{ projectKeys: ['SUP'], levelNames: ['Acme', 'Globex'] }]);
  assert.equal(isIssueVisible(issue('SUP', 'Acme'), { rules }), true);
  assert.equal(isIssueVisible(issue('SUP', null), { rules }), false);
  assert.equal(isIssueVisible(issue('OTHER', 'Acme'), { rules }), false);
  assert.equal(buildRestrictedJql({ customerJql: '', rules: [] }), null);
});

test('customer JQL cannot break out of a multi-rule scope', () => {
  const rules = [
    { projectKeys: ['SUP'], levelNames: ['Acme'] },
    { projectKeys: ['DOCS'], levelNames: [], allowNoLevel: true },
  ];
  assert.throws(() => buildRestrictedJql({ customerJql: 'a = b) OR (project = SECRET', rules }));
});

test('server-built ORDER BY overrides the customer one', () => {
  const jql = buildRestrictedJql({ customerJql: 'a = b ORDER BY key', projectKeys: ['SUP'], levelNames: ['Acme'], orderBy: 'created ASC' });
  assert.match(jql, /ORDER BY created ASC$/);
});

test('dedicated user mappings are validated', () => {
  const ctx = { knownOrgNames: ['Acme', 'Globex'], existing: [{ id: 'm1', org: 'Acme', email: 'portal-acme@example.com' }] };
  // New mapping: email + token required.
  assert.deepEqual(normaliseOrgMappings([{ org: 'Globex', email: ' Portal-Globex@Example.com ', token: 'tok' }], ctx), [
    { id: null, org: 'Globex', email: 'portal-globex@example.com', token: 'tok' },
  ]);
  assert.throws(() => normaliseOrgMappings([{ org: 'Globex', email: 'portal-globex@example.com' }], ctx), /API token/);
  // Existing mapping with the same email keeps its stored token.
  assert.deepEqual(normaliseOrgMappings([{ id: 'm1', org: 'Acme', email: 'portal-acme@example.com' }], ctx), [
    { id: 'm1', org: 'Acme', email: 'portal-acme@example.com', token: null },
  ]);
  // A changed email needs a new token.
  assert.throws(() => normaliseOrgMappings([{ id: 'm1', org: 'Acme', email: 'other@example.com' }], ctx), /API token/);
  // An unknown id is treated as new (cannot reuse someone else's stored token).
  assert.throws(() => normaliseOrgMappings([{ id: 'zz', org: 'Acme', email: 'portal-acme@example.com' }], ctx), /API token/);
  assert.throws(() => normaliseOrgMappings([{ org: 'Hacker', email: 'a@b.co', token: 't' }], ctx), /existing organization/);
  assert.throws(() => normaliseOrgMappings([{ org: 'Acme', email: 'not-an-email', token: 't' }], ctx), MappingInputError);
  assert.throws(
    () =>
      normaliseOrgMappings(
        [
          { org: 'Acme', email: 'a@b.co', token: 't' },
          { org: 'Acme', email: 'c@d.co', token: 't' },
        ],
        ctx,
      ),
    /already has a dedicated user/,
  );
});
