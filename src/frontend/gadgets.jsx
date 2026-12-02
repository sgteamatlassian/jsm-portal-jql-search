// Shared gadget UI (portal + admin): chart rendering and the gadget editor.
import React, { useState } from 'react';
import {
  BarChart,
  Box,
  Button,
  DonutChart,
  HorizontalBarChart,
  Inline,
  Label,
  LineChart,
  PieChart,
  Select,
  Stack,
  StackBarChart,
  Text,
  xcss,
} from '@forge/react';

export const GADGET_TYPE_OPTIONS = [
  { value: 'pie', label: 'Pie chart' },
  { value: 'donut', label: 'Donut chart' },
  { value: 'bar', label: 'Bar chart' },
  { value: 'hbar', label: 'Horizontal bar chart' },
  { value: 'stacked', label: 'Two-dimensional (stacked bar)' },
  { value: 'timeline', label: 'Created vs resolved over time' },
];
const PERIOD_OPTIONS = [
  { value: 'day', label: 'Per day' },
  { value: 'week', label: 'Per week' },
  { value: 'month', label: 'Per month' },
];

export const DEFAULT_GADGETS = [
  { id: 'g1', type: 'pie', field: 'status' },
  { id: 'g2', type: 'bar', field: 'priority' },
];

const typeLabel = (t) => GADGET_TYPE_OPTIONS.find((o) => o.value === t)?.label ?? t;

const OP_OPTIONS = [
  { value: 'notIn', label: 'is not' },
  { value: 'in', label: 'is' },
];
const MAX_CONDITIONS = 3;
const w30 = xcss({ width: '30%' });
const w18 = xcss({ width: '18%' });
const w40 = xcss({ width: '40%' });

/** Human-readable conditions, e.g. 'Status is not Closed'. */
export function describeConditions(conditions, fields) {
  const f = (id) => fields.find((x) => x.id === id)?.label ?? id;
  return (conditions ?? [])
    .map((c) => `${f(c.field)} ${c.op === 'in' ? 'is' : 'is not'} ${c.values.join(', ')}`)
    .join(' and ');
}

/** Human-readable description of a gadget config (for lists). */
export function describeGadget(g, fields) {
  const f = (id) => fields.find((x) => x.id === id)?.label ?? id;
  let base;
  if (g.type === 'timeline') base = `${typeLabel(g.type)} (${g.period})`;
  else if (g.type === 'stacked') base = `${typeLabel(g.type)}: ${f(g.field)} by ${f(g.field2)}`;
  else base = `${typeLabel(g.type)}: ${f(g.field)}`;
  return g.conditions?.length ? `${base} · only where ${describeConditions(g.conditions, fields)}` : base;
}

/**
 * Edit a gadget's conditions locally; Apply hands back only complete conditions.
 * `loadValues(field)` resolves to [{ value, count }] the viewer can see.
 */
function ConditionsEditor({ gadget, fields, loadValues, onApply, onCancel }) {
  const [rows, setRows] = useState(gadget.conditions ?? []);
  const [values, setValues] = useState({}); // field -> [{value,count}] | 'loading'
  const fieldOptions = fields.map((f) => ({ value: f.id, label: f.label }));

  const ensureValues = (field) => {
    if (!field || values[field]) return;
    setValues((v) => ({ ...v, [field]: 'loading' }));
    Promise.resolve(loadValues(field))
      .then((list) => setValues((v) => ({ ...v, [field]: list ?? [] })))
      .catch(() => setValues((v) => ({ ...v, [field]: [] })));
  };
  const update = (i, patch) => setRows((r) => r.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const complete = rows.filter((c) => c.field && c.op && c.values?.length);

  return (
    <Box padding="space.150" backgroundColor="color.background.neutral">
      <Stack space="space.100">
        <Text weight="bold">Show only tickets where…</Text>
        {rows.map((c, i) => {
          const list = values[c.field];
          const valueOptions = [
            ...new Set([...(Array.isArray(list) ? list.map((x) => x.value) : []), ...(c.values ?? [])]),
          ].map((v) => {
            const n = Array.isArray(list) ? list.find((x) => x.value === v)?.count : undefined;
            return { value: v, label: n !== undefined ? `${v} (${n})` : v };
          });
          return (
            <Stack key={i} space="space.050">
              <Inline space="space.100" alignBlock="center" shouldWrap>
                <Box xcss={w30}>
                  <Select
                    inputId={`cond-field-${i}`}
                    options={fieldOptions}
                    value={fieldOptions.find((o) => o.value === c.field) ?? null}
                    placeholder="Field"
                    onChange={(o) => {
                      update(i, { field: o?.value, values: [] });
                      ensureValues(o?.value);
                    }}
                  />
                </Box>
                <Box xcss={w18}>
                  <Select
                    inputId={`cond-op-${i}`}
                    options={OP_OPTIONS}
                    value={OP_OPTIONS.find((o) => o.value === c.op) ?? OP_OPTIONS[0]}
                    onChange={(o) => update(i, { op: o?.value ?? 'notIn' })}
                  />
                </Box>
                <Box xcss={w40}>
                  <Select
                    inputId={`cond-values-${i}`}
                    isMulti
                    isLoading={list === 'loading'}
                    isDisabled={!c.field}
                    placeholder={c.field ? 'Values' : 'Choose a field first'}
                    options={valueOptions}
                    value={valueOptions.filter((o) => c.values?.includes(o.value))}
                    onFocus={() => ensureValues(c.field)}
                    onChange={(vals) => update(i, { values: (vals ?? []).map((v) => v.value) })}
                  />
                </Box>
                <Button appearance="subtle" onClick={() => setRows((r) => r.filter((_, j) => j !== i))}>
                  Remove
                </Button>
              </Inline>
            </Stack>
          );
        })}
        <Inline space="space.100" shouldWrap>
          {rows.length < MAX_CONDITIONS && (
            <Button onClick={() => setRows((r) => [...r, { field: null, op: 'notIn', values: [] }])}>Add condition</Button>
          )}
          {rows.length < MAX_CONDITIONS && !rows.some((c) => c.field === 'statusCategory') && (
            <Button
              appearance="subtle"
              onClick={() => setRows((r) => [...r, { field: 'statusCategory', op: 'notIn', values: ['Done'] }])}
            >
              Exclude done tickets
            </Button>
          )}
        </Inline>
        <Text size="small">Values come from tickets you can see. Conditions only narrow the chart.</Text>
        <Inline space="space.100">
          <Button appearance="primary" onClick={() => onApply(complete)}>
            Apply
          </Button>
          <Button appearance="subtle" onClick={onCancel}>
            Cancel
          </Button>
        </Inline>
      </Stack>
    </Box>
  );
}

/** Render one computed gadget ({type, title, rows, note}). */
export function GadgetChart({ gadget }) {
  const { type, title, rows, note } = gadget;
  let chart;
  if (!rows?.length) {
    chart = <Text>No tickets to chart.</Text>;
  } else if (type === 'pie') {
    chart = <PieChart data={rows} colorAccessor="label" labelAccessor="label" valueAccessor="value" title={title} showMarkLabels />;
  } else if (type === 'donut') {
    chart = <DonutChart data={rows} colorAccessor="label" labelAccessor="label" valueAccessor="value" title={title} showMarkLabels />;
  } else if (type === 'bar') {
    chart = <BarChart data={rows} xAccessor="x" yAccessor="y" title={title} />;
  } else if (type === 'hbar') {
    // Verified on the sandbox: the category axis is xAccessor for horizontal bars too.
    chart = <HorizontalBarChart data={rows} xAccessor="x" yAccessor="y" title={title} />;
  } else if (type === 'stacked') {
    chart = <StackBarChart data={rows} xAccessor="x" yAccessor="y" colorAccessor="series" title={title} />;
  } else {
    chart = <LineChart data={rows} xAccessor="x" yAccessor="y" colorAccessor="series" title={title} />;
  }
  return (
    <Stack space="space.050">
      {!rows?.length && <Text weight="bold">{title}</Text>}
      {chart}
      {note && <Text size="small">{note}</Text>}
    </Stack>
  );
}

/** Editor for a gadget list (no chart rendering). `fields` = [{id, label}]. */
export function GadgetListEditor({ gadgets, fields, onChange, loadValues, max = 6 }) {
  const [draft, setDraft] = useState(null);
  const [editing, setEditing] = useState(null); // gadget id whose conditions are being edited
  const fieldOptions = fields.map((f) => ({ value: f.id, label: f.label }));
  const opt = (options, v) => options.find((o) => o.value === v) ?? null;

  const add = () => {
    const id = `g${Date.now().toString(36)}`;
    const g = { id, type: draft.type };
    if (draft.type === 'timeline') g.period = draft.period;
    else {
      g.field = draft.field;
      if (draft.type === 'stacked') g.field2 = draft.field2;
    }
    onChange([...gadgets, g]);
    setDraft(null);
  };
  const valid =
    draft &&
    (draft.type === 'timeline' ||
      (draft.field && (draft.type !== 'stacked' || (draft.field2 && draft.field2 !== draft.field))));

  return (
    <Stack space="space.100">
      {gadgets.map((g, i) => (
        <Stack key={g.id} space="space.050">
        <Inline space="space.100" alignBlock="center" spread="space-between">
          <Text>{describeGadget(g, fields)}</Text>
          <Inline space="space.050">
            {loadValues && (
              <Button appearance="subtle" onClick={() => setEditing(editing === g.id ? null : g.id)}>
                {g.conditions?.length ? `Conditions (${g.conditions.length})` : 'Conditions'}
              </Button>
            )}
            <Button
              appearance="subtle"
              isDisabled={i === 0}
              onClick={() => {
                const next = [...gadgets];
                [next[i - 1], next[i]] = [next[i], next[i - 1]];
                onChange(next);
              }}
            >
              Up
            </Button>
            <Button appearance="subtle" onClick={() => onChange(gadgets.filter((x) => x.id !== g.id))}>
              Remove
            </Button>
          </Inline>
        </Inline>
        {editing === g.id && (
          <ConditionsEditor
            gadget={g}
            fields={fields}
            loadValues={loadValues}
            onCancel={() => setEditing(null)}
            onApply={(conditions) => {
              onChange(
                gadgets.map((x) => {
                  if (x.id !== g.id) return x;
                  const { conditions: _old, ...rest } = x;
                  return conditions.length ? { ...rest, conditions } : rest;
                }),
              );
              setEditing(null);
            }}
          />
        )}
        </Stack>
      ))}
      {!draft && gadgets.length < max && (
        <Inline>
          <Button onClick={() => setDraft({ type: 'pie', field: 'status', field2: 'priority', period: 'week' })}>
            Add gadget
          </Button>
        </Inline>
      )}
      {draft && (
        <Box padding="space.150" backgroundColor="color.background.neutral">
          <Stack space="space.100">
            <Stack space="space.050">
              <Label labelFor="gadget-type">Chart type</Label>
              <Select
                inputId="gadget-type"
                options={GADGET_TYPE_OPTIONS}
                value={opt(GADGET_TYPE_OPTIONS, draft.type)}
                onChange={(o) => setDraft({ ...draft, type: o?.value ?? 'pie' })}
              />
            </Stack>
            {draft.type === 'timeline' ? (
              <Stack space="space.050">
                <Label labelFor="gadget-period">Period</Label>
                <Select
                  inputId="gadget-period"
                  options={PERIOD_OPTIONS}
                  value={opt(PERIOD_OPTIONS, draft.period)}
                  onChange={(o) => setDraft({ ...draft, period: o?.value ?? 'week' })}
                />
              </Stack>
            ) : (
              <Stack space="space.050">
                <Label labelFor="gadget-field">{draft.type === 'stacked' ? 'X axis' : 'Group by'}</Label>
                <Select
                  inputId="gadget-field"
                  options={fieldOptions}
                  value={opt(fieldOptions, draft.field)}
                  onChange={(o) => setDraft({ ...draft, field: o?.value })}
                />
              </Stack>
            )}
            {draft.type === 'stacked' && (
              <Stack space="space.050">
                <Label labelFor="gadget-field2">Split by</Label>
                <Select
                  inputId="gadget-field2"
                  options={fieldOptions.filter((o) => o.value !== draft.field)}
                  value={opt(fieldOptions, draft.field2)}
                  onChange={(o) => setDraft({ ...draft, field2: o?.value })}
                />
              </Stack>
            )}
            <Inline space="space.100">
              <Button appearance="primary" onClick={add} isDisabled={!valid}>
                Add
              </Button>
              <Button appearance="subtle" onClick={() => setDraft(null)}>
                Cancel
              </Button>
            </Inline>
          </Stack>
        </Box>
      )}
      {gadgets.length >= max && <Text size="small">Maximum of {max} gadgets reached.</Text>}
    </Stack>
  );
}
