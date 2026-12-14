/**
 * Pure helpers for the confidence loop (the scheduler's refinement passes).
 * Shared by the Progress page, the Results confidence panel and the printable report.
 * Everything reads the API defensively: a missing field gives null, never an invented value.
 */
import { DEFAULT_THRESHOLD, isNum, plainReason } from './format';

const ACTION_WORDS = {
  initial: 'Initial run',
  reweight: 'Re-scored the cases',
  rewiden: 'Widened the search',
  replan: 'Re-planned the question',
  redebate: 'Re-ran the debate',
};

/** Short noun phrase used when an action was skipped ("re-ran the debate" reads badly there). */
const ACTION_SKIPPED_WORDS = {
  reweight: 're-scoring the cases',
  rewiden: 'widening the search',
  replan: 're-planning the question',
  redebate: 're-running the debate',
};

/** Imperative phrase for "AI controller chose: ...". */
const DECISION_WORDS = {
  reweight: 're-score the cases',
  rewiden: 'widen the search',
  replan: 're-plan the question',
  redebate: 're-run the debate',
  stop: 'stop and keep the best pass',
};

/** What the scheduler saw (the signal named in `reason`) in plain words. */
const SIGNAL_REASONS = {
  ranking_decisiveness: 'ranking too flat',
  channel_agreement: 'search channels disagreed',
  issue_coverage: 'legal issues left uncovered',
  debate_consensus: 'debate disagreed with the ranking',
};

export const loopActionLabel = (a) => ACTION_WORDS[a] || (a ? String(a) : 'Refinement pass');

/** Plain-words reason for a pass. The scheduler's reason names a signal ("ranking_decisiveness=0.31 ..."). */
export function loopReasonLabel(action, reason) {
  if (action === 'initial' || reason === 'first pass') return 'full pipeline run';
  if (!reason) return null;
  const text = String(reason);
  const key = Object.keys(SIGNAL_REASONS).find((k) => text.includes(k));
  if (!key) return text;
  const m = text.match(new RegExp(`${key}=([0-9.]+)`));
  return `${SIGNAL_REASONS[key]}${m ? ` (${Number(m[1]).toFixed(2)})` : ''}`;
}

/** `skipped` is additive and absent on older runs: returns [] then. */
export function normalizeSkipped(entry) {
  const list = Array.isArray(entry?.skipped) ? entry.skipped : [];
  return list
    .filter((s) => s && (s.action || s.reason))
    .map((s) => ({
      action: s.action || null,
      label: ACTION_SKIPPED_WORDS[s.action] || (s.action ? String(s.action) : 'a remedy'),
      reason: s.reason ? String(s.reason) : null,
    }));
}

const decisionWord = (a) => DECISION_WORDS[a] || (a ? String(a) : null);

/**
 * Who chose the action of a pass, from the additive trace fields (decided_by, controller_reason,
 * rule_choice, controller_latency_ms). Null when the run predates them or on the first pass.
 * `action` is what was chosen ('stop' for the closing decision).
 */
export function normalizeDecision(src, action, controllerMode = null) {
  if (!src || (src.decided_by !== 'llm' && src.decided_by !== 'rule')) return null;
  const ai = src.decided_by === 'llm';
  const rule = src.rule_choice ? String(src.rule_choice) : null;
  // The model often writes internal signal names (channel_agreement); show them as plain words.
  const reason = src.controller_reason ? plainReason(src.controller_reason) : null;
  return {
    by: src.decided_by,
    // "Fallback" only when the AI controller was in charge and the rule took over. Fast runs use the rule by design.
    badge: ai ? 'AI decision' : (controllerMode === 'llm' ? 'Rule fallback' : 'Rule decision'),
    chose: decisionWord(action),
    reason,
    ruleWould: ai && rule && action && rule !== action ? decisionWord(rule) : null,
    latencyMs: isNum(src.controller_latency_ms) ? src.controller_latency_ms : null,
  };
}

/** The closing decision (stop) recorded on the last pass, or null. */
export function stopDecision(entry, controllerMode = null) {
  const sd = entry?.stop_decision;
  if (!sd) return null;
  const d = normalizeDecision({ ...sd, controller_reason: sd.controller_reason || sd.reason }, 'stop', controllerMode);
  return d;
}

/**
 * One row per pass: { n, action, reason, confidence, delta, skipped, kept }.
 * `history` is the scheduler's iteration_history; `trajectory` is the fallback list of confidences.
 */
export function buildPasses({ history, trajectory, bestPass, controllerMode } = {}) {
  const hist = Array.isArray(history) ? history : [];
  const traj = Array.isArray(trajectory) ? trajectory.filter(isNum) : [];
  const count = Math.max(hist.length, traj.length);
  const rows = [];
  for (let i = 0; i < count; i += 1) {
    const h = hist[i];
    const confidence = isNum(h?.confidence) ? h.confidence : (isNum(traj[i]) ? traj[i] : null);
    const prev = rows[i - 1]?.confidence;
    rows.push({
      n: isNum(h?.iteration) ? h.iteration : i + 1,
      action: h?.action || (i === 0 ? 'initial' : null),
      reason: h ? loopReasonLabel(h.action, h.reason) : null,
      confidence,
      delta: i > 0 && isNum(confidence) && isNum(prev) ? confidence - prev : null,
      skipped: normalizeSkipped(h),
      decision: i > 0 ? normalizeDecision(h, h?.action, controllerMode) : null,
      stop: i === count - 1 ? stopDecision(h, controllerMode) : null,
      kept: isNum(bestPass) && bestPass === (isNum(h?.iteration) ? h.iteration : i + 1),
    });
  }
  return rows;
}

/** Why the loop stopped, in one line. `rows` come from buildPasses. */
export function stopReason({ converged, threshold, rows }) {
  const target = isNum(threshold) ? threshold.toFixed(2) : DEFAULT_THRESHOLD.toFixed(2);
  if (!rows || !rows.length) return null;
  if (converged) return `Stopped: confidence reached the target of ${target}.`;
  const skipped = rows.flatMap((r) => r.skipped);
  if (skipped.some((s) => /budget|time/i.test(`${s.reason || ''}`))) {
    return 'Stopped: the time budget ran out before the remaining remedies could finish, so the best pass so far is kept.';
  }
  if (rows.length >= 5) return 'Stopped: every remedy has been tried once, so the best pass is kept.';
  return 'Stopped: no remedy was left that could still raise confidence, so the best pass is kept.';
}

/** Final summary line for a finished run. */
export function loopSummary({ converged, bestPass, value, threshold }) {
  const target = (isNum(threshold) ? threshold : DEFAULT_THRESHOLD).toFixed(2);
  if (!isNum(bestPass)) return null;
  return converged
    ? `Reached target in pass ${bestPass}`
    : `Kept pass ${bestPass}, confidence ${isNum(value) ? value.toFixed(2) : '—'} (target ${target})`;
}

export const signedDelta = (d) => (isNum(d) ? `${d >= 0 ? '+' : '−'}${Math.abs(d).toFixed(2)}` : '');
