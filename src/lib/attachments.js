// Attachments and embedded screenshots in the read-only ticket view. Pure helpers, no Forge imports.
//
// Jira has no per-attachment restriction, but customers must not get a file through the back door that sits
// in a comment they may not read. So:
//  - an embedded image is shown only inside text that is shown (description, public comments);
//  - the Attachments list leaves out files that are referenced only in hidden comments. If not all comments of
//    a ticket could be read, the list falls back to files referenced in shown text;
//  - on service project tickets the list is what the portal shows for the request (portalIds).
//
// The text format (ADF) names an embedded file by a media id, not by its attachment id. Jira's rendered HTML of
// the same text carries the attachment ids: files as <a href=".../attachment/content/<id>"
// data-media-services-id="<media id>">, which matches exactly, and images as
// <img src=".../attachment/content/<id>" alt="<name>"> in the same order as the media nodes, which are matched
// by order and file name.
import { cleanNode, cleanText, hasContent } from './adf.js';

/**
 * A Forge function may answer the page with at most 5 MB, and a file travels as base64 text (a third larger).
 * So a file is handed over in pieces of PIECE_BYTES, one call each, and the page joins them.
 */
export const PIECE_BYTES = 2.5 * 1024 * 1024;
/** Largest file handed to the browser at all; larger ones are listed but can't be opened. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Number of calls a file of this size takes (at least one). */
export const pieceCount = (size) => Math.max(1, Math.ceil((Number(size) || 0) / PIECE_BYTES));
/** First and last byte (inclusive) of piece `part` of a file of `size` bytes, or null when there is no such piece. */
export function pieceRange(size, part) {
  if (!Number.isInteger(part) || part < 0 || part >= pieceCount(size)) return null;
  const start = part * PIECE_BYTES;
  return { start, end: Math.max(start, Math.min(Number(size) || 0, start + PIECE_BYTES) - 1) };
}
/** Files up to this size are used as they are for a preview; larger images are scaled down by Jira. */
export const PREVIEW_DIRECT_BYTES = 400 * 1024;
export const MAX_ATTACHMENTS = 100;
/** Images shown in place per ticket; further ones become links (each image is one call). */
export const MAX_INLINE_IMAGES = 40;
export const MAX_COMMENTS_SCANNED = 500;

const ATTACHMENT_URL = /\/attachment\/(?:content|thumbnail)\/(\d+)/g;

/** Comments customers may read: no role/group restriction and, on service projects, not internal. */
export const isPublicComment = (c) => Boolean(c) && !c.visibility && c.jsdPublic !== false;

const decode = (s) =>
  String(s ?? '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');

/** Ids of all attachments a rendered text refers to (images and links). */
export function attachmentIdsInHtml(html) {
  return new Set([...String(html ?? '').matchAll(ATTACHMENT_URL)].map((m) => m[1]));
}

/** Embedded images of a rendered text, in order: [{ id, alt }]. */
export function imagesInHtml(html) {
  const out = [];
  for (const [tag] of String(html ?? '').matchAll(/<img\b[^>]*>/g)) {
    const src = /\bsrc="([^"]*)"/.exec(tag)?.[1] ?? '';
    const id = /\/attachment\/(?:content|thumbnail)\/(\d+)/.exec(src)?.[1];
    if (id) out.push({ id, alt: decode(/\balt="([^"]*)"/.exec(tag)?.[1] ?? '') });
  }
  return out;
}

const isMedia = (node) => node?.type === 'media' || node?.type === 'mediaInline';

/** Attachment id per media id, from the rendered tags that carry both. */
export function mediaIdsInHtml(html) {
  const out = new Map();
  for (const [tag] of String(html ?? '').matchAll(/<(?:a|img)\b[^>]*>/g)) {
    const mediaId = /\bdata-media-services-id="([^"]+)"/.exec(tag)?.[1];
    const id = /\/attachment\/(?:content|thumbnail)\/(\d+)/.exec(tag)?.[1];
    if (mediaId && id && !out.has(mediaId)) out.set(mediaId, id);
  }
  return out;
}

/** Embedded files of an ADF text, in order: [{ mediaId, alt }]. */
export function mediaNodes(adf, out = []) {
  if (!adf || typeof adf !== 'object') return out;
  if (isMedia(adf)) out.push({ mediaId: adf.attrs?.id ?? '', alt: adf.attrs?.alt ?? '' });
  else (adf.content ?? []).forEach((c) => mediaNodes(c, out));
  return out;
}

/**
 * Attachment id per embedded file of an ADF text (array in media order, null = unknown). A media id the
 * rendered text names wins. Otherwise the rendered images are walked in order: a media node with a file name
 * takes the next unused image of that name, one without a name the next unused image.
 */
export function resolveMedia(adf, html) {
  const byMediaId = mediaIdsInHtml(html);
  const exact = new Set(byMediaId.values());
  const images = imagesInHtml(html).filter((i) => !exact.has(i.id)).map((i) => ({ ...i, used: false }));
  return mediaNodes(adf).map(({ mediaId, alt }) => {
    if (byMediaId.has(mediaId)) return byMediaId.get(mediaId);
    const hit = images.find((i) => !i.used && (!alt || !i.alt || i.alt === alt));
    if (!hit) return null;
    hit.used = true;
    return hit.id;
  });
}

/**
 * ADF text as blocks for the ticket view:
 * [{ type: 'rich', nodes } | { type: 'image' | 'file', id, name }]. `nodes`: the formatted text between the
 * embedded files, reduced by adf.js cleanNode to what the view draws. visible: Map(attachment id -> entry of
 * visibleAttachments). Embedded files that are unknown or not visible become a text marker.
 * budget: { images, chars } left for the whole ticket (mutated).
 */
export function adfToBlocks(adf, html, visible, budget) {
  const ids = resolveMedia(adf, html);
  const blocks = [];
  let rich = [];
  let index = 0;
  const flush = () => {
    if (hasContent(rich)) blocks.push({ type: 'rich', nodes: rich });
    rich = [];
  };
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (isMedia(node)) {
      const att = visible.get(ids[index++]);
      if (!att) {
        rich.push(...cleanNode({ type: 'paragraph', content: [{ type: 'text', text: `[${node.attrs?.alt || 'embedded file'} is not available]` }] }, budget));
        return;
      }
      flush();
      if (att.image && budget.images > 0) {
        budget.images -= 1;
        blocks.push({ type: 'image', id: att.id, name: att.filename });
      } else blocks.push({ type: 'file', id: att.id, name: att.filename });
      return;
    }
    // Text around embedded files keeps its formatting; a container that holds a file is opened up around it.
    if (node.type === 'doc' || mediaNodes(node).length) (node.content ?? []).forEach(walk);
    else rich.push(...cleanNode(node, budget));
  };
  walk(adf);
  flush();
  return blocks;
}

/** Plain text of blocks (for search and fallbacks). */
export const blocksText = (blocks) => blocks.filter((b) => b.type === 'rich').map((b) => cleanText(b.nodes)).join('\n');

const isImage = (mimeType) => /^image\/(png|jpe?g|gif|webp|bmp)$/i.test(mimeType ?? '');

/** Attachment ids the portal shows for a request (servicedeskapi request attachments). */
export function portalAttachmentIds(values) {
  const ids = new Set();
  for (const a of values ?? []) {
    const id = /\/attachments?\/(\d+)(?:[/?]|$)/.exec(a?._links?.jiraRest ?? '')?.[1] ?? /\/attachment\/(\d+)\//.exec(a?._links?.content ?? '')?.[1];
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * The attachments of a ticket customers may get, newest first:
 * [{ id, filename, mimeType, size, created, author, image, tooLarge }].
 * comments: all comments read ([{ visibility, jsdPublic, renderedBody }]); commentsComplete: false if some
 * comments could not be read; portalIds: a Set for service project tickets, otherwise null.
 */
export function visibleAttachments({ attachments, descriptionHtml, comments, commentsComplete, portalIds = null }) {
  const shown = attachmentIdsInHtml(descriptionHtml);
  const hidden = new Set();
  for (const c of comments ?? []) {
    const target = isPublicComment(c) ? shown : hidden;
    attachmentIdsInHtml(c?.renderedBody).forEach((id) => target.add(id));
  }
  const allowed = (id) => {
    if (portalIds) return portalIds.has(id);
    if (!commentsComplete) return shown.has(id);
    return shown.has(id) || !hidden.has(id);
  };
  return (attachments ?? [])
    .filter((a) => a?.id && allowed(String(a.id)))
    .map((a) => ({
      id: String(a.id),
      filename: String(a.filename ?? 'file'),
      mimeType: a.mimeType ?? '',
      size: Number(a.size) || 0,
      created: a.created ?? null,
      author: a.author?.displayName ?? '',
      image: isImage(a.mimeType),
      tooLarge: (Number(a.size) || 0) > MAX_FILE_BYTES,
    }))
    .sort((a, b) => String(b.created ?? '').localeCompare(String(a.created ?? '')))
    .slice(0, MAX_ATTACHMENTS);
}

/**
 * Public comments for the ticket view, newest first: [{ author, created, text, blocks }].
 * visible/budget as in adfToBlocks.
 */
export function commentViews(comments, visible, budget, max) {
  const sorted = (comments ?? [])
    .filter(isPublicComment)
    .sort((a, b) => String(b.created ?? '').localeCompare(String(a.created ?? '')));
  const out = [];
  for (const c of sorted) {
    if (out.length >= max) break;
    const blocks = adfToBlocks(c.body, c.renderedBody, visible, budget);
    if (!blocks.length) continue; // empty comments don't count
    out.push({
      // Identifies the comment in the list: several comments can share author and time (imported ones do).
      id: String(c.id ?? out.length),
      author: c.author?.displayName ?? 'Unknown',
      created: c.created ?? null,
      text: blocksText(blocks),
      blocks,
    });
  }
  return out;
}

/** "1.2 MB" */
export function fileSize(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
