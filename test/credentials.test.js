import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  authOf,
  baseUrlFor,
  cloudIdFrom,
  isFresh,
  isServiceAccountEmail,
  missingScopes,
  normaliseClientId,
  parseTokenResponse,
  signInLabel,
  tokenRequestBody,
  viaOf,
  viasToTry,
} from '../src/lib/credentials.js';

const CLOUD = '0a1b2c3d-4e5f-6789-abcd-ef0123456789';

test('older mappings sign in with an API token on the site', () => {
  assert.equal(authOf({ email: 'a@b.co' }), 'token');
  assert.equal(viaOf({ email: 'a@b.co' }), 'site');
  assert.equal(authOf({ auth: 'oauth' }), 'oauth');
  assert.equal(viaOf({ via: 'gateway' }), 'gateway');
  assert.equal(signInLabel({ email: 'a@b.co' }), 'API token');
  assert.equal(signInLabel({ via: 'gateway' }), 'Scoped API token');
  assert.equal(signInLabel({ auth: 'oauth' }), 'Service account (OAuth)');
});

test('API tokens are tried on the site first, service account tokens only on the gateway', () => {
  assert.deepEqual(viasToTry('portal-acme@example.com'), ['site', 'gateway']);
  assert.ok(isServiceAccountEmail('portal-acme-1a2b@serviceaccount.atlassian.com'));
  assert.deepEqual(viasToTry('Portal-Acme-1a2b@ServiceAccount.Atlassian.com'), ['gateway']);
});

test('base URLs: the site, or the site on the API gateway', () => {
  assert.equal(baseUrlFor('site', { siteOrigin: 'https://acme.atlassian.net' }), 'https://acme.atlassian.net');
  assert.equal(baseUrlFor('gateway', { cloudId: CLOUD.toUpperCase() }), `https://api.atlassian.com/ex/jira/${CLOUD}`);
  assert.throws(() => baseUrlFor('gateway', { cloudId: '../evil' }), /cloud id/);
  assert.throws(() => cloudIdFrom({ cloudId: 'x' }), /cloud id/);
  assert.equal(cloudIdFrom({ cloudId: CLOUD }), CLOUD);
});

test('client credentials token request and answer', () => {
  const body = new URLSearchParams(tokenRequestBody('abcdEFGH1234', 'se&cret='));
  assert.equal(body.get('grant_type'), 'client_credentials');
  assert.equal(body.get('client_id'), 'abcdEFGH1234');
  assert.equal(body.get('client_secret'), 'se&cret=');

  const t = parseTokenResponse({ access_token: 'at', expires_in: 3600, token_type: 'Bearer', scope: 'read:jira-work read:jira-user' }, 1000);
  assert.deepEqual(t, { accessToken: 'at', expiresAt: 1000 + 3600 * 1000, scopes: ['read:jira-work', 'read:jira-user'] });
  assert.throws(() => parseTokenResponse({ token_type: 'Bearer' }, 0), /no access token/);
  assert.throws(() => parseTokenResponse({ access_token: 'x', token_type: 'mac' }, 0), /token type/);
  // Without expires_in, an hour.
  assert.equal(parseTokenResponse({ access_token: 'x' }, 0).expiresAt, 3600 * 1000);
});

test('access tokens are renewed shortly before they expire', () => {
  const t = { accessToken: 'at', expiresAt: 10 * 60 * 1000 };
  assert.ok(isFresh(t, 0));
  assert.ok(!isFresh(t, 9 * 60 * 1000)); // within the 2-minute margin
  assert.ok(!isFresh(null, 0));
});

test('missing scopes are only reported for classic scope lists', () => {
  assert.deepEqual(missingScopes(['read:jira-work']), ['read:jira-user']);
  assert.deepEqual(missingScopes(['read:jira-work', 'read:jira-user', 'write:jira-work']), []);
  assert.deepEqual(missingScopes(['read:issue:jira', 'read:project:jira']), []); // granular: Jira decides
  assert.deepEqual(missingScopes([]), []);
});

test('client IDs', () => {
  assert.equal(normaliseClientId('  abcdEFGH1234 '), 'abcdEFGH1234');
  assert.equal(normaliseClientId('short'), null);
  assert.equal(normaliseClientId('has space inside'), null);
});
