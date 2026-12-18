import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  adfToBlocks,
  attachmentIdsInHtml,
  commentViews,
  fileSize,
  imagesInHtml,
  MAX_FILE_BYTES,
  PIECE_BYTES,
  pieceCount,
  pieceRange,
  portalAttachmentIds,
  resolveMedia,
  visibleAttachments,
} from '../src/lib/attachments.js';

const img = (id, alt) => `<img src="https://site.atlassian.net/rest/api/3/attachment/content/${id}" alt="${alt}" width="300" />`;
const media = (alt) => ({ type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'uuid', type: 'file', ...(alt ? { alt } : {}) } }] });
const para = (text) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const doc = (...content) => ({ type: 'doc', content });
const att = (id, filename, extra = {}) => ({ id, filename, mimeType: 'image/png', size: 1000, created: `2026-01-0${id.slice(-1)}T10:00:00.000+0000`, author: { displayName: 'Ann' }, ...extra });

test('rendered text names the attachments it refers to', () => {
  const html = `<p>a</p>${img('11', 'one.png')}<a href="/rest/api/3/attachment/content/12">log.txt</a><img src="https://elsewhere/x.png" alt="x" />`;
  assert.deepEqual([...attachmentIdsInHtml(html)], ['11', '12']);
  assert.deepEqual(imagesInHtml(html), [{ id: '11', alt: 'one.png' }]);
  assert.deepEqual([...attachmentIdsInHtml(undefined)], []);
  assert.deepEqual(imagesInHtml(img('13', 'a &amp; b.png')), [{ id: '13', alt: 'a & b.png' }]);
});

test('embedded files are matched to attachments by order and file name', () => {
  const adf = doc(media('one.png'), para('text'), media('two.png'), media());
  assert.deepEqual(resolveMedia(adf, img('11', 'one.png') + img('12', 'two.png') + img('13', 'three.png')), ['11', '12', '13']);
  // Two files with the same name: in order.
  assert.deepEqual(resolveMedia(doc(media('a.png'), media('a.png')), img('21', 'a.png') + img('22', 'a.png')), ['21', '22']);
  // A file Jira did not render as an image stays unknown and does not shift the others.
  assert.deepEqual(resolveMedia(doc(media('doc.pdf'), media('two.png')), img('12', 'two.png')), [null, '12']);
  assert.deepEqual(resolveMedia(doc(media('one.png')), ''), [null]);
  // Files are rendered as links that carry the media id: an exact match, whatever the order.
  const link = (id, mediaId) => `<a href="/rest/api/3/attachment/content/${id}" data-attachment-name="x.xlsx" data-media-services-id="${mediaId}">x.xlsx</a>`;
  const file = (id) => ({ type: 'mediaGroup', content: [{ type: 'media', attrs: { id, type: 'file' } }] });
  assert.deepEqual(resolveMedia(doc(file('m-2'), media('one.png'), file('m-1')), link('31', 'm-1') + img('11', 'one.png') + link('32', 'm-2')), ['32', '11', '31']);
  assert.deepEqual(resolveMedia(doc(file('m-9')), link('31', 'm-1')), [null]);
});

test('text becomes blocks with the visible screenshots in place', () => {
  const visible = new Map([
    ['11', { id: '11', filename: 'one.png', image: true }],
    ['12', { id: '12', filename: 'log.txt', image: false }],
  ]);
  const adf = doc(para('before'), media('one.png'), para('after'), media('hidden.png'), media('log.txt'));
  const html = img('11', 'one.png') + img('99', 'hidden.png') + img('12', 'log.txt');
  const budget = { images: 5, chars: 1000 };
  assert.deepEqual(adfToBlocks(adf, html, visible, budget), [
    { type: 'rich', nodes: [para('before')] },
    { type: 'image', id: '11', name: 'one.png' },
    { type: 'rich', nodes: [para('after'), para('[hidden.png is not available]')] },
    { type: 'file', id: '12', name: 'log.txt' },
  ]);
  assert.equal(budget.images, 4);
  // No image budget left: the screenshot becomes a link. No text budget left: text is cut.
  assert.deepEqual(adfToBlocks(doc(para('abcdef'), media('one.png')), img('11', 'one.png'), visible, { images: 0, chars: 3 }), [
    { type: 'rich', nodes: [para('abc')] },
    { type: 'file', id: '11', name: 'one.png' },
  ]);
  assert.deepEqual(adfToBlocks(null, '', visible, { images: 1, chars: 10 }), []);
  // A file inside a list: the list is opened up around it, the text keeps its formatting.
  const bold = { type: 'paragraph', content: [{ type: 'text', text: 'b', marks: [{ type: 'strong' }] }] };
  const list = { type: 'bulletList', content: [{ type: 'listItem', content: [bold, media('one.png')] }] };
  assert.deepEqual(adfToBlocks(doc(list), img('11', 'one.png'), visible, { images: 1, chars: 100 }), [
    { type: 'rich', nodes: [bold] },
    { type: 'image', id: '11', name: 'one.png' },
  ]);
});

test('files that are only in hidden comments are left out of the list', () => {
  const attachments = [att('11', 'shown.png'), att('12', 'internal.png'), att('13', 'loose.pdf', { mimeType: 'application/pdf' }), att('14', 'both.png')];
  const comments = [
    { renderedBody: img('14', 'both.png') },
    { visibility: { type: 'role', value: 'Developers' }, renderedBody: img('12', 'internal.png') + img('14', 'both.png') },
    { jsdPublic: false, renderedBody: img('12', 'internal.png') },
  ];
  const ids = (list) => list.map((a) => a.id).sort();
  const base = { attachments, descriptionHtml: img('11', 'shown.png'), comments };
  assert.deepEqual(ids(visibleAttachments({ ...base, commentsComplete: true })), ['11', '13', '14']);
  // Not every comment was read: only files referenced in shown text.
  assert.deepEqual(ids(visibleAttachments({ ...base, commentsComplete: false })), ['11', '14']);
  // Service project ticket: exactly what the portal shows.
  assert.deepEqual(ids(visibleAttachments({ ...base, commentsComplete: true, portalIds: new Set(['13']) })), ['13']);
  assert.deepEqual(visibleAttachments({ ...base, commentsComplete: true, portalIds: new Set() }), []);

  const [newest] = visibleAttachments({ ...base, commentsComplete: true });
  assert.equal(newest.id, '14'); // newest first
  assert.deepEqual(
    visibleAttachments({ attachments: [att('15', 'big.zip', { mimeType: 'application/zip', size: MAX_FILE_BYTES + 1 })], comments: [], commentsComplete: true }),
    [{ id: '15', filename: 'big.zip', mimeType: 'application/zip', size: MAX_FILE_BYTES + 1, created: '2026-01-05T10:00:00.000+0000', author: 'Ann', image: false, tooLarge: true }],
  );
  // SVG is not shown as an image.
  assert.equal(visibleAttachments({ attachments: [att('16', 'x.svg', { mimeType: 'image/svg+xml' })], comments: [], commentsComplete: true })[0].image, false);
});

test('only public comments are shown, newest first, with their screenshots', () => {
  const visible = new Map([['11', { id: '11', filename: 'one.png', image: true }]]);
  const comments = [
    { author: { displayName: 'Ann' }, created: '2026-01-01', body: doc(para('old'), media('one.png')), renderedBody: img('11', 'one.png') },
    { author: { displayName: 'Bob' }, created: '2026-01-03', body: doc(para('new')), renderedBody: '' },
    { created: '2026-01-04', visibility: { type: 'group' }, body: doc(para('restricted')), renderedBody: '' },
    { created: '2026-01-05', jsdPublic: false, body: doc(para('internal')), renderedBody: '' },
    { created: '2026-01-06', body: doc(), renderedBody: '' },
  ];
  const views = commentViews(comments, visible, { images: 5, chars: 1000 }, 50);
  assert.deepEqual(views.map((c) => [c.author, c.text]), [['Bob', 'new'], ['Ann', 'old']]);
  assert.deepEqual(views[1].blocks, [{ type: 'rich', nodes: [para('old')] }, { type: 'image', id: '11', name: 'one.png' }]);
  assert.equal(commentViews(comments, visible, { images: 5, chars: 1000 }, 1).length, 1);
});

test('portal attachment ids and file sizes', () => {
  assert.deepEqual(
    [...portalAttachmentIds([
      { _links: { jiraRest: 'https://site.atlassian.net/rest/api/2/attachments/10000' } },
      { _links: { content: 'https://site.atlassian.net/secure/attachment/10001/shot.png' } },
      { _links: {} },
    ])],
    ['10000', '10001'],
  );
  assert.equal(fileSize(512), '512 B');
  assert.equal(fileSize(2048), '2 KB');
  assert.equal(fileSize(1572864), '1.5 MB');
});

test('a file is cut into pieces that fit a Forge response', () => {
  assert.ok(Math.ceil(PIECE_BYTES / 3) * 4 < 4.5 * 1024 * 1024, 'one piece as base64 stays well under 5 MB');
  assert.equal(pieceCount(0), 1);
  assert.equal(pieceCount(PIECE_BYTES), 1);
  assert.equal(pieceCount(PIECE_BYTES + 1), 2);
  assert.equal(pieceCount(MAX_FILE_BYTES), 10);
  assert.deepEqual(pieceRange(1000, 0), { start: 0, end: 999 });
  assert.deepEqual(pieceRange(PIECE_BYTES + 5, 0), { start: 0, end: PIECE_BYTES - 1 });
  assert.deepEqual(pieceRange(PIECE_BYTES + 5, 1), { start: PIECE_BYTES, end: PIECE_BYTES + 4 });
  for (const bad of [-1, 2, 1.5, NaN, '0']) assert.equal(pieceRange(PIECE_BYTES + 5, bad), null);
  // The pieces of a file cover it exactly once.
  const size = 3 * PIECE_BYTES + 17;
  let next = 0;
  for (let part = 0; part < pieceCount(size); part += 1) {
    const r = pieceRange(size, part);
    assert.equal(r.start, next);
    next = r.end + 1;
  }
  assert.equal(next, size);
});
