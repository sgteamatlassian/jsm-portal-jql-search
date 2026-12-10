// Organization → dedicated Jira user mappings (admin). Pure helpers, no Forge imports, unit-testable.
//
// An admin can give an organization a dedicated Jira user (for example "portal-acme@…"). Its normal Jira
// permissions (project roles / permission schemes and issue security levels) decide what the organization's
// customers can see: the app runs their searches signed in as that user (lib/access.js, src/read-user.js).
// Organizations without one keep the classic rule (service projects + level named like the organization).
import { matchingLevelNames } from './jql.js';

export const MAX_MAPPINGS = 300;
/** Projects listed per dedicated user by "Check access"; more than this is cut off. */
export const MAX_GRANT_PROJECTS = 200;
const MAX_EMAIL = 254;
const MAX_TOKEN = 1000;

export class MappingInputError extends Error {}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Validate org mappings from the admin page: [{ id?, org, email, token? }].
 * `existing` are the stored mappings (to know which already have a token).
 * Returns [{ id, org, email, token }] where token is a new token or null (= keep the stored one).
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
    const email = String(m.email ?? '').trim().toLowerCase();
    if (!EMAIL.test(email) || email.length > MAX_EMAIL) {
      throw new MappingInputError(`${where} (${m.org}): enter the dedicated user's email address.`);
    }
    const id = typeof m.id === 'string' && stored.has(m.id) ? m.id : null;
    const token = typeof m.token === 'string' && m.token.trim() ? m.token.trim() : null;
    if (token && token.length > MAX_TOKEN) throw new MappingInputError(`${where} (${m.org}): the API token is too long.`);
    // A changed email needs a new token: the stored one belongs to the old account.
    const keepsToken = id && stored.get(id).email === email;
    if (!token && !keepsToken) throw new MappingInputError(`${where} (${m.org}): enter the dedicated user's API token.`);
    return { id, org: m.org, email, token };
  });
}

/**
 * Problems with what an organization's dedicated user can see (admin "Check access").
 * Security levels are named like organizations, so the user should see the level of its own organization
 * and no level of another one. projectLevels = [{ key, levels }].
 */
export function mappingWarnings({ org, projectLevels, allOrgNames }) {
  const levels = new Set((projectLevels ?? []).flatMap((p) => p.levels ?? []));
  const warnings = [];
  if (!levels.has(org)) {
    warnings.push(`The dedicated user cannot see a security level named "${org}", so tickets with that level stay hidden.`);
  }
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

/**
 * Visibility rule for organizations WITHOUT a dedicated user (the classic rule): the admin-selected service
 * projects, security level named like one of the organizations. Returns [{ projectKeys, levelNames }],
 * empty when nothing is visible.
 */
export function buildScopeRules({ orgs, baseProjectKeys, allLevelNames }) {
  const levelNames = matchingLevelNames(orgs, allLevelNames).sort();
  const projectKeys = [...new Set(baseProjectKeys ?? [])].sort();
  return projectKeys.length && levelNames.length ? [{ projectKeys, levelNames }] : [];
}

/** All project keys a scope can reach (for portal links, icons, info texts). */
export const scopeProjectKeys = (rules) => [...new Set(rules.flatMap((r) => r.projectKeys))];
