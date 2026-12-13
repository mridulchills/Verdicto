import { getCaseDetails, getCaseCitations } from '../../lib/apiClient';

// Judgments never change, so cache per page load. Failed lookups are evicted so a retry can succeed.
const caseCache = new Map();
const citationCache = new Map();

export function loadCase(caseId) {
  if (!caseCache.has(caseId)) {
    const p = getCaseDetails(encodeURIComponent(caseId)).catch((err) => { caseCache.delete(caseId); throw err; });
    caseCache.set(caseId, p);
  }
  return caseCache.get(caseId);
}

/** Resolves to the citations object, or null when the API cannot provide it (404 / not deployed). */
export function loadCitations(caseId) {
  if (!citationCache.has(caseId)) {
    const p = getCaseCitations(caseId)
      .then((d) => ({
        case_id: d?.case_id || caseId,
        cites: Array.isArray(d?.cites) ? d.cites : [],
        cited_by: Array.isArray(d?.cited_by) ? d.cited_by : [],
      }))
      .catch(() => null);
    citationCache.set(caseId, p);
  }
  return citationCache.get(caseId);
}
