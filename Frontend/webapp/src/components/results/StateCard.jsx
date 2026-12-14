import React from 'react';
import { Link } from 'react-router-dom';
import { Loader2, FileSearch, AlertTriangle, RefreshCw } from 'lucide-react';

/** Centered card for loading / empty / error states on the Results page. */
const StateCard = ({ kind = 'empty', title, message, actions = [], onRetry }) => {
  const Icon = kind === 'loading' ? Loader2 : kind === 'error' ? AlertTriangle : FileSearch;
  const color = kind === 'error' ? 'var(--error)' : 'var(--secondary)';
  return (
    <div className="results-card" role={kind === 'error' ? 'alert' : 'status'} style={{ alignItems: 'center', textAlign: 'center', padding: '3.5rem 2rem', maxWidth: '640px', margin: '3rem auto' }}>
      <Icon size={34} color={color} className={kind === 'loading' ? 'results-spinner' : undefined} />
      <h3 className="newsreader" style={{ fontSize: '1.6rem' }}>{title}</h3>
      {message && <p className="results-muted" style={{ maxWidth: '460px' }}>{message}</p>}
      {(actions.length > 0 || onRetry) && (
        <div className="state-actions" style={{ display: 'flex', gap: '1rem', marginTop: '0.5rem', flexWrap: 'wrap', justifyContent: 'center' }}>
          {onRetry && (
            <button type="button" className="btn-primary" onClick={onRetry} style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', margin: 0, minHeight: '2.75rem', padding: '0 1.5rem', fontSize: '0.9rem' }}>
              <RefreshCw size={15} /> Try again
            </button>
          )}
          {actions.map((a) => (
            <Link key={a.to} to={a.to} className={a.primary ? 'btn-primary' : 'btn-secondary'} style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', margin: 0, minHeight: '2.75rem', padding: '0 1.5rem', fontSize: '0.9rem' }}>
              {a.label}
            </Link>
          ))}
        </div>
      )}
    </div>
  );
};

export default StateCard;
