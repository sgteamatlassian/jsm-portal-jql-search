import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box,
  Button,
  DynamicTable,
  Heading,
  Inline,
  Label,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Text,
  TextArea,
  Textfield,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { describeGadget, GadgetListEditor } from './gadgets';
import { DashboardsSection, MappingsSection } from './admin-mappings';
import { PanelSection } from './admin-panel';
import { AuditSection } from './admin-audit';
import { Expand } from './expand';
import { AssetPreview } from './admin-assets';
import { ASSET_FIELD_TYPE } from '../lib/assets.js';

const call = (fn, payload) =>
  invoke(fn, payload).catch(() => ({ error: 'Something went wrong. Please try again.' }));

const emptyDraft = { index: null, name: '', jql: '', orgs: [], gadgets: [] };

const App = () => {
  const [desks, setDesks] = useState(null);
  const [orgNames, setOrgNames] = useState(null); // loaded when the preset editor / author picker opens
  const [wantOrgs, setWantOrgs] = useState(false);
  const [authorOrgs, setAuthorOrgs] = useState([]);
  const [published, setPublished] = useState([]);
  const [confirmUnpublish, setConfirmUnpublish] = useState(null); // published filter id
  const [selected, setSelected] = useState([]);
  const [presets, setPresets] = useState([]);
  const [draft, setDraft] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [standardFields, setStandardFields] = useState([]);
  const [chartFieldIds, setChartFieldIds] = useState([]);
  const [chartFieldNames, setChartFieldNames] = useState({}); // id -> name (from saved config)
  const [customFields, setCustomFields] = useState(null); // loaded on demand
  const [savedAssetIds, setSavedAssetIds] = useState([]); // approved fields known to be asset fields
  const [mappingConfig, setMappingConfig] = useState(null); // { orgMappings }
  const [panelSettings, setPanelSettings] = useState(null);

  const takeAssetFields = (chartFields) => setSavedAssetIds(chartFields.filter((c) => c.asset).map((c) => c.id));

  useEffect(() => {
    call('getAdminConfig').then((res) => {
      if (res.error) return setError(res.error);
      setDesks(res.serviceDesks);
      setSelected(res.config.projectKeys);
      setPresets(res.presets);
      setStandardFields(res.standardFields);
      setAuthorOrgs(res.config.authorOrgs ?? []);
      setPublished(res.published ?? []);
      setMappingConfig({ orgMappings: res.config.orgMappings ?? [] });
      setPanelSettings(res.config.panel);
      setChartFieldIds(res.config.chartFields.map((c) => c.id));
      setChartFieldNames(Object.fromEntries(res.config.chartFields.map((c) => [c.id, c.name])));
      takeAssetFields(res.config.chartFields);
    });
  }, []);

  const loadCustomFields = () => {
    if (customFields !== null) return;
    setCustomFields(undefined); // loading
    call('listCustomFields').then((res) => {
      if (res.error) {
        setError(res.error);
        setCustomFields(null);
      } else setCustomFields(res.fields);
    });
  };

  useEffect(() => {
    if ((draft || wantOrgs) && orgNames === null) {
      setOrgNames(undefined); // loading
      call('listOrganizations').then((res) => {
        if (res.error) {
          setError(res.error);
          setOrgNames(null);
        } else setOrgNames(res.orgNames);
      });
    }
  }, [draft, wantOrgs, orgNames]);

  const unpublish = async (id) => {
    setError(null);
    const res = await call('adminDeletePublished', { id });
    setConfirmUnpublish(null);
    if (res.error) return setError(res.error);
    setPublished(res.published);
  };

  const change = (fn) => {
    fn();
    setDirty(true);
    setSaved(false);
  };

  const save = async () => {
    setSaving(true);
    setSaved(false);
    setError(null);
    const res = await call('saveAdminConfig', { projectKeys: selected, presets, chartFieldIds, authorOrgs });
    setSaving(false);
    if (res.error) return setError(res.error);
    setSelected(res.config.projectKeys);
    setPresets(res.presets);
    setChartFieldIds(res.config.chartFields.map((c) => c.id));
    setChartFieldNames(Object.fromEntries(res.config.chartFields.map((c) => [c.id, c.name])));
    takeAssetFields(res.config.chartFields);
    setAuthorOrgs(res.config.authorOrgs);
    setDirty(false);
    setSaved(true);
  };

  const applyDraft = () => {
    if (!draft.name.trim()) return setError('Preset name is required.');
    setError(null);
    const preset = {
      id: draft.index !== null ? presets[draft.index].id : null,
      name: draft.name.trim(),
      jql: draft.jql.trim(),
      orgs: draft.orgs,
      gadgets: draft.gadgets,
    };
    change(() =>
      setPresets(draft.index !== null ? presets.map((p, i) => (i === draft.index ? preset : p)) : [...presets, preset]),
    );
    setDraft(null);
  };

  if (error && !desks) {
    return (
      <SectionMessage appearance="error">
        <Text>{error}</Text>
      </SectionMessage>
    );
  }
  if (!desks) return <Spinner />;

  const projectOptions = desks.map((d) => ({ label: `${d.projectName} (${d.projectKey})`, value: d.projectKey }));
  // Keep already-chosen orgs selectable while the full list is loading.
  const orgOptions = [...new Set([...(orgNames ?? []), ...(draft?.orgs ?? [])])].map((o) => ({ label: o, value: o }));

  const cfName = (id) => chartFieldNames[id] ?? customFields?.find((f) => f.id === id)?.name ?? id;
  // Fields offered in gadgets: standard + currently selected custom fields.
  const gadgetFields = [...standardFields, ...chartFieldIds.map((id) => ({ id, label: cfName(id) }))];
  // Approved fields that are asset fields: flagged in the saved configuration, or known from the loaded field list.
  const assetFields = chartFieldIds
    .filter((id) => savedAssetIds.includes(id) || customFields?.find((f) => f.id === id)?.type === ASSET_FIELD_TYPE)
    .map((id) => ({ id, name: cfName(id) }));
  const cfOptions = [
    ...new Map(
      [...(customFields ?? []), ...chartFieldIds.map((id) => ({ id, name: cfName(id), type: '' }))].map((f) => [
        f.id,
        { value: f.id, label: f.type ? `${f.name} (${f.id})` : `${f.name} (${f.id})` },
      ]),
    ).values(),
  ];

  const presetRows = presets.map((p, i) => ({
    key: p.id ?? `new-${i}`,
    cells: [
      { key: 'name', content: p.name },
      { key: 'jql', content: p.jql || '(all tickets)' },
      { key: 'orgs', content: p.orgs.length ? p.orgs.join(', ') : 'All organizations' },
      {
        key: 'gadgets',
        content: (p.gadgets ?? []).length ? (p.gadgets ?? []).map((g) => describeGadget(g, gadgetFields)).join('; ') : '—',
      },
      {
        key: 'actions',
        content: (
          <Inline space="space.050">
            <Button appearance="subtle" onClick={() => setDraft({ index: i, name: p.name, jql: p.jql, orgs: p.orgs, gadgets: p.gadgets ?? [] })}>
              Edit
            </Button>
            <Button appearance="subtle" onClick={() => change(() => setPresets(presets.filter((_, j) => j !== i)))}>
              Remove
            </Button>
          </Inline>
        ),
      },
    ],
  }));

  return (
    <Stack space="space.300">
      <SectionMessage appearance="information">
        <Text>
          Portal customers can run JQL against the projects selected below. There they only see tickets whose
          issue security level name exactly matches the name of one of their JSM organizations; tickets without a
          security level are never shown. Customers of an organization with a dedicated user (below) additionally
          see every ticket that user can see in Jira. Filters, dashboards and presets never widen this: whoever
          opens them runs every query with their own access.
        </Text>
      </SectionMessage>

      <Stack space="space.050">
        <Label labelFor="projects">Searchable service projects</Label>
        <Select
          inputId="projects"
          isMulti
          options={projectOptions}
          value={projectOptions.filter((o) => selected.includes(o.value))}
          onChange={(values) => change(() => setSelected((values ?? []).map((v) => v.value)))}
        />
      </Stack>

      <Stack space="space.100">
        <Heading size="small">Author organizations</Heading>
        <Text>
          Members of these organizations (e.g. SG) can publish filters and dashboards to any other organization and
          use "View as organization" to see exactly what that organization's customers see (logged as AUDIT in the
          app logs). Recipients always see only their own tickets. Leave empty to disable.
        </Text>
        <Select
          inputId="author-orgs"
          isMulti
          isLoading={orgNames === undefined}
          placeholder={orgNames === null ? 'Click to load organizations…' : 'Search organizations…'}
          options={[...new Set([...(orgNames ?? []), ...authorOrgs])].map((o) => ({ value: o, label: o }))}
          value={authorOrgs.map((o) => ({ value: o, label: o }))}
          onFocus={() => setWantOrgs(true)}
          onChange={(values) => change(() => setAuthorOrgs((values ?? []).map((v) => v.value)))}
        />
      </Stack>

      {mappingConfig && (
        <MappingsSection
          call={call}
          initialMappings={mappingConfig.orgMappings}
          orgNames={orgNames}
          needOrgs={() => setWantOrgs(true)}
          authorOrgs={authorOrgs}
        />
      )}

      <AuditSection call={call} orgNames={orgNames} needOrgs={() => setWantOrgs(true)} />

      {panelSettings && (
        <PanelSection
          call={call}
          initial={panelSettings}
          projectOptions={projectOptions}
          customFields={customFields}
          loadCustomFields={loadCustomFields}
        />
      )}

      <DashboardsSection call={call} />

      <Expand title="Published filters">
        <Text>Filters published by author organizations. Deleting removes them for all target organizations.</Text>
        <DynamicTable
          head={{
            cells: [
              { key: 'name', content: 'Name' },
              { key: 'targets', content: 'Published to' },
              { key: 'owner', content: 'Published by' },
              { key: 'updated', content: 'Updated' },
              { key: 'actions', content: '' },
            ],
          }}
          rows={published.map((p) => ({
            key: p.id,
            cells: [
              { key: 'name', content: p.name },
              { key: 'targets', content: p.targets.join(', ') },
              { key: 'owner', content: p.ownerName || '—' },
              { key: 'updated', content: p.updated ? new Date(p.updated).toLocaleDateString() : '' },
              {
                key: 'actions',
                content:
                  confirmUnpublish === p.id ? (
                    <Inline space="space.050">
                      <Button appearance="danger" onClick={() => unpublish(p.id)}>
                        Delete
                      </Button>
                      <Button appearance="subtle" onClick={() => setConfirmUnpublish(null)}>
                        Cancel
                      </Button>
                    </Inline>
                  ) : (
                    <Button appearance="subtle" onClick={() => setConfirmUnpublish(p.id)}>
                      Delete
                    </Button>
                  ),
              },
            ],
          }))}
          emptyView="Nothing published yet."
        />
      </Expand>

      <Expand title="Approved fields (charts and table columns)">
        <Text>
          Customers can group charts by the standard fields and show the standard columns (status, priority, dates,
          assignee, fix versions, components, labels, links, …). Custom fields added here can also be used for charts,
          table columns and the read-only ticket view. Only add fields that customers are allowed to see.
        </Text>
        <Select
          inputId="chart-fields"
          isMulti
          isLoading={customFields === undefined}
          placeholder={customFields === null ? 'Click to load custom fields…' : 'Search custom fields…'}
          options={cfOptions}
          value={cfOptions.filter((o) => chartFieldIds.includes(o.value))}
          onFocus={loadCustomFields}
          onChange={(values) => change(() => setChartFieldIds((values ?? []).map((v) => v.value)))}
        />
        <AssetPreview
          fields={assetFields}
          unsaved={assetFields.some((f) => !savedAssetIds.includes(f.id))}
          call={call}
          orgNames={orgNames}
          needOrgs={() => setWantOrgs(true)}
        />
      </Expand>

      <Expand title="Preset filters">
        <Text>
          Presets appear for customers under "Recommended". Limit a preset to organizations, or leave it empty for
          everyone.
        </Text>
        <DynamicTable
          head={{
            cells: [
              { key: 'name', content: 'Name' },
              { key: 'jql', content: 'JQL' },
              { key: 'orgs', content: 'Visible to' },
              { key: 'gadgets', content: 'Gadgets' },
              { key: 'actions', content: '' },
            ],
          }}
          rows={presetRows}
          emptyView="No preset filters yet."
        />
        {!draft && (
          <Inline>
            <Button onClick={() => setDraft(emptyDraft)}>Add preset filter</Button>
          </Inline>
        )}
        {draft && (
          <Box padding="space.200" backgroundColor="color.background.neutral">
            <Stack space="space.150">
              <Text weight="bold">{draft.index !== null ? 'Edit preset filter' : 'New preset filter'}</Text>
              <Stack space="space.050">
                <Label labelFor="preset-name">Name</Label>
                <Textfield
                  id="preset-name"
                  value={draft.name}
                  maxLength={80}
                  onChange={(e) => {
                    const name = e.target.value;
                    setDraft((d) => ({ ...d, name }));
                  }}
                />
              </Stack>
              <Stack space="space.050">
                <Label labelFor="preset-jql">JQL</Label>
                <TextArea
                  id="preset-jql"
                  value={draft.jql}
                  placeholder="e.g. statusCategory != Done ORDER BY updated DESC"
                  onChange={(e) => {
                    const jql = e.target.value;
                    setDraft((d) => ({ ...d, jql }));
                  }}
                />
              </Stack>
              <Stack space="space.050">
                <Label labelFor="preset-orgs">Limit to organizations (empty = all)</Label>
                <Select
                  inputId="preset-orgs"
                  isMulti
                  isLoading={!Array.isArray(orgNames)}
                  placeholder={Array.isArray(orgNames) ? 'All organizations' : 'Loading organizations…'}
                  options={orgOptions}
                  value={orgOptions.filter((o) => draft.orgs.includes(o.value))}
                  onChange={(values) => setDraft((d) => ({ ...d, orgs: (values ?? []).map((v) => v.value) }))}
                />
              </Stack>
              <Stack space="space.050">
                <Label labelFor="gadget-type">Gadgets (charts shown in Reporting → Quick search when this preset is picked)</Label>
                <GadgetListEditor
                  gadgets={draft.gadgets}
                  fields={gadgetFields}
                  onChange={(g) => setDraft((d) => ({ ...d, gadgets: g }))}
                  loadValues={(field) => call('adminFieldValues', { field }).then((r) => r.values ?? [])}
                />
              </Stack>
              <Inline space="space.100">
                <Button appearance="primary" onClick={applyDraft}>
                  {draft.index !== null ? 'Update preset' : 'Add preset'}
                </Button>
                <Button appearance="subtle" onClick={() => setDraft(null)}>
                  Cancel
                </Button>
              </Inline>
            </Stack>
          </Box>
        )}
      </Expand>

      <Inline space="space.100" alignBlock="center">
        <Button appearance="primary" onClick={save} isDisabled={saving}>
          Save
        </Button>
        {dirty && <Text>You have unsaved changes.</Text>}
      </Inline>
      {saved && (
        <SectionMessage appearance="success">
          <Text>Saved.</Text>
        </SectionMessage>
      )}
      {error && (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
