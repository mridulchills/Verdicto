// Splits a stored query text into something a UI can show compactly.
// Uploaded documents are submitted as one string built in NewCase.jsx:
//   "Analysis request for uploaded document: <filename>.\n\nExtracted Facts:\n<text>\n\nPlease perform ..."
// Runs recorded earlier have the same shape, so one parser covers both.

const DOC_PREFIX = /^\s*Analysis request for uploaded document:\s*([^\n]*?)\.?\s*\n+\s*Extracted Facts:\s*\n?/i;
const DOC_SUFFIX = /\s*Please perform a comprehensive legal research on the issues mentioned above\.?\s*$/i;

const LABEL_MAX = 120;

function cutAtWord(text, max) {
  if (text.length <= max) return text;
  const head = text.slice(0, max);
  const space = head.lastIndexOf(' ');
  const cut = space > max * 0.5 ? head.slice(0, space) : head;
  return `${cut.replace(/[\s,;:.\-–—]+$/, '')}…`;
}

function firstSentence(text) {
  const flat = text.replace(/\s+/g, ' ').trim();
  const m = flat.match(/^(.+?[.?!])(\s|$)/);
  return m ? m[1] : flat;
}

export function parseQuestion(queryText) {
  const text = typeof queryText === 'string' ? queryText : '';
  const doc = text.match(DOC_PREFIX);
  if (doc) {
    const filename = doc[1].trim() || 'Uploaded document';
    const rest = text.slice(doc[0].length);
    // The runs list API cuts long texts at 200 characters; the closing sentence is then missing.
    const cut = !DOC_SUFFIX.test(rest) && text.length >= 200;
    const body = rest.replace(DOC_SUFFIX, '').trim();
    return { kind: 'document', filename, label: filename, body: cut ? `${body}…` : body };
  }
  const trimmed = text.trim();
  return { kind: 'typed', filename: null, label: cutAtWord(firstSentence(trimmed), LABEL_MAX), body: trimmed };
}

// One-line label for lists, pickers and headers.
export function questionLabel(queryText) {
  const q = parseQuestion(queryText);
  return q.kind === 'document' ? `Document: ${q.filename}` : q.label;
}
