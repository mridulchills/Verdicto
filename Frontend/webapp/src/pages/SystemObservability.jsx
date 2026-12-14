import React, { useState, useEffect } from 'react';
import { Server, Activity, Terminal, BrainCircuit, RefreshCw, BarChart2, ShieldAlert, CheckCircle2, XCircle, AlertTriangle } from 'lucide-react';
import { getHealthStatus, getSystemStats } from '../lib/apiClient';
import StateCard from '../components/results/StateCard';
import Skeleton from '../components/ui/Skeleton';
import LegalTerm from '../components/results/LegalTerm';

const SystemObservability = () => {
  const [activeTab, setActiveTab] = useState('health');
  const [health, setHealth] = useState(null);
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = async () => {
    try {
      const [h, s] = await Promise.allSettled([getHealthStatus(), getSystemStats()]);
      if (h.status === 'fulfilled') setHealth(h.value);
      if (s.status === 'fulfilled') setStats(s.value);
      if (h.status === 'rejected' && s.status === 'rejected') {
        setError('Cannot reach the Verdicto API. Check that the backend is running.');
      }
    } catch (e) {
      setError(e.message);
    }
    setLoading(false);
  };
  const fetchData = () => {
    setLoading(true);
    setError(null);
    return load();
  };

  // Initial load: loading starts true; state is only set after the requests settle.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { load(); }, []);

  // Normalise any service value into { label, tone } where tone is ok | warn | bad | unknown.
  const toneOf = (val) => {
    if (!val || val === 'unknown') return 'unknown';
    if (val.startsWith('error') || val === 'not_available' || val === 'not_configured' || val === 'not_loaded' || val === 'unreachable') return 'bad';
    if (val === 'model not loaded') return 'warn';
    return 'ok';
  };
  const TONE_COLOR = { ok: '#4ade80', warn: 'var(--secondary)', bad: 'var(--error)', unknown: 'var(--on-surface-variant)' };
  const statusIcon = (val) => {
    const t = toneOf(val);
    if (t === 'ok') return <CheckCircle2 size={16} style={{ color: TONE_COLOR.ok }} />;
    if (t === 'bad') return <XCircle size={16} style={{ color: TONE_COLOR.bad }} />;
    return <AlertTriangle size={16} style={{ color: TONE_COLOR[t] }} />;
  };
  const statusColor = (val) => TONE_COLOR[toneOf(val)];

  // LLM card state comes from the live Ollama probe in /health (health.llm); absent on older backends.
  const llm = health?.llm;
  const llmModel = llm?.model || stats?.llm_model || null;
  const llmValue = !llm ? 'unknown' : !llm.reachable ? 'unreachable' : llm.loaded ? 'ready' : 'model not loaded';

  const runs = stats?.runs;
  const fmtSec = (ms) => (typeof ms === 'number' ? `${(ms / 1000).toFixed(1)} s` : '—');
  const years = stats?.years_covered || [];
  const faissCount = stats?.faiss_index_size;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem', height: '100%', paddingBottom: '3rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: '1rem', borderBottom: '1px solid var(--outline-variant-ghost)', paddingBottom: '1.5rem' }}>
        <div>
          <h2 className="newsreader" style={{ fontSize: '2rem', display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '0.5rem' }}>
            <Server size={24} style={{ color: 'var(--primary)' }}/> System Observability
          </h2>
          <p className="body-md">Live system health, infrastructure metrics, and pipeline statistics.</p>
        </div>
        <div style={{ display: 'flex', gap: '1rem' }}>
          <button className="icon-btn" onClick={fetchData} disabled={loading}>
            <RefreshCw size={16} className={loading ? 'spin-slow' : ''}/> {loading ? 'Refreshing...' : 'Refresh'}
          </button>
        </div>
      </div>

      {error && !health && !stats ? (
        <StateCard kind="error" title="System status is unavailable" message={error} onRetry={fetchData} />
      ) : loading && !health && !stats ? (
        <Skeleton rows={4} height={96} label="Loading system status" />
      ) : (<>
      {error && (
        <div role="alert" style={{ padding: '1rem', backgroundColor: 'rgba(255,180,171,0.1)', border: '1px solid var(--error)', borderRadius: '4px', color: 'var(--error)', fontSize: '0.875rem' }}>
          {error}
        </div>
      )}

      <div role="tablist" className="scroll-x" style={{ display: 'flex', gap: '1rem' }}>
        {['health', 'stats', 'agents'].map((tab) => (
          <button key={tab} type="button" role="tab" aria-selected={activeTab === tab}
            className={`nav-link ${activeTab === tab ? 'active' : ''}`}
            style={{ flex: 1, justifyContent: 'center', border: 'none', background: activeTab === tab ? 'var(--surface-container-high)' : 'transparent', color: activeTab === tab ? 'var(--primary)' : 'var(--on-surface-variant)' }}
            onClick={() => setActiveTab(tab)}
          >
            {tab === 'health' && <><Activity size={18}/> Service Health</>}
            {tab === 'stats' && <><BarChart2 size={18}/> Data Stats</>}
            {tab === 'agents' && <><BrainCircuit size={18}/> Pipeline Info</>}
          </button>
        ))}
      </div>

      <div style={{ flex: 1, display: 'flex', gap: '2rem' }}>
        {activeTab === 'health' && (
          <div className="rg" style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '1rem', width: '100%', alignContent: 'start' }}>
            {[
              { name: 'PostgreSQL Database', key: 'database', desc: 'Stores case metadata, query history, and full-text search indexes.' },
              { name: 'FAISS Vector Index', key: 'faiss', desc: `In-memory index for semantic similarity search${typeof faissCount === 'number' ? ` across ${faissCount.toLocaleString()} case embeddings` : ''}.` },
              { name: 'Redis Cache', key: 'redis', desc: 'Optional cache; health-checked only. Analyses run in-process in the API.' },
              { name: 'Language Model', key: 'llm', value: llmValue, desc: `Ollama${llmModel ? ` · ${llmModel}` : ''} (runs locally, no external API calls)` }
            ].map((svc) => {
              const val = svc.value || health?.[svc.key] || 'unknown';
              return (
                <div key={svc.key} className="insight-card" style={{ backgroundColor: 'var(--surface-container)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '1rem' }}>
                    {statusIcon(val)}
                    <h4 style={{ fontSize: '1rem', color: 'var(--on-surface)', fontWeight: 600 }}>{svc.name}</h4>
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '0.75rem', fontSize: '0.875rem' }}>
                    <span style={{ color: 'var(--on-surface-variant)' }}>Status</span>
                    <span style={{ color: statusColor(val), fontFamily: 'monospace', fontWeight: 600, textTransform: 'uppercase' }}>{val.replace(/_/g, ' ')}</span>
                  </div>
                  <p style={{ fontSize: '0.75rem', color: 'var(--on-surface-variant)', lineHeight: 1.5, marginTop: '0.5rem' }}>{svc.desc}</p>
                </div>
              );
            })}

            {/* Overall status banner */}
            <div className="insight-card" style={{ gridColumn: '1 / -1', backgroundColor: health?.status === 'healthy' ? 'rgba(74, 222, 128, 0.05)' : 'rgba(255, 180, 171, 0.05)', border: `1px solid ${health?.status === 'healthy' ? 'rgba(74, 222, 128, 0.3)' : 'rgba(255, 180, 171, 0.3)'}`, display: 'flex', alignItems: 'center', gap: '1rem', padding: '1.5rem' }}>
              {health?.status === 'healthy'
                ? <CheckCircle2 size={24} style={{ color: '#4ade80' }} />
                : <AlertTriangle size={24} style={{ color: 'var(--error)' }} />
              }
              <div>
                <div style={{ fontWeight: 700, fontSize: '1.125rem', color: health?.status === 'healthy' ? '#4ade80' : 'var(--error)' }}>
                  System Status: {health?.status?.toUpperCase() || 'UNKNOWN'}
                </div>
                <div style={{ fontSize: '0.875rem', color: 'var(--on-surface-variant)' }}>
                  {health?.status === 'healthy' ? 'All core services are operational.' : 'One or more services are degraded. Check individual statuses above.'}
                </div>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'stats' && (
          <div className="rg" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '1.5rem', width: '100%', alignContent: 'start' }}>
            <div className="insight-card" style={{ backgroundColor: 'var(--surface-container)', textAlign: 'center', padding: '2rem' }}>
              <div style={{ fontSize: '3rem', fontFamily: 'monospace', fontWeight: 700, color: 'var(--primary)' }}>{stats?.total_cases ?? '—'}</div>
              <div style={{ fontSize: '0.75rem', color: 'var(--on-surface-variant)', fontWeight: 700, letterSpacing: '0.05em', marginTop: '0.5rem' }}>INDEXED CASES</div>
            </div>
            <div className="insight-card" style={{ backgroundColor: 'var(--surface-container)', textAlign: 'center', padding: '2rem' }}>
              <div style={{ fontSize: '3rem', fontFamily: 'monospace', fontWeight: 700, color: 'var(--secondary)' }}>{stats?.faiss_index_size ?? '—'}</div>
              <div style={{ fontSize: '0.75rem', color: 'var(--on-surface-variant)', fontWeight: 700, letterSpacing: '0.05em', marginTop: '0.5rem' }}>FAISS VECTORS</div>
            </div>
            <div className="insight-card" style={{ backgroundColor: 'var(--surface-container)', textAlign: 'center', padding: '2rem' }}>
              <div style={{ fontSize: '3rem', fontFamily: 'monospace', fontWeight: 700, color: 'var(--tertiary)' }}>{stats?.total_queries ?? '—'}</div>
              <div style={{ fontSize: '0.75rem', color: 'var(--on-surface-variant)', fontWeight: 700, letterSpacing: '0.05em', marginTop: '0.5rem' }}>QUERIES RUN</div>
            </div>

            <div className="insight-card" style={{ backgroundColor: 'var(--surface-container)', padding: '1.5rem', gridColumn: '1 / -1' }}>
              <div style={{ fontSize: '0.75rem', color: 'var(--on-surface-variant)', fontWeight: 700, letterSpacing: '0.05em', marginBottom: '1rem' }}>YEARS COVERED IN INDEX</div>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                {(stats?.years_covered || []).length > 0 ? stats.years_covered.map(y => (
                  <span key={y} className="chip" style={{ backgroundColor: 'rgba(190, 198, 224, 0.1)', color: 'var(--primary)', border: '1px solid rgba(190, 198, 224, 0.3)' }}>{y}</span>
                )) : <span style={{ color: 'var(--on-surface-variant)', fontSize: '0.875rem' }}>No years indexed yet. Run the ingestion pipeline.</span>}
              </div>
            </div>

            <div className="insight-card" style={{ backgroundColor: 'var(--surface-container)', padding: '1.5rem', gridColumn: '1 / -1' }}>
              <div style={{ fontSize: '0.75rem', color: 'var(--on-surface-variant)', fontWeight: 700, letterSpacing: '0.05em', marginBottom: '1rem' }}>CORPUS</div>
              <div className="rg" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '1rem' }}>
                {[
                  ['Cases', typeof stats?.total_cases === 'number' ? stats.total_cases.toLocaleString() : '—'],
                  ['Citation edges (in corpus)', typeof stats?.citation_edges === 'number' ? stats.citation_edges.toLocaleString() : 'Not available yet'],
                  ['Years', years.length ? `${Math.min(...years)}–${Math.max(...years)}` : '—'],
                ].map(([k, v]) => (
                  <div key={k}>
                    <div style={{ fontSize: '0.65rem', color: 'var(--tertiary)' }}>{k.toUpperCase()}</div>
                    <div style={{ fontSize: '1.25rem', fontFamily: 'monospace' }}>{v}</div>
                  </div>
                ))}
              </div>
            </div>

            <div className="insight-card" style={{ backgroundColor: 'var(--surface-container)', padding: '1.5rem', gridColumn: '1 / -1' }}>
              <div style={{ fontSize: '0.75rem', color: 'var(--on-surface-variant)', fontWeight: 700, letterSpacing: '0.05em', marginBottom: '1rem' }}>RUN STATISTICS</div>
              {runs ? (
                <div className="rg" style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: '1rem' }}>
                  {[
                    ['Total runs', runs.total ?? '—'],
                    ['Median time', fmtSec(runs.median_ms)],
                    ['p90 time', fmtSec(runs.p90_ms)],
                    ['Converged', typeof runs.converged_rate === 'number' ? `${Math.round(runs.converged_rate * 100)}%` : '—'],
                    ['Failed', runs.failed ?? '—'],
                  ].map(([k, v]) => (
                    <div key={k}>
                      <div style={{ fontSize: '0.65rem', color: 'var(--tertiary)' }}>{k.toUpperCase()}</div>
                      <div style={{ fontSize: '1.25rem', fontFamily: 'monospace' }}>{v}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <span style={{ color: 'var(--on-surface-variant)', fontSize: '0.875rem' }}>Run statistics not available yet.</span>
              )}
            </div>

            <div className="insight-card" style={{ backgroundColor: 'var(--surface-container)', padding: '1.5rem', gridColumn: '1 / -1' }}>
              <div style={{ fontSize: '0.75rem', color: 'var(--on-surface-variant)', fontWeight: 700, letterSpacing: '0.05em', marginBottom: '0.5rem' }}>EMBEDDING DIMENSION</div>
              <div style={{ fontSize: '1.5rem', fontFamily: 'monospace', color: 'var(--on-surface)' }}>{stats?.embedding_dimension ?? '—'} <span style={{ fontSize: '0.875rem', color: 'var(--on-surface-variant)' }}>dimensions (Sentence Transformer: all-MiniLM-L6-v2)</span></div>
            </div>
          </div>
        )}

        {activeTab === 'agents' && (
          <div className="rg" style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '1rem', width: '100%', alignContent: 'start' }}>
            {[
              { name: 'Query Planner', kind: 'LLM', desc: 'The local language model extracts legal issues, domain and reformulated search queries from the question.', color: 'var(--agent-planner)' },
              { name: 'Retriever', kind: 'Search', desc: 'Not a language model. FAISS vector search and PostgreSQL full-text search, merged by Reciprocal Rank Fusion.', color: 'var(--agent-retriever)' },
              { name: 'Precedent Weighter', kind: 'Formula', desc: 'Not a language model. A fixed formula over citation count, bench size, recency, domain match and retrieval similarity.', color: 'var(--agent-weighting)' },
              { name: 'Debate Agent', kind: 'LLM', desc: 'The language model argues for and against each top precedent as an advocate and an opponent; a synthesis step re-ranks them.', color: 'var(--agent-debate)' },
              { name: 'Evaluator', kind: 'Deterministic', desc: 'Not a language model. Computes confidence from retrieval agreement, issue coverage, ranking decisiveness and debate consensus.', color: 'var(--agent-evaluator)' },
              { name: 'Controller', kind: 'LLM + rule fallback', desc: 'When confidence is below the target, the language model picks the one agent to re-run and says why. If it fails or times out, a fixed rule decides instead.', color: 'var(--agent-scheduler)' },
              { name: 'Scheduler', kind: 'Deterministic', desc: 'Not a language model. Runs the pipeline, enforces the time budget, and keeps the best pass.', color: 'var(--agent-scheduler)' },
            ].map((agent, i) => (
              <div key={i} className="insight-card" style={{ backgroundColor: 'var(--surface-container)', borderLeft: `3px solid ${agent.color}` }}>
                <h4 style={{ fontSize: '1rem', color: agent.color, marginBottom: '0.75rem', fontWeight: 600, display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: '0.5rem', flexWrap: 'wrap' }}>{agent.name}<span style={{ fontSize: '0.62rem', fontWeight: 700, letterSpacing: '0.04em', textTransform: 'uppercase', padding: '1px 7px', borderRadius: '999px', border: '1px solid currentColor' }}>{agent.kind}</span></h4>
                <p style={{ fontSize: '0.8rem', color: 'var(--on-surface-variant)', lineHeight: 1.6 }}>{agent.desc}</p>
              </div>
            ))}
          </div>
        )}
      </div>
      </>)}
      <style>{`
        @keyframes spin-slow { 100% { transform: rotate(360deg); } }
        .spin-slow { animation: spin-slow 1s linear infinite; }
      `}</style>
    </div>
  );
};

export default SystemObservability;
