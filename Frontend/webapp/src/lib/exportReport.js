/**
 * Report export for a completed Verdicto query.
 *
 * Both exporters read the API result defensively: fields added by newer backend
 * contracts (confidence, score_components, matched_issues, debate titles) are
 * included when present and silently omitted when not. Nothing is invented.
 */
import { parseQuestion } from './questionDisplay';


import { normalizeConfidence, tidyText } from '../components/results/format';
import { buildPasses, loopActionLabel, signedDelta, stopReason } from '../components/results/loop';

const DISCLAIMER =
  'Research prototype. Output is machine-generated from a Supreme Court of India corpus, is not legal advice, and must be verified against the primary sources.';

const DATE_FMT = { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' };
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const pct = (v, digits = 0) => (isNum(v) ? `${(v * 100).toFixed(digits)}%` : null);
const fmt2 = (v) => (isNum(v) ? v.toFixed(2) : null);

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function schedulerDetails(result) {
  return result?.agent_trace?.scheduler?.details || {};
}

/** Confidence block: prefers the C2 `confidence` object, falls back to the trace. */
export function getConfidence(result) {
  const c = result?.confidence;
  if (c && isNum(c.value)) return c;
  const fallback = schedulerDetails(result).final_confidence;
  if (isNum(fallback)) {
    const hist = schedulerDetails(result).iteration_history;
    return {
      value: fallback,
      threshold: 0.85,
      converged: fallback >= 0.85,
      passes: Array.isArray(hist) ? hist.length : undefined,
      signals: undefined,
      trajectory: Array.isArray(hist) ? hist.map((h) => h.confidence).filter(isNum) : undefined,
    };
  }
  return null;
}

/** Debate summary: synthesis rationale plus per-case advocate/opposing arguments. */
export function getDebate(result) {
  const details = result?.agent_trace?.debate?.details;
  if (!details || !Array.isArray(details.debate_rounds)) return null;
  const titles = {};
  (result.results || []).forEach((r) => {
    titles[r.case_id] = r.title;
  });
  const cases = [];
  let synthesis = null;
  details.debate_rounds.forEach((round) => {
    if (Array.isArray(round.entries)) {
      round.entries.forEach((e) => {
        cases.push({
          case_id: e.case_id,
          title: e.title || titles[e.case_id] || null,
          for: e.advocate?.relevance_argument || null,
          against: e.opposing?.counterargument || null,
        });
      });
    }
    if (round.type === 'synthesis' && round.result) synthesis = round.result;
  });
  if (!cases.length && !synthesis) return null;
  return {
    cases,
    rationale: synthesis?.rationale || details.consensus_rationale || null,
    final_ranking: synthesis?.final_ranking || details.final_ranking || null,
  };
}

function stageTimings(result) {
  const trace = result?.agent_trace || {};
  return Object.entries(trace)
    .filter(([, v]) => v && isNum(v.latency_ms))
    .map(([name, v]) => ({ stage: name, latency_ms: v.latency_ms, status: v.status }));
}

function queryBlock(text) {
  if (!text) return '<p><span class="muted">Query text not available for this run.</span></p>';
  const q = parseQuestion(text);
  if (q.kind === 'document') {
    return `<p><strong>Uploaded document:</strong> ${esc(q.filename)}</p><p style="white-space:pre-wrap">${esc(q.body)}</p>`;
  }
  return `<p style="white-space:pre-wrap">${esc(q.body)}</p>`;
}

function resolveMeta(result, opts = {}) {
  const queryText = opts.queryText || result?.query_text || result?.query || '';
  return {
    query: queryText,
    query_id: result?.query_id || null,
    created_at: result?.created_at || opts.createdAt || null,
    completed_at: result?.completed_at || opts.completedAt || null,
    model: result?.llm_model || result?.model || opts.model || null,
    processing_time_ms: isNum(result?.processing_time_ms) ? result.processing_time_ms : null,
  };
}

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function fileStem(result) {
  const id = String(result?.query_id || 'result').slice(0, 8);
  return `verdicto-report-${id}`;
}

/** Download the full analysis as a JSON file. */
export function downloadReportJSON(result, opts = {}) {
  if (!result) return;
  const meta = resolveMeta(result, opts);
  const payload = {
    generated_at: new Date().toISOString(),
    generator: 'Verdicto research prototype',
    ...meta,
    status: result.status || null,
    confidence: getConfidence(result),
    results: result.results || [],
    debate: getDebate(result),
    timings: stageTimings(result),
    trace: result.agent_trace || null,
    disclaimer: DISCLAIMER,
  };
  downloadBlob(`${fileStem(result)}.json`, new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
}

function componentsHtml(components) {
  if (!components || typeof components !== 'object') return '';
  const rows = ['citation', 'bench', 'recency', 'domain', 'factual']
    .filter((k) => isNum(components[k]))
    .map((k) => `<span class="comp"><b>${esc(k)}</b> ${pct(components[k])}</span>`);
  return rows.length ? `<div class="comps">${rows.join('')}</div>` : '';
}

/** Full text, never truncated: one <p> per paragraph so long sections wrap across pages. */
function longSection(label, text) {
  const paras = tidyText(text).split(/\n{2,}/).filter(Boolean);
  if (!paras.length) return '';
  return `<div class="long"><p><b>${esc(label)}.</b> ${esc(paras[0])}</p>${paras.slice(1).map((p) => `<p>${esc(p)}</p>`).join('')}</div>`;
}

function buildReportHtml(result, opts = {}) {
  const meta = resolveMeta(result, opts);
  const conf = getConfidence(result);
  const debate = getDebate(result);
  const timings = stageTimings(result);
  const queryHtml = queryBlock(meta.query);
  const when = meta.completed_at || meta.created_at;
  const dateStr = when ? new Date(when).toLocaleString('en-IN', DATE_FMT) : new Date().toLocaleString('en-IN', DATE_FMT);
  const rows = result.results || [];

  const caseHtml = rows
    .map((r) => {
      const ratio = longSection('Ratio decidendi', r.ratio_decidendi);
      const relief = longSection('Relief', r.relief);
      const issues =
        Array.isArray(r.matched_issues) && r.matched_issues.length
          ? `<p><b>Matched issues.</b> ${r.matched_issues.map(esc).join('; ')}</p>`
          : '';
      const scores = [
        isNum(r.final_score) ? `final score ${pct(r.final_score, 1)}` : null,
        isNum(r.relevance_score) ? `relevance ${pct(r.relevance_score)}` : null,
        isNum(r.authority_score) ? `authority ${pct(r.authority_score)}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
      const sub = [r.citation, r.year, r.bench && `Bench: ${r.bench}`].filter(Boolean).map(esc).join(' · ');
      return `<section class="case">
        <h3><span class="rank">#${esc(r.rank)}</span> ${esc(r.title)}</h3>
        <div class="sub">${sub}</div>
        <div class="scores">${scores}</div>
        ${componentsHtml(r.score_components)}
        ${issues}${ratio}${relief}
      </section>`;
    })
    .join('');

  const confHtml = conf
    ? `<p><b>${fmt2(conf.value)}</b> against a convergence threshold of ${fmt2(conf.threshold ?? 0.85)} &mdash; ${
        conf.converged ? 'converged' : 'did not converge; best pass kept'
      }${conf.passes ? `; ${esc(conf.passes)} pass${conf.passes === 1 ? '' : 'es'}` : ''}.</p>` +
      (conf.signals
        ? `<p class="muted">Signals: ${Object.entries(conf.signals)
            .filter(([, v]) => isNum(v))
            .map(([k, v]) => `${esc(k)} ${v.toFixed(2)}`)
            .join(' · ')}</p>`
        : '')
    : '<p class="muted">Confidence not available for this run.</p>';

  const norm = normalizeConfidence(result);
  const passRows = norm ? buildPasses(norm) : [];
  const passStop = norm ? stopReason({ converged: norm.converged, threshold: norm.threshold, rows: passRows }) : null;
  const passHtml = passRows.length
    ? `<h3 class="sub-h">Confidence loop (${passRows.length} pass${passRows.length === 1 ? '' : 'es'})</h3><table><tr><th>Pass</th><th>Action</th><th>Reason</th><th>Confidence</th><th></th></tr>${passRows
        .map(
          (r) =>
            `<tr><td>${esc(r.n)}</td><td>${esc(loopActionLabel(r.action))}</td><td>${esc(r.reason || '')}${r.skipped
              .map((x) => `<br><i>Skipped ${esc(x.label)}${x.reason ? `: ${esc(x.reason)}` : ''}</i>`)
              .join('')}${[r.decision, r.stop].filter(Boolean).map((d) => `<br><i>${esc(d.badge)}: ${esc(d.by === 'llm' ? 'AI controller chose' : 'Rule chose')} ${esc(d.chose)}${d.reason ? ` &mdash; &ldquo;${esc(d.reason)}&rdquo;` : ''}${d.ruleWould ? ` (rule would have: ${esc(d.ruleWould)})` : ''}</i>`).join('')}</td><td>${fmt2(r.confidence) ?? '&mdash;'}${r.delta != null ? ` (${esc(signedDelta(r.delta))})` : ''}</td><td>${r.kept ? 'kept' : ''}</td></tr>`,
        )
        .join('')}</table>${passStop ? `<p class="muted">${esc(passStop)}</p>` : ''}`
    : '';

  const debateHtml = debate
    ? (debate.rationale ? `<p><b>Synthesis.</b> ${esc(debate.rationale)}</p>` : '') +
      debate.cases
        .map(
          (c) => `<div class="deb"><b>${esc(c.title || c.case_id)}</b>
            ${c.for ? `<p><span class="tag for">For</span> ${esc(c.for)}</p>` : ''}
            ${c.against ? `<p><span class="tag against">Against</span> ${esc(c.against)}</p>` : ''}</div>`,
        )
        .join('')
    : '<p class="muted">Debate stage was not run for this query.</p>';

  const timingHtml = timings.length
    ? `<table><tr><th>Stage</th><th>Time</th></tr>${timings
        .map((t) => `<tr><td>${esc(t.stage)}</td><td>${(t.latency_ms / 1000).toFixed(2)} s</td></tr>`)
        .join('')}</table>`
    : '';

  return `<!doctype html><html><head><meta charset="utf-8"><title>Verdicto report ${esc(String(meta.query_id || '').slice(0, 8))}</title>
<style>
  body{font-family:Georgia,'Times New Roman',serif;color:#111;max-width:800px;margin:2rem auto;padding:0 1.5rem;line-height:1.5;font-size:13px}
  h1{font-size:22px;margin:0 0 4px} h2{font-size:15px;border-bottom:1px solid #999;padding-bottom:3px;margin-top:26px}
  h3{font-size:14px;margin:0 0 2px} .rank{color:#7a5c00}
  .meta{color:#444;font-size:12px} .muted{color:#666} .sub{color:#444;font-size:12px} .scores{font-family:monospace;font-size:12px;margin:3px 0}
  .case{border:1px solid #ccc;border-radius:4px;padding:10px 12px;margin:10px 0}
  .case h3,.case .sub,.case .scores{page-break-after:avoid}
  .case p{margin:5px 0;overflow-wrap:break-word;orphans:3;widows:3}
  .comps{margin:4px 0}.comp{display:inline-block;font-family:monospace;font-size:11px;background:#eee;border-radius:3px;padding:1px 6px;margin-right:5px}
  .sub-h{font-size:13px;margin:12px 0 4px}
  .deb{margin:8px 0;page-break-inside:avoid}.deb p{margin:3px 0}
  .tag{font-size:10px;font-weight:bold;text-transform:uppercase;padding:1px 5px;border-radius:3px;color:#fff}
  .for{background:#2e7d32}.against{background:#b23b3b}
  table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:3px 10px;text-align:left;font-size:12px}
  .disc{margin-top:30px;border-top:1px solid #999;padding-top:8px;font-size:11px;color:#555}
  .bar{margin-bottom:16px;font-family:sans-serif;font-size:12px}
  @media print{.bar{display:none}body{margin:0;padding:0}}
</style></head><body>
<div class="bar"><button onclick="window.print()">Print / Save as PDF</button></div>
<h1>Verdicto &mdash; Precedent Research Report</h1>
<div class="meta">${esc(dateStr)}${meta.model ? ` · Model: ${esc(meta.model)}` : ''}${
    meta.processing_time_ms ? ` · Run time ${(meta.processing_time_ms / 1000).toFixed(1)} s` : ''
  }${meta.query_id ? ` · Run ${esc(meta.query_id)}` : ''}</div>
<h2>Query</h2>${queryHtml}
<h2>Ranked precedents (${rows.length})</h2>${caseHtml || '<p class="muted">No precedents returned.</p>'}
<h2>Confidence</h2>${confHtml}${passHtml}
<h2>Debate summary</h2>${debateHtml}
${timingHtml ? `<h2>Timings</h2>${timingHtml}` : ''}
<div class="disc">${esc(DISCLAIMER)}</div>
</body></html>`;
}

/** Open a clean printable report in a new window; the user saves it as PDF from the print dialog. */
export function openPrintableReport(result, opts = {}) {
  if (!result) return false;
  const w = window.open('', '_blank');
  if (!w) return false; // popup blocked
  w.document.open();
  w.document.write(buildReportHtml(result, opts));
  w.document.close();
  w.focus();
  setTimeout(() => {
    try {
      w.print();
    } catch {
      /* user can use the Print button in the page */
    }
  }, 400);
  return true;
}
