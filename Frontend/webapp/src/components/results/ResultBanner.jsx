import React from 'react';
import { CheckCircle2, Archive } from 'lucide-react';
import { formatSeconds, formatWhen } from './format';

/**
 * "Live result" only for a run that finished in this browser session.
 * Everything else is labelled as a recorded run with its date and duration.
 */
const ResultBanner = ({ live, when, processingMs, count }) => {
  const secs = formatSeconds(processingMs);
  if (live) {
    return (
      <div className="results-banner live" role="status">
        <CheckCircle2 size={15} />
        <strong>Live result</strong>
        <span className="sub">
          {count} precedents{secs ? ` · analysed in ${secs}` : ''} · just finished in this session
        </span>
      </div>
    );
  }
  const date = formatWhen(when);
  return (
    <div className="results-banner recorded" role="status">
      <Archive size={15} />
      <strong>Recorded run{date ? ` · ${date}` : ''}{secs ? ` · ${secs}` : ''}</strong>
      <span className="sub">Real pipeline output, stored when the query ran.</span>
    </div>
  );
};

export default ResultBanner;
