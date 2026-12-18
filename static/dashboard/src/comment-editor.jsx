import React, { useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { CharacterCount, Placeholder } from '@tiptap/extensions';

// The comment box of the ticket view: a small rich-text editor with a toolbar like Jira's (text style, bold,
// italic, more formatting, lists, link, code block, quote, emoji, undo/redo). It hands its document (ProseMirror
// JSON) to onSave; the resolver checks it and turns it into Jira's format (src/lib/adf.js editorToAdf).

const MAX_CHARS = 5000;
const WEB_OR_MAIL = /^(https?:\/\/|mailto:)\S+$/i;
const EMOJI = ['👍', '👎', '🙂', '😀', '😉', '😕', '😢', '🙏', '👏', '🎉', '✅', '❌', '⚠️', '❗', '❓', '💡', '🔥', '🚀', '⏳', '📎', '📌', '🔧', '🐞', '👀'];

const svg = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true };
const Caret = () => (
  <svg {...svg} width="10" height="10" viewBox="0 0 10 10" strokeWidth="1.5">
    <path d="M2 3.5l3 3 3-3" />
  </svg>
);
const ICONS = {
  bold: <path d="M4.5 2.5h4a2.75 2.75 0 010 5.5h-4zM4.5 8h4.75a2.75 2.75 0 010 5.5H4.5z" strokeWidth="2" />,
  italic: <path d="M7 2.5h6M3 13.5h6M10 2.5l-4 11" />,
  more: (
    <>
      <circle cx="3" cy="8" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="13" cy="8" r="1.2" fill="currentColor" stroke="none" />
    </>
  ),
  bullet: (
    <>
      <circle cx="2.5" cy="4" r="1" fill="currentColor" />
      <circle cx="2.5" cy="8" r="1" fill="currentColor" />
      <circle cx="2.5" cy="12" r="1" fill="currentColor" />
      <path d="M6 4h8M6 8h8M6 12h8" />
    </>
  ),
  ordered: (
    <>
      <path d="M2 2.5h1v3.5M1.8 6h2.4M6 4h8M6 12h8M1.8 10.2c.3-.5 2.2-.7 2.2.5 0 .9-2.2 1.6-2.2 2.8h2.3" strokeWidth="1.2" />
    </>
  ),
  link: <path d="M6.5 9.5l3-3M7 4.5l1.5-1.5a2.8 2.8 0 014 4L11 8.5M9 11.5L7.5 13a2.8 2.8 0 01-4-4L5 7.5" />,
  code: <path d="M5.5 4L2 8l3.5 4M10.5 4L14 8l-3.5 4" />,
  quote: <path d="M3 3v10M6.5 5h7M6.5 8h7M6.5 11h5" />,
  emoji: (
    <>
      <circle cx="8" cy="8" r="6" />
      <circle cx="6" cy="6.5" r=".6" fill="currentColor" />
      <circle cx="10" cy="6.5" r=".6" fill="currentColor" />
      <path d="M5.5 9.5a3 3 0 005 0" />
    </>
  ),
  undo: <path d="M5 4L2 7l3 3M2 7h7.5a4 4 0 010 8H8" />,
  redo: <path d="M11 4l3 3-3 3M14 7H6.5a4 4 0 000 8H8" />,
};
const Icon = ({ name }) => <svg {...svg}>{ICONS[name]}</svg>;

function ToolButton({ label, active, disabled, onClick, children, menu }) {
  return (
    <button
      type="button"
      className={`ed-btn ${active ? 'on' : ''}`}
      title={label}
      aria-label={label}
      aria-pressed={menu ? undefined : Boolean(active)}
      aria-haspopup={menu ? 'true' : undefined}
      disabled={disabled}
      // Keep the selection in the editor while clicking the toolbar.
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

/** A small menu under a toolbar button; closes on a click outside or Escape. */
function Popover({ open, onClose, children, className = '' }) {
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const outside = (e) => ref.current && !ref.current.parentElement.contains(e.target) && onClose();
    const esc = (e) => e.key === 'Escape' && (e.stopPropagation(), onClose());
    document.addEventListener('mousedown', outside);
    document.addEventListener('keydown', esc, true);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('keydown', esc, true);
    };
  }, [open]);
  if (!open) return null;
  return (
    <div ref={ref} className={`ed-pop ${className}`} role="menu">
      {children}
    </div>
  );
}

const STYLES = [
  { value: 'p', label: 'Normal text' },
  { value: '1', label: 'Heading 1' },
  { value: '2', label: 'Heading 2' },
  { value: '3', label: 'Heading 3' },
];

/**
 * The comment box. onSave(doc) resolves to true when the comment was posted (the box is then cleared).
 * hint: text next to the buttons.
 */
export function CommentEditor({ onSave, posting, hint }) {
  const [menu, setMenu] = useState(null); // 'style' | 'more' | 'link' | 'emoji'
  const [href, setHref] = useState('');
  const [linkError, setLinkError] = useState(false);
  const saveRef = useRef(null);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        horizontalRule: false,
        link: {
          openOnClick: false,
          autolink: true,
          defaultProtocol: 'https',
          isAllowedUri: (url) => WEB_OR_MAIL.test(url),
        },
      }),
      Placeholder.configure({ placeholder: 'Add a comment…' }),
      CharacterCount.configure({ limit: MAX_CHARS }),
    ],
    editorProps: {
      attributes: { class: 'ed-body rich', 'aria-label': 'Add a comment', role: 'textbox', 'aria-multiline': 'true' },
      handleKeyDown: (_view, e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
          saveRef.current?.();
          return true;
        }
        return false;
      },
    },
  });

  const state = useEditorState({
    editor,
    selector: ({ editor: ed }) =>
      ed
        ? {
            empty: ed.isEmpty || !ed.getText().trim(),
            chars: ed.storage.characterCount.characters(),
            bold: ed.isActive('bold'),
            italic: ed.isActive('italic'),
            underline: ed.isActive('underline'),
            strike: ed.isActive('strike'),
            code: ed.isActive('code'),
            link: ed.isActive('link'),
            bullet: ed.isActive('bulletList'),
            ordered: ed.isActive('orderedList'),
            codeBlock: ed.isActive('codeBlock'),
            quote: ed.isActive('blockquote'),
            style: [1, 2, 3].find((level) => ed.isActive('heading', { level }))?.toString() ?? 'p',
            undo: ed.can().undo(),
            redo: ed.can().redo(),
          }
        : null,
  });

  useEffect(() => editor?.setEditable(!posting), [editor, posting]);

  const save = async () => {
    if (!editor || posting || state?.empty) return;
    if (await onSave(editor.getJSON())) editor.commands.clearContent(true);
  };
  saveRef.current = save;

  if (!editor || !state) return null;
  const chain = () => editor.chain().focus();
  const toggle = (name) => (name === menu ? setMenu(null) : setMenu(name));

  const setStyle = (value) => {
    if (value === 'p') chain().setParagraph().run();
    else chain().setHeading({ level: Number(value) }).run();
    setMenu(null);
  };

  // The link field had the focus: give it back to the text once the menu is gone.
  const closeMenuToEditor = () => {
    setMenu(null);
    requestAnimationFrame(() => editor.commands.focus());
  };

  const openLink = () => {
    setHref(editor.getAttributes('link').href ?? '');
    setLinkError(false);
    toggle('link');
  };
  const applyLink = (e) => {
    e.preventDefault();
    const url = href.trim();
    const full = /^[\w.-]+\.[a-z]{2,}(\/\S*)?$/i.test(url) ? `https://${url}` : url; // "example.com" → https
    if (!WEB_OR_MAIL.test(full)) return setLinkError(true);
    // A new link is inserted as its address; typing after it continues as plain text.
    if (editor.state.selection.empty && !state.link) chain().insertContent({ type: 'text', text: full, marks: [{ type: 'link', attrs: { href: full } }] }).unsetMark('link').run();
    else chain().extendMarkRange('link').setLink({ href: full }).run();
    closeMenuToEditor();
  };
  const removeLink = () => {
    chain().extendMarkRange('link').unsetLink().run();
    closeMenuToEditor();
  };

  const styleLabel = STYLES.find((s) => s.value === state.style)?.label;
  const left = MAX_CHARS - state.chars;

  return (
    <div className="comment-editor">
      <div className={`editor ${posting ? 'busy' : ''}`}>
        <div className="ed-toolbar" role="toolbar" aria-label="Formatting">
          <span className="ed-group">
            <ToolButton label="Text style" menu active={menu === 'style'} onClick={() => toggle('style')} disabled={posting}>
              <span className="ed-style">{styleLabel}</span>
              <Caret />
            </ToolButton>
            <Popover open={menu === 'style'} onClose={() => setMenu(null)}>
              {STYLES.map((s) => (
                <button key={s.value} type="button" className={`ed-item style-${s.value} ${s.value === state.style ? 'on' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => setStyle(s.value)}>
                  {s.label}
                </button>
              ))}
            </Popover>
          </span>
          <span className="ed-sep" />
          <ToolButton label="Bold (Ctrl+B)" active={state.bold} disabled={posting} onClick={() => chain().toggleBold().run()}>
            <Icon name="bold" />
          </ToolButton>
          <ToolButton label="Italic (Ctrl+I)" active={state.italic} disabled={posting} onClick={() => chain().toggleItalic().run()}>
            <Icon name="italic" />
          </ToolButton>
          <span className="ed-group">
            <ToolButton label="More formatting" menu active={menu === 'more' || state.underline || state.strike || state.code} disabled={posting} onClick={() => toggle('more')}>
              <Icon name="more" />
              <Caret />
            </ToolButton>
            <Popover open={menu === 'more'} onClose={() => setMenu(null)}>
              {[
                ['underline', 'Underline', 'Ctrl+U', () => chain().toggleUnderline().run(), <u key="u">U</u>],
                ['strike', 'Strikethrough', 'Ctrl+Shift+S', () => chain().toggleStrike().run(), <s key="s">S</s>],
                ['code', 'Code', 'Ctrl+E', () => chain().toggleCode().run(), <code key="c">{'</>'}</code>],
              ].map(([name, label, keys, run, sample]) => (
                <button key={name} type="button" className={`ed-item ${state[name] ? 'on' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => (run(), setMenu(null))}>
                  <span className="ed-sample">{sample}</span>
                  {label}
                  <span className="ed-keys">{keys}</span>
                </button>
              ))}
            </Popover>
          </span>
          <span className="ed-sep" />
          <ToolButton label="Bulleted list" active={state.bullet} disabled={posting} onClick={() => chain().toggleBulletList().run()}>
            <Icon name="bullet" />
          </ToolButton>
          <ToolButton label="Numbered list" active={state.ordered} disabled={posting} onClick={() => chain().toggleOrderedList().run()}>
            <Icon name="ordered" />
          </ToolButton>
          <span className="ed-sep" />
          <span className="ed-group">
            <ToolButton label="Link" menu active={state.link || menu === 'link'} disabled={posting} onClick={openLink}>
              <Icon name="link" />
            </ToolButton>
            <Popover open={menu === 'link'} onClose={() => setMenu(null)} className="ed-link">
              <form onSubmit={applyLink}>
                <input
                  autoFocus
                  value={href}
                  placeholder="https://… or mailto:…"
                  aria-label="Link address"
                  onChange={(e) => (setHref(e.target.value), setLinkError(false))}
                />
                <button type="submit" className="primary">
                  {state.link ? 'Update' : 'Add'}
                </button>
                {state.link && (
                  <button type="button" className="subtle" onClick={removeLink}>
                    Remove
                  </button>
                )}
              </form>
              {linkError && <p className="ed-error">Use a web address (https://…) or a mail address (mailto:…).</p>}
            </Popover>
          </span>
          <ToolButton label="Code block" active={state.codeBlock} disabled={posting} onClick={() => chain().toggleCodeBlock().run()}>
            <Icon name="code" />
          </ToolButton>
          <ToolButton label="Quote" active={state.quote} disabled={posting} onClick={() => chain().toggleBlockquote().run()}>
            <Icon name="quote" />
          </ToolButton>
          <span className="ed-group">
            <ToolButton label="Emoji" menu active={menu === 'emoji'} disabled={posting} onClick={() => toggle('emoji')}>
              <Icon name="emoji" />
            </ToolButton>
            <Popover open={menu === 'emoji'} onClose={() => setMenu(null)} className="ed-emoji">
              {EMOJI.map((e) => (
                <button key={e} type="button" className="ed-item" onMouseDown={(ev) => ev.preventDefault()} onClick={() => (chain().unsetMark('link').insertContent(e).run(), setMenu(null))}>
                  {e}
                </button>
              ))}
            </Popover>
          </span>
          <span className="ed-sep" />
          <ToolButton label="Undo (Ctrl+Z)" disabled={posting || !state.undo} onClick={() => chain().undo().run()}>
            <Icon name="undo" />
          </ToolButton>
          <ToolButton label="Redo (Ctrl+Shift+Z)" disabled={posting || !state.redo} onClick={() => chain().redo().run()}>
            <Icon name="redo" />
          </ToolButton>
        </div>
        <EditorContent editor={editor} />
      </div>
      <div className="add-comment-actions">
        <button className="primary" onClick={save} disabled={posting || state.empty}>
          {posting ? 'Saving…' : 'Save'}
        </button>
        {!state.empty && !posting && (
          <button className="subtle" onClick={() => editor.commands.clearContent(true)}>
            Cancel
          </button>
        )}
        <span className="hint">{hint}</span>
        {left <= 500 && <span className={`hint ed-count ${left <= 0 ? 'full' : ''}`}>{left} characters left</span>}
      </div>
    </div>
  );
}
