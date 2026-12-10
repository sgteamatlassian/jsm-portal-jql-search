// "Linked Requests" panel on a portal request: Jira calls and resolver functions. The rules are in lib/panel.js.
//
// Every call first checks, as the calling user, that they can open the request. The request, its links, the
// linked IRs and the attachments are read as the app. Linked PRs are read with the caller's access
// (lib/access.js): as the organization's dedicated user, or with the caller's own Jira permissions.
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import {
  buildPanelData,
  collectIssueLinks,
  linkedPrKeys,
  MAX_COMMENTS,
  normalisePanelSettings,
  PanelInputError,
  panelSettingsOf,
  ticketFields,
  ticketView,
} from './lib/panel.js';
import { ACCESS_DENIED_MESSAGE, MODE, READ_USER_FAILED_MESSAGE } from './lib/access.js';
import { ReadUserError, requestAsReadUser } from './read-user.js';
import { audit } from './audit.js';

export const PANEL_MODULE_KEY = 'linked-requests-panel';
const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
const BULK_SIZE = 100;
const ATTACHMENT_PAGE = 50;
const JSON_HEADERS = { Accept: 'application/json' };
const JSON_BODY_HEADERS = { ...JSON_HEADERS, 'Content-Type': 'application/json' };
// Forge raises this when a licensed user has not yet allowed the app to act for them; it must reach the
// platform untouched so that the consent prompt shows.
const NEEDS_CONSENT = 'NEEDS_AUTHENTICATION_ERR';

/**
 * deps (from index.js): handle, UserFacingError, readJson, getConfig, assertJiraAdmin, getServiceDesks,
 * getCustomFields, CONFIG_KEY, getCallerAccess, getChartContext.
 */
export function registerPanel(resolver, deps) {
  const { handle, UserFacingError, readJson, getConfig, assertJiraAdmin, getServiceDesks, getCustomFields, CONFIG_KEY } = deps;
  const { getCallerAccess, getChartContext } = deps;

  /** Like `handle`, but lets Forge's consent request through. */
  const portal = (what, fn) => async (req) => {
    try {
      return await fn(req);
    } catch (e) {
      if (e?.name === NEEDS_CONSENT) throw e;
      return handle(what, () => {
        throw e;
      })(req);
    }
  };

  /** The request key of a portal call, after checking that the calling user can open that request. */
  async function openRequestKey(req) {
    if (req.context.moduleKey !== PANEL_MODULE_KEY) throw new UserFacingError('Not allowed from this location.');
    if (!req.context.accountId) throw new UserFacingError('Please log in to see linked requests.');
    // The key the platform reports for the open request wins over what the browser sent.
    const requestKey = req.context.extension?.request?.key ?? req.payload?.requestKey;
    if (typeof requestKey !== 'string' || !ISSUE_KEY.test(requestKey)) {
      throw new UserFacingError('The app could not determine which portal request is open.');
    }
    // JSM decides; anything but "yes" is a denial.
    const res = await api.asUser().requestJira(route`/rest/servicedeskapi/request/${requestKey}`, { headers: JSON_HEADERS });
    if (!res.ok) {
      if ([401, 403, 404].includes(res.status)) throw new UserFacingError(ACCESS_DENIED_MESSAGE);
      await readJson(res, 'Check request access');
    }
    return requestKey;
  }

  /** The request (as the app) and the keys of its linked tickets, if it is in the configured service project. */
  async function getRequestLinks(requestKey, settings) {
    const res = await api.asApp().requestJira(route`/rest/api/3/issue/${requestKey}?fields=issuetype,project,issuelinks`, { headers: JSON_HEADERS });
    const issue = await readJson(res, 'Load request');
    const inProject = issue.fields?.project?.key === settings.serviceProjectKey;
    return { issue, keys: inProject ? collectIssueLinks(issue).map((l) => l.key) : [] };
  }

  /**
   * Tickets by key, read as `who`: 'app', 'user' (the caller's own permissions) or a dedicated-user mapping.
   * Jira leaves out tickets that identity cannot see.
   */
  async function bulkFetch(who, keys, fields) {
    const issues = [];
    for (let start = 0; start < keys.length; start += BULK_SIZE) {
      const body = { issueIdsOrKeys: keys.slice(start, start + BULK_SIZE), fields };
      let page;
      if (who === 'app' || who === 'user') {
        const requester = who === 'app' ? api.asApp() : api.asUser();
        const res = await requester.requestJira(route`/rest/api/3/issue/bulkfetch`, {
          method: 'POST',
          headers: JSON_BODY_HEADERS,
          body: JSON.stringify(body),
        });
        page = await readJson(res, 'Load linked tickets');
      } else {
        page = await requestAsReadUser(who, '/rest/api/3/issue/bulkfetch', { method: 'POST', body });
      }
      issues.push(...(page?.issues ?? []));
    }
    return issues;
  }

  /** GET a Jira path with the caller's access (mode 'read-user' or 'own'). */
  async function getWithAccess({ access, mapping }, path, routePath, what) {
    if (access.mode === MODE.READ_USER) return requestAsReadUser(mapping, path);
    return readJson(await api.asUser().requestJira(routePath, { headers: JSON_HEADERS }), what);
  }

  async function getAttachments(requestKey) {
    const attachments = [];
    for (let start = 0; ; ) {
      const res = await api
        .asApp()
        .requestJira(route`/rest/servicedeskapi/request/${requestKey}/attachment?start=${start}&limit=${ATTACHMENT_PAGE}`, {
          headers: JSON_HEADERS,
        });
      const page = await readJson(res, 'Load attachments');
      attachments.push(...page.values.map((a) => ({ filename: a.filename, url: a._links.content })));
      if (page.isLastPage || page.values.length === 0) return attachments;
      start = page.start + page.size;
    }
  }

  const log = (req, caller, event) =>
    audit({ accountId: req.context.accountId, org: caller.access.org, mode: caller.access.mode, ...event });

  /** The linked PRs the caller's access returns: { state, issues, message?, openInJira? } (see buildPanelData). */
  async function readLinkedPrs(req, requestKey, prKeys, settings) {
    const caller = await getCallerAccess(req);
    const { access, mapping } = caller;
    if (access.mode === MODE.DENIED) {
      await log(req, caller, { action: 'panel', target: requestKey, result: 'denied', detail: access.reason });
      return { state: 'denied', issues: [], message: ACCESS_DENIED_MESSAGE };
    }
    const fields = ['issuetype', 'status', ...(settings.plannedReleaseField ? [settings.plannedReleaseField] : [])];
    try {
      const issues = await bulkFetch(access.mode === MODE.READ_USER ? mapping : 'user', prKeys, fields);
      await log(req, caller, { action: 'panel', target: requestKey, detail: `${issues.length} of ${prKeys.length} linked PR(s)` });
      return { state: 'ok', issues, openInJira: access.mode === MODE.OWN };
    } catch (e) {
      if (!(e instanceof ReadUserError)) throw e;
      console.error(`panel: dedicated user of ${access.org} failed: ${e.message}`);
      await log(req, caller, { action: 'panel', target: requestKey, result: 'error', detail: `${e.kind}${e.status ? ` HTTP ${e.status}` : ''}` });
      return { state: 'error', issues: [], message: READ_USER_FAILED_MESSAGE };
    }
  }

  /** Portal: linked PRs, linked IRs and attachments of the request the panel is shown on. */
  resolver.define(
    'panelData',
    portal('Loading linked requests', async (req) => {
      const requestKey = await openRequestKey(req);
      const settings = panelSettingsOf(await getConfig());
      const [{ issue, keys }, attachments] = await Promise.all([getRequestLinks(requestKey, settings), getAttachments(requestKey)]);
      const linkedIssues = keys.length ? await bulkFetch('app', keys, ['issuetype', 'status']) : [];
      const prKeys = linkedPrKeys(linkedIssues, settings);
      const pr = prKeys.length ? await readLinkedPrs(req, requestKey, prKeys, settings) : { state: 'ok', issues: [] };
      return buildPanelData({ issue, linkedIssues, pr, attachments, settings });
    }),
  );

  /** Portal: read-only view of one PR that is linked to the open request, with unrestricted comments. */
  resolver.define(
    'panelTicket',
    portal('Loading the ticket', async (req) => {
      const requestKey = await openRequestKey(req);
      const key = String(req.payload?.key ?? '');
      const settings = panelSettingsOf(await getConfig());
      const { keys } = await getRequestLinks(requestKey, settings);
      // Only tickets linked to the request the caller is on.
      if (!ISSUE_KEY.test(key) || !keys.includes(key)) throw new UserFacingError(ACCESS_DENIED_MESSAGE);

      const caller = await getCallerAccess(req);
      if (caller.access.mode === MODE.DENIED) {
        await log(req, caller, { action: 'panel-ticket', target: key, result: 'denied', detail: caller.access.reason });
        throw new UserFacingError(ACCESS_DENIED_MESSAGE);
      }
      const { customFields } = await getChartContext();
      const fields = ticketFields(settings, customFields).join(',');
      let issue;
      let comments;
      try {
        [issue, comments] = await Promise.all([
          getWithAccess(caller, `/rest/api/3/issue/${key}?fields=${fields}`, route`/rest/api/3/issue/${key}?fields=${fields}`, 'Load ticket'),
          getWithAccess(
            caller,
            `/rest/api/3/issue/${key}/comment?orderBy=-created&maxResults=${MAX_COMMENTS}`,
            route`/rest/api/3/issue/${key}/comment?orderBy=-created&maxResults=${MAX_COMMENTS}`,
            'Load comments',
          ),
        ]);
      } catch (e) {
        if (e?.name === NEEDS_CONSENT) throw e;
        const hidden = e.status === 404 || (e.status === 403 && !(e instanceof ReadUserError));
        const failed = e instanceof ReadUserError && !hidden;
        if (!failed && !hidden) throw e;
        await log(req, caller, {
          action: 'panel-ticket',
          target: key,
          result: failed ? 'error' : 'denied',
          detail: failed ? `${e.kind}${e.status ? ` HTTP ${e.status}` : ''}` : 'not visible',
        });
        if (failed) {
          console.error(`panel: dedicated user of ${caller.access.org} failed: ${e.message}`);
          throw new UserFacingError(READ_USER_FAILED_MESSAGE);
        }
        throw new UserFacingError(ACCESS_DENIED_MESSAGE);
      }
      if (issue.fields?.issuetype?.name !== settings.prType) throw new UserFacingError(ACCESS_DENIED_MESSAGE);
      await log(req, caller, { action: 'panel-ticket', target: key });
      return ticketView({ issue, comments: comments?.comments, settings, customFields, openInJira: caller.access.mode === MODE.OWN });
    }),
  );

  /** Admin: save the panel settings. */
  resolver.define(
    'savePanelSettings',
    handle('Saving panel settings', async (req) => {
      await assertJiraAdmin(req);
      const [desks, customFields, current] = await Promise.all([getServiceDesks(), getCustomFields(), getConfig()]);
      let panel;
      try {
        panel = normalisePanelSettings(req.payload?.panel, {
          knownProjectKeys: desks.map((d) => d.projectKey),
          knownFieldIds: customFields.map((f) => f.id),
        });
      } catch (e) {
        if (e instanceof PanelInputError) throw new UserFacingError(e.message);
        throw e;
      }
      await kvs.set(CONFIG_KEY, { ...current, panel });
      console.info(`AUDIT panel settings: saved by ${req.context.accountId}`);
      return { panel };
    }),
  );
}
