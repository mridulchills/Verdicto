/** Search filters chosen on New Case. The API does not echo them back, so they travel in navigation state
 *  and are remembered per run id (localStorage) so Progress and Results can show them after a reload. */
export const YEAR_MIN = 2016;
export const YEAR_MAX = 2024;

// Domains the query planner can emit (Backend/app/agents/query_planner.py).
export const DOMAINS = [
  'constitutional', 'civil', 'criminal', 'tax', 'labour', 'commercial', 'environmental',
  'family', 'property', 'arbitration', 'administrative',
];

export const NO_FILTERS = { yearFrom: YEAR_MIN, yearTo: YEAR_MAX, domain: '' };

export const isFiltered = (f) => !!f && (f.yearFrom > YEAR_MIN || f.yearTo < YEAR_MAX || !!f.domain);

/** UI state -> the API's QueryFilters body. Only non-default values are sent. */
export function toApiFilters(f) {
  const out = {};
  if (!f) return out;
  if (f.yearFrom > YEAR_MIN) out.year_from = f.yearFrom;
  if (f.yearTo < YEAR_MAX) out.year_to = f.yearTo;
  if (f.domain) out.domain = f.domain;
  return out;
}

/** API filters -> short readable text, or '' when none. */
export function describeFilters(api) {
  if (!api) return '';
  const parts = [];
  if (api.year_from || api.year_to) parts.push(`${api.year_from || YEAR_MIN}–${api.year_to || YEAR_MAX}`);
  if (api.domain) parts.push(`${api.domain} law`);
  return parts.join(' · ');
}

const key = (id) => `verdicto_filters_${id}`;
export function rememberFilters(id, api) {
  try { if (id && api && Object.keys(api).length) localStorage.setItem(key(id), JSON.stringify(api)); } catch { /* ignore */ }
}
export function recallFilters(id) {
  try { return JSON.parse(localStorage.getItem(key(id)) || 'null') || null; } catch { return null; }
}
