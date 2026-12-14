import React, { useState, useRef, useEffect } from 'react';
import { Microscope, Zap, Scale, Loader2, Play } from 'lucide-react';
import { Link } from 'react-router-dom';
import { queryLegalCases, getQueryStatus, getQuery } from '../lib/apiClient';
import Skeleton from '../components/ui/Skeleton';
import { formatConfidence, formatSeconds, pct } from '../components/results/format';

const SAMPLE =
  'Can a company that never signed the arbitration agreement be joined to the arbitration because it belongs to the same corporate group as the signatory?';

const POLL_MS = 1500;
const TOP_N = 5;

const MODES = [
  { key: 'fast', label: 'Fast', sub: 'Retrieval and weighting only, debate off', icon: Zap, options: { enable_debate: false }, color: 'var(--secondary)' },
  { key: 'full', label: 'Full', sub: 'All agents including the for-and-against debate', icon: Scale, options: { enable_debate: true }, color: 'var(--primary)' },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const confidenceOf = (res) => {
  const v = res?.confidence?.value ?? res?.agent_trace?.scheduler?.details?.final_confidence;
  return typeof v === 'number' ? v : null;
};

const ExperimentMode = () => {
  const [queryText, setQueryText] = useState('');
  const [runs, setRuns] = useState({ fast: null, full: null }); // { state, result, error, wallMs }
  const [running, setRunning] = useState(false);
  const cancelled = useRef(false);

  useEffect(() => () => { cancelled.current = true; }, []);

  const setRun = (key, patch) => setRuns((r) => ({ ...r, [key]: { ...(r[key] || {}), ...patch } }));

  const runOne = async (mode) => {
    const started = Date.now();
    setRun(mode.key, { state: 'running', result: null, error: null, wallMs: null });
    try {
      const submitted = await queryLegalCases({ query: queryText.trim(), options: mode.options });
      let status = submitted.status;
      while (status !== 'complete' && status !== 'failed') {
        if (cancelled.current) return false;
        await sleep(POLL_MS);
        status = (await getQueryStatus(submitted.query_id)).status;
      }
      if (status === 'failed') throw new Error('The pipeline reported a failure for this run.');
      const result = await getQuery(submitted.query_id);
      setRun(mode.key, { state: 'done', result, wallMs: Date.now() - started });
      return true;
    } catch (e) {
      setRun(mode.key, { state: 'error', error: e.message || 'Run failed' });
      return false;
    }
  };

  const start = async () => {
    if (queryText.trim().length < 5 || running) return;
    setRunning(true);
    setRuns({ fast: null, full: null });
    // Sequential on purpose: both modes share one local LLM, so parallel runs would distort the timings.
    for (const mode of MODES) {
      const ok = await runOne(mode);
      if (!ok && cancelled.current) break;
    }
    setRunning(false);
  };

  const topIds = (key) => (runs[key]?.result?.results || []).slice(0, TOP_N).map((r) => r.case_id);
  const bothDone = runs.fast?.state === 'done' && runs.full?.state === 'done';
  const overlap = bothDone ? topIds('fast').filter((id) => topIds('full').includes(id)).length : null;
  const sameOrder = bothDone ? topIds('fast').every((id, i) => id === topIds('full')[i]) : null;
  const procMs = (key) => runs[key]?.result?.processing_time_ms;

  const renderColumn = (mode) => {
    const run = runs[mode.key];
    const Icon = mode.icon;
    const other = topIds(mode.key === 'fast' ? 'full' : 'fast');
    return (
      <div key={mode.key} className="insight-card" style={{ flex: '1 1 320px', backgroundColor: 'var(--surface-container)', display: 'flex', flexDirection: 'column', gap: '1rem', minWidth: 0 }}>
        <div>
          <h3 className="newsreader" style={{ fontSize: '1.5rem', color: mode.color, display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Icon size={20} /> {mode.label} mode
          </h3>
          <div style={{ fontSize: '0.75rem', color: 'var(--on-surface-variant)' }}>{mode.sub}</div>
        </div>

        {!run && <div style={{ fontSize: '0.875rem', color: 'var(--on-surface-variant)' }}>{running ? 'Waiting for the other mode to finish…' : 'Not run yet.'}</div>}
        {run?.state === 'running' && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.875rem', color: 'var(--secondary)' }}>
              <Loader2 size={16} className="exp-spin" /> Running…
            </div>
            <Skeleton rows={3} height={36} label={`Running ${mode.label} mode`} />
          </>
        )}
        {run?.state === 'error' && (
          <div role="alert" style={{ color: 'var(--error)', fontSize: '0.875rem', display: 'flex', flexDirection: 'column', gap: '0.5rem', alignItems: 'flex-start' }}>
            {run.error}
            <button type="button" className="btn-secondary" style={{ margin: 0, padding: '0.4rem 1rem', fontSize: '0.8rem' }} disabled={running}
              onClick={async () => { setRunning(true); await runOne(mode); setRunning(false); }}>Retry {mode.label} run</button>
          </div>
        )}

        {run?.state === 'done' && (
          <>
            <div style={{ display: 'flex', gap: '2rem' }}>
              <div>
                <div style={{ fontSize: '0.65rem', color: 'var(--tertiary)' }}>PIPELINE TIME</div>
                <div style={{ fontSize: '1.5rem', fontFamily: 'monospace', fontWeight: 700 }}>
                  {formatSeconds(typeof procMs(mode.key) === 'number' ? procMs(mode.key) : run.wallMs)}
                </div>
              </div>
              <div>
                <div style={{ fontSize: '0.65rem', color: 'var(--tertiary)' }}>CONFIDENCE</div>
                <div style={{ fontSize: '1.5rem', fontFamily: 'monospace', fontWeight: 700 }}>
                  {formatConfidence(confidenceOf(run.result))}
                </div>
              </div>
            </div>
            <ol style={{ margin: 0, paddingLeft: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
              {(run.result.results || []).slice(0, TOP_N).map((r) => {
                const shared = bothDone && other.includes(r.case_id);
                return (
                  <li key={r.case_id} style={{ fontSize: '0.85rem' }}>
                    <span style={{ color: shared ? 'var(--on-surface)' : 'var(--secondary)' }}>{r.title}</span>
                    <span style={{ color: 'var(--on-surface-variant)', fontSize: '0.75rem' }}> · {r.year} · {pct(r.final_score, 1)}</span>
                    {bothDone && !shared && <span className="chip" style={{ marginLeft: '6px', fontSize: '0.6rem', whiteSpace: 'nowrap' }}>only here</span>}
                  </li>
                );
              })}
            </ol>
            {run.result.query_id && <Link to={`/results/${run.result.query_id}`} style={{ fontSize: '0.8rem', color: 'var(--primary)' }}>Open the full results</Link>}
          </>
        )}
      </div>
    );
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem', height: '100%', paddingBottom: '3rem' }}>
      <div style={{ borderBottom: '1px solid var(--outline-variant-ghost)', paddingBottom: '1.5rem' }}>
        <h2 className="newsreader" style={{ fontSize: '2rem', display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '0.5rem' }}>
          <Microscope size={24} style={{ color: 'var(--tertiary)' }} /> Compare Modes
        </h2>
        <p className="body-md">
          Run the same question through the fast pipeline (no debate) and the full pipeline, then compare time and the top {TOP_N} precedents. This shows what the debate stage costs and what it changes.
        </p>
      </div>

      <div className="insight-card" style={{ backgroundColor: 'var(--surface-container)', display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
        <textarea
          className="docket-input"
          id="experiment-query" name="experiment-query"
          rows={3}
          placeholder="Type a legal question…"
          value={queryText}
          onChange={(e) => setQueryText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); start(); } }}
          disabled={running}
          style={{ width: '100%', resize: 'vertical' }}
        />
        <div style={{ display: 'flex', gap: '1rem', alignItems: 'center', flexWrap: 'wrap' }}>
          <button className="btn-primary" style={{ marginTop: 0, display: 'flex', alignItems: 'center', gap: '8px' }} onClick={start} disabled={running || queryText.trim().length < 5}>
            {running ? <Loader2 size={16} className="exp-spin" /> : <Play size={16} />} {running ? 'Running both modes…' : 'Run both modes'}
          </button>
          <button type="button" className="icon-btn" onClick={() => setQueryText(SAMPLE)} disabled={running}>Use a sample question</button>
          <span style={{ fontSize: '0.75rem', color: 'var(--on-surface-variant)' }}>The modes run one after the other because they share one local model. Total time depends on machine load; allow about a minute.</span>
        </div>
      </div>

      {bothDone && (
        <div className="insight-card" style={{ backgroundColor: 'var(--surface-container-low)', borderLeft: '3px solid var(--secondary)', fontSize: '0.9rem', lineHeight: 1.7 }}>
          <strong>Result.</strong>{' '}
          {overlap} of the top {TOP_N} precedents are the same in both modes{sameOrder ? ', in the same order' : overlap === TOP_N ? ', but in a different order' : ''}.{' '}
          {typeof procMs('fast') === 'number' && typeof procMs('full') === 'number' && procMs('fast') > 0
            ? `The fast run took ${formatSeconds(procMs('fast'))} and the full run ${formatSeconds(procMs('full'))} (${(procMs('full') / procMs('fast')).toFixed(1)}× longer).`
            : ''}
        </div>
      )}

      <div className="stack-phone" style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap' }}>{MODES.map(renderColumn)}</div>

      <style>{`@keyframes exp-spin { to { transform: rotate(360deg); } } .exp-spin { animation: exp-spin 1s linear infinite; }`}</style>
    </div>
  );
};

export default ExperimentMode;
