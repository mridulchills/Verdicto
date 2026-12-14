import React, { useState, useRef, useEffect } from 'react';
import { Download, FileJson, FileText, ChevronDown } from 'lucide-react';
import { getSystemStats, listQueries } from '../lib/apiClient';
import { downloadReportJSON, openPrintableReport } from '../lib/exportReport';

/**
 * Export menu for a completed result. Renders nothing without a result,
 * so it is safe to drop into any page header.
 */
const ExportButton = ({ result, queryText }) => {
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState(null);
  const [model, setModel] = useState(null);
  const [row, setRow] = useState(null); // history row: supplies query text and timestamps when the result lacks them
  const ref = useRef(null);

  useEffect(() => {
    getSystemStats().then((s) => setModel(s?.llm_model || null)).catch(() => {});
  }, []);

  const queryId = result?.query_id;
  const needsRow = !!queryId && !queryText && !result?.query_text;
  useEffect(() => {
    if (!needsRow) return;
    let alive = true;
    listQueries({ limit: 200 })
      .then((d) => { if (alive) setRow((d?.queries || []).find((q) => q.query_id === queryId) || null); })
      .catch(() => {});
    return () => { alive = false; };
  }, [needsRow, queryId]);

  useEffect(() => {
    const onDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) setOpen(false);
    };
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey); };
  }, []);

  if (!result || !Array.isArray(result.results)) return null;

  const opts = { queryText: queryText || row?.query_text, model, createdAt: row?.created_at, completedAt: row?.completed_at };
  const item = { display: 'flex', alignItems: 'center', gap: '8px', width: '100%', padding: '0.6rem 0.9rem', background: 'transparent', border: 'none', color: 'var(--on-surface)', cursor: 'pointer', fontSize: '0.8rem', textAlign: 'left' };

  return (
    <div ref={ref} style={{ position: 'relative', display: 'inline-block' }}>
      <button className="icon-btn" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open}>
        <Download size={16} /> Export <ChevronDown size={14} />
      </button>
      {open && (
        <div role="menu" style={{ position: 'absolute', right: 0, top: 'calc(100% + 4px)', zIndex: 200, minWidth: '210px', background: 'var(--surface-container-high)', border: '1px solid var(--outline-variant-ghost)', borderRadius: '4px', boxShadow: '0 8px 24px rgba(0,0,0,0.4)' }}>
          <button role="menuitem" style={item} onClick={() => { downloadReportJSON(result, opts); setOpen(false); }}>
            <FileJson size={16} /> Download JSON
          </button>
          <button
            role="menuitem"
            style={item}
            onClick={() => {
              const ok = openPrintableReport(result, opts);
              setNotice(ok ? null : 'Pop-up blocked. Allow pop-ups for this site and try again.');
              setOpen(false);
            }}
          >
            <FileText size={16} /> Printable report (PDF)
          </button>
        </div>
      )}
      {notice && <div style={{ position: 'absolute', right: 0, top: '110%', fontSize: '0.7rem', color: 'var(--error)', whiteSpace: 'nowrap' }}>{notice}</div>}
    </div>
  );
};

export default ExportButton;
