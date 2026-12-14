import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { buildXlsx, EXPORT_MAX_ROWS, exportCell, exportWidth } from '../../../src/lib/xlsx.js';
import { call, initials, nameColour, openUrl, shortDateTime } from './api';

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

/** A person as in Jira's lists: initials circle and name; without a name, a grey placeholder and `empty`. */
function Person({ name, empty }) {
  if (!name) {
    return (
      <span className="person">
        <span className="avatar small none" aria-hidden="true" />
        <span className="muted">{empty}</span>
      </span>
    );
  }
  return (
    <span className="person">
      <span className={`avatar small a${nameColour(name)}`} aria-hidden="true">
        {initials(name)}
      </span>
      {name}
    </span>
  );
}

const PRIORITY_LEVELS = [
  [/stopper|blocker|critical|highest/i, 'p-highest', 'M3 9l5-4 5 4M3 13l5-4 5 4'],
  [/major|high/i, 'p-high', 'M3 10l5-4 5 4'],
  [/minor|low(?!est)/i, 'p-low', 'M3 6l5 4 5-4'],
  [/trivial|lowest/i, 'p-lowest', 'M3 3l5 4 5-4M3 7l5 4 5-4'],
];
/** Priority with a small mark like Jira's: chevrons up (red) or down (blue), "=" for the middle. */
function Priority({ name }) {
  if (!name) return null;
  const [, cls, path] = PRIORITY_LEVELS.find(([re]) => re.test(name)) ?? [null, 'p-medium', 'M3 6h10M3 10h10'];
  return (
    <span className="priority">
      <svg className={cls} width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={path} />
      </svg>
      {name}
    </span>
  );
}

function Cell({ col, row, icons, onDetail }) {
  const v = row.cells[col];
  const cls = CLASS[col] ?? 'wrap';
  switch (col) {
    case 'type': {
      const src = v?.id && icons[v.id];
      return (
        <td className="nowrap">
          <span className="worktype">
            {src && <img className="type" src={src} alt="" />}
            {v?.name}
          </span>
        </td>
      );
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
        <td className={cls} title={v}>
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
      return <td className={cls}>{shortDateTime(v)}</td>;
    case 'dueDate':
      return <td className={cls}>{v ? new Date(v).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : <span className="muted">None</span>}</td>;
    case 'assignee':
      return (
        <td className="nowrap">
          <Person name={v} empty="Unassigned" />
        </td>
      );
    case 'reporter':
      return <td className="nowrap">{v && <Person name={v} />}</td>;
    case 'priority':
      return (
        <td className={cls}>
          <Priority name={v} />
        </td>
      );
    case 'resolution':
      return <td className="nowrap">{v || 'Unresolved'}</td>;
    case 'fixVersions':
    case 'components':
      return (
        <td className={cls} title={v.join(', ')}>
          {v.join(', ')}
        </td>
      );
    case 'labels':
      return <td className={cls}>{v.length ? v.map((l) => <span className="tag" key={l}>{l}</span>) : <span className="muted">None</span>}</td>;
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
      if (Array.isArray(v)) {
        return (
          <td className="nowrap">
            {v.map((name) => (
              <span className="tag" key={name}>
                {name}
              </span>
            ))}
          </td>
        );
      }
      return (
        <td className={cls} title={typeof v === 'string' ? v : undefined}>
          {typeof v === 'string' ? v : ''}
        </td>
      );
  }
}

/** Saves bytes as a file through a temporary link (the app's frame allows downloads). */
function saveFile(bytes, name, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/**
 * The table as a page to print or save as PDF: the same cells as on screen, without scrolling, on top of the
 * app. Printing shows only this view (styles.css, body.printing).
 */
function PrintView({ title, lines, columns, rows, icons, onClose }) {
  const boxRef = useRef(null);
  useEffect(() => {
    document.body.classList.add('printing');
    // The table keeps the widths it has on screen and is shrunk as a whole to fit: to the window here, and
    // to the printable width of A4 landscape (277mm, about 1040px) on paper.
    const box = boxRef.current;
    const natural = box?.querySelector('table')?.offsetWidth || 1;
    const fit = () => box.style.setProperty('--fit-screen', String(Math.min(1, (box.parentElement.clientWidth - 34) / natural)));
    if (box) {
      box.style.setProperty('--fit-print', String(Math.min(1, 1040 / natural)));
      fit();
      window.addEventListener('resize', fit);
    }
    const t = setTimeout(() => window.print(), 500); // after the table is laid out
    return () => {
      clearTimeout(t);
      window.removeEventListener('resize', fit);
      document.body.classList.remove('printing');
    };
  }, []);
  return createPortal(
    <div className="print-view">
      <div className="print-bar no-print">
        <button className="primary" onClick={() => window.print()}>
          Print or save as PDF
        </button>
        <button onClick={onClose}>Close</button>
        <span className="hint">Choose “Save as PDF” as the printer to get a file. Landscape fits best.</span>
      </div>
      <h1>{title}</h1>
      {lines.map((l) => (
        <p className="print-line" key={l}>
          {l}
        </p>
      ))}
      <div className="scroll print-table" ref={boxRef}>
        <table>
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.id}>{c.label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                {columns.map((c) => (
                  <Cell key={c.id} col={c.id} row={r} icons={icons} onDetail={() => {}} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Where the reader was in each table (page and sort order), kept in this browser so a table comes back on
 * the same page when Reporting is opened again. An entry only counts for the same query, columns and view.
 */
const TABLE_STATES_MAX = 30;
const tableStateStore = {
  all() {
    try {
      const v = JSON.parse(localStorage.getItem('table-state') ?? '{}');
      return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
    } catch {
      return {};
    }
  },
  // One entry per table and signature, so a table that briefly shows another query or view while Reporting
  // starts up doesn't overwrite the place that is to be taken up again.
  get(id, signature) {
    const s = this.all()[`${id}|${signature}`];
    const ok = s && Number.isInteger(s.page) && s.page >= 0 && Array.isArray(s.tokens) && s.tokens.length > s.page;
    return ok ? s : null;
  },
  set(id, signature, state) {
    try {
      const all = this.all();
      const key = `${id}|${signature}`;
      delete all[key];
      all[key] = state; // newest last
      const keys = Object.keys(all);
      for (const k of keys.slice(0, Math.max(0, keys.length - TABLE_STATES_MAX))) delete all[k];
      localStorage.setItem('table-state', JSON.stringify(all));
    } catch {
      // not remembered, the table itself still works
    }
  },
};

/**
 * "Filter results" gadget. Sorting and paging run on the server (validated ORDER BY, Jira page tokens),
 * so the order is correct across all matching tickets, not just one page.
 */
export function TableGadget({ gadget, viewAs, onDetail, reloadKey, slot }) {
  const [sort, setSort] = useState(gadget.sort ?? null);
  const [tokens, setTokens] = useState([null]); // page tokens; index = page number
  const [page, setPage] = useState(0);
  const [data, setData] = useState(null);
  const [total, setTotal] = useState(null);
  const totalRef = useRef(null); // the total as last shown, for remembering it with the page
  totalRef.current = total;
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [, tick] = useState(0);
  const [exportMenu, setExportMenu] = useState(false);
  const [exporting, setExporting] = useState(null); // progress text while an export loads
  const [printData, setPrintData] = useState(null);
  const scrollRef = useRef(null);
  const nudge = (dx) => scrollRef.current?.scrollBy({ left: dx, behavior: 'smooth' });

  // What a remembered page belongs to: another query, column set, page size or view starts at page one.
  const signature = JSON.stringify([gadget.jql, gadget.columns, gadget.sort ?? null, gadget.pageSize, viewAs || '']);

  const latest = useRef(0); // only the answer to the newest request is shown (an older, slower one is dropped)
  const load = async (pageIndex, tokenList = tokens, sortNow = sort, kept = null) => {
    const request = ++latest.current;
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
    if (request !== latest.current) return;
    // A remembered page whose place in the results is no longer valid: start again at page one.
    if (res.error && kept && pageIndex > 0) return load(0, [null], sortNow);
    setLoading(false);
    if (res.error) return setError(res.error);
    setData(res);
    setPage(pageIndex);
    const totalNow = pageIndex === 0 ? res.total : kept ? kept.total ?? null : totalRef.current;
    setTotal(totalNow);
    const next = [...tokenList.slice(0, pageIndex + 1)];
    if (res.nextPageToken) next[pageIndex + 1] = res.nextPageToken;
    setTokens(next);
    tableStateStore.set(gadget.id, signature, { sort: sortNow, page: pageIndex, tokens: next, total: totalNow });
  };

  useEffect(() => {
    const kept = tableStateStore.get(gadget.id, signature);
    if (kept) {
      setSort(kept.sort ?? null);
      load(kept.page, kept.tokens, kept.sort ?? null, kept);
    } else {
      setSort(gadget.sort ?? null);
      load(0, [null], gadget.sort ?? null);
    }
  }, [gadget.jql, JSON.stringify(gadget.columns), JSON.stringify(gadget.sort), gadget.pageSize, viewAs, reloadKey]);

  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 30000);
    return () => clearInterval(t);
  }, []);

  /**
   * All matching tickets for an export, loaded page by page through the same call as the table (so the same
   * visibility rules apply), up to EXPORT_MAX_ROWS.
   */
  const collect = async () => {
    const all = [];
    let icons = {};
    let cols = [];
    let count = null;
    let token;
    let more = true;
    while (more && all.length < EXPORT_MAX_ROWS) {
      setExporting(`Loading ${all.length}${count ? ` of ${Math.min(count, EXPORT_MAX_ROWS).toLocaleString()}` : ''}…`);
      const res = await call('tableData', { jql: gadget.jql, columns: gadget.columns, sort, pageSize: 50, pageToken: token, viewAs: viewAs || undefined });
      if (res.error) throw new Error(res.error);
      cols = res.columns ?? cols;
      icons = { ...icons, ...(res.icons ?? {}) };
      if (count === null) count = res.total ?? null;
      all.push(...(res.rows ?? []));
      token = res.nextPageToken;
      more = Boolean(token);
    }
    const rowsOut = all.slice(0, EXPORT_MAX_ROWS);
    const cut = more || all.length > EXPORT_MAX_ROWS;
    const now = new Date();
    const lines = [
      `Query: ${gadget.jql || 'All tickets I can see'}`,
      ...(viewAs ? [`Viewed as organization: ${viewAs}`] : []),
      `Exported: ${now.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}`,
      `Tickets: ${rowsOut.length.toLocaleString()}${cut ? ` (the first ${EXPORT_MAX_ROWS.toLocaleString()}${count ? ` of about ${count.toLocaleString()}` : ''}; narrow the query to export the rest)` : ''}`,
    ];
    return { columns: cols, rows: rowsOut, icons, lines, stamp: now.toISOString().slice(0, 10) };
  };

  const runExport = async (kind) => {
    setExportMenu(false);
    setError(null);
    try {
      const out = await collect();
      if (kind === 'pdf') {
        setPrintData(out);
      } else {
        const cells = out.rows.map((r) => out.columns.map((c) => (c.id === 'key' ? r.key : exportCell(c.id, r.cells[c.id]))));
        const bytes = buildXlsx({
          columns: out.columns.map((c, i) => ({ label: c.label, width: exportWidth(c.id, c.label, cells.map((row) => row[i])) })),
          rows: cells,
          about: [gadget.title || 'Filter results', ...out.lines],
        });
        saveFile(bytes, `tickets-${out.stamp}.xlsx`, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      }
    } catch (e) {
      setError(`The export failed: ${e.message}`);
    }
    setExporting(null);
  };

  const toggleSort = (col) => {
    const next = sort?.column === col ? { column: col, dir: sort.dir === 'asc' ? 'desc' : 'asc' } : { column: col, dir: 'asc' };
    setSort(next);
    load(0, [null], next);
  };

  const columns = data?.columns ?? [];
  const rows = data?.rows ?? [];
  const from = page * gadget.pageSize + 1;
  const minutes = data?.refreshed ? Math.floor((Date.now() - new Date(data.refreshed)) / 60000) : null;

  // Shown right after the table's title (in the slot the page hands in), so it is found where the eye starts.
  const exportControl = (
        <span className="export">
          <button className="export-btn" onClick={() => setExportMenu(!exportMenu)} disabled={Boolean(exporting) || !rows.length} aria-expanded={exportMenu} title="Export all matching tickets">
            {exporting || 'Export ▾'}
          </button>
          {exportMenu && (
            <span className="export-menu" role="menu">
              <button role="menuitem" onClick={() => runExport('xlsx')}>
                Excel (.xlsx)
              </button>
              <button role="menuitem" onClick={() => runExport('pdf')}>
                PDF (print view)
              </button>
            </span>
          )}
        </span>
  );

  return (
    <>
      <div className="gadget-tools">
        {slot ? createPortal(exportControl, slot) : exportControl}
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
      <div className={`scroll ${gadget.tall ? 'tall' : ''}`} ref={scrollRef} tabIndex={0}>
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
          <span />
          <span className="pager">
            {(page > 0 || tokens[page + 1]) && (
              <button className="subtle" disabled={page === 0 || loading} onClick={() => load(page - 1)}>
                ‹ Previous
              </button>
            )}
            <span className="pager-count">
              <strong>{rows.length ? `${from}–${from + rows.length - 1}` : 0}</strong>
              {total !== null && total !== undefined ? ` of ${total.toLocaleString()}` : ''}
            </span>
            {(page > 0 || tokens[page + 1]) && (
              <button className="subtle" disabled={!tokens[page + 1] || loading} onClick={() => load(page + 1)}>
                Next ›
              </button>
            )}
          </span>
          <span className="refreshed">↻ Last refreshed {minutes ? `${minutes} minute${minutes === 1 ? '' : 's'} ago` : 'just now'}</span>
        </div>
      )}
      {printData && (
        <PrintView title={gadget.title || 'Filter results'} lines={printData.lines} columns={printData.columns} rows={printData.rows} icons={printData.icons} onClose={() => setPrintData(null)} />
      )}
    </>
  );
}
