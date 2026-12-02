// Organization → project mappings (admin). Pure helpers, no Forge imports, unit-testable.
//
// An admin can give an organization access to extra projects (e.g. a Jira Software project such as
// SGSTLG), either directly or through a named "project group" defined in the app. Per mapping the admin
// decides whether the security level rule still applies inside those projects:
//   requireLevel: true  → only tickets whose security level name equals the organization name
//   requireLevel: false → every ticket in the project, whatever its security level (whole project)
import { matchingLevelNames } from './jql.js';

export const MAX_GROUPS = 50;
export const MAX_MAPPINGS = 300;
export const MAX_PROJECTS_PER_ENTRY = 100;
const MAX_NAME = 80;

export class MappingInputError extends Error {}

const cleanKeys = (keys, known, where) => {
  if (keys === undefined || keys === null) return [];
  if (!Array.isArray(keys)) throw new MappingInputError(`${where}: invalid project list.`);
  const unknown = keys.filter((k) => !known.has(k));
  if (unknown.length) throw new MappingInputError(`${where}: unknown project(s) ${unknown.slice(0, 3).join(', ')}.`);
  const out = [...new Set(keys)];
  if (out.length > MAX_PROJECTS_PER_ENTRY) throw new MappingInputError(`${where}: at most ${MAX_PROJECTS_PER_ENTRY} projects.`);
  return out;
};

/** Validate project groups: [{ id, name, projectKeys }]. */
export function normaliseProjectGroups(groups, knownProjectKeys) {
  if (groups === undefined || groups === null) return [];
  if (!Array.isArray(groups)) throw new MappingInputError('Invalid project group list.');
  if (groups.length > MAX_GROUPS) throw new MappingInputError(`At most ${MAX_GROUPS} project groups.`);
  const known = new Set(knownProjectKeys);
  const seenNames = new Set();
  return groups.map((g, i) => {
    const where = `Project group ${i + 1}`;
    const name = String(g?.name ?? '').trim().slice(0, MAX_NAME);
    if (!name) throw new MappingInputError(`${where}: please give it a name.`);
    if (seenNames.has(name.toLowerCase())) throw new MappingInputError(`${where}: the name "${name}" is used twice.`);
    seenNames.add(name.toLowerCase());
    const projectKeys = cleanKeys(g.projectKeys, known, `${where} (${name})`);
    if (!projectKeys.length) throw new MappingInputError(`${where} (${name}): choose at least one project.`);
    return { id: typeof g.id === 'string' && g.id ? g.id.slice(0, 64) : null, name, projectKeys };
  });
}

/** Validate org mappings: [{ id, org, projectKeys, groupIds, requireLevel }]. */
export function normaliseOrgMappings(mappings, { knownOrgNames, knownProjectKeys, groupIds }) {
  if (mappings === undefined || mappings === null) return [];
  if (!Array.isArray(mappings)) throw new MappingInputError('Invalid mapping list.');
  if (mappings.length > MAX_MAPPINGS) throw new MappingInputError(`At most ${MAX_MAPPINGS} mappings.`);
  const orgs = new Set(knownOrgNames);
  const known = new Set(knownProjectKeys);
  const groups = new Set(groupIds);
  return mappings.map((m, i) => {
    const where = `Mapping ${i + 1}`;
    if (typeof m?.org !== 'string' || !orgs.has(m.org)) throw new MappingInputError(`${where}: choose an existing organization.`);
    const projectKeys = cleanKeys(m.projectKeys, known, `${where} (${m.org})`);
    if (m.groupIds !== undefined && m.groupIds !== null && !Array.isArray(m.groupIds)) {
      throw new MappingInputError(`${where} (${m.org}): invalid project groups.`);
    }
    const gIds = [...new Set(m.groupIds ?? [])];
    const unknownGroup = gIds.find((g) => !groups.has(g));
    if (unknownGroup) throw new MappingInputError(`${where} (${m.org}): unknown project group.`);
    if (!projectKeys.length && !gIds.length) {
      throw new MappingInputError(`${where} (${m.org}): choose at least one project or project group.`);
    }
    return {
      id: typeof m.id === 'string' && m.id ? m.id.slice(0, 64) : null,
      org: m.org,
      projectKeys,
      groupIds: gIds,
      requireLevel: m.requireLevel !== false,
    };
  });
}

/**
 * Visibility rules for a set of (effective) organizations:
 *  - base rule: admin-selected service projects, security level = one of the organizations
 *  - one rule per mapping of those organizations (level rule on: that organization's level only;
 *    off: any level)
 * Rules with the same level list are merged. Returns [{ projectKeys, levelNames | null }].
 */
export function buildScopeRules({ orgs, baseProjectKeys, allLevelNames, mappings, groups }) {
  const byLevels = new Map(); // JSON(levelNames) -> { projectKeys:Set, levelNames }
  const add = (projectKeys, levelNames) => {
    if (!projectKeys.length || (levelNames !== null && !levelNames.length)) return;
    const k = JSON.stringify(levelNames);
    if (!byLevels.has(k)) byLevels.set(k, { projectKeys: new Set(), levelNames });
    projectKeys.forEach((p) => byLevels.get(k).projectKeys.add(p));
  };
  add(baseProjectKeys ?? [], matchingLevelNames(orgs, allLevelNames));
  const groupById = new Map((groups ?? []).map((g) => [g.id, g]));
  for (const m of mappings ?? []) {
    if (!orgs.includes(m.org)) continue;
    const keys = [...new Set([...(m.projectKeys ?? []), ...(m.groupIds ?? []).flatMap((id) => groupById.get(id)?.projectKeys ?? [])])];
    add(keys, m.requireLevel === false ? null : matchingLevelNames([m.org], allLevelNames));
  }
  return [...byLevels.values()].map((r) => ({
    projectKeys: [...r.projectKeys].sort(),
    levelNames: r.levelNames === null ? null : [...r.levelNames].sort(),
  }));
}

/** All project keys a scope can reach (for portal links, icons, info texts). */
export const scopeProjectKeys = (rules) => [...new Set(rules.flatMap((r) => r.projectKeys))];
