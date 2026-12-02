import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  adfToText,
  availableColumns,
  cellValue,
  DashboardInputError,
  DEFAULT_COLUMNS,
  linkedIssues,
  normaliseDashboard,
  orderByFor,
  tableFields,
} from '../src/lib/dashboards.js';

const ctx = { requestTypeField: 'customfield_10010', customFields: [{ id: 'customfield_200', name: 'External Reference' }] };
const chartFields = ['status', 'priority'];

test('a table gadget gets default columns, page size and its own JQL copy', () => {
  const d = normaliseDashboard({ name: ' STL ', gadgets: [{ type: 'table', title: 'Backlog', jql: 'status = Backlog' }] }, ctx, chartFields);
  assert.equal(d.name, 'STL');
  assert.deepEqual(d.gadgets[0], {
    id: 'g1', type: 'table', title: 'Backlog', jql: 'status = Backlog', width: 'full', columns: DEFAULT_COLUMNS, pageSize: 10,
  });
});

test('columns are limited to standard + admin-approved fields', () => {
  const d = normaliseDashboard(
    { name: 'x', gadgets: [{ type: 'table', jql: '', columns: ['key', 'customfield_200', 'customfield_999', 'key'] }] },
    ctx,
    chartFields,
  );
  assert.deepEqual(d.gadgets[0].columns, ['key', 'customfield_200']);
  assert.ok(availableColumns(ctx).some((c) => c.id === 'customfield_200'));
  assert.ok(!availableColumns({ customFields: [] }).some((c) => c.id === 'requestType'));
});

test('sorting only via whitelisted fields; unknown sorts are dropped', () => {
  assert.equal(orderByFor({ column: 'updated', dir: 'desc' }, ctx), 'updated DESC');
  assert.equal(orderByFor({ column: 'customfield_200', dir: 'asc' }, ctx), 'cf[200] ASC');
  assert.equal(orderByFor({ column: 'customfield_999', dir: 'asc' }, ctx), null);
  assert.equal(orderByFor({ column: 'labels', dir: 'asc' }, ctx), null);
  assert.equal(orderByFor({ column: 'updated; DROP', dir: 'asc' }, ctx), null);
  const d = normaliseDashboard({ name: 'x', gadgets: [{ type: 'table', jql: '', sort: { column: 'labels', dir: 'asc' } }] }, ctx, chartFields);
  assert.equal(d.gadgets[0].sort, undefined);
});

test('chart gadgets reuse chart validation; unsafe JQL is rejected', () => {
  const d = normaliseDashboard(
    { name: 'x', gadgets: [{ type: 'pie', field: 'status', jql: 'project = SGSD', width: 'half', conditions: [{ field: 'status', op: 'notIn', values: ['Closed'] }] }] },
    ctx,
    chartFields,
  );
  assert.equal(d.gadgets[0].type, 'pie');
  assert.equal(d.gadgets[0].width, 'half');
  assert.deepEqual(d.gadgets[0].conditions, [{ field: 'status', op: 'notIn', values: ['Closed'] }]);
  assert.throws(() => normaliseDashboard({ name: 'x', gadgets: [{ type: 'pie', field: 'secret', jql: '' }] }, ctx, chartFields), /Gadget 1/);
  assert.throws(() => normaliseDashboard({ name: 'x', gadgets: [{ type: 'table', jql: 'a = b) OR (c = d' }] }, ctx, chartFields), DashboardInputError);
  assert.throws(() => normaliseDashboard({ name: '', gadgets: [] }, ctx, chartFields), /name/);
  assert.throws(() => normaliseDashboard({ name: 'x', gadgets: Array(13).fill({ type: 'table', jql: '' }) }, ctx, chartFields), /At most 12/);
});

test('fields, cells and links', () => {
  const f = tableFields(['key', 'fixVersions', 'customfield_200', 'customfield_999', 'requestType'], ctx);
  assert.ok(f.includes('security') && f.includes('fixVersions') && f.includes('customfield_200') && f.includes('customfield_10010'));
  assert.ok(!f.includes('customfield_999'));
  const issue = {
    key: 'SGSD-1',
    fields: {
      fixVersions: [{ name: 'STLG-SP1/27' }],
      customfield_200: 'RB37100-187',
      issuelinks: [
        { outwardIssue: { key: 'SGSTLG-4', fields: { status: { statusCategory: { key: 'done' } } } } },
        { inwardIssue: { key: 'SGSD-2', fields: { status: { statusCategory: { key: 'new' } } } } },
      ],
    },
  };
  assert.deepEqual(cellValue('fixVersions', issue, ctx), ['STLG-SP1/27']);
  assert.equal(cellValue('customfield_200', issue, ctx), 'RB37100-187');
  assert.equal(cellValue('customfield_999', issue, ctx), '');
  assert.deepEqual(linkedIssues(issue), [{ key: 'SGSTLG-4', done: true }, { key: 'SGSD-2', done: false }]);
});

test('ADF to text', () => {
  const doc = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }, { type: 'hardBreak' }, { type: 'text', text: 'world' }] }] };
  assert.equal(adfToText(doc), 'Hello\nworld\n');
});
