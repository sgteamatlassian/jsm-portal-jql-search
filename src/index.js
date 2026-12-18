import Resolver from '@forge/resolver';
import api, { assumeTrustedRoute, route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { createHash, randomUUID } from 'crypto';
import {
  buildRestrictedJql,
  isIssueVisible,
  JqlRejectedError,
  matchingLevelNames,
  quoteJql,
} from './lib/jql.js';
import {
  FilterInputError,
  isPresetVisible,
  MAX_FILTERS_PER_USER,
  mergeSharedFilters,
  normaliseFilter,
  normalisePresets,
} from './lib/filters.js';
import {
  CHART_ISSUE_CAP,
  computeGadget,
  distinctValues,
  GadgetInputError,
  normaliseGadgets,
  requiredFields,
  STANDARD_FIELDS,
} from './lib/charts.js';
import {
  browseGrant,
  browseHolders,
  buildScopeRules,
  grantsFromPermissions,
  MappingInputError,
  mappingWarnings,
  MAX_GRANT_PROJECTS,
  normaliseOrgMappings,
  scopeProjectKeys,
} from './lib/mapping.js';
import {
  availableColumns,
  adfToText,
  cellValue,
  customCell,
  DashboardInputError,
  assetValueNames,
  linkedIssueDetails,
  linkedIssues,
  MAX_DASHBOARDS_PER_USER,
  MAX_SHARED_DASHBOARDS,
  normaliseDashboard,
  normaliseTable,
  orderByFor,
  tableFields,
} from './lib/dashboards.js';
import {
  authorOrgsOf,
  canManagePublished,
  effectiveOrgs,
  isAuthor,
  MAX_PUBLISHED,
  normaliseTargets,
  PublishInputError,
  publishedFor,
  shareModeOf,
} from './lib/publishing.js';
import { panelSettingsOf } from './lib/panel.js';
import { registerPanel } from './panel.js';
import {
  credentialsOf,
  fetchWithCredentials,
  forgetAccessToken,
  identifyCredential,
  ReadUserError,
  requestAsReadUser,
  requestWithCredentials as getAsDedicatedUser,
  secretKey,
  tokenKey,
} from './read-user.js';
import { AUTH_OAUTH, authOf, missingScopes, REQUIRED_SCOPES, VIA_GATEWAY, viaOf } from './lib/credentials.js';
import { canComment, commentAdf, CommentInputError, normaliseCommentText } from './lib/comments.js';
import { editorToAdf, RichTextError } from './lib/adf.js';
import { audit, readAudit } from './audit.js';
import { MODE, READ_USER_FAILED_MESSAGE, resolveAccess } from './lib/access.js';
import { MAX_COMMENTS } from './lib/panel.js';
import {
  adfToBlocks,
  commentViews,
  fileSize,
  MAX_COMMENTS_SCANNED,
  MAX_FILE_BYTES,
  PIECE_BYTES,
  pieceCount,
  pieceRange,
  MAX_INLINE_IMAGES,
  portalAttachmentIds,
  PREVIEW_DIRECT_BYTES,
  visibleAttachments,
} from './lib/attachments.js';
import { buildSuggestData } from './lib/suggest.js';
import {
  ASSET_FIELD_TYPE,
  assetIds,
  blankOtherWorkTypes,
  changeAql,
  CHANGE_WORK_TYPE,
  changeIdsAql,
  contextNamesFor,
  idsAql,
  MAX_ASSET_VALUES,
  nameAssetValues,
  selectQueries,
  usedAssetIds,
} from './lib/assets.js';

const ADMIN_MODULE_KEY = 'jql-portal-admin';
const CONFIG_KEY = 'config';
const PRESETS_KEY = 'preset-filters';
const PUBLISHED_KEY = 'published-filters'; // [{ id, name, jql, gadgets, targets, ownerAccountId, ownerName, ownerOrgs, updated }]
const userFiltersKey = (accountId) => `user-filters:${accountId}`;
const orgFiltersKey = (orgName) => `org-filters:${createHash('sha256').update(orgName).digest('hex')}`;
const PAGE_SIZE = 50;
const CACHE_TTL_MS = 5 * 60 * 1000;
const REQUEST_TYPE_FIELD_TYPE = 'com.atlassian.servicedesk:vp-origin';

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

class UserFacingError extends Error {}
/** An organization's dedicated user could not be used. There is no fallback to other access. */
class ReadUserFailedError extends UserFacingError {}

const cache = new Map();
async function cached(key, loader) {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = await loader();
  cache.set(key, { value, expires: Date.now() + CACHE_TTL_MS });
  return value;
}

async function readJson(res, what) {
  if (res.ok) return res.status === 204 ? null : res.json();
  const body = await res.text();
  const err = new Error(`${what} failed: HTTP ${res.status} ${body.slice(0, 500)}`);
  err.status = res.status;
  err.body = body;
  throw err;
}

async function getConfig() {
  return (await kvs.get(CONFIG_KEY)) ?? { projectKeys: [] };
}

// ---------------------------------------------------------------------------
// Jira / JSM lookups
// ---------------------------------------------------------------------------

/**
 * Names of the JSM organizations the calling customer belongs to.
 * Asked as the user first: for a customer, JSM lists only their own
 * organizations. The accountId filter (asApp) is a fallback; JSM documents it
 * as requiring an agent license.
 */
async function collect(requester, pathFor) {
  const names = [];
  for (let start = 0; ; start += 50) {
    const res = await requester.requestJira(pathFor(start), { headers: { Accept: 'application/json' } });
    const page = await readJson(res, 'List organizations');
    names.push(...page.values.map((o) => o.name));
    if (page.isLastPage || page.values.length === 0) return names;
  }
}

/** All JSM organization names (admin page). */
function getAllOrgNames() {
  return cached('allOrgs', () =>
    collect(api.asApp(), (start) => route`/rest/servicedeskapi/organization?start=${start}&limit=50`),
  );
}

async function getAccountType(accountId) {
  const res = await api.asApp().requestJira(route`/rest/api/3/user?accountId=${accountId}`, {
    headers: { Accept: 'application/json' },
  });
  return (await readJson(res, 'Get user')).accountType; // 'customer' | 'atlassian' | 'app'
}

/**
 * Organizations the caller is a MEMBER of.
 * - Customer accounts: the unfiltered list asked as the user only contains their own orgs.
 * - Any other account (agents, admins): the unfiltered list contains ALL orgs, so it is never
 *   used; only the explicit accountId filter is. If that fails, the caller gets no orgs.
 */
async function getCustomerOrgNames(accountId) {
  const byAccountId = (requester) =>
    collect(
      requester,
      (start) => route`/rest/servicedeskapi/organization?start=${start}&limit=50&accountId=${accountId}`,
    );

  if ((await getAccountType(accountId)) === 'customer') {
    try {
      return await collect(
        api.asUser(),
        (start) => route`/rest/servicedeskapi/organization?start=${start}&limit=50`,
      );
    } catch (e) {
      console.warn('asUser organization lookup failed for customer, trying accountId filter', e.message);
    }
  }
  try {
    return await byAccountId(api.asApp());
  } catch (e) {
    console.warn('asApp accountId lookup failed, trying asUser accountId filter', e.message);
    return byAccountId(api.asUser());
  }
}

/** All issue security level names on the site. */
function getAllSecurityLevelNames() {
  return cached('securityLevels', async () => {
    try {
      const names = [];
      for (let startAt = 0; ; startAt += 100) {
        const res = await api.asApp().requestJira(
          route`/rest/api/3/issuesecurityschemes/level?startAt=${startAt}&maxResults=100`,
          { headers: { Accept: 'application/json' } },
        );
        const page = await readJson(res, 'List security levels');
        names.push(...page.values.map((l) => l.name));
        if (page.isLast || page.values.length === 0) return names;
      }
    } catch (e) {
      console.warn('Paged security level API failed, using legacy API', e.message);
      const res = await api.asApp().requestJira(route`/rest/api/3/issuesecurityschemes`, {
        headers: { Accept: 'application/json' },
      });
      const { issueSecuritySchemes = [] } = await readJson(res, 'List security schemes');
      const names = [];
      for (const scheme of issueSecuritySchemes) {
        const r = await api.asApp().requestJira(route`/rest/api/3/issuesecurityschemes/${scheme.id}`, {
          headers: { Accept: 'application/json' },
        });
        const detail = await readJson(r, 'Get security scheme');
        names.push(...(detail.levels ?? []).map((l) => l.name));
      }
      return names;
    }
  });
}

/** Map of projectKey -> service desk id (for portal links). */
function getServiceDesks() {
  return cached('serviceDesks', async () => {
    const desks = [];
    for (let start = 0; ; start += 50) {
      const res = await api.asApp().requestJira(
        route`/rest/servicedeskapi/servicedesk?start=${start}&limit=50`,
        { headers: { Accept: 'application/json' } },
      );
      const page = await readJson(res, 'List service desks');
      desks.push(...page.values.map((d) => ({ id: d.id, projectKey: d.projectKey, projectName: d.projectName })));
      if (page.isLastPage || page.values.length === 0) return desks;
    }
  });
}

function getBaseUrl() {
  return cached('baseUrl', async () => {
    const res = await api.asApp().requestJira(route`/rest/api/3/serverInfo`, {
      headers: { Accept: 'application/json' },
    });
    return (await readJson(res, 'Server info')).baseUrl.replace(/\/$/, '');
  });
}

function getRequestTypeFieldId() {
  return cached('requestTypeField', async () => {
    const res = await api.asApp().requestJira(route`/rest/api/3/field`, {
      headers: { Accept: 'application/json' },
    });
    const fields = await readJson(res, 'List fields');
    return fields.find((f) => f.schema?.custom === REQUEST_TYPE_FIELD_TYPE)?.id ?? null;
  });
}

const MAX_ICON_BYTES = 64 * 1024;

/**
 * Work item type icon as a data: URI, fetched with app permissions (portal customers may not be
 * allowed to load Jira's icon URLs themselves). Cached per URL; returns null on any problem.
 */
function getIconDataUri(iconUrl) {
  return cached(`icon:${iconUrl}`, async () => {
    try {
      const u = new URL(iconUrl);
      const base = new URL(await getBaseUrl());
      // asApp responses link icons through the API gateway: https://api.atlassian.com/ex/jira/<cloudId>/rest/...
      const gateway = u.host === 'api.atlassian.com' && /^\/ex\/jira\/[^/]+(\/.*)$/.exec(u.pathname);
      let path;
      if (gateway) path = gateway[1];
      else if (u.host === base.host) path = u.pathname;
      else {
        console.warn(`icon skipped: host ${u.host}`);
        return null; // only icons served by this Jira site
      }
      if (!path.startsWith('/rest/') && !path.startsWith('/images/') && !path.startsWith('/secure/')) {
        console.warn(`icon skipped: path ${path}`);
        return null;
      }
      const res = await api.asApp().requestJira(assumeTrustedRoute(`${path}${u.search}`), {
        headers: { Accept: 'image/svg+xml,image/png,image/*' },
      });
      if (!res.ok) {
        console.warn(`icon fetch HTTP ${res.status} for ${u.pathname}`);
        return null;
      }
      const type = (res.headers.get('content-type') ?? 'image/png').split(';')[0];
      if (!type.startsWith('image/')) {
        console.warn(`icon not an image: ${type}`);
        return null;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_ICON_BYTES) {
        console.warn(`icon too large: ${buf.length} bytes`);
        return null;
      }
      return `data:${type};base64,${buf.toString('base64')}`;
    } catch (e) {
      console.warn('icon fetch failed', e.message);
      return null;
    }
  });
}

/** All custom fields (cached), for the admin chart-field picker. */
function getCustomFields() {
  return cached('customFields', async () => {
    const res = await api.asApp().requestJira(route`/rest/api/3/field`, {
      headers: { Accept: 'application/json' },
    });
    const fields = await readJson(res, 'List fields');
    return fields
      .filter((f) => f.custom && f.schema?.custom !== REQUEST_TYPE_FIELD_TYPE)
      .map((f) => ({ id: f.id, name: f.name, type: f.schema?.custom ?? f.schema?.type ?? '' }))
      .sort((a, b) => a.name.localeCompare(b.name));
  });
}

async function assertJiraAdmin(req) {
  if (req.context.moduleKey !== ADMIN_MODULE_KEY) {
    throw new UserFacingError('Not allowed from this location.');
  }
  const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`, {
    headers: { Accept: 'application/json' },
  });
  const perms = await readJson(res, 'Check permissions');
  if (!perms.permissions?.ADMINISTER?.havePermission) {
    throw new UserFacingError('Only Jira administrators can change this configuration.');
  }
}

// ---------------------------------------------------------------------------
// Resolver functions
// ---------------------------------------------------------------------------

const resolver = new Resolver();

/**
 * Visibility scope of the caller: allowed projects + security levels named like their organizations.
 * Returns { rules } (see lib/mapping.js buildScopeRules); rules may be empty (= nothing visible).
 */
/**
 * Organizations a request runs with: the caller's own, or, for authors (e.g. SG) using view-as,
 * exactly the chosen organization. Every view-as use is written to the app log (audit trail).
 */
async function resolveOrgs(accountId, viewAs, what) {
  const [callerOrgNames, config] = await Promise.all([getCustomerOrgNames(accountId), getConfig()]);
  const authorOrgs = authorOrgsOf(config);
  const allOrgNames = viewAs ? await getAllOrgNames() : [];
  const result = effectiveOrgs({ viewAs, callerOrgNames, authorOrgs, allOrgNames });
  if (result.viewingAs) {
    console.info(`AUDIT view-as: account ${accountId} ran "${what}" as organization "${result.viewingAs}"`);
  }
  return { ...result, callerOrgNames, isAuthor: isAuthor(callerOrgNames, authorOrgs) };
}

async function getScope(req, viewAs, what = 'search', target = null) {
  const { accountId } = req.context;
  if (!accountId) throw new UserFacingError('Please log in to search.');
  const config = await getConfig();
  const { projectKeys = [] } = config;
  if (!projectKeys.length && !dedicatedMappings(config).length) {
    throw new UserFacingError('Search is not configured yet. Please contact your administrator.');
  }
  const { orgs, viewingAs, callerOrgNames } = await resolveOrgs(accountId, viewAs, what);
  const { access, mapping } = await getCallerAccess(req, viewingAs, callerOrgNames);
  if (access.mode === MODE.READ_USER) {
    // The organization has a dedicated user. One search, run as the app, covers both parts:
    //  - the organization's own requests: the classic rule (the dedicated user needs no access to the service projects)
    //  - everything else the dedicated user can see: rules derived from its projects and security levels.
    // Tickets found through the second part are checked against Jira as the dedicated user (verifyAsReadUser).
    const entry = { accountId, org: access.org, mode: access.mode, action: what, target };
    await audit(entry);
    const scope = { mapping, auditEntry: entry, baseProjects: projectKeys };
    const [grants, allLevels] = await Promise.all([getGrantRules(scope), getAllSecurityLevelNames()]);
    const rules = buildScopeRules({
      orgs: [access.org],
      baseProjectKeys: projectKeys,
      allLevelNames: allLevels,
      grantsByOrg: { [access.org]: grants },
    });
    console.info(`scope: dedicated user of 1 org, ${rules.length} rule(s), ${scopeProjectKeys(rules).length} project(s)`);
    return { ...scope, rules, orgs: [access.org], viewingAs };
  }
  // No dedicated user (or an author's own access): the classic rule, run as the app.
  const rules = buildScopeRules({ orgs, baseProjectKeys: projectKeys, allLevelNames: await getAllSecurityLevelNames() });
  console.info(`scope: ${orgs.length} org(s), ${rules.length} rule(s), ${scopeProjectKeys(rules).length} project(s)`);
  return { rules, orgs };
}

const READ_CACHE_TTL_MS = 60 * 1000;
const READ_CACHE_MAX = 200;
const readCache = new Map(); // same call by the same dedicated user within a minute (this instance only)

/** The dedicated user of a scope could not be used: log it, write the access log entry, fail the request. */
async function readUserFailed(scope, e) {
  console.error(`dedicated user of ${scope.mapping.org} failed: ${e.message}`);
  await audit({ ...scope.auditEntry, result: 'error', detail: `${e.kind}${e.status ? ` HTTP ${e.status}` : ''}` });
  return new ReadUserFailedError(READ_USER_FAILED_MESSAGE);
}

/**
 * A Jira call signed in as the scope's dedicated user. Customers of one organization share that user and its
 * rate limit, so identical calls are reused for a minute. If the user cannot be used (token rejected or
 * missing, Jira error) the request fails with a message; 400 and 404 are about the query or ticket and are
 * passed on as ReadUserError.
 */
async function asReadUser(scope, path, options) {
  const { mapping } = scope;
  const key = JSON.stringify([mapping.id, signInOf(mapping), options?.method ?? 'GET', path, options?.body ?? null]);
  const hit = readCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  let value;
  try {
    value = await requestAsReadUser(mapping, path, options);
  } catch (e) {
    if (!(e instanceof ReadUserError)) throw e;
    if (e.kind === 'other' && (e.status === 400 || e.status === 404)) throw e;
    throw await readUserFailed(scope, e);
  }
  if (readCache.size >= READ_CACHE_MAX) readCache.clear();
  readCache.set(key, { value, expires: Date.now() + READ_CACHE_TTL_MS });
  return value;
}

/** Jira's error messages from a 400 response body (object or JSON text). */
function jiraErrorText(body) {
  let data = body;
  if (typeof body === 'string') {
    try {
      data = JSON.parse(body);
    } catch {
      return '';
    }
  }
  return [...(data?.errorMessages ?? []), ...Object.values(data?.errors ?? {})].join(' ');
}

const projectOf = (key) => String(key).split('-')[0];
/** Tickets of a scope that came through the dedicated user's rules (not the organization's own requests). */
const needsReadUserCheck = (scope) => {
  const base = new Set(scope.baseProjects ?? []);
  return (key) => !base.has(projectOf(key));
};

/**
 * Keep only the tickets the scope's dedicated user can really see. The organization's own requests (service
 * projects, classic rule) are not checked: the dedicated user has no access to those projects. Jira leaves
 * invisible tickets out of a bulk fetch, so this is Jira's own answer, ticket by ticket.
 */
async function verifyAsReadUser(issues, scope) {
  if (!scope?.mapping) return issues;
  const needsCheck = needsReadUserCheck(scope);
  const keys = [...new Set(issues.map((i) => i.key).filter(needsCheck))];
  if (!keys.length) return issues;
  const seen = new Set();
  for (let i = 0; i < keys.length; i += 100) {
    const page = await asReadUser(scope, '/rest/api/3/issue/bulkfetch', {
      method: 'POST',
      body: { issueIdsOrKeys: keys.slice(i, i + 100), fields: ['project'] },
    });
    for (const issue of page?.issues ?? []) seen.add(issue.key);
  }
  if (seen.size < keys.length) {
    console.warn(`scope: ${keys.length - seen.size} of ${keys.length} ticket(s) dropped; the dedicated user of ${scope.mapping.org} cannot see them`);
  }
  return issues.filter((i) => !needsCheck(i.key) || seen.has(i.key));
}

/** One page of a JQL search run as the app. Jira 400s become user-facing errors. */
async function searchPage(jql, fields, maxResults, nextPageToken, expand) {
  const body = { jql, fields, maxResults, ...(nextPageToken ? { nextPageToken } : {}), ...(expand ? { expand } : {}) };
  const res = await api.asApp().requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status === 400) {
    throw new UserFacingError(jiraErrorText(await res.json().catch(() => ({}))) || 'The JQL query is invalid.');
  }
  return readJson(res, 'Search');
}

/** Run the customer's JQL inside the enforced organization/security-level scope. */
resolver.define('search', async (req) => {
  const { jql = '', nextPageToken } = req.payload ?? {};
  try {
    const scope = await getScope(req, req.payload?.viewAs, 'search', jql);
    const finalJql = buildRestrictedJql({ customerJql: jql, ...scope });
    if (!finalJql) {
      return { issues: [], nextPageToken: null, info: 'Your organization has no tickets available here.' };
    }

    const requestTypeField = await getRequestTypeFieldId();
    const fields = ['summary', 'status', 'priority', 'reporter', 'created', 'updated', 'security', 'project', 'issuetype'];
    if (requestTypeField) fields.push(requestTypeField);

    const result = await searchPage(finalJql, fields, PAGE_SIZE, nextPageToken);
    const [desks, baseUrl] = await Promise.all([getServiceDesks(), getBaseUrl()]);
    const deskByProject = new Map(desks.map((d) => [d.projectKey, d.id]));

    const allowed = await verifyAsReadUser((result.issues ?? []).filter((issue) => isIssueVisible(issue, scope)), scope);
    const issues = allowed
      .map((issue) => {
        const f = issue.fields;
        const deskId = deskByProject.get(f.project.key);
        return {
          key: issue.key,
          issueType: f.issuetype?.name ?? '',
          issueTypeId: f.issuetype?.id ?? null,
          summary: f.summary,
          status: f.status?.name ?? '',
          statusCategory: f.status?.statusCategory?.key ?? '',
          requestType: requestTypeField ? f[requestTypeField]?.requestType?.name ?? '' : '',
          reporter: f.reporter?.displayName ?? '',
          priority: f.priority?.name ?? '',
          created: f.created,
          updated: f.updated,
          portalUrl: deskId ? `${baseUrl}/servicedesk/customer/portal/${deskId}/${issue.key}` : null,
        };
      });

    // One icon per distinct work item type on this page (cached across calls).
    const typeIcons = new Map();
    for (const issue of result.issues ?? []) {
      const t = issue.fields.issuetype;
      if (t?.id && t.iconUrl && !typeIcons.has(t.id)) typeIcons.set(t.id, t.iconUrl);
    }
    const icons = Object.fromEntries(
      await Promise.all([...typeIcons].map(async ([id, url]) => [id, await getIconDataUri(url)])),
    );

    return { issues, icons, nextPageToken: result.isLast ? null : result.nextPageToken ?? null };
  } catch (e) {
    if (e instanceof UserFacingError || e instanceof JqlRejectedError || e instanceof PublishInputError) {
      return { error: e.message };
    }
    console.error('search failed', e);
    return { error: 'Search failed. Please try again or contact support.' };
  }
});

// ---------------------------------------------------------------------------
// Saved filters
//   user-filters:<accountId>  -> [{ id, name, jql, sharedOrgs: [orgName], updated }]
//   org-filters:<sha256(org)> -> [{ id, name, jql, ownerAccountId, ownerName }]  (index of shared filters)
//   preset-filters            -> [{ id, name, jql, orgs: [orgName] }]  (admin; orgs empty = everyone)
// ---------------------------------------------------------------------------

const handle = (what, fn) => async (req) => {
  try {
    return await fn(req);
  } catch (e) {
    if (
      e instanceof UserFacingError ||
      e instanceof JqlRejectedError ||
      e instanceof FilterInputError ||
      e instanceof GadgetInputError ||
      e instanceof PublishInputError ||
      e instanceof MappingInputError ||
      e instanceof DashboardInputError
    ) {
      return { error: e.message };
    }
    console.error(`${what} failed`, e);
    return { error: `${what} failed. Please try again.` };
  }
};

function requireCustomer(req) {
  const { accountId } = req.context;
  if (!accountId) throw new UserFacingError('Please log in to use saved filters.');
  return accountId;
}

async function getDisplayName(accountId) {
  try {
    const res = await api.asApp().requestJira(route`/rest/api/3/user?accountId=${accountId}`, {
      headers: { Accept: 'application/json' },
    });
    return (await readJson(res, 'Get user')).displayName ?? '';
  } catch {
    return '';
  }
}

async function removeFromOrgIndex(orgNames, filterId) {
  for (const org of orgNames) {
    const key = orgFiltersKey(org);
    const bucket = (await kvs.get(key)) ?? [];
    const next = bucket.filter((f) => f.id !== filterId);
    if (next.length !== bucket.length) {
      if (next.length) await kvs.set(key, next);
      else await kvs.delete(key);
    }
  }
}

async function addToOrgIndex(orgNames, entry) {
  for (const org of orgNames) {
    const key = orgFiltersKey(org);
    const bucket = ((await kvs.get(key)) ?? []).filter((f) => f.id !== entry.id);
    bucket.push(entry);
    await kvs.set(key, bucket);
  }
}

// ---------------------------------------------------------------------------
// Charts / gadgets
// ---------------------------------------------------------------------------

/** Context for field resolution: request type field id + admin-selected custom fields. */
async function getChartContext() {
  const [requestTypeField, config] = await Promise.all([getRequestTypeFieldId(), getConfig()]);
  let customFields = config.chartFields ?? [];
  // Fields approved before asset fields were supported carry no flag yet: look their type up.
  if (customFields.some((c) => c.asset === undefined)) {
    const types = new Map((await getCustomFields().catch(() => [])).map((f) => [f.id, f.type]));
    customFields = customFields.map((c) => (c.asset === undefined ? { ...c, asset: types.get(c.id) === ASSET_FIELD_TYPE } : c));
  }
  return { requestTypeField, customFields };
}

// ---- Assets (JSM objects) ----

const ASSET_TTL_MS = 10 * 60 * 1000;
const assetNames = new Map(); // asset id -> { expires, name } (this instance only)
const assetQueries = new Map(); // AQL -> { expires, result }

/** The site's Assets workspace id, or null when the site has no Assets. */
function assetsWorkspaceId() {
  return cached('assetsWorkspace', async () => {
    const res = await api.asApp().requestJira(route`/rest/servicedeskapi/assets/workspace`, { headers: { Accept: 'application/json' } });
    const json = await readJson(res, 'Assets workspace');
    return json?.values?.[0]?.workspaceId ?? null;
  });
}

/** Assets matching an Assets query, read as the app: { total, objects: [{ id, name }] } (at most `max` objects). */
async function assetsAql(aql, max = MAX_ASSET_VALUES) {
  const workspace = await assetsWorkspaceId();
  if (!workspace) throw new Error('This site has no Assets workspace.');
  const objects = [];
  let total = 0;
  for (let startAt = 0; startAt < max; startAt += 100) {
    const res = await api
      .asApp()
      .requestJira(route`/jsm/assets/workspace/${workspace}/v1/object/aql?startAt=${startAt}&maxResults=${Math.min(100, max - startAt)}&includeAttributes=false`, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ qlQuery: aql }),
      });
    const page = await readJson(res, 'Assets query');
    const values = page?.values ?? [];
    for (const o of values) objects.push({ id: String(o.id), name: String(o.label ?? o.name ?? ''), type: String(o.objectType?.name ?? '') });
    total = Number(page?.total ?? objects.length);
    if (values.length < 100 || page?.isLast) break;
  }
  return { total, objects };
}

/**
 * Give the asset fields of the issues their names (in place), for tables, charts and the ticket view. Only
 * approved asset fields are touched. If Assets can't be read the values stay empty and a warning is logged.
 */
async function nameAssets(issues) {
  const fieldIds = (await getChartContext()).customFields.filter((c) => c.asset).map((c) => c.id);
  if (!fieldIds.length || !issues?.length) return issues;
  blankOtherWorkTypes(issues, await changeOnlyFieldIds());
  const now = Date.now();
  const names = new Map();
  const missing = [];
  for (const id of usedAssetIds(issues, fieldIds)) {
    const hit = assetNames.get(id);
    if (hit && hit.expires > now) names.set(id, hit.name);
    else missing.push(id);
  }
  try {
    for (let i = 0; i < missing.length; i += 100) {
      const { objects } = await assetsAql(idsAql(missing.slice(i, i + 100)), 100);
      if (assetNames.size > 20000) assetNames.clear();
      for (const o of objects) {
        names.set(o.id, o.name);
        assetNames.set(o.id, { expires: now + ASSET_TTL_MS, name: o.name });
      }
    }
  } catch (e) {
    console.warn(`assets: names could not be read: ${e.message}`);
  }
  return nameAssetValues(issues, fieldIds, names);
}

/** An Assets query whose result is kept for ten minutes: { total, objects }. Throws if Assets refuses it. */
async function cachedAql(aql, max = MAX_ASSET_VALUES) {
  const key = `${max}:${aql}`;
  const hit = assetQueries.get(key);
  if (hit && hit.expires > Date.now()) return hit.result;
  const result = await assetsAql(aql, max);
  if (assetQueries.size > 1000) assetQueries.clear();
  assetQueries.set(key, { expires: Date.now() + ASSET_TTL_MS, result });
  return result;
}

/** Every entry of a paged Jira list, read as the app (at most 20 pages of 100). */
async function allPages(path, what) {
  const values = [];
  for (let page = 0; page < 20; page += 1) {
    const res = await api.asApp().requestJira(assumeTrustedRoute(`${path}?startAt=${values.length}&maxResults=100`), JSON_ACCEPT);
    const json = await readJson(res, what);
    values.push(...(json?.values ?? []));
    if (json?.isLast !== false || !json?.values?.length) break;
  }
  return values;
}

/** The contexts of a custom field and which projects they belong to. */
function fieldContexts(fieldId) {
  return cached(`assetContexts:${fieldId}`, async () => {
    const [contexts, mapping] = await Promise.all([
      allPages(`/rest/api/3/field/${fieldId}/context`, 'Field contexts'),
      allPages(`/rest/api/3/field/${fieldId}/context/projectmapping`, 'Field context projects'),
    ]);
    return { contexts, mapping };
  });
}

/** Jira's id of a project, or null. */
function projectIdOf(key) {
  return cached(`projectId:${key}`, async () => {
    const res = await api.asApp().requestJira(route`/rest/api/3/project/${key}?expand=none`, JSON_ACCEPT);
    return res.ok ? String((await res.json())?.id ?? '') || null : null;
  });
}

const ASSET_MAX_CONTEXTS = 12;
const ASSET_MAX_ORGS = 5;

/**
 * "Project Specific Select Field": the assets of the field's contexts for the given projects. Returns
 * { names, from } where from lists the contexts that have an asset type.
 */
async function selectAssets(field, projectKeys, orgs) {
  const ids = (await Promise.all(projectKeys.map(projectIdOf))).filter(Boolean);
  const { contexts, mapping } = await fieldContexts(field.id);
  const names = new Set();
  const from = [];
  for (const context of contextNamesFor(contexts, mapping, ids).slice(0, ASSET_MAX_CONTEXTS)) {
    const q = selectQueries(field.name, context);
    // A type whose assets list organizations is only for the organizations named on each asset.
    const restricted = (await cachedAql(q.restricted, 1)).total > 0;
    const results = restricted ? await Promise.all(orgs.map((org) => cachedAql(q.forOrg(org)))) : [await cachedAql(q.all)];
    const found = results.flatMap((r) => r.objects);
    if (found.length || restricted) from.push(restricted ? `${context} (by organization)` : context);
    found.forEach((o) => names.add(o.name));
  }
  return { names, from };
}

/** The asset types of "SGSD Change Assets" a field is used with, learnt from a few tickets that have a value. */
function changeTypesOf(field) {
  return cached(`assetChangeTypes:${field.id}`, async () => {
    const number = field.id.replace('customfield_', '');
    const page = await searchPage(`cf[${number}] is not EMPTY ORDER BY updated DESC`, [field.id], 5);
    const aql = changeIdsAql([...new Set((page?.issues ?? []).flatMap((i) => assetIds(i.fields?.[field.id])))]);
    return aql ? [...new Set((await cachedAql(aql, 20)).objects.map((o) => o.type).filter(Boolean))] : [];
  });
}

/**
 * The approved asset fields that take their assets from "SGSD Change Assets". They are for the work type
 * "Change" only. If that can't be found out for a field (logged), the field is treated like any other.
 */
async function changeOnlyFieldIds() {
  const fields = (await getChartContext()).customFields.filter((c) => c.asset && /^customfield_\d+$/.test(c.id));
  const flags = await Promise.all(
    fields.map((f) =>
      changeTypesOf(f).then(
        (types) => types.length > 0,
        (e) => {
          console.warn(`assets: schema of ${f.name} could not be read: ${String(e.message).slice(0, 200)}`);
          return false;
        },
      ),
    ),
  );
  return fields.filter((_, i) => flags[i]).map((f) => f.id);
}

/** Search fields plus the work type, which fields for one work type only are checked against. */
const withWorkType = (fields) => (fields.includes('issuetype') ? fields : [...fields, 'issuetype']);

/** "SGSD Change Assets": the assets of the customer named like the organization. Returns { names, from }. */
async function changeAssets(field, orgs) {
  const names = new Set();
  const from = [];
  for (const type of await changeTypesOf(field)) {
    const queries = orgs.map((org) => changeAql(type, org)).filter(Boolean);
    if (!queries.length) continue;
    from.push(`${type} of the customer`);
    for (const r of await Promise.all(queries.map((q) => cachedAql(q)))) r.objects.forEach((o) => names.add(o.name));
  }
  return { names, from };
}

/**
 * Names of the assets of an asset field that belong to the organizations (seen through the given projects),
 * and where they come from: { names: [...], from: [...] }. Empty when the field follows neither schema or
 * Assets can't be read (logged).
 */
async function assetValuesFor(field, { orgs, projectKeys }) {
  const some = (orgs ?? []).slice(0, ASSET_MAX_ORGS);
  if (!/^customfield_\d+$/.test(field.id) || !some.length) return { names: [], from: [] };
  try {
    let found = await selectAssets(field, projectKeys ?? [], some);
    if (!found.names.size) found = await changeAssets(field, some);
    return { names: [...found.names].sort((a, b) => a.localeCompare(b)), from: found.from };
  } catch (e) {
    console.warn(`assets: values of ${field.name} could not be read: ${String(e.message).slice(0, 300)}`);
    return { names: [], from: [] };
  }
}

/** The projects an organization's customers can search (service projects plus those of its dedicated user). */
async function projectKeysOfOrg(org, accountId) {
  const config = await getConfig();
  const { projectKeys = [] } = config;
  const mapping = dedicatedMappings(config).find((m) => m.org === org);
  const allLevelNames = await getAllSecurityLevelNames();
  if (!mapping) return scopeProjectKeys(buildScopeRules({ orgs: [org], baseProjectKeys: projectKeys, allLevelNames }));
  const scope = { mapping, auditEntry: { accountId, org, mode: MODE.READ_USER, action: 'asset preview', target: null }, baseProjects: projectKeys };
  const grants = await getGrantRules(scope);
  return scopeProjectKeys(buildScopeRules({ orgs: [org], baseProjectKeys: projectKeys, allLevelNames, grantsByOrg: { [org]: grants } }));
}

/** Admin: which assets each approved asset field offers the customers of one organization. Read only. */
resolver.define(
  'previewAssets',
  handle('Reading the assets', async (req) => {
    await assertJiraAdmin(req);
    const org = String(req.payload?.org ?? '').trim();
    if (!org || !(await getAllOrgNames()).includes(org)) throw new UserFacingError('Choose an organization.');
    const fields = (await getChartContext()).customFields.filter((c) => c.asset);
    const changeOnly = await changeOnlyFieldIds();
    const projectKeys = (await projectKeysOfOrg(org, req.context.accountId)).slice(0, SUGGEST_MAX_PROJECTS);
    const results = await Promise.all(
      fields.map(async (f) => {
        const { names, from } = await assetValuesFor(f, { orgs: [org], projectKeys });
        return { id: f.id, name: f.name, total: names.length, names: names.slice(0, 100), from, onlyType: changeOnly.includes(f.id) ? CHANGE_WORK_TYPE : null };
      }),
    );
    return { org, projects: projectKeys, fields: results };
  }),
);

const allowedFieldIds = (ctx) => [...Object.keys(STANDARD_FIELDS), ...ctx.customFields.map((c) => c.id)];

const gadgetsOf = (f) => f.gadgets ?? [];

/** Fields customers may group charts by. */
resolver.define(
  'chartFields',
  handle('Loading chart fields', async (req) => {
    requireCustomer(req);
    const ctx = await getChartContext();
    return {
      fields: [
        ...Object.entries(STANDARD_FIELDS)
          .filter(([id]) => id !== 'requestType' || ctx.requestTypeField)
          .map(([id, f]) => ({ id, label: f.label })),
        ...ctx.customFields.map((c) => ({ id: c.id, label: c.name })),
      ],
    };
  }),
);

/** Up to CHART_ISSUE_CAP issues for a restricted JQL, each re-checked against the scope (null = admin, no check). */
async function fetchScopedIssues(finalJql, fields, scope) {
  const issues = [];
  let token;
  let more = true;
  while (more && issues.length < CHART_ISSUE_CAP) {
    const page = await searchPage(finalJql, withWorkType(fields), Math.min(500, CHART_ISSUE_CAP - issues.length), token);
    issues.push(...(page.issues ?? []));
    token = page.nextPageToken;
    more = !page.isLast && Boolean(token) && (page.issues ?? []).length > 0;
  }
  const allowed = scope ? await verifyAsReadUser(issues.filter((i) => isIssueVisible(i, scope)), scope) : issues;
  const visible = allowed.slice(0, CHART_ISSUE_CAP);
  await nameAssets(visible);
  return { visible, more };
}

/**
 * Values that occur for a field in the caller's (or view-as org's) tickets matching `jql`,
 * for the gadget condition picker. Only values the viewer can already see are returned.
 */
resolver.define(
  'chartFieldValues',
  handle('Loading values', async (req) => {
    const { jql = '', field } = req.payload ?? {};
    const ctx = await getChartContext();
    if (!allowedFieldIds(ctx).includes(field)) throw new UserFacingError('This field is not available.');
    const scope = await getScope(req, req.payload?.viewAs, 'field values', jql);
    const finalJql = buildRestrictedJql({ customerJql: jql, ...scope });
    if (!finalJql) return { values: [] };
    const { visible } = await fetchScopedIssues(finalJql, requiredFields([{ type: 'pie', field }], ctx), scope);
    return { values: distinctValues(visible, field, ctx) };
  }),
);

/**
 * Chart data for the given JQL + gadgets. Same scope as search; counts up to CHART_ISSUE_CAP tickets
 * in the query's order. Every issue is re-checked against the visibility rule before it is counted.
 */
resolver.define(
  'chartData',
  handle('Loading charts', async (req) => {
    const { jql = '' } = req.payload ?? {};
    const ctx = await getChartContext();
    const gadgets = normaliseGadgets(req.payload?.gadgets, allowedFieldIds(ctx));
    if (!gadgets.length) return { gadgets: [], counted: 0, capped: false, total: 0 };

    const scope = await getScope(req, req.payload?.viewAs, 'charts', jql);
    const finalJql = buildRestrictedJql({ customerJql: jql, ...scope });
    if (!finalJql) return { gadgets: [], counted: 0, capped: false, total: 0, info: 'Your organization has no tickets available here.' };

    const { visible, more } = await fetchScopedIssues(finalJql, requiredFields(gadgets, ctx), scope);

    const total = (more ? await approximateCount(finalJql) : null) ?? visible.length;

    return {
      gadgets: gadgets.map((g) => computeGadget(g, visible, ctx)),
      counted: visible.length,
      capped: more,
      total,
    };
  }),
);

// ---------------------------------------------------------------------------
// Saved filters (continued)
// ---------------------------------------------------------------------------

/** Recipient-facing view; `publisher` is the author organization (e.g. SG), not just any org of the owner. */
const publicPublished = (p, authorOrgs) => ({
  id: p.id,
  name: p.name,
  jql: p.jql,
  gadgets: gadgetsOf(p),
  ownerName: p.ownerName,
  publisher: p.publisherOrg ?? (p.ownerOrgs ?? []).find((o) => authorOrgs.includes(o)) ?? authorOrgs[0] ?? '',
});

/**
 * Filters available to the caller (or, with view-as, to the chosen organization):
 * admin presets, own filters, shared by colleagues, and published to their organization by an author org.
 * Authors additionally get the filters they published themselves (to edit them).
 */
resolver.define(
  'listFilters',
  handle('Loading filters', async (req) => {
    const accountId = requireCustomer(req);
    const { orgs, isAuthor: author, viewingAs } = await resolveOrgs(accountId, req.payload?.viewAs, 'list filters');
    const authorOrgs = authorOrgsOf(await getConfig());
    const [presets, mine, published, ...buckets] = await Promise.all([
      kvs.get(PRESETS_KEY),
      kvs.get(userFiltersKey(accountId)),
      kvs.get(PUBLISHED_KEY),
      ...orgs.map((o) => kvs.get(orgFiltersKey(o))),
    ]);
    return {
      isAuthor: author,
      viewingAs,
      presets: (presets ?? [])
        .filter((p) => isPresetVisible(p, orgs))
        .map((p) => ({ id: p.id, name: p.name, jql: p.jql, gadgets: gadgetsOf(p) })),
      mine: (mine ?? []).map((f) => ({
        id: f.id,
        name: f.name,
        jql: f.jql,
        gadgets: gadgetsOf(f),
        shared: f.sharedOrgs.length > 0,
      })),
      shared: mergeSharedFilters(buckets, accountId).map((f) => ({
        id: f.id,
        name: f.name,
        jql: f.jql,
        gadgets: gadgetsOf(f),
        ownerName: f.ownerName,
      })),
      // With view-as, show exactly what that organization sees (including the caller's own publications).
      published: publishedFor(published, orgs)
        .filter((p) => viewingAs || p.ownerAccountId !== accountId)
        .map((p) => publicPublished(p, authorOrgs)),
      publishedByMe: author
        ? (published ?? [])
            .filter((p) => p.ownerAccountId === accountId)
            .map((p) => ({ ...publicPublished(p, authorOrgs), targets: p.targets }))
        : [],
    };
  }),
);

/** Authors only: all organization names, for "view as" and publish targets. */
resolver.define(
  'listAuthorOrganizations',
  handle('Loading organizations', async (req) => {
    const accountId = requireCustomer(req);
    const { isAuthor: author } = await resolveOrgs(accountId, null, 'list organizations');
    if (!author) throw new UserFacingError('Only members of an author organization can do this.');
    return { orgNames: [...(await getAllOrgNames())].sort((a, b) => a.localeCompare(b)) };
  }),
);

/** Remove a filter id from wherever the caller owns it (own list + share index, or published list). */
async function detachOwnedFilter(accountId, id) {
  const key = userFiltersKey(accountId);
  const mine = (await kvs.get(key)) ?? [];
  const own = mine.find((f) => f.id === id);
  if (own) {
    await kvs.set(key, mine.filter((f) => f.id !== id));
    await removeFromOrgIndex(own.sharedOrgs, id);
    return own;
  }
  const published = (await kvs.get(PUBLISHED_KEY)) ?? [];
  const pub = published.find((f) => f.id === id);
  if (pub) {
    if (!canManagePublished(pub, accountId)) {
      throw new UserFacingError('Only the person who published this filter (or a Jira admin) can change it.');
    }
    await kvs.set(PUBLISHED_KEY, published.filter((f) => f.id !== id));
    return pub;
  }
  return null;
}

/**
 * Create or update one of the caller's filters.
 * shareMode: 'private' (only me), 'org' (my organizations), 'publish' (authors only: to `targets` orgs).
 */
resolver.define(
  'saveFilter',
  handle('Saving the filter', async (req) => {
    const accountId = requireCustomer(req);
    const payload = req.payload ?? {};
    const { id } = payload;
    const mode = shareModeOf(payload);
    const { name, jql } = normaliseFilter(payload);
    const gadgets = normaliseGadgets(payload.gadgets, allowedFieldIds(await getChartContext()));

    // Authorship is always decided from REAL memberships (never view-as).
    const { callerOrgNames, isAuthor: author } = await resolveOrgs(accountId, null, 'save filter');
    const config = await getConfig();
    let targets = [];
    if (mode === 'publish') {
      if (!author) throw new UserFacingError('Only members of an author organization can publish to other organizations.');
      targets = normaliseTargets(payload.targets, await getAllOrgNames());
    }

    // Validate limits before changing anything.
    const mine = (await kvs.get(userFiltersKey(accountId))) ?? [];
    const published = (await kvs.get(PUBLISHED_KEY)) ?? [];
    const existsMine = id ? mine.some((f) => f.id === id) : false;
    const existsPub = id ? published.find((f) => f.id === id) : null;
    if (id && !existsMine && !existsPub) throw new UserFacingError('This filter no longer exists.');
    if (existsPub && !canManagePublished(existsPub, accountId)) {
      throw new UserFacingError('Only the person who published this filter (or a Jira admin) can change it.');
    }
    if (mode !== 'publish' && !existsMine && mine.length >= MAX_FILTERS_PER_USER) {
      throw new UserFacingError(`You can save at most ${MAX_FILTERS_PER_USER} filters.`);
    }
    if (mode === 'publish' && !existsPub && published.length >= MAX_PUBLISHED) {
      throw new UserFacingError(`At most ${MAX_PUBLISHED} published filters on this site.`);
    }

    const filterId = id ?? randomUUID();
    if (id) await detachOwnedFilter(accountId, id);
    const updated = new Date().toISOString();
    const ownerName = mode === 'private' ? '' : await getDisplayName(accountId);

    if (mode === 'publish') {
      const entry = {
        id: filterId,
        name,
        jql,
        gadgets,
        targets,
        ownerAccountId: accountId,
        ownerName,
        ownerOrgs: callerOrgNames,
        publisherOrg: callerOrgNames.find((o) => authorOrgsOf(config).includes(o)),
        updated,
      };
      await kvs.set(PUBLISHED_KEY, [...((await kvs.get(PUBLISHED_KEY)) ?? []), entry]);
      console.info(`AUDIT publish: account ${accountId} published filter ${filterId} to ${targets.length} org(s)`);
      return { filter: { id: filterId, kind: 'pubMine', name, jql, gadgets, targets } };
    }

    const sharedOrgs = mode === 'org' ? callerOrgNames : [];
    const filter = { id: filterId, name, jql, gadgets, sharedOrgs, updated };
    const key = userFiltersKey(accountId);
    await kvs.set(key, [...((await kvs.get(key)) ?? []), filter]);
    if (sharedOrgs.length) {
      await addToOrgIndex(sharedOrgs, { id: filterId, name, jql, gadgets, ownerAccountId: accountId, ownerName });
    }
    return { filter: { id: filterId, kind: 'mine', name, jql, gadgets, shared: sharedOrgs.length > 0 } };
  }),
);

/** Delete one of the caller's own filters, or a filter they published. */
resolver.define(
  'deleteFilter',
  handle('Deleting the filter', async (req) => {
    const accountId = requireCustomer(req);
    const removed = await detachOwnedFilter(accountId, req.payload?.id);
    if (!removed) throw new UserFacingError('This filter no longer exists.');
    if (removed.targets) console.info(`AUDIT unpublish: account ${accountId} deleted published filter ${removed.id}`);
    return { ok: true };
  }),
);

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

/** Admin: configuration, service desks and preset filters. */
resolver.define(
  'getAdminConfig',
  handle('Loading configuration', async (req) => {
    await assertJiraAdmin(req);
    const [config, serviceDesks, presets, published] = await Promise.all([
      getConfig(),
      getServiceDesks(),
      kvs.get(PRESETS_KEY),
      kvs.get(PUBLISHED_KEY),
    ]);
    return {
      config: {
        projectKeys: config.projectKeys,
        chartFields: config.chartFields ?? [],
        authorOrgs: authorOrgsOf(config),
        orgMappings: dedicatedMappings(config).map(publicMapping),
        panel: panelSettingsOf(config),
      },
      published: (published ?? []).map((p) => ({
        id: p.id,
        name: p.name,
        jql: p.jql,
        targets: p.targets,
        ownerName: p.ownerName,
        updated: p.updated,
      })),
      serviceDesks,
      presets: (presets ?? []).map((p) => ({ ...p, gadgets: gadgetsOf(p) })),
      standardFields: Object.entries(STANDARD_FIELDS).map(([id, f]) => ({ id, label: f.label })),
    };
  }),
);

/** Admin: all JSM organization names (loaded lazily by the preset editor). */
resolver.define(
  'listOrganizations',
  handle('Loading organizations', async (req) => {
    await assertJiraAdmin(req);
    return { orgNames: (await getAllOrgNames()).sort((a, b) => a.localeCompare(b)) };
  }),
);

/** Admin: custom fields that can be offered for charts. */
resolver.define(
  'listCustomFields',
  handle('Loading custom fields', async (req) => {
    await assertJiraAdmin(req);
    return { fields: await getCustomFields() };
  }),
);

/** Admin: save searchable projects, chart custom fields and preset filters (with gadgets). */
resolver.define(
  'saveAdminConfig',
  handle('Saving configuration', async (req) => {
    await assertJiraAdmin(req);
    const payload = req.payload ?? {};
    const requested = Array.isArray(payload.projectKeys) ? payload.projectKeys : [];
    cache.delete('serviceDesks');
    const rawPresets = payload.presets ?? [];
    const needsOrgs =
      (Array.isArray(rawPresets) && rawPresets.some((p) => p?.orgs?.length)) ||
      (Array.isArray(payload.authorOrgs) && payload.authorOrgs.length > 0);
    const [desks, orgNames, customFields, requestTypeField, current] = await Promise.all([
      getServiceDesks(),
      needsOrgs ? getAllOrgNames() : [],
      getCustomFields(),
      getRequestTypeFieldId(),
      getConfig(),
    ]);

    const known = new Set(desks.map((d) => d.projectKey));
    const projectKeys = [...new Set(requested.filter((k) => typeof k === 'string' && known.has(k)))];

    const requestedCf = Array.isArray(payload.chartFieldIds) ? payload.chartFieldIds : (current.chartFields ?? []).map((c) => c.id);
    const chartFields = customFields.filter((f) => requestedCf.includes(f.id)).map(({ id, name, type }) => ({ id, name, asset: type === ASSET_FIELD_TYPE }));

    const allowed = allowedFieldIds({ requestTypeField, customFields: chartFields });
    const presets = normalisePresets(rawPresets, orgNames).map((p, i) => {
      let gadgets;
      try {
        gadgets = normaliseGadgets(rawPresets[i]?.gadgets, allowed);
      } catch (e) {
        throw new UserFacingError(`Preset ${i + 1} (${p.name}): ${e.message}`);
      }
      return { ...p, id: p.id ?? randomUUID(), gadgets };
    });

    const knownOrgs = new Set(orgNames);
    let authorOrgs = authorOrgsOf(current);
    if (Array.isArray(payload.authorOrgs)) {
      const unknown = payload.authorOrgs.filter((o) => !knownOrgs.has(o));
      if (unknown.length) {
        throw new UserFacingError(`Author organization(s) not found in JSM: ${unknown.join(', ')}`);
      }
      authorOrgs = [...new Set(payload.authorOrgs)];
      const mapped = dedicatedMappings(current).map((m) => m.org).filter((o) => authorOrgs.includes(o));
      if (mapped.length) {
        throw new UserFacingError(
          `${mapped.join(', ')}: remove the dedicated user first. Members of an author organization use their own Jira access.`,
        );
      }
    }

    const config = { ...current, projectKeys, chartFields, authorOrgs };
    await Promise.all([kvs.set(CONFIG_KEY, config), kvs.set(PRESETS_KEY, presets)]);
    return { config: { projectKeys, chartFields, authorOrgs }, presets };
  }),
);

/** Admin: values of a field across the searchable projects (for preset gadget conditions). */
resolver.define(
  'adminFieldValues',
  handle('Loading values', async (req) => {
    await assertJiraAdmin(req);
    const field = req.payload?.field;
    const ctx = await getChartContext();
    if (!allowedFieldIds(ctx).includes(field)) throw new UserFacingError('This field is not available.');
    const { projectKeys } = await getConfig();
    if (!projectKeys.length) return { values: [] };
    const jql = `project in (${projectKeys.map((k) => `"${k}"`).join(', ')}) ORDER BY updated DESC`;
    const { visible } = await fetchScopedIssues(jql, requiredFields([{ type: 'pie', field }], ctx), null);
    return { values: distinctValues(visible, field, ctx) };
  }),
);

/** Admin: delete any published filter. */
resolver.define(
  'adminDeletePublished',
  handle('Deleting the published filter', async (req) => {
    await assertJiraAdmin(req);
    const published = (await kvs.get(PUBLISHED_KEY)) ?? [];
    const next = published.filter((p) => p.id !== req.payload?.id);
    if (next.length === published.length) throw new UserFacingError('This filter no longer exists.');
    await kvs.set(PUBLISHED_KEY, next);
    console.info(`AUDIT unpublish: admin ${req.context.accountId} deleted published filter ${req.payload.id}`);
    return { published: next.map(({ id, name, jql, targets, ownerName, updated }) => ({ id, name, jql, targets, ownerName, updated })) };
  }),
);

// ---------------------------------------------------------------------------
// Dashboards (Custom UI "Dashboards" view)
//   user-dashboards:<accountId>    -> [{ id, name, gadgets, sharedOrgs, updated }]
//   org-dashboards:<sha256(org)>   -> [{ id, name, gadgets, ownerAccountId, ownerName }]  (share index)
//   published-dashboards           -> [{ id, name, gadgets, targets, ownerAccountId, ownerName, publisherOrg, updated }]
//   preset-dashboards              -> [{ id, name, gadgets, orgs, ownerName, updated }]   (Jira admins; orgs empty = everyone)
// A dashboard stores only names, JQL copies and display settings. Every gadget runs with the
// viewer's own scope (tableData / chartData / issueDetail), so sharing never widens access.
// ---------------------------------------------------------------------------

const userDashKey = (accountId) => `user-dashboards:${accountId}`;
const orgDashKey = (orgName) => `org-dashboards:${createHash('sha256').update(orgName).digest('hex')}`;
const PUBLISHED_DASH_KEY = 'published-dashboards';
const PRESET_DASH_KEY = 'preset-dashboards';
const DASH_SHARE_MODES = ['private', 'org', 'publish', 'preset'];
const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

/** Jira admin check usable from portal modules (licensed admins only; customers get false). */
function isJiraAdminUser(accountId) {
  return cached(`isAdmin:${accountId}`, async () => {
    try {
      const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`, {
        headers: { Accept: 'application/json' },
      });
      if (!res.ok) return false;
      return Boolean((await res.json()).permissions?.ADMINISTER?.havePermission);
    } catch {
      return false;
    }
  });
}

async function dashboardInputContext() {
  const ctx = await getChartContext();
  return { ctx, chartFieldIds: allowedFieldIds(ctx) };
}

async function updateIndex(keyFn, orgNames, id, entry) {
  for (const org of orgNames) {
    const key = keyFn(org);
    const bucket = ((await kvs.get(key)) ?? []).filter((d) => d.id !== id);
    if (entry) bucket.push(entry);
    if (bucket.length) await kvs.set(key, bucket);
    else await kvs.delete(key);
  }
}

/** Find a dashboard the caller may change; returns { where, item } or null. */
async function findOwnedDashboard(accountId, id, isAdmin) {
  const mine = (await kvs.get(userDashKey(accountId))) ?? [];
  const own = mine.find((d) => d.id === id);
  if (own) return { where: 'mine', item: own };
  const published = (await kvs.get(PUBLISHED_DASH_KEY)) ?? [];
  const pub = published.find((d) => d.id === id);
  if (pub) {
    if (!canManagePublished(pub, accountId) && !isAdmin) {
      throw new UserFacingError('Only the person who published this dashboard (or a Jira admin) can change it.');
    }
    return { where: 'published', item: pub };
  }
  const presets = (await kvs.get(PRESET_DASH_KEY)) ?? [];
  const preset = presets.find((d) => d.id === id);
  if (preset) {
    if (!isAdmin) throw new UserFacingError('Only Jira admins can change recommended dashboards.');
    return { where: 'preset', item: preset };
  }
  return null;
}

async function detachDashboard(accountId, found) {
  const { where, item } = found;
  if (where === 'mine') {
    const key = userDashKey(accountId);
    await kvs.set(key, ((await kvs.get(key)) ?? []).filter((d) => d.id !== item.id));
    await updateIndex(orgDashKey, item.sharedOrgs ?? [], item.id, null);
  } else if (where === 'published') {
    await kvs.set(PUBLISHED_DASH_KEY, ((await kvs.get(PUBLISHED_DASH_KEY)) ?? []).filter((d) => d.id !== item.id));
  } else {
    await kvs.set(PRESET_DASH_KEY, ((await kvs.get(PRESET_DASH_KEY)) ?? []).filter((d) => d.id !== item.id));
  }
}

/** Columns and chart fields the viewer can choose, plus their roles. */
resolver.define(
  'dashboardContext',
  handle('Loading dashboards', async (req) => {
    const accountId = requireCustomer(req);
    const [{ ctx, chartFieldIds }, { isAuthor: author }, isAdmin] = await Promise.all([
      dashboardInputContext(),
      resolveOrgs(accountId, null, 'dashboard context'),
      isJiraAdminUser(accountId),
    ]);
    return {
      isAuthor: author,
      isAdmin,
      columns: availableColumns(ctx),
      chartFields: chartFieldIds
        .filter((id) => id !== 'requestType' || ctx.requestTypeField)
        .map((id) => ({ id, label: STANDARD_FIELDS[id]?.label ?? ctx.customFields.find((c) => c.id === id)?.name ?? id })),
    };
  }),
);

/** Jira admins in the portal: organization names for "Recommended for" (non-author admins). */
resolver.define(
  'listOrganizationsForAdmin',
  handle('Loading organizations', async (req) => {
    const accountId = requireCustomer(req);
    if (!(await isJiraAdminUser(accountId))) throw new UserFacingError('Only Jira admins can do this.');
    return { orgNames: [...(await getAllOrgNames())].sort((a, b) => a.localeCompare(b)) };
  }),
);

/** Dashboards for the caller (or, with view-as, exactly those the chosen organization gets). */
resolver.define(
  'listDashboards',
  handle('Loading dashboards', async (req) => {
    const accountId = requireCustomer(req);
    const [{ orgs, isAuthor: author, viewingAs }, isAdmin, config] = await Promise.all([
      resolveOrgs(accountId, req.payload?.viewAs, 'list dashboards'),
      isJiraAdminUser(accountId),
      getConfig(),
    ]);
    const authorOrgs = authorOrgsOf(config);
    const [presets, mine, published, ...buckets] = await Promise.all([
      kvs.get(PRESET_DASH_KEY),
      kvs.get(userDashKey(accountId)),
      kvs.get(PUBLISHED_DASH_KEY),
      ...orgs.map((o) => kvs.get(orgDashKey(o))),
    ]);
    const pick = (d, kind, extra = {}) => ({ id: d.id, kind, name: d.name, gadgets: d.gadgets ?? [], ...extra });
    return {
      isAuthor: author,
      isAdmin,
      viewingAs,
      presets: (presets ?? [])
        .filter((p) => viewingAs || !isAdmin ? isPresetVisible(p, orgs) : true)
        .map((p) => pick(p, 'preset', { orgs: isAdmin ? p.orgs : undefined, canEdit: isAdmin })),
      mine: (mine ?? []).map((d) => pick(d, 'mine', { shared: (d.sharedOrgs ?? []).length > 0, canEdit: true })),
      shared: mergeSharedFilters(buckets, accountId).map((d) => pick(d, 'shared', { ownerName: d.ownerName })),
      published: publishedFor(published, orgs)
        .filter((p) => viewingAs || p.ownerAccountId !== accountId)
        .map((p) =>
          pick(p, 'published', {
            ownerName: p.ownerName,
            publisher: p.publisherOrg ?? authorOrgs[0] ?? '',
            canEdit: isAdmin,
          }),
        ),
      publishedByMe: author
        ? (published ?? [])
            .filter((p) => p.ownerAccountId === accountId)
            .map((p) => pick(p, 'pubMine', { targets: p.targets, canEdit: true }))
        : [],
    };
  }),
);

/**
 * Create or update a dashboard.
 * shareMode: 'private' | 'org' (my organizations) | 'publish' (authors: to `targets`) | 'preset' (Jira admins: `orgs`, empty = everyone)
 */
resolver.define(
  'saveDashboard',
  handle('Saving the dashboard', async (req) => {
    const accountId = requireCustomer(req);
    const payload = req.payload ?? {};
    const mode = DASH_SHARE_MODES.includes(payload.shareMode) ? payload.shareMode : 'private';
    const { ctx, chartFieldIds } = await dashboardInputContext();
    const { name, gadgets } = normaliseDashboard(payload, ctx, chartFieldIds);
    const [{ callerOrgNames, isAuthor: author }, isAdmin, config] = await Promise.all([
      resolveOrgs(accountId, null, 'save dashboard'),
      isJiraAdminUser(accountId),
      getConfig(),
    ]);
    let targets = [];
    let presetOrgs = [];
    if (mode === 'publish') {
      if (!author) throw new UserFacingError('Only members of an author organization can publish to other organizations.');
      targets = normaliseTargets(payload.targets, await getAllOrgNames());
    }
    if (mode === 'preset') {
      if (!isAdmin) throw new UserFacingError('Only Jira admins can create recommended dashboards.');
      const all = new Set(await getAllOrgNames());
      presetOrgs = [...new Set((Array.isArray(payload.orgs) ? payload.orgs : []).filter((o) => all.has(o)))];
    }
    const found = payload.id ? await findOwnedDashboard(accountId, payload.id, isAdmin) : null;
    if (payload.id && !found) throw new UserFacingError('This dashboard no longer exists.');

    const mine = (await kvs.get(userDashKey(accountId))) ?? [];
    if ((mode === 'private' || mode === 'org') && found?.where !== 'mine' && mine.length >= MAX_DASHBOARDS_PER_USER) {
      throw new UserFacingError(`You can save at most ${MAX_DASHBOARDS_PER_USER} dashboards.`);
    }
    if (mode === 'publish' || mode === 'preset') {
      const list = (await kvs.get(mode === 'publish' ? PUBLISHED_DASH_KEY : PRESET_DASH_KEY)) ?? [];
      if (!list.some((d) => d.id === payload.id) && list.length >= MAX_SHARED_DASHBOARDS) {
        throw new UserFacingError(`At most ${MAX_SHARED_DASHBOARDS} dashboards of this kind on this site.`);
      }
    }

    const id = found?.item.id ?? randomUUID();
    if (found) await detachDashboard(accountId, found);
    const updated = new Date().toISOString();
    const ownerName = mode === 'private' ? '' : await getDisplayName(accountId);

    if (mode === 'publish') {
      // Keep the original publisher when an admin edits someone else's publication.
      const prev = found?.where === 'published' ? found.item : null;
      const entry = {
        id,
        name,
        gadgets,
        targets,
        ownerAccountId: prev?.ownerAccountId ?? accountId,
        ownerName: prev?.ownerName ?? ownerName,
        publisherOrg: prev?.publisherOrg ?? callerOrgNames.find((o) => authorOrgsOf(config).includes(o)),
        updated,
      };
      await kvs.set(PUBLISHED_DASH_KEY, [...((await kvs.get(PUBLISHED_DASH_KEY)) ?? []), entry]);
      console.info(`AUDIT publish: account ${accountId} published dashboard ${id} to ${targets.length} org(s)`);
      return { dashboard: { id, kind: 'pubMine', name, gadgets, targets, canEdit: true } };
    }
    if (mode === 'preset') {
      const entry = { id, name, gadgets, orgs: presetOrgs, ownerName, updated };
      await kvs.set(PRESET_DASH_KEY, [...((await kvs.get(PRESET_DASH_KEY)) ?? []), entry]);
      console.info(`AUDIT preset: admin ${accountId} saved recommended dashboard ${id} for ${presetOrgs.length || 'all'} org(s)`);
      return { dashboard: { id, kind: 'preset', name, gadgets, orgs: presetOrgs, canEdit: true } };
    }
    const sharedOrgs = mode === 'org' ? callerOrgNames : [];
    const key = userDashKey(accountId);
    await kvs.set(key, [...((await kvs.get(key)) ?? []), { id, name, gadgets, sharedOrgs, updated }]);
    if (sharedOrgs.length) {
      await updateIndex(orgDashKey, sharedOrgs, id, { id, name, gadgets, ownerAccountId: accountId, ownerName });
    }
    return { dashboard: { id, kind: 'mine', name, gadgets, shared: sharedOrgs.length > 0, canEdit: true } };
  }),
);

resolver.define(
  'deleteDashboard',
  handle('Deleting the dashboard', async (req) => {
    const accountId = requireCustomer(req);
    const found = await findOwnedDashboard(accountId, req.payload?.id, await isJiraAdminUser(accountId));
    if (!found) throw new UserFacingError('This dashboard no longer exists.');
    await detachDashboard(accountId, found);
    if (found.where !== 'mine') console.info(`AUDIT delete: account ${accountId} deleted ${found.where} dashboard ${found.item.id}`);
    return { ok: true };
  }),
);

// --- Gadget data -----------------------------------------------------------

const names = (arr) => (arr ?? []).map((x) => x?.name).filter(Boolean);

/** Which of `keys` the viewer may see (one restricted search; on any error: none). */
async function visibleKeys(keys, scope) {
  const clean = [...new Set(keys.filter((k) => ISSUE_KEY.test(k)))].slice(0, 100);
  if (!clean.length) return new Set();
  const finalJql = buildRestrictedJql({ customerJql: `key in (${clean.join(', ')})`, ...scope });
  if (!finalJql) return new Set();
  try {
    const page = await searchPage(finalJql, ['security', 'project'], 100);
    const allowed = await verifyAsReadUser((page.issues ?? []).filter((i) => isIssueVisible(i, scope)), scope);
    return new Set(allowed.map((i) => i.key));
  } catch (e) {
    console.warn('link visibility check failed; hiding links', e?.message);
    return new Set();
  }
}

/**
 * Where a key opens: always the app's read-only detail view, so opening a ticket never leaves Reporting.
 * Tickets of the admin-selected service projects (customers have portal access there) also carry their
 * portal address, which the detail view offers as "Open in portal" for commenting and acting on it.
 */
async function linkTargets() {
  const [desks, baseUrl, config] = await Promise.all([getServiceDesks(), getBaseUrl(), getConfig()]);
  const deskByProject = new Map(desks.map((d) => [d.projectKey, d.id]));
  const portalProjects = new Set(config.projectKeys ?? []);
  return (key) => {
    const project = key.split('-')[0];
    const desk = portalProjects.has(project) && deskByProject.get(project);
    return desk ? { detail: true, portal: `${baseUrl}/servicedesk/customer/portal/${desk}/${key}` } : { detail: true };
  };
}

async function iconsFor(issues) {
  const typeIcons = new Map();
  for (const i of issues) {
    const t = i.fields?.issuetype;
    if (t?.id && t.iconUrl && !typeIcons.has(t.id)) typeIcons.set(t.id, t.iconUrl);
  }
  return Object.fromEntries(await Promise.all([...typeIcons].map(async ([id, url]) => [id, await getIconDataUri(url)])));
}

/**
 * Approximate number of tickets for a restricted JQL (null if Jira does not answer). Counted as the app for the
 * scope's rules, so tickets a dedicated user's check drops afterwards are still included.
 */
async function approximateCount(finalJql) {
  try {
    const res = await api.asApp().requestJira(route`/rest/api/3/search/approximate-count`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      // buildRestrictedJql always appends " ORDER BY ..." last, so cut at the last occurrence.
      body: JSON.stringify({ jql: finalJql.slice(0, finalJql.lastIndexOf(' ORDER BY ')) }),
    });
    return (await readJson(res, 'Count')).count ?? null;
  } catch (e) {
    console.warn('approximate count failed', e.message);
    return null;
  }
}

/** Is a ticket of this scope read as the organization's dedicated user (not as the app)? */
const readsAsReadUser = (scope, key) => Boolean(scope?.mapping) && needsReadUserCheck(scope)(key);

/**
 * All comments of a ticket the scope already returned, with Jira's rendered text (which names the attachments
 * a comment refers to): as the dedicated user for tickets that came through its rules, otherwise as the app.
 * Returns { comments, complete }; complete is false if not every comment could be read.
 */
async function getAllComments(key, scope) {
  const comments = [];
  try {
    for (let startAt = 0; startAt < MAX_COMMENTS_SCANNED; startAt += 100) {
      const path = `/rest/api/3/issue/${key}/comment?orderBy=-created&maxResults=100&startAt=${startAt}&expand=renderedBody`;
      const page = readsAsReadUser(scope, key)
        ? await asReadUser(scope, path)
        : await readJson(await api.asApp().requestJira(assumeTrustedRoute(path), JSON_ACCEPT), 'Load comments');
      comments.push(...(page?.comments ?? []));
      if (!page?.comments?.length || comments.length >= (page.total ?? 0)) return { comments, complete: true };
    }
    return { comments, complete: false };
  } catch (e) {
    if (e instanceof ReadUserFailedError) throw e;
    console.warn(`comments of ${key} could not be read: ${e.message}`);
    return { comments: [], complete: false };
  }
}

/** Ids of the attachments the portal shows for a request (as the app); none if they cannot be read. */
async function getPortalAttachmentIds(key) {
  const values = [];
  try {
    for (let start = 0; start < 500; ) {
      const res = await api.asApp().requestJira(route`/rest/servicedeskapi/request/${key}/attachment?start=${start}&limit=50`, JSON_ACCEPT);
      const page = await readJson(res, 'Load request attachments');
      values.push(...(page.values ?? []));
      if (page.isLastPage || !page.values?.length) break;
      start = page.start + page.size;
    }
  } catch (e) {
    console.warn(`portal attachments of ${key} could not be read: ${e.message}`);
    return new Set();
  }
  return portalAttachmentIds(values);
}

const TICKET_FILES_TTL_MS = 60 * 1000;
const TICKET_FILES_MAX = 200;
/** Which files a caller may load from a ticket they just opened: `${accountId}|${viewAs}|${key}` -> entry. */
const ticketFiles = new Map();
const ticketFilesKey = (req, key) => JSON.stringify([req.context.accountId, req.payload?.viewAs ?? null, key]);

/**
 * A ticket with the caller's access, everything the read-only view and the file download need:
 * { scope, ctx, issue, attachments, comments, descriptionHtml }. Throws "not found" if the caller may not see it.
 */
async function loadTicket(req, key, what) {
  if (!ISSUE_KEY.test(key)) throw new UserFacingError('Invalid ticket key.');
  const ctx = await getChartContext();
  const scope = await getScope(req, req.payload?.viewAs, what, key);
  const finalJql = buildRestrictedJql({ customerJql: `key = ${key}`, ...scope });
  const notFound = new UserFacingError('This ticket does not exist or you are not allowed to see it.');
  if (!finalJql) throw notFound;
  const fields = [
    'summary', 'status', 'issuetype', 'priority', 'created', 'updated', 'resolutiondate', 'duedate', 'assignee',
    'reporter', 'fixVersions', 'components', 'labels', 'description', 'issuelinks', 'project', 'security', 'resolution',
    'attachment',
    ...ctx.customFields.map((c) => c.id),
    ...(ctx.requestTypeField ? [ctx.requestTypeField] : []),
  ];
  let page;
  try {
    page = await searchPage(finalJql, fields, 1, undefined, 'renderedFields');
  } catch (e) {
    if (e instanceof ReadUserFailedError) throw e;
    if (e instanceof UserFacingError) throw notFound; // e.g. key does not exist
    throw e;
  }
  const found = (page.issues ?? []).filter((i) => i.key === key && isIssueVisible(i, scope));
  const [issue] = await verifyAsReadUser(found, scope);
  if (!issue) throw notFound;
  await nameAssets([issue]);

  const isServiceProject = (await getServiceDesks()).some((d) => d.projectKey === issue.fields.project?.key);
  const [{ comments, complete }, portalIds] = await Promise.all([
    getAllComments(key, scope),
    isServiceProject ? getPortalAttachmentIds(key) : null,
  ]);
  const descriptionHtml = issue.renderedFields?.description ?? '';
  const attachments = visibleAttachments({
    attachments: issue.fields.attachment,
    descriptionHtml,
    comments,
    commentsComplete: complete,
    portalIds,
  });
  if (ticketFiles.size >= TICKET_FILES_MAX) ticketFiles.clear();
  ticketFiles.set(ticketFilesKey(req, key), {
    expires: Date.now() + TICKET_FILES_TTL_MS,
    scope,
    asReadUser: readsAsReadUser(scope, key),
    files: new Map(attachments.map((a) => [a.id, a])),
  });
  return { scope, ctx, issue, attachments, comments, descriptionHtml };
}

/** The bytes of one Jira REST path, as the scope's dedicated user or as the app: { buffer, type } or null. */
async function fetchBytes(entry, path, { maxBytes = PIECE_BYTES, range = null } = {}) {
  const extra = range ? { Range: `bytes=${range.start}-${range.end}` } : {};
  let res;
  if (entry.asReadUser) {
    const { mapping } = entry.scope;
    try {
      res = await fetchWithCredentials(await credentialsOf(mapping), path, { headers: { Accept: '*/*', ...extra } });
    } catch (e) {
      if (e instanceof ReadUserError) throw await readUserFailed(entry.scope, e);
      throw e;
    }
  } else {
    res = await api.asApp().requestJira(assumeTrustedRoute(path), { headers: { Accept: '*/*', ...extra } });
  }
  if (!res.ok) {
    console.warn(`file ${path.split('?')[0]}: HTTP ${res.status}`);
    return null;
  }
  const length = Number(res.headers.get('content-length'));
  if (length > maxBytes) return null;
  const buffer = Buffer.from(await res.arrayBuffer());
  if (buffer.length > maxBytes) return null;
  // partial: Jira honoured the Range header, so the buffer is the requested piece and not the whole file.
  return { buffer, type: (res.headers.get('content-type') ?? '').split(';')[0].trim(), partial: res.status === 206 };
}

// The last whole file read for a piece, kept briefly: when Jira ignores the Range header, the following pieces of
// the same file are cut from it instead of reading the file again (only helps on the same warm instance).
let lastWholeFile = null;

/** Piece `part` of a listed file: a Buffer, or null. Reads only that piece where Jira allows it. */
async function filePiece(entry, cacheKey, file, part) {
  const range = pieceRange(file.size, part);
  if (!range) return null;
  const cut = (buffer) => buffer.subarray(range.start, range.end + 1);
  if (lastWholeFile?.key === cacheKey && lastWholeFile.expires > Date.now()) return cut(lastWholeFile.buffer);
  const single = pieceCount(file.size) === 1;
  const data = await fetchBytes(entry, `/rest/api/3/attachment/content/${file.id}?redirect=false`, {
    maxBytes: MAX_FILE_BYTES,
    range: single ? null : range,
  });
  if (!data) return null;
  if (data.partial) return data.buffer.length <= PIECE_BYTES ? data.buffer : null;
  if (!single) {
    console.log(`file ${file.id}: no partial read, whole file (${data.buffer.length} bytes) for piece ${part}`);
    lastWholeFile = { key: cacheKey, expires: Date.now() + TICKET_FILES_TTL_MS, buffer: data.buffer };
  }
  return cut(data.buffer);
}

/**
 * One attachment of a ticket for the read-only view. Only files the ticket view listed for this caller
 * (loadTicket) are served, read with the same access as the ticket.
 * size 'thumb' and 'view' return a preview: { name, mimeType, dataUri } (large images scaled down by Jira).
 * size 'full' returns the file itself in pieces, one call per piece: { name, mimeType, part, parts, data }
 * (data: base64 of that piece). The access log gets one entry per file, when its first piece was read.
 */
resolver.define(
  'attachmentFile',
  handle('Loading the file', async (req) => {
    requireCustomer(req);
    const key = String(req.payload?.key ?? '');
    const id = String(req.payload?.id ?? '');
    const size = ['thumb', 'view'].includes(req.payload?.size) ? req.payload.size : 'full';
    if (!ISSUE_KEY.test(key) || !/^\d{1,15}$/.test(id)) throw new UserFacingError('Invalid file.');
    const cacheKey = ticketFilesKey(req, key);
    let entry = ticketFiles.get(cacheKey);
    if (!entry || entry.expires < Date.now()) {
      await loadTicket(req, key, 'attachment');
      entry = ticketFiles.get(cacheKey);
    }
    const file = entry?.files.get(id);
    if (!file) throw new UserFacingError('This file does not exist or you are not allowed to see it.');
    const tooLarge = new UserFacingError(`This file is too large to open here (${fileSize(file.size)}).`);
    const failed = new UserFacingError('This file could not be loaded.');

    if (size === 'full') {
      if (file.tooLarge) throw tooLarge;
      const part = Number(req.payload?.part ?? 0);
      const piece = await filePiece(entry, `${cacheKey}|${id}`, file, part);
      if (!piece) throw failed;
      if (part === 0 && entry.scope.auditEntry) {
        await audit({ ...entry.scope.auditEntry, action: 'attachment', target: `${key}/${id}`, detail: file.filename });
      }
      return {
        name: file.filename,
        mimeType: file.image ? file.mimeType : 'application/octet-stream',
        part,
        parts: pieceCount(file.size),
        data: piece.toString('base64'),
      };
    }

    let data = null;
    if (file.image && (size === 'thumb' || file.size > PREVIEW_DIRECT_BYTES)) {
      const px = size === 'thumb' ? 160 : 1400;
      data = await fetchBytes(entry, `/rest/api/3/attachment/thumbnail/${id}?redirect=false&fallbackToDefault=false&width=${px}&height=${px}`);
      if (data && !data.type.startsWith('image/')) data = null;
    }
    if (!data) {
      if (file.size > PIECE_BYTES) throw tooLarge;
      data = await fetchBytes(entry, `/rest/api/3/attachment/content/${id}?redirect=false`);
      if (data && file.image) data.type = file.mimeType;
      else if (data) data.type = 'application/octet-stream';
    }
    if (!data) throw failed;
    return { name: file.filename, mimeType: data.type, dataUri: `data:${data.type};base64,${data.buffer.toString('base64')}` };
  }),
);

const SUGGEST_TTL_MS = 10 * 60 * 1000;
const SUGGEST_MAX_PROJECTS = 12;
const suggestCache = new Map(); // Jira path -> { expires, names } (this instance only)

/** Names from a Jira list endpoint, read as the app; [] when it can't be read. pick(json) returns the names. */
async function suggestNames(path, pick) {
  const hit = suggestCache.get(path);
  if (hit && hit.expires > Date.now()) return hit.names;
  let names = [];
  try {
    const res = await api.asApp().requestJira(assumeTrustedRoute(path), { headers: { Accept: 'application/json' } });
    if (res.ok) names = pick(await res.json()) ?? [];
    else console.warn(`suggestions ${path}: HTTP ${res.status}`);
  } catch (e) {
    console.warn(`suggestions ${path}: ${e.message}`);
  }
  if (suggestCache.size >= 300) suggestCache.clear();
  suggestCache.set(path, { expires: Date.now() + SUGGEST_TTL_MS, names });
  return names;
}

const USED_STATUS_ROUNDS = 25;

/**
 * Names of the statuses that tickets of a project are in right now (whole project, as the app), or null when
 * that can't be found out. A workflow can hold statuses no ticket uses, including helper steps named like
 * actions ("Assign to me"); those are not worth suggesting. Each round asks for tickets in a status not seen
 * yet, so it takes about as many small searches as there are statuses in use. Kept for 10 minutes.
 */
async function usedStatuses(projectKey) {
  const cacheKey = `used-statuses:${projectKey}`;
  const hit = suggestCache.get(cacheKey);
  if (hit && hit.expires > Date.now()) return hit.names;
  let names = null;
  try {
    const found = new Set();
    for (let round = 0; round < USED_STATUS_ROUNDS; round += 1) {
      const rest = found.size ? ` AND status not in (${[...found].map(quoteJql).join(', ')})` : '';
      const page = await searchPage(`project = ${quoteJql(projectKey)}${rest}`, ['status'], 100);
      const before = found.size;
      for (const i of page.issues ?? []) if (i.fields?.status?.name) found.add(i.fields.status.name);
      if (found.size === before) break;
    }
    names = [...found];
  } catch (e) {
    console.warn(`suggestions: statuses in use of ${projectKey}: ${e.message}`);
  }
  suggestCache.set(cacheKey, { expires: Date.now() + SUGGEST_TTL_MS, names });
  return names;
}

const namesOf = (list) => (Array.isArray(list) ? list : list?.values ?? []).map((x) => x?.name).filter(Boolean);

/**
 * Suggestion data for the JQL field, for the caller's (or view-as organization's) scope:
 * { fields: [{ name, kind, values, aliases }] } (src/lib/suggest.js).
 *  - Fields: a fixed list of system fields plus the admin-approved custom fields. No people fields.
 *  - Type names: from the workflows of the projects in the scope. Status names: the statuses that tickets of
 *    those projects are in right now (usedStatuses); the workflow's statuses if that can't be found out.
 *  - Component and version names: only for projects the organization's dedicated user is named in. That user
 *    may browse those projects, so their components and versions are not news to the organization. The
 *    service projects are shared by all organizations, so their components and versions are not suggested.
 *  - Priority and resolution names are site-wide lists.
 * Suggestions only help typing: the search itself stays restricted as before.
 */
resolver.define(
  'jqlSuggestions',
  handle('Loading suggestions', async (req) => {
    requireCustomer(req);
    const [scope, ctx, changeOnly] = await Promise.all([getScope(req, req.payload?.viewAs, 'suggestions'), getChartContext(), changeOnlyFieldIds()]);
    const projects = scopeProjectKeys(scope.rules ?? []).filter((k) => /^[A-Z][A-Z0-9_]{1,19}$/.test(k)).sort();
    const base = new Set(scope.baseProjects ?? projects);
    const some = projects.slice(0, SUGGEST_MAX_PROJECTS);
    const granted = scope.mapping ? some.filter((k) => !base.has(k)) : [];
    const perProject = (keys, tail, pick) => Promise.all(keys.map((k) => suggestNames(`/rest/api/3/project/${k}/${tail}`, pick)));
    const [workflows, inUse, components, versions, priorities, resolutions] = await Promise.all([
      perProject(some, 'statuses', (types) => (types ?? []).map((t) => ({ type: t?.name, statuses: namesOf(t?.statuses) }))),
      Promise.all(some.map(usedStatuses)),
      perProject(granted, 'components', namesOf),
      perProject(granted, 'versions', namesOf),
      suggestNames('/rest/api/3/priority', namesOf),
      suggestNames('/rest/api/3/resolution', namesOf),
    ]);
    const types = workflows.flat();
    const statuses = inUse.flatMap((used, i) => used ?? workflows[i].flatMap((t) => t.statuses));
    return buildSuggestData({
      lists: {
        projects,
        types: types.map((t) => t.type),
        statuses,
        components: components.flat(),
        versions: versions.flat(),
        priorities,
        resolutions,
      },
      customFields: await Promise.all(
        ctx.customFields.map(async (c) => ({
          id: c.id,
          name: c.name,
          values: c.asset ? (await assetValuesFor(c, { orgs: scope.orgs, projectKeys: some })).names : [],
          onlyType: changeOnly.includes(c.id) ? CHANGE_WORK_TYPE : null,
        })),
      ),
    });
  }),
);

/** One page of a "Filter results" table gadget, in the viewer's scope. */
resolver.define(
  'tableData',
  handle('Loading the table', async (req) => {
    const p = req.payload ?? {};
    const ctx = await getChartContext();
    const table = normaliseTable({ columns: p.columns, sort: p.sort, pageSize: p.pageSize }, ctx);
    const scope = await getScope(req, p.viewAs, 'table', p.jql ?? '');
    const finalJql = buildRestrictedJql({ customerJql: p.jql ?? '', ...scope, orderBy: orderByFor(table.sort, ctx) });
    const columnsMeta = availableColumns(ctx).filter((c) => table.columns.includes(c.id));
    const columns = table.columns.map((id) => columnsMeta.find((c) => c.id === id));
    if (!finalJql) return { columns, rows: [], total: 0, nextPageToken: null, info: 'Your organization has no tickets available here.' };

    const token = typeof p.pageToken === 'string' && p.pageToken.length < 2000 ? p.pageToken : undefined;
    const [page, total] = await Promise.all([
      searchPage(finalJql, withWorkType(tableFields(table.columns, ctx)), table.pageSize, token),
      token ? Promise.resolve(null) : approximateCount(finalJql),
    ]);
    const issues = await verifyAsReadUser((page.issues ?? []).filter((i) => isIssueVisible(i, scope)), scope);
    await nameAssets(issues);
    const wantLinks = table.columns.includes('links');
    const linked = wantLinks ? issues.flatMap(linkedIssues) : [];
    const [visible, target, icons] = await Promise.all([
      wantLinks ? visibleKeys(linked.map((l) => l.key), scope) : new Set(),
      linkTargets(),
      table.columns.includes('type') ? iconsFor(issues) : {},
    ]);

    const rows = issues.map((i) => {
      const cells = Object.fromEntries(table.columns.map((c) => [c, cellValue(c, i, ctx)]));
      if (wantLinks) {
        cells.links = linkedIssues(i)
          .filter((l) => visible.has(l.key))
          .map((l) => ({ ...l, ...target(l.key) }));
      }
      return { key: i.key, ...target(i.key), cells };
    });
    return {
      columns,
      rows,
      icons,
      total,
      nextPageToken: page.isLast ? null : page.nextPageToken ?? null,
      refreshed: new Date().toISOString(),
    };
  }),
);

/** Read-only ticket view for keys that have no portal page (e.g. mapped Jira Software projects). */
resolver.define(
  'issueDetail',
  handle('Loading the ticket', async (req) => {
    const key = String(req.payload?.key ?? '');
    const { scope, ctx, issue, attachments, comments, descriptionHtml } = await loadTicket(req, key, 'ticket detail');
    const f = issue.fields;
    const links = linkedIssueDetails(issue);
    const [visible, target, icons] = await Promise.all([
      visibleKeys(links.map((l) => l.key), scope),
      linkTargets(),
      iconsFor([issue, ...(f.issuelinks ?? []).map((l) => l.outwardIssue ?? l.inwardIssue).filter(Boolean)]),
    ]);
    // Embedded screenshots appear only inside text that is shown; the budget is shared by the whole ticket.
    const files = new Map(attachments.map((a) => [a.id, a]));
    const budget = { images: MAX_INLINE_IMAGES, chars: 20000 };
    const descriptionBlocks = f.description ? adfToBlocks(f.description, descriptionHtml, files, budget) : [];
    budget.chars = 200000;
    return {
      key,
      comments: commentViews(comments, files, budget, MAX_COMMENTS),
      // Customers may add a comment (posted as the dedicated user) when the admin allowed it; see addComment.
      canComment: canComment({ mapping: scope.mapping, viewingAs: scope.viewingAs, fromReadUser: readsAsReadUser(scope, key) }),
      attachments,
      descriptionBlocks,
      ...target(key),
      summary: f.summary ?? '',
      type: { name: f.issuetype?.name ?? '', id: f.issuetype?.id ?? null },
      icons,
      status: { name: f.status?.name ?? '', category: f.status?.statusCategory?.key ?? '' },
      // Shown next to the status, as in Jira; null while unresolved.
      resolution: f.resolution?.name ?? null,
      project: f.project?.name ?? '',
      dates: { created: f.created ?? null, updated: f.updated ?? null, resolved: f.resolutiondate ?? null },
      fields: [
        ['Work type', f.issuetype?.name],
        ['Priority', f.priority?.name],
        ['Request type', ctx.requestTypeField ? f[ctx.requestTypeField]?.requestType?.name : ''],
        ['Assignee', f.assignee?.displayName ?? 'Unassigned', f.assignee ? 'user' : undefined],
        ['Reporter', f.reporter?.displayName, 'user'],
        ['Due', f.duedate, 'date'],
        ['Fix versions', names(f.fixVersions).join(', ')],
        ['Components', names(f.components).join(', ')],
        ['Labels', (f.labels ?? []).join(', ')],
        // Approved custom fields go under "More fields", as in Jira; asset fields (Product …) are shown as cards in
        // the key details instead.
        ...ctx.customFields.map((c) => (c.asset ? [c.name, assetValueNames(f[c.id]), 'asset'] : [c.name, customCell(f[c.id]), undefined, true])),
      ]
        .filter(([, v]) => (Array.isArray(v) ? v.length : v))
        .map(([label, value, kind, more]) => ({ label, value, kind, ...(more ? { more: true } : {}) })),
      description: f.description ? adfToText(f.description).trim().slice(0, 20000) : '',
      links: links.filter((l) => visible.has(l.key)).map((l) => ({ ...l, ...target(l.key) })),
    };
  }),
);

/**
 * Add a comment to a software ticket from the read-only view (lib/comments.js). Portal customers can't comment
 * on software projects themselves, so it is posted as the organization's dedicated user, starting with the
 * customer's name. The ticket is loaded with the caller's access first, exactly as for viewing it; whether the
 * dedicated user may comment there (Add Comments, and write:jira-work for scoped tokens and service accounts)
 * is Jira's decision.
 */
resolver.define(
  'addComment',
  handle('Adding the comment', async (req) => {
    const key = String(req.payload?.key ?? '');
    // The comment box sends its formatted document; plain text is still accepted.
    let text;
    let content;
    try {
      if (req.payload?.doc) ({ text, content } = editorToAdf(req.payload.doc));
      else text = normaliseCommentText(req.payload?.text);
    } catch (e) {
      if (e instanceof CommentInputError || e instanceof RichTextError) throw new UserFacingError(e.message);
      throw e;
    }
    const { scope } = await loadTicket(req, key, 'comment check');
    if (!canComment({ mapping: scope.mapping, viewingAs: scope.viewingAs, fromReadUser: readsAsReadUser(scope, key) })) {
      throw new UserFacingError("Comments can't be added to this ticket here.");
    }
    const entry = { ...scope.auditEntry, action: 'comment', target: key };
    const authorName = await getDisplayName(req.context.accountId);
    let created;
    try {
      created = await requestAsReadUser(scope.mapping, `/rest/api/3/issue/${encodeURIComponent(key)}/comment`, {
        method: 'POST',
        body: { body: commentAdf({ text, content, authorName, org: scope.mapping.org }) },
      });
    } catch (e) {
      if (!(e instanceof ReadUserError)) throw e;
      console.warn(`comment on ${key} as the dedicated user of ${scope.mapping.org} failed: ${e.message}`);
      await audit({ ...entry, result: 'error', detail: `${e.kind}${e.status ? ` HTTP ${e.status}` : ''}` });
      if (e.status === 403) {
        throw new UserFacingError("Your organization's Jira user may not comment on this ticket. Please contact your administrator.");
      }
      if (e.status === 401 || e.kind === 'missing-token') {
        throw new UserFacingError(
          "The comment could not be posted because Jira refused your organization's Jira user. Please contact your administrator.",
        );
      }
      if (e.status === 400) throw new UserFacingError(`The comment could not be posted: ${jiraErrorText(e.body) || 'Jira refused it.'}`);
      throw new UserFacingError('The comment could not be posted. Please try again later.');
    }
    // The next view must show it: drop cached comment pages and file lists of this ticket.
    for (const k of readCache.keys()) if (k.includes(`/issue/${key}/comment`)) readCache.delete(k);
    ticketFiles.delete(ticketFilesKey(req, key));
    await audit({ ...entry, detail: created?.id ? `comment ${created.id}` : undefined });
    return { id: created?.id ? String(created.id) : null };
  }),
);

// --- Organization → dedicated Jira user ------------------------------------
//
// The admin stores, per organization, a dedicated Jira user's email + API token. The token lives in Forge
// secret storage (never in the config, never sent back to the browser). With it the app reads, AS THAT USER,
// which projects the user can browse and which security levels it can see there (cached for GRANT_TTL_MS).
// Only projects that name the user individually in Browse Projects count (namedInBrowse);
// customers of the organization get those tickets on top of their own requests (getScope). Searching runs as
// the app, so paging, sorting and totals cover both; every ticket found this way is then checked as the
// dedicated user (verifyAsReadUser), and the ticket view reads its comments as that user.

const GRANT_TTL_MS = 10 * 60 * 1000;

const GRANT_RULE = 'named-in-browse'; // cached grants from an older rule are not reused
const grantKey = (id) => `mapping-grants:${id}`;

/** Mappings in the current format (older project-based mappings are ignored). */
const dedicatedMappings = (config) =>
  (config.orgMappings ?? []).filter((m) => m?.id && m.org && (authOf(m) === AUTH_OAUTH ? m.clientId : m.email));
/** Who a mapping signs in as (client id or email), for cache keys and logs. */
const signInOf = (m) => (authOf(m) === AUTH_OAUTH ? `oauth:${m.clientId}` : `token:${m.email}:${viaOf(m)}`);
const publicMapping = (m) => ({
  id: m.id,
  org: m.org,
  auth: authOf(m), // 'oauth' (service account, client id + secret) or 'token' (email + API token)
  ...(authOf(m) === AUTH_OAUTH ? { clientId: m.clientId } : { email: m.email, via: viaOf(m) }), // via: 'site' (classic) or 'gateway' (scoped)
  accountId: m.accountId,
  displayName: m.displayName,
  allowComments: Boolean(m.allowComments), // customers may comment on software tickets (lib/comments.js)
});

const JSON_ACCEPT = { headers: { Accept: 'application/json' } };

/**
 * Is `accountId` named individually in the Browse Projects permission of a project (lib/mapping.js browseGrant)?
 * Read as the app: the permission scheme and, only if the user is not named there directly, the individual
 * members of the project roles that hold Browse Projects. Anything that cannot be read counts as not named.
 */
async function namedInBrowse(key, accountId) {
  try {
    const scheme = await readJson(
      await api.asApp().requestJira(route`/rest/api/3/project/${key}/permissionscheme?expand=permissions`, JSON_ACCEPT),
      'Read permission scheme',
    );
    const holders = browseHolders(scheme);
    const direct = browseGrant({ holders, accountId });
    if (direct.named) return direct;
    const roleIds = [...new Set(holders.filter((h) => h.type === 'projectRole' && h.parameter).map((h) => String(h.parameter)))];
    const roleActors = {};
    await Promise.all(
      roleIds.map(async (id) => {
        const role = await readJson(await api.asApp().requestJira(route`/rest/api/3/project/${key}/role/${id}`, JSON_ACCEPT), 'Read project role');
        roleActors[id] = (role.actors ?? []).map((a) => a.actorUser?.accountId).filter(Boolean);
      }),
    );
    return browseGrant({ holders, accountId, roleActors });
  } catch (e) {
    console.warn(`mapping: Browse Projects of ${key} could not be read: ${e.message}`);
    return { named: false, reason: 'its permissions could not be read (see the app log)' };
  }
}

/**
 * What a dedicated user grants: [{ key, levels }] for the projects it can browse AND is named in individually,
 * the browsable projects left out ([{ key, reason }]), and whether the project list was cut off.
 * `creds`: the dedicated user's credentials (read-user.js credentialsOf).
 */
async function readUserPermissions(creds) {
  const { accountId } = await getAsDedicatedUser(creds, '/rest/api/3/myself');
  const keys = [];
  let truncated = false;
  for (let startAt = 0; ; startAt += 50) {
    const page = await getAsDedicatedUser(creds, `/rest/api/3/project/search?action=browse&maxResults=50&startAt=${startAt}&orderBy=key`);
    keys.push(...page.values.map((p) => p.key));
    if (keys.length >= MAX_GRANT_PROJECTS) {
      truncated = keys.length > MAX_GRANT_PROJECTS || !page.isLast;
      break;
    }
    if (page.isLast || !page.values.length) break;
  }
  const projects = keys.slice(0, MAX_GRANT_PROJECTS);
  const out = [];
  const excluded = [];
  for (let i = 0; i < projects.length; i += 10) {
    const chunk = await Promise.all(
      projects.slice(i, i + 10).map(async (key) => {
        const grant = await namedInBrowse(key, accountId);
        if (!grant.named) return { key, reason: grant.reason };
        // "Returns all issue security levels for the project that the user has access to."
        const r = await getAsDedicatedUser(creds, `/rest/api/3/project/${encodeURIComponent(key)}/securitylevel`);
        return { key, levels: (r.levels ?? []).map((l) => l.name) };
      }),
    );
    for (const p of chunk) (p.levels ? out : excluded).push(p);
  }
  return { projectLevels: out, excluded, truncated };
}

/**
 * Scope rules from what the scope's dedicated user can browse, cached in KVS for GRANT_TTL_MS. If the user
 * cannot be used (token missing or rejected, Jira error), the request fails; there is no fallback.
 */
async function getGrantRules(scope) {
  const { mapping } = scope;
  const now = Date.now();
  const hit = await kvs.get(grantKey(mapping.id));
  if (hit && hit.rule === GRANT_RULE && hit.signIn === signInOf(mapping) && hit.expires > now && Array.isArray(hit.projectLevels)) {
    return grantsFromPermissions(hit.projectLevels);
  }
  let permissions;
  try {
    permissions = await readUserPermissions(await credentialsOf(mapping));
  } catch (e) {
    if (e instanceof ReadUserError) throw await readUserFailed(scope, e);
    throw e;
  }
  if (permissions.truncated) console.warn(`mapping ${mapping.org}: dedicated user can browse more than ${MAX_GRANT_PROJECTS} projects; cut off`);
  await kvs.set(grantKey(mapping.id), { rule: GRANT_RULE, signIn: signInOf(mapping), projectLevels: permissions.projectLevels, expires: now + GRANT_TTL_MS });
  return grantsFromPermissions(permissions.projectLevels);
}

/** What a mapping's dedicated user can browse right now, or the reason it could not be read. */
async function getGrants(mapping) {
  const checked = new Date().toISOString();
  try {
    const { projectLevels, excluded, truncated } = await readUserPermissions(await credentialsOf(mapping));
    return { projectLevels, excluded, truncated, checked };
  } catch (e) {
    console.error(`mapping ${mapping.org}: reading the dedicated user's permissions failed: ${e.message}`);
    return {
      projectLevels: [],
      error: e.auth ? rejectedMessage(mapping) : 'Reading the permissions failed (see the app log).',
      checked,
    };
  }
}

/** For the admin: why Atlassian refused a mapping's credentials. */
function rejectedMessage(m) {
  const scopes = `the scopes ${REQUIRED_SCOPES.join(' and ')}`;
  if (authOf(m) === AUTH_OAUTH) return `Atlassian rejected the client ID or secret, or the credential lacks ${scopes}.`;
  if (viaOf(m) === VIA_GATEWAY) return `Jira rejected the email or scoped API token, or the token lacks ${scopes}.`;
  return 'Jira rejected the email or API token.';
}

const grantSummary = (g) => ({
  checked: g.checked,
  error: g.error ?? null,
  truncated: Boolean(g.truncated),
  projects: (g.projectLevels ?? []).map((p) => ({ key: p.key, levels: p.levels })),
  excluded: (g.excluded ?? []).map((p) => ({ key: p.key, reason: p.reason })),
});

/**
 * Admin: save the organization → dedicated user mappings. New tokens are checked against Jira (/myself)
 * before anything is stored; removed mappings lose their token and cache.
 */
resolver.define(
  'saveMappings',
  handle('Saving the mappings', async (req) => {
    await assertJiraAdmin(req);
    const config = await getConfig();
    const existing = dedicatedMappings(config);
    const input = normaliseOrgMappings(req.payload?.orgMappings, {
      knownOrgNames: await getAllOrgNames(),
      existing,
      authorOrgs: authorOrgsOf(config),
    });

    // Verify every new secret or token first, so a typo never replaces a working one.
    const saved = [];
    for (const m of input) {
      const prev = existing.find((x) => x.id === m.id);
      if (!m.credential) {
        saved.push({ ...prev, org: m.org, allowComments: m.allowComments });
        continue;
      }
      const oauth = m.auth === AUTH_OAUTH;
      const what = oauth ? 'client ID or secret of the service account' : 'email or API token of the dedicated user';
      let found;
      try {
        found = await identifyCredential(
          oauth ? { auth: m.auth, clientId: m.clientId, secret: m.credential } : { auth: m.auth, email: m.email, token: m.credential },
        );
      } catch (e) {
        console.warn(`mapping ${m.org}: credential check failed: ${e.message}`);
        throw new UserFacingError(
          e.auth
            ? `${m.org}: Atlassian rejected the ${what}. ${oauth ? 'The credential' : 'A scoped token'} needs the scopes ${REQUIRED_SCOPES.join(' and ')}.`
            : `${m.org}: checking the ${oauth ? 'client credentials' : 'API token'} failed.`,
        );
      }
      const { me, via, scopes } = found;
      if (!oauth && me.emailAddress && me.emailAddress.toLowerCase() !== m.email) {
        throw new UserFacingError(`${m.org}: the API token belongs to a different user.`);
      }
      const missing = missingScopes(scopes);
      if (missing.length) throw new UserFacingError(`${m.org}: the service account's credential lacks the scope ${missing.join(' and ')}.`);
      const id = m.id ?? randomUUID();
      saved.push({
        id,
        org: m.org,
        auth: m.auth,
        ...(oauth ? { clientId: m.clientId } : { email: m.email, via }),
        accountId: me.accountId,
        displayName: me.displayName,
        allowComments: m.allowComments,
        credential: m.credential,
      });
      console.info(`mapping ${m.org}: ${oauth ? `service account client ${m.clientId}` : `API token via ${via}`} is ${me.accountId}`);
    }

    // Store the new secret or token under the key of its sign-in type and drop the other one.
    for (const m of saved) {
      if (!m.credential) continue;
      const oauth = m.auth === AUTH_OAUTH;
      await kvs.setSecret(oauth ? secretKey(m.id) : tokenKey(m.id), m.credential);
      await kvs.deleteSecret(oauth ? tokenKey(m.id) : secretKey(m.id));
      await forgetAccessToken(m.id);
    }
    const keep = new Set(saved.map((m) => m.id));
    for (const m of config.orgMappings ?? []) {
      if (!m?.id || keep.has(m.id)) continue;
      await kvs.deleteSecret(tokenKey(m.id));
      await kvs.deleteSecret(secretKey(m.id));
      await forgetAccessToken(m.id);
    }
    for (const m of existing) await kvs.delete(grantKey(m.id));
    readCache.clear();
    const orgMappings = saved.map(publicMapping);
    await kvs.set(CONFIG_KEY, { ...(await getConfig()), orgMappings, projectGroups: undefined });
    console.info(
      `AUDIT mappings: admin ${req.context.accountId} saved ${orgMappings.length} dedicated user mapping(s)` +
        (orgMappings.length ? `: ${orgMappings.map((m) => `${m.org} -> ${m.accountId}`).join(', ')}` : ''),
    );
    const before = new Map(existing.map((m) => [m.id, m]));
    for (const m of saved) {
      const prev = before.get(m.id);
      if (!prev || m.credential || prev.org !== m.org || Boolean(prev.allowComments) !== Boolean(m.allowComments)) {
        await audit({ accountId: req.context.accountId, org: m.org, mode: 'admin', action: 'mapping-saved', target: m.accountId });
      }
    }
    for (const m of existing) {
      if (!keep.has(m.id)) await audit({ accountId: req.context.accountId, org: m.org, mode: 'admin', action: 'mapping-removed', target: m.accountId });
    }
    return { orgMappings };
  }),
);

/** Admin: what a mapping's dedicated user grants right now (read fresh). */
resolver.define(
  'checkMapping',
  handle('Checking the dedicated user', async (req) => {
    await assertJiraAdmin(req);
    const m = dedicatedMappings(await getConfig()).find((x) => x.id === req.payload?.id);
    if (!m) throw new UserFacingError('This mapping no longer exists. Save the mappings first.');
    const grants = await getGrants(m);
    const warnings = grants.error ? [] : mappingWarnings({ org: m.org, projectLevels: grants.projectLevels, allOrgNames: await getAllOrgNames() });
    await audit({
      accountId: req.context.accountId,
      org: m.org,
      mode: 'admin',
      action: 'check-access',
      target: m.accountId,
      result: grants.error ? 'error' : 'ok',
      detail: grants.error ?? (warnings.length ? `${warnings.length} warning(s)` : null),
    });
    return { ...grantSummary(grants), warnings };
  }),
);

/** Admin: the access log (newest first, optionally one organization). */
resolver.define(
  'getAuditLog',
  handle('Loading the access log', async (req) => {
    await assertJiraAdmin(req);
    const org = typeof req.payload?.org === 'string' && req.payload.org ? req.payload.org : null;
    return readAudit({ org });
  }),
);

/** Admin: published + recommended dashboards (for the overview and deleting). */
resolver.define(
  'adminListDashboards',
  handle('Loading dashboards', async (req) => {
    await assertJiraAdmin(req);
    const [published, presets] = await Promise.all([kvs.get(PUBLISHED_DASH_KEY), kvs.get(PRESET_DASH_KEY)]);
    const brief = (d) => ({ id: d.id, name: d.name, gadgets: (d.gadgets ?? []).length, targets: d.targets, orgs: d.orgs, ownerName: d.ownerName, updated: d.updated });
    return { published: (published ?? []).map(brief), presets: (presets ?? []).map(brief) };
  }),
);

resolver.define(
  'adminDeleteDashboard',
  handle('Deleting the dashboard', async (req) => {
    await assertJiraAdmin(req);
    const { id, kind } = req.payload ?? {};
    const key = kind === 'preset' ? PRESET_DASH_KEY : PUBLISHED_DASH_KEY;
    const list = (await kvs.get(key)) ?? [];
    const next = list.filter((d) => d.id !== id);
    if (next.length === list.length) throw new UserFacingError('This dashboard no longer exists.');
    await kvs.set(key, next);
    console.info(`AUDIT delete: admin ${req.context.accountId} deleted ${kind === 'preset' ? 'recommended' : 'published'} dashboard ${id}`);
    return { ok: true };
  }),
);

/**
 * Whose Jira permissions the caller's request runs with (lib/access.js): { access, mapping } where mapping is
 * the organization's dedicated user for access.mode 'read-user'. viewingAs: an organization already validated
 * by resolveOrgs (authors only), or null. knownOrgNames: the caller's organizations, if already looked up.
 */
async function getCallerAccess(req, viewingAs = null, knownOrgNames = null) {
  const { accountId, accountType } = req.context;
  const [callerOrgNames, config] = await Promise.all([knownOrgNames ?? getCustomerOrgNames(accountId), getConfig()]);
  const mappings = dedicatedMappings(config);
  if (!accountType) console.warn('access: the platform did not report the account type; treating the caller as unlicensed');
  const access = resolveAccess({
    callerOrgNames,
    authorOrgs: authorOrgsOf(config),
    mappings,
    licensed: accountType === 'licensed',
    viewingAs,
  });
  return { access, mapping: access.mappingId ? mappings.find((m) => m.id === access.mappingId) : null };
}

// "Linked Requests" panel on portal requests (src/panel.js).
registerPanel(resolver, {
  getCallerAccess,
  handle,
  UserFacingError,
  readJson,
  getConfig,
  assertJiraAdmin,
  getServiceDesks,
  getCustomFields,
  CONFIG_KEY,
});

export const handler = resolver.getDefinitions();
