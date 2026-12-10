// "Linked Requests" panel on a portal request: pure helpers, no Forge imports, unit-testable.
//
// Rules:
//  - Only requests of the configured service project show linked tickets; attachments always show.
//  - PR and IR rows include linked tickets from both link directions.
//  - Linked PRs are read with the caller's access (lib/access.js): as the organization's dedicated user, or
//    with the caller's own Jira permissions. Jira decides which PRs come back; the former link-direction and
//    "None"/"Public" level rule is gone, and with it the two level settings.
//  - Without access the PR section shows "Access denied."; if the dedicated user fails, an error.
//  - IRs and attachments do not depend on the access mode. The IR section shows only when at least one
//    outward IR exists.

import { adfToText, customCell } from './dashboards.js';

export class PanelInputError extends Error {}

export const MAX_COMMENTS = 50;
const MAX_COMMENT_TEXT = 5000;
const MAX_DESCRIPTION = 20000;

const MAX_NAME = 255;
const FIELD_ID = /^customfield_\d+$/;

/** Used until an admin saves the panel settings. The planned-release field differs per site, so it has no default. */
export const DEFAULT_PANEL_SETTINGS = Object.freeze({
  serviceProjectKey: 'SGSD',
  prType: 'PR',
  irType: 'IR',
  plannedReleaseField: '',
});

/** Panel settings of a stored config, with defaults for anything missing. */
export function panelSettingsOf(config) {
  const p = config?.panel ?? {};
  return {
    serviceProjectKey: typeof p.serviceProjectKey === 'string' ? p.serviceProjectKey : DEFAULT_PANEL_SETTINGS.serviceProjectKey,
    prType: p.prType || DEFAULT_PANEL_SETTINGS.prType,
    irType: p.irType || DEFAULT_PANEL_SETTINGS.irType,
    plannedReleaseField: FIELD_ID.test(p.plannedReleaseField ?? '') ? p.plannedReleaseField : '',
  };
}

function name(value, what) {
  const s = String(value ?? '').trim();
  if (!s) throw new PanelInputError(`${what} is required.`);
  if (s.length > MAX_NAME) throw new PanelInputError(`${what} is too long.`);
  return s;
}

/** Validate panel settings from the admin page. */
export function normalisePanelSettings(input, { knownProjectKeys, knownFieldIds }) {
  const serviceProjectKey = String(input?.serviceProjectKey ?? '').trim();
  if (!knownProjectKeys.includes(serviceProjectKey)) throw new PanelInputError('Choose an existing service project.');
  const plannedReleaseField = String(input?.plannedReleaseField ?? '').trim();
  if (plannedReleaseField && (!FIELD_ID.test(plannedReleaseField) || !knownFieldIds.includes(plannedReleaseField))) {
    throw new PanelInputError('Choose an existing custom field for the planned release.');
  }
  return {
    serviceProjectKey,
    prType: name(input?.prType, 'The PR work type name'),
    irType: name(input?.irType, 'The IR work type name'),
    plannedReleaseField,
  };
}

/** Tickets linked to `issue`, one entry per key: [{ key, hasInwardLink, hasOutwardLink }]. */
export function collectIssueLinks(issue) {
  const byKey = new Map();
  const mark = (key, direction) => {
    if (!key || key === issue.key) return;
    const entry = byKey.get(key) ?? { key, hasInwardLink: false, hasOutwardLink: false };
    entry[direction] = true;
    byKey.set(key, entry);
  };
  for (const link of issue?.fields?.issuelinks ?? []) {
    mark(link.inwardIssue?.key, 'hasInwardLink');
    mark(link.outwardIssue?.key, 'hasOutwardLink');
  }
  return [...byKey.values()];
}

const typeOf = (issue) => issue?.fields?.issuetype?.name ?? '';
const statusOf = (issue) => issue?.fields?.status?.name ?? '';
const releaseOf = (issue, settings) =>
  settings.plannedReleaseField ? issue?.fields?.[settings.plannedReleaseField]?.value || 'pending' : null;

/** Keys of the linked tickets that are PRs (linkedIssues: read as the app, with issuetype). */
export function linkedPrKeys(linkedIssues, settings) {
  return linkedIssues.filter((i) => typeOf(i) === settings.prType).map((i) => i.key);
}

/**
 * What the panel shows for one request.
 * issue: the request with issuetype, project, issuelinks (read as the app);
 * linkedIssues: all linked tickets with issuetype and status (read as the app; used for IRs and to know
 * whether a PR is linked);
 * pr: { state: 'ok' | 'denied' | 'error', issues, message?, openInJira? } where issues are the linked PRs
 * the caller's access returned (with status and the planned-release field);
 * attachments: [{ filename, url }].
 */
export function buildPanelData({ issue, linkedIssues, pr, attachments, settings }) {
  const projectKey = issue?.fields?.project?.key ?? '';
  const request = { key: issue.key, issueTypeName: typeOf(issue), projectKey };
  const showRelease = Boolean(settings.plannedReleaseField);
  const empty = {
    request,
    linkedPrs: [],
    linkedIrs: [],
    attachments,
    showLinkedPrSection: false,
    showLinkedIrSection: false,
    showRelease,
    prState: 'ok',
    prMessage: null,
  };
  if (projectKey !== settings.serviceProjectKey) return empty;

  const links = new Map(collectIssueLinks(issue).map((l) => [l.key, l]));
  const prKeys = new Set(linkedPrKeys(linkedIssues, settings));
  const irs = linkedIssues.filter((i) => typeOf(i) === settings.irType);
  const state = pr?.state ?? 'ok';
  return {
    ...empty,
    // Only tickets that are linked to this request and are PRs, whatever the access returned.
    linkedPrs:
      state === 'ok'
        ? (pr?.issues ?? [])
            .filter((i) => prKeys.has(i.key) && typeOf(i) === settings.prType)
            .map((i) => ({ key: i.key, statusName: statusOf(i), plannedReleaseText: releaseOf(i, settings), openInJira: Boolean(pr.openInJira) }))
        : [],
    linkedIrs: irs.map((i) => ({ key: i.key, url: `/browse/${i.key}`, statusName: statusOf(i) })),
    showLinkedPrSection: prKeys.size > 0,
    showLinkedIrSection: irs.some((i) => links.get(i.key)?.hasOutwardLink),
    prState: state,
    prMessage: state === 'ok' ? null : pr.message ?? null,
  };
}

/**
 * Comments customers may read: no visibility restriction (role or group) and, on service project tickets,
 * not internal. Newest first, at most MAX_COMMENTS, as plain text.
 */
export function visibleComments(comments) {
  return (comments ?? [])
    .filter((c) => c && !c.visibility && c.jsdPublic !== false)
    .map((c) => ({
      author: c.author?.displayName ?? 'Unknown',
      created: c.created ?? null,
      text: adfToText(c.body).trim().slice(0, MAX_COMMENT_TEXT),
    }))
    .filter((c) => c.text)
    .sort((a, b) => String(b.created ?? '').localeCompare(String(a.created ?? '')))
    .slice(0, MAX_COMMENTS);
}

const names = (list) => (list ?? []).map((x) => x?.name).filter(Boolean).join(', ');

/** Jira fields the ticket view needs. customFields: the admin-approved fields [{ id, name }]. */
export function ticketFields(settings, customFields) {
  return [
    'summary', 'status', 'issuetype', 'priority', 'created', 'updated', 'resolutiondate', 'resolution', 'assignee',
    'reporter', 'fixVersions', 'components', 'labels', 'description', 'project',
    ...(settings.plannedReleaseField ? [settings.plannedReleaseField] : []),
    ...customFields.map((c) => c.id),
  ];
}

/** Read-only view of one linked PR. */
export function ticketView({ issue, comments, settings, customFields, openInJira }) {
  const f = issue.fields ?? {};
  return {
    key: issue.key,
    summary: f.summary ?? '',
    typeName: typeOf(issue),
    statusName: statusOf(issue),
    project: f.project?.name ?? '',
    fields: [
      ['Planned release', releaseOf(issue, settings)],
      ['Priority', f.priority?.name],
      ['Assignee', f.assignee?.displayName ?? 'Unassigned'],
      ['Reporter', f.reporter?.displayName],
      ['Created', f.created, 'date'],
      ['Updated', f.updated, 'date'],
      ['Resolved', f.resolutiondate, 'date'],
      ['Resolution', f.resolution?.name],
      ['Fix versions', names(f.fixVersions)],
      ['Components', names(f.components)],
      ['Labels', (f.labels ?? []).join(', ')],
      ...customFields.filter((c) => c.id !== settings.plannedReleaseField).map((c) => [c.name, customCell(f[c.id])]),
    ]
      .filter(([, value]) => value)
      .map(([label, value, kind]) => ({ label, value, kind: kind ?? null })),
    description: f.description ? adfToText(f.description).trim().slice(0, MAX_DESCRIPTION) : '',
    comments: visibleComments(comments),
    url: openInJira ? `/browse/${issue.key}` : null,
  };
}
