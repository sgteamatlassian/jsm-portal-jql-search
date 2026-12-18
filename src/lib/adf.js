// Rich text (Atlassian Document Format) for the read-only ticket view and for comments written in it.
// Pure helpers, no Forge imports.
//
// - cleanAdf: Jira's ADF reduced to the nodes and marks the ticket view draws (lists, headings, code, quotes,
//   panels, tables, links …). Anything else is unwrapped or turned into its text, so the browser never gets
//   markup it would have to trust. Text is cut to a character budget.
// - editorToAdf: what the comment editor sends (its own JSON) checked strictly and turned into ADF for Jira.

import { adfToText } from './dashboards.js';

export class RichTextError extends Error {}

/** Links that may be opened: web and mail addresses only. */
export function safeHref(value) {
  const href = String(value ?? '').trim();
  return href.length <= 2000 && /^(https?:\/\/|mailto:)[^\s]+$/i.test(href) ? href : null;
}

// Block nodes the view draws, with the attributes kept.
const BLOCKS = {
  paragraph: [],
  heading: ['level'],
  bulletList: [],
  orderedList: ['order'],
  listItem: [],
  codeBlock: ['language'],
  blockquote: [],
  panel: ['panelType'],
  table: [],
  tableRow: [],
  tableHeader: ['colspan', 'rowspan'],
  tableCell: ['colspan', 'rowspan'],
  expand: ['title'],
  nestedExpand: ['title'],
};
const PANEL_TYPES = ['info', 'note', 'tip', 'warning', 'error', 'success', 'custom'];
const SIMPLE_MARKS = ['strong', 'em', 'underline', 'strike', 'code'];
const MAX_DEPTH = 40;

function cleanAttrs(type, attrs) {
  const out = {};
  for (const name of BLOCKS[type]) {
    const v = attrs?.[name];
    if (v === undefined || v === null) continue;
    if (name === 'level') out.level = Math.min(6, Math.max(1, Number(v) || 1));
    else if (name === 'order' || name === 'colspan' || name === 'rowspan') {
      const n = Math.floor(Number(v));
      if (n >= 1 && n <= 10000) out[name] = n;
    } else if (name === 'panelType') out.panelType = PANEL_TYPES.includes(v) ? v : 'info';
    else if (typeof v === 'string') out[name] = v.slice(0, 200);
  }
  return Object.keys(out).length ? out : undefined;
}

function cleanMarks(marks) {
  const out = [];
  for (const m of Array.isArray(marks) ? marks : []) {
    if (SIMPLE_MARKS.includes(m?.type)) out.push({ type: m.type });
    else if (m?.type === 'link') {
      const href = safeHref(m.attrs?.href);
      if (href) out.push({ type: 'link', attrs: { href } });
    }
  }
  return out;
}

/** A text node within the budget, or nothing. */
function textNode(text, budget, marks = []) {
  if (!text || budget.chars <= 0) return [];
  const part = String(text).slice(0, budget.chars);
  budget.chars -= part.length;
  return [{ type: 'text', text: part, ...(marks.length ? { marks } : {}) }];
}

/** One ADF node as the nodes the view draws (an array: unknown containers are unwrapped). */
export function cleanNode(node, budget, depth = 0) {
  if (!node || typeof node !== 'object' || depth > MAX_DEPTH) return [];
  const { type, attrs } = node;
  switch (type) {
    case 'text':
      return textNode(node.text, budget, cleanMarks(node.marks));
    case 'hardBreak':
    case 'rule':
      return [{ type }];
    case 'emoji':
      return textNode(attrs?.text || attrs?.shortName, budget);
    case 'mention': {
      const name = String(attrs?.text ?? '').replace(/^@/, '');
      return textNode(name ? `@${name}` : '@someone', budget);
    }
    case 'date': {
      const ts = Number(attrs?.timestamp);
      return Number.isFinite(ts) ? textNode(new Date(ts).toISOString().slice(0, 10), budget) : [];
    }
    case 'status':
      return attrs?.text && budget.chars > 0 ? [{ type: 'status', text: String(attrs.text).slice(0, 60), color: String(attrs.color ?? 'neutral').slice(0, 20) }] : [];
    case 'inlineCard':
    case 'blockCard':
    case 'embedCard': {
      const href = safeHref(attrs?.url);
      const link = href ? textNode(href, budget, [{ type: 'link', attrs: { href } }]) : [];
      return type === 'inlineCard' || !link.length ? link : [{ type: 'paragraph', content: link }];
    }
    default:
      break;
  }
  if (BLOCKS[type]) {
    const content = (Array.isArray(node.content) ? node.content : []).flatMap((c) => cleanNode(c, budget, depth + 1));
    if (!content.length && type !== 'paragraph' && type !== 'tableCell' && type !== 'tableHeader') return [];
    const a = cleanAttrs(type, attrs);
    return [{ type, ...(a ? { attrs: a } : {}), content }];
  }
  // Unknown containers (layouts, decision lists …) are unwrapped; unknown leaves become their text.
  if (Array.isArray(node.content)) return node.content.flatMap((c) => cleanNode(c, budget, depth + 1));
  return textNode(adfToText(node), budget);
}

/** Does a cleaned node list hold anything to show? */
export const hasContent = (nodes) =>
  (nodes ?? []).some((n) => (n.type === 'text' && n.text.trim()) || n.type === 'status' || n.type === 'rule' || hasContent(n.content));

/** Plain text of cleaned nodes (blocks on their own lines). */
export function cleanText(nodes) {
  let out = '';
  const walk = (n) => {
    if (n.type === 'text') out += n.text;
    else if (n.type === 'status') out += n.text;
    else if (n.type === 'hardBreak') out += '\n';
    (n.content ?? []).forEach(walk);
    if (BLOCKS[n.type] && n.type !== 'listItem' && !/^table/.test(n.type)) out += '\n';
  };
  (nodes ?? []).forEach(walk);
  return out.replace(/\n{3,}/g, '\n\n').trim();
}

// --- Comments written in the ticket view -----------------------------------

export const MAX_COMMENT_CHARS = 5000;
const MAX_EDITOR_NODES = 3000;
const MAX_EDITOR_DEPTH = 12;
const EDITOR_MARKS = { bold: 'strong', italic: 'em', underline: 'underline', strike: 'strike', code: 'code' };

/**
 * The editor's document (ProseMirror JSON from the comment box) as ADF content for Jira, checked strictly:
 * only paragraphs, headings, lists, code blocks, quotes, rules and line breaks; bold, italic, underline,
 * strikethrough, inline code and web/mail links. Nesting is made valid for Jira (no headings in lists or
 * quotes, no marks in code). Throws RichTextError when it is empty, too long or too complex.
 * Returns { content, text } (text: the plain text, for the audit and length check).
 */
export function editorToAdf(json) {
  let nodes = 0;
  let chars = 0;

  const marksOf = (marks) => {
    const out = [];
    let link = null;
    for (const m of Array.isArray(marks) ? marks : []) {
      if (EDITOR_MARKS[m?.type]) out.push({ type: EDITOR_MARKS[m.type] });
      else if (m?.type === 'link') link = safeHref(m.attrs?.href);
    }
    // Jira allows inline code only together with a link.
    const kept = out.some((m) => m.type === 'code') ? [{ type: 'code' }] : out;
    return [...new Map(kept.map((m) => [m.type, m])).values(), ...(link ? [{ type: 'link', attrs: { href: link } }] : [])];
  };

  const inline = (list, { plain = false } = {}) => {
    const out = [];
    for (const n of Array.isArray(list) ? list : []) {
      nodes += 1;
      if (n?.type === 'text' && typeof n.text === 'string' && n.text) {
        chars += n.text.length;
        const marks = plain ? [] : marksOf(n.marks);
        out.push({ type: 'text', text: n.text, ...(marks.length ? { marks } : {}) });
      } else if (n?.type === 'hardBreak') {
        chars += 1;
        out.push(plain ? { type: 'text', text: '\n' } : { type: 'hardBreak' });
      }
    }
    // Code blocks hold one run of text.
    if (plain && out.length > 1) return [{ type: 'text', text: out.map((t) => t.text).join('') }];
    return out;
  };

  // where: 'top' | 'list' | 'quote'
  const block = (n, where, depth) => {
    nodes += 1;
    if (nodes > MAX_EDITOR_NODES || depth > MAX_EDITOR_DEPTH) throw new RichTextError('The comment is too complex. Please simplify the formatting.');
    if (!n || typeof n !== 'object') return [];
    switch (n.type) {
      case 'paragraph':
        return [{ type: 'paragraph', content: inline(n.content) }];
      case 'heading': {
        const content = inline(n.content);
        if (where !== 'top') return [{ type: 'paragraph', content }];
        return [{ type: 'heading', attrs: { level: Math.min(6, Math.max(1, Number(n.attrs?.level) || 1)) }, content }];
      }
      case 'codeBlock': {
        const content = inline(n.content, { plain: true });
        const language = typeof n.attrs?.language === 'string' && /^[\w+#-]{1,30}$/.test(n.attrs.language) ? n.attrs.language : null;
        return [{ type: 'codeBlock', ...(language ? { attrs: { language } } : {}), content }];
      }
      case 'bulletList':
      case 'orderedList': {
        const items = (Array.isArray(n.content) ? n.content : []).flatMap((c) => listItem(c, depth + 1));
        if (!items.length) return [];
        const start = Math.floor(Number(n.attrs?.start));
        const attrs = n.type === 'orderedList' && start > 1 && start <= 10000 ? { attrs: { order: start } } : {};
        return [{ type: n.type, ...attrs, content: items }];
      }
      case 'blockquote': {
        // Jira's quotes hold paragraphs, lists and code; nested quotes are flattened.
        const content = (Array.isArray(n.content) ? n.content : []).flatMap((c) => block(c, 'quote', depth + 1)).flatMap((c) => (c.type === 'blockquote' ? c.content : [c]));
        if (where !== 'top') return content;
        return content.length ? [{ type: 'blockquote', content }] : [];
      }
      case 'horizontalRule':
        return where === 'top' ? [{ type: 'rule' }] : [];
      default:
        return [];
    }
  };

  const listItem = (n, depth) => {
    nodes += 1;
    if (n?.type !== 'listItem') return [];
    const content = (Array.isArray(n.content) ? n.content : []).flatMap((c) => block(c, 'list', depth + 1));
    // A list item starts with a paragraph (or code block) in Jira.
    if (!content.length || !['paragraph', 'codeBlock'].includes(content[0].type)) content.unshift({ type: 'paragraph', content: [] });
    return [{ type: 'listItem', content }];
  };

  if (json?.type !== 'doc') throw new RichTextError('Write a comment first.');
  let content = (Array.isArray(json.content) ? json.content : []).flatMap((c) => block(c, 'top', 1));
  // Empty paragraphs at the start and end are dropped.
  const empty = (b) => b.type === 'paragraph' && !b.content.some((t) => t.type === 'text' && t.text.trim());
  while (content.length && empty(content[0])) content.shift();
  while (content.length && empty(content[content.length - 1])) content.pop();

  const text = cleanText(content);
  if (!text.trim()) throw new RichTextError('Write a comment first.');
  if (chars > MAX_COMMENT_CHARS) throw new RichTextError(`A comment can have at most ${MAX_COMMENT_CHARS} characters.`);
  return { content, text };
}
