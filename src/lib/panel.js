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
//  - A linked key opens according to the caller's access (linkMode): 'view' = the read-only ticket view of
//    Reporting (organization with a dedicated user), 'jira' = the ticket in Jira (own Jira access),
//    'none' = not a link (no access).

export class PanelInputError extends Error {}

export const MAX_COMMENTS = 50;
export const LINK_MODES = ['view', 'jira', 'none'];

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
 * pr: { state: 'ok' | 'denied' | 'error', issues, message? } where issues are the linked PRs
 * the caller's access returned (with status and the planned-release field);
 * attachments: [{ filename, url }]; linkMode: how linked keys open ('view' | 'jira' | 'none').
 */
export function buildPanelData({ issue, linkedIssues, pr, attachments, settings, linkMode = 'none' }) {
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
    linkMode: LINK_MODES.includes(linkMode) ? linkMode : 'none',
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
            .map((i) => ({ key: i.key, statusName: statusOf(i), plannedReleaseText: releaseOf(i, settings) }))
        : [],
    linkedIrs: irs.map((i) => ({ key: i.key, statusName: statusOf(i) })),
    showLinkedPrSection: prKeys.size > 0,
    showLinkedIrSection: irs.some((i) => links.get(i.key)?.hasOutwardLink),
    prState: state,
    prMessage: state === 'ok' ? null : pr.message ?? null,
  };
}
