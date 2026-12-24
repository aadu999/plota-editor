/**
 * One fuzz case through the product's own doors, and the invariants it must keep
 * (LAYOUT-ROBUST-1).
 *
 *   mermaid → `mermaidToDoc` (what a paste, the CLI and the MCP's render_diagram run) → `docToSvg`
 *   json    → `normalizeDoc` → `tidyWholeDoc` (the Tidy button) → `docToSvg`
 *
 * Invariants: no throw; within a size-scaled time budget; the same input twice gives the same
 * bytes, and so does the same text with CRLF line ends, trailing blanks and comment lines; every
 * coordinate finite; no two shapes overlapping that are not frame and content; every connector
 * end on its shape; every shape inside its frame; the SVG well-formed XML with no NaN in it.
 *
 * Import with the repo's resolve hook (`node --import ./tests/resolve.mjs`).
 */
// ROOT (env): the app tree to build with — another checkout for an A/B run (tools/speed/ab.mjs)
const ROOT = process.env.ROOT ?? new URL('../..', import.meta.url).pathname.replace(/\/$/, '');
const { mermaidToDoc } = await import(ROOT + '/src/io/mermaid.ts');
const { normalizeDoc } = await import(ROOT + '/src/io/serialize.ts');
const { docToSvg, edgeGeometry } = await import(ROOT + '/src/io/exportSvg.ts');
const { tidyWholeDoc } = await import(ROOT + '/src/layout/tidyWhole.ts');

/** Time budget for a case of `n` shapes, in ms (generous: this catches hangs, not slowness). */
export const budgetMs = (n) => 4000 + 60 * n;

const FRAME = new Set(['group', 'lane', 'plane', 'pool', 'container', 'fragment', 'umlPackage', 'netCluster', 'bpmnSubprocess', 'figFrame']);
/** Furniture that legitimately sits on other shapes: sequence lifelines and bars, notes and timelines. */
const FURNITURE = new Set(['lifeline', 'activation', 'fragment', 'figLifeline', 'note', 'umlNote', 'text', 'label', 'line', 'figBanner']);
/** Kinds drawn as their box: the connector end must be on the box's outline. */
const BOXY = new Set(['process', 'card', 'group', 'lane', 'plane', 'rect', 'umlClass', 'erdEntity', 'component']);

/** Build a case: the laid-out document and its SVG. Throws are the caller's to catch. */
export function build(c, src = c.src) {
  if (c.format === 'json') {
    const r = normalizeDoc(typeof src === 'string' ? JSON.parse(src) : structuredClone(src));
    if (!r.ok) return { parsed: false, error: r.error };
    const tidy = tidyWholeDoc(r.doc);
    return { parsed: true, doc: r.doc, svg: docToSvg(r.doc), how: tidy.how };
  }
  const r = mermaidToDoc(src);
  if (!r.ok) return { parsed: false, error: r.error };
  return { parsed: true, doc: r.doc, svg: docToSvg(r.doc), how: 'import' };
}

/** The same Mermaid text, written differently: CRLF, trailing blanks, comment lines. */
export function respell(src) {
  const lines = src.split(/\r?\n/);
  // a quote left open runs on to the next line (a multi-line label): there, blanks and comment
  // lines are part of the text, so only the line ends change
  const open = lines.some((l) => (l.match(/"/g) ?? []).length % 2 === 1);
  if (open) return lines.join('\r\n');
  const out = [];
  lines.forEach((l, i) => { out.push(l + '   '); if (i % 3 === 1 && l.trim() && !/^\s*(%%|`)/.test(l)) out.push('  %% fuzz comment'); });
  return out.join('\r\n') + '\r\n\r\n';
}

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

/** XML 1.0 well-formedness, strict enough to fail what a browser's parser fails. */
export function xmlProblem(svg) {
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/.test(svg)) return 'control character in XML';
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(svg)) return 'lone surrogate in XML';
  const stack = [];
  const re = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<\/?([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>|<|&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g;
  let m;
  while ((m = re.exec(svg))) {
    const t = m[0];
    if (t === '<') return `stray "<" at ${m.index}: ${svg.slice(m.index, m.index + 40)}`;
    if (t[0] === '&') return `bad entity at ${m.index}: ${svg.slice(m.index, m.index + 20)}`;
    if (!m[1]) continue;
    const attrs = [...(m[2] ?? '').matchAll(/([\w:.-]+)\s*=/g)].map((a) => a[1]);
    if (new Set(attrs).size !== attrs.length) return `duplicate attribute on <${m[1]}>`;
    if (t[1] === '/') { if (stack.pop() !== m[1]) return `mismatched </${m[1]}>`; }
    else if (!m[3]) stack.push(m[1]);
  }
  if (stack.length) return `unclosed <${stack[stack.length - 1]}>`;
  const bad = svg.match(/="[^"]*\b(NaN|Infinity|undefined)\b[^"]*"/);
  if (bad) return `attribute holds ${bad[1]}: ${bad[0].slice(0, 80)}`;
  return null;
}

/** Strip what legitimately differs between two spellings of one source (the doc id is a hash of the text). */
const neutral = (svg, id) => (id ? svg.split(id).join('@ID') : svg);

/**
 * The invariants over one built document. Returns a list of problems (empty: clean).
 * `strict` false skips the overlap and containment checks (the input's own geometry was kept).
 */
export function invariants(doc, svg, { strict = true } = {}) {
  const out = [];
  const nodes = doc.nodes;
  const vis = Object.values(nodes).filter((n) => !n.hidden);
  for (const n of vis) {
    if (![n.x, n.y, n.w, n.h].every(finite)) { out.push(`non-finite geometry on ${n.id}`); continue; }
    if (n.w < 0 || n.h < 0) out.push(`negative size on ${n.id}`);
  }
  if (!finite(doc.width) || !finite(doc.height)) out.push('non-finite page');
  const parentOf = (id) => nodes[id]?.parent;
  const ancestors = (id) => { const s = new Set(); let p = parentOf(id); while (p && nodes[p] && !s.has(p)) { s.add(p); p = parentOf(p); } return s; };
  for (const n of vis) if (n.parent && ancestors(n.id).has(n.id)) out.push(`parent cycle through ${n.id}`);
  if (strict) {
    // overlap: two shapes neither of which contains the other
    const solid = vis.filter((n) => !FURNITURE.has(n.kind) && n.w > 0 && n.h > 0);
    const anc = new Map(solid.map((n) => [n.id, ancestors(n.id)]));
    const sorted = [...solid].sort((a, b) => a.x - b.x);
    for (let i = 0; i < sorted.length && out.length < 20; i++) {
      const a = sorted[i];
      for (let j = i + 1; j < sorted.length; j++) {
        const b = sorted[j];
        if (b.x >= a.x + a.w - 1) break;
        if (anc.get(a.id).has(b.id) || anc.get(b.id).has(a.id)) continue;
        const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
        if (ox > 1 && oy > 1) { out.push(`overlap ${a.id} / ${b.id} (${Math.round(ox)}×${Math.round(oy)})`); if (out.length >= 20) break; }
      }
    }
    // containment
    for (const n of vis) {
      const p = n.parent && nodes[n.parent];
      if (!p || p.hidden || !FRAME.has(p.kind) || FURNITURE.has(n.kind)) continue;
      if (n.x < p.x - 1 || n.y < p.y - 1 || n.x + n.w > p.x + p.w + 1 || n.y + n.h > p.y + p.h + 1) out.push(`${n.id} outside its frame ${p.id}`);
    }
  }
  // connector ends, routed exactly as the export routes them
  const edges = Object.values(doc.edges).filter((e) => !e.hidden);
  for (const e of edges) {
    let pts;
    try { pts = edgeGeometry(e, nodes, edges).points; } catch (err) { out.push(`routing ${e.id} threw: ${err.message}`); continue; }
    if (!pts.every((p) => finite(p.x) && finite(p.y))) { out.push(`non-finite route on ${e.id}`); continue; }
    if (pts.length < 2) { out.push(`route of ${e.id} has ${pts.length} point(s)`); continue; }
    for (const [end, p] of [[e.from, pts[0]], [e.to, pts[pts.length - 1]]]) {
      const n = end.node && nodes[end.node];
      // `cloud`: its outline leaves its own box at some proportions (18 px at 132 × 58) — an open
      // shape defect, reported in docs/internal/compare/REPORT.md, not a layout one
      if (!n || n.hidden || FURNITURE.has(n.kind) || n.rotation || n.kind === 'cloud') continue;
      const inX = p.x >= n.x - 3 && p.x <= n.x + n.w + 3, inY = p.y >= n.y - 3 && p.y <= n.y + n.h + 3;
      const depth = Math.min(p.x - n.x, n.x + n.w - p.x, p.y - n.y, n.y + n.h - p.y); // > 0 inside the box
      const deep = BOXY.has(n.kind) ? 3 : Math.max(3, 0.32 * Math.min(n.w, n.h));
      if (!inX || !inY || depth > deep) { out.push(`end of ${e.id} off ${n.id} (${p.x.toFixed(1)},${p.y.toFixed(1)} vs ${n.x},${n.y} ${n.w}×${n.h})`); break; }
    }
    if (out.length > 40) break;
  }
  const bad = xmlProblem(svg);
  if (bad) out.push(`svg: ${bad}`);
  return out;
}

/**
 * Run one case and judge it. Returns `{ id, ok, problems, ms, parsed, n }`.
 * `respelled` false skips the second spelling (the long runner's large cases).
 */
export function runCase(c, { respelled = true, repeat = true, budget = budgetMs } = {}) {
  const problems = [];
  const t0 = performance.now();
  let a;
  try { a = build(c); } catch (err) { return { id: c.id, ok: false, problems: [`threw: ${err?.stack?.split('\n').slice(0, 4).join(' | ') ?? err}`], ms: Math.round(performance.now() - t0), n: c.n }; }
  const ms = Math.round(performance.now() - t0);
  if (ms > budget(c.n)) problems.push(`slow: ${ms} ms > ${budget(c.n)} ms for ${c.n} shapes`);
  if (!a.parsed) {
    if (typeof a.error !== 'string' || !a.error) problems.push('refused without a message');
    return { id: c.id, ok: !problems.length, problems, ms, parsed: false, n: c.n };
  }
  problems.push(...invariants(a.doc, a.svg, { strict: c.format === 'mermaid' || a.how === 'pipeline' || a.how === 'engine' }));
  if (repeat) {
    try {
      const b = build(c);
      // a document read without an id gets a fresh one (not layout): compared without it
      if (!b.parsed || neutral(b.svg, b.doc.id) !== neutral(a.svg, a.doc.id)) problems.push('not deterministic: a second run differs');
    } catch (err) { problems.push(`second run threw: ${err.message}`); }
  }
  if (respelled && c.format === 'mermaid') {
    try {
      const b = build(c, respell(c.src));
      if (b.parsed !== a.parsed) problems.push('respelled source parses differently');
      else if (neutral(b.svg, b.doc.id) !== neutral(a.svg, a.doc.id)) problems.push('respelled source (CRLF, blanks, comments) draws differently');
    } catch (err) { problems.push(`respelled run threw: ${err.message}`); }
  }
  return { id: c.id, ok: !problems.length, problems, ms, parsed: true, n: c.n };
}
