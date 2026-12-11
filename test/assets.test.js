import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aqlString, assetIds, blankOtherWorkTypes, changeAql, changeIdsAql, contextNamesFor, idsAql, nameAssetValues, selectQueries, selectTypeClause, usedAssetIds } from '../src/lib/assets.js';
import { customCell } from '../src/lib/dashboards.js';
import { distinctValues } from '../src/lib/charts.js';

test('a project uses its own field context, otherwise the global one', () => {
  const contexts = [
    { id: '1', name: 'Default', isGlobalContext: true },
    { id: '2', name: 'SLV', isGlobalContext: false },
    { id: '3', name: 'DS', isGlobalContext: false },
  ];
  const mapping = [{ contextId: '1', isGlobalContext: true }, { contextId: '2', projectId: '10079' }, { contextId: '3', projectId: '10101' }, { contextId: '3', projectId: '10147' }];
  assert.deepEqual(contextNamesFor(contexts, mapping, ['10079']), ['SLV']);
  assert.deepEqual(contextNamesFor(contexts, mapping, [10101, '10147', '10079']), ['DS', 'SLV']);
  assert.deepEqual(contextNamesFor(contexts, mapping, ['999']), ['Default'], 'no own context: the global one');
  assert.deepEqual(contextNamesFor(contexts.slice(1), mapping, ['999']), [], 'no global context: nothing');
  assert.deepEqual(contextNamesFor(contexts, mapping, []), []);
});

test('the asset type of a field context follows the naming of the schema', () => {
  assert.equal(selectTypeClause('Product', 'SLV'), 'objectType = "Product - SLV"');
  assert.equal(selectTypeClause('Module', 'Default Configuration Scheme for Module'), 'objectType = "Module - Default Configuration Scheme for Module"');
  assert.equal(
    selectTypeClause('Project Reference', 'Default Configuration Scheme for Project Reference'),
    'objectType like "Project Reference - Default Configuration~"',
    'names over 50 characters were cut and got a code',
  );
  assert.equal(selectTypeClause('Team assignment', 'SGSD Team Assignement Field Context'), 'objectType like "Team assignment - SGSD Team Assignement F~"');
  const q = selectQueries('Product', 'SGSD Product');
  assert.equal(q.all, 'objectSchema = "Project Specific Select Field" AND objectType = "Product - SGSD Product" AND Disabled != true');
  assert.equal(q.restricted, 'objectSchema = "Project Specific Select Field" AND objectType = "Product - SGSD Product" AND Organizations is not EMPTY');
  assert.equal(q.forOrg('SLV'), 'objectSchema = "Project Specific Select Field" AND objectType = "Product - SGSD Product" AND Disabled != true AND Organizations = "SLV"');
});

test('names are put in as quoted values and cannot break out', () => {
  assert.equal(aqlString('x" OR Name like "'), '"x\\" OR Name like \\""');
  assert.equal(aqlString('a\\'), '"a\\\\"');
  assert.equal(selectQueries('Product', 'SGSD Product').forOrg('x" OR Name like "').endsWith('Organizations = "x\\" OR Name like \\""'), true);
  assert.equal(selectTypeClause('P"', 'c'), 'objectType = "P\\" - c"');
});

test('SGSD Change Assets go by the customer named like the organization', () => {
  const s = 'objectSchema = "SGSD Change Assets" AND ';
  assert.equal(changeAql('Customer', 'UK'), `${s}objectType = Customer AND Name = "UK"`);
  assert.equal(changeAql('Product', 'UK'), `${s}objectType = Product AND Customer = "UK"`);
  assert.equal(changeAql('Component', 'UK'), `${s}objectType = Component AND object HAVING outboundReferences(objectType = Product AND Customer = "UK")`);
  assert.equal(changeAql('security_level', 'SLV'), `${s}objectType = security_level AND Name = "SLV"`);
  assert.equal(changeAql('Something else', 'UK'), null);
  assert.equal(changeAql('Product', ' '), null);
  assert.equal(changeIdsAql(['1', '22']), `${s}objectId in (1, 22)`);
  assert.equal(changeIdsAql([]), null);
});

test('fields for one work type lose their values on tickets of another work type', () => {
  const issues = [
    { fields: { issuetype: { name: 'Change' }, c: [{ objectId: '1' }], p: [{ objectId: '2' }] } },
    { fields: { issuetype: { name: 'IR' }, c: [{ objectId: '1' }], p: [{ objectId: '2' }] } },
    { fields: { c: [{ objectId: '1' }] } },
    { fields: { issuetype: { name: 'RF' } } },
  ];
  blankOtherWorkTypes(issues, ['c']);
  assert.deepEqual(issues[0].fields.c, [{ objectId: '1' }]);
  assert.equal(issues[1].fields.c, null);
  assert.deepEqual(issues[1].fields.p, [{ objectId: '2' }], 'other fields are untouched');
  assert.equal(issues[2].fields.c, null, 'unknown work type counts as another one');
  assert.equal('c' in issues[3].fields, false);
});

test('asset ids are read from field values', () => {
  assert.deepEqual(assetIds([{ objectId: '9801', workspaceId: 'w' }, { objectId: 'x' }, null, { id: 'w:1' }]), ['9801']);
  assert.deepEqual(assetIds(null), []);
  assert.deepEqual(assetIds({ objectId: 12 }), ['12']);
  assert.equal(idsAql(['1', '22']), 'objectId in (1, 22)');
  assert.equal(idsAql([]), null);
  const issues = [{ fields: { a: [{ objectId: '1' }, { objectId: '2' }], b: [{ objectId: '2' }] } }, { fields: { a: null } }];
  assert.deepEqual(usedAssetIds(issues, ['a', 'b', 'c']), ['1', '2']);
});

test('asset values get their names, for tables and charts', () => {
  const issues = [
    { fields: { p: [{ objectId: '1' }, { objectId: '3' }], other: 'x' } },
    { fields: { p: [{ objectId: '2' }] } },
    { fields: { p: null } },
    { fields: {} },
  ];
  nameAssetValues(issues, ['p'], new Map([['1', 'AEGIS'], ['2', 'TSW-APP']]));
  assert.deepEqual(issues[0].fields, { p: [{ name: 'AEGIS' }], other: 'x' }, 'an asset without a name is left out');
  assert.equal(issues[2].fields.p, null);
  assert.equal(customCell(issues[0].fields.p), 'AEGIS');
  const ctx = { customFields: [{ id: 'p', name: 'Product' }] };
  assert.deepEqual(distinctValues(issues, 'p', ctx).map((v) => v.value).sort(), ['AEGIS', 'None', 'TSW-APP']);
});
