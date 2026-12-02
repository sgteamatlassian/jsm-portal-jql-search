import React, { useEffect, useRef, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  DynamicTable,
  Heading,
  Image,
  Inline,
  Label,
  Link,
  Lozenge,
  Pressable,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  TextArea,
  Textfield,
  Tooltip,
  useProductContext,
  xcss,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { DEFAULT_GADGETS, GadgetChart, GadgetListEditor } from './gadgets';

const STATUS_APPEARANCE = { new: 'default', indeterminate: 'inprogress', done: 'success' };

const formatDate = (iso) => (iso ? new Date(iso).toLocaleDateString() : '');

const head = {
  cells: [
    { key: 'type', content: 'Type' },
    { key: 'key', content: 'Key' },
    { key: 'summary', content: 'Summary' },
    { key: 'status', content: 'Status' },
    { key: 'reporter', content: 'Reporter' },
    { key: 'priority', content: 'Priority' },
    { key: 'created', content: 'Created' },
    { key: 'updated', content: 'Updated' },
  ],
};

/** Work item type icon (with type + request type on hover); falls back to the type name. */
function TypeIcon({ issue, icons }) {
  const label = [issue.issueType, issue.requestType].filter(Boolean).join(' · ');
  const src = issue.issueTypeId ? icons[issue.issueTypeId] : null;
  if (!src) return <Text size="small">{label}</Text>;
  return (
    <Tooltip content={label}>
      <Image src={src} alt={label} width={16} height={16} />
    </Tooltip>
  );
}

const toRow = (issue, icons) => ({
  key: issue.key,
  cells: [
    { key: 'type', content: <TypeIcon issue={issue} icons={icons} /> },
    {
      key: 'key',
      content: issue.portalUrl ? <Link href={issue.portalUrl}>{issue.key}</Link> : issue.key,
    },
    { key: 'summary', content: issue.summary },
    {
      key: 'status',
      content: (
        <Lozenge appearance={STATUS_APPEARANCE[issue.statusCategory] ?? 'default'}>{issue.status}</Lozenge>
      ),
    },
    { key: 'reporter', content: issue.reporter },
    { key: 'priority', content: issue.priority },
    { key: 'created', content: formatDate(issue.created) },
    { key: 'updated', content: formatDate(issue.updated) },
  ],
});

const call = (fn, payload) =>
  invoke(fn, payload).catch(() => ({ error: 'Something went wrong. Please try again.' }));

/** Build grouped Select options; value is "<kind>:<id>". */
function filterOptions(filters) {
  const groups = [
    { label: 'Recommended', kind: 'preset', items: filters.presets },
    {
      label: `From ${filters.published?.[0]?.publisher || 'our service team'}`,
      kind: 'published',
      items: filters.published ?? [],
    },
    { label: 'My filters', kind: 'mine', items: filters.mine },
    { label: 'Published by me', kind: 'pubMine', items: filters.publishedByMe ?? [] },
    { label: 'Shared by my organization', kind: 'shared', items: filters.shared },
  ];
  return groups
    .filter((g) => g.items.length)
    .map((g) => ({
      label: g.label,
      options: g.items.map((f) => ({
        value: `${g.kind}:${f.id}`,
        label:
          (g.kind === 'mine' && f.shared
            ? `${f.name} (shared)`
            : g.kind === 'shared' && f.ownerName
              ? `${f.name} · ${f.ownerName}`
              : g.kind === 'pubMine'
                ? `${f.name} → ${f.targets.length === 1 ? f.targets[0] : `${f.targets.length} organizations`}`
                : f.name) + (f.gadgets?.length ? ` · ${f.gadgets.length} chart${f.gadgets.length === 1 ? '' : 's'}` : ''),
      })),
    }));
}

function findFilter(filters, value) {
  if (!value) return null;
  const [kind, id] = value.split(/:(.*)/s);
  const list = { preset: 'presets', pubMine: 'publishedByMe' }[kind] ?? kind;
  const f = filters[list]?.find((x) => x.id === id);
  return f ? { ...f, kind } : null;
}

const REPORTING_MODULE_KEY = 'jql-portal-menu';
const OWN_ACCESS = { value: '', label: 'My own access' };
const ownedKinds = ['mine', 'pubMine'];
const formFor = (f) =>
  f.kind === 'pubMine'
    ? { mode: 'edit', name: f.name, shareMode: 'publish', targets: f.targets }
    : { mode: 'edit', name: f.name, shareMode: f.shared ? 'org' : 'private', targets: [] };
const halfWidth = xcss({ width: '50%', paddingInline: 'space.100' });

/** Group items in pairs for a two-column layout. */
const pairs = (items) => items.reduce((rows, item, i) => (i % 2 ? rows[rows.length - 1].push(item) : rows.push([item]), rows), []);

const App = () => {
  const context = useProductContext();
  // The user-menu "Reporting" modal shows search + charts; the help center panel shows search only.
  const isReporting = context?.moduleKey === REPORTING_MODULE_KEY;
  const [showAdvanced, setShowAdvanced] = useState(false);
  // Help center panel starts collapsed; the Reporting modal is always open.
  const [panelOpen, setPanelOpen] = useState(false);
  const open = isReporting || panelOpen;
  const [loaded, setLoaded] = useState(false);
  const [jql, setJql] = useState('');
  const [issues, setIssues] = useState(null);
  const [icons, setIcons] = useState({}); // issueTypeId -> data: URI
  const [nextPageToken, setNextPageToken] = useState(null);
  const [lastJql, setLastJql] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [info, setInfo] = useState(null);

  const [filters, setFilters] = useState({ presets: [], mine: [], shared: [], published: [], publishedByMe: [] });
  // Author organizations (e.g. SG): "view as" another organization + publish to other organizations.
  const [isAuthor, setIsAuthor] = useState(false);
  const [viewAs, setViewAs] = useState('');
  const [authorOrgNames, setAuthorOrgNames] = useState(null);
  const [selected, setSelected] = useState(null); // "<kind>:<id>"
  const [form, setForm] = useState(null); // { mode: 'new' | 'edit', name, share }
  const [filterMsg, setFilterMsg] = useState(null); // { appearance, text }
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  // Charts
  const [tab, setTab] = useState(0); // Reporting modal: 0 = Charts, 1 = List
  const [chartFields, setChartFields] = useState([]);
  const [gadgets, setGadgets] = useState(DEFAULT_GADGETS);
  const [editGadgets, setEditGadgets] = useState(false);
  const [charts, setCharts] = useState(null); // { gadgets, counted, capped, total, info }
  const [chartsKey, setChartsKey] = useState(null);
  const [chartsLoading, setChartsLoading] = useState(false);
  const [chartsError, setChartsError] = useState(null);

  const current = findFilter(filters, selected);

  // UI Kit renders asynchronously; a click right after typing can run a handler created
  // before the last keystroke was applied. Refs always hold the latest field values.
  const jqlRef = useRef(jql);
  const formRef = useRef(form);
  const viewAsRef = useRef(viewAs);
  jqlRef.current = jql;
  formRef.current = form;
  viewAsRef.current = viewAs;

  const loadFilters = async (as = viewAsRef.current) => {
    const res = await call('listFilters', { viewAs: as || undefined });
    if (res.error) setFilterMsg({ appearance: 'error', text: res.error });
    else {
      setFilters(res);
      setIsAuthor(Boolean(res.isAuthor));
    }
    return res;
  };

  // Authors: load all organization names once (for "view as" and publish targets).
  useEffect(() => {
    if (isAuthor && authorOrgNames === null) {
      setAuthorOrgNames([]);
      call('listAuthorOrganizations').then((res) => !res.error && setAuthorOrgNames(res.orgNames));
    }
  }, [isAuthor, authorOrgNames]);

  const changeViewAs = async (option) => {
    const as = option?.value ?? '';
    setViewAs(as);
    viewAsRef.current = as;
    setSelected(null);
    setForm(null);
    setConfirmDelete(false);
    await loadFilters(as);
    run(false, lastJql);
  };

  // Load filters + all visible tickets the first time the panel/modal is open (no API calls while collapsed).
  useEffect(() => {
    if (!open || loaded) return;
    setLoaded(true);
    loadFilters();
    run(false, '');
  }, [open, loaded]);

  useEffect(() => {
    if (isReporting) call('chartFields').then((res) => !res.error && setChartFields(res.fields));
  }, [isReporting]);

  // Charts follow the last search (and the gadget layout); load lazily when the tab is open.
  const wantedKey = JSON.stringify({ jql: lastJql, gadgets, viewAs });
  useEffect(() => {
    if (!isReporting || tab !== 0 || chartsKey === wantedKey || chartsLoading) return;
    setChartsLoading(true);
    setChartsError(null);
    setChartsKey(wantedKey);
    call('chartData', { jql: lastJql, gadgets, viewAs: viewAs || undefined }).then((res) => {
      setChartsLoading(false);
      if (res.error) {
        setChartsError(res.error);
        setCharts(null);
      } else setCharts(res);
    });
  }, [isReporting, tab, wantedKey, chartsKey, chartsLoading]);

  const run = async (append, queryOverride) => {
    const query = append ? lastJql : queryOverride ?? jqlRef.current;
    setLoading(true);
    setError(null);
    setInfo(null);
    try {
      const res = await call('search', {
        jql: query,
        nextPageToken: append ? nextPageToken : undefined,
        viewAs: viewAsRef.current || undefined,
      });
      if (res.error) {
        setError(res.error);
        if (!append) setIssues(null);
        return;
      }
      setInfo(res.info ?? null);
      setIssues(append ? [...(issues ?? []), ...res.issues] : res.issues);
      setIcons((prev) => ({ ...prev, ...(res.icons ?? {}) }));
      setNextPageToken(res.nextPageToken);
      setLastJql(query);
    } finally {
      setLoading(false);
    }
  };

  const pickFilter = (option) => {
    setFilterMsg(null);
    setForm(null);
    setConfirmDelete(false);
    const value = option?.value ?? null;
    setSelected(value);
    const f = findFilter(filters, value);
    if (f) {
      setJql(f.jql);
      if (f.gadgets?.length) setGadgets(f.gadgets);
      run(false, f.jql);
    }
  };

  const saveFilter = async () => {
    const f = formRef.current;
    setBusy(true);
    setFilterMsg(null);
    const res = await call('saveFilter', {
      id: f.mode === 'edit' ? current.id : undefined,
      name: f.name,
      jql: jqlRef.current,
      shareMode: f.shareMode,
      targets: f.shareMode === 'publish' ? f.targets : undefined,
      // Gadget layouts are edited in the Reporting modal only; the help center panel keeps what's stored.
      gadgets: isReporting ? gadgets : f.mode === 'edit' ? current?.gadgets ?? [] : [],
    });
    setBusy(false);
    if (res.error) return setFilterMsg({ appearance: 'error', text: res.error });
    await loadFilters();
    setSelected(`${res.filter.kind}:${res.filter.id}`);
    setForm(null);
    setFilterMsg({ appearance: 'success', text: `Filter "${res.filter.name}" saved.` });
  };

  const deleteFilter = async () => {
    setBusy(true);
    setFilterMsg(null);
    const res = await call('deleteFilter', { id: current.id });
    setBusy(false);
    setConfirmDelete(false);
    if (res.error) return setFilterMsg({ appearance: 'error', text: res.error });
    await loadFilters();
    setSelected(null);
    setFilterMsg({ appearance: 'success', text: `Filter "${current.name}" deleted.` });
  };

  const options = filterOptions(filters);
  const shareOptions = [
    { value: 'private', label: 'Only me' },
    { value: 'org', label: 'My organization (colleagues can use it, not change it)' },
    ...(isAuthor ? [{ value: 'publish', label: 'Publish to other organizations' }] : []),
  ];
  const selectedOption = options.flatMap((g) => g.options).find((o) => o.value === selected) ?? null;

  return (
    <Stack space="space.200">
      {/* The Reporting modal already has the title "Reporting" in its frame. */}
      {!isReporting && (
        <Pressable
          onClick={() => setPanelOpen(!panelOpen)}
          backgroundColor="color.background.neutral.subtle"
          padding="space.050"
        >
          <Heading size="small">{panelOpen ? '▾' : '▸'} Search your organization's tickets</Heading>
        </Pressable>
      )}
      {open && (
        <>

      {isAuthor && (
        <Stack space="space.050">
          <Label labelFor="view-as">View as organization</Label>
          <Select
            inputId="view-as"
            options={[OWN_ACCESS, ...(authorOrgNames ?? []).map((o) => ({ value: o, label: o }))]}
            value={viewAs ? { value: viewAs, label: viewAs } : OWN_ACCESS}
            onChange={changeViewAs}
            isLoading={!authorOrgNames?.length}
          />
          {viewAs && (
            <SectionMessage appearance="warning">
              <Text>
                You are viewing as "{viewAs}": results, charts and filters are exactly what that organization's
                customers see. This is logged.
              </Text>
            </SectionMessage>
          )}
        </Stack>
      )}

      <Stack space="space.050">
        <Label labelFor="saved-filters">Saved filters</Label>
        <Select
          inputId="saved-filters"
          options={options}
          value={selectedOption}
          onChange={pickFilter}
          isClearable
          placeholder={options.length ? 'Choose a filter…' : 'No saved filters yet'}
        />
      </Stack>

      <Stack space="space.100">
        <Inline>
          <Button appearance="subtle" onClick={() => setShowAdvanced(!showAdvanced)}>
            {showAdvanced ? '▾ Advanced search' : '▸ Advanced search'}
          </Button>
        </Inline>
        {showAdvanced && (
          <Box padding="space.150" backgroundColor="color.background.neutral.subtle">
            <Stack space="space.100">
              <Stack space="space.050">
                <Label labelFor="jql-input">JQL</Label>
                <TextArea
                  id="jql-input"
                  value={jql}
                  placeholder='e.g. status = "In Progress" AND created >= -30d ORDER BY created DESC'
                  onChange={(e) => {
                    jqlRef.current = e.target.value;
                    setJql(e.target.value);
                  }}
                  resize="vertical"
                />
                <Text>Results are limited to tickets of your organization. Leave empty to list all.</Text>
              </Stack>
              <Inline space="space.100" shouldWrap>
                <Button appearance="primary" onClick={() => run(false)} isDisabled={loading}>
                  Search
                </Button>
                <Button
                  onClick={() =>
                    setForm({
                      mode: 'new',
                      name: '',
                      shareMode: viewAs ? 'publish' : 'private',
                      targets: viewAs ? [viewAs] : [],
                    })
                  }
                  isDisabled={busy}
                >
                  Save as new filter
                </Button>
                {ownedKinds.includes(current?.kind) && (
                  <>
                    <Button
                      onClick={() => setForm(formFor(current))}
                      isDisabled={busy}
                    >
                      Update filter
                    </Button>
                    <Button appearance="subtle" onClick={() => setConfirmDelete(true)} isDisabled={busy}>
                      Delete filter
                    </Button>
                  </>
                )}
              </Inline>
            </Stack>
          </Box>
        )}
      </Stack>

      {confirmDelete && ownedKinds.includes(current?.kind) && (
        <SectionMessage appearance="warning">
          <Stack space="space.100">
            <Text>
              Delete "{current.name}"?
              {current.shared ? ' Colleagues it is shared with will lose it too.' : ''}
              {current.kind === 'pubMine' ? ' The organizations it is published to will lose it too.' : ''}
            </Text>
            <Inline space="space.100">
              <Button appearance="danger" onClick={deleteFilter} isDisabled={busy}>
                Delete
              </Button>
              <Button appearance="subtle" onClick={() => setConfirmDelete(false)} isDisabled={busy}>
                Cancel
              </Button>
            </Inline>
          </Stack>
        </SectionMessage>
      )}

      {form && (
        <Box padding="space.200" backgroundColor="color.background.neutral">
          <Stack space="space.150">
            <Text weight="bold">{form.mode === 'edit' ? 'Update filter' : 'Save current JQL as a filter'}</Text>
            <Stack space="space.050">
              <Label labelFor="filter-name">Filter name</Label>
              <Textfield
                id="filter-name"
                value={form.name}
                maxLength={80}
                onChange={(e) => {
                  const name = e.target.value;
                  formRef.current = { ...formRef.current, name };
                  setForm((prev) => ({ ...prev, name }));
                }}
              />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="share-mode">Who can use it</Label>
              <Select
                inputId="share-mode"
                options={shareOptions}
                value={shareOptions.find((o) => o.value === form.shareMode) ?? shareOptions[0]}
                onChange={(o) => {
                  const shareMode = o?.value ?? 'private';
                  formRef.current = { ...formRef.current, shareMode };
                  setForm((prev) => ({ ...prev, shareMode }));
                }}
              />
            </Stack>
            {form.shareMode === 'publish' && (
              <Stack space="space.050">
                <Label labelFor="publish-targets">Publish to organizations</Label>
                <Select
                  inputId="publish-targets"
                  isMulti
                  isLoading={!authorOrgNames?.length}
                  options={(authorOrgNames ?? []).map((o) => ({ value: o, label: o }))}
                  value={(form.targets ?? []).map((o) => ({ value: o, label: o }))}
                  onChange={(values) => {
                    const targets = (values ?? []).map((v) => v.value);
                    formRef.current = { ...formRef.current, targets };
                    setForm((prev) => ({ ...prev, targets }));
                  }}
                />
                <Text size="small">
                  Each organization only ever sees its own tickets in this filter. Use "View as organization" to
                  preview what they see.
                </Text>
              </Stack>
            )}
            <Inline space="space.100">
              <Button appearance="primary" onClick={saveFilter} isDisabled={busy}>
                Save
              </Button>
              <Button appearance="subtle" onClick={() => setForm(null)} isDisabled={busy}>
                Cancel
              </Button>
            </Inline>
          </Stack>
        </Box>
      )}

      {filterMsg && (
        <SectionMessage appearance={filterMsg.appearance}>
          <Text>{filterMsg.text}</Text>
        </SectionMessage>
      )}
      {error && (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      {info && (
        <SectionMessage appearance="information">
          <Text>{info}</Text>
        </SectionMessage>
      )}

      {isReporting ? (
        <Tabs id="result-tabs" onChange={(index) => setTab(index)}>
          <TabList>
            <Tab>Charts</Tab>
            <Tab>List</Tab>
          </TabList>
          <TabPanel>
          <Box paddingBlockStart="space.150">
            <Stack space="space.200">
              <Inline space="space.100" alignBlock="center" shouldWrap>
                <Text>
                  Charts for {lastJql ? 'the last search' : 'all tickets of your organization'}
                  {current ? ` (filter "${current.name}")` : ''}.
                </Text>
                <Button appearance="subtle" onClick={() => setEditGadgets(!editGadgets)}>
                  {editGadgets ? 'Done editing gadgets' : 'Edit gadgets'}
                </Button>
              </Inline>
              {editGadgets && (
                <Box padding="space.150" backgroundColor="color.background.neutral.subtle">
                  <GadgetListEditor
                    gadgets={gadgets}
                    fields={chartFields}
                    onChange={setGadgets}
                    loadValues={(field) =>
                      call('chartFieldValues', { jql: lastJql, field, viewAs: viewAsRef.current || undefined }).then(
                        (r) => r.values ?? [],
                      )
                    }
                  />
                  <Text size="small">
                    Save the filter ("Save as new filter" / "Update filter") to keep this gadget layout.
                  </Text>
                </Box>
              )}
              {chartsError && (
                <SectionMessage appearance="error">
                  <Text>{chartsError}</Text>
                </SectionMessage>
              )}
              {chartsLoading && <Spinner label="Loading charts" />}
              {!chartsLoading && charts?.info && (
                <SectionMessage appearance="information">
                  <Text>{charts.info}</Text>
                </SectionMessage>
              )}
              {!chartsLoading && charts && !charts.info && (
                <Stack space="space.300">
                  <Text size="small">
                    {charts.capped
                      ? `Based on the first ${charts.counted.toLocaleString()} of about ${charts.total.toLocaleString()} matching tickets.`
                      : `Based on ${charts.counted.toLocaleString()} matching ticket${charts.counted === 1 ? '' : 's'}.`}
                  </Text>
                  {pairs(charts.gadgets).map((row) => (
                    <Inline key={row.map((g) => g.id).join('-')} alignBlock="start">
                      {row.map((g) => (
                        <Box key={g.id} xcss={halfWidth}>
                          <GadgetChart gadget={g} />
                        </Box>
                      ))}
                    </Inline>
                  ))}
                  {!charts.gadgets.length && <Text>No gadgets yet. Click "Edit gadgets" to add one.</Text>}
                </Stack>
              )}
            </Stack>
          </Box>
          </TabPanel>
          <TabPanel>
          <Box paddingBlockStart="space.150">
            {issues ? (
              <Stack space="space.100">
                <DynamicTable
                  head={head}
                  rows={issues.map((i) => toRow(i, icons))}
                  isLoading={loading}
                  emptyView="No tickets match your query."
                />
                {nextPageToken && (
                  <Inline>
                    <Button onClick={() => run(true)} isDisabled={loading}>
                      Load more
                    </Button>
                  </Inline>
                )}
              </Stack>
            ) : (
              <Text>Run a search to see tickets.</Text>
            )}
          </Box>
          </TabPanel>
        </Tabs>
      ) : (
          <Box paddingBlockStart="space.150">
            {issues ? (
              <Stack space="space.100">
                <DynamicTable
                  head={head}
                  rows={issues.map((i) => toRow(i, icons))}
                  isLoading={loading}
                  emptyView="No tickets match your query."
                />
                {nextPageToken && (
                  <Inline>
                    <Button onClick={() => run(true)} isDisabled={loading}>
                      Load more
                    </Button>
                  </Inline>
                )}
              </Stack>
            ) : (
              <Text>Run a search to see tickets.</Text>
            )}
          </Box>
      )}
        </>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
