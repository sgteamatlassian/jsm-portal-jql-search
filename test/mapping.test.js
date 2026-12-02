import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRestrictedJql, isIssueVisible } from '../src/lib/jql.js';
import { buildScopeRules, MappingInputError, normaliseOrgMappings, normaliseProjectGroups } from '../src/lib/mapping.js';

const levels = ['Acme', 'Globex', 'SG'];
const groups = [{ id: 'g1', name: 'STL projects', projectKeys: ['STLG', 'STLX'] }];
const issue = (project, level) => ({ fields: { project: { key: project }, security: level ? { name: level } : null } });

test('without mappings the scope is the classic rule', () => {
  const rules = buildScopeRules({ orgs: ['Acme'], baseProjectKeys: ['SUP'], allLevelNames: levels, mappings: [], groups });
  assert.deepEqual(rules, [{ projectKeys: ['SUP'], levelNames: ['Acme'] }]);
  assert.equal(
    buildRestrictedJql({ customerJql: 'status = Open', rules }),
    'project in ("SUP") AND level in ("Acme") AND (status = Open) ORDER BY updated DESC',
  );
});

test('mapping with level rule only adds that org level in the mapped projects', () => {
  const mappings = [{ org: 'Acme', projectKeys: [], groupIds: ['g1'], requireLevel: true }];
  const rules = buildScopeRules({ orgs: ['Acme'], baseProjectKeys: ['SUP'], allLevelNames: levels, mappings, groups });
  assert.deepEqual(rules, [{ projectKeys: ['STLG', 'STLX', 'SUP'], levelNames: ['Acme'] }]);
  assert.equal(isIssueVisible(issue('STLG', 'Acme'), { rules }), true);
  assert.equal(isIssueVisible(issue('STLG', 'Globex'), { rules }), false);
  assert.equal(isIssueVisible(issue('STLG', null), { rules }), false);
});

test('whole-project mapping ignores the level, but only in the mapped project', () => {
  const mappings = [{ org: 'Acme', projectKeys: ['DOCS'], groupIds: [], requireLevel: false }];
  const rules = buildScopeRules({ orgs: ['Acme'], baseProjectKeys: ['SUP'], allLevelNames: levels, mappings, groups });
  assert.deepEqual(rules, [
    { projectKeys: ['SUP'], levelNames: ['Acme'] },
    { projectKeys: ['DOCS'], levelNames: null },
  ]);
  const jql = buildRestrictedJql({ customerJql: 'a = b OR c = d', rules });
  assert.equal(
    jql,
    '((project in ("SUP") AND level in ("Acme")) OR (project in ("DOCS"))) AND (a = b OR c = d) ORDER BY updated DESC',
  );
  assert.equal(isIssueVisible(issue('DOCS', null), { rules }), true);
  assert.equal(isIssueVisible(issue('DOCS', 'Globex'), { rules }), true);
  assert.equal(isIssueVisible(issue('SUP', 'Globex'), { rules }), false);
  assert.equal(isIssueVisible(issue('SUP', null), { rules }), false);
});

test('mappings of other organizations never apply', () => {
  const mappings = [{ org: 'Globex', projectKeys: ['DOCS'], groupIds: [], requireLevel: false }];
  const rules = buildScopeRules({ orgs: ['Acme'], baseProjectKeys: ['SUP'], allLevelNames: levels, mappings, groups });
  assert.equal(isIssueVisible(issue('DOCS', null), { rules }), false);
});

test('level rule in a mapping uses the mapped org level, not every org of the viewer', () => {
  const mappings = [{ org: 'Acme', projectKeys: ['STLG'], groupIds: [], requireLevel: true }];
  const rules = buildScopeRules({ orgs: ['Acme', 'Globex'], baseProjectKeys: ['SUP'], allLevelNames: levels, mappings, groups });
  assert.equal(isIssueVisible(issue('SUP', 'Globex'), { rules }), true);
  assert.equal(isIssueVisible(issue('STLG', 'Globex'), { rules }), false);
  assert.equal(isIssueVisible(issue('STLG', 'Acme'), { rules }), true);
});

test('no base projects and no level: mapping alone can still grant whole-project access', () => {
  const mappings = [{ org: 'Ops', projectKeys: ['DOCS'], groupIds: [], requireLevel: false }];
  const rules = buildScopeRules({ orgs: ['Ops'], baseProjectKeys: ['SUP'], allLevelNames: levels, mappings, groups });
  assert.deepEqual(rules, [{ projectKeys: ['DOCS'], levelNames: null }]);
  assert.equal(buildRestrictedJql({ customerJql: '', rules: [] }), null);
});

test('customer JQL cannot break out of a multi-rule scope', () => {
  const rules = [
    { projectKeys: ['SUP'], levelNames: ['Acme'] },
    { projectKeys: ['DOCS'], levelNames: null },
  ];
  assert.throws(() => buildRestrictedJql({ customerJql: 'a = b) OR (project = SECRET', rules }));
});

test('server-built ORDER BY overrides the customer one', () => {
  const jql = buildRestrictedJql({ customerJql: 'a = b ORDER BY key', projectKeys: ['SUP'], levelNames: ['Acme'], orderBy: 'created ASC' });
  assert.match(jql, /ORDER BY created ASC$/);
});

test('project groups and mappings are validated', () => {
  const known = ['SUP', 'STLG', 'DOCS'];
  assert.deepEqual(normaliseProjectGroups([{ name: ' STL ', projectKeys: ['STLG', 'STLG'] }], known), [
    { id: null, name: 'STL', projectKeys: ['STLG'] },
  ]);
  assert.throws(() => normaliseProjectGroups([{ name: 'x', projectKeys: ['NOPE'] }], known), MappingInputError);
  assert.throws(() => normaliseProjectGroups([{ name: 'x', projectKeys: [] }], known), /at least one project/);
  assert.throws(() => normaliseProjectGroups([{ name: 'a', projectKeys: ['SUP'] }, { name: 'A', projectKeys: ['SUP'] }], known), /twice/);

  const ctx = { knownOrgNames: ['Acme'], knownProjectKeys: known, groupIds: ['g1'] };
  assert.deepEqual(normaliseOrgMappings([{ org: 'Acme', projectKeys: ['DOCS'] }], ctx), [
    { id: null, org: 'Acme', projectKeys: ['DOCS'], groupIds: [], requireLevel: true },
  ]);
  assert.equal(normaliseOrgMappings([{ org: 'Acme', groupIds: ['g1'], requireLevel: false }], ctx)[0].requireLevel, false);
  assert.throws(() => normaliseOrgMappings([{ org: 'Hacker', projectKeys: ['DOCS'] }], ctx), /existing organization/);
  assert.throws(() => normaliseOrgMappings([{ org: 'Acme', groupIds: ['g9'] }], ctx), /unknown project group/);
  assert.throws(() => normaliseOrgMappings([{ org: 'Acme' }], ctx), /at least one project/);
});
