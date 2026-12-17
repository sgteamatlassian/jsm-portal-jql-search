// Jira calls signed in as an organization's dedicated read user, in one of two ways (lib/credentials.js):
// - 'oauth': an Atlassian service account's client id + client secret, exchanged for an access token
//   (Bearer) and sent to this site on the API gateway;
// - 'token': a user's email + API token (Basic auth), sent to this site (classic token) or to this site on the
//   API gateway (scoped token).
// Secrets are in Forge secret storage, never in the config, the logs or the browser: the client secret in
// `mapping-secret:<id>`, its current access token in `mapping-access:<id>`, an API token in `mapping-token:<id>`.
// Only this site, auth.atlassian.com (token endpoint) and api.atlassian.com/ex/jira/<this site's cloud id> are
// called. Everything fails closed: a missing or rejected credential is an error, there is no fallback to the app
// or to the caller.
import api, { getAppContext, route } from '@forge/api';
import { kvs } from '@forge/kvs';
import {
  AUTH_OAUTH,
  AUTH_TOKEN,
  authOf,
  baseUrlFor,
  cloudIdFrom,
  isFresh,
  parseTokenResponse,
  TOKEN_URL,
  tokenRequestBody,
  VIA_GATEWAY,
  viaOf,
  viasToTry,
} from './lib/credentials.js';

export const tokenKey = (id) => `mapping-token:${id}`;
export const secretKey = (id) => `mapping-secret:${id}`;
const accessKey = (id) => `mapping-access:${id}`;
const SITE_TTL_MS = 5 * 60 * 1000;

/** kind: 'auth' (credentials rejected), 'missing-token' (nothing stored), 'other' (anything else; see status). */
export class ReadUserError extends Error {
  constructor(kind, message, status) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
  /** Atlassian rejected the credentials. */
  get auth() {
    return this.kind === 'auth';
  }
}

let site = null; // { origin, expires }
let cloud = null; // cloud id of this site

/** The site's own base URL (https://<site>.atlassian.net). */
export async function siteBaseUrl() {
  if (site && site.expires > Date.now()) return site.origin;
  const res = await api.asApp().requestJira(route`/rest/api/3/serverInfo`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Read site URL failed: HTTP ${res.status}`);
  const { baseUrl } = await res.json();
  const url = new URL(baseUrl);
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.atlassian.net')) throw new Error(`Unexpected site URL ${baseUrl}`);
  site = { origin: url.origin, expires: Date.now() + SITE_TTL_MS };
  return site.origin;
}

/** This site's cloud id: from the installation, else from the site's public /_edge/tenant_info. */
async function cloudId() {
  if (cloud) return cloud;
  try {
    const id = getAppContext()?.installation?.contexts?.[0]?.cloudId;
    if (id) cloud = cloudIdFrom({ cloudId: id });
  } catch {
    // not available here; ask the site
  }
  if (!cloud) {
    const res = await api.fetch(`${await siteBaseUrl()}/_edge/tenant_info`, { headers: { Accept: 'application/json' }, redirect: 'error' });
    if (!res.ok) throw new Error(`Read cloud id failed: HTTP ${res.status}`);
    cloud = cloudIdFrom(await res.json());
  }
  return cloud;
}

async function baseUrl(via) {
  return via === VIA_GATEWAY ? baseUrlFor(via, { cloudId: await cloudId() }) : baseUrlFor(via, { siteOrigin: await siteBaseUrl() });
}

// --- OAuth access tokens -------------------------------------------------------------------------------------

const tokens = new Map(); // `${mapping id}:${client id}` → { accessToken, expiresAt, scopes }

/** Exchange a client id + secret for an access token: { accessToken, expiresAt, scopes }. */
export async function requestAccessToken(clientId, clientSecret) {
  const sent = Date.now();
  const res = await api.fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: tokenRequestBody(clientId, clientSecret),
    redirect: 'error',
  });
  if (res.status === 400 || res.status === 401 || res.status === 403) {
    // e.g. invalid_client; the answer names the error, never the secret
    const text = (await res.text()).slice(0, 300);
    throw new ReadUserError('auth', `Client ${clientId}: token request rejected, HTTP ${res.status} ${text}`, res.status);
  }
  if (!res.ok) throw new ReadUserError('other', `Client ${clientId}: token request failed, HTTP ${res.status}`, res.status);
  return parseTokenResponse(await res.json(), sent);
}

/** A valid access token: from memory, from secret storage, or new. `renew` skips both caches. */
async function accessTokenFor(creds, renew) {
  const key = `${creds.id}:${creds.clientId}`;
  const now = Date.now();
  if (!renew) {
    const mem = tokens.get(key);
    if (isFresh(mem, now)) return mem;
    if (creds.id) {
      const stored = await kvs.getSecret(accessKey(creds.id));
      if (stored?.clientId === creds.clientId && isFresh(stored, now)) {
        tokens.set(key, stored);
        return stored;
      }
    }
  }
  const token = await requestAccessToken(creds.clientId, creds.secret);
  tokens.set(key, token);
  if (creds.id) await kvs.setSecret(accessKey(creds.id), { ...token, clientId: creds.clientId });
  return token;
}

/** Forget a mapping's cached access token (credential changed or removed). */
export async function forgetAccessToken(id) {
  for (const key of tokens.keys()) if (key.startsWith(`${id}:`)) tokens.delete(key);
  await kvs.deleteSecret(accessKey(id));
}

// --- Requests ------------------------------------------------------------------------------------------------

const who = (creds) => (creds.auth === AUTH_OAUTH ? `client ${creds.clientId}` : `${creds.email} (${creds.via})`);

/**
 * The raw Response of a Jira REST path called with credentials (credentialsOf, or a new credential being
 * checked). An OAuth access token Jira rejects is renewed once. Only 401 counts as rejected credentials here
 * (callers decide about 403).
 */
export async function fetchWithCredentials(creds, path, { method = 'GET', headers = {}, body } = {}) {
  if (typeof path !== 'string' || !path.startsWith('/rest/')) throw new Error('Read user calls must use a /rest/ path.');
  const oauth = creds.auth === AUTH_OAUTH;
  const url = `${await baseUrl(oauth ? VIA_GATEWAY : creds.via)}${path}`;
  const authorization = async (renew) =>
    oauth
      ? `Bearer ${(await accessTokenFor(creds, renew)).accessToken}`
      : `Basic ${Buffer.from(`${creds.email}:${creds.token}`).toString('base64')}`;
  const send = async (renew) =>
    api.fetch(url, {
      method,
      headers: { Authorization: await authorization(renew), ...headers },
      ...(body === undefined ? {} : { body }),
      redirect: 'error',
    });
  let res = await send(false);
  if (res.status === 401 && oauth) res = await send(true);
  if (res.status === 401) {
    throw new ReadUserError('auth', `Dedicated user ${who(creds)}: HTTP 401 on ${method} ${path.split('?')[0]}`, 401);
  }
  return res;
}

/**
 * Call a Jira REST path with credentials. `path` starts with /rest/; `body` (an object) makes it a JSON
 * request. Returns the parsed JSON (null for 204).
 */
export async function requestWithCredentials(creds, path, { method = 'GET', body } = {}) {
  const what = `${method} ${path.split('?')[0]}`;
  const res = await fetchWithCredentials(creds, path, {
    method,
    headers: { Accept: 'application/json', ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 403) throw new ReadUserError('auth', `Dedicated user ${who(creds)}: HTTP 403 on ${what}`, 403);
  if (!res.ok) {
    const text = await res.text();
    const err = new ReadUserError('other', `Dedicated user request ${what} failed: HTTP ${res.status} ${text.slice(0, 500)}`, res.status);
    err.body = text;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

/**
 * Check a new credential before it is stored and find out who it is:
 * { auth: 'oauth', clientId, secret } or { auth: 'token', email, token }. Returns { via, me, scopes }:
 * via is where an API token signs in ('site' or 'gateway'; always 'gateway' for OAuth), me is /myself, scopes
 * the OAuth credential's scopes (empty if unknown). Throws the (last) ReadUserError.
 */
export async function identifyCredential(input) {
  if (input.auth === AUTH_OAUTH) {
    const token = await requestAccessToken(input.clientId, input.secret);
    const creds = { auth: AUTH_OAUTH, id: null, clientId: input.clientId, secret: input.secret };
    tokens.set(`null:${input.clientId}`, token);
    try {
      return { via: VIA_GATEWAY, me: await requestWithCredentials(creds, '/rest/api/3/myself'), scopes: token.scopes };
    } finally {
      tokens.delete(`null:${input.clientId}`);
    }
  }
  let last;
  for (const via of viasToTry(input.email)) {
    try {
      const me = await requestWithCredentials({ auth: AUTH_TOKEN, email: input.email, token: input.token, via }, '/rest/api/3/myself');
      return { via, me, scopes: [] };
    } catch (e) {
      if (!(e instanceof ReadUserError) || !e.auth) throw e;
      last = e;
    }
  }
  throw last;
}

/** The stored credentials of a mapping ({ id, org, auth, email | clientId, via }). */
export async function credentialsOf(mapping) {
  if (authOf(mapping) === AUTH_OAUTH) {
    const secret = await kvs.getSecret(secretKey(mapping.id));
    if (!secret) throw new ReadUserError('missing-token', `No client secret stored for the dedicated user of ${mapping.org}`);
    return { auth: AUTH_OAUTH, id: mapping.id, clientId: mapping.clientId, secret };
  }
  const token = await kvs.getSecret(tokenKey(mapping.id));
  if (!token) throw new ReadUserError('missing-token', `No API token stored for the dedicated user of ${mapping.org}`);
  return { auth: AUTH_TOKEN, id: mapping.id, email: mapping.email, token, via: viaOf(mapping) };
}

/** Call Jira as the read user of a mapping, with its stored credentials. */
export async function requestAsReadUser(mapping, path, options) {
  return requestWithCredentials(await credentialsOf(mapping), path, options);
}
