import React, { useState, useEffect } from 'react';
import { Outlet, useNavigate, useLocation } from 'react-router-dom';
import Sidebar from './Sidebar';
import Topbar from './Topbar';
import { Map, Cpu, FileText, Activity, MessageSquare, FolderArchive, Clock } from 'lucide-react';
import { listQueries } from '../lib/apiClient';
import { questionLabel } from '../lib/questionDisplay';
import '../index.css';

const NAV_ENTRIES = [
  { label: 'New Analysis', to: '/', icon: FileText, color: 'var(--tertiary)' },
  { label: 'Active Jobs', to: '/progress', icon: Activity, color: 'var(--agent-planner)' },
  { label: 'Results Dashboard', to: '/results', icon: Map, color: 'var(--agent-weighting)' },
  { label: 'Debate Explorer', to: '/debate', icon: MessageSquare, color: 'var(--agent-debate)' },
  { label: 'Past Cases', to: '/past-cases', icon: FolderArchive, color: 'var(--tertiary)' },
  { label: 'System Observability', to: '/system', icon: Cpu, color: 'var(--agent-scheduler)' },
  { label: 'Compare Modes', to: '/experiments', icon: Cpu, color: 'var(--agent-scheduler)' },
  { label: 'Local Workspace', to: '/profile', icon: FileText, color: 'var(--tertiary)' },
];

const truncate = (t, n = 90) => (t && t.length > n ? `${t.slice(0, n - 1)}…` : t);

const CommandPalette = ({ isOpen, onClose }) => (isOpen ? <PaletteBody onClose={onClose} /> : null);

// Mounted only while open, so its filter and recent list reset every time.
const PaletteBody = ({ onClose }) => {
  const navigate = useNavigate();
  const [filter, setFilter] = useState('');
  const [recent, setRecent] = useState(null); // null = loading, [] = none/unavailable

  useEffect(() => {
    let alive = true;
    listQueries({ limit: 8 })
      .then(res => { if (alive) setRecent(Array.isArray(res?.queries) ? res.queries.filter(q => q.status === 'complete') : []); })
      .catch(() => { if (alive) setRecent([]); });
    return () => { alive = false; };
  }, []);

  const needle = filter.trim().toLowerCase();
  const navItems = NAV_ENTRIES.filter(e => !needle || e.label.toLowerCase().includes(needle));
  const recentItems = (recent || []).filter(q => !needle || (q.query_text || '').toLowerCase().includes(needle));

  return (
    <div className="cmd-k-overlay" onClick={onClose}>
      <div className="cmd-k-palette" onClick={e => e.stopPropagation()}>
        <input
          autoFocus
          id="cmdk-filter"
          name="cmdk-filter"
          className="cmd-k-input"
          placeholder="Go to a page or open a recent analysis…"
          value={filter}
          onChange={e => setFilter(e.target.value)}
        />
        <div style={{ paddingBottom: '1rem', maxHeight: '340px', overflowY: 'auto' }}>
          {navItems.length > 0 && <div className="cmd-k-category">Go to</div>}
          {navItems.map(({ label, to, icon, color }) => (
            <div key={to} className="cmd-k-item" role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') { navigate(to); onClose(); } }} onClick={() => { navigate(to); onClose(); }}>
              {React.createElement(icon, { size: 16, style: { color } })} {label}
            </div>
          ))}

          <div className="cmd-k-category">Recent analyses</div>
          {recent === null && <div className="cmd-k-item" style={{ opacity: 0.6, cursor: 'default' }}>Loading...</div>}
          {recent !== null && recentItems.length === 0 && (
            <div className="cmd-k-item" style={{ opacity: 0.6, cursor: 'default' }}>
              {needle ? 'No matching analyses' : 'No completed analyses yet'}
            </div>
          )}
          {recentItems.map(q => (
            <div key={q.query_id} className="cmd-k-item" role="button" tabIndex={0} onKeyDown={(e) => { if (e.key === 'Enter') { navigate(`/results/${q.query_id}`); onClose(); } }} title={questionLabel(q.query_text)}
              onClick={() => { navigate(`/results/${q.query_id}`); onClose(); }}>
              <Clock size={16} style={{ color: 'var(--agent-weighting)', flexShrink: 0 }}/> {truncate(questionLabel(q.query_text))}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

const Layout = () => {
  const [cmdKAux, setCmdKAux] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const { pathname } = useLocation();
  const [seenPath, setSeenPath] = useState(pathname);
  // Phone drawer closes after every navigation (adjusted during render, not in an effect).
  if (seenPath !== pathname) { setSeenPath(pathname); setNavOpen(false); }

  useEffect(() => {
    const down = (e) => {
      if (e.key === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setCmdKAux((open) => !open);
      }
      if (e.key === 'Escape') { setCmdKAux(false); setNavOpen(false); }
    };

    document.addEventListener('keydown', down);
    return () => document.removeEventListener('keydown', down);
  }, []);

  return (
    <div className="app-layout" style={{ display: 'flex', minHeight: '100vh', backgroundColor: 'var(--background)' }}>
      <a href="#main-content" className="skip-link">Skip to content</a>
      <Sidebar open={navOpen} />
      <div className={`nav-backdrop ${navOpen ? 'open' : ''}`} onClick={() => setNavOpen(false)} aria-hidden="true" />
      <div className="app-col" style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', height: '100vh' }}>
        <Topbar onSearch={() => setCmdKAux(true)} onMenu={() => setNavOpen((o) => !o)} menuOpen={navOpen} />
        <main id="main-content" tabIndex={-1} className="app-main" style={{ outline: 'none', flex: 1, overflowY: 'auto', padding: '2rem 3rem' }}>
          <Outlet />
        </main>
      </div>
      <CommandPalette isOpen={cmdKAux} onClose={() => setCmdKAux(false)} />
    </div>
  );
};

export default Layout;
