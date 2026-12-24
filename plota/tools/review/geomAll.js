// Inlined into measure.html by collect.mjs. `geom(id)` is tools/audit/geom.js scoped to one
// diagram's shadow root: node outlines sampled along the shape path, text boxes, chip boxes.
window.geom = (id) => {
  const root = roots[id]; const out = { nodes: {} };
  for (const g of root.querySelectorAll('g[data-node-id]')) {
    const nid = g.getAttribute('data-node-id'); const kind = g.getAttribute('data-kind');
    const p = g.querySelector(':scope > path'); let poly = null;
    if (p) { const L = p.getTotalLength(); const n = Math.min(600, Math.max(48, Math.ceil(L / 3))); poly = [];
      for (let i = 0; i < n; i++) { const q = p.getPointAtLength(L * i / n); poly.push([Math.round(q.x * 10) / 10, Math.round(q.y * 10) / 10]); } }
    const texts = [...g.querySelectorAll('text')].map((t) => { const b = t.getBBox(); return { x: b.x, y: b.y, w: b.width, h: b.height, s: t.textContent }; });
    out.nodes[nid] = { kind, poly, texts };
  }
  out.chips = {};
  for (const g of root.querySelectorAll('g[data-edge-label]')) {
    const t = g.querySelector('text'); const b = t ? t.getBBox() : null;
    out.chips[g.getAttribute('data-edge-label')] = b && { x: b.x, y: b.y, w: b.width, h: b.height, s: t.textContent };
  }
  return JSON.stringify(out);
};
window.ids = () => JSON.stringify(Object.keys(roots));
