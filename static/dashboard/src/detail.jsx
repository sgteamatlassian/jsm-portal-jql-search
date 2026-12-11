import React, { useEffect, useRef, useState } from 'react';
import { call, dateTime } from './api';
import { TicketLink } from './table';

const fileSize = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);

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
    return <div key={i}>{b.text}</div>;
  });
}

/**
 * Read-only ticket view inside the app, for tickets without a portal page (mapped projects).
 * The resolver re-checks visibility and returns only approved fields and the comments customers may read.
 */
export function DetailView({ ticketKey, viewAs, onClose, onDetail }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [opened, setOpened] = useState(null); // { name, loading, progress } | { name, error } | { name, url, image }
  const openRun = useRef(0); // only the newest open() may change the overlay
  const openUrl = useRef(null); // object URL of the file in the overlay, released when it closes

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
  const open = async (file) => {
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
    if (mimeType.startsWith('image/')) {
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

  useEffect(() => {
    setData(null);
    setError(null);
    closeOpened();
    call('issueDetail', { key: ticketKey, viewAs: viewAs || undefined }).then((r) => (r.error ? setError(r.error) : setData(r)));
  }, [ticketKey, viewAs]);

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && (opened ? closeOpened() : onClose());
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, opened]);

  const icon = data?.type?.id && data.icons?.[data.type.id];

  return (
    <div className="detail" role="region" aria-label={`Ticket ${ticketKey}`}>
      <div className="sheet">
        <div className="sheet-head">
          <button className="subtle" onClick={onClose}>
            ← Back
          </button>
          <span className="crumb">
            {icon && <img className="type" src={icon} alt={data.type.name} />}
            {data?.project ? `${data.project} / ` : ''}
            {ticketKey}
          </span>
        </div>
        {!data && !error && <p>Loading…</p>}
        {error && <div className="msg error">{error}</div>}
        {data && (
          <>
            <h2 className="sheet-title">{data.summary}</h2>
            <p>
              <span className={`lozenge ${data.status.category}`}>{data.status.name}</span>
              <span className="readonly-note">Read-only view</span>
            </p>
            <dl className="fields">
              {data.fields.map((f) => (
                <React.Fragment key={f.label}>
                  <dt>{f.label}</dt>
                  <dd>{f.kind === 'date' ? dateTime(f.value) : f.value}</dd>
                </React.Fragment>
              ))}
              {data.links.length > 0 && (
                <>
                  <dt>Links</dt>
                  <dd>
                    {data.links.map((l, i) => (
                      <React.Fragment key={l.key}>
                        {i > 0 && ', '}
                        <TicketLink target={l} className={l.done ? 'done' : ''} onDetail={onDetail}>
                          {l.key}
                        </TicketLink>
                      </React.Fragment>
                    ))}
                  </dd>
                </>
              )}
            </dl>
            {(data.descriptionBlocks?.length > 0 || data.description) && (
              <>
                <h3>Description</h3>
                <div className="description">
                  {data.descriptionBlocks?.length ? <Blocks blocks={data.descriptionBlocks} load={load} onOpen={open} /> : data.description}
                </div>
              </>
            )}
            {(data.attachments ?? []).length > 0 && (
              <>
                <h3>Attachments</h3>
                <table className="attachments">
                  <tbody>
                    {data.attachments.map((a) => (
                      <tr key={a.id}>
                        <td className="thumb-cell">{a.image && <FileImage file={{ id: a.id, name: a.filename }} size="thumb" load={load} onOpen={open} />}</td>
                        <td>
                          {a.tooLarge ? (
                            <span title="Too large to open here">{a.filename}</span>
                          ) : (
                            <button className="link" onClick={() => open(a)}>
                              {a.filename}
                            </button>
                          )}
                        </td>
                        <td>{fileSize(a.size)}{a.tooLarge ? ' (too large to open here)' : ''}</td>
                        <td>{dateTime(a.created)}</td>
                        <td>{a.author}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </>
            )}
            <h3>Comments</h3>
            {(data.comments ?? []).length === 0 && <p>No comments.</p>}
            {(data.comments ?? []).map((c, i) => (
              <div className="comment" key={i}>
                <div className="comment-head">
                  {c.author} · {dateTime(c.created)}
                </div>
                <div className="comment-body">{c.blocks?.length ? <Blocks blocks={c.blocks} load={load} onOpen={open} /> : c.text}</div>
              </div>
            ))}
          </>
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
