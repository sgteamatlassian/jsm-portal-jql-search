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

/** One line per project the dedicated user grants ("KEY: levels"), then the browsable projects that are not used. */
function GrantList({ check }) {
  if (!check) return null;
  if (check.error) {
    return (
      <SectionMessage appearance="error">
        <Text>{check.error} Customers of this organization get an error until it is fixed.</Text>
      </SectionMessage>
    );
  }
  return (
    <SectionMessage appearance="information">
      <Stack space="space.050">
        <Text>
          {check.projects.length
            ? `The dedicated user is named in Browse Projects of ${check.projects.length} project(s). Customers of this organization also see these tickets (without a security level, or with one of the listed levels):`
            : 'The dedicated user is not named in Browse Projects of any project, so customers of this organization only see their own requests.'}
        </Text>
        {check.projects.map((p) => (
          <Text key={p.key}>
            {p.key}: {p.levels.length ? `no level, ${p.levels.join(', ')}` : 'only tickets without a security level'}
          </Text>
        ))}
        {(check.excluded ?? []).length > 0 && (
          <Text>
            Not used, although the user can browse them. To include a project, add the user itself to Browse
            Projects, or add it as an individual member of a project role that has Browse Projects:
          </Text>
        )}
        {(check.excluded ?? []).map((p) => (
          <Text key={`x-${p.key}`}>
            {p.key}: {p.reason}
          </Text>
        ))}
        {check.truncated && <Text>Only the first 200 projects are used.</Text>}
      </Stack>
    </SectionMessage>
  );
}

/** Problems found by "Check access" (own level missing, levels of other organizations visible). */
function WarningList({ check }) {
  if (!check?.warnings?.length) return null;
  return (
    <SectionMessage appearance="warning" title="Check the dedicated user's security levels">
      <Stack space="space.050">
        {check.warnings.map((w) => (
          <Text key={w}>{w}</Text>
        ))}
      </Stack>
    </SectionMessage>
  );
}

/**
 * Admin: organization → dedicated Jira user (own Save button, saved via `saveMappings`).
 * The dedicated user's Jira permissions decide which extra tickets the organization's customers see.
 */
export function MappingsSection({ call, initialMappings, orgNames, needOrgs, authorOrgs = [] }) {
  const [mappings, setMappings] = useState(initialMappings);
  const [draft, setDraft] = useState(null); // { id, org, email, token, isNew }
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState(null);
  const [saving, setSaving] = useState(false);
  const [checks, setChecks] = useState({}); // id -> summary | 'loading'

  const orgOptions = [...new Set([...(orgNames ?? []), ...(draft?.org ? [draft.org] : [])])]
    // Author organizations (e.g. SG) use their members' own Jira access and get no dedicated user.
    .filter((o) => !authorOrgs.includes(o))
    .filter((o) => o === draft?.org || !mappings.some((m) => m.org === o && m.id !== draft?.id))
    .map((o) => ({ value: o, label: o }));

  const touch = () => {
    setDirty(true);
    setMsg(null);
  };

  const applyDraft = () => {
    if (!draft.org) return setMsg({ appearance: 'error', text: 'Choose an organization.' });
    if (!draft.email.trim()) return setMsg({ appearance: 'error', text: "Enter the dedicated user's email address." });
    const stored = mappings.find((m) => m.id === draft.id);
    const emailChanged = stored && stored.email !== draft.email.trim().toLowerCase();
    if ((draft.isNew || emailChanged) && !draft.token.trim()) {
      return setMsg({ appearance: 'error', text: "Enter the dedicated user's API token." });
    }
    const m = { id: draft.id, org: draft.org, email: draft.email.trim().toLowerCase(), token: draft.token.trim() || undefined, pending: true };
    setMappings((list) => (list.some((x) => x.id === m.id) ? list.map((x) => (x.id === m.id ? { ...x, ...m } : x)) : [...list, m]));
    setDraft(null);
    touch();
  };

  const save = async () => {
    setSaving(true);
    const payload = mappings.map((m) => ({ id: m.id, org: m.org, email: m.email, token: m.token }));
    const res = await call('saveMappings', { orgMappings: payload });
    setSaving(false);
    if (res.error) return setMsg({ appearance: 'error', text: res.error });
    setMappings(res.orgMappings);
    setChecks({});
    setDirty(false);
    setMsg({ appearance: 'success', text: 'Mappings saved. Use "Check access" to see what each dedicated user can see.' });
  };

  const check = async (id) => {
    setChecks((c) => ({ ...c, [id]: 'loading' }));
    const res = await call('checkMapping', { id });
    setChecks((c) => ({ ...c, [id]: res.error ? { error: res.error, projects: [] } : res }));
  };

  return (
    <Stack space="space.200">
      <Heading size="small">Organization → dedicated user</Heading>
      <Text>
        Give an organization a dedicated Jira user (for example portal-acme@yourcompany.com). Control what it may
        see with normal Jira permissions: name the user in Browse Projects (directly, or as an individual member of
        a project role that has it) and use issue security levels. Projects the user only reaches through a group
        or because they are open to every licensed user are not used. Customers of the organization then see every
        ticket that user can see in those projects, on top of their own
        requests, in search, filters, dashboards, links and the Linked Requests panel, whether or not they have a
        Jira license. The user needs no access to the service project: the organization's own requests are found
        through their security level. Tickets without a portal page open in a read-only view inside the app.
        Author organizations (e.g. SG) don't get a dedicated user.
      </Text>
      <Text>
        Create an API token while logged in as the dedicated user (id.atlassian.com → Security → API tokens). The
        token is kept in the app's secret storage and is never shown again. Access taken away from the user applies
        within a minute, new access within 10 minutes. If the token stops working, the organization's customers get
        an error until it is replaced.
      </Text>

      <DynamicTable
        head={{
          cells: [
            { key: 'o', content: 'Organization' },
            { key: 'u', content: 'Dedicated user' },
            { key: 's', content: 'Status' },
            { key: 'a', content: '' },
          ],
        }}
        rows={mappings.map((m) => ({
          key: m.id,
          cells: [
            { key: 'o', content: m.org },
            { key: 'u', content: m.displayName ? `${m.displayName} (${m.email})` : m.email },
            {
              key: 's',
              content: m.pending ? <Lozenge appearance="moved">Not saved</Lozenge> : <Lozenge appearance="success">Token stored</Lozenge>,
            },
            {
              key: 'a',
              content: (
                <Inline space="space.050">
                  {!m.pending && (
                    <Button appearance="subtle" onClick={() => check(m.id)} isDisabled={checks[m.id] === 'loading'}>
                      {checks[m.id] === 'loading' ? 'Checking…' : 'Check access'}
                    </Button>
                  )}
                  <Button
                    appearance="subtle"
                    onClick={() => {
                      needOrgs();
                      setDraft({ id: m.id, org: m.org, email: m.email, token: '', isNew: false });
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
        emptyView="No dedicated users yet."
      />
      {mappings.map((m) => checks[m.id] && checks[m.id] !== 'loading' && (
        <Stack key={`c-${m.id}`} space="space.050">
          <Text weight="bold">{m.org}</Text>
          <GrantList check={checks[m.id]} />
          <WarningList check={checks[m.id]} />
        </Stack>
      ))}

      {!draft ? (
        <Inline>
          <Button
            onClick={() => {
              needOrgs();
              setDraft({ id: newId(), org: '', email: '', token: '', isNew: true });
            }}
          >
            Add dedicated user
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
              value={orgOptions.find((o) => o.value === draft.org) ?? null}
              onChange={(v) => setDraft((d) => ({ ...d, org: v?.value ?? '' }))}
            />
            <Label labelFor="map-email">Dedicated user's email</Label>
            <Textfield
              id="map-email"
              value={draft.email}
              maxLength={254}
              onChange={(e) => {
                const email = e.target.value;
                setDraft((d) => ({ ...d, email }));
              }}
            />
            <Label labelFor="map-token">API token{draft.isNew ? '' : ' (leave empty to keep the stored token)'}</Label>
            <Textfield
              id="map-token"
              type="password"
              value={draft.token}
              autoComplete="off"
              onChange={(e) => {
                const token = e.target.value;
                setDraft((d) => ({ ...d, token }));
              }}
            />
            <SectionMessage appearance="warning">
              <Text>
                Everything this user can see in Jira becomes visible to every customer of the organization. Use an
                account that is only used for this, and give it only the projects and security levels the
                organization should see.
              </Text>
            </SectionMessage>
            <Inline space="space.100">
              <Button appearance="primary" onClick={applyDraft}>
                {draft.isNew ? 'Add' : 'Update'}
              </Button>
              <Button appearance="subtle" onClick={() => setDraft(null)}>
                Cancel
              </Button>
            </Inline>
          </Stack>
        </Box>
      )}

      <Inline space="space.100" alignBlock="center">
        <Button appearance="primary" onClick={save} isDisabled={saving || !dirty}>
          {saving ? 'Checking tokens…' : 'Save mappings'}
        </Button>
        {dirty && <Text>Unsaved changes. Saving checks each new token with Jira.</Text>}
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
        Recommended dashboards are created by Jira admins in the portal (user menu → Reporting → New dashboard →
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
