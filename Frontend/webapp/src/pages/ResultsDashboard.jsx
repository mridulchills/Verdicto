import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { FileSearch, BarChart, Network, Gavel, Cpu, Loader2, ClipboardCopy } from 'lucide-react';
import { getQuery, getQueryStatus, listQueries } from '../lib/apiClient';
import ResultBanner from '../components/results/ResultBanner';
import ConfidencePanel from '../components/results/ConfidencePanel';
import ScoreBreakdown from '../components/results/ScoreBreakdown';
import PrecedentCard from '../components/results/PrecedentCard';
import CaseModal from '../components/results/CaseModal';
import CitationGraph from '../components/results/CitationGraph';
import StateCard from '../components/results/StateCard';
import LegalTerm from '../components/results/LegalTerm';
import { loadCitations } from '../components/results/caseCache';
import { buildTitleMap, debateEnabled, debatedIds, formatSeconds, isNum, normalizeConfidence, replaceCaseIds } from '../components/results/format';
import '../components/results/results.css';
import QuestionHeader from '../components/QuestionHeader';
import ExportButton from '../components/ExportButton';
import Skeleton from '../components/ui/Skeleton';
import { useToast } from '../components/ui/Toast';
import { caseListText, citationLine, copyText } from '../lib/clipboard';
import { describeFilters, recallFilters, rememberFilters, yearFilters } from '../lib/filters';

const PREFETCH_CITATIONS = 10;

// The API answers 404 for an unknown id, and 500 for an id that is not even a UUID.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isMissingRun = (error) => error?.code === 'QUERY_NOT_FOUND' || /not found/i.test(error?.message || '');

/** One loaded run. Remounted (key = query id) when the id changes, so state never leaks between runs. */
const ResultsView = ({ id, live, queryTextHint, seedResult, filtersHint }) => {
  const { notify } = useToast();
  const [reloadTick, setReloadTick] = useState(0);
  const [data, setData] = useState(() => (UUID_RE.test(id) ? { status: 'loading' } : { status: 'error', error: { code: 'QUERY_NOT_FOUND' } }));
  const [tab, setTab] = useState('summary');
  const [modalStack, setModalStack] = useState([]);
  const [citeState, setCiteState] = useState({ status: 'loading', byId: {} });

  useEffect(() => {
    if (!UUID_RE.test(id)) return undefined;
    let alive = true;
    Promise.all([
      seedResult?.results?.length ? Promise.resolve(seedResult) : getQuery(id),
      getQueryStatus(id).catch(() => null),
      listQueries({ limit: 100 }).catch(() => null),
    ])
      .then(([result, run, list]) => {
        if (!alive) return;
        rememberFilters(id, yearFilters(result?.filters));
        const record = list?.queries?.find((q) => q.query_id === id) || null;
        setData({ status: 'ready', result, run, record });
      })
      .catch((error) => { if (alive) setData({ status: 'error', error }); });
    return () => { alive = false; };
  }, [id, seedResult, reloadTick]);
  const retry = () => { setData({ status: 'loading' }); setReloadTick((n) => n + 1); };

  const result = data.result;
  const results = useMemo(() => (Array.isArray(result?.results) ? result.results : []), [result]);

  // Prefetch citation links for the top results: powers the cited-by counts and the graph tab.
  useEffect(() => {
    if (!results.length) return undefined;
    let alive = true;
    const top = results.slice(0, PREFETCH_CITATIONS);
    Promise.all(top.map((r) => loadCitations(r.case_id))).then((all) => {
      if (!alive) return;
      const byId = {};
      top.forEach((r, i) => { if (all[i]) byId[r.case_id] = all[i]; });
      setCiteState({ status: Object.keys(byId).length ? 'ready' : 'unavailable', byId });
    });
    return () => { alive = false; };
  }, [results]);

  const trace = result?.agent_trace || data.run?.agent_trace || null;
  const titleMap = useMemo(() => buildTitleMap(results, trace), [results, trace]);
  const confidence = useMemo(() => normalizeConfidence(result, data.run, { agent_trace: trace }), [result, data.run, trace]);
  const debated = useMemo(() => new Set(debatedIds(trace)), [trace]);
  const debateOn = debateEnabled(trace);

  const openCase = useCallback((caseId) => setModalStack((s) => (s[s.length - 1] === caseId ? s : [...s, caseId])), []);
  const backCase = useCallback(() => setModalStack((s) => s.slice(0, -1)), []);
  const closeCase = useCallback(() => setModalStack([]), []);

  if (data.status === 'loading') {
    return <div className="results-page" aria-busy="true"><Skeleton rows={2} height={64} label="Loading result" /><Skeleton rows={4} height={110} label="Loading precedents" /></div>;
  }
  if (data.status === 'error') {
    return (
      <StateCard
        kind="error"
        title={isMissingRun(data.error) ? 'No such analysis' : 'Could not load this result'}
        message={isMissingRun(data.error)
          ? 'No recorded run has this ID. It may have been mistyped, or the link belongs to another installation.'
          : `The run could not be read. The API said: “${data.error?.message || 'unknown error'}”.`}
        onRetry={isMissingRun(data.error) ? undefined : retry}
        actions={[{ to: '/past-cases', label: 'Open Past Cases' }, { to: '/', label: 'New Case', primary: true }]}
      />
    );
  }

  if (result?.status && result.status !== 'complete') {
    const failed = result.status === 'failed';
    return (
      <StateCard
        kind={failed ? 'error' : 'loading'}
        title={failed ? 'This analysis failed' : 'This analysis is still running'}
        message={failed ? 'The pipeline did not finish this run, so there are no results to show.' : 'Results appear here once the six agents finish. Reload in a few seconds.'}
        actions={[{ to: '/past-cases', label: 'Open Past Cases' }, { to: '/', label: 'New Case', primary: true }]}
      />
    );
  }

  const record = data.record;
  const when = record?.completed_at || record?.created_at || data.run?.completed_at || data.run?.created_at || null;
  const processingMs = isNum(result?.processing_time_ms) ? result.processing_time_ms : record?.processing_time_ms;
  const queryText = queryTextHint || record?.query_text || '';
  const top = results[0] || null;
  const sched = trace?.scheduler?.details || {};
  const rationale = debateOn !== false ? replaceCaseIds(trace?.debate?.details?.consensus_rationale, titleMap) : '';
  const pick = results.findIndex((r) => r.debate_pick === true);
  const preferred = pick >= 0 ? { isTop: pick === 0, title: results[pick].title } : null;
  const hasGraph = citeState.status !== 'unavailable';
  const apiFilters = yearFilters(result?.filters) || yearFilters(filtersHint) || yearFilters(recallFilters(id));
  const filtersText = describeFilters(apiFilters);
  const outsideYears = apiFilters && (apiFilters.year_from || apiFilters.year_to)
    ? results.filter((r) => isNum(r.year) && ((apiFilters.year_from && r.year < apiFilters.year_from) || (apiFilters.year_to && r.year > apiFilters.year_to))).length
    : 0;
  const copyList = async () => {
    const ok = await copyText(caseListText(results, { question: queryText, filters: filtersText }));
    notify(ok ? `Copied ${results.length} cases to the clipboard` : 'Could not copy. Select the text manually instead.', ok ? 'ok' : 'error');
  };
  const copyCitation = async (r) => {
    const ok = await copyText(citationLine(r));
    notify(ok ? 'Citation copied' : 'Could not copy the citation', ok ? 'ok' : 'error');
  };

  const citeInfoFor = (r) => {
    const c = citeState.byId[r.case_id];
    return c ? { citedBy: c.cited_by.length, cites: c.cites.length } : null;
  };

  const tokenUsage = sched.token_usage;
  const planner = trace?.query_planner?.details;

  return (
    <div className="results-page">
      <ResultBanner live={live} when={when} processingMs={processingMs} count={results.length} />

      {/* Header: question, run facts, and a slot for header actions (e.g. Export). */}
      <div className="results-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1.5rem' }}>
        <div style={{ minWidth: 0 }}>
          <span className="results-label">Your question</span>
          <QuestionHeader queryText={queryText} />
          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
            <span className="chip">{results.length} precedents</span>
            {planner?.legal_domain && <span className="chip" style={{ textTransform: 'capitalize' }}>{planner.legal_domain}</span>}
            {filtersText && <span className="chip filter-chip" title="Search filters chosen for this run">Filters · {filtersText}</span>}
            {debateOn === false && <span className="chip" title="The for-and-against debate stage was skipped for this run">Fast run · no debate</span>}
          </div>
        </div>
        <div className="results-header-actions" style={{ display: 'flex', gap: '0.75rem', flex: '0 0 auto' }}>
          {debateOn !== false && debated.size > 0 && (
            <Link to={`/debate/${id}`} className="icon-btn" style={{ textDecoration: 'none' }}>
              <Gavel size={16} /> View debate
            </Link>
          )}
          {results.length > 0 && (
            <button type="button" className="icon-btn" onClick={copyList} title="Copy the ranked cases (title, year, citation, reasoning) as plain text">
              <ClipboardCopy size={16} /> Copy case list
            </button>
          )}
          <ExportButton result={result} queryText={queryText} />
        </div>
      </div>

      {results.length === 0 ? (
        <StateCard
          kind="empty"
          title="No precedents were returned"
          message="This run finished without any matching cases. Try rephrasing the question with more legal detail."
          actions={[{ to: '/', label: 'New Case', primary: true }]}
        />
      ) : (
        <div className="results-body">
          {/* Left: ranked precedents */}
          <div className="results-left">
            <h3 className="newsreader" style={{ fontSize: '1.4rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <FileSearch size={20} style={{ color: 'var(--primary)' }} /> Ranked{' '}
              <LegalTerm term="Precedents" definition="A previous court decision used to decide a new case. Guides future rulings." />
            </h3>
            {outsideYears > 0 && (
              <p className="body-md" role="note" style={{ margin: 0, padding: '0.6rem 0.8rem', borderLeft: '3px solid var(--secondary)', background: 'var(--surface-container)', borderRadius: '4px' }}>
                {outsideYears} of {results.length} results fall outside the year filter ({filtersText}).
              </p>
            )}
            {preferred && !preferred.isTop && (
              <p className="body-md" style={{ margin: 0, color: 'var(--on-surface-variant)' }}>
                The debate preferred <strong style={{ color: 'var(--on-surface)' }}>{preferred.title || 'another case'}</strong>; the list stays ordered by score.
              </p>
            )}
            {results.map((r, i) => (
              <PrecedentCard
                key={r.case_id}
                result={r}
                rank={i + 1}
                isTop={i === 0}
                debated={debated.has(r.case_id)}
                debateRank={isNum(r.debate_rank) ? r.debate_rank : null}
                debatePick={r.debate_pick === true}
                citeInfo={citeInfoFor(r)}
                onOpen={openCase}
                onCopyCitation={copyCitation}
              />
            ))}
          </div>

          {/* Right: summary / graph */}
          <div className="results-right">
            <div style={{ display: 'flex', gap: '0.75rem' }}>
              <button type="button" className={`tab-btn ${tab === 'summary' ? 'active' : ''}`} onClick={() => setTab('summary')}>
                <BarChart size={18} /> Summary
              </button>
              {hasGraph && (
                <button type="button" className={`tab-btn ${tab === 'graph' ? 'active' : ''}`} onClick={() => setTab('graph')}>
                  <Network size={18} /> Citation graph
                  {citeState.status === 'loading' && <Loader2 size={14} className="results-spinner" />}
                </button>
              )}
            </div>

            {tab === 'summary' && (
              <>
                <div className="hero-section" style={{ margin: 0, padding: '2rem', display: 'block', overflow: 'visible' }}>
                  <div className="hero-content" style={{ maxWidth: 'none', paddingRight: confidence?.converged ? '5.5rem' : 0 }}>
                    <div style={{ fontSize: '0.72rem', color: 'var(--primary-fixed-dim, var(--primary))', letterSpacing: '0.1em', marginBottom: '0.5rem' }}>OUTCOME OF TOP-RANKED PRECEDENT</div>
                    <h2 className="newsreader" style={{ fontSize: '2.2rem', color: 'var(--on-background)', marginBottom: '0.75rem' }}>
                      {top?.disposal_nature || 'Outcome not recorded'}
                    </h2>
                    <p className="body-md" style={{ lineHeight: 1.7 }}>
                      In{' '}
                      <button type="button" className="link-btn" style={{ fontStyle: 'italic' }} onClick={() => openCase(top.case_id)}>{top?.title}</button>
                      {top?.year ? ` (${top.year})` : ''}. This is what the court decided in the closest precedent, not a prediction for your case.
                    </p>
                    {rationale && (
                      <div style={{ marginTop: '1rem', padding: '0.9rem 1rem', background: 'var(--surface-container-lowest)', borderLeft: '3px solid var(--agent-debate)', borderRadius: '0.25rem' }}>
                        <span className="results-label" style={{ color: 'var(--agent-debate)' }}>Debate synthesis</span>
                        <p style={{ fontSize: '0.875rem', lineHeight: 1.65, color: 'var(--on-surface)', marginTop: '0.25rem' }}>{rationale}</p>
                      </div>
                    )}
                  </div>
                  {confidence?.converged && (
                    <div className="verdicto-seal" style={{ right: '1.25rem', top: '1.25rem' }}>
                      <div className="verdicto-seal-tooltip">
                        <strong>Converged</strong><br />
                        Confidence {confidence.value.toFixed(2)} reached the {confidence.threshold} threshold{confidence.passes ? ` after ${confidence.passes} ${confidence.passes === 1 ? 'pass' : 'passes'}` : ''}.
                      </div>
                    </div>
                  )}
                </div>

                <ConfidencePanel confidence={confidence} />

                <div className="results-card">
                  <h4 className="newsreader"><Gavel size={18} style={{ color: 'var(--secondary)' }} /> Why the top result ranked first</h4>
                  <span className="results-muted">{top?.title}</span>
                  <ScoreBreakdown result={top} />
                </div>

                <div className="results-card">
                  <h4 className="newsreader"><Cpu size={18} style={{ color: 'var(--tertiary)' }} /> How this answer was produced</h4>
                  <ul style={{ margin: 0, paddingLeft: '1.1rem', display: 'flex', flexDirection: 'column', gap: '0.4rem', fontSize: '0.85rem', color: 'var(--on-surface)', lineHeight: 1.55 }}>
                    {planner?.legal_domain && <li>The planner read the question as <strong style={{ textTransform: 'capitalize' }}>{planner.legal_domain}</strong> law{isNum(planner.issues_count) ? ` with ${planner.issues_count} legal ${planner.issues_count === 1 ? 'issue' : 'issues'}` : ''}.</li>}
                    {isNum(sched.iterations) && <li>The scheduler ran {sched.iterations} {sched.iterations === 1 ? 'pass' : 'passes'} over the pipeline{sched.converged ? ' and stopped once confidence reached the threshold' : ' and kept the pass with the highest confidence'}.</li>}
                    {debateOn === false
                      ? <li>The for-and-against debate was skipped for this run.</li>
                      : (debated.size > 0 && <li>The debate agents argued for and against the top {debated.size} cases and wrote a consensus ranking.</li>)}
                    {isNum(tokenUsage?.total_calls) && <li>{tokenUsage.total_calls} language-model {tokenUsage.total_calls === 1 ? 'call' : 'calls'} on the local model{isNum(tokenUsage.total_completion_tokens) ? `, ${tokenUsage.total_completion_tokens.toLocaleString()} tokens generated` : ''}.</li>}
                    {formatSeconds(processingMs) && <li>Total pipeline time {formatSeconds(processingMs)}.</li>}
                  </ul>
                </div>
              </>
            )}

            {tab === 'graph' && hasGraph && (
              citeState.status === 'loading'
                ? <StateCard kind="loading" title="Loading citation links…" />
                : <CitationGraph results={results} citations={citeState.byId} onOpenCase={openCase} />
            )}
          </div>
        </div>
      )}

      {modalStack.length > 0 && (
        <CaseModal stack={modalStack} results={results} titleMap={titleMap} onOpenCase={openCase} onBack={backCase} onClose={closeCase} />
      )}
    </div>
  );
};

/**
 * Results page.
 *  - /results/:queryId  deep link to one run.
 *  - /results           state from Progress / History is honoured; otherwise the latest completed run.
 * A run is labelled "Live" only when this session just finished it (navigation state from Progress).
 */
const ResultsDashboard = () => {
  const { queryId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const stateResult = location.state?.queryResult || null;
  const directId = queryId || stateResult?.query_id || location.state?.queryId || null;
  const [latest, setLatest] = useState(null); // { key, id } once the latest run is resolved for this location
  const [retryTick, setRetryTick] = useState(0);

  // /results with nothing to open: find the latest completed run.
  useEffect(() => {
    if (directId) return undefined;
    let alive = true;
    listQueries({ limit: 50 })
      .then((d) => {
        if (!alive) return;
        const run = (d.queries || []).find((q) => q.status === 'complete');
        setLatest({ key: location.key, id: run?.query_id || null });
        if (run) navigate(`/results/${run.query_id}`, { replace: true });
      })
      .catch((error) => { if (alive) setLatest({ key: location.key, id: null, error }); });
    return () => { alive = false; };
  }, [directId, location.key, navigate, retryTick]);

  // Legacy navigation (/results + state): give the run a shareable URL, keep the state.
  useEffect(() => {
    if (!queryId && directId) navigate(`/results/${directId}`, { replace: true, state: location.state });
  }, [queryId, directId, navigate, location.state]);

  if (!directId) {
    const resolved = latest && latest.key === location.key ? latest : null;
    if (!resolved || resolved.id) {
      return <Skeleton rows={4} height={96} label="Loading the latest result" />;
    }
    return (
      <StateCard
        kind={resolved.error ? 'error' : 'empty'}
        title={resolved.error ? 'Could not reach the Verdicto API' : 'No analyses yet'}
        message={resolved.error ? resolved.error.message : 'Run a legal question through the six agents and its ranked precedents will appear here.'}
        onRetry={resolved.error ? () => setLatest(null) || setRetryTick((n) => n + 1) : undefined}
        actions={[{ to: '/', label: 'Start a New Case', primary: true }, { to: '/past-cases', label: 'Open Past Cases' }]}
      />
    );
  }

  const live = !!stateResult && stateResult.query_id === directId;
  return (
    <ResultsView
      key={directId}
      id={directId}
      live={live}
      queryTextHint={location.state?.queryText || ''}
      seedResult={live ? stateResult : null}
      filtersHint={location.state?.filters && Object.keys(location.state.filters).length ? location.state.filters : null}
    />
  );
};

export default ResultsDashboard;
