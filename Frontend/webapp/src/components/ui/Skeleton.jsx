import React from 'react';

/** Grey pulsing placeholder lines/blocks shown while a page fetches. `rows` blocks of `height` px. */
const Skeleton = ({ rows = 3, height = 72, label = 'Loading' }) => (
  <div className="skeleton-stack" role="status" aria-label={label} aria-busy="true">
    {Array.from({ length: rows }, (_, i) => (
      <div key={i} className="skeleton" style={{ height, width: i % 3 === 2 ? '70%' : '100%' }} />
    ))}
  </div>
);

export default Skeleton;
