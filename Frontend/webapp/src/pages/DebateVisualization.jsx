import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import { Network, Loader2, Scale, Gavel, ShieldCheck, ShieldAlert, AlertTriangle, ArrowRightLeft, Equal } from 'lucide-react';
import { listQueries, getQuery, getQueryStatus, getCaseDetails } from '../lib/apiClient';
import { questionLabel } from '../lib/questionDisplay';
import Skeleton from '../components/ui/Skeleton';

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Pull the debate payload out of an agent_trace.
 *  Backend stores it at trace.debate.details (scheduler wraps it) OR trace.debate directly. */
function extractDebate(trace) {
  if (!trace?.debate) return null;
  const d = trace.debate.details ?? trace.debate;
  if (d?.debate_rounds?.length) return d;
  return null;
}

/** True when the run recorded that the debate stage was switched off (fast mode). */
function debateWasDisabled(trace, listItem) {
  if (listItem?.debate_enabled === false) return true;
  const sched = trace?.scheduler?.details;
  if (sched && sched.debate_enabled === false) return true;
  return false;
}

const isNum = v => typeof v === 'number' && Number.isFinite(v);

/** A confidence is "real" when the agent returned a number in (0, 1].
 *  Early recorded runs echoed the prompt's example numbers (0.85 for every
 *  advocate, 0.75 for every opposing counsel) — those are not real signals. */
function realConfidences(entries) {
  const adv = entries.map(e => e.advocate?.confidence);
  const opp = entries.map(e => e.opposing?.confidence);
  const valid = v => isNum(v) && v > 0 && v <= 1;
  const echoed = entries.length > 0
    && adv.every(v => v === 0.85) && opp.every(v => v === 0.75);
  return { adv: echoed ? adv.map(() => null) : adv.map(v => (valid(v) ? v : null)),
           opp: echoed ? opp.map(() => null) : opp.map(v => (valid(v) ? v : null)) };
}

const pct = v => `${Math.round(v * 100)}%`;
const mean = xs => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);

function humanizeId(id) {
  return String(id ?? '').replace(/_EN$/, '').replace(/_/g, ' ');
}

function formatDate(iso) {
  if (!iso) return null;
  try {
    return new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch { return null; }
}

const DAY_MS = 24 * 60 * 60 * 1000;
const isRecorded = iso => !!iso && Date.now() - new Date(iso).getTime() > DAY_MS;

const LABEL = { fontSize: '0.7rem', fontWeight: 700, color: 'var(--on-surface-variant)', letterSpacing: '0.06em' };

// ── Sub-components ────────────────────────────────────────────────────────────

function ConfBar({ value, color }) {
  if (!isNum(value)) return null;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginTop: '0.5rem' }}>
      <span style={{ fontSize: '0.6rem', color: 'var(--on-surface-variant)', flexShrink: 0 }}>Self-reported confidence</span>
      <div style={{ flex: 1, height: '6px', backgroundColor: 'var(--surface-container-highest)', borderRadius: '3px', overflow: 'hidden' }}>
        <div style={{ width: `${value * 100}%`, height: '100%', backgroundColor: color, borderRadius: '3px', transition: 'width 0.6s ease' }} />
      </div>
      <span style={{ fontSize: '0.65rem', color, fontWeight: 700, width: '32px', textAlign: 'right' }}>{pct(value)}</span>
    </div>
  );
}

function RoleHeader({ icon, label, sub, color }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
      <span style={{ color, display: 'inline-flex' }}>{icon}</span>
      <span style={{ fontSize: '0.75rem', fontWeight: 700, letterSpacing: '0.05em', color }}>{label}</span>
      <span style={{ fontSize: '0.7rem', color: 'var(--on-surface-variant)' }}>· {sub}</span>
    </div>
  );
}

function BulletList({ items, color }) {
  if (!Array.isArray(items) || items.length === 0) return null;
  return (
    <ul style={{ margin: '0.5rem 0 0', paddingLeft: '1.25rem', fontSize: '0.8rem', color, lineHeight: 1.7 }}>
      {items.map((p, i) => <li key={i}>{p}</li>)}
    </ul>
  );
}

function CaseDebateCard({ index, name, caseId, year, entry, advConf, oppConf, debateRank }) {
  const adv = entry.advocate;
  const opp = entry.opposing;
  return (
    <div className="insight-card" style={{ padding: 0, overflow: 'hidden' }}>
      <div style={{ padding: '1rem 1.25rem', backgroundColor: 'var(--surface-container)', borderBottom: '1px solid var(--outline-variant-ghost)' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.75rem', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--secondary)' }}>CASE {index + 1}</span>
          <span className="newsreader" style={{ fontSize: '1.2rem', color: 'var(--on-surface)' }}>
            {name}{year ? ` (${year})` : ''}
          </span>
          {debateRank === 1 && <span className="chip" style={{ color: 'var(--agent-evaluator)', border: '1px solid var(--agent-evaluator)' }}>Judge's pick</span>}
          {debateRank > 1 && <span style={{ fontSize: '0.7rem', color: 'var(--agent-evaluator)' }}>Debate rank {debateRank}</span>}
        </div>
        <div style={{ fontSize: '0.65rem', color: 'var(--on-surface-variant)', marginTop: '2px' }}>{caseId}</div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))' }}>
        <div style={{ padding: '1.25rem', borderLeft: '4px solid var(--agent-planner)' }}>
          <RoleHeader icon={<ShieldCheck size={16} />} label="ADVOCATE" sub="argues the case is relevant" color="var(--agent-planner)" />
          <p className="body-md" style={{ lineHeight: 1.6 }}>
            {adv?.relevance_argument || <span style={{ color: 'var(--on-surface-variant)', fontStyle: 'italic' }}>No argument recorded.</span>}
          </p>
          <BulletList items={adv?.key_principles} color="var(--on-surface-variant)" />
          <ConfBar value={advConf} color="var(--agent-planner)" />
        </div>

        <div style={{ padding: '1.25rem', borderLeft: '4px solid var(--agent-debate)', backgroundColor: 'rgba(255,127,80,0.03)' }}>
          <RoleHeader icon={<ShieldAlert size={16} />} label="OPPOSING COUNSEL" sub="argues against relevance" color="var(--agent-debate)" />
          <p className="body-md" style={{ lineHeight: 1.6 }}>
            {opp?.counterargument || <span style={{ color: 'var(--on-surface-variant)', fontStyle: 'italic' }}>No counterargument recorded.</span>}
          </p>
          <BulletList items={opp?.weaknesses} color="var(--error)" />
          {opp?.overruled_by && (
            <div style={{ marginTop: '0.5rem', fontSize: '0.75rem', color: 'var(--error)', fontStyle: 'italic' }}>
              Overruled by: {opp.overruled_by}
            </div>
          )}
          <ConfBar value={oppConf} color="var(--agent-debate)" />
        </div>
      </div>
    </div>
  );
}

function CenteredMessage({ icon, title, children, onRetry }) {
  return (
    <div role={onRetry ? 'alert' : 'status'} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '55vh', gap: '1rem', textAlign: 'center' }}>
      {icon}
      <h3 className="newsreader" style={{ fontSize: '1.5rem' }}>{title}</h3>
      <div className="body-md" style={{ color: 'var(--on-surface-variant)', maxWidth: '460px' }}>{children}</div>
      {onRetry && <button type="button" className="btn-primary" style={{ margin: 0 }} onClick={onRetry}>Try again</button>}
    </div>
  );
}

function Chip({ children, tone }) {
  const color = tone === 'warn' ? 'var(--secondary)' : 'var(--on-surface-variant)';
  return (
    <span className="chip" style={{ backgroundColor: 'rgba(190,198,224,0.08)', color, border: '1px solid rgba(190,198,224,0.2)' }}>{children}</span>
  );
}

function LiveBadge() {
  return (
    <span style={{
      fontSize: '0.7rem', fontWeight: 700, letterSpacing: '0.08em',
      backgroundColor: 'rgba(255,127,80,0.15)', color: 'var(--agent-debate)',
      border: '1px solid var(--agent-debate)', borderRadius: '4px',
      padding: '2px 8px', display: 'inline-flex', alignItems: 'center', gap: '4px',
    }}>
      <span style={{ width: '6px', height: '6px', borderRadius: '50%', backgroundColor: 'var(--agent-debate)', display: 'inline-block', animation: 'pulse 1.2s ease-in-out infinite' }} />
      LIVE
    </span>
  );
}

// ── Main Component ────────────────────────────────────────────────────────────

const DebateVisualization = () => {
  const location = useLocation();
  const { queryId: routeId } = useParams();
  const [runs, setRuns] = useState([]);                // recent runs for the picker
  const [selectedId, setSelectedId] = useState(null);
  const [run, setRun] = useState(null);                // { status, trace, results, processing_time_ms }
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [isLive, setIsLive] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);
  const [lookedUp, setLookedUp] = useState({});          // case_id -> { title, year } from /cases/{id}

  const loadRun = useCallback(async (qid) => {
    setLoading(true);
    setError(null);
    try {
      const res = await getQuery(qid);
      setRun({
        status: res?.status ?? 'complete',
        trace: res?.agent_trace ?? null,
        results: Array.isArray(res?.results) ? res.results : [],
        processing_time_ms: res?.processing_time_ms ?? null,
      });
    } catch (err) {
      setRun(null);
      setError(err.message || 'Could not load this run.');
    } finally {
      setLoading(false);
    }
  }, []);

  // ── Pick the initial run ────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let list = [];
      try {
        const data = await listQueries({ limit: 200 });
        list = data?.queries ?? [];
      } catch (err) {
        if (!cancelled) { setError(err.message); setLoading(false); }
        return;
      }
      if (cancelled) return;
      setRuns(list);

      // 1. Explicit navigation (e.g. from Past Cases)
      const fromNav = routeId || location.state?.queryId;
      // 2. A run still in progress from the New Case flow
      let activeId = null;
      try {
        const saved = JSON.parse(localStorage.getItem('verdicto_active_query') || 'null');
        if (saved?.query_id && saved.status !== 'complete' && saved.status !== 'failed') activeId = saved.query_id;
      } catch { /* ignore */ }
      // 3. Latest completed run, preferring one known to have a debate
      const completed = list.filter(q => q.status === 'complete');
      let latest = completed.find(q => q.debate_enabled !== false) ?? completed[0];
      if (!fromNav && !activeId) {
        // Older rows do not say whether they have a debate; look at a few until one does.
        for (const q of completed.filter(c => c.debate_enabled !== false).slice(0, 6)) {
          try {
            const res = await getQuery(q.query_id);
            if (extractDebate(res?.agent_trace)) { latest = q; break; }
          } catch { /* try the next one */ }
          if (cancelled) return;
        }
      }

      const qid = fromNav || activeId || latest?.query_id || null;
      if (!qid) { setLoading(false); return; }
      setSelectedId(qid);
      if (!fromNav && activeId) setIsLive(true);
    })();
    return () => { cancelled = true; };
  }, [routeId, location.state, reloadTick]);

  // ── Load whenever the selection changes ─────────────────────────────────
  useEffect(() => {
    if (selectedId) loadRun(selectedId);
  }, [selectedId, loadRun]);

  // ── Live polling while the selected run is still processing ─────────────
  useEffect(() => {
    if (!isLive || !selectedId) return;
    const interval = setInterval(async () => {
      try {
        const st = await getQueryStatus(selectedId);
        if (st?.status === 'complete' || st?.status === 'failed') {
          setIsLive(false);
          await loadRun(selectedId);
          try { listQueries({ limit: 200 }).then(d => setRuns(d?.queries ?? [])); } catch { /* ignore */ }
        } else if (st?.agent_trace) {
          setRun(prev => ({ ...(prev ?? { results: [] }), status: st.status, trace: st.agent_trace }));
        }
      } catch (err) {
        console.error('Debate poll error:', err);
      }
    }, 2000);
    return () => clearInterval(interval);
  }, [isLive, selectedId, loadRun]);

  // ── Derived data ────────────────────────────────────────────────────────
  const listItem = useMemo(() => runs.find(q => q.query_id === selectedId) ?? null, [runs, selectedId]);
  const debate = useMemo(() => extractDebate(run?.trace), [run]);
  const disabled = !debate && debateWasDisabled(run?.trace, listItem);

  const titleFor = useMemo(() => {
    const byId = new Map((run?.results ?? []).map(r => [r.case_id, r]));
    return (caseId, entryTitle) => {
      const row = byId.get(caseId);
      const extra = lookedUp[caseId];
      return {
        name: entryTitle || row?.title || extra?.title || humanizeId(caseId),
        year: row?.year ?? extra?.year ?? null,
      };
    };
  }, [run, lookedUp]);

  const round1 = debate?.debate_rounds?.find(r => r.round_number === 1);
  const round2 = debate?.debate_rounds?.find(r => r.type === 'synthesis' || r.round_number === 2);
  const entries = useMemo(() => round1?.entries ?? [], [round1]);
  const synthesis = useMemo(() => round2?.result ?? {}, [round2]);
  const rationale = synthesis.rationale || debate?.consensus_rationale || '';
  const finalRanking = useMemo(() => synthesis.final_ranking ?? debate?.final_ranking ?? [], [synthesis, debate]);
  const disputes = synthesis.disputes ?? debate?.disagreement_flags ?? [];
  const confs = useMemo(() => realConfidences(entries), [entries]);
  const avgAdv = mean(confs.adv.filter(isNum));
  const avgOpp = mean(confs.opp.filter(isNum));

  const inputOrder = entries.map(e => e.case_id);
  const reordered = finalRanking.length > 0 && finalRanking.some((cid, i) => inputOrder[i] !== cid);

  let queryText = listItem?.query_text ?? '';
  if (!queryText && isLive) {
    try { queryText = localStorage.getItem('verdicto_active_query_text') || ''; } catch { /* ignore */ }
  }
  const recorded = isRecorded(listItem?.created_at);

  // Debated cases that are not in the returned result rows: ask the case API for their names.
  const unresolvedKey = useMemo(() => {
    const known = new Set((run?.results ?? []).filter(r => r.title).map(r => r.case_id));
    const ids = [...entries, ...finalRanking.map(cid => ({ case_id: cid }))]
      .filter(e => e.case_id && !e.title && !known.has(e.case_id));
    return [...new Set(ids.map(e => e.case_id))].join('|');
  }, [run, entries, finalRanking]);

  useEffect(() => {
    if (!unresolvedKey) return;
    let cancelled = false;
    unresolvedKey.split('|').forEach(async (cid) => {
      try {
        const c = await getCaseDetails(cid);
        const name = c?.petitioner && c?.respondent ? `${c.petitioner} versus ${c.respondent}` : c?.title;
        if (!cancelled && name) setLookedUp(prev => ({ ...prev, [cid]: { title: name, year: c.year ? Number(c.year) : null } }));
      } catch { /* keep the readable id */ }
    });
    return () => { cancelled = true; };
  }, [unresolvedKey]);

  // ── Render states ───────────────────────────────────────────────────────
  const keyframes = <style>{`@keyframes spin-slow{100%{transform:rotate(360deg)}}.spin-slow{animation:spin-slow 1.5s linear infinite}@keyframes pulse{0%,100%{opacity:1}50%{opacity:0.3}}`}</style>;

  if (loading && !run) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <Skeleton rows={1} height={48} label="Loading debate" />
        <Skeleton rows={3} height={140} label="Loading arguments" />
        {keyframes}
      </div>
    );
  }

  const header = (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <h2 className="newsreader" style={{ fontSize: '2rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Network size={24} style={{ color: 'var(--agent-scheduler)' }} />
          Debate Explorer
          {isLive && <LiveBadge />}
        </h2>
        {runs.length > 0 && (
          <select
            value={selectedId ?? ''}
            onChange={e => { setIsLive(false); setSelectedId(e.target.value); }}
            id="debate-run" name="debate-run" aria-label="Choose a run"
            style={{ width: 'min(420px, 100%)', padding: '0.5rem 0.75rem', backgroundColor: 'var(--surface-container-lowest)', color: 'var(--on-surface)', border: '1px solid var(--outline-variant-ghost)', borderRadius: '4px' }}
          >
            {!runs.some(q => q.query_id === selectedId) && selectedId && <option value={selectedId}>Current run</option>}
            {runs.map(q => (
              <option key={q.query_id} value={q.query_id}>
                {(formatDate(q.created_at) ?? '')} — {questionLabel(q.query_text).length > 60 ? `${questionLabel(q.query_text).slice(0, 60)}…` : questionLabel(q.query_text)}
                {q.status !== 'complete' ? ` [${q.status}]` : ''}
              </option>
            ))}
          </select>
        )}
      </div>
      {queryText && (
        <div>
          <div style={LABEL}>QUERY</div>
          <p className="body-md" style={{ marginTop: '2px', lineHeight: 1.5 }}>{questionLabel(queryText)}</p>
        </div>
      )}
      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
        {recorded && <Chip tone="warn">Recorded run · {formatDate(listItem.created_at)}</Chip>}
        {!recorded && listItem?.created_at && <Chip>{formatDate(listItem.created_at)}</Chip>}
        {isNum(run?.processing_time_ms) && <Chip>{(run.processing_time_ms / 1000).toFixed(1)} s total</Chip>}
        {debate && <Chip>{entries.length} case{entries.length === 1 ? '' : 's'} debated</Chip>}
      </div>
    </div>
  );

  const shell = (body) => (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
      {header}
      {body}
      {keyframes}
    </div>
  );

  if (error) {
    return shell(
      <CenteredMessage icon={<AlertTriangle size={44} style={{ color: 'var(--error)' }} />} title="Could not load this run" onRetry={() => { setError(null); setLoading(true); if (selectedId) loadRun(selectedId); else setReloadTick((n) => n + 1); }}>
        {error}
      </CenteredMessage>
    );
  }

  if (!selectedId) {
    return shell(
      <CenteredMessage icon={<Scale size={48} style={{ color: 'var(--agent-scheduler)', opacity: 0.7 }} />} title="No runs yet">
        Run a legal query first. Once the pipeline finishes its debate, the arguments appear here.
      </CenteredMessage>
    );
  }

  if (!debate && (isLive || run?.status === 'processing')) {
    return shell(
      <CenteredMessage icon={<Loader2 size={36} className="spin-slow" style={{ color: 'var(--agent-debate)' }} />} title="Debate in progress…">
        The advocate and opposing counsel agents are arguing the top precedents. The arguments appear here as soon as the debate stage finishes.
      </CenteredMessage>
    );
  }

  if (run?.status === 'failed') {
    return shell(
      <CenteredMessage icon={<AlertTriangle size={44} style={{ color: 'var(--error)' }} />} title="This run failed">
        The analysis did not complete, so there is no debate to show. Pick another run above.
      </CenteredMessage>
    );
  }

  if (!debate) {
    return shell(
      <CenteredMessage icon={<Scale size={48} style={{ color: 'var(--agent-scheduler)', opacity: 0.7 }} />}
        title={disabled ? 'Debate was skipped for this run' : 'No debate recorded for this run'}>
        {disabled
          ? 'This run was made in fast mode with the debate stage turned off, so there are no advocate or opposing-counsel arguments. Ranking comes from retrieval and precedent weighting alone. Pick another run above, or start a full analysis to see the debate.'
          : 'This run has no debate output stored. Pick another run above, or start a full analysis to see the debate.'}
      </CenteredMessage>
    );
  }

  // ── Full render ─────────────────────────────────────────────────────────
  return shell(
    <>
      {(isNum(avgAdv) || isNum(avgOpp)) && (
        <div className="insight-card" style={{ padding: '1rem 1.25rem', backgroundColor: 'var(--surface-container)', display: 'flex', flexDirection: 'row', justifyContent: 'flex-start', gap: '2rem', flexWrap: 'wrap', alignItems: 'center' }}>
          <div style={LABEL}>SELF-REPORTED CONFIDENCE (AVERAGE)</div>
          {isNum(avgAdv) && <span style={{ fontSize: '0.85rem', color: 'var(--agent-planner)' }}>Advocate <strong>{pct(avgAdv)}</strong></span>}
          {isNum(avgOpp) && <span style={{ fontSize: '0.85rem', color: 'var(--agent-debate)' }}>Opposing counsel <strong>{pct(avgOpp)}</strong></span>}
          <span style={{ fontSize: '0.7rem', color: 'var(--on-surface-variant)' }}>Numbers the language model attached to its own arguments, not calibrated probabilities.</span>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
        {entries.map((entry, i) => {
          const t = titleFor(entry.case_id, entry.title);
          return (
            <CaseDebateCard key={entry.case_id || i} index={i} name={t.name} year={t.year}
              caseId={entry.case_id} entry={entry} debateRank={finalRanking.indexOf(entry.case_id) + 1 || null} advConf={confs.adv[i]} oppConf={confs.opp[i]} />
          );
        })}
      </div>

      <div className="insight-card" style={{ padding: '1.25rem', borderLeft: '4px solid var(--agent-evaluator)' }}>
        <RoleHeader icon={<Gavel size={16} />} label="JUDGE'S SYNTHESIS" sub="weighs both sides and ranks the debated cases" color="var(--agent-evaluator)" />
        {rationale
          ? <p className="body-md" style={{ lineHeight: 1.7, marginBottom: '1rem' }}>{rationale}</p>
          : <p className="body-md" style={{ color: 'var(--on-surface-variant)', fontStyle: 'italic', marginBottom: '1rem' }}>The judge returned no written rationale.</p>}

        {finalRanking.length > 0 ? (
          <div>
            <div style={{ ...LABEL, display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '0.5rem' }}>
              CONSENSUS RANKING
              <span style={{ fontWeight: 400, letterSpacing: 0, display: 'inline-flex', alignItems: 'center', gap: '4px', color: reordered ? 'var(--secondary)' : 'var(--on-surface-variant)' }}>
                {reordered ? <><ArrowRightLeft size={12} /> judge changed the order</> : <><Equal size={12} /> judge kept the retrieval order</>}
              </span>
            </div>
            {finalRanking.map((cid, i) => {
              const entry = entries.find(e => e.case_id === cid);
              const t = titleFor(cid, entry?.title);
              const was = inputOrder.indexOf(cid);
              return (
                <div key={cid} style={{ fontSize: '0.85rem', color: 'var(--on-surface)', padding: '6px 0', borderBottom: '1px solid var(--outline-variant-ghost)', display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <span style={{ color: 'var(--agent-evaluator)', fontWeight: 700, minWidth: '24px' }}>#{i + 1}</span>
                  <span style={{ flex: 1 }}>{t.name}{t.year ? ` (${t.year})` : ''}</span>
                  {i === 0 && <span className="chip" style={{ color: 'var(--agent-evaluator)', border: '1px solid var(--agent-evaluator)' }}>Judge's pick</span>}
                  {was >= 0 && was !== i && (
                    <span style={{ fontSize: '0.7rem', color: 'var(--secondary)' }}>was #{was + 1}</span>
                  )}
                </div>
              );
            })}
          </div>
        ) : (
          <p className="body-md" style={{ color: 'var(--on-surface-variant)', fontStyle: 'italic' }}>
            The judge's ranking could not be read from the model output, so the retrieval order was kept.
          </p>
        )}

        {disputes.length > 0 && (
          <div style={{ marginTop: '1rem' }}>
            <div style={{ ...LABEL, color: 'var(--error)', marginBottom: '0.5rem' }}>UNRESOLVED DISPUTES</div>
            {disputes.map((d, i) => (
              <div key={i} style={{ fontSize: '0.8rem', color: 'var(--error)', padding: '4px 0', borderBottom: '1px solid var(--outline-variant-ghost)' }}>• {typeof d === 'string' ? d : JSON.stringify(d)}</div>
            ))}
          </div>
        )}
      </div>
    </>
  );
};

export default DebateVisualization;
