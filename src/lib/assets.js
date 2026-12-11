// Assets (JSM object) fields such as "Product". Pure helpers, no Forge imports.
//
// A ticket carries only the ids of the assets in such a field; the names come from Assets. Which assets a
// customer may pick is configured in Jira on the field (a filter per field context), but Jira does not let an
// app read that filter. The app therefore follows how the two schemas of this site are built:
//
//  - "Project Specific Select Field": one asset type per field and field context, named
//    "<field name> - <context name>" (cut to 50 characters with a code when longer). A context belongs to
//    projects, so an organization gets the assets of the contexts of the projects it can see. Disabled assets
//    are left out. A type whose assets list organizations (attribute "Organizations") is narrowed to the
//    assets that name the organization.
//  - "SGSD Change Assets": Customer > Product > Component, and security_level. The customer's name is the
//    organization's name. Fields of this schema are for the work type "Change" only: on tickets of another
//    work type their values are not shown, and they are not suggested once a query names another work type.
//
// This decides which values are suggested in the JQL field. Names shown on tickets a customer can see anyway
// do not depend on it.

export const ASSET_FIELD_TYPE = 'com.atlassian.jira.plugins.cmdb:cmdb-object-cftype';
export const MAX_ASSET_VALUES = 300;
export const SELECT_SCHEMA = 'Project Specific Select Field';
export const CHANGE_SCHEMA = 'SGSD Change Assets';
export const CHANGE_WORK_TYPE = 'Change';
const TYPE_NAME_MAX = 50; // longer type names were cut and got "~" plus an 8 character code
const TYPE_NAME_KEPT = TYPE_NAME_MAX - 9;

/** A value as a double-quoted Assets query string; it cannot break out of the quotes. */
export const aqlString = (value) => `"${String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/**
 * Names of the field contexts that apply to the given projects (unique, in order). contexts: [{ id, name,
 * isGlobalContext }], mapping: [{ contextId, projectId }] as Jira returns them. A project uses its own
 * context; without one it uses the global context, if the field has one.
 */
export function contextNamesFor(contexts, mapping, projectIds) {
  const byId = new Map((contexts ?? []).map((c) => [String(c.id), c]));
  const global = (contexts ?? []).find((c) => c.isGlobalContext);
  const names = new Set();
  for (const projectId of projectIds ?? []) {
    const own = (mapping ?? [])
      .filter((m) => String(m.projectId ?? '') === String(projectId))
      .map((m) => byId.get(String(m.contextId)))
      .filter((c) => c && !c.isGlobalContext);
    for (const c of own.length ? own : global ? [global] : []) if (c.name) names.add(c.name);
  }
  return [...names];
}

/** The part of an Assets query that picks the asset type of a field in one context. */
export function selectTypeClause(fieldName, contextName) {
  const name = `${fieldName} - ${contextName}`;
  return name.length > TYPE_NAME_MAX ? `objectType like ${aqlString(`${name.slice(0, TYPE_NAME_KEPT)}~`)}` : `objectType = ${aqlString(name)}`;
}

/**
 * Assets queries for a field in one context of "Project Specific Select Field":
 * all: every enabled asset; restricted: whether assets of the type list organizations at all (total > 0 means
 * yes); forOrg(org): the enabled assets that name the organization.
 */
export function selectQueries(fieldName, contextName) {
  const type = `objectSchema = ${aqlString(SELECT_SCHEMA)} AND ${selectTypeClause(fieldName, contextName)}`;
  return {
    all: `${type} AND Disabled != true`,
    restricted: `${type} AND Organizations is not EMPTY`,
    forOrg: (org) => `${type} AND Disabled != true AND Organizations = ${aqlString(org)}`,
  };
}

const CHANGE_RULES = {
  customer: (org) => `objectType = Customer AND Name = ${org}`,
  product: (org) => `objectType = Product AND Customer = ${org}`,
  component: (org) => `objectType = Component AND object HAVING outboundReferences(objectType = Product AND Customer = ${org})`,
  security_level: (org) => `objectType = security_level AND Name = ${org}`,
};

/** Assets query for the assets of an organization in a type of "SGSD Change Assets", or null for other types. */
export function changeAql(typeName, org) {
  const rule = CHANGE_RULES[String(typeName ?? '').toLowerCase()];
  const name = String(org ?? '').trim();
  return rule && name ? `objectSchema = ${aqlString(CHANGE_SCHEMA)} AND ${rule(aqlString(name))}` : null;
}

/** Assets query that finds which of the given assets are in "SGSD Change Assets", or null. */
export const changeIdsAql = (ids) => (ids.length ? `objectSchema = ${aqlString(CHANGE_SCHEMA)} AND objectId in (${ids.join(', ')})` : null);

/**
 * Take the values of fields that are for one work type only off the tickets of any other work type (in place).
 * A ticket whose work type is not known counts as another work type.
 */
export function blankOtherWorkTypes(issues, fieldIds, workType = CHANGE_WORK_TYPE) {
  for (const issue of issues ?? []) {
    if (!issue?.fields || issue.fields.issuetype?.name === workType) continue;
    for (const fieldId of fieldIds) if (issue.fields[fieldId] !== undefined && issue.fields[fieldId] !== null) issue.fields[fieldId] = null;
  }
  return issues;
}

/** Asset ids in the raw value of an asset field ([{ objectId }, ...]). */
export function assetIds(raw) {
  return (Array.isArray(raw) ? raw : raw ? [raw] : [])
    .map((v) => String(v?.objectId ?? ''))
    .filter((id) => /^\d{1,15}$/.test(id));
}

/** Assets query for the given ids, or null. */
export const idsAql = (ids) => (ids.length ? `objectId in (${ids.join(', ')})` : null);

/**
 * Replace the raw values of asset fields on the issues by [{ name }] so tables, charts and the ticket view can
 * treat them like any other named value. names: Map id -> name; an asset without a name is left out.
 */
export function nameAssetValues(issues, fieldIds, names) {
  for (const issue of issues ?? []) {
    for (const fieldId of fieldIds) {
      const raw = issue?.fields?.[fieldId];
      if (raw === undefined || raw === null) continue;
      issue.fields[fieldId] = assetIds(raw)
        .map((id) => names.get(id))
        .filter(Boolean)
        .map((name) => ({ name }));
    }
  }
  return issues;
}

/** All asset ids used in the given fields of the issues (unique). */
export function usedAssetIds(issues, fieldIds) {
  const ids = new Set();
  for (const issue of issues ?? []) for (const f of fieldIds) for (const id of assetIds(issue?.fields?.[f])) ids.add(id);
  return [...ids];
}
