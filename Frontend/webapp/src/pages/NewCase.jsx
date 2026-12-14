import React, { useState, useRef, useEffect } from 'react';
import { Upload, FileText, CheckCircle2, Zap, Play, Trash2, File as FileIcon, Lightbulb, Gauge, SlidersHorizontal, ChevronDown, ChevronUp } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { extractFileText } from '../lib/apiClient';
import { RUN_ESTIMATE } from '../components/results/format';
import { DOMAINS, NO_FILTERS, YEAR_MAX, YEAR_MIN, describeFilters, isFiltered, toApiFilters } from '../lib/filters';

const YEARS = Array.from({ length: YEAR_MAX - YEAR_MIN + 1 }, (_, i) => YEAR_MIN + i);

const MIN_CHARS = 15;
const MAX_CHARS = 5000; // the API rejects longer queries

// Demo queries — real questions from the Supreme Court corpus domains the engine is built for.
const EXAMPLE_QUERIES = [
  { label: 'Arbitration · group of companies', text: 'Can a company that never signed the arbitration agreement be joined to the arbitration because it belongs to the same corporate group as the signatory?' },
  { label: 'Criminal · circumstantial evidence', text: 'In a conviction based purely on circumstantial evidence, how complete must the chain of circumstances be, and can the court convict if the chain has a gap?' },
  { label: 'Constitutional · demonetisation', text: "Was the Central Government's decision to demonetise high-value currency notes valid, and was the procedure under the RBI Act followed?" },
];

const MODES = [
  { key: 'full', title: 'Full analysis', hint: `with debate, ${RUN_ESTIMATE.full}`, icon: Gauge, enableDebate: true },
  { key: 'fast', title: 'Fast', hint: `no debate, ${RUN_ESTIMATE.fast}`, icon: Zap, enableDebate: false },
];

const NewCasePage = () => {
  const navigate = useNavigate();
  const [modalOpen, setModalOpen] = useState(false);
  const [uploadStatus, setUploadStatus] = useState('idle'); // idle, dragging, scanning, complete
  const [mode, setMode] = useState('full');
  const [files, setFiles] = useState([]);
  const [queryText, setQueryText] = useState('');
  const [submitError, setSubmitError] = useState(null);
  const [filters, setFilters] = useState(NO_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);
  
  const fileInputRef = useRef(null);
  const dialogRef = useRef(null);
  const openerRef = useRef(null);

  // Upload dialog: move focus in on open, keep Tab inside it, give focus back on close.
  useEffect(() => {
    if (!modalOpen) return undefined;
    openerRef.current = document.activeElement;
    const first = dialogRef.current?.querySelector('button, [tabindex="0"]');
    (first || dialogRef.current)?.focus();
    return () => { openerRef.current?.focus?.(); };
  }, [modalOpen]);
  const trapTab = (e) => {
    if (e.key !== 'Tab' || !dialogRef.current) return;
    const items = [...dialogRef.current.querySelectorAll('button:not([disabled]), [tabindex="0"]')];
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    if (e.shiftKey && (document.activeElement === first || !dialogRef.current.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  };

  const handleFileChange = async (e) => {
    if (e.target.files && e.target.files.length > 0) {
      const selectedFiles = Array.from(e.target.files);
      const newFiles = selectedFiles.map(f => ({ 
        name: f.name, 
        size: (f.size / 1024).toFixed(1) + ' KB',
        rawFile: f
      }));
      setFiles([...files, ...newFiles]);
      setUploadStatus('scanning');
      setSubmitError(null);
      
      // Real file reading and extraction using backend endpoint
      try {
        const result = await extractFileText(selectedFiles[0]);
        setUploadStatus('complete');
        if (!queryText) {
          const truncatedText = result.text.length > 3000 ? result.text.substring(0, 3000) + '... (truncated)' : result.text;
          setQueryText(`Analysis request for uploaded document: ${selectedFiles[0].name}.\n\nExtracted Facts:\n${truncatedText}\n\nPlease perform a comprehensive legal research on the issues mentioned above.`);
        }
      } catch (err) {
        console.error("Extraction error:", err);
        // A file that could not be read must not stay listed as "Successfully Extracted".
        setFiles(files);
        setUploadStatus(files.length > 0 ? 'complete' : 'idle');
        setSubmitError(err.message || "Failed to extract text from document");
      }
    }
  };

  const trimmedLen = queryText.trim().length;
  const validationError = trimmedLen === 0 ? null
    : trimmedLen < MIN_CHARS ? `Too short — describe the legal question in at least ${MIN_CHARS} characters (${trimmedLen} so far).`
    : queryText.length > MAX_CHARS ? `Too long — ${queryText.length.toLocaleString()} characters; the limit is ${MAX_CHARS.toLocaleString()}. Shorten the text or keep only the key facts.`
    : null;
  const canSubmit = trimmedLen >= MIN_CHARS && queryText.length <= MAX_CHARS;

  const startAnalysis = () => {
    if (!canSubmit) return;
    // Clear any stale active query so ProgressDashboard starts fresh
    localStorage.removeItem('verdicto_active_query');
    localStorage.removeItem('verdicto_active_query_text');
    localStorage.removeItem('verdicto_active_debate');
    const selected = MODES.find(m => m.key === mode) || MODES[0];
    navigate('/progress', { state: { queryText: queryText.trim(), options: { enable_debate: selected.enableDebate }, filters: toApiFilters(filters) } });
  };

  // Cmd/Ctrl+Enter submits from anywhere on this page; Esc closes the upload dialog.
  const submitRef = useRef(startAnalysis);
  useEffect(() => { submitRef.current = startAnalysis; });
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submitRef.current(); }
      if (e.key === 'Escape') setModalOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const setYear = (which, value) => setFilters((f) => {
    const n = { ...f, [which]: Number(value) };
    if (n.yearFrom > n.yearTo) { if (which === 'yearFrom') n.yearTo = n.yearFrom; else n.yearFrom = n.yearTo; }
    return n;
  });
  const activeFilters = describeFilters(toApiFilters(filters));

  const handleDrop = (e) => {
    e.preventDefault();
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleFileChange({ target: { files: e.dataTransfer.files } });
    }
  };

  const removeFile = (idx, e) => {
    e.stopPropagation();
    const newF = [...files];
    newF.splice(idx, 1);
    setFiles(newF);
    if (newF.length === 0) setUploadStatus('idle');
  };

  return (
    <div className="nc-wrap" style={{ display: 'flex', gap: '2rem', height: '100%' }}>
      {/* Upload Modal Overlay */}
      {modalOpen && (
        <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="Upload case files" onKeyDown={trapTab} onClick={(e) => { if (e.target === e.currentTarget) setModalOpen(false); }} style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(11, 19, 38, 0.8)', backdropFilter: 'blur(8px)', zIndex: 1000, display: 'flex', justifyContent: 'center', alignItems: 'center' }}>
          <div className="insight-card" style={{ width: 'min(600px, 92vw)', maxHeight: '90vh', overflowY: 'auto', backgroundColor: 'var(--surface-container-high)', border: '1px solid var(--outline-variant-ghost)', padding: '2rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '1.5rem' }}>
               <h3 className="newsreader" style={{ fontSize: '1.5rem' }}>Upload Case Files</h3>
               <button className="icon-btn" style={{ border: 'none' }} aria-label="Close upload dialog" onClick={() => setModalOpen(false)}>&times;</button>
            </div>
            
 {submitError && <p style={{ color: 'var(--error)', fontSize: '0.85rem', margin: '0 0 1rem' }}>{submitError}</p>}
            <input 
               type="file" 
               multiple 
               ref={fileInputRef} id="case-files" name="case-files" 
               style={{ display: 'none' }} 
               onChange={handleFileChange}
               accept=".pdf,.docx,.txt"
            />
            
            <div 
               onDragOver={(e) => { e.preventDefault(); setUploadStatus('dragging'); }}
               onDragLeave={() => setUploadStatus(files.length > 0 ? 'complete' : 'idle')}
               onDrop={handleDrop}
               style={{ border: `2px dashed ${uploadStatus === 'dragging' ? 'var(--primary)' : 'var(--outline-variant-ghost)'}`, borderRadius: '8px', padding: '3rem 2rem', textAlign: 'center', backgroundColor: uploadStatus === 'dragging' ? 'rgba(190, 198, 224, 0.05)' : 'var(--surface-container-lowest)', transition: 'all 0.2s', cursor: 'pointer' }}
               role="button" tabIndex={0} aria-label="Choose files to upload"
               onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); fileInputRef.current?.click(); } }}
               onClick={() => uploadStatus !== 'scanning' && fileInputRef.current?.click()}
            >
              {(uploadStatus === 'idle' || uploadStatus === 'dragging') && files.length === 0 ? (
                <>
                  <Upload size={32} style={{ color: 'var(--tertiary)', marginBottom: '1rem', opacity: 0.8, alignSelf: 'center', margin: '0 auto 1rem' }}/>
                  <p className="body-md" style={{ color: 'var(--on-surface)', marginBottom: '0.25rem', fontWeight: 600 }}>Drag and drop files here</p>
                  <p style={{ fontSize: '0.75rem', color: 'var(--on-surface-variant)', marginBottom: '1.5rem' }}>Supports PDF, DOCX, TXT (Multiple Files Allowed)</p>
                  <button className="btn-secondary" onClick={(e) => { e.stopPropagation(); fileInputRef.current?.click(); }}>Browse Files</button>
                </>
              ) : uploadStatus === 'scanning' ? (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1rem' }}>
                   <div style={{ width: '40px', height: '40px', border: '3px solid var(--surface)', borderTop: '3px solid var(--primary)', borderRadius: '50%', animation: 'spin 1s linear infinite' }} />
                   <p className="body-md" style={{ color: 'var(--primary)', fontWeight: 600 }}>Scanning & Parsing Documents...</p>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '1rem', width: '100%' }}>
                   <CheckCircle2 size={40} style={{ color: '#4ade80' }}/>
                   <p className="body-md" style={{ color: '#4ade80', fontWeight: 600, marginBottom: '0.25rem' }}>Successfully Extracted {files.length} Document{files.length > 1 ? 's' : ''}</p>
                   
                   <div style={{ width: '100%', marginTop: '1rem', textAlign: 'left', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                      {files.map((f, i) => (
                        <div key={i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'var(--surface-container)', padding: '0.75rem 1rem', borderRadius: '4px' }}>
                           <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                             <FileIcon size={16} style={{ color: 'var(--tertiary)' }}/>
                             <span style={{ fontSize: '0.875rem', color: 'var(--on-surface)' }}>{f.name}</span>
                             <span style={{ fontSize: '0.7rem', color: 'var(--on-surface-variant)' }}>({f.size})</span>
                           </div>
                           <button type="button" className="icon-btn" style={{ border: 'none', padding: '0.25rem', color: 'var(--error)' }} aria-label={`Remove ${f.name}`} onClick={(e) => removeFile(i, e)}><Trash2 size={16} /></button>
                        </div>
                      ))}
                   </div>
                   
                   <button className="btn-secondary" style={{ marginTop: '1.5rem' }} onClick={(e) => { e.stopPropagation(); fileInputRef.current?.click(); }}>+ Add More Files</button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Left Panel — Editor */}
      <div className="nc-left" style={{ flex: '0 0 65%', minWidth: 0, display: 'flex', flexDirection: 'column', gap: '1.5rem' }}>
        <h2 className="newsreader" style={{ fontSize: '2.5rem', display: 'flex', alignItems: 'center', gap: '12px', color: 'var(--on-surface)' }}>
          <FileText size={28} style={{ color: 'var(--primary)' }}/> Initialize Analysis
        </h2>
        <div style={{ flex: 1, backgroundColor: 'var(--surface-container-lowest)', borderRadius: '4px', border: '1px solid var(--surface-container)', display: 'flex', flexDirection: 'column', position: 'relative' }}>
          
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '1rem 1.5rem', borderBottom: '1px solid var(--surface-container-high)', backgroundColor: 'var(--surface-container-low)' }}>
             <span style={{ fontSize: '0.75rem', color: 'var(--on-surface-variant)', fontWeight: 700, letterSpacing: '0.05em' }}>CASE INPUT WORKSPACE</span>
             <button className="btn-secondary" style={{ padding: '0.5rem 1rem', display: 'flex', alignItems: 'center', gap: '8px' }} onClick={() => setModalOpen(true)}>
               <Upload size={14}/> {files.length > 0 ? `Manage ${files.length} ${files.length === 1 ? 'File' : 'Files'}` : 'Upload Documents'}
             </button>
          </div>
          
          <textarea id="case-query" name="case-query"
            className="docket-input"
            value={queryText}
            placeholder="Type or paste case facts, legal queries, or constraints here. Alternatively, upload documents to auto-extract the factual matrix."
            style={{ flex: 1, border: 'none', backgroundColor: 'transparent', resize: 'none', padding: '1.5rem', fontSize: '0.875rem', lineHeight: '1.8' }}
            onChange={(e) => { setQueryText(e.target.value); setSubmitError(null); }}
          />
          <div style={{ padding: '0.5rem 1.5rem 0', borderTop: '1px solid var(--surface-container-high)' }}>
            <button type="button" className="filters-toggle" aria-expanded={filtersOpen} aria-controls="search-filters" onClick={() => setFiltersOpen((o) => !o)}>
              <SlidersHorizontal size={14} /> FILTERS
              {isFiltered(filters) && <span className="chip filter-chip">{activeFilters}</span>}
              {filtersOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </button>
          </div>
          {filtersOpen && (
            <div className="filters-panel" id="search-filters" style={{ borderTop: 'none' }}>
              <label>FROM YEAR
                <select id="filter-year-from" name="filter-year-from" value={filters.yearFrom} onChange={(e) => setYear('yearFrom', e.target.value)}>
                  {YEARS.map((y) => <option key={y} value={y}>{y}</option>)}
                </select>
              </label>
              <label>TO YEAR
                <select id="filter-year-to" name="filter-year-to" value={filters.yearTo} onChange={(e) => setYear('yearTo', e.target.value)}>
                  {YEARS.map((y) => <option key={y} value={y}>{y}</option>)}
                </select>
              </label>
              <label>LEGAL DOMAIN
                <select id="filter-domain" name="filter-domain" value={filters.domain} onChange={(e) => setFilters((f) => ({ ...f, domain: e.target.value }))}>
                  <option value="">Any domain</option>
                  {DOMAINS.map((d) => <option key={d} value={d}>{d[0].toUpperCase() + d.slice(1)}</option>)}
                </select>
              </label>
              {isFiltered(filters) && <button type="button" className="link-btn" style={{ fontSize: '0.8rem', paddingBottom: '0.5rem' }} onClick={() => setFilters(NO_FILTERS)}>Reset filters</button>}
              <p className="filters-note">The corpus covers {YEAR_MIN}–{YEAR_MAX}. Filters are sent with the question and shown on the Progress and Results pages.</p>
            </div>
          )}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '1rem', padding: '0.6rem 1.5rem', borderTop: '1px solid var(--surface-container-high)', fontSize: '0.75rem' }}>
            <span role={validationError || submitError ? 'alert' : undefined} style={{ color: (validationError || submitError) ? 'var(--error)' : 'var(--on-surface-variant)' }}>
              {submitError || validationError || `Ask a specific legal question, or paste case facts. ${MIN_CHARS}–${MAX_CHARS.toLocaleString()} characters.`}
            </span>
            <span style={{ color: queryText.length > MAX_CHARS ? 'var(--error)' : 'var(--on-surface-variant)', fontFamily: 'monospace', whiteSpace: 'nowrap' }}>
              {queryText.length.toLocaleString()} / {MAX_CHARS.toLocaleString()}
            </span>
          </div>
        </div>
      </div>

      {/* Right Panel — how to run it */}
      <div className="nc-right" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: '1rem' }}>
        <div className="insight-card" style={{ flex: 1, padding: '0', overflow: 'hidden', display: 'flex', flexDirection: 'column', border: '1px solid var(--surface-container-highest)' }}>
          <div style={{ padding: '1.5rem', borderBottom: '1px solid var(--surface-container)', backgroundColor: 'var(--primary-container)', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Gauge size={18} style={{ color: 'var(--primary)' }}/>
            <span style={{ fontSize: '0.875rem', fontWeight: 600, color: 'var(--primary)' }}>Analysis Mode</span>
          </div>
          <div style={{ padding: '1.25rem 1.5rem', display: 'flex', flexDirection: 'column', gap: '0.75rem' }} role="radiogroup" aria-label="Analysis mode">
            {MODES.map(m => {
              const Icon = m.icon;
              const selected = mode === m.key;
              return (
                <button key={m.key} type="button" role="radio" aria-checked={selected} onClick={() => setMode(m.key)}
                  style={{ textAlign: 'left', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '12px', padding: '0.85rem 1rem', borderRadius: '6px', color: 'var(--on-surface)', backgroundColor: selected ? 'rgba(190, 198, 224, 0.08)' : 'var(--surface-container-lowest)', border: `1px solid ${selected ? 'var(--primary)' : 'var(--outline-variant-ghost)'}`, transition: 'all 0.2s' }}>
                  <Icon size={18} style={{ color: selected ? 'var(--primary)' : 'var(--tertiary)', flexShrink: 0 }}/>
                  <span>
                    <span style={{ display: 'block', fontSize: '0.9rem', fontWeight: 600 }}>{m.title}</span>
                    <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--on-surface-variant)' }}>{m.hint}</span>
                  </span>
                </button>
              );
            })}
            <p style={{ fontSize: '0.75rem', color: 'var(--on-surface-variant)', margin: 0, lineHeight: 1.5 }}>
              {mode === 'full'
                ? 'Runs every step, including the language-model debate on the top precedents and an AI controller that re-checks weak results.'
                : 'Skips the debate stage and returns ranked precedents quickly. A fixed rule, not the AI controller, re-checks weak results. The debate view will be empty.'}
            </p>
          </div>

          <div style={{ padding: '1rem 1.5rem 0.5rem', borderTop: '1px solid var(--surface-container)', display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Lightbulb size={16} style={{ color: 'var(--secondary)' }}/>
            <span style={{ fontSize: '0.75rem', fontWeight: 700, letterSpacing: '0.05em', color: 'var(--on-surface-variant)' }}>TRY AN EXAMPLE</span>
          </div>
          <div style={{ padding: '0.5rem 1.5rem 1.5rem', display: 'flex', flexDirection: 'column', gap: '0.5rem', overflowY: 'auto' }}>
            {EXAMPLE_QUERIES.map(ex => (
              <button key={ex.label} type="button" onClick={() => { setQueryText(ex.text); setSubmitError(null); }}
                style={{ textAlign: 'left', cursor: 'pointer', padding: '0.7rem 0.9rem', borderRadius: '6px', backgroundColor: 'var(--surface-container-lowest)', border: '1px solid var(--outline-variant-ghost)', color: 'var(--on-surface)' }}>
                <span style={{ display: 'block', fontSize: '0.7rem', color: 'var(--secondary)', fontWeight: 700, letterSpacing: '0.04em', marginBottom: '2px' }}>{ex.label}</span>
                <span style={{ fontSize: '0.8rem', lineHeight: 1.45, color: 'var(--on-surface-variant)', display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{ex.text}</span>
              </button>
            ))}
          </div>
        </div>

        <button
           className="btn-primary"
           disabled={!canSubmit}
           style={{ margin: 0, padding: '1.25rem', fontSize: '1.125rem', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '12px', opacity: canSubmit ? 1 : 0.5, cursor: canSubmit ? 'pointer' : 'not-allowed' }}
           onClick={startAnalysis}
        >
          Begin {mode === 'fast' ? 'Fast' : 'Multi-Agent'} Analysis <Play fill="currentColor" size={16}/>
        </button>
        <p style={{ margin: 0, textAlign: 'center', fontSize: '0.72rem', color: 'var(--on-surface-variant)' }}>Shortcut: <kbd>⌘</kbd>/<kbd>Ctrl</kbd> + <kbd>Enter</kbd></p>
      </div>
      <style>{`
        @keyframes spin { 100% { transform: rotate(360deg); } }
      `}</style>
    </div>
  );
};

export default NewCasePage;
