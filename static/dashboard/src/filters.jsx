import { jqlPieces } from '../../../src/lib/jql-highlight.js';
import React, { useEffect, useRef, useState } from 'react';
import { call } from './api';
import { OrgPicker } from './editor';
import { applySuggestion, jqlContext, suggestionsFor } from '../../../src/lib/suggest.js';

// Saved filters, managed from the built-in "Quick search" dashboard.
// A filter stores only a name + JQL; it always runs with the viewer's own scope.

export const FILTER_GROUPS = [
  ['presets', 'Recommended'],
  ['published', 'From SG'],
  ['mine', 'My filters'],
  ['publishedByMe', 'Published by me'],
  ['shared', 'Shared by my organization'],
];

const valueOf = (kind, f) => `${kind}:${f.id}`;

export function findFilter(filters, value) {
  if (!filters || !value) return null;
  for (const [kind] of FILTER_GROUPS) {
    const f = (filters[kind] ?? []).find((x) => valueOf(kind, x) === value);
    if (f) return { ...f, kind };
  }
  return null;
}

/** Filters grouped for a <select>; values are "<kind>:<id>". */
export function FilterOptions({ filters }) {
  return FILTER_GROUPS.map(([kind, label]) =>
    filters?.[kind]?.length ? (
      <optgroup key={kind} label={label}>
        {filters[kind].map((f) => (
          <option key={valueOf(kind, f)} value={valueOf(kind, f)}>
            {f.name}
          </option>
        ))}
      </optgroup>
    ) : null,
  );
}

/**
 * The JQL field with suggestions under it (fields, operators, values, AND/OR, ORDER BY), similar to Jira's own
 * search. The suggestion data is loaded once per viewer when the field is first used; without it the field is
 * a plain text field. Up/Down choose, Enter or Tab take a suggestion, Escape closes the list; Enter without a
 * chosen suggestion runs the search.
 */
export function JqlInput({ value, onChange, onEnter, viewAs }) {
  const ref = useRef(null);
  // The field grows by whole rows when the query is longer than one line.
  const fit = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight + 2}px`; // + the two 1px borders
  };
  useEffect(() => {
    fit();
  }, [value]);
  useEffect(() => {
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);
  const [data, setData] = useState(null);
  const [cursor, setCursor] = useState(0);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const wanted = useRef(null); // the viewer the data was asked for
  const place = useRef(null); // cursor position to restore after a suggestion was taken

  useEffect(() => {
    setData(null);
    wanted.current = null;
  }, [viewAs]);

  const loadData = () => {
    const who = viewAs || '';
    if (wanted.current === who) return;
    wanted.current = who;
    call('jqlSuggestions', { viewAs: viewAs || undefined }).then((r) => wanted.current === who && !r.error && setData(r));
  };

  useEffect(() => {
    if (place.current === null || !ref.current) return;
    ref.current.setSelectionRange(place.current, place.current);
    place.current = null;
  });

  const context = open && data ? jqlContext(value, cursor) : null;
  const list = context ? suggestionsFor(context, data, value) : [];
  const sync = (el) => setCursor(el.selectionStart ?? el.value.length);

  const take = (s) => {
    const next = applySuggestion(value, context, s.insert);
    place.current = next.cursor;
    setCursor(next.cursor);
    setActive(-1);
    onChange(next.text);
    ref.current?.focus();
  };

  const onKeyDown = (e) => {
    if (list.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive((a) => (a + step + list.length + (a < 0 && step < 0 ? 1 : 0)) % list.length);
    } else if (list.length && active >= 0 && (e.key === 'Enter' || e.key === 'Tab')) {
      e.preventDefault();
      take(list[active]);
    } else if (list.length && e.key === 'Escape') {
      e.stopPropagation();
      setOpen(false);
    } else if (e.key === 'Enter') {
      e.preventDefault(); // Enter searches; it never adds a line
      setOpen(false);
      onEnter();
    }
  };

  return (
    <span className="jql-input">
      {/* The field's own text is transparent; this copy behind it carries the colours. */}
      <span className="jql-paint" aria-hidden="true">
        {jqlPieces(value).map((p, i) => (
          <span key={i} className={`q-${p.kind}`}>
            {p.text}
          </span>
        ))}
      </span>
      <textarea
        ref={ref}
        rows={1}
        aria-label="JQL"
        value={value}
        placeholder='e.g. status = "In Analysis" ORDER BY updated DESC'
        autoComplete="off"
        spellCheck={false}
        role="combobox"
        aria-expanded={list.length > 0}
        aria-autocomplete="list"
        onFocus={(e) => {
          loadData();
          sync(e.target);
          setOpen(true);
        }}
        onBlur={() => setOpen(false)}
        onChange={(e) => {
          // A query is one line of text; pasted line breaks become spaces. The field only wraps for display.
          onChange(e.target.value.replace(/[\r\n]+/g, ' '));
          sync(e.target);
          setOpen(true);
          setActive(-1);
        }}
        onKeyUp={(e) => ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key) && sync(e.target)}
        onClick={(e) => {
          sync(e.target);
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
      />
      {list.length > 0 && (
        <ul className="jql-suggestions" role="listbox">
          {list.map((s, i) => (
            <li
              key={s.label}
              role="option"
              aria-selected={i === active}
              className={i === active ? 'active' : ''}
              // mousedown, not click: the field must not lose focus first
              onMouseDown={(e) => {
                e.preventDefault();
                take(s);
              }}
            >
              {s.label}
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}

/**
 * Quick search bar: pick a saved filter or type JQL, run it, and save / update / delete filters.
 * `onRun(jql, gadgets)` runs the table below plus the filter's own chart gadgets.
 */
/**
 * The quick search as it was last run (chosen filter and query), kept in this browser so it is still there
 * when Reporting is opened again, e.g. after a visit to a request in the portal.
 */
export const quickSearchStore = {
  get() {
    try {
      const v = JSON.parse(localStorage.getItem('quick-search') ?? 'null');
      return { selected: typeof v?.selected === 'string' ? v.selected : '', jql: typeof v?.jql === 'string' ? v.jql.slice(0, 5000) : '' };
    } catch {
      return { selected: '', jql: '' };
    }
  },
  set(v) {
    try {
      if (v.selected || v.jql) localStorage.setItem('quick-search', JSON.stringify(v));
      else localStorage.removeItem('quick-search');
    } catch {
      // not remembered, the search itself still runs
    }
  },
};

export function FilterBar({ filters, isAuthor, orgNames, needOrgs, viewAs, onRun: runSearch, onFiltersChanged }) {
  const [selected, setSelected] = useState(() => quickSearchStore.get().selected);
  const [jql, setJql] = useState(() => quickSearchStore.get().jql);
  const [form, setForm] = useState(null); // { mode: 'new'|'edit', name, shareMode, targets }
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const current = findFilter(filters, selected);
  // Every search that runs is remembered, with the filter it belongs to.
  const onRun = (query, gadgets, filterValue = selected) => {
    quickSearchStore.set({ selected: filterValue, jql: query });
    runSearch(query, gadgets);
  };
  // The remembered search runs again once the saved filters are known (their charts belong to it). A
  // remembered filter that is gone, or not visible in this view, leaves just the query.
  const restored = useRef(false);
  useEffect(() => {
    if (restored.current || !filters) return;
    restored.current = true;
    if (!selected && !jql) return;
    if (selected && !current) setSelected('');
    runSearch(jql, current?.gadgets ?? []);
  }, [filters]);
  const canEdit = !viewAs && (current?.kind === 'mine' || current?.kind === 'publishedByMe');

  const pick = (value) => {
    setSelected(value);
    setForm(null);
    setMsg(null);
    setConfirmDelete(false);
    const f = findFilter(filters, value);
    const next = f ? f.jql : '';
    setJql(next);
    onRun(next, f?.gadgets ?? [], value);
  };

  const openForm = (mode) => {
    const editing = mode === 'edit' && current;
    const shareMode = editing ? (current.kind === 'publishedByMe' ? 'publish' : current.shared ? 'org' : 'private') : 'private';
    if (shareMode === 'publish') needOrgs();
    setForm({ mode, name: editing ? current.name : '', shareMode, targets: editing ? current.targets ?? [] : [] });
    setMsg(null);
  };

  const save = async () => {
    setBusy(true);
    setMsg(null);
    const res = await call('saveFilter', {
      id: form.mode === 'edit' ? current.id : undefined,
      name: form.name,
      jql,
      gadgets: form.mode === 'edit' ? current.gadgets ?? [] : [],
      shareMode: form.shareMode,
      targets: form.shareMode === 'publish' ? form.targets : undefined,
    });
    setBusy(false);
    if (res.error) return setMsg({ kind: 'error', text: res.error });
    const kind = res.filter.kind === 'pubMine' ? 'publishedByMe' : 'mine';
    await onFiltersChanged();
    setSelected(`${kind}:${res.filter.id}`);
    setForm(null);
    setMsg({ kind: 'success', text: form.mode === 'edit' ? 'Filter updated.' : `Saved filter “${res.filter.name}”.` });
    onRun(jql, res.filter.gadgets ?? [], `${kind}:${res.filter.id}`);
  };

  const remove = async () => {
    setBusy(true);
    const res = await call('deleteFilter', { id: current.id });
    setBusy(false);
    setConfirmDelete(false);
    if (res.error) return setMsg({ kind: 'error', text: res.error });
    await onFiltersChanged();
    setSelected('');
    setJql('');
    onRun('', [], '');
    setMsg({ kind: 'success', text: 'Filter deleted.' });
  };

  return (
    <div className="filterbar">
      <div className="toolbar">
        <select className="filter-pick" aria-label="Saved filter" value={selected} onChange={(e) => pick(e.target.value)}>
          <option value="">All tickets I can see</option>
          <FilterOptions filters={filters} />
        </select>
        <div className="searchbar">
          <span className="jql-badge">JQL</span>
          <JqlInput value={jql} onChange={setJql} onEnter={() => onRun(jql, current?.gadgets ?? [])} viewAs={viewAs} />
          <button className="subtle icon search-go" onClick={() => onRun(jql, current?.gadgets ?? [])} title="Search" aria-label="Search">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" />
              <path d="M10.500 10.500 14 14" />
            </svg>
          </button>
        </div>
        {(jql || selected) && (
          <button className="subtle" onClick={() => pick('')}>
            Clear filters
          </button>
        )}
        {!viewAs && (
          <button className="subtle linkish" onClick={() => openForm('new')}>
            Save filter
          </button>
        )}
        {canEdit && (
          <button className="subtle linkish" onClick={() => openForm('edit')}>
            Update filter
          </button>
        )}
        {canEdit &&
          (confirmDelete ? (
            <>
              <button className="danger" onClick={remove} disabled={busy}>
                Really delete
              </button>
              <button className="subtle" onClick={() => setConfirmDelete(false)}>
                Keep
              </button>
            </>
          ) : (
            <button className="subtle danger-text" onClick={() => setConfirmDelete(true)}>
              Delete filter
            </button>
          ))}
      </div>
      {current && !canEdit && (
        <p className="hint">
          {current.kind === 'presets' && 'Recommended by your administrator.'}
          {current.kind === 'published' && `Published by ${current.publisher || 'SG'}${current.ownerName ? ` (${current.ownerName})` : ''}.`}
          {current.kind === 'shared' && `Shared by ${current.ownerName || 'a colleague'}.`} Use “Save filter” to keep your own copy.
        </p>
      )}
      {form && (
        <div className="editor inline-form">
          <div className="grid2">
            <label>
              Filter name
              <input value={form.name} maxLength={80} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </label>
            <label>
              Who can use it
              <select
                value={form.shareMode}
                onChange={(e) => {
                  if (e.target.value === 'publish') needOrgs();
                  setForm({ ...form, shareMode: e.target.value });
                }}
              >
                <option value="private">Only me</option>
                <option value="org">Everyone in my organization</option>
                {isAuthor && <option value="publish">Publish to other organizations</option>}
              </select>
            </label>
          </div>
          {form.shareMode === 'publish' && (
            <div>
              <div className="label">Publish to</div>
              <OrgPicker orgNames={orgNames} value={form.targets} onChange={(targets) => setForm({ ...form, targets })} emptyLabel="Choose at least one organization." />
            </div>
          )}
          <p className="hint">Saves the JQL above. Everyone who uses the filter sees only the tickets they are allowed to see.</p>
          <div className="row">
            <button className="primary" onClick={save} disabled={busy}>
              {form.mode === 'edit' ? 'Update filter' : 'Save filter'}
            </button>
            <button className="subtle" onClick={() => setForm(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      {msg && <div className={`msg ${msg.kind === 'error' ? 'error' : 'info'}`}>{msg.text}</div>}
    </div>
  );
}
