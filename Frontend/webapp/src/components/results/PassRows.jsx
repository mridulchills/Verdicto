import React from 'react';
import { clamp01, isNum } from './format';
import { loopActionLabel, signedDelta } from './loop';

/** One plain-words line: who chose, what, why, and what the rule would have done. */
export const DecisionLine = ({ d }) => (
  <div className="pass-decision">
    <span className={`decision-badge ${d.by}`}>{d.badge}</span>
    <span>
      {d.by === 'llm' ? 'AI controller chose' : 'Rule chose'}: {d.chose}
      {d.reason ? (d.by === 'llm' ? ` — “${d.reason}”` : ` — ${d.reason}`) : ''}
      {d.ruleWould ? ` (rule would have: ${d.ruleWould})` : ''}
    </span>
  </div>
);
import './results.css';

const fmt = (v) => (isNum(v) ? v.toFixed(2) : '—');

/**
 * The confidence loop, one row per pass: action, plain-words reason, confidence with delta,
 * a bar with the threshold line, the kept pass marked, and any remedy that was skipped.
 */
const PassRows = ({ rows, threshold }) => (
  <ol className="pass-rows">
    {rows.map((r) => {
      const reached = isNum(r.confidence) && isNum(threshold) && r.confidence >= threshold;
      const tone = r.kept ? (reached ? 'good' : 'warn') : 'muted';
      return (
        <li key={r.n} className={`pass-row${r.kept ? ' kept' : ''}`}>
          <div className="pass-head">
            <span className="pass-n">Pass {r.n}</span>
            <span className="pass-action">{loopActionLabel(r.action)}</span>
            {r.kept && <span className="pass-kept">★ kept</span>}
            <span className="pass-conf">
              {fmt(r.confidence)}
              {isNum(r.delta) && <span className={`pass-delta ${r.delta >= 0 ? 'up' : 'down'}`}>{signedDelta(r.delta)}</span>}
            </span>
          </div>
          {r.reason && r.decision?.by !== 'llm' && <div className="pass-reason">{r.action === 'initial' ? r.reason : `because ${r.reason}`}</div>}
          <div className="bar-track" title={isNum(threshold) ? `Target ${fmt(threshold)}` : undefined}>
            <div className={`bar-fill ${tone}`} style={{ width: `${clamp01(r.confidence) * 100}%` }} />
            {isNum(threshold) && <div className="bar-threshold" style={{ left: `${clamp01(threshold) * 100}%` }} />}
          </div>
          {r.decision && <DecisionLine d={r.decision} />}
          {r.skipped.map((s, i) => (
            <div key={i} className="pass-skipped">Skipped {s.label}{s.reason ? `: ${s.reason}` : ''}</div>
          ))}
          {r.stop && <DecisionLine d={r.stop} />}
        </li>
      );
    })}
  </ol>
);

export default PassRows;
