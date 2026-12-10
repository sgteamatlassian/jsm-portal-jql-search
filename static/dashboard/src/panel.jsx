import React, { useEffect, useState } from 'react';
import { Modal, router } from '@forge/bridge';
import { call } from './api';

const PAGE = 10;

/** Opens a ticket in Reporting's read-only view, as a fullscreen modal of this same resource (see index.jsx). */
function openTicket(key, onError) {
  try {
    new Modal({ resource: 'dashboard-ui', size: 'fullscreen', title: key, context: { ticket: key } }).open().catch(onError);
  } catch (e) {
    onError(e);
  }
}

/** A linked ticket key: Reporting's ticket view, the ticket in Jira, or plain text (data.linkMode). */
function KeyLink({ ticketKey, mode, onError }) {
  if (mode === 'view') {
    return (
      <a href="#" onClick={(e) => (e.preventDefault(), openTicket(ticketKey, onError))}>
        {ticketKey}
      </a>
    );
  }
  if (mode === 'jira') {
    const url = `/browse/${ticketKey}`;
    return (
      <a href={url} onClick={(e) => (e.preventDefault(), router.open(url))}>
        {ticketKey}
      </a>
    );
  }
  return ticketKey;
}

/** A small table with "Show more" instead of pages. */
function Rows({ head, rows }) {
  const [shown, setShown] = useState(PAGE);
  return (
    <>
      <table>
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, shown).map((r) => (
            <tr key={r.key}>
              {r.cells.map((c, i) => (
                <td key={i}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {rows.length > shown && (
        <button className="subtle" onClick={() => setShown((n) => n + PAGE)}>
          Show more ({rows.length - shown})
        </button>
      )}
    </>
  );
}

/** "Linked Requests" on a portal request: linked PRs, linked IRs and the request's attachments. */
export function LinkedRequestsPanel({ requestKey }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [openError, setOpenError] = useState(null);

  useEffect(() => {
    if (!requestKey) return setError('The app could not determine which portal request is open.');
    setError(null);
    call('panelData', { requestKey }).then((r) => (r.error ? setError(r.error) : setData(r)));
  }, [requestKey]);

  if (error) {
    return (
      <div className="msg error">
        <strong>Unable to load request details</strong>
        <div>{error}</div>
      </div>
    );
  }
  if (!data) return <p className="hint">Loading linked requests and attachments…</p>;

  const onError = () => setOpenError('The ticket could not be opened.');
  const key = (k) => <KeyLink ticketKey={k} mode={data.linkMode} onError={onError} />;
  const none = `No issue links found for ${data.request.issueTypeName} ${data.request.key}`;
  const prRows = data.linkedPrs.map((i) => ({
    key: i.key,
    cells: [key(i.key), i.statusName, ...(data.showRelease ? [i.plannedReleaseText] : [])],
  }));
  const irRows = data.linkedIrs.map((i) => ({ key: i.key, cells: [key(i.key), i.statusName] }));
  const attachmentRows = data.attachments.map((a) => ({
    key: a.url,
    cells: [
      <a href={a.url} onClick={(e) => (e.preventDefault(), router.open(a.url))}>
        {a.filename}
      </a>,
    ],
  }));
  const nothing = !data.showLinkedPrSection && !data.showLinkedIrSection && !attachmentRows.length;

  return (
    <div className="panel">
      {openError && <div className="msg error">{openError}</div>}
      {data.showLinkedPrSection && (
        <section>
          <h3>Linked PR</h3>
          {data.prState !== 'ok' ? (
            <div className={`msg ${data.prState === 'denied' ? 'info' : 'error'}`}>{data.prMessage}</div>
          ) : prRows.length ? (
            <Rows head={data.showRelease ? ['Key', 'Status', 'Release'] : ['Key', 'Status']} rows={prRows} />
          ) : (
            <p>{none}</p>
          )}
        </section>
      )}
      {data.showLinkedIrSection && (
        <section>
          <h3>Linked IR</h3>
          {irRows.length ? <Rows head={['Key', 'Status']} rows={irRows} /> : <p>{none}</p>}
        </section>
      )}
      {attachmentRows.length > 0 && (
        <section>
          <h3>Attachments</h3>
          <Rows head={['Name']} rows={attachmentRows} />
        </section>
      )}
      {nothing && <p>No linked requests or attachments are available for this request.</p>}
    </div>
  );
}
