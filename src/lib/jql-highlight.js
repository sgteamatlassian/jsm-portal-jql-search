// Colours for the JQL field: splits a query into pieces for display. Pure, no Forge imports.
// It never changes or validates the query; joining the pieces' text gives the input back exactly.

const KEYWORDS = new Set([
  'and', 'or', 'not', 'in', 'is', 'was', 'changed', 'empty', 'null', 'order', 'by', 'asc', 'desc',
  'from', 'to', 'on', 'during', 'before', 'after',
]);

const PIECE = new RegExp(
  [
    '(\\s+)', // 1 space
    '("(?:[^"\\\\]|\\\\.)*"?|\'(?:[^\'\\\\]|\\\\.)*\'?)', // 2 quoted text (may still be open while typing)
    '(!=|!~|>=|<=|=|~|>|<)', // 3 operator
    '([(),])', // 4 punctuation
    '([^\\s"\'()=!~<>,]+)', // 5 word
    '([\\s\\S])', // 6 anything else, one character
  ].join('|'),
  'g',
);

/**
 * [{ text, kind }] with kind: 'space' | 'string' | 'operator' | 'punct' | 'keyword' | 'function' | 'number'
 * | 'field' | 'value'. A word before an operator or keyword operator is a field, after one a value.
 */
export function jqlPieces(text) {
  const source = String(text ?? '');
  const out = [];
  let expectValue = false; // true after an operator: the next word is a value, not a field
  let afterOrderBy = false;
  for (const m of source.matchAll(PIECE)) {
    const [whole, space, quoted, operator, punct, word] = m;
    if (space) out.push({ text: whole, kind: 'space' });
    else if (quoted) {
      // "Field name" before an operator is a field; elsewhere quoted text is a value.
      out.push({ text: whole, kind: expectValue ? 'string' : 'quoted' });
      expectValue = false;
    } else if (operator) {
      out.push({ text: whole, kind: 'operator' });
      expectValue = true;
    } else if (punct) {
      out.push({ text: whole, kind: 'punct' });
      if (whole === '(' || whole === ',') expectValue = expectValue || inList(out);
    } else if (word) {
      const lower = word.toLowerCase();
      const next = source.slice(m.index + whole.length).trimStart()[0];
      if (KEYWORDS.has(lower)) {
        out.push({ text: whole, kind: 'keyword' });
        if (['in', 'is', 'was', 'changed', 'not', 'from', 'to', 'on', 'during', 'before', 'after'].includes(lower)) expectValue = lower !== 'not' || expectValue;
        if (['and', 'or'].includes(lower)) expectValue = false;
        if (lower === 'by') afterOrderBy = true;
        if (['in', 'is', 'was', 'from', 'to', 'on', 'during', 'before', 'after'].includes(lower)) expectValue = true;
      } else if (next === '(') {
        out.push({ text: whole, kind: 'function' });
        expectValue = false;
      } else if (/^[+-]?\d+(\.\d+)?[a-z]?$/i.test(word)) {
        out.push({ text: whole, kind: 'number' });
        expectValue = false;
      } else {
        out.push({ text: whole, kind: expectValue && !afterOrderBy ? 'value' : 'field' });
        expectValue = false;
      }
    } else out.push({ text: whole, kind: 'value' });
  }
  // Quoted text that turned out to stand before an operator is a field name.
  for (let i = 0; i < out.length; i += 1) {
    if (out[i].kind !== 'quoted') continue;
    const next = out.slice(i + 1).find((p) => p.kind !== 'space');
    const isField = next && (next.kind === 'operator' || (next.kind === 'keyword' && ['in', 'is', 'was', 'changed', 'not'].includes(next.text.toLowerCase())));
    out[i].kind = isField ? 'field' : 'string';
  }
  return out;
}

/** True when the last "(" opened a value list: `status in (`. */
function inList(pieces) {
  const before = pieces.slice(0, -1).filter((p) => p.kind !== 'space');
  for (let i = before.length - 1; i >= 0; i -= 1) {
    if (before[i].kind === 'punct' && before[i].text === '(') {
      const prev = before[i - 1];
      return Boolean(prev && prev.kind === 'keyword' && prev.text.toLowerCase() === 'in');
    }
    if (before[i].kind === 'punct' && before[i].text === ')') return false;
  }
  return false;
}
