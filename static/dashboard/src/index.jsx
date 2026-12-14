import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Modal, view } from '@forge/bridge';
import { call, typeLabel } from './api';
import { Chart } from './charts';
import { DetailView } from './detail';
import { ColumnsEditor, DashboardEditor, DEFAULT_COLUMNS } from './editor';
import { TableGadget } from './table';
import { FilterBar, quickSearchStore } from './filters';
import { LinkedRequestsPanel } from './panel';
import { CustomerLinkPanel } from './customer-link';

// Custom UI "Reporting" (portal user menu, opened as a fullscreen modal). The same resource is also the
// "Linked Requests" panel on a portal request (panel.jsx) and the ticket view that panel opens (TicketOnly).
// Everything is a dashboard: "Quick search" is a built-in one-table dashboard with saved filters.
// Dashboards hold gadgets with their own JQL copies; every gadget runs with the viewer's own scope
// on the server (tableData / chartData / issueDetail), so a shared dashboard never shows more than
// the viewer may see.

const QUICK = 'quick';
const MAX_QUICK_COLUMNS = 20; // same limit as a dashboard table

/** The reader's own column choice for the quick search, kept in this browser. */
const quickColumnsStore = {
  get() {
    try {
      const v = JSON.parse(localStorage.getItem('quick-columns') ?? 'null');
      return Array.isArray(v) && v.every((c) => typeof c === 'string') ? v : null;
    } catch {
      return null;
    }
  },
  set(v) {
    try {
      if (v) localStorage.setItem('quick-columns', JSON.stringify(v));
      else localStorage.removeItem('quick-columns');
    } catch {
      // storage may be blocked in the iframe; the choice then lasts for this visit
    }
  },
};
/** The organization last viewed as (authors only), kept in this browser. */
const viewAsStore = {
  get: () => {
    try {
      return localStorage.getItem('view-as') || '';
    } catch {
      return '';
    }
  },
  set: (v) => {
    try {
      if (v) localStorage.setItem('view-as', v);
      else localStorage.removeItem('view-as');
    } catch {
      /* private mode */
    }
  },
};
const remember = {
  get: () => {
    try {
      return localStorage.getItem('dashboard') || QUICK;
    } catch {
      return QUICK;
    }
  },
  set: (v) => {
    try {
      localStorage.setItem('dashboard', v);
    } catch {
      /* private mode */
    }
  },
};

function ChartGadget({ gadget, viewAs, reloadKey }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const load = async () => {
    setLoading(true);
    setError(null);
    const r = await call('chartData', { jql: gadget.jql, gadgets: [gadget], viewAs: viewAs || undefined });
    setLoading(false);
    if (r.error) return setError(r.error);
    setData(r);
  };
  useEffect(() => {
    load();
  }, [JSON.stringify(gadget), viewAs, reloadKey]);
  const g = data?.gadgets?.[0];
  return (
    <>
      <div className="gadget-tools">
        <button className="subtle" onClick={load} disabled={loading}>
          {loading ? 'Loading…' : 'Refresh ↻'}
        </button>
      </div>
      <div className="chart-body">
        {error && <div className="msg error">{error}</div>}
        {data?.info && <div className="msg info">{data.info}</div>}
        {g && (
          <>
            <div className="chart-sub">{g.title}</div>
            <Chart data={g} />
            {g.note && <p className="hint">{g.note}</p>}
            <p className="hint">
              {data.capped
                ? `Based on the first ${data.counted.toLocaleString()} of about ${data.total.toLocaleString()} tickets.`
                : `Based on ${data.counted.toLocaleString()} ticket${data.counted === 1 ? '' : 's'}.`}
            </p>
          </>
        )}
        {!g && !error && !data?.info && <p className="hint">Loading…</p>}
      </div>
    </>
  );
}

function Gadget({ gadget, viewAs, onDetail, reloadKey }) {
  const title = gadget.title || (gadget.type === 'table' ? 'Filter results' : typeLabel(gadget.type));
  const [slot, setSlot] = useState(null); // where the table puts its Export button, next to the title
  return (
    // Tables always take the full row; charts marked "side by side" share a row (up to three, see styles.css).
    <section className={`gadget ${gadget.type !== 'table' && gadget.width === 'half' ? 'half' : 'full'}`}>
      <div className="gadget-head">
        <h2>{gadget.type === 'table' ? `Filter Results: ${title}` : title}</h2>
        {gadget.type === 'table' && <span className="head-slot" ref={setSlot} />}
      </div>
      {gadget.type === 'table' ? (
        <TableGadget gadget={gadget} viewAs={viewAs} onDetail={onDetail} reloadKey={reloadKey} slot={slot} />
      ) : (
        <ChartGadget gadget={gadget} viewAs={viewAs} reloadKey={reloadKey} />
      )}
    </section>
  );
}

const GROUPS = [
  ['presets', 'Recommended'],
  ['published', 'From SG'],
  ['mine', 'My dashboards'],
  ['publishedByMe', 'Published by me'],
  ['shared', 'Shared by my organization'],
];

const allDashboards = (lists) => GROUPS.flatMap(([k]) => lists?.[k] ?? []);

function Reporting() {
  const [context, setContext] = useState(null);
  const [lists, setLists] = useState(null);
  const [filters, setFilters] = useState(null);
  const [orgNames, setOrgNames] = useState(null);
  const [viewAs, setViewAs] = useState('');
  const [selected, setSelected] = useState(remember.get());
  const [editing, setEditing] = useState(null); // { dashboard | null }
  const [detailKey, setDetailKey] = useState(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [error, setError] = useState(null);
  // Starts with the remembered query, so the table doesn't first load all tickets (FilterBar adds the charts).
  const [quick, setQuick] = useState(() => ({ jql: quickSearchStore.get().jql, gadgets: [] }));
  const [quickColumns, setQuickColumns] = useState(quickColumnsStore.get());
  const [pickingColumns, setPickingColumns] = useState(false);

  useEffect(() => {
    call('dashboardContext').then((r) => (r.error ? setError(r.error) : setContext(r)));
  }, []);

  const loadLists = useCallback(
    async (as = viewAs) => {
      const [d, f] = await Promise.all([
        call('listDashboards', { viewAs: as || undefined }),
        call('listFilters', { viewAs: as || undefined }),
      ]);
      if (d.error) setError(d.error);
      else setLists(d);
      if (!f.error) setFilters(f);
      return d;
    },
    [viewAs],
  );
  const loadFilters = async () => {
    const f = await call('listFilters', { viewAs: viewAs || undefined });
    if (!f.error) setFilters(f);
  };

  useEffect(() => {
    loadLists(viewAs);
  }, [viewAs]);

  const needOrgs = () => {
    if (orgNames === null && (context?.isAuthor || context?.isAdmin)) {
      setOrgNames(undefined);
      call(context.isAuthor ? 'listAuthorOrganizations' : 'listOrganizationsForAdmin').then((r) => setOrgNames(r.orgNames ?? []));
    }
  };
  useEffect(() => {
    if (context?.isAuthor) needOrgs();
  }, [context]);
  // The organization viewed last time is taken up again once it is known that the reader may still view it.
  const viewAsRestored = useRef(false);
  useEffect(() => {
    if (viewAsRestored.current || !context?.isAuthor || !Array.isArray(orgNames)) return;
    viewAsRestored.current = true;
    const kept = viewAsStore.get();
    if (kept && orgNames.includes(kept)) setViewAs(kept);
    else if (kept) viewAsStore.set('');
  }, [context, orgNames]);
  const chooseViewAs = (org) => {
    setViewAs(org);
    viewAsStore.set(org);
  };

  const choose = (id) => {
    setSelected(id);
    remember.set(id);
  };

  const current = selected === QUICK ? null : allDashboards(lists).find((d) => d.id === selected);
  // A remembered dashboard that is gone (deleted, or not visible in view-as) falls back to quick search.
  useEffect(() => {
    if (lists && selected !== QUICK && !current) setSelected(QUICK);
  }, [lists, selected, current]);

  const onDetail = (key) => {
    setDetailKey(key);
    window.scrollTo?.(0, 0);
  };

  if (error && !context) return <div className="msg error">{error}</div>;
  if (!context) return <p className="hint">Loading…</p>;

  if (editing) {
    return (
      <DashboardEditor
        dashboard={editing.dashboard}
        context={context}
        filters={filters}
        orgNames={orgNames}
        needOrgs={needOrgs}
        viewAs={viewAs}
        onCancel={() => setEditing(null)}
        onSaved={async (d) => {
          setEditing(null);
          await loadLists();
          choose(d.id);
          setReloadKey((n) => n + 1);
        }}
        onDeleted={async () => {
          setEditing(null);
          await loadLists();
          choose(QUICK);
        }}
      />
    );
  }

  // Columns that are no longer offered (a field the admin withdrew) are dropped from the stored choice.
  const offered = context.columns ?? [];
  const chosen = (quickColumns ?? []).filter((id) => offered.some((c) => c.id === id)).slice(0, MAX_QUICK_COLUMNS);
  const shownColumns = chosen.length ? chosen : DEFAULT_COLUMNS;
  const changeColumns = (next) => {
    const value = next && next.length ? next.slice(0, MAX_QUICK_COLUMNS) : null;
    setQuickColumns(value);
    quickColumnsStore.set(value);
  };
  const quickGadget = {
    id: 'quick',
    type: 'table',
    title: quick.jql ? 'Search' : 'All tickets I can see',
    jql: quick.jql,
    width: 'full',
    columns: shownColumns,
    pageSize: 50,
    tall: true, // the quick search uses the height of the window
    sort: null,
  };

  return (
    <div>
      {/* The dashboard stays mounted (hidden) while a ticket is open, so Back returns to the same page and sort. */}
      {detailKey && <DetailView ticketKey={detailKey} viewAs={viewAs} onClose={() => setDetailKey(null)} onDetail={onDetail} />}
      <div hidden={!!detailKey}>
        <div className="toolbar">
          {context.isAuthor && (
            <label>
              View as organization
              <select value={viewAs} onChange={(e) => chooseViewAs(e.target.value)}>
                <option value="">My own access</option>
                {(orgNames ?? []).map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="grow">
            Dashboard
            <select value={current ? current.id : QUICK} onChange={(e) => choose(e.target.value)}>
              <option value={QUICK}>Quick search</option>
              {GROUPS.map(([k, label]) =>
                lists?.[k]?.length ? (
                  <optgroup key={k} label={label}>
                    {lists[k].map((d) => (
                      <option key={`${k}-${d.id}`} value={d.id}>
                        {d.name}
                      </option>
                    ))}
                  </optgroup>
                ) : null,
              )}
            </select>
          </label>
          {current?.canEdit && !viewAs && <button onClick={() => setEditing({ dashboard: current })}>Edit</button>}
          {current && !viewAs && (
            <button
              onClick={() =>
                setEditing({ dashboard: { ...current, id: undefined, kind: 'mine', shared: false, name: `${current.name} (copy)`.slice(0, 80) } })
              }
            >
              Copy
            </button>
          )}
          {!viewAs && (
            <button className="primary" onClick={() => setEditing({ dashboard: null })}>
              New dashboard
            </button>
          )}
          <button className="subtle" onClick={() => setReloadKey((n) => n + 1)} title="Refresh all gadgets">
            Refresh all ↻
          </button>
        </div>
        {viewAs && (
          <div className="msg info">
            Viewing exactly what members of “{viewAs}” can see. Editing is off while viewing as another organization.
          </div>
        )}
        {error && <div className="msg error">{error}</div>}

        {!current && (
          <FilterBar
            key={viewAs}
            filters={filters}
            isAuthor={context.isAuthor}
            orgNames={orgNames}
            needOrgs={needOrgs}
            viewAs={viewAs}
            onRun={(jql, gadgets) => setQuick({ jql, gadgets })}
            onFiltersChanged={loadFilters}
          />
        )}

        {current && (
          <p className="hint dash-meta">
            {current.kind === 'published' && `Published by ${current.publisher || 'SG'}${current.ownerName ? ` (${current.ownerName})` : ''} · `}
            {current.kind === 'shared' && `Shared by ${current.ownerName || 'a colleague'} · `}
            {current.kind === 'pubMine' && `Published to ${current.targets.join(', ')} · `}
            {current.kind === 'preset' && `Recommended${current.orgs?.length ? ` for ${current.orgs.join(', ')}` : ''} · `}
            Every gadget shows only tickets you are allowed to see.
          </p>
        )}

        <div className="dashboard">
          {current ? (
            current.gadgets.length ? (
              current.gadgets.map((g) => <Gadget key={g.id} gadget={g} viewAs={viewAs} onDetail={onDetail} reloadKey={reloadKey} />)
            ) : (
              <p className="hint">This dashboard has no gadgets yet.</p>
            )
          ) : (
            <>
              <div className="quick-columns">
                <button className="subtle" onClick={() => setPickingColumns(!pickingColumns)} aria-expanded={pickingColumns}>
                  Columns ({shownColumns.length}) {pickingColumns ? '▴' : '▾'}
                </button>
                {pickingColumns && (
                  <div className="quick-columns-box">
                    <ColumnsEditor
                      columns={shownColumns}
                      available={shownColumns.length >= MAX_QUICK_COLUMNS ? offered.filter((c) => shownColumns.includes(c.id)) : offered}
                      onChange={changeColumns}
                    />
                    <div className="row">
                      <span className="hint">Your choice is kept in this browser. At most {MAX_QUICK_COLUMNS} columns.</span>
                      <button className="subtle" disabled={!quickColumns} onClick={() => changeColumns(null)}>
                        Reset to default
                      </button>
                      <button onClick={() => setPickingColumns(false)}>Done</button>
                    </div>
                  </div>
                )}
              </div>
              <Gadget gadget={quickGadget} viewAs={viewAs} onDetail={onDetail} reloadKey={reloadKey} />
              {/* A saved filter's own charts (e.g. admin presets), run on the same JQL. */}
              {quick.gadgets.map((g, i) => (
                <Gadget key={`qg${i}`} gadget={{ ...g, id: `qg${i}`, jql: quick.jql, width: 'half' }} viewAs={viewAs} onDetail={onDetail} reloadKey={reloadKey} />
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

/** Portal user menu → "Reporting" modal. */
// The user menu item's modal can be at most xlarge (about 950px), so it only launches Reporting in a
// fullscreen modal (@forge/bridge Modal, same resource) and closes itself when that one is closed.
// Inside the fullscreen modal, extension.modal.fullscreen is set. A modal keeps the module type of
// whatever opened it, so that flag (not extension.type) decides what to render.
function Launcher() {
  const [error, setError] = useState(null);
  const open = () => {
    setError(null);
    try {
      new Modal({
        resource: 'dashboard-ui',
        size: 'fullscreen',
        title: 'Reporting',
        context: { fullscreen: true },
        onClose: () => view.close().catch(() => {}),
      }).open();
    } catch (e) {
      setError('Reporting could not be opened in full screen.');
    }
  };
  useEffect(open, []);
  return (
    <div className="launcher">
      {error ? <div className="msg error">{error}</div> : <p className="hint">Opening Reporting in full screen…</p>}
      <button className="primary" onClick={open}>
        Open Reporting
      </button>
    </div>
  );
}

/** One ticket in the read-only view, opened from the Linked Requests panel as a fullscreen modal. */
function TicketOnly({ ticketKey, fromLink = false }) {
  const [key, setKey] = useState(ticketKey);
  // Back returns from a linked ticket to the one that was opened, and from there closes the modal.
  const back = () => (key !== ticketKey ? setKey(ticketKey) : view.close().catch(() => {}));
  return <DetailView ticketKey={key} viewAs="" onClose={back} onDetail={setKey} closeLabel={fromLink ? '✕ Close' : undefined} />;
}

const PANEL_MODULE_KEY = 'linked-requests-panel';
const LINK_MODULE_KEY = 'ticket-link-opener';
const CUSTOMER_LINK_MODULE_KEY = 'customer-link';

/** The ticket key in a page address like …/servicedesk/customer/portals?ticket=SLV-123, or null. */
export function ticketFromAddress(address) {
  try {
    const key = new URL(String(address)).searchParams.get('ticket') ?? '';
    return /^[A-Z][A-Z0-9_]*-\d+$/.test(key) ? key : null;
  } catch {
    return null;
  }
}

/**
 * The app's footer on the help centre's start page. It shows nothing; when the page address names a ticket
 * (a shared link), it opens that ticket's read-only view in full screen.
 */
function LinkOpener({ address }) {
  useEffect(() => {
    const key = ticketFromAddress(address);
    if (!key) return;
    try {
      new Modal({ resource: 'dashboard-ui', size: 'fullscreen', title: key, context: { ticket: key, link: true } }).open().catch(() => {});
    } catch {
      // the ticket simply doesn't open
    }
  }, [address]);
  return null;
}

function App() {
  const [ctx, setCtx] = useState(null);
  useEffect(() => {
    view.theme?.enable?.().catch(() => {});
    view.getContext().then(setCtx, () => setCtx({}));
  }, []);
  if (!ctx) return null;
  // A modal keeps the module of whatever opened it, so what the modal was opened for is checked first.
  const ext = ctx.extension ?? {};
  if (ext.modal?.ticket) return <TicketOnly ticketKey={String(ext.modal.ticket)} fromLink={Boolean(ext.modal.link)} />;
  if (ext.modal?.fullscreen) return <Reporting />;
  if (ctx.moduleKey === CUSTOMER_LINK_MODULE_KEY || String(ext.type ?? '').endsWith('issueContext')) {
    return <CustomerLinkPanel issueKey={ext.issue?.key} siteUrl={ctx.siteUrl} />;
  }
  if (ctx.moduleKey === LINK_MODULE_KEY || String(ext.type ?? '').endsWith('portalFooter')) return <LinkOpener address={ext.location} />;
  if (ctx.moduleKey === PANEL_MODULE_KEY || String(ext.type ?? '').endsWith('portalRequestDetailPanel')) {
    return <LinkedRequestsPanel requestKey={ext.request?.key} />;
  }
  return <Launcher />;
}

createRoot(document.getElementById('root')).render(<App />);
