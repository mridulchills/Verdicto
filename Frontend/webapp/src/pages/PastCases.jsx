import React, { useState, useEffect, useMemo } from 'react';
import { Search, FolderArchive, ArrowRight, RefreshCw, Network, ArrowDownWideNarrow, ArrowUpNarrowWide } from 'lucide-react';
import { listQueries } from '../lib/apiClient';
import { questionLabel } from '../lib/questionDisplay';
import { useNavigate } from 'react-router-dom';
import { formatConfidence, formatSeconds, formatWhen } from '../components/results/format';
import StateCard from '../components/results/StateCard';
import Skeleton from '../components/ui/Skeleton';
import { describeFilters, recallFilters, yearFilters } from '../lib/filters';

const DAY_MS = 24 * 60 * 60 * 1000;
const isRecorded = iso => !!iso && Date.now() - new Date(iso).getTime() > DAY_MS;
const isNum = v => typeof v === 'number' && Number.isFinite(v);

const formatDate = (isoStr) => formatWhen(isoStr) || '—';

const chipStyle = (rgb, color) => ({
  backgroundColor: `rgba(${rgb}, 0.1)`, color, border: `1px solid rgba(${rgb}, 0.2)`, whiteSpace: 'nowrap',
});

function StatusChip({ status }) {
  if (status === 'complete') return <span className="chip" style={chipStyle('74, 222, 128', '#4ade80')}>Complete</span>;
  if (status === 'failed') return <span className="chip" style={chipStyle('255, 180, 171', 'var(--error)')}>Failed</span>;
  if (status === 'processing') return <span className="chip" style={chipStyle('233, 195, 73', 'var(--secondary)')}>Still processing</span>;
  return <span className="chip" style={chipStyle('190, 198, 224', 'var(--on-surface-variant)')}>{status}</span>;
}

function ModeChip({ debateEnabled }) {
  if (debateEnabled === true) return <span className="chip" style={chipStyle('190, 198, 224', 'var(--on-surface-variant)')}>Full · with debate</span>;
  if (debateEnabled === false) return <span className="chip" style={chipStyle('190, 198, 224', 'var(--on-surface-variant)')}>Fast · no debate</span>;
  return null; // unknown for older runs: say nothing rather than guess
}

const PastCases = () => {
  const navigate = useNavigate();
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [newestFirst, setNewestFirst] = useState(true);
  const [cases, setCases] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [total, setTotal] = useState(0);

  const fetchCases = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await listQueries({ limit: 200 });
      setCases(data.queries || []);
      setTotal(data.total || 0);
    } catch (e) {
      setError(e.message);
      setCases([]);
    }
    setLoading(false);
  };

  useEffect(() => {
    let cancelled = false;
    listQueries({ limit: 200 })
      .then(data => { if (!cancelled) { setCases(data.queries || []); setTotal(data.total || 0); } })
      .catch(e => { if (!cancelled) setError(e.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const filtered = useMemo(() => {
    const needle = searchQuery.trim().toLowerCase();
    const rows = cases.filter(cs => {
      if (statusFilter !== 'all' && cs.status !== statusFilter) return false;
      if (!needle) return true;
      return (cs.query_text || '').toLowerCase().includes(needle)
        || (cs.top_result_title || '').toLowerCase().includes(needle);
    });
    const time = cs => new Date(cs.created_at || 0).getTime();
    rows.sort((a, b) => (newestFirst ? time(b) - time(a) : time(a) - time(b)));
    return rows;
  }, [cases, searchQuery, statusFilter, newestFirst]);

  const open = (cs) => {
    if (cs.status !== 'complete') return;
    navigate(`/results/${cs.query_id}`);
  };

  const th = { padding: '1.25rem 1.5rem', borderBottom: '1px solid var(--outline-variant-ghost)' };
  const td = { padding: '1.25rem 1.5rem', verticalAlign: 'top' };
  const selectStyle = { padding: '0.5rem 0.75rem', backgroundColor: 'var(--surface-container-lowest)', color: 'var(--on-surface)', border: '1px solid var(--outline-variant-ghost)', borderRadius: '4px' };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '2rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap', gap: '1rem' }}>
        <div>
          <h2 className="newsreader" style={{ fontSize: '2rem', display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '0.5rem' }}>
            <FolderArchive size={24} style={{ color: 'var(--primary)' }}/> Past Queries
          </h2>
          <p className="body-md">
            Search and review earlier multi-agent analysis runs.{' '}
            {total > 0 && <span style={{ color: 'var(--secondary)' }}>
              {filtered.length === cases.length ? `${total} runs.` : `${filtered.length} of ${total} runs.`}
            </span>}
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
          <div style={{ position: 'relative', width: '300px', maxWidth: '100%' }}>
            <Search size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--on-surface-variant)' }} />
            <input
              className="docket-input"
              id="past-search" name="past-search" placeholder="Search query or precedent..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              style={{ paddingLeft: '2.5rem', backgroundColor: 'var(--surface-container-lowest)', border: '1px solid var(--outline-variant-ghost)', borderRadius: '4px' }}
            />
          </div>
          <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} id="status-filter" name="status-filter" aria-label="Filter by status" style={selectStyle}>
            <option value="all">All statuses</option>
            <option value="complete">Complete</option>
            <option value="processing">Processing</option>
            <option value="failed">Failed</option>
          </select>
          <button type="button" className="icon-btn" style={{ padding: '0.5rem 1rem' }} onClick={() => setNewestFirst(v => !v)} title="Toggle date order">
            {newestFirst ? <ArrowDownWideNarrow size={16} /> : <ArrowUpNarrowWide size={16} />} {newestFirst ? 'Newest first' : 'Oldest first'}
          </button>
          <button className="icon-btn" style={{ padding: '0.5rem 1rem' }} onClick={fetchCases} disabled={loading}>
            <RefreshCw size={16} className={loading ? 'spin-slow' : ''}/> Refresh
          </button>
        </div>
      </div>

      <div className="insight-card" style={{ backgroundColor: 'var(--surface-container)', padding: '0', overflow: 'hidden' }}>
        {loading ? (
          <div style={{ padding: '1.25rem' }}><Skeleton rows={5} height={56} label="Loading query history" /></div>
        ) : error ? (
          <StateCard kind="error" title="Could not load past queries" message={`The API said: “${error}”.`} onRetry={fetchCases} />
        ) : filtered.length === 0 ? (
          <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '300px', flexDirection: 'column', gap: '1rem', color: 'var(--on-surface-variant)' }}>
            <FolderArchive size={40} style={{ opacity: 0.4 }}/>
            <p style={{ textAlign: 'center', padding: '0 1rem' }}>No past queries found. {searchQuery || statusFilter !== 'all' ? 'Try a different search or filter.' : 'Submit a query from the New Case page to see results here.'}</p>
            {searchQuery || statusFilter !== 'all'
              ? <button type="button" className="btn-secondary" style={{ margin: 0 }} onClick={() => { setSearchQuery(''); setStatusFilter('all'); }}>Clear search and filters</button>
              : <button type="button" className="btn-primary" style={{ margin: 0 }} onClick={() => navigate('/')}>Start a New Case</button>}
          </div>
        ) : (
          <table className="pc-table" style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
            <thead style={{ backgroundColor: 'var(--surface-container-low)', color: 'var(--on-surface-variant)', fontSize: '0.75rem', fontWeight: 700, letterSpacing: '0.05em' }}>
              <tr>
                <th style={th}>QUERY</th>
                <th style={th}>TOP PRECEDENT</th>
                <th style={th}>DATE</th>
                <th style={th}>STATUS</th>
                <th style={th}>TIME</th>
                <th style={th}></th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((cs) => {
                const done = cs.status === 'complete';
                const recorded = isRecorded(cs.created_at);
                return (
                  <tr key={cs.query_id}
                    tabIndex={done ? 0 : undefined}
                    onKeyDown={e => { if (done && e.key === 'Enter' && e.target === e.currentTarget) open(cs); }}
                    style={{ borderBottom: '1px solid var(--outline-variant-ghost)', transition: 'background 0.2s', cursor: done ? 'pointer' : 'default', opacity: done ? 1 : 0.85 }}
                    onMouseEnter={e => { if (done) e.currentTarget.style.backgroundColor = 'var(--surface-container-high)'; }}
                    onMouseLeave={e => e.currentTarget.style.backgroundColor = 'transparent'}
                    onClick={() => open(cs)}
                  >
                    <td data-label="Query" style={{ ...td, maxWidth: '380px' }}>
                      <div style={{ fontWeight: 600, color: 'var(--on-surface)', marginBottom: '6px', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }} title={questionLabel(cs.query_text)}>{questionLabel(cs.query_text)}</div>
                      <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap', alignItems: 'center' }}>
                        <span style={{ fontSize: '0.75rem', color: 'var(--tertiary)' }}>#{cs.query_id.slice(0, 8)}</span>
                        {recorded && <span className="chip" style={chipStyle('233, 195, 73', 'var(--secondary)')}>Recorded run</span>}
                        <ModeChip debateEnabled={cs.debate_enabled} />
                        {describeFilters(yearFilters(recallFilters(cs.query_id))) && <span className="chip filter-chip">{describeFilters(yearFilters(recallFilters(cs.query_id)))}</span>}
                      </div>
                    </td>
                    <td data-label="Top precedent" style={{ ...td, maxWidth: '260px', minWidth: '13rem', fontSize: '0.85rem' }}>
                      {cs.top_result_title
                        ? <>
                            <div style={{ color: 'var(--on-surface)', display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }} title={cs.top_result_title}>{cs.top_result_title}</div>
                            <div style={{ fontSize: '0.7rem', color: 'var(--on-surface-variant)', marginTop: '4px' }}>
                              {isNum(cs.confidence) && <>Confidence <strong style={{ color: 'var(--primary)' }}>{formatConfidence(cs.confidence)}</strong></>}
                              {isNum(cs.confidence) && isNum(cs.result_count) && ' · '}
                              {isNum(cs.result_count) && `${cs.result_count} results`}
                            </div>
                          </>
                        : <span style={{ color: 'var(--on-surface-variant)' }}>
                            {isNum(cs.confidence) ? <>Confidence <strong style={{ color: 'var(--primary)' }}>{formatConfidence(cs.confidence)}</strong></> : '—'}
                          </span>}
                    </td>
                    <td data-label="Date" style={{ ...td, minWidth: '7.5rem', color: 'var(--on-surface-variant)', fontSize: '0.875rem' }}>{formatDate(cs.created_at)}</td>
                    <td data-label="Status" style={td}>
                      <StatusChip status={cs.status} />
                      {cs.status === 'processing' && <div style={{ fontSize: '0.7rem', color: 'var(--on-surface-variant)', marginTop: '4px' }}>Not finished — no results yet</div>}
                      {cs.status === 'failed' && <div style={{ fontSize: '0.7rem', color: 'var(--on-surface-variant)', marginTop: '4px' }}>No results stored</div>}
                    </td>
                    <td data-label="Time" style={{ ...td, fontFamily: 'monospace', color: 'var(--primary)', whiteSpace: 'nowrap' }}>
                      {formatSeconds(cs.processing_time_ms) || '—'}
                    </td>
                    <td className="pc-actions" style={{ ...td, textAlign: 'right' }}>
                      <div style={{ display: 'flex', gap: '0.25rem', justifyContent: 'flex-end' }}>
                      {done && cs.debate_enabled !== false && (
                        <button className="icon-btn" style={{ border: 'none' }} title="Open debate" aria-label="Open debate"
                          onClick={e => { e.stopPropagation(); navigate(`/debate/${cs.query_id}`); }}>
                          <Network size={18} />
                        </button>
                      )}
                      {done && <button className="icon-btn" style={{ border: 'none' }} title="Open results" aria-label="Open results"><ArrowRight size={18} /></button>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      <style>{`
        @keyframes spin-slow { 100% { transform: rotate(360deg); } }
        .spin-slow { animation: spin-slow 1s linear infinite; }
      `}</style>
    </div>
  );
};

export default PastCases;
