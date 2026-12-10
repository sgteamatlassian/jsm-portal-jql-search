// The one access decision for the panel and the search. Pure, no Forge imports, unit-testable.
//
// Whose Jira permissions does a request run with?
//  - Members of an author organization (e.g. SG, internal staff, all licensed): their own. With view-as,
//    the rule of the viewed organization applies instead.
//  - An organization with a dedicated read user: that user, for everyone, licensed or not.
//  - An organization without one (fallback during the rollout): the caller's own if they have a Jira
//    license, otherwise denied.
//  - No organization, or several (customers belong to exactly one): denied.
// Who is an author is decided from the caller's real memberships, never from view-as.
import { isAuthor } from './publishing.js';

export const MODE = Object.freeze({ READ_USER: 'read-user', OWN: 'own', DENIED: 'denied' });
export const DENIED = Object.freeze({
  NO_ORG: 'no-organization',
  SEVERAL_ORGS: 'several-organizations',
  NO_READ_USER: 'no-read-user',
});
/** Shown to the user for every denial; the reason only goes to the audit log. */
export const ACCESS_DENIED_MESSAGE = 'Access denied.';
/** Shown when an organization's read user cannot be used (token rejected, missing, Jira error). No fallback. */
export const READ_USER_FAILED_MESSAGE =
  "Your organization's access to Jira is not working at the moment. Please contact your administrator.";

/**
 * callerOrgNames: the caller's real organizations; authorOrgs: author organizations (config);
 * mappings: [{ id, org }] organizations with a dedicated read user; licensed: the caller has a Jira license;
 * viewingAs: the organization an author views as (already validated by effectiveOrgs), or null.
 * Returns { mode, org, mappingId?, reason? }.
 */
export function resolveAccess({ callerOrgNames, authorOrgs, mappings, licensed, viewingAs = null }) {
  const author = isAuthor(callerOrgNames, authorOrgs);
  const denied = (reason, org = null) => ({ mode: MODE.DENIED, org, reason });
  const own = (org) => (licensed ? { mode: MODE.OWN, org } : denied(DENIED.NO_READ_USER, org));
  const forOrg = (org) => {
    // Author organizations never use a read user, even if an old mapping is still stored.
    const mapping = authorOrgs.includes(org) ? null : (mappings ?? []).find((m) => m.org === org);
    return mapping ? { mode: MODE.READ_USER, org, mappingId: mapping.id } : own(org);
  };

  if (viewingAs) return author ? forOrg(viewingAs) : denied(DENIED.NO_READ_USER);
  if (author) return own(callerOrgNames.find((o) => authorOrgs.includes(o)));
  if (!callerOrgNames.length) return denied(DENIED.NO_ORG);
  if (callerOrgNames.length > 1) return denied(DENIED.SEVERAL_ORGS);
  return forOrg(callerOrgNames[0]);
}
