// Customers commenting on software tickets from the read-only ticket view (pure helpers, unit-testable).
//
// Portal-only customers have no Jira license and cannot comment on software projects themselves, so the
// comment is posted AS THE ORGANIZATION'S DEDICATED USER (src/index.js addComment), with the customer's name
// at the start of the text. Allowed only when:
// - the admin switched it on for the organization (mapping.allowComments),
// - the ticket came through the dedicated user's rules (not one of the organization's own service requests,
//   which are commented on in the portal),
// - the caller is not an author looking at the organization through view-as (that would speak for it).
// Whether the dedicated user may comment there (Add Comments) is then Jira's decision.

import { MAX_COMMENT_CHARS } from './adf.js';

export { MAX_COMMENT_CHARS };

export class CommentInputError extends Error {}

/** May this caller comment on this ticket? `fromReadUser`: the ticket came through the dedicated user's rules. */
export function canComment({ mapping, viewingAs, fromReadUser }) {
  return Boolean(mapping?.allowComments) && !viewingAs && Boolean(fromReadUser);
}

/** The comment text as typed: trimmed, at most two line breaks in a row; throws if empty or too long. */
export function normaliseCommentText(value) {
  const text = String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[^\S\n]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!text) throw new CommentInputError('Write a comment first.');
  if (text.length > MAX_COMMENT_CHARS) throw new CommentInputError(`A comment can have at most ${MAX_COMMENT_CHARS} characters.`);
  return text;
}

/** The line that says who wrote the comment: "Comment from Jane Doe (Acme) via the portal:". */
export const attributionLine = (name, org) => `Comment from ${name || 'a customer'}${org ? ` (${org})` : ''} via the portal:`;

/** One ADF paragraph; single line breaks become hard breaks. */
const paragraph = (text, marks) => ({
  type: 'paragraph',
  content: text
    .split('\n')
    .flatMap((line, i) => [...(i ? [{ type: 'hardBreak' }] : []), ...(line ? [{ type: 'text', text: line, ...(marks ? { marks } : {}) }] : [])]),
});

/**
 * The comment body (Atlassian Document Format): the attribution in italics, then the comment. `content`: ADF
 * blocks from the editor (adf.js editorToAdf); without it, `text` as plain paragraphs.
 */
export function commentAdf({ text, content, authorName, org }) {
  return {
    type: 'doc',
    version: 1,
    content: [paragraph(attributionLine(authorName, org), [{ type: 'em' }]), ...(content ?? text.split('\n\n').map((p) => paragraph(p)))],
  };
}
