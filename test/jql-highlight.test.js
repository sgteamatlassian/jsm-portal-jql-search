import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jqlPieces } from '../src/lib/jql-highlight.js';

const kinds = (text) => jqlPieces(text).filter((p) => p.kind !== 'space').map((p) => [p.text, p.kind]);

test('the pieces join back to the query exactly', () => {
  for (const q of ['', 'created >= -30d order by created DESC', 'a = "x y" AND (b in (1, 2))', 'status = "open', "x ~ 'it''s' !"]) {
    assert.equal(jqlPieces(q).map((p) => p.text).join(''), q);
  }
});

test('fields, operators, values and keywords are told apart', () => {
  assert.deepEqual(kinds('created >= -30d AND status = Open order by created DESC'), [
    ['created', 'field'], ['>=', 'operator'], ['-30d', 'number'], ['AND', 'keyword'],
    ['status', 'field'], ['=', 'operator'], ['Open', 'value'],
    ['order', 'keyword'], ['by', 'keyword'], ['created', 'field'], ['DESC', 'keyword'],
  ]);
});

test('quoted field names, quoted values, lists and functions', () => {
  assert.deepEqual(kinds('"Product (SGSD)" = "SYM TMS" AND type in (Change, IR) AND assignee = currentUser()'), [
    ['"Product (SGSD)"', 'field'], ['=', 'operator'], ['"SYM TMS"', 'string'], ['AND', 'keyword'],
    ['type', 'field'], ['in', 'keyword'], ['(', 'punct'], ['Change', 'value'], [',', 'punct'], ['IR', 'value'], [')', 'punct'],
    ['AND', 'keyword'], ['assignee', 'field'], ['=', 'operator'], ['currentUser', 'function'], ['(', 'punct'], [')', 'punct'],
  ]);
  assert.deepEqual(kinds('Customer is not EMPTY'), [['Customer', 'field'], ['is', 'keyword'], ['not', 'keyword'], ['EMPTY', 'keyword']]);
});
