// How a dedicated user signs in (pure helpers for src/read-user.js). Per mapping, one of:
//
// - auth 'oauth': an Atlassian service account's OAuth 2.0 credential, client id + client secret
//   (admin.atlassian.com → Directory → Service accounts → Create credentials → OAuth 2.0; scopes are chosen
//   there). Exchanged for an access token "valid for 60 minutes" (2LO):
//     POST https://auth.atlassian.com/oauth/token  (form: grant_type=client_credentials, client_id, client_secret)
//   then Jira is called on the API gateway with `Authorization: Bearer <access token>`.
//   (https://support.atlassian.com/user-management/docs/create-oauth-2-0-credential-for-service-accounts/)
// - auth 'token': a user's email + API token, Basic auth. Classic tokens work on the site itself
//   (via 'site'); scoped tokens, also those of service accounts, only on the API gateway (via 'gateway').
//   Which one is found out when the token is saved.
//
// API gateway: https://api.atlassian.com/ex/jira/<cloudId>/rest/...
// Mappings saved before auth existed are 'token' via 'site'.

export const AUTH_OAUTH = 'oauth';
export const AUTH_TOKEN = 'token';
export const VIA_SITE = 'site';
export const VIA_GATEWAY = 'gateway';

export const TOKEN_URL = 'https://auth.atlassian.com/oauth/token';
export const GATEWAY_ORIGIN = 'https://api.atlassian.com';
/** Scopes a scoped token or OAuth credential needs: /myself (read:jira-user); search, issues, projects, security levels, comments, attachments (read:jira-work). */
export const REQUIRED_SCOPES = ['read:jira-work', 'read:jira-user'];

/** Renew an access token this long before Atlassian's expiry, so it never runs out during a request. */
export const EXPIRY_MARGIN_MS = 2 * 60 * 1000;

const CLOUD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLIENT_ID = /^[A-Za-z0-9._-]{8,200}$/;

/** The auth of a stored mapping ('token' for mappings from before auth existed). */
export const authOf = (mapping) => (mapping?.auth === AUTH_OAUTH ? AUTH_OAUTH : AUTH_TOKEN);

/** Where a 'token' mapping's token signs in ('site' for older mappings). */
export const viaOf = (mapping) => (mapping?.via === VIA_GATEWAY ? VIA_GATEWAY : VIA_SITE);

/** Atlassian service accounts have addresses like name-1234@serviceaccount.atlassian.com. */
export const isServiceAccountEmail = (email) => /@serviceaccount\.atlassian\.com$/i.test(String(email ?? '').trim());

/**
 * In which order to try a new API token: service accounts only have scoped tokens, so only the gateway;
 * everyone else first the site (classic tokens), then the gateway (scoped tokens).
 */
export const viasToTry = (email) => (isServiceAccountEmail(email) ? [VIA_GATEWAY] : [VIA_SITE, VIA_GATEWAY]);

/** A client id as entered (trimmed), or null if it can't be one. */
export function normaliseClientId(value) {
  const id = String(value ?? '').trim();
  return CLIENT_ID.test(id) ? id : null;
}

/** The form body of the token request. */
export function tokenRequestBody(clientId, clientSecret) {
  return new URLSearchParams({ grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret }).toString();
}

/**
 * The token endpoint's answer as { accessToken, expiresAt, scopes }. Throws if there is no bearer token.
 * `now` is Date.now() when the request was sent.
 */
export function parseTokenResponse(json, now) {
  const accessToken = json?.access_token;
  if (typeof accessToken !== 'string' || !accessToken) throw new Error('The token endpoint returned no access token.');
  if (json.token_type && String(json.token_type).toLowerCase() !== 'bearer') throw new Error(`Unexpected token type ${json.token_type}.`);
  const seconds = Number(json.expires_in);
  const lifetime = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 60 * 60 * 1000;
  const scopes = typeof json.scope === 'string' ? json.scope.split(/[\s,]+/).filter(Boolean) : [];
  return { accessToken, expiresAt: now + lifetime, scopes };
}

/** Can a cached access token still be used at `now`? */
export const isFresh = (token, now) => Boolean(token?.accessToken) && token.expiresAt - EXPIRY_MARGIN_MS > now;

/** Required classic scopes missing from a scope list (empty when the list is unknown or uses granular scopes only). */
export function missingScopes(scopes) {
  if (!scopes?.length || !scopes.some((s) => /^(read|write|manage):jira-/.test(s))) return [];
  return REQUIRED_SCOPES.filter((s) => !scopes.includes(s));
}

/** The cloud id from an installation context or the site's /_edge/tenant_info answer; throws if it is not one. */
export function cloudIdFrom(value) {
  const id = value?.cloudId;
  if (typeof id !== 'string' || !CLOUD_ID.test(id)) throw new Error('No valid cloud id for this site.');
  return id.toLowerCase();
}

/** The base URL that /rest/ paths are appended to: this site, or this site on the API gateway. */
export function baseUrlFor(via, { siteOrigin, cloudId }) {
  if (via === VIA_GATEWAY) return `${GATEWAY_ORIGIN}/ex/jira/${cloudIdFrom({ cloudId })}`;
  if (!siteOrigin) throw new Error('No site URL.');
  return siteOrigin;
}

/** For the admin page: how a stored mapping signs in. */
export function signInLabel(mapping) {
  if (authOf(mapping) === AUTH_OAUTH) return 'Service account (OAuth)';
  return viaOf(mapping) === VIA_GATEWAY ? 'Scoped API token' : 'API token';
}
