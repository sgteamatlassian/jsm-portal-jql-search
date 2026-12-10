import React, { useState } from 'react';
import { Button, Heading, Inline, Label, SectionMessage, Select, Stack, Text, Textfield } from '@forge/react';

const toList = (text) => text.split(',').map((s) => s.trim()).filter(Boolean);

/**
 * Admin: settings of the "Linked Requests" panel on portal requests (own Save button, saved via
 * `savePanelSettings`). customFields: null = not loaded, undefined = loading, array = loaded.
 */
export function PanelSection({ call, initial, projectOptions, customFields, loadCustomFields }) {
  const [panel, setPanel] = useState(initial);
  const [noLevels, setNoLevels] = useState(initial.noSecurityLevels.join(', '));
  const [publicLevels, setPublicLevels] = useState(initial.publicLevels.join(', '));
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState(null); // { error } | { saved: true }

  const set = (patch) => {
    setPanel((p) => ({ ...p, ...patch }));
    setDirty(true);
    setMsg(null);
  };
  const text = (id, label, value, onChange) => (
    <Stack space="space.050">
      <Label labelFor={id}>{label}</Label>
      <Textfield id={id} value={value} maxLength={255} onChange={(e) => onChange(e.target.value)} />
    </Stack>
  );

  const save = async () => {
    setSaving(true);
    setMsg(null);
    const res = await call('savePanelSettings', {
      panel: { ...panel, noSecurityLevels: toList(noLevels), publicLevels: toList(publicLevels) },
    });
    setSaving(false);
    if (res.error) return setMsg({ error: res.error });
    setPanel(res.panel);
    setNoLevels(res.panel.noSecurityLevels.join(', '));
    setPublicLevels(res.panel.publicLevels.join(', '));
    setDirty(false);
    setMsg({ saved: true });
  };

  const fieldOptions = [
    { value: '', label: 'None (hide the Release column)' },
    ...(customFields ?? []).map((f) => ({ value: f.id, label: `${f.name} (${f.id})` })),
  ];
  const fieldValue =
    fieldOptions.find((o) => o.value === panel.plannedReleaseField) ??
    { value: panel.plannedReleaseField, label: panel.plannedReleaseField };
  // Keep a stored project selectable even if it is not a service project on this site.
  const projectValue =
    projectOptions.find((o) => o.value === panel.serviceProjectKey) ??
    (panel.serviceProjectKey ? { value: panel.serviceProjectKey, label: `${panel.serviceProjectKey} (not a service project here)` } : null);

  return (
    <Stack space="space.100">
      <Heading size="small">Linked requests panel</Heading>
      <Text>
        Shown on every portal request: linked PR and IR tickets of requests in the service project below, plus the
        request's attachments. A PR is listed when it is linked outward and has no or a public security level, or
        linked inward and has no security level.
      </Text>
      <Stack space="space.050">
        <Label labelFor="panel-project">Service project</Label>
        <Select
          inputId="panel-project"
          options={projectOptions}
          value={projectValue}
          onChange={(v) => set({ serviceProjectKey: v?.value ?? '' })}
        />
      </Stack>
      {text('panel-pr-type', 'PR work type name', panel.prType, (prType) => set({ prType }))}
      {text('panel-ir-type', 'IR work type name', panel.irType, (irType) => set({ irType }))}
      <Stack space="space.050">
        <Label labelFor="panel-release">Planned release field (Release column of linked PRs)</Label>
        <Select
          inputId="panel-release"
          isLoading={customFields === undefined}
          placeholder={customFields === null ? 'Click to load custom fields…' : 'Search custom fields…'}
          options={fieldOptions}
          value={fieldValue}
          onFocus={loadCustomFields}
          onChange={(v) => set({ plannedReleaseField: v?.value ?? '' })}
        />
      </Stack>
      {text('panel-no-levels', 'Security levels treated as "no security level" (comma-separated)', noLevels, (v) => {
        setNoLevels(v);
        setDirty(true);
        setMsg(null);
      })}
      {text('panel-public-levels', 'Public security levels (comma-separated)', publicLevels, (v) => {
        setPublicLevels(v);
        setDirty(true);
        setMsg(null);
      })}
      <Inline space="space.100" alignBlock="center">
        <Button onClick={save} isDisabled={saving || !dirty}>
          Save panel settings
        </Button>
        {dirty && <Text>You have unsaved changes.</Text>}
      </Inline>
      {msg?.saved && (
        <SectionMessage appearance="success">
          <Text>Panel settings saved.</Text>
        </SectionMessage>
      )}
      {msg?.error && (
        <SectionMessage appearance="error">
          <Text>{msg.error}</Text>
        </SectionMessage>
      )}
    </Stack>
  );
}
