import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { forceX, forceY } from 'd3-force';
import { buildCitationGraph } from './citationGraphData';

const ForceGraph2D = lazy(() => import('react-force-graph-2d'));

const GOLD = '#e9c349';
const BLUE = '#adc6ff';
const SLATE = '#bec6e0';
const GREY = '#6b7490';

const gravityApplied = new WeakSet();
const short = (s, n = 22) => (s && s.length > n ? `${s.slice(0, n - 1)}…` : s || '');

const CitationGraph = ({ results, citations, onOpenCase }) => {
  const graphRef = useRef();
  const wrapRef = useRef();
  const [width, setWidth] = useState(640);
  const [hover, setHover] = useState(null);
  const data = useMemo(() => buildCitationGraph(results, citations), [results, citations]);
  const graphData = useMemo(() => ({
    nodes: data.nodes.map((n) => ({ ...n })),
    links: data.links.map((l) => ({ ...l })),
  }), [data]);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(320, Math.floor(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const edgeCount = data.links.length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '1rem' }}>
      <div className="results-card">
        <p className="results-muted">
          Real citation links from the corpus, around the top {data.rankedCount} results. An arrow points from the citing case to the case it cites.
          {' '}Click a case to open it.
          {edgeCount === 0 && ' None of these results cite each other or share neighbours inside the corpus, so only their nearest neighbours are drawn.'}
        </p>
        <div style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap', fontSize: '0.75rem', color: 'var(--on-surface-variant)' }}>
          <span><span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: '50%', background: GOLD, marginRight: 6 }} />Top-ranked result</span>
          <span><span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: '50%', background: BLUE, marginRight: 6 }} />Other ranked result</span>
          <span><span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: '50%', background: GREY, marginRight: 6 }} />Cited by / citing a result</span>
          <span>{data.nodes.length} cases · {edgeCount} links{data.hiddenNeighbours > 0 ? ` · ${data.hiddenNeighbours} more neighbours not drawn` : ''}</span>
        </div>
      </div>

      <div ref={wrapRef} style={{ position: 'relative', background: '#0b1326', border: '1px solid var(--surface-container-high)', borderRadius: '8px', overflow: 'hidden', height: 520 }}>
        <Suspense fallback={<div style={{ padding: '2rem', display: 'flex', gap: 8, color: 'var(--on-surface-variant)' }}><Loader2 size={16} className="results-spinner" /> Loading graph…</div>}>
          <ForceGraph2D
            ref={(g) => {
              graphRef.current = g;
              // Weak gravity keeps unconnected clusters on screen so the graph stays readable.
              if (g && !gravityApplied.has(g)) {
                gravityApplied.add(g);
                g.d3Force('x', forceX(0).strength(0.12));
                g.d3Force('y', forceY(0).strength(0.12));
                g.d3Force('charge')?.strength(-90);
              }
            }}
            graphData={graphData}
            width={width}
            height={520}
            backgroundColor="#0b1326"
            nodeRelSize={1}
            cooldownTicks={120}
            onEngineStop={() => graphRef.current?.zoomToFit(400, 60)}
            linkColor={() => 'rgba(190, 198, 224, 0.35)'}
            linkWidth={1.2}
            linkDirectionalArrowLength={5}
            linkDirectionalArrowRelPos={0.92}
            nodeLabel={(n) => `${n.name}${n.year ? ` (${n.year})` : ''}`}
            onNodeHover={(n) => setHover(n ? n.id : null)}
            onNodeClick={(n) => onOpenCase(n.id)}
            nodePointerAreaPaint={(n, color, ctx) => {
              ctx.fillStyle = color;
              ctx.beginPath();
              ctx.arc(n.x, n.y, n.ranked ? 10 : 6, 0, 2 * Math.PI);
              ctx.fill();
            }}
            nodeCanvasObject={(n, ctx, scale) => {
              const r = n.ranked ? 10 - Math.min(n.rank, 8) * 0.5 : 5;
              ctx.beginPath();
              ctx.arc(n.x, n.y, r, 0, 2 * Math.PI);
              ctx.fillStyle = n.ranked ? (n.rank === 1 ? GOLD : BLUE) : GREY;
              ctx.fill();
              if (hover === n.id) { ctx.lineWidth = 2 / scale; ctx.strokeStyle = '#ffffff'; ctx.stroke(); }
              if (n.ranked) {
                ctx.font = `700 ${Math.max(5, 9 / scale)}px Manrope, sans-serif`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillStyle = '#0b1326';
                ctx.fillText(String(n.rank), n.x, n.y);
              }
              if (n.ranked || scale > 2.2 || hover === n.id) {
                ctx.font = `${Math.max(3.5, 10 / scale)}px Manrope, sans-serif`;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'top';
                ctx.fillStyle = n.ranked ? '#dae2fd' : SLATE;
                ctx.fillText(short(n.name), n.x, n.y + r + 2 / scale);
              }
            }}
          />
        </Suspense>
      </div>
    </div>
  );
};

export default CitationGraph;
