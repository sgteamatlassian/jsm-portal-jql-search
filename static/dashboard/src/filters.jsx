import React, { useState } from 'react';
import { call } from './api';
import { OrgPicker } from './editor';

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
 * Quick search bar: pick a saved filter or type JQL, run it, and save / update / delete filters.
 * `onRun(jql, gadgets)` runs the table below plus the filter's own chart gadgets.
 */
export function FilterBar({ filters, isAuthor, orgNames, needOrgs, viewAs, onRun, onFiltersChanged }) {
  const [selected, setSelected] = useState('');
  const [jql, setJql] = useState('');
  const [form, setForm] = useState(null); // { mode: 'new'|'edit', name, shareMode, targets }
  const [msg, setMsg] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const current = findFilter(filters, selected);
  const canEdit = !viewAs && (current?.kind === 'mine' || current?.kind === 'publishedByMe');

  const pick = (value) => {
    setSelected(value);
    setForm(null);
    setMsg(null);
    setConfirmDelete(false);
    const f = findFilter(filters, value);
    const next = f ? f.jql : '';
    setJql(next);
    onRun(next, f?.gadgets ?? []);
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
    onRun(jql, res.filter.gadgets ?? []);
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
    onRun('', []);
    setMsg({ kind: 'success', text: 'Filter deleted.' });
  };

  return (
    <div className="filterbar">
      <div className="toolbar">
        <label>
          Saved filter
          <select value={selected} onChange={(e) => pick(e.target.value)}>
            <option value="">All tickets I can see</option>
            <FilterOptions filters={filters} />
          </select>
        </label>
        <label className="grow">
          JQL
          <input
            value={jql}
            placeholder='e.g. status = "In Analysis" ORDER BY updated DESC'
            onChange={(e) => setJql(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && onRun(jql, current?.gadgets ?? [])}
          />
        </label>
        <button className="primary" onClick={() => onRun(jql, current?.gadgets ?? [])}>
          Search
        </button>
        {!viewAs && <button onClick={() => openForm('new')}>Save as filter</button>}
        {canEdit && <button onClick={() => openForm('edit')}>Update filter</button>}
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
          {current.kind === 'shared' && `Shared by ${current.ownerName || 'a colleague'}.`} Use “Save as filter” to keep your own copy.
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
