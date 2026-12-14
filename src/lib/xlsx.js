// A small Excel (.xlsx) writer for the table export. Pure, no dependencies, no Forge imports.
//
// An .xlsx file is a zip of XML files. This writes them uncompressed ("stored"), which every spreadsheet
// program reads. It covers what the export needs: one data sheet with a styled header row, column widths,
// text, dates and coloured status cells, and an "About" sheet with lines of text.

const encoder = new TextEncoder();

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Zip of [{ name, text }] without compression, as a Uint8Array. */
export function zipStored(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  const u16 = (v) => [v & 0xff, (v >>> 8) & 0xff];
  const u32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
  for (const f of files) {
    const name = encoder.encode(f.name);
    const data = encoder.encode(f.text);
    const crc = crc32(data);
    // version 2.0, UTF-8 names (bit 11), stored, fixed date 1 Jan 2020
    const common = [...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x5021), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0)];
    const local = new Uint8Array([0x50, 0x4b, 0x03, 0x04, ...common]);
    parts.push(local, name, data);
    central.push({ head: new Uint8Array([0x50, 0x4b, 0x01, 0x02, ...u16(20), ...common, ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset)]), name });
    offset += local.length + name.length + data.length;
  }
  let centralSize = 0;
  for (const c of central) {
    parts.push(c.head, c.name);
    centralSize += c.head.length + c.name.length;
  }
  parts.push(new Uint8Array([0x50, 0x4b, 0x05, 0x06, ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(centralSize), ...u32(offset), ...u16(0)]));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Text safe for XML: escaped, and without the control characters XML does not allow. */
export const xmlText = (v) =>
  String(v ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** "A", "B", … "Z", "AA" for column 0, 1, … */
export function columnLetter(index) {
  let n = index + 1;
  let s = '';
  while (n > 0) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/**
 * Excel's day number for a moment in time, shown in the reader's local time (Excel has no time zones).
 * offsetMinutes: Date#getTimezoneOffset() for that moment (minutes behind UTC).
 */
export function excelSerial(iso, offsetMinutes) {
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return null;
  const offset = offsetMinutes ?? new Date(ms).getTimezoneOffset();
  return (ms - offset * 60000) / 86400000 + 25569;
}

// Cell styles (index into cellXfs in STYLES).
const STYLE = { header: 1, text: 2, dateTime: 3, date: 4, indeterminate: 5, done: 6, plain: 0 };

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="2"><numFmt numFmtId="164" formatCode="d mmm yyyy, hh:mm"/><numFmt numFmtId="165" formatCode="d mmm yyyy"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFF1F2F4"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFE9F2FF"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFDCFFF1"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>
<border><left style="thin"><color rgb="FFDCDFE4"/></left><right style="thin"><color rgb="FFDCDFE4"/></right><top style="thin"><color rgb="FFDCDFE4"/></top><bottom style="thin"><color rgb="FFDCDFE4"/></bottom><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="7">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1"/>
<xf numFmtId="0" fontId="0" fillId="3" borderId="1" xfId="0" applyFill="1" applyBorder="1"/>
<xf numFmtId="0" fontId="0" fillId="4" borderId="1" xfId="0" applyFill="1" applyBorder="1"/>
</cellXfs>
</styleSheet>`;

const textCell = (ref, value, style) =>
  `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xmlText(String(value ?? '').slice(0, 32000))}</t></is></c>`;

/**
 * One cell of the data sheet. `cell` is a string, or
 * { date: iso } (date and time), { day: 'YYYY-MM-DD' } (date only), { text, tone: 'indeterminate' | 'done' }.
 */
function dataCell(ref, cell, offsetMinutes) {
  if (cell && typeof cell === 'object') {
    if (cell.date) {
      const n = excelSerial(cell.date, offsetMinutes);
      return n === null ? textCell(ref, '', STYLE.text) : `<c r="${ref}" s="${STYLE.dateTime}"><v>${n}</v></c>`;
    }
    if (cell.day) {
      // A calendar day has no time zone: count it as UTC midnight.
      const n = excelSerial(`${cell.day}T00:00:00Z`, 0);
      return n === null ? textCell(ref, '', STYLE.text) : `<c r="${ref}" s="${STYLE.date}"><v>${n}</v></c>`;
    }
    return textCell(ref, cell.text, STYLE[cell.tone] ?? STYLE.text);
  }
  return textCell(ref, cell, STYLE.text);
}

const SHEET_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">';

/**
 * The export as .xlsx bytes (Uint8Array).
 * columns: [{ label, width }] (width in characters); rows: arrays of cells (see dataCell), one per ticket;
 * about: lines of text for the second sheet (query, date, number of tickets).
 */
export function buildXlsx({ sheetName = 'Tickets', columns, rows, about = [], offsetMinutes }) {
  const last = columnLetter(Math.max(0, columns.length - 1));
  const cols = columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.max(6, Math.min(80, Number(c.width) || 14))}" customWidth="1"/>`).join('');
  const header = `<row r="1">${columns.map((c, i) => textCell(`${columnLetter(i)}1`, c.label, STYLE.header)).join('')}</row>`;
  const body = rows
    .map((row, r) => `<row r="${r + 2}">${columns.map((_, i) => dataCell(`${columnLetter(i)}${r + 2}`, row[i], offsetMinutes)).join('')}</row>`)
    .join('');
  const sheet1 =
    `${SHEET_HEAD}<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<cols>${cols}</cols><sheetData>${header}${body}</sheetData><autoFilter ref="A1:${last}${rows.length + 1}"/></worksheet>`;
  const sheet2 =
    `${SHEET_HEAD}<cols><col min="1" max="1" width="100" customWidth="1"/></cols><sheetData>` +
    `${about.map((line, r) => `<row r="${r + 1}">${textCell(`A${r + 1}`, line, STYLE.plain)}</row>`).join('')}</sheetData></worksheet>`;
  const name = xmlText(String(sheetName).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || 'Tickets');
  return zipStored([
    {
      name: '[Content_Types].xml',
      text:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    },
    {
      name: '_rels/.rels',
      text:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    },
    {
      name: 'xl/workbook.xml',
      text:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        `<sheets><sheet name="${name}" sheetId="1" r:id="rId1"/><sheet name="About" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      text:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>' +
        '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    },
    { name: 'xl/styles.xml', text: STYLES },
    { name: 'xl/worksheets/sheet1.xml', text: sheet1 },
    { name: 'xl/worksheets/sheet2.xml', text: sheet2 },
  ]);
}

/** Most tickets one export loads. */
export const EXPORT_MAX_ROWS = 1000;

/**
 * A table cell (as the tableData resolver returns it) as an export cell. Same content as on screen;
 * icons become their names.
 */
export function exportCell(columnId, value) {
  switch (columnId) {
    case 'type':
      return value?.name ?? '';
    case 'status':
      return { text: value?.name ?? '', tone: value?.category };
    case 'created':
    case 'updated':
    case 'resolved':
      return value ? { date: value } : '';
    case 'dueDate':
      return value ? { day: String(value).slice(0, 10) } : '';
    case 'assignee':
      return value || 'Unassigned';
    case 'resolution':
      return value || 'Unresolved';
    case 'links':
      return (value ?? []).map((l) => l.key).join(', ');
    default:
      if (Array.isArray(value)) return value.join(', ');
      return typeof value === 'string' ? value : '';
  }
}

/** Column width in characters: wide enough for the header and most values, within sensible limits. */
export function exportWidth(columnId, label, cells) {
  if (columnId === 'summary') return 60;
  if (['created', 'updated', 'resolved'].includes(columnId)) return 19;
  if (columnId === 'dueDate') return 13;
  const longest = cells.reduce((n, c) => Math.max(n, String(typeof c === 'object' && c ? c.text ?? '' : c ?? '').length), String(label ?? '').length);
  return Math.max(8, Math.min(45, longest + 3));
}
