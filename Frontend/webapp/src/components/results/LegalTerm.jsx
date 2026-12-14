import React from 'react';

/** Hover tooltip that explains a legal term in plain English. */
const LegalTerm = ({ term, definition }) => (
  <span className="legal-term-tooltip" tabIndex={0} style={{ cursor: 'help', borderBottom: '1px dashed currentColor', position: 'relative', display: 'inline-block' }}>
    {term}
    <span
      className="tooltip-text"
      style={{ visibility: 'hidden', width: 'min(250px, 70vw)', backgroundColor: 'var(--surface-container-highest)', color: 'var(--on-surface)', textAlign: 'left', borderRadius: '4px', padding: '0.75rem', position: 'absolute', zIndex: 20, bottom: '125%', left: '50%', transform: 'translateX(-50%)', opacity: 0, transition: 'opacity 0.2s', fontSize: '0.75rem', fontWeight: 'normal', fontFamily: 'sans-serif', textTransform: 'none', letterSpacing: 'normal', border: '1px solid var(--outline-variant-ghost)', boxShadow: '0 4px 6px rgba(0,0,0,0.3)' }}
    >
      <strong>{term}</strong>: {definition}
    </span>
  </span>
);

export default LegalTerm;
