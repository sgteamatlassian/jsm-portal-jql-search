import React, { useEffect, useRef, useState } from 'react';
import { call, dateTime, openUrl } from './api';

/** A key (or summary) that opens the portal request, or the app's read-only view for other projects. */
export function TicketLink({ target, children, className = '', onDetail }) {
  if (target.url) {
    return (
      <a className={className} href={target.url} onClick={(e) => openUrl(e, target.url)}>
        {children}
      </a>
    );
  }
  if (target.detail) {
    return (
      <a className={className} href="#" onClick={(e) => (e.preventDefault(), onDetail(target.key))}>
        {children}
      </a>
    );
  }
  return <span className={className}>{children}</span>;
}

const CLASS = {
  summary: 'summary',
  created: 'nowrap',
  updated: 'nowrap',
  resolved: 'nowrap',
  dueDate: 'nowrap',
  priority: 'nowrap',
  key: 'key',
};

function Cell({ col, row, icons, onDetail }) {
  const v = row.cells[col];
  const cls = CLASS[col] ?? 'wrap';
  switch (col) {
    case 'type': {
      const src = v?.id && icons[v.id];
      return <td title={v?.name}>{src ? <img className="type" src={src} alt={v.name} /> : v?.name}</td>;
    }
    case 'key':
      return (
        <td className={cls}>
          <TicketLink target={row} onDetail={onDetail}>
            {row.key}
          </TicketLink>
        </td>
      );
    case 'summary':
      return (
        <td className={cls}>
          <TicketLink target={row} onDetail={onDetail}>
            {v}
          </TicketLink>
        </td>
      );
    case 'status':
      return (
        <td>
          <span className={`lozenge ${v.category}`}>{v.name}</span>
        </td>
      );
    case 'created':
    case 'updated':
    case 'resolved':
      return <td className={cls}>{dateTime(v)}</td>;
    case 'dueDate':
      return <td className={cls}>{v ? new Date(v).toLocaleDateString() : ''}</td>;
    case 'assignee':
      return <td className={cls}>{v || <em>Unassigned</em>}</td>;
    case 'fixVersions':
    case 'components':
      return <td className={cls}>{v.join(', ')}</td>;
    case 'labels':
      return <td className={cls}>{v.length ? v.map((l) => <span className="tag" key={l}>{l}</span>) : 'None'}</td>;
    case 'links':
      return (
        <td className={cls}>
          {v.map((l, i) => (
            <React.Fragment key={l.key}>
              {i > 0 && ', '}
              <TicketLink target={l} className={l.done ? 'done' : ''} onDetail={onDetail}>
                {l.key}
              </TicketLink>
            </React.Fragment>
          ))}
        </td>
      );
    default:
      return <td className={cls}>{typeof v === 'string' ? v : ''}</td>;
  }
}

/**
 * "Filter results" gadget. Sorting and paging run on the server (validated ORDER BY, Jira page tokens),
 * so the order is correct across all matching tickets, not just one page.
 */
export function TableGadget({ gadget, viewAs, onDetail, reloadKey }) {
  const [sort, setSort] = useState(gadget.sort ?? null);
  const [tokens, setTokens] = useState([null]); // page tokens; index = page number
  const [page, setPage] = useState(0);
  const [data, setData] = useState(null);
  const [total, setTotal] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [, tick] = useState(0);
  const scrollRef = useRef(null);
  const nudge = (dx) => scrollRef.current?.scrollBy({ left: dx, behavior: 'smooth' });

  const load = async (pageIndex, tokenList = tokens, sortNow = sort) => {
    setLoading(true);
    setError(null);
    const res = await call('tableData', {
      jql: gadget.jql,
      columns: gadget.columns,
      sort: sortNow,
      pageSize: gadget.pageSize,
      pageToken: tokenList[pageIndex] ?? undefined,
      viewAs: viewAs || undefined,
    });
    setLoading(false);
    if (res.error) return setError(res.error);
    setData(res);
    setPage(pageIndex);
    if (pageIndex === 0) setTotal(res.total);
    const next = [...tokenList.slice(0, pageIndex + 1)];
    if (res.nextPageToken) next[pageIndex + 1] = res.nextPageToken;
    setTokens(next);
  };

  useEffect(() => {
    setSort(gadget.sort ?? null);
    load(0, [null], gadget.sort ?? null);
  }, [gadget.jql, JSON.stringify(gadget.columns), JSON.stringify(gadget.sort), gadget.pageSize, viewAs, reloadKey]);

  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);

  const toggleSort = (col) => {
    const next = sort?.column === col ? { column: col, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { column: col, dir: 'asc' };
    setSort(next);
    load(0, [null], next);
  };

  const columns = data?.columns ?? [];
  const rows = data?.rows ?? [];
  const from = page * gadget.pageSize + 1;
  const minutes = data?.refreshed ? Math.floor((Date.now() - new Date(data.refreshed)) / 60000) : null;

  return (
    <>
      <div className="gadget-tools">
        <button className="subtle icon" onClick={() => nudge(-400)} title="Scroll left" aria-label="Scroll left">
          ◀
        </button>
        <button className="subtle icon" onClick={() => nudge(400)} title="Scroll right" aria-label="Scroll right">
          ▶
        </button>
        <button className="subtle" onClick={() => load(page)} disabled={loading} title="Refresh">
          {loading ? 'Loading…' : 'Refresh ↻'}
        </button>
      </div>
      {error && <div className="msg error">{error}</div>}
      {data?.info && <div className="msg info">{data.info}</div>}
      <div className="scroll" ref={scrollRef} tabIndex={0}>
        <table>
          <thead>
            <tr>
              {columns.map((c) => (
                <th
                  key={c.id}
                  className={[c.sortable ? 'sortable' : '', c.id === 'key' ? 'key' : ''].join(' ').trim()}
                  onClick={() => c.sortable && toggleSort(c.id)}
                  title={c.sortable ? 'Sort' : undefined}
                >
                  {c.label}
                  {sort?.column === c.id ? (sort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                {columns.map((c) => (
                  <Cell key={c.id} col={c.id} row={r} icons={data.icons ?? {}} onDetail={onDetail} />
                ))}
              </tr>
            ))}
            {data && !rows.length && !data.info && (
              <tr>
                <td colSpan={columns.length || 1}>No tickets match.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {data && (
        <div className="gadget-foot">
          <span>
            <strong>{rows.length ? `${from}–${from + rows.length - 1}` : 0}</strong>
            {total !== null && total !== undefined ? ` of ${total.toLocaleString()}` : ''}
          </span>
          {(page > 0 || tokens[page + 1]) && (
            <span className="pager">
              <button className="subtle" disabled={page === 0 || loading} onClick={() => load(page - 1)}>
                ‹ Previous
              </button>
              <button className="subtle" disabled={!tokens[page + 1] || loading} onClick={() => load(page + 1)}>
                Next ›
              </button>
            </span>
          )}
          <span>↻ Last refreshed {minutes ? `${minutes} minute${minutes === 1 ? '' : 's'} ago` : 'just now'}</span>
        </div>
      )}
    </>
  );
}
