import React from 'react';
import { ShieldCheck, ShieldAlert, Gavel, Loader2, MessageSquare } from 'lucide-react';

/**
 * Live debate view for the Progress page. Renders contract C7 (`debate_live`, `stage_detail`)
 * from GET /query/{id}/status. Role names and colours match the Debate Explorer page.
 */

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const fmtLatency = (ms) => (!isNum(ms) ? null : ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`);
const humanizeId = (id) => String(id ?? '').replace(/_EN$/, '').replace(/_/g, ' ');

const ROLES = {
  advocate: { label: 'ADVOCATE', sub: 'argues the case is relevant', color: 'var(--agent-planner)', Icon: ShieldCheck },
  opposing: { label: 'OPPOSING COUNSEL', sub: 'argues against relevance', color: 'var(--agent-debate)', Icon: ShieldAlert },
  synthesis: { label: "JUDGE'S SYNTHESIS", sub: 'weighs both sides and ranks the debated cases', color: 'var(--agent-evaluator)', Icon: Gavel },
};

const fadeCss = `
  @keyframes debate-fade-in { from { opacity: 0; transform: translateY(6px); } to { opacity: 1; transform: none; } }
  .debate-fade-in { animation: debate-fade-in 0.45s ease-out both; }
  @media (prefers-reduced-motion: reduce) { .debate-fade-in { animation: none; } }
`;

function RoleHeader({ role }) {
  const { label, sub, color, Icon } = ROLES[role];
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem', flexWrap: 'wrap' }}>
      <span style={{ color, display: 'inline-flex' }}><Icon size={16} /></span>
      <span style={{ fontSize: '0.75rem', fontWeight: 700, letterSpacing: '0.05em', color }}>{label}</span>
      <span style={{ fontSize: '0.7rem', color: 'var(--on-surface-variant)' }}>· {sub}</span>
    </div>
  );
}

function Waiting({ active }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.8rem', color: 'var(--on-surface-variant)', fontStyle: 'italic' }}>
      {active && <Loader2 size={14} className="spin-slow" />}
      {active ? 'Waiting for the model…' : 'No argument arrived.'}
    </div>
  );
}

function Meta({ item, color }) {
  const lat = fmtLatency(item.latency_ms);
  const hasConf = isNum(item.confidence);
  if (!lat && !hasConf) return null;
  return (
    <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.6rem', fontSize: '0.7rem', color: 'var(--on-surface-variant)', fontFamily: 'monospace' }}>
      {hasConf && <span style={{ color }}>confidence {Math.round(item.confidence * 100)}%</span>}
      {lat && <span>{lat}</span>}
    </div>
  );
}

function Argument({ role, item, active }) {
  const { color } = ROLES[role];
  const empty = item && !String(item.text || '').trim();
  return (
    <div
      className={item ? 'debate-fade-in' : undefined}
      style={{ padding: '1rem 1.25rem', borderLeft: `4px solid ${color}`, minWidth: 0 }}
    >
      <RoleHeader role={role} />
      {!item ? <Waiting active={active} /> : empty ? (
        <div style={{ fontSize: '0.8rem', color: 'var(--error)', fontStyle: 'italic' }}>The model call failed; no argument was returned.</div>
      ) : (
        <p className="body-md" style={{ lineHeight: 1.6, margin: 0 }}>{item.text}</p>
      )}
      {item && Array.isArray(item.points) && item.points.length > 0 && (
        <ul style={{ margin: '0.5rem 0 0', paddingLeft: '1.25rem', fontSize: '0.8rem', color: role === 'opposing' ? 'var(--error)' : 'var(--on-surface-variant)', lineHeight: 1.7 }}>
          {item.points.map((p, i) => <li key={i}>{String(p)}</li>)}
        </ul>
      )}
      {item && <Meta item={item} color={color} />}
    </div>
  );
}

function CaseCard({ index, group, active }) {
  return (
    <div className="insight-card debate-fade-in" style={{ padding: 0, overflow: 'hidden' }}>
      <div style={{ padding: '0.75rem 1.25rem', backgroundColor: 'var(--surface-container)', borderBottom: '1px solid var(--outline-variant-ghost)' }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.75rem', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--secondary)' }}>CASE {index + 1}</span>
          <span className="newsreader" style={{ fontSize: '1.1rem', color: 'var(--on-surface)' }}>{group.title || humanizeId(group.caseId)}</span>
        </div>
        <div style={{ fontSize: '0.65rem', color: 'var(--on-surface-variant)', marginTop: '2px' }}>{group.caseId}</div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
        <Argument role="advocate" item={group.advocate} active={active} />
        <div style={{ backgroundColor: 'rgba(255,127,80,0.03)' }}>
          <Argument role="opposing" item={group.opposing} active={active} />
        </div>
      </div>
    </div>
  );
}

function Synthesis({ item, titles }) {
  const ranking = Array.isArray(item.points) ? item.points : [];
  const empty = !String(item.text || '').trim();
  return (
    <div className="insight-card debate-fade-in" style={{ padding: '1.25rem', borderLeft: `4px solid ${ROLES.synthesis.color}` }}>
      <RoleHeader role="synthesis" />
      {empty
        ? <div style={{ fontSize: '0.8rem', color: 'var(--error)', fontStyle: 'italic' }}>The judge call failed; the retrieval order was kept.</div>
        : <p className="body-md" style={{ lineHeight: 1.6, margin: 0 }}>{item.text}</p>}
      {ranking.length > 0 && (
        <>
          <div style={{ fontSize: '0.7rem', fontWeight: 700, color: 'var(--on-surface-variant)', letterSpacing: '0.06em', margin: '0.9rem 0 0.4rem' }}>FINAL RANKING</div>
          <ol style={{ margin: 0, paddingLeft: '1.25rem', fontSize: '0.85rem', color: 'var(--on-surface)', lineHeight: 1.7 }}>
            {ranking.map((id, i) => <li key={`${id}-${i}`}>{titles[id] || humanizeId(id)}</li>)}
          </ol>
        </>
      )}
      <Meta item={item} color={ROLES.synthesis.color} />
    </div>
  );
}

/** Group C7 items by case, in order of first appearance. */
function groupDebateItems(items) {
  const groups = [];
  const byId = new Map();
  const titles = {};
  let synthesis = null;
  for (const it of Array.isArray(items) ? items : []) {
    if (!it || typeof it !== 'object') continue;
    if (it.role === 'synthesis') { synthesis = it; continue; }
    if (it.role !== 'advocate' && it.role !== 'opposing') continue;
    const id = String(it.case_id ?? '');
    let g = byId.get(id);
    if (!g) { g = { caseId: id, title: '', advocate: null, opposing: null }; byId.set(id, g); groups.push(g); }
    if (it.title) { g.title = it.title; titles[id] = it.title; }
    g[it.role] = it;
  }
  return { groups, titles, synthesis };
}

export default function LiveDebate({ items, stageDetail, debateOn, debateRunning, finished }) {
  if (debateOn === false) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', flex: 1, gap: '0.75rem', color: 'var(--on-surface-variant)' }}>
        <MessageSquare size={32} style={{ opacity: 0.6 }} />
        <span style={{ fontSize: '0.95rem' }}>Debate skipped (Fast mode)</span>
      </div>
    );
  }

  const { groups, titles, synthesis } = groupDebateItems(items);
  const done = isNum(stageDetail?.calls_done) ? stageDetail.calls_done : null;
  const total = isNum(stageDetail?.calls_total) ? stageDetail.calls_total : null;
  const active = !!debateRunning && !synthesis && !finished;
  // calls_total = 2 per case + 1 synthesis, so we know how many cards to expect.
  const expectedCases = total != null ? Math.max(0, Math.round((total - 1) / 2)) : 0;
  const pendingCases = active ? Math.max(0, expectedCases - groups.length) : 0;
  const counted = done ?? (items || []).length;
  const pct = total ? Math.min(100, (counted / total) * 100) : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <style>{fadeCss}</style>
      <div>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', marginBottom: '6px' }}>
          <span style={{ color: 'var(--agent-debate)', fontWeight: 700 }}>
            {total != null && (active || counted < total)
              ? `Debate · ${counted} of ${total} arguments`
              : counted > 0 ? `Debate · ${counted} arguments` : 'Debate'}
          </span>
          {active && <span style={{ color: 'var(--on-surface-variant)' }}>live</span>}
        </div>
        {total != null && (
          <div style={{ height: '4px', backgroundColor: 'var(--surface-container-highest)', borderRadius: '2px', overflow: 'hidden' }}>
            <div style={{ width: `${pct}%`, height: '100%', backgroundColor: 'var(--agent-debate)', transition: 'width 0.5s ease' }} />
          </div>
        )}
      </div>

      {groups.length === 0 && !synthesis && (
        <div className="insight-card" style={{ padding: '1.25rem' }}>
          {debateRunning || (!finished && !synthesis)
            ? <Waiting active />
            : <span style={{ fontSize: '0.85rem', color: 'var(--on-surface-variant)' }}>The debate stage has not started yet.</span>}
        </div>
      )}

      {groups.map((g, i) => <CaseCard key={g.caseId} index={i} group={g} active={active} />)}

      {Array.from({ length: pendingCases }).map((_, i) => (
        groups.length > 0 && (
          <div key={`pending-${i}`} className="insight-card" style={{ padding: '0.9rem 1.25rem', opacity: 0.7 }}>
            <Waiting active />
          </div>
        )
      ))}

      {synthesis
        ? <Synthesis item={synthesis} titles={titles} />
        : groups.length > 0 && active && (
          <div className="insight-card" style={{ padding: '0.9rem 1.25rem', borderLeft: `4px solid ${ROLES.synthesis.color}`, opacity: 0.7 }}>
            <RoleHeader role="synthesis" />
            <Waiting active />
          </div>
        )}
    </div>
  );
}
