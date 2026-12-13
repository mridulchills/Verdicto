import React from 'react';
import { COMPONENT_LABELS, clamp01, isNum, pct } from './format';

const Row = ({ label, hint, value, tone }) => (
  <div title={hint}>
    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', marginBottom: '4px' }}>
      <span style={{ color: 'var(--on-surface-variant)' }}>{label}</span>
      <span style={{ fontFamily: 'monospace', color: 'var(--on-surface)' }}>{pct(value)}</span>
    </div>
    <div className="bar-track"><div className={`bar-fill ${tone || ''}`} style={{ width: `${clamp01(value) * 100}%` }} /></div>
  </div>
);

/**
 * Relevance, authority and final score, plus what the authority score is made of
 * (contract C1 `score_components`). Components are hidden when the API does not send them.
 * Matched issues are hidden when the field is empty or missing.
 */
const ScoreBreakdown = ({ result, showIssues = true, compact = false }) => {
  if (!result) return null;
  const comps = result.score_components && typeof result.score_components === 'object' ? result.score_components : null;
  const rows = comps ? COMPONENT_LABELS.filter((c) => isNum(comps[c.key])) : [];
  const issues = Array.isArray(result.matched_issues) ? result.matched_issues.filter(Boolean) : [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: compact ? '0.75rem' : '1rem' }}>
      <div style={{ display: 'flex', gap: '1.25rem' }}>
        {[
          { label: 'Relevance', v: result.relevance_score, hint: 'How closely the case matches the question.' },
          { label: 'Authority', v: result.authority_score, hint: 'Weight of the court decision, built from the components below.' },
          { label: 'Final score', v: result.final_score, hint: 'Overall ranking score.', strong: true },
        ].map(({ label, v, hint, strong }) => (
          <div key={label} title={hint} style={{ flex: 1 }}>
            <div className="results-label">{label}</div>
            <div style={{ fontFamily: 'monospace', fontSize: strong ? '1.5rem' : '1.2rem', fontWeight: 700, color: strong ? 'var(--secondary)' : 'var(--on-surface)' }}>{pct(v, strong ? 1 : 0)}</div>
          </div>
        ))}
      </div>

      {rows.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
          <span className="results-label">What makes up the authority score</span>
          {rows.map((c) => <Row key={c.key} label={c.label} hint={c.hint} value={comps[c.key]} />)}
        </div>
      )}

      {showIssues && issues.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          <span className="results-label">Issues from your question this case addresses</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
            {issues.map((iss, i) => <span key={i} className="issue-chip">{iss}</span>)}
          </div>
        </div>
      )}
    </div>
  );
};

export default ScoreBreakdown;
