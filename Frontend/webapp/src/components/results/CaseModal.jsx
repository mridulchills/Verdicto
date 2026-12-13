import React, { useEffect, useMemo, useState } from 'react';
import { X, ArrowLeft, Scale, Users, Loader2, BookOpen, FileText, Hash, Gavel, ThumbsUp, ThumbsDown, Link2 } from 'lucide-react';
import LegalTerm from './LegalTerm';
import ScoreBreakdown from './ScoreBreakdown';
import { loadCase, loadCitations } from './caseCache';
import { pct, replaceCaseIds, tidyText } from './format';

const Section = ({ icon: Icon, title, children, accent = 'var(--primary)' }) => (
  <div className="results-card" style={{ background: 'var(--surface-container)' }}>
    <span className="results-label" style={{ display: 'flex', alignItems: 'center', gap: '8px', color: accent }}>
      {Icon && <Icon size={15} />} {title}
    </span>
    {children}
  </div>
);

const LongText = ({ text, limit = 900 }) => {
  const [more, setMore] = useState(false);
  const tidy = tidyText(text);
  if (!tidy) return null;
  const long = tidy.length > limit;
  return (
    <div>
      <div className={`case-text ${long && !more ? 'clamped' : ''}`}>{tidy}</div>
      {long && (
        <button type="button" className="link-btn" style={{ marginTop: '0.5rem', fontSize: '0.8rem' }} onClick={() => setMore((m) => !m)}>
          {more ? 'Show less' : 'Show full text'}
        </button>
      )}
    </div>
  );
};

// The ratio shown above is an excerpt of the reasoning; do not print the same text twice.
const sameText = (a, b) => {
  const x = tidyText(a);
  const y = tidyText(b);
  return !!x && !!y && (x === y || x.startsWith(y) || y.startsWith(x));
};

const CiteList = ({ items, onOpen, empty }) => (
  items.length === 0 ? <p className="results-muted">{empty}</p> : (
    <div style={{ maxHeight: '15rem', overflowY: 'auto' }}>
      {items.map((c) => (
        <button key={c.case_id} type="button" className="cite-row" onClick={() => onOpen(c.case_id)}>
          {c.title || 'Untitled case'}{c.year ? <span className="yr">{c.year}</span> : null}
        </button>
      ))}
    </div>
  )
);

/** Loaded body for one case id. Remounted (via key) whenever the id changes. */
const CaseBody = ({ caseId, row, rank, titleMap, onOpenCase, onClose, onBack }) => {
  const [state, setState] = useState({ status: 'loading', data: null, error: null });
  const [cites, setCites] = useState({ status: 'loading', data: null });

  useEffect(() => {
    let alive = true;
    loadCase(caseId)
      .then((data) => { if (alive) setState({ status: 'ready', data, error: null }); })
      .catch((error) => { if (alive) setState({ status: 'error', data: null, error }); });
    loadCitations(caseId).then((data) => { if (alive) setCites(data ? { status: 'ready', data } : { status: 'unavailable', data: null }); });
    return () => { alive = false; };
  }, [caseId]);

  const c = state.data;
  const title = c?.title || row?.title || 'Case';
  const argFor = replaceCaseIds(row?.relevance_argument, titleMap);
  const argAgainst = replaceCaseIds(row?.weakness || row?.debate_notes, titleMap);
  const parties = c?.petitioner && c?.respondent ? `${c.petitioner} v. ${c.respondent}` : null;

  return (
    <div className="case-modal" role="dialog" aria-modal="true" aria-label={title}>
      <div style={{ padding: '1.25rem 2rem', borderBottom: '1px solid var(--surface-container)', display: 'flex', justifyContent: 'space-between', gap: '1.5rem', alignItems: 'flex-start', background: 'var(--surface-container-lowest)' }}>
        <div style={{ minWidth: 0 }}>
          {onBack && (
            <button type="button" className="link-btn" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.8rem', marginBottom: '0.5rem' }} onClick={onBack}>
              <ArrowLeft size={14} /> Back
            </button>
          )}
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '0.35rem' }}>
            <h2 className="newsreader" style={{ fontSize: '1.7rem', color: 'var(--on-surface)', overflowWrap: 'anywhere' }}>{title}</h2>
            {(c?.disposal_nature || row?.disposal_nature) && <span className="chip" style={{ fontSize: '0.8rem' }}>{c?.disposal_nature || row?.disposal_nature}</span>}
          </div>
          {parties && <div className="results-muted" style={{ marginBottom: '0.35rem' }}>{parties}</div>}
          <div style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap', fontSize: '0.8rem', color: 'var(--on-surface-variant)' }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}><Scale size={14} /> Supreme Court of India{c?.year ? ` (${c.year})` : ''}</span>
            {c?.bench && <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}><Users size={14} /> {c.bench}</span>}
            {c?.citation && <span>{c.citation}</span>}
            {c?.decision_date && <span>Decided {c.decision_date}</span>}
          </div>
        </div>
        <div style={{ display: 'flex', gap: '1.5rem', alignItems: 'center', flex: '0 0 auto' }}>
          {row && (
            <div style={{ textAlign: 'right' }}>
              <div style={{ fontSize: '2.2rem', color: 'var(--secondary)', fontWeight: 700, fontFamily: 'monospace', lineHeight: 1 }}>{pct(row.final_score, 1)}</div>
              <span className="results-label">Final score · rank {rank}</span>
            </div>
          )}
          <button type="button" className="icon-btn" aria-label="Close" style={{ border: 'none', background: 'var(--surface-container)', padding: '0.75rem' }} onClick={onClose}>
            <X size={22} />
          </button>
        </div>
      </div>

      <div className="case-modal-body">
        {state.status === 'loading' && (
          <p className="results-muted" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}><Loader2 size={16} className="results-spinner" /> Loading the full judgment…</p>
        )}
        {state.status === 'error' && (
          <p style={{ color: 'var(--error)', fontSize: '0.9rem' }}>Could not load this case: {state.error?.message || 'unknown error'}</p>
        )}

        {row && (
          <div className="case-columns">
            <Section icon={Gavel} title={`Why it ranked #${rank}`} accent="var(--secondary)">
              <ScoreBreakdown result={row} />
            </Section>
            {(argFor || argAgainst) && (
              <Section icon={BookOpen} title="For and against (debate)" accent="var(--agent-debate)">
                {argFor && (
                  <div>
                    <span style={{ fontSize: '0.75rem', fontWeight: 700, color: '#4ade80', display: 'inline-flex', alignItems: 'center', gap: '6px', marginBottom: '4px' }}><ThumbsUp size={13} /> ARGUMENT FOR</span>
                    <p style={{ fontSize: '0.9rem', lineHeight: 1.7, color: 'var(--on-surface)' }}>{argFor}</p>
                  </div>
                )}
                {argAgainst && (
                  <div>
                    <span style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--error)', display: 'inline-flex', alignItems: 'center', gap: '6px', marginBottom: '4px' }}><ThumbsDown size={13} /> ARGUMENT AGAINST</span>
                    <p style={{ fontSize: '0.9rem', lineHeight: 1.7, color: 'var(--on-surface)' }}>{argAgainst}</p>
                  </div>
                )}
              </Section>
            )}
          </div>
        )}

        {row?.ratio_decidendi && (
          <Section icon={BookOpen} title="Ratio decidendi (core reasoning)">
            <span className="results-muted"><LegalTerm term="Ratio decidendi" definition="The core legal reasoning behind the judgment — the principle that forms the precedent." /> as extracted from the judgment text.</span>
            <LongText text={row.ratio_decidendi} limit={700} />
          </Section>
        )}

        <div className="case-columns">
          <Section icon={Link2} title={`Cites${cites.data ? ` (${cites.data.cites.length})` : ''}`}>
            {cites.status === 'loading' && <p className="results-muted">Loading…</p>}
            {cites.status === 'unavailable' && <p className="results-muted">Citation links are not available for this case yet.</p>}
            {cites.status === 'ready' && <CiteList items={cites.data.cites} onOpen={onOpenCase} empty="This case cites no other case in the corpus." />}
          </Section>
          <Section icon={Link2} title={`Cited by${cites.data ? ` (${cites.data.cited_by.length})` : c?.citation_count != null ? ` (${c.citation_count})` : ''}`}>
            {cites.status === 'loading' && <p className="results-muted">Loading…</p>}
            {cites.status === 'unavailable' && (
              <p className="results-muted">{c?.citation_count != null ? `${c.citation_count} cases in the corpus cite this case. The list is not available from the API yet.` : 'Citation links are not available for this case yet.'}</p>
            )}
            {cites.status === 'ready' && <CiteList items={cites.data.cited_by} onOpen={onOpenCase} empty="No case in the corpus cites this one." />}
          </Section>
        </div>

        {c && (
          <>
            {c.facts_text && <Section icon={FileText} title="Facts"><LongText text={c.facts_text} /></Section>}
            {c.issues_text && <Section icon={Hash} title="Issues"><LongText text={c.issues_text} /></Section>}
            {c.reasoning_text && !sameText(c.reasoning_text, row?.ratio_decidendi) && <Section icon={BookOpen} title={row?.ratio_decidendi ? 'Full reasoning' : 'Reasoning'}><LongText text={c.reasoning_text} /></Section>}
            {(c.outcome_text || row?.relief) && <Section icon={Gavel} title="Outcome and relief"><LongText text={c.outcome_text || row.relief} /></Section>}
          </>
        )}
      </div>
    </div>
  );
};

/** Full-screen case viewer. `stack` is the list of case ids opened so far (last = visible). */
const CaseModal = ({ stack, results, titleMap, onOpenCase, onBack, onClose }) => {
  const caseId = stack[stack.length - 1];
  const rankIdx = useMemo(() => (results || []).findIndex((r) => r.case_id === caseId), [results, caseId]);
  const row = rankIdx >= 0 ? results[rankIdx] : null;

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [onClose]);

  return (
    <div className="case-modal-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <CaseBody
        key={caseId}
        caseId={caseId}
        row={row}
        rank={rankIdx + 1}
        titleMap={titleMap}
        onOpenCase={onOpenCase}
        onClose={onClose}
        onBack={stack.length > 1 ? onBack : null}
      />
    </div>
  );
};

export default CaseModal;
