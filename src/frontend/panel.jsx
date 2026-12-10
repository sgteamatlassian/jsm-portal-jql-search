import React, { useEffect, useState } from 'react';
import ForgeReconciler, { DynamicTable, Inline, Link, SectionMessage, Spinner, Stack, Text, useProductContext } from '@forge/react';
import { invoke } from '@forge/bridge';

const cell = (content, key = content) => ({ key, content });
const linkCell = (text, url) => cell(<Link href={url} openNewTab>{text}</Link>, text);
const head = (...titles) => ({ cells: titles.map((t) => ({ key: t.toLowerCase(), content: t, isSortable: true })) });

const Section = ({ title, children }) => (
  <Stack>
    <Text as="strong">{title}</Text>
    {children}
  </Stack>
);

/** "Linked Requests" on a portal request: linked PRs, linked IRs and the request's attachments. */
const Panel = () => {
  const context = useProductContext();
  const requestKey = context?.extension?.request?.key;
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!context) return; // still loading
    if (!requestKey) return setError('The app could not determine which portal request is open.');
    setError(null);
    invoke('panelData', { requestKey })
      .then((res) => (res.error ? setError(res.error) : setData(res)))
      .catch(() => setError('The app could not load the linked requests for this portal request.'));
  }, [context, requestKey]);

  if (error) {
    return (
      <SectionMessage appearance="error" title="Unable to load request details">
        <Text>{error}</Text>
      </SectionMessage>
    );
  }
  if (!data) {
    return (
      <Inline space="space.150" alignBlock="center">
        <Spinner />
        <Text>Loading linked requests and attachments.</Text>
      </Inline>
    );
  }

  const none = `No issue links found for ${data.request.issueTypeName} ${data.request.key}`;
  const prRows = data.linkedPrs.map((i) => ({
    key: i.key,
    cells: [linkCell(i.key, i.url), cell(i.statusName), ...(data.showRelease ? [cell(i.plannedReleaseText)] : [])],
  }));
  const irRows = data.linkedIrs.map((i) => ({ key: i.key, cells: [linkCell(i.key, i.url), cell(i.statusName)] }));
  const attachmentRows = data.attachments.map((a) => ({ key: a.url, cells: [linkCell(a.filename, a.url)] }));
  const nothing = !data.showLinkedPrSection && !data.showLinkedIrSection && !attachmentRows.length;

  return (
    <Stack space="space.150">
      {data.showLinkedPrSection && (
        <Section title="Linked PR">
          {prRows.length ? (
            <DynamicTable head={data.showRelease ? head('Key', 'Status', 'Release') : head('Key', 'Status')} rows={prRows} rowsPerPage={10} />
          ) : (
            <Text>{none}</Text>
          )}
        </Section>
      )}
      {data.showLinkedIrSection && (
        <Section title="Linked IR">
          {irRows.length ? <DynamicTable head={head('Key', 'Status')} rows={irRows} rowsPerPage={10} /> : <Text>{none}</Text>}
        </Section>
      )}
      {attachmentRows.length > 0 && (
        <Section title="Attachments">
          <DynamicTable head={head('Name')} rows={attachmentRows} rowsPerPage={10} />
        </Section>
      )}
      {nothing && <Text>No linked requests or attachments are available for this request.</Text>}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <Panel />
  </React.StrictMode>,
);
