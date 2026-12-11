import React, { useState } from 'react';
import { Button, Inline, Label, SectionMessage, Select, Stack, Text } from '@forge/react';

/**
 * Admin: what the approved asset fields (e.g. "Product") offer the customers of one organization. Nothing is
 * configured here: the app follows the field contexts in Jira and the two asset schemas (see README). The
 * preview reads the saved configuration, so save first after approving a new field.
 */
export function AssetPreview({ fields, call, orgNames, needOrgs, unsaved }) {
  const [org, setOrg] = useState(null);
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null); // { error } | { org, projects, fields }

  if (!fields.length) return null;
  const orgOptions = (orgNames ?? []).map((o) => ({ label: o, value: o }));

  const show = async () => {
    setLoading(true);
    const res = await call('previewAssets', { org: org?.value });
    setLoading(false);
    setResult(res.error ? { error: res.error } : res);
  };

  return (
    <Stack space="space.150">
      <Text>
        Asset fields ({fields.map((f) => f.name).join(', ')}): customers get the assets of their organization as
        suggestions when they search by such a field. The app takes them from the field's contexts of the projects the
        organization can see ("Project Specific Select Field") or from the customer named like the organization ("SGSD
        Change Assets"). Nothing needs to be set up here; the preview shows what one organization gets.
      </Text>
      <Stack space="space.050">
        <Label labelFor="asset-preview-org">Organization</Label>
        <Select
          inputId="asset-preview-org"
          isLoading={orgNames === undefined}
          placeholder={orgNames === null ? 'Click to load organizations…' : 'Choose an organization…'}
          options={orgOptions}
          value={org}
          onFocus={needOrgs}
          onChange={(v) => setOrg(v ?? null)}
        />
      </Stack>
      <Inline space="space.100" alignBlock="center">
        <Button onClick={show} isDisabled={!org || loading}>
          {loading ? 'Reading…' : 'Show assets'}
        </Button>
        {unsaved && <Text>Save first: the preview uses the saved list of approved fields.</Text>}
      </Inline>
      {result?.error && (
        <SectionMessage appearance="error">
          <Text>{result.error}</Text>
        </SectionMessage>
      )}
      {result && !result.error && (
        <Stack space="space.100">
          <Text>
            {result.org}, projects: {result.projects.join(', ') || 'none'}
          </Text>
          {result.fields.map((f) => (
            <SectionMessage key={f.id} appearance={f.total ? 'information' : 'warning'} title={`${f.name} (${f.id})`}>
              <Text>
                {f.total
                  ? `${f.total} asset(s)${f.total > f.names.length ? `, the first ${f.names.length}` : ''}: ${f.names.join(', ')}`
                  : 'No assets for this organization.'}
              </Text>
              {f.from.length > 0 && <Text>From: {f.from.join('; ')}</Text>}
              {f.onlyType && <Text>Shown and suggested for the work type {f.onlyType} only.</Text>}
            </SectionMessage>
          ))}
          {result.fields.length === 0 && <Text>No asset field is saved as approved yet.</Text>}
        </Stack>
      )}
    </Stack>
  );
}
