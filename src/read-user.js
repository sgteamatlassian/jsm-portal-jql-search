// Jira calls signed in as an organization's dedicated read user (Basic auth with its API token).
// The token is in Forge secret storage (`mapping-token:<mapping id>`), never in the config, the logs or the
// browser. Only this site is called. Everything fails closed: a missing or rejected token is an error, there
// is no fallback to the app or to the caller.
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';

export const tokenKey = (id) => `mapping-token:${id}`;
const SITE_TTL_MS = 5 * 60 * 1000;

/** kind: 'auth' (Jira rejected the email or token), 'missing-token', 'other' (anything else; see status). */
export class ReadUserError extends Error {
  constructor(kind, message, status) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
  /** Jira rejected the credentials. */
  get auth() {
    return this.kind === 'auth';
  }
}

let site = null; // { origin, expires }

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

/**
 * Call a Jira REST path with an email + API token. `path` starts with /rest/; `body` (an object) makes it a
 * JSON request. Returns the parsed JSON (null for 204).
 */
export async function requestWithToken(email, token, path, { method = 'GET', body } = {}) {
  if (typeof path !== 'string' || !path.startsWith('/rest/')) throw new Error('Read user calls must use a /rest/ path.');
  const what = `${method} ${path.split('?')[0]}`;
  const res = await api.fetch(`${await siteBaseUrl()}${path}`, {
    method,
    headers: {
      Accept: 'application/json',
      Authorization: `Basic ${Buffer.from(`${email}:${token}`).toString('base64')}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: 'error',
  });
  if (res.status === 401 || res.status === 403) {
    throw new ReadUserError('auth', `Dedicated user ${email}: HTTP ${res.status} on ${what}`, res.status);
  }
  if (!res.ok) {
    const text = await res.text();
    const err = new ReadUserError('other', `Dedicated user request ${what} failed: HTTP ${res.status} ${text.slice(0, 500)}`, res.status);
    err.body = text;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

/** Call Jira as the read user of a mapping ({ id, org, email }), with its stored token. */
export async function requestAsReadUser(mapping, path, options) {
  const token = await kvs.getSecret(tokenKey(mapping.id));
  if (!token) throw new ReadUserError('missing-token', `No API token stored for the dedicated user of ${mapping.org}`);
  return requestWithToken(mapping.email, token, path, options);
}
