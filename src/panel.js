// "Linked Requests" panel on a portal request: Jira calls and resolver functions.
// The rules are in lib/panel.js. Phase 1 keeps the former behaviour: all reads run as the app, after
// checking as the calling user that they can open the request.
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { buildPanelData, collectIssueLinks, normalisePanelSettings, PanelInputError, panelSettingsOf } from './lib/panel.js';

export const PANEL_MODULE_KEY = 'linked-requests-panel';
const ISSUE_KEY = /^[A-Z][A-Z0-9_]+-\d+$/;
const BULK_SIZE = 100;
const ATTACHMENT_PAGE = 50;
const JSON_HEADERS = { Accept: 'application/json' };

/**
 * deps (from index.js): handle, UserFacingError, readJson, getConfig, assertJiraAdmin, getServiceDesks,
 * getCustomFields, CONFIG_KEY.
 */
export function registerPanel(resolver, deps) {
  const { handle, UserFacingError, readJson, getConfig, assertJiraAdmin, getServiceDesks, getCustomFields, CONFIG_KEY } = deps;

  /** The request must be one the calling user can open in the portal. JSM decides; anything else is denied. */
  async function assertCanOpenRequest(requestKey) {
    const res = await api.asUser().requestJira(route`/rest/servicedeskapi/request/${requestKey}`, { headers: JSON_HEADERS });
    if (res.ok) return;
    if ([401, 403, 404].includes(res.status)) throw new UserFacingError('Access denied.');
    await readJson(res, 'Check request access');
  }

  async function getLinkedIssues(keys, fields) {
    const issues = [];
    for (let start = 0; start < keys.length; start += BULK_SIZE) {
      const res = await api.asApp().requestJira(route`/rest/api/3/issue/bulkfetch`, {
        method: 'POST',
        headers: { ...JSON_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ issueIdsOrKeys: keys.slice(start, start + BULK_SIZE), fields }),
      });
      const page = await readJson(res, 'Load linked tickets');
      if (page.issueErrors?.length) console.warn(`panel: ${page.issueErrors.length} linked ticket(s) could not be read`);
      issues.push(...(page.issues ?? []));
    }
    return issues;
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

  /** Portal: linked PRs, linked IRs and attachments of the request the panel is shown on. */
  resolver.define(
    'panelData',
    handle('Loading linked requests', async (req) => {
      if (req.context.moduleKey !== PANEL_MODULE_KEY) throw new UserFacingError('Not allowed from this location.');
      if (!req.context.accountId) throw new UserFacingError('Please log in to see linked requests.');
      // The key the platform reports for the open request wins over what the browser sent.
      const requestKey = req.context.extension?.request?.key ?? req.payload?.requestKey;
      if (typeof requestKey !== 'string' || !ISSUE_KEY.test(requestKey)) {
        throw new UserFacingError('The app could not determine which portal request is open.');
      }
      await assertCanOpenRequest(requestKey);

      const settings = panelSettingsOf(await getConfig());
      const [issueRes, attachments] = await Promise.all([
        api.asApp().requestJira(route`/rest/api/3/issue/${requestKey}?fields=issuetype,project,issuelinks`, { headers: JSON_HEADERS }),
        getAttachments(requestKey),
      ]);
      const issue = await readJson(issueRes, 'Load request');
      const inProject = issue.fields?.project?.key === settings.serviceProjectKey;
      const keys = inProject ? collectIssueLinks(issue).map((l) => l.key) : [];
      const fields = ['issuetype', 'status', 'security', ...(settings.plannedReleaseField ? [settings.plannedReleaseField] : [])];
      const linkedIssues = keys.length ? await getLinkedIssues(keys, fields) : [];
      return buildPanelData({ issue, linkedIssues, attachments, settings });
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
