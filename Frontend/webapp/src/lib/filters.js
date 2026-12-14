/** Search filters chosen on New Case (a year range). The API echoes them on GET /query/{id}; navigation state and a
 *  per-run localStorage copy are fallbacks for runs where the echo is null. Domain is not a filter: the cases table has no domain column. */
export const YEAR_MIN = 2016;
export const YEAR_MAX = 2024;

export const NO_FILTERS = { yearFrom: YEAR_MIN, yearTo: YEAR_MAX };

export const isFiltered = (f) => !!f && (f.yearFrom > YEAR_MIN || f.yearTo < YEAR_MAX);

/** UI state -> the API's QueryFilters body. Only non-default values are sent. */
export function toApiFilters(f) {
  const out = {};
  if (!f) return out;
  if (f.yearFrom > YEAR_MIN) out.year_from = f.yearFrom;
  if (f.yearTo < YEAR_MAX) out.year_to = f.yearTo;
  return out;
}

/** An echoed or stored filters object -> only the year range, or null when none is set. */
export function yearFilters(api) {
  if (!api || typeof api !== 'object') return null;
  const out = {};
  if (api.year_from) out.year_from = api.year_from;
  if (api.year_to) out.year_to = api.year_to;
  return Object.keys(out).length ? out : null;
}

/** API filters -> short readable text, or '' when none. */
export function describeFilters(api) {
  if (!api) return '';
  const parts = [];
  if (api.year_from || api.year_to) parts.push(`${api.year_from || YEAR_MIN}–${api.year_to || YEAR_MAX}`);
  return parts.join(' · ');
}

const key = (id) => `verdicto_filters_${id}`;
export function rememberFilters(id, api) {
  try { if (id && api && Object.keys(api).length) localStorage.setItem(key(id), JSON.stringify(api)); } catch { /* ignore */ }
}
export function recallFilters(id) {
  try { return JSON.parse(localStorage.getItem(key(id)) || 'null') || null; } catch { return null; }
}
