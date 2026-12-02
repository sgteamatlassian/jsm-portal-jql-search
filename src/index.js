import Resolver from '@forge/resolver';
import api, { assumeTrustedRoute, route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { createHash, randomUUID } from 'crypto';
import {
  buildRestrictedJql,
  isIssueVisible,
  JqlRejectedError,
  matchingLevelNames,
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
 * Returns { projectKeys, levelNames } or { info } when nothing can be visible.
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

async function getScope(accountId, viewAs, what = 'search') {
  if (!accountId) throw new UserFacingError('Please log in to search.');
  const { projectKeys } = await getConfig();
  if (!projectKeys.length) {
    throw new UserFacingError('Search is not configured yet. Please contact your administrator.');
  }
  const [{ orgs }, allLevels] = await Promise.all([resolveOrgs(accountId, viewAs, what), getAllSecurityLevelNames()]);
  const levelNames = matchingLevelNames(orgs, allLevels);
  console.info(`scope: ${orgs.length} org(s), ${levelNames.length} matching security level(s)`);
  return { projectKeys, levelNames };
}

/** One page of a JQL search run as the app. Jira 400s become user-facing errors. */
async function searchPage(jql, fields, maxResults, nextPageToken) {
  const res = await api.asApp().requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ jql, fields, maxResults, ...(nextPageToken ? { nextPageToken } : {}) }),
  });
  if (res.status === 400) {
    const body = await res.json().catch(() => ({}));
    const msg = [...(body.errorMessages ?? []), ...Object.values(body.errors ?? {})].join(' ');
    throw new UserFacingError(msg || 'The JQL query is invalid.');
  }
  return readJson(res, 'Search');
}

/** Run the customer's JQL inside the enforced organization/security-level scope. */
resolver.define('search', async (req) => {
  const { jql = '', nextPageToken } = req.payload ?? {};
  try {
    const scope = await getScope(req.context.accountId, req.payload?.viewAs, 'search');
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

    const issues = (result.issues ?? [])
      .filter((issue) => isIssueVisible(issue, scope))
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
      e instanceof PublishInputError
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
  return { requestTypeField, customFields: config.chartFields ?? [] };
}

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
    const page = await searchPage(finalJql, fields, Math.min(500, CHART_ISSUE_CAP - issues.length), token);
    issues.push(...(page.issues ?? []));
    token = page.nextPageToken;
    more = !page.isLast && Boolean(token) && (page.issues ?? []).length > 0;
  }
  const visible = (scope ? issues.filter((i) => isIssueVisible(i, scope)) : issues).slice(0, CHART_ISSUE_CAP);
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
    const scope = await getScope(req.context.accountId, req.payload?.viewAs, 'field values');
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

    const scope = await getScope(req.context.accountId, req.payload?.viewAs, 'charts');
    const finalJql = buildRestrictedJql({ customerJql: jql, ...scope });
    if (!finalJql) return { gadgets: [], counted: 0, capped: false, total: 0, info: 'Your organization has no tickets available here.' };

    const { visible, more } = await fetchScopedIssues(finalJql, requiredFields(gadgets, ctx), scope);

    let total = visible.length;
    if (more) {
      try {
        const res = await api.asApp().requestJira(route`/rest/api/3/search/approximate-count`, {
          method: 'POST',
          headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
          // buildRestrictedJql always appends " ORDER BY ..." last, so cut at the last occurrence.
          body: JSON.stringify({ jql: finalJql.slice(0, finalJql.lastIndexOf(' ORDER BY ')) }),
        });
        total = (await readJson(res, 'Count')).count ?? total;
      } catch (e) {
        console.warn('approximate count failed', e.message);
      }
    }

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
    const chartFields = customFields
      .filter((f) => requestedCf.includes(f.id))
      .map(({ id, name }) => ({ id, name }));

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

export const handler = resolver.getDefinitions();
