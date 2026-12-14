/**
 * Pure helpers for the Results page. Everything here reads API data
 * defensively: a missing field yields null / empty output, never a made-up value.
 */

export const DEFAULT_THRESHOLD = 0.85;

export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export const pct = (v, digits = 0) => (isNum(v) ? `${(v * 100).toFixed(digits)}%` : '—');

export const clamp01 = (v) => (isNum(v) ? Math.min(1, Math.max(0, v)) : 0);

export function formatWhen(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

/** Pipeline confidence is always a 0-1 decimal with two places (0.72), the same scale as its 0.85 threshold. Scores and relevance are percentages. */
export const formatConfidence = (v) => (isNum(v) ? v.toFixed(2) : '—');

/** Quoted run-time estimates, one source for New Case and Progress. */
export const RUN_ESTIMATE = { full: 'about 25 s', fast: 'about 5 s' };

export function formatSeconds(ms) {
  if (!isNum(ms)) return null;
  return ms >= 10000 ? `${Math.round(ms / 1000)} s` : `${(ms / 1000).toFixed(1)} s`;
}

/** Plain-English names for the confidence signals (contract C2 names). */
export const SIGNAL_LABELS = [
  { key: 'decisiveness', label: 'Ranking decisiveness', hint: 'How clearly the top result separates from the rest.' },
  { key: 'agreement', label: 'Channel agreement', hint: 'How much the vector search and the text search agree on the top results.' },
  { key: 'coverage', label: 'Issue coverage', hint: 'How many of the identified legal issues the top results address.' },
  { key: 'consensus', label: 'Debate consensus', hint: 'How much the for-and-against debate agrees with the ranking. Empty when the debate was skipped.' },
];

/** Plain-English names for the score components (contract C1 names). */
export const COMPONENT_LABELS = [
  { key: 'citation', label: 'Citation weight', hint: 'How often other cases in the corpus cite it.' },
  { key: 'bench', label: 'Bench size', hint: 'Larger benches carry more authority.' },
  { key: 'recency', label: 'Recency', hint: 'How recent the judgment is.' },
  { key: 'domain', label: 'Domain match', hint: 'Whether the case belongs to the legal domain of the query.' },
  { key: 'factual', label: 'Factual alignment', hint: 'How closely the case text matched the query during retrieval.' },
];

const ACTION_LABELS = {
  initial: 'First pass',
  rewiden: 'Widened retrieval',
  reweight: 'Re-weighted ranking',
  replan: 'Re-planned the query',
  redebate: 'Re-ran the debate',
};

export const actionLabel = (a) => ACTION_LABELS[a] || (a ? String(a) : 'Pass');

const SIGNAL_KEY_ALIASES = {
  ranking_decisiveness: 'decisiveness',
  channel_agreement: 'agreement',
  issue_coverage: 'coverage',
  debate_consensus: 'consensus',
};

/** Rewrite scheduler reason strings that mention internal signal names. */
export function plainReason(reason) {
  if (!reason) return '';
  let out = String(reason);
  Object.entries(SIGNAL_KEY_ALIASES).forEach(([internal, short]) => {
    const label = SIGNAL_LABELS.find((s) => s.key === short)?.label.toLowerCase();
    out = out.split(internal).join(label);
  });
  return out;
}

/**
 * Build the confidence view-model.
 * Prefers the `confidence` object from the API (contract C2). If the API does
 * not provide it yet, derive the same facts from the scheduler trace that the
 * pipeline already records (real data, same meaning). Returns null if neither exists.
 */
export function normalizeConfidence(...sources) {
  const direct = sources.map((s) => s?.confidence).find((c) => c && typeof c === 'object' && isNum(c.value));
  const trace = sources.map((s) => s?.agent_trace).find((t) => t?.scheduler?.details);
  const sched = trace?.scheduler?.details;
  const history = Array.isArray(sched?.iteration_history) ? sched.iteration_history : [];

  if (direct) {
    const trajectory = Array.isArray(direct.trajectory) ? direct.trajectory.filter(isNum) : [];
    return {
      value: direct.value,
      threshold: isNum(direct.threshold) ? direct.threshold : DEFAULT_THRESHOLD,
      converged: !!direct.converged,
      passes: isNum(direct.passes) ? direct.passes : trajectory.length || history.length || null,
      bestPass: isNum(direct.best_pass) ? direct.best_pass : null,
      signals: direct.signals || {},
      trajectory,
      history,
      controllerMode: typeof sched?.controller_mode === 'string' ? sched.controller_mode : null,
    };
  }

  if (sched && isNum(sched.best_confidence)) {
    const trajectory = Array.isArray(sched.confidence_trajectory) ? sched.confidence_trajectory.filter(isNum) : [];
    let bestIdx = trajectory.findIndex((v) => v === sched.best_confidence);
    if (bestIdx < 0 && trajectory.length) bestIdx = trajectory.indexOf(Math.max(...trajectory));
    const bestEntry = history[bestIdx] || null;
    const raw = bestEntry?.signals || {};
    const signals = {};
    Object.entries(SIGNAL_KEY_ALIASES).forEach(([internal, short]) => {
      signals[short] = isNum(raw[internal]) ? raw[internal] : null;
    });
    return {
      value: sched.best_confidence,
      threshold: DEFAULT_THRESHOLD,
      converged: !!sched.converged,
      passes: isNum(sched.iterations) ? sched.iterations : trajectory.length || null,
      bestPass: bestIdx >= 0 ? bestIdx + 1 : null,
      signals,
      trajectory,
      history,
      controllerMode: typeof sched?.controller_mode === 'string' ? sched.controller_mode : null,
    };
  }
  return null;
}

const CASE_ID_RE = /(?:case[_ ]?id[\s:=_]*|\bcases?\s+)?(?<!\d)\d{4}_\d+_\d+_\d+_EN(?![A-Za-z0-9])/gi;
// "(2017_10_285_329_EN)" after a title is pure noise once the title is shown.
const PAREN_ID_RE = /\s*\((?:case[_ ]?id[\s:=_]*)?\d{4}_\d+_\d+_\d+_EN\)/gi;

/** Build a case_id -> title lookup from result rows and debate entries. */
export function buildTitleMap(results, trace) {
  const map = {};
  (results || []).forEach((r) => { if (r?.case_id && r.title) map[r.case_id] = r.title; });
  const rounds = trace?.debate?.details?.debate_rounds;
  (Array.isArray(rounds) ? rounds : []).forEach((round) => {
    (round?.entries || []).forEach((e) => { if (e?.case_id && e.title) map[e.case_id] = map[e.case_id] || e.title; });
  });
  return map;
}

/** Replace raw case ids that leaked into LLM text with the case title. */
export function replaceCaseIds(text, titleMap) {
  if (!text || typeof text !== 'string') return text || '';
  return text.replace(PAREN_ID_RE, '').replace(CASE_ID_RE, (match) => {
    const id = match.match(/\d{4}_\d+_\d+_\d+_EN/i)?.[0];
    const key = Object.keys(titleMap || {}).find((k) => k.toLowerCase() === (id || '').toLowerCase());
    return key ? `“${titleMap[key]}”` : 'another retrieved case';
  });
}

/** Hard-wrapped PDF text → readable paragraphs. */
export function tidyText(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .replace(/\r/g, '')
    .replace(/\n{2,}/g, '\uE000')
    .replace(/\n/g, ' ')
    .replace(/\uE000/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/** Where did the debate land for this case id? */
export function debatedIds(trace) {
  const fr = trace?.debate?.details?.final_ranking;
  return Array.isArray(fr) ? fr : [];
}

export function debateEnabled(trace) {
  const v = trace?.scheduler?.details?.debate_enabled;
  return typeof v === 'boolean' ? v : null;
}
