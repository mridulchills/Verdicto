import React, { useState, useEffect } from 'react';
import { Search, Menu, X } from 'lucide-react';
import { getSystemStats } from '../lib/apiClient';

const Topbar = ({ onSearch, onMenu, menuOpen }) => {
  const [stats, setStats] = useState(null);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    let alive = true;
    const load = () => getSystemStats()
      .then((s) => { if (alive) { setStats(s); setOffline(false); } })
      .catch(() => { if (alive) setOffline(true); });
    load();
    const t = setInterval(load, 15000);
    return () => { alive = false; clearInterval(t); };
  }, []);

  return (
    <header className="app-topbar" style={{ height: '72px', borderBottom: '1px solid var(--outline-variant-ghost)', padding: '0 2rem', display: 'flex', alignItems: 'center', justifyContent: 'space-between', backgroundColor: 'var(--surface)', flexShrink: 0 }}>
      {/* Search and Context info */}
      <div className="topbar-inner" style={{ display: 'flex', alignItems: 'center', gap: '3rem' }}>
        <button type="button" className="icon-btn nav-toggle" onClick={onMenu} aria-label={menuOpen ? 'Close navigation' : 'Open navigation'} aria-expanded={!!menuOpen}>
          {menuOpen ? <X size={18} /> : <Menu size={18} />}
        </button>

        {/* Global Search */}
        <div className="topbar-search" style={{ position: 'relative', width: '300px' }}>
          <Search size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--on-surface-variant)' }} />
          <input 
            className="docket-input" 
            readOnly
            id="global-search" name="global-search" aria-label="Open the command palette"
            placeholder="Jump to a page or past run…  ⌘K"
            onClick={onSearch}
            onFocus={onSearch}
            style={{ 
               paddingLeft: '2.5rem', 
               paddingRight: '1rem', 
               height: '36px', 
               backgroundColor: 'var(--surface-container-lowest)', 
               border: '1px solid var(--outline-variant-ghost)', 
               borderRadius: '4px',
               fontSize: '0.875rem',
               cursor: 'pointer'
            }}
          />
        </div>

        <div className="topbar-extra" style={{ width: '1px', height: '32px', backgroundColor: 'var(--outline-variant-ghost)' }}></div>

        <div className="topbar-extra">
          <span style={{ color: 'var(--on-surface-variant)', fontSize: '0.75rem', fontWeight: 600 }}>VERDICTO ENGINE</span>
          <div className="newsreader" style={{ fontSize: '1.25rem', marginTop: '2px', color: 'var(--on-surface)' }}>Multi-Agent Legal Research</div>
        </div>
        
        <div className="topbar-extra" style={{ display: 'flex', gap: '1rem' }}>
          <div className="chip status-chip running" style={offline ? { color: 'var(--error)' } : undefined}>
            <span className="dot"></span> {offline ? 'OFFLINE' : (stats ? 'ONLINE' : 'CONNECTING')}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <span style={{ fontSize: '0.65rem', color: 'var(--tertiary)' }}>CASES</span>
            <span style={{ fontSize: '0.875rem', fontWeight: 700, fontFamily: 'monospace' }}>{typeof stats?.total_cases === 'number' ? stats.total_cases.toLocaleString() : '—'}</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <span style={{ fontSize: '0.65rem', color: 'var(--tertiary)' }}>VECTORS</span>
            <span style={{ fontSize: '0.875rem', fontWeight: 700, fontFamily: 'monospace', color: 'var(--secondary)' }}>{typeof stats?.faiss_index_size === 'number' ? stats.faiss_index_size.toLocaleString() : '—'}</span>
          </div>
        </div>
      </div>

    </header>
  );
};

export default Topbar;
