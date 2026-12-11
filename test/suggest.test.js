import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applySuggestion, buildSuggestData, jqlAllowsWorkType, jqlContext, jqlWord, suggestionsFor } from '../src/lib/suggest.js';

const data = buildSuggestData({
  lists: {
    projects: ['SLV', 'SGSD'],
    statuses: ['Open', 'In Analysis', 'In Progress', 'Closed', 'Open'],
    types: ['PR', 'IR'],
    priorities: ['Major', 'Minor'],
    versions: ['SLV 5.2', '2026.1'],
  },
  customFields: [{ id: 'customfield_10407', name: 'Urgency' }, { id: 'customfield_1', name: 'status' }, { id: 'bad', name: 'X' }],
});
const ctx = (text) => jqlContext(text);
const labels = (text) => suggestionsFor(ctx(text), data).map((s) => s.label);

test('suggestion data: system fields, sorted unique values, approved custom fields', () => {
  const names = data.fields.map((f) => f.name);
  assert.ok(names.includes('status') && names.includes('Urgency'));
  assert.equal(names.filter((n) => n.toLowerCase() === 'status').length, 1, 'a custom field cannot shadow a system field');
  assert.ok(!names.includes('X') && !names.includes('assignee') && !names.includes('reporter'));
  assert.deepEqual(data.fields.find((f) => f.name === 'status').values, ['Closed', 'In Analysis', 'In Progress', 'Open']);
  assert.deepEqual(data.fields.find((f) => f.name === 'resolution').values, ['Unresolved']);
  assert.deepEqual(data.fields.find((f) => f.name === 'component').values, []);
  assert.deepEqual(data.fields.find((f) => f.name === 'Urgency').aliases, ['cf[10407]']);
  const withAssets = buildSuggestData({ customFields: [{ id: 'customfield_10463', name: 'Product', values: ['TSW-APP', 'AEGIS', 'AEGIS'] }] });
  const product = withAssets.fields.find((f) => f.name === 'Product');
  assert.deepEqual([product.kind, product.values], ['list', ['AEGIS', 'TSW-APP']], 'asset fields bring their values');
  assert.equal('onlyType' in product, false);
  assert.deepEqual(suggestionsFor(jqlContext('Product = '), withAssets).map((x) => x.insert), ['AEGIS', '"TSW-APP"']);
});

test('fields for one work type are not suggested once the query names another work type', () => {
  for (const [q, ok] of [
    ['', true],
    ['project = SGSD AND status = Open', true],
    ['type = Change', true],
    ['issuetype = "change" AND status = Open', true],
    ['type in (IR, Change)', true],
    ['type = IR OR type = Change', true],
    ['type = IR', false],
    ['project = SGSD AND issuetype in (IR, "RF")', false],
    ['type != Change', false],
    ['type not in (Change, IR)', false],
    ['type != IR', true],
    ['summary ~ "type = IR"', true],
    ['type = ', true],
  ]) {
    assert.equal(jqlAllowsWorkType(q, 'Change'), ok, q);
  }
  const data = buildSuggestData({
    customFields: [
      { id: 'customfield_10155', name: 'Product (SGSD)', values: ['GEM', 'INFRA'], onlyType: 'Change' },
      { id: 'customfield_10463', name: 'Product', values: ['AEGIS'] },
    ],
  });
  const labels = (q) => suggestionsFor(jqlContext(q), data, q).map((s) => s.label);
  assert.deepEqual(labels('type = Change AND Prod'), ['Product (SGSD)', 'Product']);
  assert.deepEqual(labels('Prod'), ['Product (SGSD)', 'Product'], 'no work type named: offered');
  assert.deepEqual(labels('type = IR AND Prod'), ['Product']);
  assert.deepEqual(labels('type = Change AND "Product (SGSD)" = '), ['GEM', 'INFRA']);
  assert.deepEqual(labels('type = IR AND "Product (SGSD)" = '), []);
  assert.deepEqual(labels('type = IR AND Product = '), ['AEGIS']);
  assert.deepEqual(labels('type = RF ORDER BY Prod'), ['Product']);
});

test('context: field, operator, value, keyword', () => {
  assert.deepEqual(ctx(''), { kind: 'field', field: null, prefix: '', from: 0, to: 0, empty: false, afterNot: false });
  assert.equal(ctx('sta').kind, 'field');
  assert.equal(ctx('sta').prefix, 'sta');
  assert.equal(ctx('status ').kind, 'operator');
  assert.equal(ctx('status ').field, 'status');
  assert.equal(ctx('status =').kind, 'operator', 'an operator still being typed');
  assert.equal(ctx('status = ').kind, 'value');
  assert.deepEqual([ctx('status = Op').kind, ctx('status = Op').prefix, ctx('status = Op').from], ['value', 'Op', 9]);
  assert.deepEqual([ctx('status = "In A').kind, ctx('status = "In A').prefix, ctx('status = "In A').from], ['value', 'In A', 9]);
  assert.equal(ctx('status = Open ').kind, 'keyword');
  assert.equal(ctx('status = Open AND ').kind, 'field');
  assert.equal(ctx('status = Open and (pri').prefix, 'pri');
  assert.equal(ctx('NOT sta').kind, 'field');
  assert.equal(ctx('"Urgency" ').field, 'Urgency');
});

test('context: lists, IS, functions, ORDER BY', () => {
  assert.equal(ctx('status in ').kind, null, 'the list has not been opened');
  assert.equal(ctx('status in (').kind, 'value');
  assert.equal(ctx('status in (Open, ').kind, 'value');
  assert.equal(ctx('status in (Open, "In A').prefix, 'In A');
  assert.equal(ctx('status in (Open) ').kind, 'keyword');
  assert.equal(ctx('status not ').afterNot, true);
  assert.equal(ctx('status not in (').kind, 'value');
  assert.equal(ctx('resolution is ').empty, true);
  assert.equal(ctx('resolution is not ').empty, true);
  assert.equal(ctx('resolution is not EMPTY ').kind, 'keyword');
  assert.equal(ctx('created >= startOfDay() ').kind, 'keyword');
  assert.equal(ctx('created >= startOfDay(-1d) and ').kind, 'field');
  assert.equal(ctx('status = Open order by ').kind, 'orderField');
  assert.equal(ctx('order by created ').kind, 'orderDir');
  assert.equal(ctx('order by created desc, ').kind, 'orderField');
  assert.equal(ctx('order by created desc ').kind, null);
});

test('context: only the text before the cursor counts; odd input gives nothing', () => {
  const c = jqlContext('status = Open AND priority = Major', 11);
  assert.deepEqual([c.kind, c.prefix, c.from, c.to], ['value', 'Op', 9, 11]);
  assert.equal(ctx('status was ').kind, null);
  assert.equal(ctx('status was Open and ').kind, 'field', 'suggestions come back after the next AND');
  assert.equal(ctx('= ').kind, null);
  assert.equal(ctx('status = = ').kind, null);
  assert.equal(ctx('status = Open =').kind, null);
});

test('suggestions follow the context and the viewer data', () => {
  assert.deepEqual(labels('sta'), ['status', 'statusCategory']);
  assert.deepEqual(labels('status'), ['status', 'statusCategory']);
  assert.deepEqual(labels('statusCategory'), [], 'nothing left to suggest for a complete word');
  assert.deepEqual(labels('urg'), ['Urgency']);
  assert.deepEqual(labels('status '), ['=', '!=', 'in', 'not in', 'is', 'is not']);
  assert.deepEqual(labels('summary '), ['~', '!~', 'is', 'is not']);
  assert.deepEqual(labels('status not '), ['in']);
  assert.deepEqual(labels('status = '), ['Closed', 'In Analysis', 'In Progress', 'Open']);
  assert.deepEqual(labels('status = in'), ['In Analysis', 'In Progress']);
  assert.deepEqual(labels('status = "In P'), ['In Progress']);
  assert.deepEqual(labels('type = '), ['IR', 'PR'], 'alias of issuetype');
  assert.deepEqual(labels('status = pro'), ['In Progress'], 'contains, when nothing starts with it');
  assert.deepEqual(labels('resolution is not '), ['EMPTY']);
  assert.deepEqual(labels('component = '), [], 'no list for this viewer');
  assert.deepEqual(labels('assignee = '), [], 'people are never suggested');
  assert.deepEqual(labels('nosuchfield '), ['=', '!=', '~', '!~', 'in', 'not in', '>', '>=', '<', '<=', 'is', 'is not']);
  assert.deepEqual(labels('status = Open '), ['AND', 'OR', 'ORDER BY']);
  assert.deepEqual(labels('status = Open o'), ['OR', 'ORDER BY']);
  assert.deepEqual(labels('order by created '), ['ASC', 'DESC']);
  assert.ok(labels('created >= ').includes('startOfMonth()'));
  assert.ok(!labels('order by ').includes('text'));
  assert.ok(labels('').length <= 12);
});

test('a suggestion is written as valid JQL and replaces the word being typed', () => {
  assert.equal(jqlWord('status'), 'status');
  assert.equal(jqlWord('Planned Release'), '"Planned Release"');
  assert.equal(jqlWord('In Progress', true), '"In Progress"');
  assert.equal(jqlWord('SLV 5.2 "beta"', true), '"SLV 5.2 \\"beta\\""');
  assert.equal(jqlWord('-7d', true), '-7d');
  assert.equal(jqlWord('19.09', true), '"19.09"', 'a bare number would be read as an id');
  assert.equal(jqlWord('2026', true), '"2026"');
  assert.equal(jqlWord('startOfDay()', true), 'startOfDay()');
  assert.equal(jqlWord('SLV-PROD', true), '"SLV-PROD"');
  assert.equal(jqlWord('Order', true), '"Order"', 'reserved words are quoted');

  const pick = (text, label, cursor) => {
    const c = jqlContext(text, cursor);
    const s = suggestionsFor(c, data).find((x) => x.label === label);
    return applySuggestion(text, c, s.insert);
  };
  assert.deepEqual(pick('sta', 'status'), { text: 'status ', cursor: 7 });
  assert.deepEqual(pick('status ', 'in'), { text: 'status in (', cursor: 11 });
  assert.deepEqual(pick('status = "In A', 'In Analysis'), { text: 'status = "In Analysis" ', cursor: 23 });
  assert.deepEqual(pick('status in (Open, in', 'In Progress'), { text: 'status in (Open, "In Progress" ', cursor: 31 });
  assert.deepEqual(pick('status = Op AND priority = Major', 'Open', 11), { text: 'status = Open AND priority = Major', cursor: 13 });
  assert.deepEqual(pick('status = Open o', 'ORDER BY'), { text: 'status = Open ORDER BY ', cursor: 23 });
});
