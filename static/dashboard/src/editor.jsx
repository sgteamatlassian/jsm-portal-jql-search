import React, { useEffect, useState } from 'react';
import { call, GADGET_TYPES, newId, typeLabel } from './api';

const PERIODS = [
  { value: 'day', label: 'Per day' },
  { value: 'week', label: 'Per week' },
  { value: 'month', label: 'Per month' },
];
const MAX_GADGETS = 12;
const MAX_CONDITIONS = 3;

export const DEFAULT_COLUMNS = [
  'type', 'key', 'summary', 'priority', 'status', 'created', 'updated', 'assignee', 'fixVersions', 'components', 'links', 'labels',
];

const blankGadget = (type = 'table') =>
  type === 'table'
    ? { id: newId(), type, title: '', jql: '', width: 'full', columns: DEFAULT_COLUMNS, pageSize: 10, sort: { column: 'updated', dir: 'desc' } }
    : { id: newId(), type, title: '', jql: '', width: 'half', field: type === 'timeline' ? undefined : 'status', period: 'week' };

function filterGroups(f) {
  if (!f) return [];
  return [
    ['Recommended', f.presets],
    ['From SG', f.published],
    ['My filters', f.mine],
    ['Published by me', f.publishedByMe],
    ['Shared by my organization', f.shared],
  ].filter(([, items]) => items?.length);
}

/** Searchable checkbox list of organizations. */
export function OrgPicker({ orgNames, value, onChange, emptyLabel }) {
  const [q, setQ] = useState('');
  if (!orgNames) return <p className="hint">Loading organizations…</p>;
  const shown = orgNames.filter((o) => o.toLowerCase().includes(q.toLowerCase())).slice(0, 200);
  const toggle = (o) => onChange(value.includes(o) ? value.filter((x) => x !== o) : [...value, o]);
  return (
    <div className="orgpicker">
      <div className="chips">
        {value.length ? (
          value.map((o) => (
            <button key={o} className="chip" onClick={() => toggle(o)} title="Remove">
              {o} ✕
            </button>
          ))
        ) : (
          <span className="hint">{emptyLabel}</span>
        )}
      </div>
      <input placeholder="Search organizations…" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="checklist">
        {shown.map((o) => (
          <label key={o}>
            <input type="checkbox" checked={value.includes(o)} onChange={() => toggle(o)} /> {o}
          </label>
        ))}
      </div>
    </div>
  );
}

function ColumnsEditor({ columns, available, onChange }) {
  const label = (id) => available.find((c) => c.id === id)?.label ?? id;
  const rest = available.filter((c) => !columns.includes(c.id));
  const move = (i, d) => {
    const next = [...columns];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    onChange(next);
  };
  return (
    <div className="columns-editor">
      <ol>
        {columns.map((c, i) => (
          <li key={c}>
            <span>{label(c) === 'T' ? 'Type (icon)' : label(c) === 'P' ? 'Priority' : label(c)}</span>
            <span>
              <button className="subtle icon" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up">
                ↑
              </button>
              <button className="subtle icon" disabled={i === columns.length - 1} onClick={() => move(i, 1)} aria-label="Move down">
                ↓
              </button>
              <button className="subtle icon" disabled={columns.length === 1} onClick={() => onChange(columns.filter((x) => x !== c))} aria-label="Remove">
                ✕
              </button>
            </span>
          </li>
        ))}
      </ol>
      {rest.length > 0 && (
        <select value="" onChange={(e) => e.target.value && onChange([...columns, e.target.value])}>
          <option value="">+ Add column…</option>
          {rest.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label === 'T' ? 'Type (icon)' : c.label === 'P' ? 'Priority' : c.label}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

function ConditionsEditor({ gadget, fields, viewAs, onChange }) {
  const conditions = gadget.conditions ?? [];
  const [values, setValues] = useState({}); // field -> [{value,count}] | 'loading'
  const fieldLabel = (id) => fields.find((f) => f.id === id)?.label ?? id;
  const set = (i, patch) => onChange(conditions.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const loadValues = async (field) => {
    setValues((v) => ({ ...v, [field]: 'loading' }));
    const r = await call('chartFieldValues', { jql: gadget.jql, field, viewAs: viewAs || undefined });
    setValues((v) => ({ ...v, [field]: r.values ?? [] }));
  };
  return (
    <div className="conditions">
      {conditions.map((c, i) => {
        const opts = values[c.field];
        const known = Array.isArray(opts) ? opts.map((o) => o.value) : [];
        const all = [...new Set([...c.values, ...known])];
        return (
          <div className="condition" key={i}>
            <div className="row">
              <select value={c.field} onChange={(e) => set(i, { field: e.target.value, values: [] })}>
                {fields.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.label}
                  </option>
                ))}
              </select>
              <select value={c.op} onChange={(e) => set(i, { op: e.target.value })}>
                <option value="notIn">is not</option>
                <option value="in">is</option>
              </select>
              <button className="subtle" onClick={() => loadValues(c.field)} disabled={opts === 'loading'}>
                {opts === 'loading' ? 'Loading…' : Array.isArray(opts) ? 'Reload values' : 'Load values'}
              </button>
              <button className="subtle icon" onClick={() => onChange(conditions.filter((_, j) => j !== i))} aria-label="Remove condition">
                ✕
              </button>
            </div>
            <div className="checklist inline">
              {all.map((v) => (
                <label key={v}>
                  <input
                    type="checkbox"
                    checked={c.values.includes(v)}
                    onChange={() => set(i, { values: c.values.includes(v) ? c.values.filter((x) => x !== v) : [...c.values, v] })}
                  />{' '}
                  {v}
                  {Array.isArray(opts) && <span className="hint"> ({opts.find((o) => o.value === v)?.count ?? 0})</span>}
                </label>
              ))}
              {!all.length && <span className="hint">Load the values of {fieldLabel(c.field)} to choose.</span>}
            </div>
          </div>
        );
      })}
      {conditions.length < MAX_CONDITIONS && fields.length > 0 && (
        <div className="row">
          <button className="subtle" onClick={() => onChange([...conditions, { field: 'status', op: 'notIn', values: [] }])}>
            + Add condition
          </button>
          <button
            className="subtle"
            onClick={() => onChange([...conditions, { field: 'statusCategory', op: 'notIn', values: ['Done'] }])}
            disabled={!fields.some((f) => f.id === 'statusCategory')}
          >
            + Exclude done tickets
          </button>
        </div>
      )}
    </div>
  );
}

function GadgetEditor({ gadget, index, count, context, filters, viewAs, onChange, onMove, onRemove }) {
  const set = (patch) => onChange({ ...gadget, ...patch });
  const [from, setFrom] = useState('');
  const fields = context.chartFields;
  const sortable = context.columns.filter((c) => c.sortable);
  const copyFrom = (value) => {
    setFrom(value);
    for (const [, items] of filterGroups(filters)) {
      const f = items.find((x) => `${x.id}` === value);
      if (f) return set({ jql: f.jql, title: gadget.title || f.name });
    }
  };
  return (
    <fieldset className="gadget-editor">
      <legend>
        Gadget {index + 1}: {gadget.title || typeLabel(gadget.type)}
      </legend>
      <div className="row end">
        <button className="subtle icon" disabled={index === 0} onClick={() => onMove(-1)} aria-label="Move up">
          ↑
        </button>
        <button className="subtle icon" disabled={index === count - 1} onClick={() => onMove(1)} aria-label="Move down">
          ↓
        </button>
        <button className="subtle" onClick={onRemove}>
          Remove
        </button>
      </div>
      <div className="grid2">
        <label>
          Type
          <select value={gadget.type} onChange={(e) => onChange({ ...blankGadget(e.target.value), id: gadget.id, title: gadget.title, jql: gadget.jql })}>
            {GADGET_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Width
          {gadget.type === 'table' ? (
            <select value="full" disabled>
              <option value="full">Full width (always for tables)</option>
            </select>
          ) : (
            <select value={gadget.width} onChange={(e) => set({ width: e.target.value })}>
              <option value="full">Full width</option>
              <option value="half">Side by side (up to three per row)</option>
            </select>
          )}
        </label>
        <label>
          Title
          <input value={gadget.title} maxLength={80} placeholder="e.g. STL-ER-Backlog-Analysis" onChange={(e) => set({ title: e.target.value })} />
        </label>
        <label>
          Copy JQL from a saved filter
          <select value={from} onChange={(e) => copyFrom(e.target.value)}>
            <option value="">Choose a filter…</option>
            {filterGroups(filters).map(([group, items]) => (
              <optgroup key={group} label={group}>
                {items.map((f) => (
                  <option key={`${group}-${f.id}`} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
      </div>
      <label>
        JQL (a copy: later changes to the filter don't change this gadget; empty = all tickets you can see)
        <textarea rows={2} value={gadget.jql} onChange={(e) => set({ jql: e.target.value })} />
      </label>

      {gadget.type === 'table' ? (
        <div className="grid2">
          <div>
            <div className="label">Columns</div>
            <ColumnsEditor columns={gadget.columns} available={context.columns} onChange={(columns) => set({ columns })} />
          </div>
          <div>
            <label>
              Rows per page
              <select value={gadget.pageSize} onChange={(e) => set({ pageSize: Number(e.target.value) })}>
                {[10, 20, 50].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Sorted by
              <select
                value={gadget.sort?.column ?? ''}
                onChange={(e) => set({ sort: e.target.value ? { column: e.target.value, dir: gadget.sort?.dir ?? 'desc' } : null })}
              >
                <option value="">JQL order</option>
                {sortable.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label === 'T' ? 'Type' : c.label === 'P' ? 'Priority' : c.label}
                  </option>
                ))}
              </select>
            </label>
            {gadget.sort?.column && (
              <label>
                Direction
                <select value={gadget.sort.dir} onChange={(e) => set({ sort: { ...gadget.sort, dir: e.target.value } })}>
                  <option value="desc">Descending</option>
                  <option value="asc">Ascending</option>
                </select>
              </label>
            )}
          </div>
        </div>
      ) : (
        <>
          <div className="grid2">
            {gadget.type === 'timeline' ? (
              <label>
                Period
                <select value={gadget.period ?? 'week'} onChange={(e) => set({ period: e.target.value })}>
                  {PERIODS.map((p) => (
                    <option key={p.value} value={p.value}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <label>
                Group by
                <select value={gadget.field ?? ''} onChange={(e) => set({ field: e.target.value })}>
                  {fields.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {gadget.type === 'stacked' && (
              <label>
                Split by
                <select value={gadget.field2 ?? ''} onChange={(e) => set({ field2: e.target.value })}>
                  <option value="">Choose…</option>
                  {fields
                    .filter((f) => f.id !== gadget.field)
                    .map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.label}
                      </option>
                    ))}
                </select>
              </label>
            )}
          </div>
          <div className="label">Conditions (only count tickets where…)</div>
          <ConditionsEditor gadget={gadget} fields={fields} viewAs={viewAs} onChange={(conditions) => set({ conditions })} />
        </>
      )}
    </fieldset>
  );
}

const modeOf = (d) =>
  d?.kind === 'pubMine' || d?.kind === 'published' ? 'publish' : d?.kind === 'preset' ? 'preset' : d?.shared ? 'org' : 'private';

/** Create / edit a dashboard. `dashboard` null = new. */
export function DashboardEditor({ dashboard, context, filters, orgNames, needOrgs, viewAs, onSaved, onCancel, onDeleted }) {
  const [name, setName] = useState(dashboard?.name ?? '');
  const [gadgets, setGadgets] = useState(dashboard?.gadgets?.length ? dashboard.gadgets : [blankGadget('table')]);
  const [mode, setMode] = useState(modeOf(dashboard));
  const [targets, setTargets] = useState(dashboard?.targets ?? []);
  const [presetOrgs, setPresetOrgs] = useState(dashboard?.orgs ?? []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const isNew = !dashboard?.id;

  useEffect(() => {
    if (mode === 'publish' || mode === 'preset') needOrgs();
  }, [mode]);

  const update = (i, g) => setGadgets((list) => list.map((x, j) => (j === i ? g : x)));
  const move = (i, d) =>
    setGadgets((list) => {
      const next = [...list];
      [next[i], next[i + d]] = [next[i + d], next[i]];
      return next;
    });

  const save = async (asCopy) => {
    setBusy(true);
    setError(null);
    const res = await call('saveDashboard', {
      id: asCopy ? undefined : dashboard?.id,
      name,
      gadgets,
      shareMode: mode,
      targets: mode === 'publish' ? targets : undefined,
      orgs: mode === 'preset' ? presetOrgs : undefined,
    });
    setBusy(false);
    if (res.error) return setError(res.error);
    onSaved(res.dashboard);
  };

  const remove = async () => {
    setBusy(true);
    const res = await call('deleteDashboard', { id: dashboard.id });
    setBusy(false);
    if (res.error) return setError(res.error);
    onDeleted();
  };

  const modes = [
    { value: 'private', label: 'Only me' },
    { value: 'org', label: 'Everyone in my organization' },
    ...(context.isAuthor ? [{ value: 'publish', label: 'Publish to other organizations' }] : []),
    ...(context.isAdmin ? [{ value: 'preset', label: 'Recommended (Jira admins)' }] : []),
  ];

  return (
    <div className="editor">
      <h2>{isNew ? 'New dashboard' : `Edit dashboard “${dashboard.name}”`}</h2>
      <div className="grid2">
        <label>
          Name
          <input value={name} maxLength={80} placeholder="e.g. STL release planning" onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Who can use it
          <select value={mode} onChange={(e) => setMode(e.target.value)}>
            {modes.map((m) => (
              <option key={m.value} value={m.value}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {mode === 'publish' && (
        <div>
          <div className="label">Publish to</div>
          <OrgPicker orgNames={orgNames} value={targets} onChange={setTargets} emptyLabel="Choose at least one organization." />
          <p className="hint">Each recipient sees only the tickets their own organization is allowed to see.</p>
        </div>
      )}
      {mode === 'preset' && (
        <div>
          <div className="label">Recommended for</div>
          <OrgPicker orgNames={orgNames} value={presetOrgs} onChange={setPresetOrgs} emptyLabel="All organizations" />
        </div>
      )}

      {gadgets.map((g, i) => (
        <GadgetEditor
          key={g.id}
          gadget={g}
          index={i}
          count={gadgets.length}
          context={context}
          filters={filters}
          viewAs={viewAs}
          onChange={(next) => update(i, next)}
          onMove={(d) => move(i, d)}
          onRemove={() => setGadgets((list) => list.filter((_, j) => j !== i))}
        />
      ))}
      {gadgets.length < MAX_GADGETS && (
        <div className="row">
          <button onClick={() => setGadgets((l) => [...l, blankGadget('table')])}>+ Add table</button>
          <button onClick={() => setGadgets((l) => [...l, blankGadget('pie')])}>+ Add chart</button>
        </div>
      )}

      {error && <div className="msg error">{error}</div>}
      <div className="row sticky-actions">
        <button className="primary" onClick={() => save(false)} disabled={busy}>
          {isNew ? 'Create dashboard' : 'Save changes'}
        </button>
        {!isNew && (
          <button onClick={() => save(true)} disabled={busy}>
            Save as new dashboard
          </button>
        )}
        <button className="subtle" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        {!isNew &&
          (confirmDelete ? (
            <>
              <button className="danger" onClick={remove} disabled={busy}>
                Really delete
              </button>
              <button className="subtle" onClick={() => setConfirmDelete(false)}>
                Keep it
              </button>
            </>
          ) : (
            <button className="subtle danger-text" onClick={() => setConfirmDelete(true)} disabled={busy}>
              Delete dashboard
            </button>
          ))}
      </div>
    </div>
  );
}
