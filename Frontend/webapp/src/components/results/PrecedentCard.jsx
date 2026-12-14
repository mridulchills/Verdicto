import React, { useState } from 'react';
import { ChevronDown, ChevronUp, MessagesSquare, Copy } from 'lucide-react';
import ScoreBreakdown from './ScoreBreakdown';
import { isNum, pct } from './format';

/** One ranked precedent. Click opens the full case; the chevron opens the score breakdown. */
const PrecedentCard = ({ result, rank, isTop, debated, debateRank, debatePick, citeInfo, onOpen, onCopyCitation }) => {
  const [open, setOpen] = useState(false);
  const issues = Array.isArray(result.matched_issues) ? result.matched_issues.filter(Boolean) : [];
  const meta = [
    result.year,
    result.bench ? <span key="b"><abbr title="Bench: the judges who heard and decided the case. A larger bench carries more authority." style={{ textDecoration: 'underline dotted', cursor: 'help' }}>Bench</abbr>: {result.bench}</span> : null,
    result.citation ? <span key="c" title="Law-report citation and neutral citation (INSC) of the judgment">{result.citation}</span> : null,
  ].filter(Boolean);
  return (
    <div
      className={`precedent-card ${isTop ? 'top' : ''}`}
      role="button"
      tabIndex={0}
      onClick={() => onOpen(result.case_id)}
      onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); onOpen(result.case_id); } }}
    >
      <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'flex-start' }}>
        <span className="rank-badge">{rank}</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h4 className="newsreader" style={{ fontSize: '1.1rem', color: 'var(--on-surface)', marginBottom: '0.25rem', overflowWrap: 'anywhere' }}>{result.title || 'Untitled case'}</h4>
          <div style={{ fontSize: '0.72rem', color: 'var(--on-surface-variant)', overflowWrap: 'anywhere' }}>{meta.map((m, i) => <React.Fragment key={i}>{i > 0 && ' · '}{m}</React.Fragment>)}</div>
        </div>
        <div style={{ textAlign: 'right', flex: '0 0 auto' }}>
          <div style={{ fontFamily: 'monospace', fontSize: '1.15rem', fontWeight: 700, color: isTop ? 'var(--secondary)' : 'var(--primary)' }}>{pct(result.final_score, 1)}</div>
          <div style={{ fontSize: '0.65rem', color: 'var(--on-surface-variant)', letterSpacing: '0.06em' }}>FINAL SCORE</div>
        </div>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
        {result.disposal_nature && <span className="chip" title="Disposal: how the Court finally decided the appeal, for example allowed or dismissed" style={{ backgroundColor: 'var(--surface-bright)' }}>{result.disposal_nature}</span>}
        {isTop && <span style={{ fontSize: '0.7rem', color: 'var(--secondary)', fontWeight: 600 }}>Top-ranked</span>}
        {debated && (
          <span style={{ fontSize: '0.7rem', color: 'var(--agent-debate)', display: 'inline-flex', alignItems: 'center', gap: '4px' }} title="This case went through the for-and-against debate">
            <MessagesSquare size={12} /> Debated
          </span>
        )}
        {debatePick && <span className="chip debate-pick-chip" title="The debate's top pick">Debate's pick</span>}
        {!debatePick && isNum(debateRank) && <span style={{ fontSize: '0.7rem', color: 'var(--agent-debate)' }}>Debate rank {debateRank}</span>}
        {citeInfo && (
          <span style={{ fontSize: '0.7rem', color: 'var(--on-surface-variant)' }} title="Citation links inside this corpus">
            Cited by {citeInfo.citedBy} · cites {citeInfo.cites}
          </span>
        )}
      </div>

      {issues.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
          {issues.slice(0, 3).map((iss, i) => <span key={i} className="issue-chip">{iss}</span>)}
        </div>
      )}

      <div style={{ display: 'flex', gap: '1rem', flexWrap: 'wrap', fontSize: '0.72rem', color: 'var(--on-surface-variant)' }}>
        {isNum(result.relevance_score) && <span>Relevance <strong style={{ color: 'var(--on-surface)' }}>{pct(result.relevance_score)}</strong></span>}
        {isNum(result.authority_score) && <span>Authority <strong style={{ color: 'var(--on-surface)' }}>{pct(result.authority_score)}</strong></span>}
        {onCopyCitation && (
          <button type="button" className="link-btn" style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.72rem' }}
            aria-label={`Copy citation for ${result.title || 'this case'}`}
            onClick={(e) => { e.stopPropagation(); onCopyCitation(result); }}>
            <Copy size={12} /> Copy citation
          </button>
        )}
        <button
          type="button"
          className="link-btn"
          style={{ marginLeft: onCopyCitation ? '0.5rem' : 'auto', display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '0.72rem' }}
          aria-expanded={open}
          onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}
        >
          Score breakdown {open ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
        </button>
      </div>

      {open && (
        <div onClick={(e) => e.stopPropagation()} style={{ cursor: 'default', borderTop: '1px solid var(--outline-variant-ghost)', paddingTop: '0.75rem' }}>
          <ScoreBreakdown result={result} showIssues={false} compact />
        </div>
      )}
    </div>
  );
};

export default PrecedentCard;
