import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JqlRejectedError } from '../src/lib/jql.js';
import {
  FilterInputError,
  isPresetVisible,
  mergeSharedFilters,
  normaliseFilter,
  normalisePresets,
} from '../src/lib/filters.js';

test('normaliseFilter trims and validates', () => {
  assert.deepEqual(normaliseFilter({ name: '  Open ', jql: ' status = Open ' }), { name: 'Open', jql: 'status = Open' });
  assert.throws(() => normaliseFilter({ name: ' ', jql: '' }), FilterInputError);
  assert.throws(() => normaliseFilter({ name: 'x'.repeat(81), jql: '' }), FilterInputError);
  assert.throws(() => normaliseFilter({ name: 'evil', jql: 'a = 1) OR (b = 2' }), JqlRejectedError);
});

test('preset visibility by organization', () => {
  assert.equal(isPresetVisible({ orgs: [] }, ['Acme Ltd']), true);
  assert.equal(isPresetVisible({ orgs: ['Acme Ltd'] }, ['Acme Ltd']), true);
  assert.equal(isPresetVisible({ orgs: ['Globex'] }, ['Acme Ltd']), false);
  assert.equal(isPresetVisible({ orgs: ['Globex'] }, []), false);
});

test('shared filters exclude own and duplicates', () => {
  const a = { id: '1', name: 'B', ownerAccountId: 'u2' };
  const b = { id: '2', name: 'A', ownerAccountId: 'u3' };
  const mine = { id: '3', name: 'C', ownerAccountId: 'me' };
  assert.deepEqual(mergeSharedFilters([[a, mine], [a, b]], 'me').map((f) => f.id), ['2', '1']);
});

test('presets drop unknown orgs and report bad JQL with position', () => {
  assert.deepEqual(normalisePresets([{ id: 'p1', name: 'Open', jql: 'status = Open', orgs: ['Acme Ltd', 'Nope'] }], ['Acme Ltd']), [
    { id: 'p1', name: 'Open', jql: 'status = Open', orgs: ['Acme Ltd'] },
  ]);
  assert.throws(() => normalisePresets([{ name: 'ok', jql: '' }, { name: 'bad', jql: '(' }], []), /Preset 2 \(bad\)/);
});
