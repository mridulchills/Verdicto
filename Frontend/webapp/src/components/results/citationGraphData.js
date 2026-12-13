const MAX_RANKED = 8;
const MAX_NEIGHBOURS = 24;

/**
 * Build the real citation neighbourhood of the top results from contract C3 data.
 * Nodes: the top results plus the neighbours that connect two or more of them first,
 * then a few of each result's other neighbours. Edges point from the citing case
 * to the cited case.
 */
export function buildCitationGraph(results, citations) {
  const ranked = (results || []).slice(0, MAX_RANKED);
  const rankOf = new Map(ranked.map((r, i) => [r.case_id, i + 1]));
  const edges = new Map();
  const neighbours = new Map();

  const touch = (id, title, year, owner) => {
    if (rankOf.has(id)) return;
    const n = neighbours.get(id) || { id, title, year, owners: new Set() };
    n.owners.add(owner);
    neighbours.set(id, n);
  };

  ranked.forEach((r) => {
    const c = citations[r.case_id];
    if (!c) return;
    c.cites.forEach((x) => { edges.set(`${r.case_id}>${x.case_id}`, { source: r.case_id, target: x.case_id }); touch(x.case_id, x.title, x.year, r.case_id); });
    c.cited_by.forEach((x) => { edges.set(`${x.case_id}>${r.case_id}`, { source: x.case_id, target: r.case_id }); touch(x.case_id, x.title, x.year, r.case_id); });
  });

  const all = [...neighbours.values()];
  const bridges = all.filter((n) => n.owners.size >= 2).sort((a, b) => b.owners.size - a.owners.size);
  const picked = new Map(bridges.slice(0, MAX_NEIGHBOURS).map((n) => [n.id, n]));
  ranked.forEach((r) => {
    all.filter((n) => n.owners.has(r.case_id) && n.owners.size === 1)
      .sort((a, b) => (b.year || 0) - (a.year || 0))
      .slice(0, 2)
      .forEach((n) => { if (picked.size < MAX_NEIGHBOURS) picked.set(n.id, n); });
  });

  const nodes = [
    ...ranked.map((r, i) => ({ id: r.case_id, name: r.title || 'Untitled case', year: r.year, rank: i + 1, ranked: true })),
    ...[...picked.values()].map((n) => ({ id: n.id, name: n.title || 'Untitled case', year: n.year, rank: null, ranked: false })),
  ];
  const ids = new Set(nodes.map((n) => n.id));
  const links = [...edges.values()].filter((e) => ids.has(e.source) && ids.has(e.target));
  return { nodes, links, rankedCount: ranked.length, hiddenNeighbours: Math.max(0, neighbours.size - picked.size) };
}

