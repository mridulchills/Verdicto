import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { HardDrive, Activity, Briefcase, Cpu, Clock, Info } from 'lucide-react';
import { getSystemStats, listQueries } from '../lib/apiClient';
import { questionLabel } from '../lib/questionDisplay';
import { formatSeconds, formatWhen } from '../components/results/format';
import StateCard from '../components/results/StateCard';

const Stat = ({ icon, label, value, color }) => (
  <div className="insight-card" style={{ flex: '1 1 220px', minWidth: 0, backgroundColor: 'var(--surface-container-low)', padding: '1.5rem', display: 'flex', alignItems: 'center', gap: '1rem' }}>
    <div style={{ padding: '0.75rem', backgroundColor: 'var(--primary-container)', borderRadius: '8px' }}>{icon}</div>
    <div>
      <div style={{ fontSize: '2rem', fontFamily: 'monospace', fontWeight: 700, color: color || 'var(--on-surface)' }}>{value}</div>
      <div style={{ fontSize: '0.75rem', color: 'var(--on-surface-variant)' }}>{label}</div>
    </div>
  </div>
);

const Profile = () => {
  const [stats, setStats] = useState(null);
  const [recent, setRecent] = useState(null);
  const [error, setError] = useState(false);

  const [tick, setTick] = useState(0);
  useEffect(() => {
    let alive = true;
    getSystemStats().then((v) => { if (alive) { setStats(v); setError(false); } }).catch(() => { if (alive) setError(true); });
    listQueries({ limit: 5 }).then((d) => { if (alive) setRecent(d?.queries || []); }).catch(() => { if (alive) setRecent([]); });
    return () => { alive = false; };
  }, [tick]);

  const runs = stats?.runs;
  const n = (v) => (typeof v === 'number' ? v.toLocaleString() : '—');
  const lastRun = runs?.last_run_at || recent?.[0]?.created_at;
  const model = stats?.llm_model;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem', height: '100%', paddingBottom: '3rem' }}>
      <div style={{ borderBottom: '1px solid var(--outline-variant-ghost)', paddingBottom: '1.5rem' }}>
        <h2 className="newsreader" style={{ fontSize: '2rem', display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '0.5rem' }}>
          <HardDrive size={24} style={{ color: 'var(--primary)' }} /> Local Workspace
        </h2>
        <p className="body-md">This installation runs entirely on your machine: local database, local search index and a local language model.</p>
      </div>

      <div className="insight-card" style={{ backgroundColor: 'var(--surface-container)', display: 'flex', gap: '0.75rem', alignItems: 'flex-start', padding: '1rem 1.25rem' }}>
        <Info size={18} style={{ color: 'var(--tertiary)', flexShrink: 0, marginTop: '2px' }} />
        <div style={{ fontSize: '0.875rem', color: 'var(--on-surface-variant)', lineHeight: 1.6 }}>
          User accounts, sign-in and team sharing are not built yet. There is a single shared workspace, and every run on this machine is recorded in it.
        </div>
      </div>

      {error && (
        <StateCard kind="error" title="Usage numbers are unavailable" message="The Verdicto API did not answer, so the counts below are blank." onRetry={() => { setError(false); setTick((n) => n + 1); }} />
      )}

      <div className="stack-phone" style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap' }}>
        <Stat icon={<Activity size={24} style={{ color: 'var(--primary)' }} />} label="RUNS RECORDED" value={n(runs?.total ?? stats?.total_queries)} color="var(--secondary)" />
        <Stat icon={<Briefcase size={24} style={{ color: 'var(--tertiary)' }} />} label="CASES IN CORPUS" value={n(stats?.total_cases)} />
        <Stat icon={<Clock size={24} style={{ color: 'var(--primary)' }} />} label="LAST RUN" value={formatWhen(lastRun)?.split(',')[0] || '—'} />
      </div>

      <div className="stack-phone" style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap' }}>
        <div className="insight-card" style={{ flex: '1 1 300px', minWidth: 0, backgroundColor: 'var(--surface-container)' }}>
          <h4 style={{ fontSize: '0.75rem', color: 'var(--on-surface-variant)', fontWeight: 700, letterSpacing: '0.05em', marginBottom: '1rem' }}>RECENT RUNS</h4>
          {recent === null ? (
            <span style={{ fontSize: '0.875rem', color: 'var(--on-surface-variant)' }}>Loading…</span>
          ) : recent.length === 0 ? (
            <span style={{ fontSize: '0.875rem', color: 'var(--on-surface-variant)' }}>No runs yet. Start one from New Case.</span>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              {recent.map((q) => (
                <div key={q.query_id} style={{ borderBottom: '1px solid var(--outline-variant-ghost)', paddingBottom: '0.75rem' }}>
                  {q.status === 'complete'
                    ? <Link to={`/results/${q.query_id}`} style={{ fontSize: '0.875rem', color: 'var(--on-surface)', textDecoration: 'none' }}>{questionLabel(q.query_text).slice(0, 110)}{questionLabel(q.query_text).length > 110 ? '…' : ''}</Link>
                    : <div style={{ fontSize: '0.875rem' }}>{questionLabel(q.query_text).slice(0, 110)}{questionLabel(q.query_text).length > 110 ? '…' : ''}</div>}
                  <div style={{ fontSize: '0.7rem', color: 'var(--on-surface-variant)', marginTop: '2px' }}>
                    {formatWhen(q.created_at) || ''}
                    {formatSeconds(q.processing_time_ms) ? ` · ${formatSeconds(q.processing_time_ms)}` : ''}
                    {q.status && q.status !== 'complete' ? ` · ${q.status}` : ''}
                  </div>
                </div>
              ))}
              <Link to="/past-cases" style={{ fontSize: '0.8rem', color: 'var(--primary)' }}>View all in Past Cases</Link>
            </div>
          )}
        </div>

        <div className="insight-card" style={{ flex: '1 1 300px', minWidth: 0, backgroundColor: 'var(--surface-container)' }}>
          <h4 style={{ fontSize: '0.75rem', color: 'var(--on-surface-variant)', fontWeight: 700, letterSpacing: '0.05em', marginBottom: '1rem' }}>THIS INSTALLATION</h4>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            <div>
              <div style={{ fontSize: '0.65rem', color: 'var(--tertiary)' }}>LANGUAGE MODEL</div>
              <div style={{ fontSize: '0.875rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Cpu size={14} /> {model ? `Ollama · ${model} (local)` : 'Not reported by this backend version'}
              </div>
            </div>
            <div>
              <div style={{ fontSize: '0.65rem', color: 'var(--tertiary)' }}>JURISDICTION</div>
              <div style={{ fontSize: '0.875rem' }}>Supreme Court of India{stats?.years_covered?.length ? `, ${Math.min(...stats.years_covered)}–${Math.max(...stats.years_covered)}` : ''}</div>
            </div>
            <div>
              <div style={{ fontSize: '0.65rem', color: 'var(--tertiary)' }}>MEDIAN RUN TIME</div>
              <div style={{ fontSize: '0.875rem' }}>{formatSeconds(runs?.median_ms) || 'Not available yet'}</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Profile;
