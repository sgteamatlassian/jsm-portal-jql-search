import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildXlsx, columnLetter, crc32, excelSerial, exportCell, exportWidth, xmlText, zipStored } from '../src/lib/xlsx.js';

const text = (bytes) => new TextDecoder().decode(bytes);

test('crc32 and column letters', () => {
  assert.equal(crc32(new TextEncoder().encode('123456789')), 0xcbf43926);
  assert.deepEqual([0, 25, 26, 27, 701, 702].map(columnLetter), ['A', 'Z', 'AA', 'AB', 'ZZ', 'AAA']);
});

test('the zip lists every file once and ends with the directory', () => {
  const zip = zipStored([{ name: 'a.txt', text: 'hello' }, { name: 'dir/ü.txt', text: 'x' }]);
  assert.deepEqual([...zip.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  const end = zip.length - 22;
  assert.deepEqual([...zip.slice(end, end + 4)], [0x50, 0x4b, 0x05, 0x06]);
  assert.equal(zip[end + 10], 2); // entries
  assert.ok(text(zip).includes('hello'));
});

test('text is escaped and control characters are dropped', () => {
  assert.equal(xmlText('a < b & "c"\u0001'), 'a &lt; b &amp; &quot;c&quot;');
});

test('dates become Excel day numbers in local time', () => {
  assert.equal(excelSerial('2026-12-11T00:00:00Z', 0), 46367);
  assert.ok(Math.abs(excelSerial('2026-12-11T12:00:00Z', -60) - (46367 + 13 / 24)) < 1e-9); // one hour ahead of UTC
  assert.equal(excelSerial('nonsense', 0), null);
});

test('a workbook carries the header, the rows and the about lines', () => {
  const xlsx = text(
    buildXlsx({
      columns: [{ label: 'Key', width: 14 }, { label: 'Status', width: 20 }, { label: 'Created', width: 19 }, { label: 'Due', width: 13 }],
      rows: [['SLV-1', { text: 'Work in Progress', tone: 'indeterminate' }, { date: '2026-12-11T00:00:00Z' }, { day: '2026-12-15' }], ['SLV-2', { text: 'Closed', tone: 'done' }, '', '']],
      about: ['Query: status = "A & B"'],
      offsetMinutes: 0,
    }),
  );
  for (const name of ['[Content_Types].xml', 'xl/workbook.xml', 'xl/styles.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml']) assert.ok(xlsx.includes(name), name);
  assert.ok(xlsx.includes('<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">Key</t></is></c>'));
  assert.ok(xlsx.includes('<c r="B2" s="5" t="inlineStr"><is><t xml:space="preserve">Work in Progress</t></is></c>'));
  assert.ok(xlsx.includes('<c r="B3" s="6" t="inlineStr">'));
  assert.ok(xlsx.includes('<c r="C2" s="3"><v>46367</v></c>'));
  assert.ok(xlsx.includes('<c r="D2" s="4"><v>46371</v></c>'));
  assert.ok(xlsx.includes('<autoFilter ref="A1:D3"/>'));
  assert.ok(xlsx.includes('Query: status = &quot;A &amp; B&quot;'));
});

test('table cells are exported with the content shown on screen', () => {
  assert.equal(exportCell('type', { name: 'Change', id: '1' }), 'Change');
  assert.deepEqual(exportCell('status', { name: 'Closed', category: 'done' }), { text: 'Closed', tone: 'done' });
  assert.deepEqual(exportCell('created', '2026-12-11T10:00:00.000+0100'), { date: '2026-12-11T10:00:00.000+0100' });
  assert.deepEqual(exportCell('dueDate', '2026-12-15'), { day: '2026-12-15' });
  assert.equal(exportCell('dueDate', null), '');
  assert.equal(exportCell('assignee', ''), 'Unassigned');
  assert.equal(exportCell('resolution', ''), 'Unresolved');
  assert.equal(exportCell('links', [{ key: 'SLV-1' }, { key: 'SLV-2' }]), 'SLV-1, SLV-2');
  assert.equal(exportCell('customfield_1', ['AEGIS', 'UPAM']), 'AEGIS, UPAM');
  assert.equal(exportCell('summary', 'Hello'), 'Hello');
  assert.equal(exportWidth('summary', 'Summary', []), 60);
  assert.equal(exportWidth('key', 'Key', ['SGSD-60652']), 13);
});
