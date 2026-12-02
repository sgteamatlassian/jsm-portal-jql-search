// Pure rules for author organizations (e.g. "SG"): publishing filters to other organizations and
// "view as organization". No Forge imports, unit-testable.
//
// Security model:
//  - Who is an author is always decided from the caller's REAL organization memberships, never from view-as.
//  - A published filter only stores name + JQL + gadgets + target orgs. Whoever runs it gets their own scope
//    (or, for authors using view-as, the scope of the org they view as), so publishing never widens access.
//  - View-as is the one deliberate widening: authors may run searches/charts with another org's scope.

export const DEFAULT_AUTHOR_ORGS = ['SG'];
export const MAX_PUBLISHED = 300;
export const MAX_TARGETS = 100;
export const SHARE_MODES = ['private', 'org', 'publish'];

export class PublishInputError extends Error {}

/** Author organizations from the admin config (default: SG). An explicit empty list disables authoring. */
export function authorOrgsOf(config) {
  return Array.isArray(config?.authorOrgs) ? config.authorOrgs : DEFAULT_AUTHOR_ORGS;
}

export function isAuthor(callerOrgNames, authorOrgs) {
  return callerOrgNames.some((o) => authorOrgs.includes(o));
}

/**
 * Organizations whose scope a request runs with.
 * - No viewAs: the caller's own organizations.
 * - viewAs: only for authors, and only for an existing organization → exactly [viewAs].
 */
export function effectiveOrgs({ viewAs, callerOrgNames, authorOrgs, allOrgNames }) {
  if (viewAs === undefined || viewAs === null || viewAs === '') return { orgs: callerOrgNames, viewingAs: null };
  if (typeof viewAs !== 'string') throw new PublishInputError('Invalid organization.');
  if (!isAuthor(callerOrgNames, authorOrgs)) {
    throw new PublishInputError('Only members of an author organization can view as another organization.');
  }
  if (!allOrgNames.includes(viewAs)) throw new PublishInputError(`Organization "${viewAs}" does not exist.`);
  return { orgs: [viewAs], viewingAs: viewAs };
}

/** Normalise share mode (legacy boolean `share` → 'org'). */
export function shareModeOf(payload) {
  if (SHARE_MODES.includes(payload?.shareMode)) return payload.shareMode;
  return payload?.share ? 'org' : 'private';
}

/** Validate publish targets: existing org names, de-duplicated, at least one. */
export function normaliseTargets(targets, allOrgNames) {
  if (!Array.isArray(targets)) throw new PublishInputError('Choose at least one organization to publish to.');
  const known = new Set(allOrgNames);
  const unknown = targets.filter((t) => !known.has(t));
  if (unknown.length) throw new PublishInputError(`Unknown organization(s): ${unknown.slice(0, 3).join(', ')}`);
  const clean = [...new Set(targets)];
  if (!clean.length) throw new PublishInputError('Choose at least one organization to publish to.');
  if (clean.length > MAX_TARGETS) throw new PublishInputError(`At most ${MAX_TARGETS} organizations per filter.`);
  return clean;
}

/** Published filters meant for any of the given organizations. */
export function publishedFor(published, orgNames) {
  return (published ?? []).filter((p) => p.targets.some((t) => orgNames.includes(t)));
}

/** Only the creator may change a published filter in the portal (admins use the admin page). */
export function canManagePublished(filter, accountId) {
  return Boolean(filter && accountId && filter.ownerAccountId === accountId);
}
