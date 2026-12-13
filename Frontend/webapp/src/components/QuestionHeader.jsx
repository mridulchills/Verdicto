import { useLayoutEffect, useRef, useState } from 'react';
import { FileText } from 'lucide-react';
import { parseQuestion } from '../lib/questionDisplay';

const clamp = (lines) => ({ display: '-webkit-box', WebkitLineClamp: lines, WebkitBoxOrient: 'vertical', overflow: 'hidden' });

// Clamps text to `lines`, and shows a toggle only when the text really overflows.
const Clamped = ({ text, lines = 3, className, style, moreLabel, lessLabel }) => {
  const ref = useRef(null);
  const [open, setOpen] = useState(false);
  const [overflows, setOverflows] = useState(false);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || open) return undefined;
    const measure = () => {
      // Chrome's line-clamp hides the overflow from scrollHeight, so measure the unclamped height.
      const clamped = el.clientHeight;
      const saved = el.getAttribute('style');
      el.style.webkitLineClamp = 'unset';
      el.style.display = 'block';
      el.style.overflow = 'visible';
      const full = el.scrollHeight;
      el.setAttribute('style', saved || '');
      setOverflows(full > clamped + 1);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [text, open, lines]);

  return (
    <>
      <div ref={ref} className={className} style={{ ...style, overflowWrap: 'anywhere', ...(open ? { whiteSpace: 'pre-wrap' } : clamp(lines)) }}>
        {open ? text : text.replace(/\s+/g, ' ')}
      </div>
      {(overflows || open) && (
        <button type="button" className="question-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? lessLabel : moreLabel}
        </button>
      )}
    </>
  );
};

// The "Your question" block: a compact card for uploaded documents, a clamped heading for long typed questions.
const QuestionHeader = ({ queryText }) => {
  const q = parseQuestion(queryText);
  if (q.kind === 'document') {
    return (
      <div className="question-doc">
        <div className="question-doc-card">
          <FileText size={20} aria-hidden="true" />
          <div style={{ minWidth: 0 }}>
            <div className="question-doc-name" title={q.filename}>{q.filename}</div>
            <div className="question-doc-sub">Uploaded document</div>
          </div>
        </div>
        {q.body && (
          <Clamped text={q.body} lines={3} className="body-md" style={{ color: 'var(--on-surface-variant)', lineHeight: 1.55 }}
            moreLabel="Show full document text" lessLabel="Show less" />
        )}
      </div>
    );
  }
  return (
    <Clamped text={q.body || 'Legal question'} lines={3} className="newsreader"
      style={{ fontSize: '1.5rem', lineHeight: 1.35, color: 'var(--on-surface)', margin: '0.25rem 0 0.5rem' }}
      moreLabel="Show full question" lessLabel="Show less" />
  );
};

export default QuestionHeader;
