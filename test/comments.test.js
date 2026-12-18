import { test } from 'node:test';
import assert from 'node:assert/strict';
import { attributionLine, canComment, commentAdf, CommentInputError, MAX_COMMENT_CHARS, normaliseCommentText } from '../src/lib/comments.js';

test('customers may comment only when allowed, on tickets from the dedicated user, not through view-as', () => {
  const mapping = { org: 'Acme', allowComments: true };
  assert.equal(canComment({ mapping, viewingAs: null, fromReadUser: true }), true);
  assert.equal(canComment({ mapping: { org: 'Acme' }, viewingAs: null, fromReadUser: true }), false); // switched off
  assert.equal(canComment({ mapping, viewingAs: 'Acme', fromReadUser: true }), false); // author via view-as
  assert.equal(canComment({ mapping, viewingAs: null, fromReadUser: false }), false); // own service request
  assert.equal(canComment({ mapping: null, viewingAs: null, fromReadUser: true }), false); // no dedicated user
});

test('comment text is trimmed and limited', () => {
  assert.equal(normaliseCommentText('  Hello\r\n\r\n\r\n\r\nWorld  \n'), 'Hello\n\nWorld');
  assert.equal(normaliseCommentText('a   \nb'), 'a\nb');
  assert.throws(() => normaliseCommentText('   \n '), CommentInputError);
  assert.throws(() => normaliseCommentText(undefined), CommentInputError);
  assert.throws(() => normaliseCommentText('x'.repeat(MAX_COMMENT_CHARS + 1)), /at most/);
  assert.equal(normaliseCommentText('x'.repeat(MAX_COMMENT_CHARS)).length, MAX_COMMENT_CHARS);
});

test('the comment starts with who wrote it, then the text as plain paragraphs', () => {
  assert.equal(attributionLine('Jane Doe', 'Acme'), 'Comment from Jane Doe (Acme) via the portal:');
  assert.equal(attributionLine('', null), 'Comment from a customer via the portal:');
  const doc = commentAdf({ text: 'First line\nsecond line\n\n<b>Next</b> paragraph', authorName: 'Jane Doe', org: 'Acme' });
  assert.equal(doc.type, 'doc');
  assert.equal(doc.version, 1);
  assert.deepEqual(doc.content[0], {
    type: 'paragraph',
    content: [{ type: 'text', text: 'Comment from Jane Doe (Acme) via the portal:', marks: [{ type: 'em' }] }],
  });
  assert.deepEqual(doc.content[1], {
    type: 'paragraph',
    content: [{ type: 'text', text: 'First line' }, { type: 'hardBreak' }, { type: 'text', text: 'second line' }],
  });
  // Markup stays text; nothing is interpreted.
  assert.deepEqual(doc.content[2], { type: 'paragraph', content: [{ type: 'text', text: '<b>Next</b> paragraph' }] });
});

test('a formatted comment keeps its blocks after the attribution', () => {
  const content = [{ type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }] }] }];
  const doc = commentAdf({ content, authorName: 'Jane Doe', org: 'Acme' });
  assert.equal(doc.content.length, 2);
  assert.deepEqual(doc.content[0].content[0], { type: 'text', text: 'Comment from Jane Doe (Acme) via the portal:', marks: [{ type: 'em' }] });
  assert.deepEqual(doc.content[1], content[0]);
});
