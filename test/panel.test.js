import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPanelData,
  collectIssueLinks,
  DEFAULT_PANEL_SETTINGS,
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
const linked = (key, type, level, release) => ({
  key,
  fields: {
    issuetype: { name: type },
    status: { name: 'Open' },
    security: level ? { name: level } : null,
    customfield_10701: release ? { value: release } : null,
  },
});
const panel = (links, linkedIssues, extra = {}) =>
  buildPanelData({ issue: request(links, extra.project), linkedIssues, attachments: extra.attachments ?? [], settings: extra.settings ?? settings });

test('links are collected once per key, with both directions', () => {
  const links = collectIssueLinks(request([outward('PR-1'), inward('PR-1'), inward('PR-2'), outward('SGSD-1')]));
  assert.deepEqual(links, [
    { key: 'PR-1', hasInwardLink: true, hasOutwardLink: true },
    { key: 'PR-2', hasInwardLink: true, hasOutwardLink: false },
  ]);
});

test('outward PRs show without a level, with "None" or with a public level', () => {
  const data = panel(
    [outward('PR-1'), outward('PR-2'), outward('PR-3'), outward('PR-4')],
    [linked('PR-1', 'PR', null, '25.1'), linked('PR-2', 'PR', 'None'), linked('PR-3', 'PR', 'Public'), linked('PR-4', 'PR', 'Acme')],
  );
  assert.deepEqual(data.linkedPrs.map((p) => p.key), ['PR-1', 'PR-2', 'PR-3']);
  assert.deepEqual(data.linkedPrs[0], { key: 'PR-1', url: '/browse/PR-1', statusName: 'Open', plannedReleaseText: '25.1' });
  assert.equal(data.linkedPrs[1].plannedReleaseText, 'pending');
});

test('inward PRs show only without a security level', () => {
  const data = panel(
    [inward('PR-1'), inward('PR-2'), inward('PR-3')],
    [linked('PR-1', 'PR', null), linked('PR-2', 'PR', 'None'), linked('PR-3', 'PR', 'Public')],
  );
  assert.deepEqual(data.linkedPrs.map((p) => p.key), ['PR-1', 'PR-2']);
});

test('the PR section shows even when every linked PR is hidden', () => {
  const data = panel([outward('PR-1')], [linked('PR-1', 'PR', 'Acme')]);
  assert.equal(data.showLinkedPrSection, true);
  assert.deepEqual(data.linkedPrs, []);
});

test('the IR section needs an outward IR, then lists IRs of both directions', () => {
  const irs = [linked('IR-1', 'IR', 'Acme'), linked('IR-2', 'IR', null)];
  assert.equal(panel([inward('IR-1'), inward('IR-2')], irs).showLinkedIrSection, false);
  const data = panel([outward('IR-1'), inward('IR-2')], irs);
  assert.equal(data.showLinkedIrSection, true);
  assert.deepEqual(data.linkedIrs.map((i) => i.key), ['IR-1', 'IR-2']);
});

test('requests of other projects show attachments only', () => {
  const attachments = [{ filename: 'a.txt', url: '/a' }];
  const data = panel([outward('PR-1')], [linked('PR-1', 'PR', null)], { project: 'OTHER', attachments });
  assert.deepEqual(data.linkedPrs, []);
  assert.equal(data.showLinkedPrSection, false);
  assert.deepEqual(data.attachments, attachments);
});

test('without a planned-release field the Release column is left out', () => {
  const data = panel([outward('PR-1')], [linked('PR-1', 'PR', null, '25.1')], { settings: DEFAULT_PANEL_SETTINGS });
  assert.equal(data.showRelease, false);
  assert.equal(data.linkedPrs[0].plannedReleaseText, null);
});

test('stored settings fall back to the defaults', () => {
  assert.deepEqual(panelSettingsOf({}), { ...DEFAULT_PANEL_SETTINGS });
  assert.deepEqual(panelSettingsOf({ panel: { prType: 'Problem', publicLevels: [], plannedReleaseField: 'x' } }), {
    ...DEFAULT_PANEL_SETTINGS,
    prType: 'Problem',
    publicLevels: [],
  });
});

test('admin input is validated', () => {
  const known = { knownProjectKeys: ['SGSD'], knownFieldIds: ['customfield_10701'] };
  const input = {
    serviceProjectKey: 'SGSD',
    prType: ' PR ',
    irType: 'IR',
    plannedReleaseField: 'customfield_10701',
    noSecurityLevels: ['None', ' None ', ''],
    publicLevels: ['Public'],
  };
  assert.deepEqual(normalisePanelSettings(input, known), {
    serviceProjectKey: 'SGSD',
    prType: 'PR',
    irType: 'IR',
    plannedReleaseField: 'customfield_10701',
    noSecurityLevels: ['None'],
    publicLevels: ['Public'],
  });
  assert.equal(normalisePanelSettings({ ...input, plannedReleaseField: '' }, known).plannedReleaseField, '');
  assert.throws(() => normalisePanelSettings({ ...input, serviceProjectKey: 'NOPE' }, known), PanelInputError);
  assert.throws(() => normalisePanelSettings({ ...input, prType: ' ' }, known), PanelInputError);
  assert.throws(() => normalisePanelSettings({ ...input, plannedReleaseField: 'customfield_1' }, known), PanelInputError);
  assert.throws(() => normalisePanelSettings({ ...input, publicLevels: 'Public' }, known), PanelInputError);
});
