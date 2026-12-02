import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeGadget,
  customFieldValues,
  GadgetInputError,
  normaliseGadgets,
  requiredFields,
  timeline,
  topCounts,
} from '../src/lib/charts.js';

const ctx = { requestTypeField: 'customfield_10010', customFields: [{ id: 'customfield_200', name: 'Product' }] };
const issue = (status, priority, extra = {}) => ({
  fields: { status: { name: status, statusCategory: { name: 'To Do' } }, priority: { name: priority }, ...extra },
});

test('pie counts by status, sorted', () => {
  const r = computeGadget({ type: 'pie', field: 'status' }, [issue('Open', 'High'), issue('Done', 'Low'), issue('Open', 'Low')], ctx);
  assert.equal(r.title, 'Status');
  assert.deepEqual(r.rows.map((x) => [x.label, x.value]), [['Open', 2], ['Done', 1]]);
});

test('tail is folded into Other', () => {
  const m = new Map(Array.from({ length: 12 }, (_, i) => [`v${i}`, 12 - i]));
  const rows = topCounts(m, 10);
  assert.equal(rows.length, 10);
  assert.deepEqual(rows.at(-1), { label: 'Other', value: 3 + 2 + 1 });
});

test('custom field value shapes', () => {
  assert.deepEqual(customFieldValues(null), ['None']);
  assert.deepEqual(customFieldValues({ value: 'A' }), ['A']);
  assert.deepEqual(customFieldValues([{ value: 'A' }, { value: 'B' }]), ['A', 'B']);
  assert.deepEqual(customFieldValues({ value: 'EU', child: { value: 'Vienna' } }), ['EU › Vienna']);
  assert.deepEqual(customFieldValues(['l1', 'l2']), ['l1', 'l2']);
  assert.deepEqual(customFieldValues([]), ['None']);
  assert.deepEqual(customFieldValues(3), ['3']);
});

test('multi-value custom field counts each value', () => {
  const r = computeGadget(
    { type: 'bar', field: 'customfield_200' },
    [issue('Open', 'High', { customfield_200: [{ value: 'A' }, { value: 'B' }] }), issue('Open', 'High', { customfield_200: { value: 'A' } })],
    ctx,
  );
  assert.deepEqual(r.rows.map((x) => [x.x, x.y]), [['A', 2], ['B', 1]]);
});

test('stacked bar: status by priority', () => {
  const r = computeGadget(
    { type: 'stacked', field: 'status', field2: 'priority' },
    [issue('Open', 'High'), issue('Open', 'Low'), issue('Open', 'High'), issue('Done', 'Low')],
    ctx,
  );
  assert.equal(r.title, 'Status by Priority');
  assert.deepEqual(r.rows, [
    { x: 'Done', series: 'Low', y: 1 },
    { x: 'Open', series: 'High', y: 2 },
    { x: 'Open', series: 'Low', y: 1 },
  ]);
});

test('timeline fills empty buckets and counts created vs resolved', () => {
  const { rows } = timeline(
    [
      { fields: { created: '2026-01-15T10:00:00.000+0000', resolutiondate: '2026-03-02T10:00:00.000+0000' } },
      { fields: { created: '2026-01-20T10:00:00.000+0000', resolutiondate: null } },
    ],
    'month',
  );
  assert.deepEqual(rows, [
    { x: '2026-01', y: 2, series: 'Created' },
    { x: '2026-01', y: 0, series: 'Resolved' },
    { x: '2026-02', y: 0, series: 'Created' },
    { x: '2026-02', y: 0, series: 'Resolved' },
    { x: '2026-03', y: 0, series: 'Created' },
    { x: '2026-03', y: 1, series: 'Resolved' },
  ]);
});

test('weekly buckets start on Monday', () => {
  const { rows } = timeline([{ fields: { created: '2026-12-03T10:00:00.000Z' } }], 'week'); // Thursday
  assert.equal(rows[0].x, '2026-11-30');
});

test('gadget validation', () => {
  const allowed = ['status', 'priority'];
  assert.deepEqual(normaliseGadgets([{ type: 'timeline', period: 'bogus' }], allowed), [{ id: 'g1', type: 'timeline', period: 'week' }]);
  assert.throws(() => normaliseGadgets([{ type: 'pie', field: 'secret' }], allowed), GadgetInputError);
  assert.throws(() => normaliseGadgets([{ type: 'stacked', field: 'status', field2: 'status' }], allowed), /different/);
  assert.throws(() => normaliseGadgets([{ type: 'radar' }], allowed), GadgetInputError);
  assert.throws(() => normaliseGadgets(Array(7).fill({ type: 'timeline' }), allowed), /At most 6/);
});

test('required fields include visibility fields and the request type field', () => {
  const f = requiredFields([{ type: 'pie', field: 'requestType' }, { type: 'timeline' }], ctx);
  assert.deepEqual(f.sort(), ['created', 'customfield_10010', 'project', 'resolutiondate', 'security'].sort());
});

test('conditions: exclude Closed from a status pie', async () => {
  const { computeGadget: cg } = await import('../src/lib/charts.js');
  const r = cg(
    { type: 'pie', field: 'status', conditions: [{ field: 'status', op: 'notIn', values: ['Closed'] }] },
    [issue('Open', 'High'), issue('Closed', 'Low'), issue('Closed', 'Low'), issue('Waiting', 'Low')],
    ctx,
  );
  assert.deepEqual(r.rows.map((x) => x.label).sort(), ['Open', 'Waiting']);
  assert.equal(r.note, 'Only tickets where Status is not Closed.');
});

test('conditions: AND across fields, "is" keeps only matching values', async () => {
  const { applyConditions } = await import('../src/lib/charts.js');
  const issues = [issue('Open', 'High'), issue('Open', 'Low'), issue('Closed', 'High')];
  const kept = applyConditions(
    issues,
    [
      { field: 'priority', op: 'in', values: ['High'] },
      { field: 'status', op: 'notIn', values: ['Closed'] },
    ],
    ctx,
  );
  assert.equal(kept.length, 1);
  assert.equal(kept[0].fields.status.name, 'Open');
});

test('conditions are validated against allowed fields', () => {
  const allowed = ['status', 'priority'];
  assert.deepEqual(
    normaliseGadgets([{ type: 'pie', field: 'status', conditions: [{ field: 'status', op: 'notIn', values: ['Closed', 'Closed'] }] }], allowed)[0].conditions,
    [{ field: 'status', op: 'notIn', values: ['Closed'] }],
  );
  assert.throws(() => normaliseGadgets([{ type: 'pie', field: 'status', conditions: [{ field: 'secret', op: 'in', values: ['x'] }] }], allowed), GadgetInputError);
  assert.throws(() => normaliseGadgets([{ type: 'pie', field: 'status', conditions: [{ field: 'status', op: 'eq', values: ['x'] }] }], allowed), GadgetInputError);
  assert.throws(() => normaliseGadgets([{ type: 'pie', field: 'status', conditions: [{ field: 'status', op: 'in', values: [] }] }], allowed), /at least one value/);
  assert.throws(() => normaliseGadgets([{ type: 'timeline', conditions: Array(4).fill({ field: 'status', op: 'in', values: ['a'] }) }], allowed), /at most 3/);
});

test('distinct values for the condition picker', async () => {
  const { distinctValues } = await import('../src/lib/charts.js');
  assert.deepEqual(distinctValues([issue('Open', 'H'), issue('Closed', 'H'), issue('Open', 'L')], 'status', ctx), [
    { value: 'Open', count: 2 },
    { value: 'Closed', count: 1 },
  ]);
});

test('required fields include condition fields', () => {
  assert.ok(requiredFields([{ type: 'timeline', conditions: [{ field: 'priority', op: 'in', values: ['x'] }] }], ctx).includes('priority'));
});
