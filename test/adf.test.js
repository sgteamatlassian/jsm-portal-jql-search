import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanNode, cleanText, editorToAdf, hasContent, MAX_COMMENT_CHARS, RichTextError, safeHref } from '../src/lib/adf.js';

const t = (text, marks) => ({ type: 'text', text, ...(marks ? { marks } : {}) });
const p = (...content) => ({ type: 'paragraph', content });
const clean = (node, chars = 1000) => cleanNode(node, { chars });

test('only web and mail links are kept', () => {
  assert.equal(safeHref('https://example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(safeHref(' mailto:a@b.c '), 'mailto:a@b.c');
  assert.equal(safeHref('javascript:alert(1)'), null);
  assert.equal(safeHref('data:text/html,x'), null);
  assert.equal(safeHref('https://a b'), null);
  assert.equal(safeHref(undefined), null);
});

test('Jira text keeps its formatting, unsafe parts are dropped', () => {
  const node = p(t('bold', [{ type: 'strong' }, { type: 'textColor', attrs: { color: '#f00' } }]), t('x', [{ type: 'link', attrs: { href: 'javascript:x' } }]), t('y', [{ type: 'link', attrs: { href: 'https://a.b' } }]));
  assert.deepEqual(clean(node), [p(t('bold', [{ type: 'strong' }]), t('x'), t('y', [{ type: 'link', attrs: { href: 'https://a.b' } }]))]);
  // Attributes are limited; unknown containers are unwrapped; mentions and emoji become text.
  assert.deepEqual(clean({ type: 'heading', attrs: { level: 9, id: 'x' }, content: [t('H')] }), [{ type: 'heading', attrs: { level: 6 }, content: [t('H')] }]);
  assert.deepEqual(clean({ type: 'layoutSection', content: [{ type: 'layoutColumn', content: [p(t('in column'))] }] }), [p(t('in column'))]);
  assert.deepEqual(clean(p({ type: 'mention', attrs: { text: '@Ann' } }, { type: 'emoji', attrs: { shortName: ':smile:', text: '😄' } })), [p(t('@Ann'), t('😄'))]);
  assert.deepEqual(clean({ type: 'panel', attrs: { panelType: 'evil' }, content: [p(t('n'))] }), [{ type: 'panel', attrs: { panelType: 'info' }, content: [p(t('n'))] }]);
  assert.deepEqual(clean({ type: 'blockCard', attrs: { url: 'https://x.y' } }), [p(t('https://x.y', [{ type: 'link', attrs: { href: 'https://x.y' } }]))]);
  assert.deepEqual(clean({ type: 'bulletList', content: [] }), []);
});

test('the character budget cuts the text', () => {
  const budget = { chars: 4 };
  assert.deepEqual(cleanNode(p(t('abc'), t('def')), budget), [p(t('abc'), t('d'))]);
  assert.equal(budget.chars, 0);
  assert.deepEqual(cleanNode(p(t('more')), budget), [p()]);
  assert.equal(hasContent([p()]), false);
  assert.equal(hasContent([{ type: 'bulletList', content: [{ type: 'listItem', content: [p(t('x'))] }] }]), true);
});

test('plain text of formatted nodes', () => {
  const nodes = [p(t('one'), { type: 'hardBreak' }, t('two')), { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('a'))] }, { type: 'listItem', content: [p(t('b'))] }] }];
  assert.equal(cleanText(nodes), 'one\ntwo\na\nb');
});

test('the comment editor document becomes valid ADF', () => {
  const doc = {
    type: 'doc',
    content: [
      { type: 'paragraph' },
      { type: 'heading', attrs: { level: 2 }, content: [t('Title')] },
      p(t('b', [{ type: 'bold' }, { type: 'italic' }]), { type: 'hardBreak' }, t('c', [{ type: 'code' }, { type: 'bold' }, { type: 'link', attrs: { href: 'https://x.y' } }])),
      {
        type: 'orderedList',
        attrs: { start: 3 },
        content: [{ type: 'listItem', content: [{ type: 'heading', attrs: { level: 1 }, content: [t('in list')] }, { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('nested'))] }] }] }],
      },
      { type: 'blockquote', content: [{ type: 'blockquote', content: [p(t('q'))] }] },
      { type: 'codeBlock', attrs: { language: 'js"><x' }, content: [t('a', [{ type: 'bold' }]), { type: 'hardBreak' }, t('b')] },
      { type: 'image', attrs: { src: 'https://evil' } },
      p(t('x', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }])),
      { type: 'paragraph', content: [] },
    ],
  };
  const { content, text } = editorToAdf(doc);
  assert.deepEqual(content, [
    { type: 'heading', attrs: { level: 2 }, content: [t('Title')] },
    p(t('b', [{ type: 'strong' }, { type: 'em' }]), { type: 'hardBreak' }, t('c', [{ type: 'code' }, { type: 'link', attrs: { href: 'https://x.y' } }])),
    {
      type: 'orderedList',
      attrs: { order: 3 },
      content: [{ type: 'listItem', content: [p(t('in list')), { type: 'bulletList', content: [{ type: 'listItem', content: [p(t('nested'))] }] }] }],
    },
    { type: 'blockquote', content: [p(t('q'))] },
    { type: 'codeBlock', content: [t('a\nb')] },
    p(t('x')),
  ]);
  assert.match(text, /^Title\nb\nc/);
});

test('empty, too long and too complex comments are refused', () => {
  assert.throws(() => editorToAdf({ type: 'doc', content: [p(t('   ')), { type: 'paragraph' }] }), /Write a comment first/);
  assert.throws(() => editorToAdf(null), RichTextError);
  assert.throws(() => editorToAdf({ type: 'doc', content: [p(t('x'.repeat(MAX_COMMENT_CHARS + 1)))] }), /at most/);
  assert.equal(editorToAdf({ type: 'doc', content: [p(t('x'.repeat(MAX_COMMENT_CHARS)))] }).content.length, 1);
  let deep = p(t('x'));
  for (let i = 0; i < 20; i += 1) deep = { type: 'bulletList', content: [{ type: 'listItem', content: [deep] }] };
  assert.throws(() => editorToAdf({ type: 'doc', content: [deep] }), /too complex/);
});
