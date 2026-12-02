import React, { useEffect, useState } from 'react';
import {
  Box,
  Button,
  DynamicTable,
  Heading,
  Inline,
  Label,
  Lozenge,
  SectionMessage,
  Select,
  Stack,
  Text,
  Textfield,
} from '@forge/react';

const newId = () => `n-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

const LEVEL_OPTIONS = [
  { value: 'level', label: "Only tickets with the organization's security level (recommended)" },
  { value: 'whole', label: 'Whole project: every ticket, whatever its security level' },
];

/**
 * Admin: project groups + organization → project mappings (own Save button, saved via `saveMappings`).
 * Mapped projects become searchable for that organization (JQL, filters, tables, charts, links);
 * tickets there open in the app's read-only view when they have no portal page.
 */
export function MappingsSection({ call, initialGroups, initialMappings, orgNames, needOrgs }) {
  const [projects, setProjects] = useState(null);
  const [groups, setGroups] = useState(initialGroups);
  const [mappings, setMappings] = useState(initialMappings);
  const [groupDraft, setGroupDraft] = useState(null);
  const [mapDraft, setMapDraft] = useState(null);
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    call('listProjects').then((r) => (r.error ? setMsg({ appearance: 'error', text: r.error }) : setProjects(r.projects)));
  }, []);

  const projectOptions = (projects ?? []).map((p) => ({ value: p.key, label: `${p.name} (${p.key})${p.type === 'service_desk' ? '' : ` · ${p.type}`}` }));
  const pick = (keys) => projectOptions.filter((o) => keys.includes(o.value));
  const groupOptions = groups.map((g) => ({ value: g.id, label: g.name }));
  const orgOptions = [...new Set([...(orgNames ?? []), ...(mapDraft?.org ? [mapDraft.org] : [])])].map((o) => ({ value: o, label: o }));
  const groupName = (id) => groups.find((g) => g.id === id)?.name ?? '(removed group)';

  const touch = () => {
    setDirty(true);
    setMsg(null);
  };

  const applyGroup = () => {
    if (!groupDraft.name.trim()) return setMsg({ appearance: 'error', text: 'The project group needs a name.' });
    if (!groupDraft.projectKeys.length) return setMsg({ appearance: 'error', text: 'Choose at least one project for the group.' });
    const g = { id: groupDraft.id ?? newId(), name: groupDraft.name.trim(), projectKeys: groupDraft.projectKeys };
    setGroups((list) => (groupDraft.id ? list.map((x) => (x.id === g.id ? g : x)) : [...list, g]));
    setGroupDraft(null);
    touch();
  };

  const removeGroup = (id) => {
    setGroups((list) => list.filter((g) => g.id !== id));
    setMappings((list) => list.map((m) => ({ ...m, groupIds: m.groupIds.filter((g) => g !== id) })).filter((m) => m.projectKeys.length || m.groupIds.length));
    touch();
  };

  const applyMapping = () => {
    if (!mapDraft.org) return setMsg({ appearance: 'error', text: 'Choose an organization.' });
    if (!mapDraft.projectKeys.length && !mapDraft.groupIds.length) {
      return setMsg({ appearance: 'error', text: 'Choose at least one project or project group.' });
    }
    const m = { ...mapDraft, id: mapDraft.id ?? newId() };
    setMappings((list) => (mapDraft.id ? list.map((x) => (x.id === m.id ? m : x)) : [...list, m]));
    setMapDraft(null);
    touch();
  };

  const save = async () => {
    setSaving(true);
    const res = await call('saveMappings', { projectGroups: groups, orgMappings: mappings });
    setSaving(false);
    if (res.error) return setMsg({ appearance: 'error', text: res.error });
    setGroups(res.projectGroups);
    setMappings(res.orgMappings);
    setDirty(false);
    setMsg({ appearance: 'success', text: 'Mappings saved.' });
  };

  return (
    <Stack space="space.200">
      <Heading size="small">Organization → project mappings</Heading>
      <Text>
        Give an organization access to more projects (for example a Jira Software project), directly or through a
        project group. Mapped projects become searchable for that organization in filters, dashboards and links.
        Tickets without a portal page open in a read-only view inside the app (only approved fields are shown).
      </Text>

      <Stack space="space.100">
        <Text weight="bold">Project groups</Text>
        <DynamicTable
          head={{ cells: [{ key: 'n', content: 'Group' }, { key: 'p', content: 'Projects' }, { key: 'a', content: '' }] }}
          rows={groups.map((g) => ({
            key: g.id,
            cells: [
              { key: 'n', content: g.name },
              { key: 'p', content: g.projectKeys.join(', ') },
              {
                key: 'a',
                content: (
                  <Inline space="space.050">
                    <Button appearance="subtle" onClick={() => setGroupDraft({ ...g })}>
                      Edit
                    </Button>
                    <Button appearance="subtle" onClick={() => removeGroup(g.id)}>
                      Remove
                    </Button>
                  </Inline>
                ),
              },
            ],
          }))}
          emptyView="No project groups yet."
        />
        {!groupDraft ? (
          <Inline>
            <Button onClick={() => setGroupDraft({ id: null, name: '', projectKeys: [] })}>Add project group</Button>
          </Inline>
        ) : (
          <Box padding="space.150" backgroundColor="color.background.neutral">
            <Stack space="space.100">
              <Label labelFor="group-name">Group name</Label>
              <Textfield
                id="group-name"
                value={groupDraft.name}
                maxLength={80}
                onChange={(e) => {
                  const name = e.target.value;
                  setGroupDraft((d) => ({ ...d, name }));
                }}
              />
              <Label labelFor="group-projects">Projects</Label>
              <Select
                inputId="group-projects"
                isMulti
                isLoading={!projects}
                options={projectOptions}
                value={pick(groupDraft.projectKeys)}
                onChange={(v) => setGroupDraft((d) => ({ ...d, projectKeys: (v ?? []).map((x) => x.value) }))}
              />
              <Inline space="space.100">
                <Button appearance="primary" onClick={applyGroup}>
                  {groupDraft.id ? 'Update group' : 'Add group'}
                </Button>
                <Button appearance="subtle" onClick={() => setGroupDraft(null)}>
                  Cancel
                </Button>
              </Inline>
            </Stack>
          </Box>
        )}
      </Stack>

      <Stack space="space.100">
        <Text weight="bold">Mappings</Text>
        <DynamicTable
          head={{
            cells: [
              { key: 'o', content: 'Organization' },
              { key: 'p', content: 'Projects / groups' },
              { key: 'l', content: 'Security level rule' },
              { key: 'a', content: '' },
            ],
          }}
          rows={mappings.map((m) => ({
            key: m.id,
            cells: [
              { key: 'o', content: m.org },
              { key: 'p', content: [...m.projectKeys, ...m.groupIds.map((g) => `${groupName(g)} (group)`)].join(', ') },
              {
                key: 'l',
                content: m.requireLevel ? (
                  <Lozenge appearance="success">Level = organization</Lozenge>
                ) : (
                  <Lozenge appearance="moved">Whole project</Lozenge>
                ),
              },
              {
                key: 'a',
                content: (
                  <Inline space="space.050">
                    <Button
                      appearance="subtle"
                      onClick={() => {
                        needOrgs();
                        setMapDraft({ ...m });
                      }}
                    >
                      Edit
                    </Button>
                    <Button
                      appearance="subtle"
                      onClick={() => {
                        setMappings((list) => list.filter((x) => x.id !== m.id));
                        touch();
                      }}
                    >
                      Remove
                    </Button>
                  </Inline>
                ),
              },
            ],
          }))}
          emptyView="No mappings yet."
        />
        {!mapDraft ? (
          <Inline>
            <Button
              onClick={() => {
                needOrgs();
                setMapDraft({ id: null, org: '', projectKeys: [], groupIds: [], requireLevel: true });
              }}
            >
              Add mapping
            </Button>
          </Inline>
        ) : (
          <Box padding="space.150" backgroundColor="color.background.neutral">
            <Stack space="space.100">
              <Label labelFor="map-org">Organization</Label>
              <Select
                inputId="map-org"
                isLoading={!Array.isArray(orgNames)}
                options={orgOptions}
                value={orgOptions.find((o) => o.value === mapDraft.org) ?? null}
                onChange={(v) => setMapDraft((d) => ({ ...d, org: v?.value ?? '' }))}
              />
              <Label labelFor="map-projects">Projects</Label>
              <Select
                inputId="map-projects"
                isMulti
                isLoading={!projects}
                options={projectOptions}
                value={pick(mapDraft.projectKeys)}
                onChange={(v) => setMapDraft((d) => ({ ...d, projectKeys: (v ?? []).map((x) => x.value) }))}
              />
              <Label labelFor="map-groups">Project groups</Label>
              <Select
                inputId="map-groups"
                isMulti
                options={groupOptions}
                value={groupOptions.filter((o) => mapDraft.groupIds.includes(o.value))}
                onChange={(v) => setMapDraft((d) => ({ ...d, groupIds: (v ?? []).map((x) => x.value) }))}
              />
              <Label labelFor="map-level">Which tickets in these projects</Label>
              <Select
                inputId="map-level"
                options={LEVEL_OPTIONS}
                value={LEVEL_OPTIONS[mapDraft.requireLevel ? 0 : 1]}
                onChange={(v) => setMapDraft((d) => ({ ...d, requireLevel: v?.value !== 'whole' }))}
              />
              {!mapDraft.requireLevel && (
                <SectionMessage appearance="warning">
                  <Text>
                    Members of this organization will see every ticket in these projects, including tickets with
                    other organizations' security levels. Use this only for projects that contain nothing from other
                    customers.
                  </Text>
                </SectionMessage>
              )}
              <Inline space="space.100">
                <Button appearance="primary" onClick={applyMapping}>
                  {mapDraft.id ? 'Update mapping' : 'Add mapping'}
                </Button>
                <Button appearance="subtle" onClick={() => setMapDraft(null)}>
                  Cancel
                </Button>
              </Inline>
            </Stack>
          </Box>
        )}
      </Stack>

      <Inline space="space.100" alignBlock="center">
        <Button appearance="primary" onClick={save} isDisabled={saving || !dirty}>
          Save mappings
        </Button>
        {dirty && <Text>Unsaved mapping changes.</Text>}
      </Inline>
      {msg && (
        <SectionMessage appearance={msg.appearance}>
          <Text>{msg.text}</Text>
        </SectionMessage>
      )}
    </Stack>
  );
}

/** Admin: published and recommended dashboards, with delete. */
export function DashboardsSection({ call }) {
  const [data, setData] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [error, setError] = useState(null);

  const load = () => call('adminListDashboards').then((r) => (r.error ? setError(r.error) : setData(r)));
  useEffect(() => {
    load();
  }, []);

  const remove = async (id, kind) => {
    const r = await call('adminDeleteDashboard', { id, kind });
    setConfirm(null);
    if (r.error) return setError(r.error);
    load();
  };

  const rows = [
    ...(data?.presets ?? []).map((d) => ({ ...d, kind: 'preset' })),
    ...(data?.published ?? []).map((d) => ({ ...d, kind: 'published' })),
  ];

  return (
    <Stack space="space.100">
      <Heading size="small">Shared dashboards</Heading>
      <Text>
        Recommended dashboards are created by Jira admins in the portal (help center → Reporting → New dashboard →
        share as "Recommended"). Published dashboards come from author organizations. Deleting removes them for everyone.
      </Text>
      {error && (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      <DynamicTable
        isLoading={!data && !error}
        head={{
          cells: [
            { key: 'n', content: 'Name' },
            { key: 'k', content: 'Kind' },
            { key: 'w', content: 'Visible to' },
            { key: 'g', content: 'Gadgets' },
            { key: 'o', content: 'By' },
            { key: 'a', content: '' },
          ],
        }}
        rows={rows.map((d) => ({
          key: `${d.kind}-${d.id}`,
          cells: [
            { key: 'n', content: d.name },
            { key: 'k', content: d.kind === 'preset' ? 'Recommended' : 'Published' },
            { key: 'w', content: d.kind === 'preset' ? (d.orgs?.length ? d.orgs.join(', ') : 'All organizations') : (d.targets ?? []).join(', ') },
            { key: 'g', content: String(d.gadgets) },
            { key: 'o', content: d.ownerName || '—' },
            {
              key: 'a',
              content:
                confirm === d.id ? (
                  <Inline space="space.050">
                    <Button appearance="danger" onClick={() => remove(d.id, d.kind)}>
                      Delete
                    </Button>
                    <Button appearance="subtle" onClick={() => setConfirm(null)}>
                      Cancel
                    </Button>
                  </Inline>
                ) : (
                  <Button appearance="subtle" onClick={() => setConfirm(d.id)}>
                    Delete
                  </Button>
                ),
            },
          ],
        }))}
        emptyView="No shared dashboards yet."
      />
    </Stack>
  );
}
