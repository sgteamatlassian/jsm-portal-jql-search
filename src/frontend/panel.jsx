import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Button,
  DynamicTable,
  Heading,
  Inline,
  Link,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  ModalTransition,
  SectionMessage,
  Spinner,
  Stack,
  Text,
  useProductContext,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const cell = (content, key = content) => ({ key, content });
const linkCell = (text, url) => cell(<Link href={url} openNewTab>{text}</Link>, text);
const head = (...titles) => ({ cells: titles.map((t) => ({ key: t.toLowerCase(), content: t, isSortable: true })) });
const date = (value) => (value ? new Date(value).toLocaleString() : '');
const lines = (text) => text.split('\n').filter((l) => l.trim());

const Section = ({ title, children }) => (
  <Stack>
    <Text as="strong">{title}</Text>
    {children}
  </Stack>
);

/** Read-only view of a linked PR: fields, description and the comments customers may read. */
const Ticket = ({ ticket }) => (
  <Stack space="space.200">
    <Text>
      {[ticket.typeName, ticket.statusName, ticket.project].filter(Boolean).join(' · ')}
    </Text>
    <Stack space="space.050">
      {ticket.fields.map((f) => (
        <Inline key={f.label} space="space.100">
          <Text weight="bold">{f.label}:</Text>
          <Text>{f.kind === 'date' ? date(f.value) : f.value}</Text>
        </Inline>
      ))}
    </Stack>
    <Stack space="space.050">
      <Heading size="xsmall">Description</Heading>
      {ticket.description ? lines(ticket.description).map((l, i) => <Text key={i}>{l}</Text>) : <Text>No description.</Text>}
    </Stack>
    <Stack space="space.100">
      <Heading size="xsmall">Comments</Heading>
      {ticket.comments.length === 0 && <Text>No comments.</Text>}
      {ticket.comments.map((c, i) => (
        <Stack key={i} space="space.025">
          <Text weight="bold">
            {c.author} · {date(c.created)}
          </Text>
          {lines(c.text).map((l, j) => (
            <Text key={j}>{l}</Text>
          ))}
        </Stack>
      ))}
    </Stack>
  </Stack>
);

/** Dialog for one linked PR; loads it when opened. */
const TicketDialog = ({ requestKey, ticketKey, onClose }) => {
  const [ticket, setTicket] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    invoke('panelTicket', { requestKey, key: ticketKey })
      .then((res) => (res.error ? setError(res.error) : setTicket(res)))
      .catch(() => setError('The ticket could not be loaded.'));
  }, [requestKey, ticketKey]);

  return (
    <Modal onClose={onClose} width="large">
      <ModalHeader>
        <ModalTitle>{ticket ? `${ticket.key}: ${ticket.summary}` : ticketKey}</ModalTitle>
      </ModalHeader>
      <ModalBody>
        {error && (
          <SectionMessage appearance="error">
            <Text>{error}</Text>
          </SectionMessage>
        )}
        {!error && !ticket && <Spinner />}
        {ticket && <Ticket ticket={ticket} />}
      </ModalBody>
      <ModalFooter>
        {ticket?.url && (
          <Link href={ticket.url} openNewTab>
            Open in Jira
          </Link>
        )}
        <Button onClick={onClose}>Close</Button>
      </ModalFooter>
    </Modal>
  );
};

/** "Linked Requests" on a portal request: linked PRs, linked IRs and the request's attachments. */
const Panel = () => {
  const context = useProductContext();
  const requestKey = context?.extension?.request?.key;
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [openKey, setOpenKey] = useState(null);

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
    cells: [
      cell(
        <Button appearance="subtle" spacing="compact" onClick={() => setOpenKey(i.key)}>
          {i.key}
        </Button>,
        i.key,
      ),
      cell(i.statusName),
      ...(data.showRelease ? [cell(i.plannedReleaseText)] : []),
    ],
  }));
  const irRows = data.linkedIrs.map((i) => ({ key: i.key, cells: [linkCell(i.key, i.url), cell(i.statusName)] }));
  const attachmentRows = data.attachments.map((a) => ({ key: a.url, cells: [linkCell(a.filename, a.url)] }));
  const nothing = !data.showLinkedPrSection && !data.showLinkedIrSection && !attachmentRows.length;

  return (
    <Stack space="space.150">
      {data.showLinkedPrSection && (
        <Section title="Linked PR">
          {data.prState !== 'ok' ? (
            <SectionMessage appearance={data.prState === 'denied' ? 'warning' : 'error'}>
              <Text>{data.prMessage}</Text>
            </SectionMessage>
          ) : prRows.length ? (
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
      <ModalTransition>
        {openKey && <TicketDialog requestKey={requestKey} ticketKey={openKey} onClose={() => setOpenKey(null)} />}
      </ModalTransition>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <Panel />
  </React.StrictMode>,
);
