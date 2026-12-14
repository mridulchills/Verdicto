import React, { useState, useEffect, useRef, useMemo } from 'react';
import { Activity, Terminal, BrainCircuit, RefreshCw, Compass, Search, Combine, Scale, MessageSquare, Network, ShieldCheck, ChevronRight, Cpu, Database, Layers, Hash } from 'lucide-react';
import { useNavigate, useLocation } from 'react-router-dom';
import StateCard from '../components/results/StateCard';
import { queryLegalCases, getQueryStatus, getQuery } from '../lib/apiClient';
import { questionLabel } from '../lib/questionDisplay';
import LiveDebate from '../components/progress/LiveDebate';
import { RUN_ESTIMATE, formatConfidence, isNum, normalizeConfidence } from '../components/results/format';
import PassRows from '../components/results/PassRows';
import { buildPasses, loopSummary, stopReason } from '../components/results/loop';
import { describeFilters, recallFilters, rememberFilters, yearFilters } from '../lib/filters';

// After the last pass is shown, hold this long before opening Results on its own.
const HOLD_SECONDS = 4;
// Delay between passes when the finished loop is shown one row at a time.
const REVEAL_MS = 900;

const ProgressDashboard = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const queryResult = location?.state?.queryResult;
  const queryText = location?.state?.queryText || '';
  const submitOptions = location?.state?.options;
  const submitFilters = location?.state?.filters;
  const [retryTick, setRetryTick] = useState(0);
  
  // Restore from localStorage if navigating back without state
  const [apiResult, setApiResult] = useState(() => {
    if (queryResult) return queryResult;
    try {
      // Only a job that is still running is resumed. A finished one must never be re-submitted.
      const saved = JSON.parse(localStorage.getItem('verdicto_active_query') || 'null');
      return saved && saved.status !== 'complete' && saved.status !== 'failed' ? saved : null;
    } catch { return null; }
  });
  const [activeQueryText, setActiveQueryText] = useState(() => {
    if (queryText) return queryText;
    try { return localStorage.getItem('verdicto_active_query_text') || ''; } catch { return ''; }
  });
  const [apiError, setApiError] = useState(null);
  const clearActiveJob = () => {
    try {
      ['verdicto_active_query', 'verdicto_active_query_text', 'verdicto_active_debate'].forEach((k) => localStorage.removeItem(k));
    } catch { /* ignore */ }
  };
  // Debate on/off for this run. Known from the submit options, then confirmed by the scheduler trace.
  const [debateRequested] = useState(() => {
    if (submitOptions && typeof submitOptions.enable_debate === 'boolean') return submitOptions.enable_debate;
    try {
      const saved = localStorage.getItem('verdicto_active_debate');
      return saved == null ? null : saved === 'true';
    } catch { return null; }
  });
  const submittedRef = useRef(false);
  const [startedAt, setStartedAt] = useState(null);
  const [now, setNow] = useState(0);
  const [livePasses, setLivePasses] = useState([]);

  // Persist active query to localStorage whenever it changes
  useEffect(() => {
    if (apiResult?.query_id) {
      localStorage.setItem('verdicto_active_query', JSON.stringify(apiResult));
    }
  }, [apiResult]);
  // Follow a changed query text (adjusted during render, not in an effect).
  const [seenQueryText, setSeenQueryText] = useState(queryText);
  if (queryText !== seenQueryText) {
    setSeenQueryText(queryText);
    if (queryText) setActiveQueryText(queryText);
  }
  useEffect(() => {
    if (queryText) localStorage.setItem('verdicto_active_query_text', queryText);
  }, [queryText]);

  const shownFilters = yearFilters(apiResult?.filters) || yearFilters(submitFilters) || yearFilters(recallFilters(apiResult?.query_id));
  const filtersText = describeFilters(shownFilters);

  // On completion show a short "opening results" moment, then redirect (button skips the wait).
  const goToResults = React.useCallback(async () => {
    if (!apiResult?.query_id) return;
    let finalResult = apiResult;
    try { finalResult = await getQuery(apiResult.query_id); } catch { /* fall back to the status payload */ }
    clearActiveJob();
    navigate(`/results/${apiResult.query_id}`, { state: { queryResult: finalResult, queryText: activeQueryText, filters: shownFilters } });
  }, [apiResult, activeQueryText, navigate, shownFilters]);
  const goRef = useRef(goToResults);
  useEffect(() => { goRef.current = goToResults; }, [goToResults]);
  const [secsLeft, setSecsLeft] = useState(HOLD_SECONDS);
  const leftRef = useRef(false);

  useEffect(() => {
    // Submit only what this visit asked for (New Case passes the text in navigation state).
    if (!apiResult && queryText && activeQueryText && !submittedRef.current) {
      submittedRef.current = true; // guard against double submit (StrictMode / re-render)
      const t = Date.now();
      // eslint-disable-next-line react-hooks/set-state-in-effect -- records the start of the request this effect fires
      setStartedAt(t);
      setNow(t);
      const options = submitOptions && typeof submitOptions === 'object' ? submitOptions : {};
      const filters = submitFilters && typeof submitFilters === 'object' ? submitFilters : {};
      queryLegalCases({ query: activeQueryText, options, filters })
        .then(res => { rememberFilters(res?.query_id, filters); setApiResult(res); })
        .catch(err => { submittedRef.current = false; setApiError(err.message); });
    }
  }, [activeQueryText, apiResult, queryText, submitOptions, submitFilters, retryTick]);

  const [pickedTab, setCenterTab] = useState(null);
  const [metaPage, setMetaPage] = useState(0);
  const META_PAGE_SIZE = 8;
  const bottomRef = useRef(null);
  const logRef = useRef(null);

  // Poll backend status every 1.5 seconds
  useEffect(() => {
    if (!apiResult?.query_id || apiResult.status === 'complete' || apiResult.status === 'failed') return;
    
    const interval = setInterval(async () => {
      try {
        const statusData = await getQueryStatus(apiResult.query_id);
        
        // Merge trace updates into the component state
        setApiResult(prev => ({
          ...prev,
          status: statusData.status,
          processing_time_ms: statusData.processing_time_ms,
          created_at: statusData.created_at || prev?.created_at,
          confidence: statusData.confidence || prev?.confidence,
          agent_trace: statusData.agent_trace || prev?.agent_trace,
          debate_live: Array.isArray(statusData.debate_live) ? statusData.debate_live : (prev?.debate_live || []),
          stage_detail: statusData.stage_detail ?? null
        }));
        setApiError(null);

        if (statusData.status === 'complete' || statusData.status === 'failed') {
          clearInterval(interval);
        }
      } catch (err) {
        console.error("Polling error:", err);
        if (err?.code === 'QUERY_NOT_FOUND') {
          clearInterval(interval);
          clearActiveJob();
          setApiError('This analysis is no longer available. Start a new one from New Case Analysis.');
        }
      }
    }, 1500);
    
    return () => clearInterval(interval);
  }, [apiResult?.query_id, apiResult?.status]);

  // Determine stage dynamically from live trace
  const stage = useMemo(() => {
    const trace = apiResult?.agent_trace;
    if (!trace) return 0;
    const isDone = (key) => trace[key] && trace[key].status === 'complete';
    const isRunning = (key) => trace[key] && trace[key].status === 'in_progress';
    if (isDone('scheduler')) return 10;
    if (isDone('debate') || isRunning('evaluator')) return 9;
    if (isRunning('debate')) return 8;
    if (isDone('precedent_weighting')) return 7;
    if (isDone('retriever')) return 2;
    if (isDone('query_planner')) return 1;
    return 0;
  }, [apiResult?.agent_trace]);

  // Bring the live debate into view once the first argument arrives (once, so the user can switch back).
  // Until the user picks a tab, show the live debate as soon as the first argument arrives.
  const hasDebateLive = (apiResult?.debate_live?.length || 0) > 0;
  const centerTab = pickedTab ?? (hasDebateLive ? 'debate' : 'logs');

  const isFinished = apiResult?.status === 'complete' || apiResult?.status === 'failed';

  // Live elapsed clock (ticks once a second while the run is in flight)
  useEffect(() => {
    if (isFinished) return;
    const t0 = setTimeout(() => { setNow(Date.now()); setStartedAt(v => v ?? Date.now()); }, 0);
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => { clearTimeout(t0); clearInterval(t); };
  }, [isFinished]);

  // Debate on/off: the scheduler trace confirms what the submit options asked for.
  const traceDebate = apiResult?.agent_trace?.scheduler?.details?.debate_enabled;
  const debateOption = typeof traceDebate === 'boolean' ? traceDebate : debateRequested;
  // Remember whether debate was requested so a page reload still knows
  useEffect(() => {
    if (debateOption != null) {
      try { localStorage.setItem('verdicto_active_debate', String(debateOption)); } catch { /* ignore */ }
    }
  }, [debateOption]);

  // Collect each evaluator result as the scheduler works through passes
  const ev = apiResult?.agent_trace?.evaluator;
  if (ev?.status === 'complete' && typeof ev.details?.confidence === 'number') {
    const sig = `${ev.details.confidence}|${ev.latency_ms}`;
    if (!livePasses.some(p => p.sig === sig)) setLivePasses(prev => [...prev, { sig, confidence: ev.details.confidence }]);
  }

  // auto scroll logs
  useEffect(() => {
    // Scroll the log pane only; scrollIntoView would also scroll the whole page.
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [stage, apiResult?.agent_trace]);

  const agents = {
    PLANNER: { color: 'var(--agent-planner)', icon: Compass, name: 'Planner' },
    RETRIEVER: { color: 'var(--agent-retriever)', icon: Search, name: 'Retriever' },
    SIMILARITY: { color: 'var(--agent-similarity)', icon: Combine, name: 'Similarity Engine' },
    WEIGHTING: { color: 'var(--agent-weighting)', icon: Scale, name: 'Precedent Weighting' },
    EVALUATOR: { color: 'var(--agent-evaluator)', icon: ShieldCheck, name: 'Evaluator' },
    DEBATER: { color: 'var(--agent-debate)', icon: MessageSquare, name: 'Debate Agent' },
    SCHEDULER: { color: 'var(--agent-scheduler)', icon: Network, name: 'Scheduler' }
  };

  // Map trace keys to agent tags for the timeline
  const traceKeyToTag = {
    query_planner: 'PLANNER',
    retriever: 'RETRIEVER',
    precedent_weighting: 'WEIGHTING',
    debate: 'DEBATER',
    evaluator: 'EVALUATOR',
    scheduler: 'SCHEDULER',
  };

  const steps = [
    { tag: "PLANNER",   traceKey: "query_planner",       sIdx: 0 },
    { tag: "RETRIEVER", traceKey: "retriever",            sIdx: stage >= 5 ? 5 : 1 },
    { tag: "WEIGHTING", traceKey: "precedent_weighting",  sIdx: 7 },
    { tag: "DEBATER",   traceKey: "debate",               sIdx: 9 },
    { tag: "EVALUATOR", traceKey: "evaluator",            sIdx: 8 },
    { tag: "SCHEDULER", traceKey: "scheduler",            sIdx: 10 },
  ];
  
  // Determine current active agent from live trace (last incomplete step)
  // liveTrace is derived below — define it here first
  const liveTrace = apiResult?.agent_trace || {};

  let currentAgentTag = "PLANNER";
  const isDone = (key) => liveTrace[key]?.status === 'complete';
  const isRunning = (key) => liveTrace[key]?.status === 'in_progress';
  if (isDone('scheduler')) currentAgentTag = "SCHEDULER";
  else if (isRunning('scheduler')) currentAgentTag = "SCHEDULER";
  else if (isDone('evaluator')) currentAgentTag = "SCHEDULER";
  else if (isRunning('evaluator')) currentAgentTag = "EVALUATOR";
  else if (isDone('debate')) currentAgentTag = "EVALUATOR";
  else if (isRunning('debate')) currentAgentTag = "DEBATER";
  else if (isDone('precedent_weighting')) currentAgentTag = debateOption === false ? "EVALUATOR" : "DEBATER";
  else if (isDone('retriever')) currentAgentTag = "WEIGHTING";
  else if (isDone('query_planner')) currentAgentTag = "RETRIEVER";

  const renderLog = () => {
    const trace = apiResult?.agent_trace;

    // Always render from live trace when available
    if (trace && Object.keys(trace).length > 0) {
      // Ordered display sequence
      const displayOrder = ['query_planner', 'retriever', 'precedent_weighting', 'debate', 'evaluator', 'scheduler'];
      return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          <div className="log-block">
            <div style={{ color: 'var(--agent-planner)' }}>[INITIALIZING] Establishing pipeline...</div>
            <div>&gt; Query received: "{questionLabel(apiResult?.query_text || activeQueryText) || '...'}"</div>
          </div>
          {displayOrder.map((traceKey) => {
            const entry = trace[traceKey];
            if (!entry) return null;
            const tag = traceKeyToTag[traceKey] || traceKey.toUpperCase();
            const agent = agents[tag] || { color: 'var(--primary)', name: traceKey };
            const isInProgress = entry.status === 'in_progress';
            const latencyLabel = isInProgress ? '...' : (
              entry.latency_ms >= 1000
                ? `${(entry.latency_ms / 1000).toFixed(2)}s`
                : `${Math.round(entry.latency_ms)}ms`
            );
            return (
              <div key={traceKey} className="log-block">
                <div style={{ color: agent.color }}>
                  [{agent.name.toUpperCase()}] {isInProgress ? 'RUNNING — LLM CALLS IN PROGRESS...' : (entry.status || 'complete').toUpperCase()}
                </div>
                {isInProgress
                  ? <div style={{ color: 'var(--on-surface-variant)' }}>&gt; Processing...{typicalRunLabel ? ` (${typicalRunLabel})` : ''}</div>
                  : <div>&gt; Latency: {latencyLabel}</div>
                }
                {!isInProgress && entry.details && Object.entries(entry.details).map(([k, v], i) => {
                  if (typeof v === 'object' && v !== null && !Array.isArray(v)) return null; // skip nested objects
                  if (Array.isArray(v)) return null;
                  return <div key={i}>&gt; {k}: {String(v)}</div>;
                })}
              </div>
            );
          })}
          {apiResult?.status === 'complete' && (
            <div style={{ color: 'var(--secondary)', marginTop: '0.5rem' }}>
              &gt; Pipeline complete. Total time: {apiResult.processing_time_ms != null
                ? (apiResult.processing_time_ms >= 1000
                    ? `${(apiResult.processing_time_ms / 1000).toFixed(2)}s`
                    : `${apiResult.processing_time_ms}ms`)
                : '—'}.
            </div>
          )}
          {apiError && (
            <div style={{ color: 'var(--error)', padding: '1rem', border: '1px solid var(--error)', borderRadius: '4px' }}>
              <strong>BACKEND ERROR:</strong> {apiError}
              <div style={{ marginTop: '0.75rem' }}><button type="button" className="btn-secondary" style={{ margin: 0, padding: '0.4rem 1rem', fontSize: '0.8rem' }} onClick={() => { submittedRef.current = false; setApiError(null); setRetryTick((n) => n + 1); }}>Retry</button></div>
            </div>
          )}
          <div ref={bottomRef} />
        </div>
      );
    }

    // No trace yet — show initializing state
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
        <div className="log-block">
          <div style={{ color: 'var(--agent-planner)' }}>[INITIALIZING] Establishing pipeline...</div>
          <div>&gt; Query received, orchestrating multi-agent system.</div>
          <div>&gt; Waiting for first agent response...</div>
        </div>
        {apiError && (
          <div style={{ color: 'var(--error)', padding: '1rem', border: '1px solid var(--error)', borderRadius: '4px' }}>
            <strong>BACKEND ERROR:</strong> {apiError}
            <div style={{ marginTop: '0.5rem', fontSize: '0.75rem' }}>Check that the Verdicto API and Ollama are running, then retry.</div>
            <div style={{ marginTop: '0.75rem' }}><button type="button" className="btn-secondary" style={{ margin: 0, padding: '0.4rem 1rem', fontSize: '0.8rem' }} onClick={() => { submittedRef.current = false; setApiError(null); setRetryTick((n) => n + 1); }}>Retry</button></div>
          </div>
        )}
        <div style={{ color: agents[currentAgentTag]?.color || 'var(--primary)', marginTop: 'auto' }}>
          &gt; [EXECUTING: {currentAgentTag}]
        </div>
        <div ref={bottomRef} />
      </div>
    );
  };

  // ── Live orchestration values — every number comes from the status trace; "-" until reported ──
  const fmtClock = (ms) => {
    const t = Math.max(0, Math.floor(ms / 1000));
    return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  };
  const createdMs = apiResult?.created_at ? Date.parse(apiResult.created_at) : NaN;
  const startMs = Number.isFinite(createdMs) && createdMs <= now + 5000 ? createdMs : (startedAt ?? now);
  const elapsedMs = apiResult?.status === 'complete' && apiResult.processing_time_ms != null
    ? apiResult.processing_time_ms
    : now - startMs;
  const debateOn = typeof liveTrace.scheduler?.details?.debate_enabled === 'boolean'
    ? liveTrace.scheduler.details.debate_enabled
    : debateOption;
  // Same quoted estimates as the New Case mode picker.
  const typicalRunLabel = debateOn === false ? null : `typical full run: ${RUN_ESTIMATE.full}`;
  const estimateText = debateOn === false ? RUN_ESTIMATE.fast : (debateOn === true ? RUN_ESTIMATE.full : '-');

  // Fast runs use the fixed rule by design; Full runs use the AI controller. The trace confirms which.
  const traceController = liveTrace.scheduler?.details?.controller_mode;
  const controllerMode = traceController === 'rule' || traceController === 'llm' ? traceController : (debateOn === false ? 'rule' : 'llm');
  const finalConf = apiResult?.confidence && typeof apiResult.confidence.value === 'number' ? apiResult.confidence : null;
  const liveConf = liveTrace.evaluator?.details?.confidence;
  const confValue = finalConf ? finalConf.value : (typeof liveConf === 'number' ? liveConf : null);
  const confLabel = confValue != null ? formatConfidence(confValue) : '-';
  const confThreshold = typeof finalConf?.threshold === 'number' ? finalConf.threshold : null;
  const liveNeedsRefinement = liveTrace.evaluator?.details?.needs_refinement ?? false;
  const loopActive = liveNeedsRefinement && !isFinished;
  const loopNeedsMore = liveNeedsRefinement;
  const debateInProgress = liveTrace.debate?.status === 'in_progress';
  const debateLive = Array.isArray(apiResult?.debate_live) ? apiResult.debate_live : [];

  // Confidence loop. Live: one row per evaluator result. Once the scheduler finishes, the exact list
  // (action, reason, skipped remedies) from the API, shown one row at a time so the passes are seen.
  const loopNorm = apiResult?.status === 'complete' || liveTrace.scheduler?.status === 'complete' ? normalizeConfidence(apiResult) : null;
  const fullRows = loopNorm ? buildPasses(loopNorm) : [];
  const liveRows = buildPasses({ trajectory: livePasses.map(p => p.confidence) });
  const fullMode = fullRows.length > 0;
  const allRows = fullMode ? fullRows : liveRows;
  const [revealed, setRevealed] = useState(0);
  const shown = fullMode ? Math.min(fullRows.length, Math.max(revealed, liveRows.length)) : liveRows.length;
  const loopRows = allRows.slice(0, shown);
  const loopThreshold = isNum(loopNorm?.threshold) ? loopNorm.threshold : (confThreshold ?? 0.85);
  const loopDone = apiResult?.status === 'complete' && (!fullMode || shown >= fullRows.length);
  const loopFinal = loopDone && loopNorm ? loopSummary(loopNorm) : null;
  const loopStop = loopDone && loopNorm ? stopReason({ converged: loopNorm.converged, threshold: loopNorm.threshold, rows: fullRows }) : null;
  const passCount = loopNorm?.passes ?? (typeof liveTrace.scheduler?.details?.iterations === 'number' ? liveTrace.scheduler.details.iterations : liveRows.length);
  const bestPass = loopNorm?.bestPass ?? null;

  useEffect(() => {
    if (!fullMode || shown >= fullRows.length) return;
    const t = setTimeout(() => setRevealed(shown + 1), REVEAL_MS);
    return () => clearTimeout(t);
  }, [fullMode, shown, fullRows.length]);

  // Hold a few seconds on the finished loop, then open Results (the button skips the wait).
  useEffect(() => {
    if (!loopDone) return;
    const id = setInterval(() => setSecsLeft(v => Math.max(0, v - 1)), 1000);
    return () => clearInterval(id);
  }, [loopDone]);
  useEffect(() => {
    if (loopDone && secsLeft <= 0 && !leftRef.current) { leftRef.current = true; goRef.current(); }
  }, [loopDone, secsLeft]);


  // Planner output (real values from the trace). Lists only exist on newer backends; otherwise show counts.
  const plannerEntry = liveTrace.query_planner?.status === 'complete' ? liveTrace.query_planner.details : null;
  const plannerIssues = Array.isArray(plannerEntry?.extracted_issues) ? plannerEntry.extracted_issues : null;
  const plannerQueries = Array.isArray(plannerEntry?.reformulated_query_list) ? plannerEntry.reformulated_query_list
    : (Array.isArray(plannerEntry?.reformulated_queries) ? plannerEntry.reformulated_queries : null);

  const nextNodeStrategy = () => {
    if (apiResult?.status === 'failed') return 'The pipeline stopped with an error. Start a new analysis to try again.';
    if (!liveTrace.query_planner) return 'Waiting for pipeline to start...';
    if (!liveTrace.retriever) return 'Query planned. Dispatching retriever to scan legal corpus.';
    if (!liveTrace.precedent_weighting) return 'Retrieval complete. Applying precedent authority weighting.';
    if (debateInProgress) return `Adversarial debate in progress — the LLM is writing advocate and opposing arguments${typicalRunLabel ? ` (${typicalRunLabel})` : ''}.`;
    if (!liveTrace.debate || liveTrace.debate.status !== 'complete') return debateOn !== false ? 'Weighting complete. Routing to adversarial debate node.' : 'Weighting complete. Debate disabled — routing to evaluator.';
    if (!liveTrace.evaluator || liveTrace.evaluator.status !== 'complete') return 'Debate concluded. Running evaluator for confidence scoring.';
    if (liveNeedsRefinement) return 'Low confidence detected. Scheduler re-routing for refinement pass.';
    if (!liveTrace.scheduler || liveTrace.scheduler.status !== 'complete') return 'Evaluation passed. Finalising consensus output.';
    return 'Pipeline complete. Consensus vector matrix ready for presentation.';
  };

  // Nothing running and nothing to start: do not show an empty pipeline (and never re-run an old question).
  if (!apiResult && !queryText && !apiError) {
    return (
      <StateCard
        kind="empty"
        title="No analysis is running"
        message="Live progress of the six agents appears here while a question is being analysed."
        actions={[{ to: '/', label: 'Start a New Case', primary: true }, { to: '/results', label: 'Open the latest result' }]}
      />
    );
  }

  return (
    <div className="prog-wrap" style={{ display: 'flex', gap: '1.5rem', height: '100%' }}>
      {/* Left Panel — Execution Timeline */}
      <div className="prog-left" style={{ flex: '0 0 240px', display: 'flex', flexDirection: 'column' }}>
        <h3 className="newsreader" style={{ fontSize: '1.5rem', marginBottom: '1.5rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Activity size={20} style={{ color: 'var(--secondary)' }}/> Execution Timeline
        </h3>
        
        <div style={{ position: 'relative', borderLeft: '1px solid var(--outline-variant-ghost)', marginLeft: '1.5rem', paddingLeft: '2rem', display: 'flex', flexDirection: 'column', gap: '2rem' }}>
          {steps.map((step, i) => {
             const IconComponent = agents[step.tag].icon;
             const traceEntry = apiResult?.agent_trace?.[step.traceKey];
             const isFailed = apiResult?.status === 'failed';
             const isSkipped = step.tag === 'DEBATER' && debateOption === false && !traceEntry && (!!liveTrace.precedent_weighting || isFinished);
             const isComplete = traceEntry?.status === 'complete' || (isSkipped && isFinished);
             const isActive = !isFinished && !isSkipped && (traceEntry?.status === 'in_progress' || (!traceEntry && currentAgentTag === step.tag));
             const isPending = !isComplete && !isActive && !isSkipped;
             const realTime = traceEntry?.latency_ms != null
               ? (traceEntry.latency_ms >= 1000
                   ? `${(traceEntry.latency_ms / 1000).toFixed(1)}s`
                   : `${Math.round(traceEntry.latency_ms)}ms`)
               : null;

             let dynamicColor = agents[step.tag].color;

             return (
              <div key={i} style={{ position: 'relative', opacity: isPending ? 0.5 : 1 }}>
                <div style={{
                  position: 'absolute', left: '-44px', top: '-4px', width: '24px', height: '24px', backgroundColor: 'var(--surface)', color: isPending ? 'var(--on-surface-variant)' : dynamicColor, border: isActive ? `2px solid ${dynamicColor}` : `1px solid var(--outline-variant-ghost)`, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', boxShadow: isActive ? `0 0 10px ${dynamicColor}` : (isComplete ? `0 0 4px ${dynamicColor}40` : 'none'), zIndex: 2
                }}>
                  <IconComponent size={14} />
                </div>
                <div style={{ fontSize: '0.75rem', color: isPending ? 'var(--on-surface-variant)' : dynamicColor, fontWeight: 700, letterSpacing: '0.05em', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  {agents[step.tag].name}
                  {isComplete && realTime && <span style={{ fontSize: '0.65rem', color: 'var(--on-surface-variant)' }}>({realTime})</span>}
                </div>
                <div style={{ fontSize: '0.875rem', color: isPending ? 'var(--on-surface-variant)' : 'var(--on-surface)' }}>{isSkipped ? 'Skipped (Fast mode)' : isActive ? 'Processing...' : (isComplete ? 'Complete' : (isFailed ? 'Not reached' : 'Pending'))}</div>
              </div>
             );
          })}
        </div>
      </div>

      {/* Center Panel — Agent Activity Viewer */}
      <div className="prog-center" style={{ flex: 1, minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column', gap: '1rem', position: 'relative' }}>
        {filtersText && (
          <div style={{ zIndex: 1, position: 'relative', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', fontSize: '0.75rem', color: 'var(--on-surface-variant)' }}>
            Search filters <span className="chip filter-chip">{filtersText}</span>
          </div>
        )}
        <div role="tablist" aria-label="Run detail" className="scroll-x" style={{ display: 'flex', gap: '0.4rem', borderBottom: '1px solid var(--outline-variant-ghost)', position: 'relative', zIndex: 10 }}>
          {[{ label: 'Execution Logs', key: 'logs' }, { label: 'Live Debate', key: 'debate' }, { label: 'Metadata Vectors', key: 'vectors' }].map((tab) => {
            const isActive = centerTab === tab.key;
            return (
              <button type="button" role="tab" aria-selected={isActive} key={tab.key} onClick={() => setCenterTab(tab.key)} style={{ background: 'none', border: 'none', borderRadius: 0, whiteSpace: 'nowrap', fontFamily: 'inherit', 
                padding: '0.75rem 0.55rem', fontSize: '0.875rem',
                color: isActive ? agents[currentAgentTag].color : 'var(--on-surface-variant)',
                borderBottom: isActive ? `2px solid ${agents[currentAgentTag].color}` : '2px solid transparent',
                cursor: 'pointer', fontWeight: isActive ? 600 : 400,
                transition: 'color 0.2s, border-color 0.2s',
              }}>
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Dynamic faint color bleed */}
        <div style={{
          position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
          background: `radial-gradient(circle at 50% 30%, ${agents[currentAgentTag].color}20, transparent 70%)`,
          pointerEvents: 'none', zIndex: 0, transition: 'background 0.5s ease'
        }} />

        {apiResult?.status === 'complete' && (
          <div style={{ zIndex: 1, position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '1rem', flexWrap: 'wrap', padding: '0.6rem 1rem', borderRadius: '4px', border: '1px solid var(--secondary)', backgroundColor: 'var(--surface-container)' }}>
            <span style={{ fontSize: '0.875rem', color: 'var(--secondary)', fontWeight: 600 }}>
              {loopDone ? `Analysis complete. Opening results in ${secsLeft} s` : 'Analysis complete. Replaying the confidence loop…'}
            </span>
            <button type="button" onClick={goToResults} style={{ padding: '0.3rem 0.9rem', fontSize: '0.8rem', fontWeight: 600, backgroundColor: 'var(--secondary)', color: 'var(--surface)', border: 'none', borderRadius: '4px', cursor: 'pointer' }}>Open results now</button>
          </div>
        )}

        {centerTab === 'debate' ? (
          <div className="insight-card scrollbar-hide" style={{ flex: 1, minHeight: 0, backgroundColor: 'var(--surface-container-lowest)', border: `1px solid ${agents.DEBATER.color}40`, borderRadius: '4px', padding: '1.25rem', zIndex: 1, position: 'relative', overflowY: 'auto', display: 'flex', flexDirection: 'column' }}>
            <LiveDebate items={debateLive} stageDetail={apiResult?.stage_detail} debateOn={debateOn} debateRunning={debateInProgress} finished={isFinished} />
          </div>
        ) : centerTab === 'logs' ? (
          <div ref={logRef} className="insight-card scrollbar-hide" style={{ flex: 1, minHeight: 0, backgroundColor: 'var(--surface-container-lowest)', border: `1px solid ${agents[currentAgentTag].color}40`, borderRadius: '4px', padding: '1.5rem', fontFamily: 'monospace', fontSize: '0.875rem', lineHeight: 1.8, zIndex: 1, position: 'relative', color: 'var(--on-surface-variant)', display: 'flex', flexDirection: 'column', gap: '0.5rem', overflowY: 'auto' }}>
            {renderLog()}
            {apiResult?.status === 'failed' ? (
              <div style={{ color: 'var(--error)', marginTop: 'auto' }}>&gt; Analysis failed. Check that Ollama and the API are running, then start a new analysis.</div>
            ) : !isFinished && (
              <div style={{ color: agents[currentAgentTag].color, marginTop: 'auto' }}>&gt; Running... elapsed {fmtClock(elapsedMs)}</div>
            )}
          </div>
        ) : (
          /* ── Metadata Vectors Tab ── */
          <div className="insight-card scrollbar-hide" style={{ flex: 1, backgroundColor: 'var(--surface-container-lowest)', border: `1px solid ${agents[currentAgentTag].color}40`, borderRadius: '4px', padding: '1.5rem', zIndex: 1, position: 'relative', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            {(() => {
              const retriever = liveTrace.retriever?.details;
              const candidates = retriever?.candidates || liveTrace.retriever?.candidates || [];
              const faissHits = retriever?.faiss_hits ?? liveTrace.retriever?.faiss_hits ?? null;
              const bm25Hits  = retriever?.bm25_hits  ?? liveTrace.retriever?.bm25_hits  ?? null;
              const afterRrf  = retriever?.after_rrf  ?? liveTrace.retriever?.after_rrf  ?? null;

              if (!liveTrace.retriever) {
                return (
                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', flex: 1, gap: '0.75rem', color: 'var(--on-surface-variant)', opacity: 0.6 }}>
                    <Layers size={32} />
                    <span style={{ fontSize: '0.875rem' }}>Waiting for retriever to populate vector data…</span>
                  </div>
                );
              }

              const totalPages = Math.ceil(candidates.length / META_PAGE_SIZE);
              const pageSlice  = candidates.slice(metaPage * META_PAGE_SIZE, (metaPage + 1) * META_PAGE_SIZE);

              // Normalise scores to [0,1] for bar widths
              const maxRrf   = candidates.length ? Math.max(...candidates.map(c => c.rrf_score   || 0)) : 1;
              const maxFaiss = candidates.length ? Math.max(...candidates.map(c => c.faiss_score || 0)) : 1;
              const maxBm25  = candidates.length ? Math.max(...candidates.map(c => c.bm25_score  || 0)) : 1;

              return (
                <>
                  {/* Summary row */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '0.75rem' }}>
                    {[
                      { label: 'FAISS HITS', hint: 'Cases found by semantic (vector) similarity search.',    value: faissHits ?? '—', icon: <Cpu size={14}/>,      color: 'var(--agent-retriever)' },
                      { label: 'BM25 HITS', hint: 'Cases found by keyword (full-text) search.',     value: bm25Hits  ?? '—', icon: <Hash size={14}/>,     color: 'var(--agent-planner)'   },
                      { label: 'AFTER RRF', hint: 'RRF (Reciprocal Rank Fusion) merges the two ranked lists into one candidate pool.',     value: afterRrf ?? (candidates.length || '—'), icon: <Layers size={14}/>, color: 'var(--secondary)' },
                    ].map(({ label, hint, value, icon, color }) => (
                      <div key={label} title={hint} style={{ backgroundColor: 'var(--surface-container)', borderRadius: '4px', padding: '0.75rem 1rem', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        <span style={{ fontSize: '0.65rem', color: 'var(--on-surface-variant)', letterSpacing: '0.08em', display: 'flex', alignItems: 'center', gap: '4px' }}>{icon} {label}</span>
                        <span style={{ fontSize: '1.25rem', fontFamily: 'monospace', fontWeight: 700, color }}>{value}</span>
                      </div>
                    ))}
                  </div>

                  {/* Candidate table */}
                  {candidates.length > 0 ? (
                    <>
                      <div style={{ fontSize: '0.7rem', color: 'var(--on-surface-variant)', letterSpacing: '0.06em', marginTop: '0.25rem' }}>
                        CANDIDATE VECTORS — {candidates.length} total, showing {metaPage * META_PAGE_SIZE + 1}–{Math.min((metaPage + 1) * META_PAGE_SIZE, candidates.length)}
                      </div>

                      {/* Column headers */}
                      <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1fr', gap: '0.5rem', fontSize: '0.65rem', color: 'var(--on-surface-variant)', letterSpacing: '0.06em', padding: '0 0.25rem' }}>
                        <span>CASE ID</span><span title="Fused score from Reciprocal Rank Fusion">RRF</span><span title="Semantic similarity score">FAISS</span><span title="Keyword match score">BM25</span>
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                        {pageSlice.map((c, idx) => {
                          const rank = metaPage * META_PAGE_SIZE + idx + 1;
                          const rrfPct   = maxRrf   > 0 ? (c.rrf_score   || 0) / maxRrf   * 100 : 0;
                          const faissPct = maxFaiss > 0 ? (c.faiss_score || 0) / maxFaiss * 100 : 0;
                          const bm25Pct  = maxBm25  > 0 ? (c.bm25_score  || 0) / maxBm25  * 100 : 0;
                          return (
                            <div key={c.case_id} style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1fr', gap: '0.5rem', alignItems: 'center', padding: '0.4rem 0.25rem', borderBottom: '1px solid var(--surface-container)', fontSize: '0.8rem' }}>
                              <span style={{ fontFamily: 'monospace', color: 'var(--on-surface)', fontSize: '0.75rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={c.case_id}>
                                <span style={{ color: 'var(--on-surface-variant)', marginRight: '6px' }}>#{rank}</span>{c.case_id}
                              </span>
                              {[
                                { val: c.rrf_score,   pct: rrfPct,   color: 'var(--secondary)'         },
                                { val: c.faiss_score, pct: faissPct, color: 'var(--agent-retriever)'   },
                                { val: c.bm25_score,  pct: bm25Pct,  color: 'var(--agent-planner)'     },
                              ].map(({ val, pct, color }, si) => (
                                <div key={si} style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                  <span style={{ fontFamily: 'monospace', fontSize: '0.7rem', color }}>{val != null ? val.toFixed(4) : '—'}</span>
                                  <div style={{ height: '3px', backgroundColor: 'var(--surface-container)', borderRadius: '2px', overflow: 'hidden' }}>
                                    <div style={{ height: '100%', width: `${pct}%`, backgroundColor: color, borderRadius: '2px', transition: 'width 0.4s ease' }} />
                                  </div>
                                </div>
                              ))}
                            </div>
                          );
                        })}
                      </div>

                      {/* Pagination */}
                      {totalPages > 1 && (
                        <div style={{ display: 'flex', justifyContent: 'center', gap: '0.5rem', marginTop: '0.5rem' }}>
                          <button onClick={() => setMetaPage(p => Math.max(0, p - 1))} disabled={metaPage === 0}
                            style={{ padding: '0.25rem 0.75rem', fontSize: '0.75rem', backgroundColor: 'var(--surface-container)', border: '1px solid var(--outline-variant-ghost)', borderRadius: '4px', color: 'var(--on-surface)', cursor: metaPage === 0 ? 'not-allowed' : 'pointer', opacity: metaPage === 0 ? 0.4 : 1 }}>
                            ← Prev
                          </button>
                          <span style={{ fontSize: '0.75rem', color: 'var(--on-surface-variant)', alignSelf: 'center' }}>{metaPage + 1} / {totalPages}</span>
                          <button onClick={() => setMetaPage(p => Math.min(totalPages - 1, p + 1))} disabled={metaPage === totalPages - 1}
                            style={{ padding: '0.25rem 0.75rem', fontSize: '0.75rem', backgroundColor: 'var(--surface-container)', border: '1px solid var(--outline-variant-ghost)', borderRadius: '4px', color: 'var(--on-surface)', cursor: metaPage === totalPages - 1 ? 'not-allowed' : 'pointer', opacity: metaPage === totalPages - 1 ? 0.4 : 1 }}>
                            Next →
                          </button>
                        </div>
                      )}
                    </>
                  ) : (
                    <div style={{ color: 'var(--on-surface-variant)', fontSize: '0.875rem', opacity: 0.7, textAlign: 'center', marginTop: '1rem' }}>
                      Retriever ran but returned no candidate vectors.
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        )}
      </div>

      {/* Right Panel — live run state */}
      <div className="scrollbar-hide prog-right" style={{ flex: '0 0 320px', display: 'flex', flexDirection: 'column', gap: '1.5rem', overflowY: 'auto', minHeight: 0 }}>
        <div className="insight-card" style={{ padding: '1.5rem', backgroundColor: 'var(--surface-container-low)', border: loopActive ? '1px solid var(--agent-scheduler)' : '1px solid transparent' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
            <span className="newsreader" style={{ fontSize: '1.25rem' }}>Confidence loop</span>
            <RefreshCw size={16} className={!isFinished ? "spin-slow" : ""} style={{ color: 'var(--secondary)' }}/>
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--on-surface-variant)', marginBottom: '0.9rem', lineHeight: 1.5 }}>
            Target {loopThreshold.toFixed(2)}. When confidence falls short, {controllerMode === 'rule' ? 'a fixed rule' : 'an AI controller (with a rule fallback)'} picks the one agent to re-run.
          </div>
          {loopRows.length === 0 ? (
            <div style={{ fontSize: '0.8rem', color: 'var(--on-surface-variant)' }}>
              {debateInProgress ? 'First pass is still running (debate in progress)...' : 'Waiting for the first evaluator result...'}
            </div>
          ) : (
            <PassRows rows={loopRows.map(r => ({ ...r, kept: loopDone && r.kept }))} threshold={loopThreshold} />
          )}
          {!isFinished && apiResult?.stage_detail?.stage === 'controller' && (
            <div className="controller-live">
              <RefreshCw size={13} className="spin-slow" />
              <span>Controller deciding… the AI is choosing the next fix{Array.isArray(apiResult.stage_detail.options) && apiResult.stage_detail.options.length ? ` (${apiResult.stage_detail.options.length} option${apiResult.stage_detail.options.length === 1 ? '' : 's'})` : ''}</span>
            </div>
          )}
          {!isFinished && loopRows.length > 0 && loopNeedsMore && apiResult?.stage_detail?.stage !== 'controller' && (
            <div style={{ fontSize: '0.75rem', color: 'var(--agent-scheduler)', marginTop: '0.75rem' }}>Below target: running the next pass…</div>
          )}
          {loopFinal && (
            <div style={{ marginTop: '0.9rem', padding: '0.7rem 0.8rem', borderRadius: '4px', backgroundColor: 'var(--surface-container-lowest)', borderLeft: `3px solid ${loopNorm?.converged ? '#4ade80' : 'var(--secondary)'}` }}>
              <div style={{ fontSize: '0.85rem', fontWeight: 700, color: loopNorm?.converged ? '#4ade80' : 'var(--secondary)' }}>{loopFinal}</div>
              {loopStop && <div style={{ fontSize: '0.72rem', color: 'var(--on-surface-variant)', marginTop: '4px', lineHeight: 1.5 }}>{loopStop}</div>}
            </div>
          )}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '0.75rem', fontSize: '0.75rem', color: 'var(--on-surface-variant)' }}>
            <span>Passes: {passCount || '-'}</span>
            <span>{bestPass != null && loopDone ? `Best: pass ${bestPass}` : 'Best pass: -'}</span>
          </div>
        </div>

        {plannerEntry && (
          <div className="insight-card" style={{ padding: '1.5rem', backgroundColor: 'var(--surface-container)', border: '1px solid var(--agent-planner)' }}>
            <h3 className="newsreader" style={{ fontSize: '1.25rem', marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Compass size={18} style={{ color: 'var(--agent-planner)' }}/> Query Plan
            </h3>
            <div style={{ fontSize: '0.65rem', color: 'var(--on-surface-variant)', letterSpacing: '0.05em', fontWeight: 700, marginBottom: '6px' }}>LEGAL DOMAIN</div>
            <div style={{ marginBottom: '1rem' }}>
              <span className="chip" style={{ textTransform: 'capitalize' }}>{plannerEntry.legal_domain || '-'}</span>
            </div>
            <div style={{ fontSize: '0.65rem', color: 'var(--on-surface-variant)', letterSpacing: '0.05em', fontWeight: 700, marginBottom: '6px' }}>
              ISSUES IDENTIFIED{plannerIssues ? ` (${plannerIssues.length})` : ''}
            </div>
            {plannerIssues ? (
              plannerIssues.length > 0
                ? <ul style={{ margin: '0 0 1rem', paddingLeft: '1.1rem', fontSize: '0.85rem', color: 'var(--on-surface)', lineHeight: 1.5 }}>{plannerIssues.map((it, i) => <li key={i}>{String(it)}</li>)}</ul>
                : <div style={{ fontSize: '0.85rem', color: 'var(--on-surface-variant)', marginBottom: '1rem' }}>None extracted</div>
            ) : (
              <div style={{ fontSize: '0.85rem', color: 'var(--on-surface)', marginBottom: '1rem' }}>{plannerEntry.issues_count ?? '-'} issue(s)</div>
            )}
            <div style={{ fontSize: '0.65rem', color: 'var(--on-surface-variant)', letterSpacing: '0.05em', fontWeight: 700, marginBottom: '6px' }}>
              REFORMULATED QUERIES{plannerQueries ? ` (${plannerQueries.length})` : ''}
            </div>
            {plannerQueries ? (
              plannerQueries.length > 0
                ? <ul style={{ margin: 0, paddingLeft: '1.1rem', fontSize: '0.85rem', color: 'var(--on-surface)', lineHeight: 1.5 }}>{plannerQueries.map((q, i) => <li key={i}>{String(q)}</li>)}</ul>
                : <div style={{ fontSize: '0.85rem', color: 'var(--on-surface-variant)' }}>None</div>
            ) : (
              <div style={{ fontSize: '0.85rem', color: 'var(--on-surface)' }}>
                {typeof plannerEntry.reformulated_queries === 'number' ? plannerEntry.reformulated_queries : '-'} alternative search(es)
              </div>
            )}
          </div>
        )}

        <div className="insight-card" style={{ padding: '1.5rem', backgroundColor: 'var(--surface-container)', border: loopActive ? '1px solid var(--agent-scheduler)' : '1px solid transparent', transition: 'border 0.3s ease' }}>
          <h3 className="newsreader" style={{ fontSize: '1.5rem', marginBottom: '1.5rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
             <Network size={20} style={{ color: 'var(--agent-scheduler)' }}/> Orchestration Logic
          </h3>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
            {[
              { label: 'ELAPSED', value: fmtClock(elapsedMs), color: 'var(--on-surface)' },
              { label: 'ESTIMATE', value: estimateText, color: 'var(--on-surface-variant)', small: true },
              { label: finalConf ? 'FINAL CONFIDENCE' : 'CONFIDENCE', value: confLabel + (confThreshold != null && finalConf ? ` / ${confThreshold}` : ''), color: liveNeedsRefinement && !finalConf ? 'var(--error)' : 'var(--agent-evaluator)' },
              { label: 'DEBATE', value: debateOn == null ? '-' : (debateOn ? 'Enabled' : 'Off (Fast mode)'), color: 'var(--on-surface)', small: true },
            ].map(row => (
              <div key={row.label} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--surface-container-lowest)', paddingBottom: '0.5rem' }}>
                <span style={{ fontSize: '0.75rem', color: 'var(--on-surface-variant)', flexShrink: 0 }}>{row.label}</span>
                <span style={{ textAlign: 'right', marginLeft: '1rem', fontSize: row.small ? '0.85rem' : '1.125rem', fontFamily: 'monospace', color: row.color, fontWeight: row.small ? 400 : 700, transition: 'color 0.3s' }}>{row.value}</span>
              </div>
            ))}

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--surface-container-lowest)', paddingBottom: '0.5rem' }}>
              <span style={{ fontSize: '0.75rem', color: 'var(--on-surface-variant)' }}>STATUS</span>
              <span style={{ fontSize: '0.875rem', color: apiResult?.status === 'failed' ? 'var(--error)' : (liveNeedsRefinement && !isFinished ? 'var(--error)' : 'var(--on-surface-variant)'), fontWeight: liveNeedsRefinement ? 700 : 400 }}>
                {apiResult?.status === 'failed' ? 'Failed'
                  : finalConf ? (finalConf.converged ? 'Converged' : 'Best pass kept (below threshold)')
                  : liveTrace.scheduler ? 'Finished'
                  : liveNeedsRefinement ? 'Refinement pass queued'
                  : (liveTrace.query_planner ? 'Running' : 'Starting')}
              </span>
            </div>

            <div style={{ backgroundColor: 'var(--surface-container-lowest)', padding: '1rem', marginTop: '1rem', borderLeft: `3px solid ${agents[currentAgentTag].color}`, transition: 'border-color 0.3s' }}>
              <span style={{ fontSize: '0.65rem', color: agents[currentAgentTag].color, fontWeight: 700, display: 'block', marginBottom: '4px' }}>NEXT NODE STRATEGY</span>
              <span style={{ fontSize: '0.875rem', color: 'var(--on-surface)' }}>{nextNodeStrategy()}</span>
            </div>
          </div>
        </div>

      </div>
      <style>{`
        @keyframes spin-slow { 100% { transform: rotate(360deg); } }
        .spin-slow { animation: spin-slow 2s linear infinite; }
        .scrollbar-hide::-webkit-scrollbar { display: none; }
        .scrollbar-hide { -ms-overflow-style: none; scrollbar-width: none; }
      `}</style>
    </div>
  );
};

export default ProgressDashboard;
