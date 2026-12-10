import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPanelData,
  collectIssueLinks,
  DEFAULT_PANEL_SETTINGS,
  linkedPrKeys,
  normalisePanelSettings,
  PanelInputError,
  panelSettingsOf,
} from '../src/lib/panel.js';

const settings = { ...DEFAULT_PANEL_SETTINGS, plannedReleaseField: 'customfield_10701' };
const request = (links, project = 'SGSD') => ({
  key: 'SGSD-1',
  fields: { issuetype: { name: 'Incident' }, project: { key: project }, issuelinks: links },
});
const outward = (key) => ({ outwardIssue: { key } });
const inward = (key) => ({ inwardIssue: { key } });
const linked = (key, type, release) => ({
  key,
  fields: { issuetype: { name: type }, status: { name: 'Open' }, customfield_10701: release ? { value: release } : null },
});
/** linkedIssues: what the app sees; prIssues: what the caller's access returned. */
const panel = (links, linkedIssues, prIssues, extra = {}) =>
  buildPanelData({
    issue: request(links, extra.project),
    linkedIssues,
    pr: extra.pr ?? { state: 'ok', issues: prIssues },
    linkMode: extra.linkMode,
    attachments: extra.attachments ?? [],
    settings: extra.settings ?? settings,
  });

test('links are collected once per key, with both directions', () => {
  const links = collectIssueLinks(request([outward('PR-1'), inward('PR-1'), inward('PR-2'), outward('SGSD-1')]));
  assert.deepEqual(links, [
    { key: 'PR-1', hasInwardLink: true, hasOutwardLink: true },
    { key: 'PR-2', hasInwardLink: true, hasOutwardLink: false },
  ]);
});

test('the PR rows are exactly the linked PRs the access returned, in either link direction', () => {
  const all = [linked('PR-1', 'PR'), linked('PR-2', 'PR'), linked('PR-3', 'PR')];
  const data = panel([outward('PR-1'), inward('PR-2'), outward('PR-3')], all, [linked('PR-1', 'PR', '25.1'), linked('PR-2', 'PR')]);
  assert.deepEqual(linkedPrKeys(all, settings), ['PR-1', 'PR-2', 'PR-3']);
  assert.deepEqual(data.linkedPrs, [
    { key: 'PR-1', statusName: 'Open', plannedReleaseText: '25.1' },
    { key: 'PR-2', statusName: 'Open', plannedReleaseText: 'pending' },
  ]);
  assert.equal(data.prState, 'ok');
});

test('tickets that are not linked PRs never become PR rows', () => {
  const data = panel([outward('PR-1'), outward('IR-1')], [linked('PR-1', 'PR'), linked('IR-1', 'IR')], [
    linked('PR-1', 'PR'),
    linked('PR-9', 'PR'), // not linked to the request
    linked('IR-1', 'IR'), // linked, but not a PR
  ]);
  assert.deepEqual(data.linkedPrs.map((p) => p.key), ['PR-1']);
});

test('linked keys open as the caller access allows', () => {
  const data = (linkMode) => panel([outward('PR-1'), outward('IR-1')], [linked('PR-1', 'PR'), linked('IR-1', 'IR')], [linked('PR-1', 'PR')], { linkMode });
  assert.equal(data('view').linkMode, 'view'); // dedicated user: Reporting's ticket view
  assert.equal(data('jira').linkMode, 'jira'); // own Jira access
  assert.equal(data(undefined).linkMode, 'none');
  assert.equal(data('anything').linkMode, 'none');
  assert.deepEqual(data('view').linkedIrs, [{ key: 'IR-1', statusName: 'Open' }]);
  // Requests of other projects carry the mode too (no linked rows there).
  assert.equal(panel([], [], [], { project: 'OTHER', linkMode: 'view' }).linkMode, 'view');
});

test('denied and failed access show the section with a message and no rows', () => {
  const links = [outward('PR-1'), outward('IR-1')];
  const all = [linked('PR-1', 'PR'), linked('IR-1', 'IR')];
  const denied = panel(links, all, null, { pr: { state: 'denied', issues: [], message: 'Access denied.' } });
  assert.equal(denied.showLinkedPrSection, true);
  assert.deepEqual(denied.linkedPrs, []);
  assert.deepEqual([denied.prState, denied.prMessage], ['denied', 'Access denied.']);
  // IRs do not depend on the access mode.
  assert.deepEqual(denied.linkedIrs.map((i) => i.key), ['IR-1']);
  const failed = panel(links, all, null, { pr: { state: 'error', issues: [linked('PR-1', 'PR')], message: 'Not working.' } });
  assert.deepEqual(failed.linkedPrs, []);
  assert.deepEqual([failed.prState, failed.prMessage], ['error', 'Not working.']);
});

test('the PR section shows even when the access returned no linked PR', () => {
  const data = panel([outward('PR-1')], [linked('PR-1', 'PR')], []);
  assert.equal(data.showLinkedPrSection, true);
  assert.deepEqual(data.linkedPrs, []);
});

test('the IR section needs an outward IR, then lists IRs of both directions', () => {
  const irs = [linked('IR-1', 'IR'), linked('IR-2', 'IR')];
  assert.equal(panel([inward('IR-1'), inward('IR-2')], irs, []).showLinkedIrSection, false);
  const data = panel([outward('IR-1'), inward('IR-2')], irs, []);
  assert.equal(data.showLinkedIrSection, true);
  assert.deepEqual(data.linkedIrs.map((i) => i.key), ['IR-1', 'IR-2']);
});

test('requests of other projects show attachments only', () => {
  const attachments = [{ filename: 'a.txt', url: '/a' }];
  const data = panel([outward('PR-1')], [linked('PR-1', 'PR')], [linked('PR-1', 'PR')], { project: 'OTHER', attachments });
  assert.deepEqual(data.linkedPrs, []);
  assert.equal(data.showLinkedPrSection, false);
  assert.deepEqual(data.attachments, attachments);
});

test('without a planned-release field the Release column is left out', () => {
  const data = panel([outward('PR-1')], [linked('PR-1', 'PR')], [linked('PR-1', 'PR', '25.1')], { settings: DEFAULT_PANEL_SETTINGS });
  assert.equal(data.showRelease, false);
  assert.equal(data.linkedPrs[0].plannedReleaseText, null);
});

test('stored settings fall back to the defaults', () => {
  assert.deepEqual(panelSettingsOf({}), { ...DEFAULT_PANEL_SETTINGS });
  // Level settings stored by an earlier version are dropped.
  assert.deepEqual(panelSettingsOf({ panel: { prType: 'Problem', publicLevels: ['Public'], plannedReleaseField: 'x' } }), {
    ...DEFAULT_PANEL_SETTINGS,
    prType: 'Problem',
  });
});

test('admin input is validated', () => {
  const known = { knownProjectKeys: ['SGSD'], knownFieldIds: ['customfield_10701'] };
  const input = {
    serviceProjectKey: 'SGSD',
    prType: ' PR ',
    irType: 'IR',
    plannedReleaseField: 'customfield_10701',
  };
  assert.deepEqual(normalisePanelSettings(input, known), {
    serviceProjectKey: 'SGSD',
    prType: 'PR',
    irType: 'IR',
    plannedReleaseField: 'customfield_10701',
  });
  assert.equal(normalisePanelSettings({ ...input, plannedReleaseField: '' }, known).plannedReleaseField, '');
  assert.throws(() => normalisePanelSettings({ ...input, serviceProjectKey: 'NOPE' }, known), PanelInputError);
  assert.throws(() => normalisePanelSettings({ ...input, prType: ' ' }, known), PanelInputError);
  assert.throws(() => normalisePanelSettings({ ...input, plannedReleaseField: 'customfield_1' }, known), PanelInputError);
  assert.throws(() => normalisePanelSettings({ ...input, irType: '' }, known), PanelInputError);
});
