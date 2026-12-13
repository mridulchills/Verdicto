import React from 'react';
import { Gauge } from 'lucide-react';
import { SIGNAL_LABELS, actionLabel, clamp01, isNum, plainReason } from './format';

const fmt = (v) => (isNum(v) ? v.toFixed(2) : '—');

const Track = ({ value, threshold, tone }) => (
  <div className="bar-track">
    <div className={`bar-fill ${tone || ''}`} style={{ width: `${clamp01(value) * 100}%` }} />
    {isNum(threshold) && <div className="bar-threshold" style={{ left: `${clamp01(threshold) * 100}%` }} title={`Convergence threshold ${threshold}`} />}
  </div>
);

/**
 * The pipeline's self-computed confidence for the returned (best) pass:
 * value vs threshold, per-signal bars, passes taken, converged or "best of N kept".
 */
const ConfidencePanel = ({ confidence }) => {
  if (!confidence) {
    return (
      <div className="results-card">
        <h4 className="newsreader"><Gauge size={18} style={{ color: 'var(--primary)' }} /> Confidence</h4>
        <p className="results-muted">Confidence was not recorded for this run.</p>
      </div>
    );
  }
  const { value, threshold, converged, passes, bestPass, signals, trajectory, history } = confidence;
  const reached = value >= threshold;
  const status = converged
    ? 'Converged'
    : passes > 1
      ? `Best of ${passes} passes kept`
      : 'Single pass · below threshold';
  const statusColor = converged ? '#4ade80' : 'var(--secondary)';

  return (
    <div className="results-card">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', flexWrap: 'wrap' }}>
        <h4 className="newsreader"><Gauge size={18} style={{ color: 'var(--primary)' }} /> Confidence</h4>
        <span className="chip" style={{ color: statusColor, border: `1px solid ${statusColor}`, background: 'transparent' }}>{status}</span>
      </div>

      <div>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.75rem', marginBottom: '0.6rem' }}>
          <span className="playfair" style={{ fontSize: '3rem', fontWeight: 700, lineHeight: 1, color: reached ? '#4ade80' : 'var(--on-surface)' }}>{fmt(value)}</span>
          <span className="results-muted">
            threshold {fmt(threshold)} · {reached ? 'reached' : `${fmt(threshold - value)} short`}
          </span>
        </div>
        <Track value={value} threshold={threshold} tone={reached ? 'good' : 'warn'} />
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
        <span className="results-label">What the confidence is made of</span>
        {SIGNAL_LABELS.map(({ key, label, hint }) => {
          const v = signals?.[key];
          const known = isNum(v);
          return (
            <div key={key} title={hint}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', marginBottom: '4px' }}>
                <span style={{ color: 'var(--on-surface-variant)' }}>{label}</span>
                <span style={{ fontFamily: 'monospace', color: known ? 'var(--on-surface)' : 'var(--on-surface-variant)' }}>{known ? fmt(v) : 'not available'}</span>
              </div>
              <Track value={known ? v : 0} tone={known ? '' : 'muted'} />
            </div>
          );
        })}
      </div>

      {trajectory.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          <span className="results-label">{passes} {passes === 1 ? 'pass' : 'passes'} taken</span>
          {trajectory.map((v, i) => {
            const entry = history[i];
            const isBest = bestPass === i + 1;
            return (
              <div key={i} title={plainReason(entry?.reason)} style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', fontSize: '0.78rem' }}>
                <span style={{ width: '9.5rem', flex: '0 0 auto', color: isBest ? 'var(--on-surface)' : 'var(--on-surface-variant)' }}>
                  {i + 1}. {actionLabel(entry?.action)}
                </span>
                <div style={{ flex: 1 }}><Track value={v} threshold={threshold} tone={isBest ? (reached ? 'good' : 'warn') : 'muted'} /></div>
                <span style={{ width: '3rem', textAlign: 'right', fontFamily: 'monospace', color: isBest ? 'var(--secondary)' : 'var(--on-surface-variant)' }}>{fmt(v)}</span>
                <span style={{ width: '3.2rem', fontSize: '0.7rem', color: 'var(--secondary)' }}>{isBest ? '★ kept' : ''}</span>
              </div>
            );
          })}
        </div>
      )}

      <p className="results-muted" style={{ borderTop: '1px solid var(--outline-variant-ghost)', paddingTop: '0.75rem' }}>
        Computed by the pipeline from its own agreement signals, not from labelled outcomes. The results above come from the pass marked kept.
      </p>
    </div>
  );
};

export default ConfidencePanel;
