import React, { useState } from 'react';
import { Button, DynamicTable, Heading, Inline, Label, SectionMessage, Select, Stack, Text } from '@forge/react';

const ALL = { value: '', label: 'All organizations' };
const HEAD = { cells: ['Time', 'Organization', 'Account', 'Access', 'Action', 'Ticket / search', 'Result'].map((c) => ({ key: c, content: c })) };

/** Admin: the access log (loaded on demand; entries are kept for 30 days). */
export function AuditSection({ call, orgNames, needOrgs }) {
  const [org, setOrg] = useState(ALL);
  const [log, setLog] = useState(null); // { entries, truncated }
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const load = async (picked = org) => {
    setLoading(true);
    setError(null);
    const res = await call('getAuditLog', { org: picked.value });
    setLoading(false);
    if (res.error) return setError(res.error);
    setLog(res);
  };

  const orgOptions = [ALL, ...(orgNames ?? []).map((o) => ({ value: o, label: o }))];
  const rows = (log?.entries ?? []).map((e, i) => ({
    key: `${e.at}-${i}`,
    cells: [
      { key: 'at', content: new Date(e.at).toLocaleString() },
      { key: 'org', content: e.org ?? '—' },
      { key: 'account', content: e.accountId ?? '—' },
      { key: 'mode', content: e.mode ?? '—' },
      { key: 'action', content: e.action },
      { key: 'target', content: e.target ?? '—' },
      { key: 'result', content: e.detail ? `${e.result}: ${e.detail}` : e.result },
    ],
  }));

  return (
    <Stack space="space.100">
      <Heading size="small">Access log</Heading>
      <Text>
        Who accessed what through an organization's dedicated user, and every change to the dedicated users. Entries
        are kept for 30 days and never contain tokens or email addresses. The same lines are in the app log ("AUDIT access").
      </Text>
      <Inline space="space.100" alignBlock="end">
        <Stack space="space.050">
          <Label labelFor="audit-org">Organization</Label>
          <Select
            inputId="audit-org"
            isLoading={orgNames === undefined}
            options={orgOptions}
            value={org}
            onFocus={needOrgs}
            onChange={(v) => {
              const picked = v ?? ALL;
              setOrg(picked);
              if (log) load(picked);
            }}
          />
        </Stack>
        <Button onClick={() => load()} isDisabled={loading}>
          {loading ? 'Loading…' : log ? 'Refresh' : 'Show access log'}
        </Button>
      </Inline>
      {error && (
        <SectionMessage appearance="error">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      {log && <DynamicTable head={HEAD} rows={rows} rowsPerPage={20} emptyView="No entries." />}
      {log?.truncated && <Text>Only the newest entries are shown.</Text>}
    </Stack>
  );
}
