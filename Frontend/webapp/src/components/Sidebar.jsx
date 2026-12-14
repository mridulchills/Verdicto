import React, { useState, useEffect } from 'react';
import { NavLink } from 'react-router-dom';
import { 
  FileText, Activity, Clock, MessageSquare, 
  Settings, Server, Navigation, FolderArchive, Microscope, User
} from 'lucide-react';
import { getHealthStatus, getSystemStats, listQueries } from '../lib/apiClient';

const POLL_MS = 5000;

// Live system status for the footer. Every field is optional: a missing value shows a neutral "-".
const useSystemStatus = () => {
  const [state, setState] = useState({ loaded: false, health: null, stats: null, active: null });
  useEffect(() => {
    let alive = true;
    const load = async () => {
      const [h, st, q] = await Promise.allSettled([getHealthStatus(), getSystemStats(), listQueries({ limit: 20 })]);
      if (!alive) return;
      setState({
        loaded: true,
        health: h.status === 'fulfilled' ? h.value : null,
        stats: st.status === 'fulfilled' ? st.value : null,
        active: q.status === 'fulfilled' && Array.isArray(q.value?.queries)
          ? q.value.queries.filter(x => x.status === 'processing').length
          : null,
      });
    };
    load();
    const t = setInterval(load, POLL_MS);
    return () => { alive = false; clearInterval(t); };
  }, []);
  return state;
};

const GOOD = 'var(--secondary)';
const BAD = 'var(--error)';
const MUTED = 'var(--on-surface-variant)';

const describeLlm = (health, loaded) => {
  if (!loaded) return { text: 'Checking...', color: MUTED };
  if (!health) return { text: 'API offline', color: BAD };
  const llm = health.llm;
  if (!llm || typeof llm !== 'object') return { text: '-', color: MUTED };
  const model = typeof llm.model === 'string' ? llm.model.replace(/-instruct$/, '') : 'LLM';
  if (llm.reachable === false) return { text: 'Unreachable', color: BAD };
  if (llm.reachable === true && llm.loaded === false) return { text: `${model} idle`, color: MUTED };
  if (llm.reachable === true) return { text: `${model} ready`, color: GOOD };
  return { text: model, color: MUTED };
};

const describeIndex = (health, stats, loaded) => {
  if (!loaded) return { text: 'Checking...', color: MUTED };
  if (!health) return { text: 'API offline', color: BAD };
  const size = stats?.faiss_index_size;
  if (health.faiss === 'loaded') {
    return { text: typeof size === 'number' ? `${size.toLocaleString()} vectors` : 'Loaded', color: GOOD };
  }
  return { text: health.faiss ? String(health.faiss) : '-', color: health.faiss ? BAD : MUTED };
};

const Sidebar = ({ open = false }) => {
  const { loaded, health, stats, active } = useSystemStatus();
  const llm = describeLlm(health, loaded);
  const index = describeIndex(health, stats, loaded);
  const jobs = active == null ? { text: '-', color: MUTED } : { text: String(active), color: active > 0 ? 'var(--primary)' : MUTED };
  return (
    <aside className={`sidebar ${open ? 'open' : ''}`} style={{ display: 'flex', flexDirection: 'column', height: '100vh', width: '280px', backgroundColor: 'var(--surface-container-lowest)', borderRight: '1px solid var(--outline-variant-ghost)', padding: '1.5rem', flexShrink: 0, overflow: 'hidden' }}>
      {/* Product Logo / Name */}
      <div style={{ paddingBottom: '1.5rem', borderBottom: '1px solid var(--outline-variant-ghost)', marginBottom: '1rem', flexShrink: 0 }}>
        <h1 className="newsreader" style={{ fontSize: '1.5rem', color: 'var(--primary)', letterSpacing: '-0.02em', display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Navigation size={24} style={{ color: 'var(--secondary)' }}/>
          Verdicto
        </h1>
        <div style={{ fontSize: '0.75rem', color: 'var(--on-surface-variant)', marginTop: '4px' }}>Multi-Agent Strategy Engine</div>
      </div>

      {/* Navigation */}
      <nav style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', flex: 1, minHeight: 0, overflowY: 'auto' }}>
        <div style={{ fontSize: '0.65rem', color: 'var(--on-surface-variant)', fontWeight: 700, margin: '0.5rem 0 0.25rem 0.5rem', letterSpacing: '0.05em' }}>MAIN WORKSPACE</div>
        <NavLink to="/" className={({isActive}) => `nav-link ${isActive ? 'active' : ''}`}>
          <FileText size={18} /> New Case Analysis
        </NavLink>
        <NavLink to="/progress" className={({isActive}) => `nav-link ${isActive ? 'active' : ''}`}>
          <Activity size={18} /> Active Jobs
        </NavLink>
        <NavLink to="/results" className={({isActive}) => `nav-link ${isActive ? 'active' : ''}`}>
          <Clock size={18} /> Results Dashboard
        </NavLink>
        <NavLink to="/debate" className={({isActive}) => `nav-link ${isActive ? 'active' : ''}`}>
          <MessageSquare size={18} /> Debate Explorer
        </NavLink>
        <NavLink to="/past-cases" className={({isActive}) => `nav-link ${isActive ? 'active' : ''}`}>
          <FolderArchive size={18} /> Past Cases
        </NavLink>
        
        <div style={{ fontSize: '0.65rem', color: 'var(--on-surface-variant)', fontWeight: 700, margin: '1rem 0 0.25rem 0.5rem', letterSpacing: '0.05em' }}>ADVANCED / SETTINGS</div>
        <NavLink to="/system" className={({isActive}) => `nav-link ${isActive ? 'active' : ''}`}>
          <Server size={18} /> System Observability
        </NavLink>
        <NavLink to="/experiments" className={({isActive}) => `nav-link ${isActive ? 'active' : ''}`}>
          <Microscope size={18} /> Compare Modes
        </NavLink>
        <NavLink to="/profile" className={({isActive}) => `nav-link ${isActive ? 'active' : ''}`}>
          <User size={18} /> Local Workspace
        </NavLink>
      </nav>

      {/* Footer System Health */}
      <div className="system-health" style={{ padding: '1rem', background: 'var(--surface-container-low)', borderRadius: '4px', display: 'flex', flexDirection: 'column', gap: '8px', flexShrink: 0, marginTop: '0.75rem' }}>
        <div style={{ fontSize: '0.75rem', color: 'var(--tertiary)' }}>SYSTEM STATUS</div>
        <div className="health-stat">
          <span>LLM</span>
          <span style={{ color: llm.color }}>{llm.text}</span>
        </div>
        <div className="health-stat">
          <span>Retrieval Index</span>
          <span style={{ color: index.color }}>{index.text}</span>
        </div>
        <div className="health-stat">
          <span>Jobs Running</span>
          <span style={{ color: jobs.color }}>{jobs.text}</span>
        </div>
      </div>
    </aside>
  );
};

export default Sidebar;
