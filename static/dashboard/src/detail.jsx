import React, { useEffect, useState } from 'react';
import { call, dateTime } from './api';
import { TicketLink } from './table';

/**
 * Read-only ticket view inside the app, for tickets without a portal page (mapped projects).
 * The resolver re-checks visibility and returns only approved fields and the comments customers may read.
 */
export function DetailView({ ticketKey, viewAs, onClose, onDetail }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    setData(null);
    setError(null);
    call('issueDetail', { key: ticketKey, viewAs: viewAs || undefined }).then((r) => (r.error ? setError(r.error) : setData(r)));
  }, [ticketKey, viewAs]);

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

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
            {data.description && (
              <>
                <h3>Description</h3>
                <div className="description">{data.description}</div>
              </>
            )}
            <h3>Comments</h3>
            {(data.comments ?? []).length === 0 && <p>No comments.</p>}
            {(data.comments ?? []).map((c, i) => (
              <div className="comment" key={i}>
                <div className="comment-head">
                  {c.author} · {dateTime(c.created)}
                </div>
                <div className="comment-body">{c.text}</div>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}
