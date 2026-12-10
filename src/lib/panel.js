// "Linked Requests" panel on a portal request: pure helpers, no Forge imports, unit-testable.
//
// Rules (unchanged from the former scigames-jira-extensions panel):
//  - Only requests of the configured service project show linked tickets; attachments always show.
//  - PR and IR rows include linked tickets from both link directions.
//  - A PR shows when it is linked outward and has no or a public security level, or when it is linked
//    inward and has no security level.
//  - The IR section shows only when at least one outward IR exists.

export class PanelInputError extends Error {}

const MAX_NAME = 255;
const MAX_LEVELS = 20;
const FIELD_ID = /^customfield_\d+$/;

/** Used until an admin saves the panel settings. The planned-release field differs per site, so it has no default. */
export const DEFAULT_PANEL_SETTINGS = Object.freeze({
  serviceProjectKey: 'SGSD',
  prType: 'PR',
  irType: 'IR',
  plannedReleaseField: '',
  noSecurityLevels: ['None'],
  publicLevels: ['Public'],
});

/** Panel settings of a stored config, with defaults for anything missing. */
export function panelSettingsOf(config) {
  const p = config?.panel ?? {};
  return {
    serviceProjectKey: typeof p.serviceProjectKey === 'string' ? p.serviceProjectKey : DEFAULT_PANEL_SETTINGS.serviceProjectKey,
    prType: p.prType || DEFAULT_PANEL_SETTINGS.prType,
    irType: p.irType || DEFAULT_PANEL_SETTINGS.irType,
    plannedReleaseField: FIELD_ID.test(p.plannedReleaseField ?? '') ? p.plannedReleaseField : '',
    noSecurityLevels: Array.isArray(p.noSecurityLevels) ? p.noSecurityLevels : [...DEFAULT_PANEL_SETTINGS.noSecurityLevels],
    publicLevels: Array.isArray(p.publicLevels) ? p.publicLevels : [...DEFAULT_PANEL_SETTINGS.publicLevels],
  };
}

function name(value, what) {
  const s = String(value ?? '').trim();
  if (!s) throw new PanelInputError(`${what} is required.`);
  if (s.length > MAX_NAME) throw new PanelInputError(`${what} is too long.`);
  return s;
}

function levelList(value, what) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new PanelInputError(`${what}: invalid list.`);
  const names = [...new Set(value.map((v) => String(v ?? '').trim()).filter(Boolean))];
  if (names.length > MAX_LEVELS) throw new PanelInputError(`${what}: at most ${MAX_LEVELS} names.`);
  if (names.some((n) => n.length > MAX_NAME)) throw new PanelInputError(`${what}: a name is too long.`);
  return names;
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
    noSecurityLevels: levelList(input?.noSecurityLevels, 'Levels treated as no security level'),
    publicLevels: levelList(input?.publicLevels, 'Public security levels'),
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
const issueUrl = (key) => `/browse/${key}`;

function isPrVisible(issue, link, settings) {
  if (!link) return false;
  const level = issue?.fields?.security?.name ?? null;
  const none = !level || settings.noSecurityLevels.includes(level);
  const open = none || settings.publicLevels.includes(level);
  return (link.hasOutwardLink && open) || (link.hasInwardLink && none);
}

/**
 * What the panel shows for one request.
 * issue: the request with issuetype, project, issuelinks; linkedIssues: the linked tickets with issuetype,
 * status, security and the planned-release field; attachments: [{ filename, url }].
 */
export function buildPanelData({ issue, linkedIssues, attachments, settings }) {
  const projectKey = issue?.fields?.project?.key ?? '';
  const request = { key: issue.key, issueTypeName: typeOf(issue), projectKey };
  const showRelease = Boolean(settings.plannedReleaseField);
  const empty = { request, linkedPrs: [], linkedIrs: [], attachments, showLinkedPrSection: false, showLinkedIrSection: false, showRelease };
  if (projectKey !== settings.serviceProjectKey) return empty;

  const links = new Map(collectIssueLinks(issue).map((l) => [l.key, l]));
  const prs = linkedIssues.filter((i) => typeOf(i) === settings.prType);
  const irs = linkedIssues.filter((i) => typeOf(i) === settings.irType);
  return {
    ...empty,
    linkedPrs: prs
      .filter((i) => isPrVisible(i, links.get(i.key), settings))
      .map((i) => ({
        key: i.key,
        url: issueUrl(i.key),
        statusName: statusOf(i),
        plannedReleaseText: showRelease ? i.fields?.[settings.plannedReleaseField]?.value || 'pending' : null,
      })),
    linkedIrs: irs.map((i) => ({ key: i.key, url: issueUrl(i.key), statusName: statusOf(i) })),
    showLinkedPrSection: prs.length > 0,
    showLinkedIrSection: irs.some((i) => links.get(i.key)?.hasOutwardLink),
  };
}
