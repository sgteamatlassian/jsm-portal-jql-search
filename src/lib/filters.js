// Pure helpers for saved filters (no Forge imports, unit-testable).
import { splitCustomerJql } from './jql.js';

export const MAX_FILTER_NAME = 80;
export const MAX_FILTERS_PER_USER = 50;
export const MAX_PRESETS = 50;

export class FilterInputError extends Error {}

/** Validate and normalise a filter name + JQL. JQL is checked with the same rules as a search. */
export function normaliseFilter({ name, jql }) {
  const cleanName = String(name ?? '').trim();
  if (!cleanName) throw new FilterInputError('Please give the filter a name.');
  if (cleanName.length > MAX_FILTER_NAME) {
    throw new FilterInputError(`Filter names can have at most ${MAX_FILTER_NAME} characters.`);
  }
  const cleanJql = String(jql ?? '').trim();
  splitCustomerJql(cleanJql); // throws JqlRejectedError for unsafe/invalid JQL
  return { name: cleanName, jql: cleanJql };
}

/** A preset is visible when it has no org restriction or shares an org with the viewer. */
export function isPresetVisible(preset, viewerOrgNames) {
  const orgs = preset.orgs ?? [];
  return orgs.length === 0 || orgs.some((o) => viewerOrgNames.includes(o));
}

/**
 * Shared filters a viewer may use: filters from other users shared with one of the viewer's orgs.
 * `buckets` is a list of arrays (one per viewer org). Own filters and duplicates are dropped.
 */
export function mergeSharedFilters(buckets, viewerAccountId) {
  const seen = new Set();
  const out = [];
  for (const bucket of buckets) {
    for (const f of bucket ?? []) {
      if (f.ownerAccountId === viewerAccountId || seen.has(f.id)) continue;
      seen.add(f.id);
      out.push(f);
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** Validate the admin's preset list; returns the cleaned list. */
export function normalisePresets(presets, knownOrgNames) {
  if (!Array.isArray(presets)) return [];
  if (presets.length > MAX_PRESETS) throw new FilterInputError(`At most ${MAX_PRESETS} preset filters.`);
  const known = new Set(knownOrgNames);
  return presets.map((p, i) => {
    let clean;
    try {
      clean = normaliseFilter(p);
    } catch (e) {
      throw new FilterInputError(`Preset ${i + 1} (${p?.name || 'unnamed'}): ${e.message}`);
    }
    const orgs = [...new Set((Array.isArray(p.orgs) ? p.orgs : []).filter((o) => known.has(o)))];
    return { id: typeof p.id === 'string' && p.id ? p.id : null, ...clean, orgs };
  });
}
