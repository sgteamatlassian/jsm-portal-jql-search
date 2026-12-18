import React, { useEffect, useRef, useState } from 'react';
import { router, view } from '@forge/bridge';
import { call, copyText, customerLink, dateTime, initials, relativeTime } from './api';
import { TicketLink } from './table';
import { Rich } from './rich';
import { CommentEditor } from './comment-editor';

const fileSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);

const svg = { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true };
const EyeIcon = () => (
  <svg {...svg}>
    <path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.100 12.5 8 12.5 1.5 8 1.5 8z" />
    <circle cx="8" cy="8" r="2" />
  </svg>
);
const DownloadIcon = () => (
  <svg {...svg}>
    <path d="M8 2v8M4.5 7 8 10.500 11.500 7M2.500 13.500h11" />
  </svg>
);
const FileIcon = () => (
  <svg {...svg} width="20" height="20">
    <path d="M4 1.500h5l3 3v10H4zM9 1.500v3h3" />
  </svg>
);
const CheckIcon = () => (
  <svg {...svg} strokeWidth="1.8">
    <path d="M3 8.500l3 3 7-7.500" />
  </svg>
);
const AssetIcon = () => (
  <svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <rect x="2" y="4" width="20" height="16" rx="3" fill="var(--ds-background-accent-blue-subtler, #cce0ff)" stroke="var(--ds-border-brand, #0c66e4)" strokeWidth="1.5" />
    <rect x="6" y="8" width="12" height="8" rx="1.500" fill="var(--ds-surface, #fff)" stroke="var(--ds-border-brand, #0c66e4)" />
    <circle cx="12" cy="12" r="2.500" fill="var(--ds-icon-danger, #e2483d)" />
  </svg>
);
const SortIcon = () => (
  <svg {...svg}>
    <path d="M2 4h8M2 8h6M2 12h4M12.500 4v8M10.500 10l2 2 2-2" />
  </svg>
);

/** "24 Nov 2026, 5:26 pm" as in Jira's attachment list. */
const shortDateTime = (iso) =>
  iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';

/** Number of avatar colours in styles.css (.avatar.a0 … ); with more authors on a ticket they repeat. */
const AVATAR_COLOURS = 8;

/** The reader's last choice for the order of comments; Jira's default is newest first. */
const ORDER_KEY = 'ticket-comment-order';
function storedOrder() {
  try {
    return window.localStorage.getItem(ORDER_KEY);
  } catch {
    return null;
  }
}

/** One attachment as an image, loaded through the app when it scrolls into view. size: 'thumb' | 'view'. */
function FileImage({ file, size, load, onOpen }) {
  const ref = useRef(null);
  const [state, setState] = useState({});

  useEffect(() => {
    let active = true;
    const start = () => load(file.id, size).then((r) => active && setState(r.error ? { error: r.error } : { src: r.dataUri }));
    if (typeof IntersectionObserver === 'undefined') {
      start();
      return () => {
        active = false;
      };
    }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        observer.disconnect();
        start();
      }
    });
    observer.observe(ref.current);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [file.id, size]);

  if (state.src) {
    return (
      <button className={`image-button ${size}`} onClick={() => onOpen(file)} title={`Open ${file.name}`}>
        <img src={state.src} alt={file.name} />
      </button>
    );
  }
  return (
    <span ref={ref} className={`image-wait ${size}`}>
      {state.error ? `${file.name}: ${state.error}` : size === 'thumb' ? '…' : `Loading ${file.name}…`}
    </span>
  );
}

/** Text with the screenshots and files embedded in it. */
function Blocks({ blocks, load, onOpen }) {
  return blocks.map((b, i) => {
    if (b.type === 'image') return <FileImage key={i} file={b} size="view" load={load} onOpen={onOpen} />;
    if (b.type === 'file') {
      return (
        <div key={i}>
          <button className="link" onClick={() => onOpen(b)}>
            {b.name}
          </button>
        </div>
      );
    }
    if (b.type === 'rich') return <Rich key={i} nodes={b.nodes} />;
    return <div key={i}>{b.text}</div>;
  });
}

/**
 * Read-only ticket view inside the app, for tickets without a portal page (mapped projects).
 * The resolver re-checks visibility and returns only approved fields and the comments customers may read.
 */
/**
 * A link to this ticket that can be shared (e.g. in release notes): the help centre's address with the key.
 * Opening it shows the ticket in this view, for readers who are allowed to see it. Copying may be blocked
 * inside the app's frame, so the link is also shown to copy by hand.
 */
function CopyLink({ ticketKey }) {
  const [link, setLink] = useState(null);
  const [copied, setCopied] = useState(false);
  const field = useRef(null);
  const show = async () => {
    let url = '';
    try {
      url = customerLink((await view.getContext()).siteUrl, ticketKey);
    } catch {
      // without the site address the link can't be built
    }
    if (!url) return;
    setCopied(false);
    setLink(url);
  };
  useEffect(() => {
    setLink(null);
    setCopied(false);
  }, [ticketKey]);
  // The field is on the page before copying, so the older way of copying has something to select.
  useEffect(() => {
    if (link && !copied) copyText(link, field.current).then((ok) => ok && setCopied(true));
  }, [link]);
  return (
    <span className="copy-link">
      {link && <input ref={field} readOnly value={link} aria-label="Link to this ticket" onFocus={(e) => e.target.select()} />}
      {copied && <span className="copied">Copied</span>}
      <button className="subtle" onClick={show} title="A link to this ticket for readers who may see it">
        Copy link
      </button>
    </span>
  );
}

export function DetailView({ ticketKey, viewAs, onClose, onDetail, closeLabel = '← Back' }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [opened, setOpened] = useState(null); // { name, loading, progress } | { name, error } | { name, url, image }
  const openRun = useRef(0); // only the newest open() may change the overlay
  const openUrl = useRef(null); // object URL of the file in the overlay, released when it closes
  const [newestFirst, setNewestFirst] = useState(() => storedOrder() !== 'oldest');
  const [posting, setPosting] = useState(false);
  const [postMsg, setPostMsg] = useState(null); // { error } | { ok }

  const toggleOrder = () => {
    const next = !newestFirst;
    setNewestFirst(next);
    try {
      window.localStorage.setItem(ORDER_KEY, next ? 'newest' : 'oldest');
    } catch {
      // storage may be blocked in the iframe; the choice then lasts for this visit
    }
  };

  const closeOpened = () => {
    openRun.current += 1;
    if (openUrl.current) URL.revokeObjectURL(openUrl.current);
    openUrl.current = null;
    setOpened(null);
  };

  const load = (id, size) => call('attachmentFile', { key: ticketKey, id, size, viewAs: viewAs || undefined });

  /**
   * Images open in an overlay, other files are downloaded. The file arrives in pieces (one call each, a Forge
   * function can't answer with more than 5 MB) and is joined here.
   */
  const open = async (file, download = false) => {
    const name = file.name ?? file.filename;
    closeOpened();
    const run = openRun.current;
    const current = () => run === openRun.current;
    setOpened({ name, loading: true });
    const pieces = [];
    let mimeType = 'application/octet-stream';
    for (let part = 0, parts = 1; part < parts; part += 1) {
      const r = await call('attachmentFile', { key: ticketKey, id: file.id, size: 'full', part, viewAs: viewAs || undefined });
      if (!current()) return;
      if (r.error) return setOpened({ name, error: r.error });
      parts = r.parts;
      mimeType = r.mimeType;
      pieces.push(Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0)));
      if (parts > 1) setOpened({ name, loading: true, progress: `${part + 1} of ${parts}` });
    }
    const url = URL.createObjectURL(new Blob(pieces, { type: mimeType }));
    if (mimeType.startsWith('image/') && !download) {
      openUrl.current = url;
      return setOpened({ name, url, image: true });
    }
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    setOpened(null);
  };

  const reload = () =>
    call('issueDetail', { key: ticketKey, viewAs: viewAs || undefined }).then((r) => (r.error ? setError(r.error) : setData(r)));

  useEffect(() => {
    setData(null);
    setError(null);
    setPostMsg(null);
    closeOpened();
    reload();
  }, [ticketKey, viewAs]);

  /**
   * Post the comment (as the organization's dedicated user, see addComment), then show it. doc: the editor's
   * document. Resolves to true when it was posted, so the editor can be cleared.
   */
  const postComment = async (doc) => {
    if (posting) return false;
    setPosting(true);
    setPostMsg(null);
    const r = await call('addComment', { key: ticketKey, doc, viewAs: viewAs || undefined });
    setPosting(false);
    if (r.error) {
      setPostMsg({ error: r.error });
      return false;
    }
    setPostMsg({ ok: true });
    if (!newestFirst) setNewestFirst(true); // the new comment is at the top
    reload();
    return true;
  };

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && (opened ? closeOpened() : onClose?.());
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, opened]);

  const icon = data?.type?.id && data.icons?.[data.type.id];
  const comments = data?.comments ?? []; // newest first
  const shownComments = newestFirst ? comments : [...comments].reverse();
  // One colour per person, handed out in order of first comment so it doesn't change with the sort order.
  const personColour = new Map();
  const colourOf = (name) => {
    if (!personColour.has(name)) personColour.set(name, personColour.size % AVATAR_COLOURS);
    return personColour.get(name);
  };
  [...comments].reverse().forEach((c) => colourOf(c.author));
  const attachments = data?.attachments ?? [];
  const dates = data?.dates ?? {};
  const fields = data?.fields ?? [];
  // Asset fields (Product …) are shown as cards in the key details, as in Jira.
  const assetFields = fields.filter((f) => f.kind === 'asset');
  const mainFields = fields.filter((f) => !f.more && f.kind !== 'asset');
  const moreFields = fields.filter((f) => f.more);
  // Linked work items grouped by relation ("is implemented by"), in order of first appearance.
  const linkGroups = new Map();
  for (const l of data?.links ?? []) linkGroups.set(l.relation, [...(linkGroups.get(l.relation) ?? []), l]);

  const fieldRow = (f) => (
    <div className="field" key={f.label}>
      <dt>{f.label}</dt>
      <dd>
        {f.label === 'Work type' && icon && <img className="type inline" src={icon} alt="" />}
        {f.kind === 'user' && (
          <span className={`avatar small a${colourOf(f.value)}`} aria-hidden="true">
            {initials(f.value)}
          </span>
        )}
        {f.kind === 'tags'
          ? f.value.map((name) => (
              <span className="tag" key={name}>
                {name}
              </span>
            ))
          : f.kind === 'date'
            ? dateTime(f.value)
            : f.value}
      </dd>
    </div>
  );

  return (
    <div className="detail" role="region" aria-label={`Ticket ${ticketKey}`}>
      <div className="sheet">
        <div className="sheet-head">
          {onClose && (
            <button className="subtle" onClick={onClose}>
              {closeLabel}
            </button>
          )}
          <span className="crumb">
            {data?.project && <span>{data.project}</span>}
            {data?.project && <span className="crumb-sep">/</span>}
            {icon && <img className="type" src={icon} alt={data.type.name} title={data.type.name} />}
            <span>{ticketKey}</span>
          </span>
          <CopyLink ticketKey={ticketKey} />
        </div>
        {!data && !error && <p>Loading…</p>}
        {error && <div className="msg error">{error}</div>}
        {data && (
          <div className="issue">
            <div className="issue-main">
              <h2 className="sheet-title">{data.summary}</h2>
              <details className="section" open>
                <summary>Key details</summary>
                <div className="keycard">
                  {assetFields.map((f) => (
                    <div className="keycard-field" key={f.label}>
                      <div className="field-label">{f.label}</div>
                      <div className="asset-cards">
                        {f.value.map((name) => (
                          <div className="asset-card" key={name}>
                            <AssetIcon />
                            <span className="asset-name">{name}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                  <div className="field-label">Description</div>
                  <div className="description">
                    {data.descriptionBlocks?.length ? (
                      <Blocks blocks={data.descriptionBlocks} load={load} onOpen={open} />
                    ) : (
                      data.description || <span className="none">None</span>
                    )}
                  </div>
                </div>
              </details>
              {attachments.length > 0 && (
                <details className="section" open>
                  <summary>
                    Attachments <span className="count">{attachments.length}</span>
                  </summary>
                  <table className="files">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Size</th>
                        <th>Date added</th>
                        <th aria-label="Actions" />
                      </tr>
                    </thead>
                    <tbody>
                      {attachments.map((a) => (
                        <tr key={a.id} title={a.tooLarge ? 'Too large to open here' : `Added by ${a.author}`}>
                          <td>
                            <div className="file-name">
                            <span className="file-thumb">
                              {a.image && !a.tooLarge ? (
                                <FileImage file={{ id: a.id, name: a.filename }} size="thumb" load={load} onOpen={open} />
                              ) : (
                                <FileIcon />
                              )}
                            </span>
                            {a.tooLarge ? (
                              <span>{a.filename}</span>
                            ) : (
                              <button className="link plain" onClick={() => open(a)}>
                                {a.filename}
                              </button>
                            )}
                            </div>
                          </td>
                          <td>{fileSize(a.size)}</td>
                          <td>{shortDateTime(a.created)}</td>
                          <td className="file-actions">
                            {a.tooLarge ? (
                              <span className="hint">too large</span>
                            ) : (
                              <>
                                {a.image && (
                                  <button className="subtle icon" onClick={() => open(a)} aria-label={`View ${a.filename}`} title="View">
                                    <EyeIcon />
                                  </button>
                                )}
                                <button className="subtle icon" onClick={() => open(a, true)} aria-label={`Download ${a.filename}`} title="Download">
                                  <DownloadIcon />
                                </button>
                              </>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              )}
              {linkGroups.size > 0 && (
                <details className="section" open>
                  <summary>Linked work items</summary>
                  {[...linkGroups].map(([relation, list]) => (
                    <div className="link-group" key={relation}>
                      <div className="relation">{relation}</div>
                      <ul className="linked">
                        {list.map((l, i) => (
                          <li key={`${l.key}-${i}`}>
                            {l.type?.id && data.icons?.[l.type.id] && <img className="type" src={data.icons[l.type.id]} alt={l.type.name} title={l.type.name} />}
                            <TicketLink target={l} className={`linked-key ${l.done ? 'done' : ''}`} onDetail={onDetail}>
                              {l.key}
                            </TicketLink>
                            <span className="linked-summary">{l.summary}</span>
                            {l.status?.name && <span className={`lozenge ${l.status.category}`}>{l.status.name}</span>}
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </details>
              )}
              <details className="section" open>
                <summary>Activity</summary>
                <div className="activity-head">
                  <span>
                    Show: <span className="pill">Comments</span>
                  </span>
                  {comments.length > 1 && (
                    <button className="subtle sort" onClick={toggleOrder} title="Change the order of the comments">
                      {newestFirst ? 'Newest first' : 'Oldest first'} <SortIcon />
                    </button>
                  )}
                </div>
                {data.canComment && (
                  <div className="add-comment">
                    <CommentEditor
                      key={ticketKey}
                      onSave={postComment}
                      posting={posting}
                      hint="Visible to everyone who can see this ticket. Your name is added to the comment."
                    />
                    {postMsg?.error && <p className="msg error">{postMsg.error}</p>}
                    {postMsg?.ok && <p className="hint">Comment added.</p>}
                  </div>
                )}
                {comments.length === 0 && <p className="hint">No comments.</p>}
                {shownComments.map((c) => (
                  // The comment's own id: comments with the same author and time (imported ones) would otherwise
                  // share a key and show up twice when the order is changed.
                  <div className="comment" key={c.id}>
                    <span className={`avatar a${colourOf(c.author)}`} aria-hidden="true">
                      {initials(c.author)}
                    </span>
                    <div className="comment-main">
                      <div className="comment-head">
                        <span className="comment-author">{c.author}</span>
                        <span className="comment-time" title={dateTime(c.created)}>
                          {relativeTime(c.created)}
                        </span>
                      </div>
                      <div className="comment-body">{c.blocks?.length ? <Blocks blocks={c.blocks} load={load} onOpen={open} /> : c.text}</div>
                    </div>
                  </div>
                ))}
              </details>
            </div>
            <aside className="issue-side">
              <p className="status-row">
                <span className={`lozenge status ${data.status.category}`}>{data.status.name}</span>
                {data.resolution && (
                  <span className="resolution" title="Resolution">
                    <CheckIcon />
                    {data.resolution}
                  </span>
                )}
                <span className="readonly-note">Read-only view</span>
              </p>
              <details className="side-panel" open>
                <summary>Details</summary>
                <dl>{mainFields.map(fieldRow)}</dl>
              </details>
              {moreFields.length > 0 && (
                <details className="side-panel">
                  <summary>
                    More fields <span className="preview">{moreFields.map((f) => f.label).join(', ')}</span>
                  </summary>
                  <dl>{moreFields.map(fieldRow)}</dl>
                </details>
              )}
              <p className="dates">
                {dates.created && <span title={dateTime(dates.created)}>Created {relativeTime(dates.created)}</span>}
                {dates.updated && <span title={dateTime(dates.updated)}>Updated {relativeTime(dates.updated)}</span>}
                {dates.resolved && <span title={dateTime(dates.resolved)}>Resolved {relativeTime(dates.resolved)}</span>}
              </p>
              {data.portal && (
                // A new tab, so this view and the results behind it stay open.
                <a className="open-portal" href={data.portal} onClick={(e) => (e.preventDefault(), router.open(data.portal))} title="Open this request in the portal (new tab) to comment or act on it">
                  Open in portal ↗
                </a>
              )}
            </aside>
          </div>
        )}
      </div>
      {opened && (
        <div className="lightbox" role="dialog" aria-label={opened.name} onClick={closeOpened}>
          <div className="lightbox-box" onClick={(e) => e.stopPropagation()}>
            <div className="lightbox-head">
              <span>{opened.name}</span>
              {opened.url && (
                <a href={opened.url} download={opened.name}>
                  Download
                </a>
              )}
              <button className="subtle" onClick={closeOpened}>
                Close
              </button>
            </div>
            {opened.loading && <p>Loading…{opened.progress ? ` (part ${opened.progress})` : ''}</p>}
            {opened.error && <div className="msg error">{opened.error}</div>}
            {opened.image && <img src={opened.url} alt={opened.name} />}
          </div>
        </div>
      )}
    </div>
  );
}
