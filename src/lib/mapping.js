// Organization → dedicated Jira user mappings (admin). Pure helpers, no Forge imports, unit-testable.
//
// An admin can give an organization a dedicated Jira user (for example "portal-acme@…"). Its normal Jira
// permissions (project roles / permission schemes and issue security levels) decide which tickets outside the
// service projects the organization's customers can see. The dedicated user needs no access to the service
// projects: the organization's own requests always come from the classic rule (service projects + level named
// like the organization). The app signs in as that user to read which projects it can browse and, per project,
// which security levels it can see. Only projects that name the user individually in Browse Projects count
// (browseGrant), so projects open to every licensed user stay out. Those become extra scope rules ("grants") on top of the classic rule, so
// one search (run as the app) covers both. Every ticket found through a grant is then checked against Jira
// as the dedicated user before it is shown (src/index.js verifyAsReadUser).
import { AUTH_OAUTH, AUTH_TOKEN, authOf, normaliseClientId } from './credentials.js';
import { matchingLevelNames } from './jql.js';

export const MAX_MAPPINGS = 300;
/** Projects read per dedicated user; more than this is cut off (and logged). */
export const MAX_GRANT_PROJECTS = 200;
const MAX_EMAIL = 254;
const MAX_TOKEN = 1000;

export class MappingInputError extends Error {}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Validate org mappings from the admin page. Each one signs in one of two ways (lib/credentials.js):
 *   { id?, org, auth: 'oauth', clientId, secret? }   service account, client id + client secret
 *   { id?, org, auth: 'token', email, token? }       user, email + API token (auth may be left out)
 * `existing` are the stored mappings (to know which already have a secret or token).
 * Returns [{ id, org, auth, email, clientId, credential, allowComments }]: email or clientId is null for the other
 * auth; credential is the new secret or token, or null (= keep the stored one); allowComments: customers may comment
 * on software tickets (lib/comments.js), off unless exactly true.
 */
export function normaliseOrgMappings(mappings, { knownOrgNames, existing = [], authorOrgs = [] }) {
  if (mappings === undefined || mappings === null) return [];
  if (!Array.isArray(mappings)) throw new MappingInputError('Invalid mapping list.');
  if (mappings.length > MAX_MAPPINGS) throw new MappingInputError(`At most ${MAX_MAPPINGS} mappings.`);
  const orgs = new Set(knownOrgNames);
  const stored = new Map(existing.filter((m) => m?.id).map((m) => [m.id, m]));
  const seenOrgs = new Set();
  return mappings.map((m, i) => {
    const where = `Mapping ${i + 1}`;
    if (typeof m?.org !== 'string' || !orgs.has(m.org)) throw new MappingInputError(`${where}: choose an existing organization.`);
    if (authorOrgs.includes(m.org)) {
      throw new MappingInputError(`${where}: "${m.org}" is an author organization; its members use their own Jira access.`);
    }
    if (seenOrgs.has(m.org)) throw new MappingInputError(`${where}: "${m.org}" already has a dedicated user.`);
    seenOrgs.add(m.org);
    if (m.auth !== undefined && m.auth !== AUTH_OAUTH && m.auth !== AUTH_TOKEN) throw new MappingInputError(`${where}: invalid sign-in type.`);
    const auth = m.auth === AUTH_OAUTH ? AUTH_OAUTH : AUTH_TOKEN;
    const id = typeof m.id === 'string' && stored.has(m.id) ? m.id : null;
    const prev = id ? stored.get(id) : null;
    const raw = auth === AUTH_OAUTH ? m.secret : m.token;
    const credential = typeof raw === 'string' && raw.trim() ? raw.trim() : null;
    if (credential && (credential.length > MAX_TOKEN || /\s/.test(credential))) {
      throw new MappingInputError(`${where} (${m.org}): the ${auth === AUTH_OAUTH ? 'client secret' : 'API token'} is not valid.`);
    }
    if (auth === AUTH_OAUTH) {
      const clientId = normaliseClientId(m.clientId);
      if (!clientId) throw new MappingInputError(`${where} (${m.org}): enter the service account's client ID.`);
      // A changed client id or sign-in type needs a new secret: the stored one belongs to something else.
      const keeps = prev && authOf(prev) === AUTH_OAUTH && prev.clientId === clientId;
      if (!credential && !keeps) throw new MappingInputError(`${where} (${m.org}): enter the service account's client secret.`);
      return { id, org: m.org, auth, email: null, clientId, credential, allowComments: m.allowComments === true };
    }
    const email = String(m.email ?? '').trim().toLowerCase();
    if (!EMAIL.test(email) || email.length > MAX_EMAIL) {
      throw new MappingInputError(`${where} (${m.org}): enter the dedicated user's email address.`);
    }
    // A changed email or sign-in type needs a new token: the stored one belongs to something else.
    const keeps = prev && authOf(prev) === AUTH_TOKEN && prev.email === email;
    if (!credential && !keeps) throw new MappingInputError(`${where} (${m.org}): enter the dedicated user's API token.`);
    return { id, org: m.org, auth, email, clientId: null, credential, allowComments: m.allowComments === true };
  });
}

/**
 * Problems with what an organization's dedicated user can see (admin "Check access").
 * Security levels are named like organizations, so the user should see no level of another organization.
 * (Its own organization's level is not expected: that level is on the service project, which the user
 * does not need to browse.) projectLevels = [{ key, levels }].
 */
export function mappingWarnings({ org, projectLevels, allOrgNames }) {
  const levels = new Set((projectLevels ?? []).flatMap((p) => p.levels ?? []));
  const warnings = [];
  const others = [...new Set(allOrgNames ?? [])].filter((o) => o !== org && levels.has(o)).sort();
  if (others.length) {
    const shown = others.slice(0, 10).map((o) => `"${o}"`).join(', ');
    warnings.push(
      `The dedicated user can see the security level of ${others.length} other organization(s): ${shown}${others.length > 10 ? ', …' : ''}. ` +
        `Customers of "${org}" would see those tickets too.`,
    );
  }
  return warnings;
}

const HOLDER_LABELS = {
  group: 'groups',
  projectRole: 'project roles',
  applicationRole: 'any licensed user',
  anyone: 'anyone (public)',
  user: 'other users',
};

/** Who holds Browse Projects in a permission scheme (REST: expand=permissions): [{ type, parameter }]. */
export function browseHolders(scheme) {
  return (scheme?.permissions ?? [])
    .filter((p) => p?.permission === 'BROWSE_PROJECTS' && p.holder?.type)
    .map((p) => ({ type: p.holder.type, parameter: p.holder.parameter ?? p.holder.value ?? null }));
}

/**
 * Is the dedicated user named individually in a project's Browse Projects permission? Only then does the
 * project count for its organization. Named means: granted to the user itself, or to a project role the user
 * was added to as an individual (roleActors: { roleId: [accountIds added as users] }). Access through a group,
 * "any licensed user" or a public grant does not count, so projects open to everyone stay out.
 * Returns { named: true, via: 'user' | 'role' } or { named: false, reason }.
 */
export function browseGrant({ holders, accountId, roleActors = {} }) {
  const list = holders ?? [];
  if (accountId && list.some((h) => h.type === 'user' && h.parameter === accountId)) return { named: true, via: 'user' };
  if (accountId && list.some((h) => h.type === 'projectRole' && (roleActors[h.parameter] ?? []).includes(accountId))) {
    return { named: true, via: 'role' };
  }
  const others = [...new Set(list.map((h) => HOLDER_LABELS[h.type] ?? h.type))].sort();
  return {
    named: false,
    reason: `the user is not named in Browse Projects${others.length ? ` (granted to: ${others.join(', ')})` : ''}`,
  };
}

/**
 * Turn what a dedicated user can browse into scope rules:
 * projectLevels = [{ key, levels: [security level names the user can see] }].
 * In each project the user sees tickets without a security level plus tickets with one of its levels.
 * Projects with the same level list share one rule (shorter JQL).
 */
export function grantsFromPermissions(projectLevels) {
  const byLevels = new Map();
  for (const p of projectLevels ?? []) {
    if (!p?.key) continue;
    const levels = [...new Set(p.levels ?? [])].sort();
    const k = JSON.stringify(levels);
    if (!byLevels.has(k)) byLevels.set(k, { projectKeys: [], levelNames: levels, allowNoLevel: true });
    byLevels.get(k).projectKeys.push(p.key);
  }
  return [...byLevels.values()].map((r) => ({ ...r, projectKeys: [...new Set(r.projectKeys)].sort() }));
}

/**
 * Visibility rules for a set of (effective) organizations:
 *  - base rule: admin-selected service projects, security level = one of the organizations
 *  - the grants of the dedicated users of those organizations (grantsByOrg: { org: rules })
 * Rules with the same level list are merged. Returns [{ projectKeys, levelNames, allowNoLevel? }].
 */
export function buildScopeRules({ orgs, baseProjectKeys, allLevelNames, grantsByOrg = {} }) {
  const merged = new Map();
  const add = ({ projectKeys, levelNames, allowNoLevel = false }) => {
    if (!projectKeys?.length || (!levelNames?.length && !allowNoLevel)) return;
    const k = JSON.stringify([levelNames, allowNoLevel]);
    if (!merged.has(k)) merged.set(k, { projectKeys: new Set(), levelNames, allowNoLevel });
    projectKeys.forEach((p) => merged.get(k).projectKeys.add(p));
  };
  add({ projectKeys: baseProjectKeys ?? [], levelNames: matchingLevelNames(orgs, allLevelNames) });
  for (const org of orgs) for (const g of grantsByOrg[org] ?? []) add(g);
  return [...merged.values()].map((r) => ({
    projectKeys: [...r.projectKeys].sort(),
    levelNames: [...r.levelNames].sort(),
    ...(r.allowNoLevel ? { allowNoLevel: true } : {}),
  }));
}

/** All project keys a scope can reach (for portal links, icons, info texts). */
export const scopeProjectKeys = (rules) => [...new Set(rules.flatMap((r) => r.projectKeys))];
