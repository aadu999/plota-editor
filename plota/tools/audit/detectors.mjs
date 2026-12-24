// Visual-defect detectors for Plota diagram exports, as a pure module.
//
// `detect.mjs` is the CLI over a render directory; `tools/review/` calls `analyseDiagram`
// directly on docs it has already built. Everything measured is the *exported* geometry:
// connector vertices are parsed from the path `d` (Q control points are the true corners,
// A arcs are crossing hops), label chips from the chip <rect>, frame titles and captions
// from the browser's text bboxes. The doc supplies node rects, parents and edge ends.
import { createHash } from 'node:crypto';
// the editorial design rules: report only, never scored (see the module's header)
import { arcIsCorner, designRules, cornerRadiiOfPath, hopsOfPath, nodeEmphasis, edgeEmphasis } from '../../src/layout/designRules.ts';
// notes and badges: the boxes the exporter wrote, and the review's two terms over them
import { noteBoxesFromSvg, noteDefects, orphanNoteIds } from '../../src/notes/defects.ts';

// ───────────────────────────── thresholds (the brief's numbers)
const T = {
  parLo: 3, parHi: 9, parMin: 20,    // D1 doubled line
  titlePad: 3,                       // D2
  endGap: 6,                         // D3
  jog: 12,                           // D4
  chipFar: 40,                       // D5
  axisShare: 0.35,                   // D12c: the forward flow's share along the declared axis
  backtrack: 24,                     // D16b: past both ends and back
  longSlack: 1.5,                    // D16c: mean connector length, in median shapes (w + h), before it costs
  borderBand: 8, borderMin: 30,      // D6b
  outlineBand: 6,                    // D9c: a run on or just off a shape's outline (within this), along it for more than borderMin, rides it (once per connector)
  cell: 20,                          // D7 grid
  portSame: 6, portCrowd: 14,        // D8
  vertex: 8,                         // D11
  nodeGap: 56, rankGap: 84,          // D7e: the layout engine's gaps
  framePad: 24, frameHead: 28,       // D7e: frame padding and title band
  frameSlack: 1.2,                   // D7e: frame area over its tightest packing
};
const FRAME = new Set(['group', 'lane', 'plane', 'pool', 'container']);
const SKIP_END = new Set(['lifeline', 'activation']);

// ───────────────────────────── geometry helpers
const r1 = (v) => Math.round(v * 10) / 10;
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
function segPointDist(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy;
  let t = L ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / L : 0; t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
const polyDist = (p, pts) => { let d = Infinity; for (let i = 0; i + 1 < pts.length; i++) d = Math.min(d, segPointDist(p, pts[i], pts[i + 1])); return d; };
const rectDist = (p, r) => { const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.w)), dy = Math.max(r.y - p.y, 0, p.y - (r.y + r.h)); return Math.hypot(dx, dy); };
const inRect = (p, r, pad = 0) => p.x > r.x + pad && p.x < r.x + r.w - pad && p.y > r.y + pad && p.y < r.y + r.h - pad;
const grow = (r, g) => ({ x: r.x - g, y: r.y - g, w: r.w + 2 * g, h: r.h + 2 * g });
const rectsHit = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
/** Length of segment a→b inside rect r (Liang–Barsky). */
function clipLen(a, b, r) {
  const x0 = r.x, y0 = r.y, x1 = r.x + r.w, y1 = r.y + r.h;
  if (x1 <= x0 || y1 <= y0) return 0;
  let t0 = 0, t1 = 1; const dx = b.x - a.x, dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]]) {
    if (p === 0) { if (q < 0) return 0; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return 0; if (t > t0) t0 = t; } else { if (t < t0) return 0; if (t < t1) t1 = t; }
  }
  return t1 > t0 ? (t1 - t0) * Math.hypot(dx, dy) : 0;
}
const segRectDist = (a, b, r) => {
  if (clipLen(a, b, r) > 0 || inRect(a, r) || inRect(b, r)) return 0;
  const cs = [{ x: r.x, y: r.y }, { x: r.x + r.w, y: r.y }, { x: r.x + r.w, y: r.y + r.h }, { x: r.x, y: r.y + r.h }];
  let d = Math.min(rectDist(a, r), rectDist(b, r));
  for (const c of cs) d = Math.min(d, segPointDist(c, a, b));
  return d;
};
const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
const properlyCross = (p, q, r, s) => {
  const d1 = cross(r, s, p), d2 = cross(r, s, q), d3 = cross(p, q, r), d4 = cross(p, q, s);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
};
function pointInPoly(p, poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}

/** Path `d` → vertex list (absolute M/L/H/V/Q/C/A; Q control = the drawn corner). */
function parseD(d) {
  const tok = d.match(/[A-Za-z]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? [];
  const pts = []; let i = 0, cmd = '', cur = { x: 0, y: 0 };
  const n = () => parseFloat(tok[i++]);
  while (i < tok.length) {
    if (/[A-Za-z]/.test(tok[i])) cmd = tok[i++];
    if (cmd === 'M' || cmd === 'L') { cur = { x: n(), y: n() }; pts.push(cur); }
    else if (cmd === 'H') { cur = { x: n(), y: cur.y }; pts.push(cur); }
    else if (cmd === 'V') { cur = { x: cur.x, y: n() }; pts.push(cur); }
    else if (cmd === 'Q') { const c = { x: n(), y: n() }; cur = { x: n(), y: n() }; pts.push(c, cur); }
    else if (cmd === 'C') { n(); n(); n(); n(); cur = { x: n(), y: n() }; pts.push(cur); }
    else if (cmd === 'A') {
      // a rounded bend (a quarter arc) is read at its corner, as a Q's control
      // point is; a hop's arc only carries the run to its far side
      // (the same reading as the review's `drawnVertices`)
      const r = n(); n(); n(); n(); n();
      const e = { x: n(), y: n() };
      let k = pts.length - 1;
      while (k >= 0 && dist(pts[k], cur) < 0.3) k--;
      const prev = k >= 0 ? pts[k] : null;
      if (prev && arcIsCorner(cur, e)) {
        const L = dist(prev, cur);
        pts.push({ x: cur.x + (cur.x - prev.x) / L * r, y: cur.y + (cur.y - prev.y) / L * r });
      }
      cur = e; pts.push(cur);
    }
    else if (cmd === 'Z' || cmd === 'z') { /* closed */ }
    else { throw new Error('unhandled path command ' + cmd + ' in ' + d.slice(0, 80)); }
  }
  // drop duplicates and collinear same-direction middles
  const out = [];
  for (const p of pts) {
    if (out.length && dist(out[out.length - 1], p) < 0.3) continue;
    out.push(p);
    while (out.length >= 3) {
      const [a, b, c] = out.slice(-3);
      const cr = Math.abs(cross(a, b, c)) / Math.max(1e-9, dist(a, c));
      const dot = (b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y);
      if (cr < 0.35 && dot > 0) out.splice(out.length - 2, 1); else break;
    }
  }
  return out;
}
const segsOf = (pts) => { const s = []; for (let i = 0; i + 1 < pts.length; i++) s.push([pts[i], pts[i + 1]]); return s; };
function axisRuns(pts) {
  const out = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    if (Math.abs(a.y - b.y) < 0.6 && Math.abs(a.x - b.x) > 0.6) out.push({ axis: 'h', c: (a.y + b.y) / 2, lo: Math.min(a.x, b.x), hi: Math.max(a.x, b.x), i });
    else if (Math.abs(a.x - b.x) < 0.6 && Math.abs(a.y - b.y) > 0.6) out.push({ axis: 'v', c: (a.x + b.x) / 2, lo: Math.min(a.y, b.y), hi: Math.max(a.y, b.y), i });
  }
  return out;
}
const pathLen = (pts) => segsOf(pts).reduce((s, [a, b]) => s + dist(a, b), 0);

// ───────────────────────────── svg parsing
const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
function parseSvg(svg) {
  const vb = svg.match(/viewBox="([^"]+)"/)[1].split(/\s+/).map(Number);
  const cls = {};
  for (const m of svg.matchAll(/\.e-([A-Za-z0-9_-]+)\s*\{([^}]*)\}/g)) cls[m[1]] = m[2];
  const markerOn = (style, which) => { const m = style.match(new RegExp(`marker-${which}:\\s*([^;]+)`)); return !!m && !/none/.test(m[1]); };
  const edges = {};
  for (const m of svg.matchAll(/<g data-edge-id="([^"]+)"><path d="([^"]+)" class="e-([A-Za-z0-9_-]+)"(?: style="([^"]*)")?\/>/g)) {
    const style = (cls[m[3]] ?? '') + ';' + (m[4] ?? '');
    // inline wins: take the last declaration of each marker
    const last = (w) => { const all = [...style.matchAll(new RegExp(`marker-${w}:\\s*([^;]+)`, 'g'))]; return all.length ? !/none/.test(all[all.length - 1][1]) : false; };
    edges[unesc(m[1])] = { d: m[2], cls: m[3], pts: parseD(m[2]), end: last('end'), start: last('start'), stroke: (style.match(/stroke:\s*(#[0-9A-Fa-f]+)/g) ?? []).pop() };
    void markerOn;
  }
  const chips = {};
  for (const m of svg.matchAll(/<g data-edge-label="([^"]+)"><rect x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)"/g)) {
    chips[unesc(m[1])] = { x: +m[2], y: +m[3], w: +m[4], h: +m[5] };
  }
  const images = {}; const S_radius = {}; const shadows = new Set();
  const parts = svg.split('<g data-node-id="');
  for (const p of parts.slice(1)) {
    const id = unesc(p.slice(0, p.indexOf('"')));
    const body = p.slice(0, p.search(/<g data-(?:node|edge)-/) > 0 ? p.search(/<g data-(?:node|edge)-/) : p.length);
    const rm = body.match(/^[^"]*" data-kind="[^"]*"><path d="M[^"A]*A([\d.]+)/);
    if (rm) (S_radius[id] = +rm[1]);
    if (/filter="url\(#shadow\)"/.test(body)) shadows.add(id);
    const im = body.match(/<image href="([^"]+)" x="([^"]+)" y="([^"]+)" width="([^"]+)" height="([^"]+)" preserveAspectRatio="([^"]+)"/);
    if (im) images[id] = { key: createHash('sha1').update(unesc(im[1])).digest('hex'), x: +im[2], y: +im[3], w: +im[4], h: +im[5], par: im[6] };
  }
  return { vb: { x: vb[0], y: vb[1], w: vb[2], h: vb[3] }, edges, chips, images, radius: S_radius, shadows };
}

/** The glyph's inked box inside its <image> box ("meet" = contain, centred). */
function inkBoxOf(img, ink) {
  const f = ink[img.key];
  if (!f) return { x: img.x, y: img.y, w: img.w, h: img.h, exact: false };
  const ar = (f.nw || 1) / (f.nh || 1);
  let w = img.w, h = img.h;
  if (/meet/.test(img.par)) { if (img.w / img.h > ar) w = img.h * ar; else h = img.w / ar; }
  const x = img.x + (img.w - w) / 2, y = img.y + (img.h - h) / 2;
  return { x: x + f.x * w, y: y + f.y * h, w: f.w * w, h: f.h * h, exact: true };
}

// ───────────────────────────── per-diagram analysis
/**
 * Every detector over one diagram. Pure: the doc (node rects, parents, edge ends), the
 * exported SVG text, the browser geometry (`geom.js`), the icon ink table (`iconInk.mjs`)
 * and the declared direction ('R' | 'L' | 'D' | 'U' | null) in, the defect report out.
 */
export function analyseDiagram({ id, doc, svg, geom, ink = {}, declared = null }) {
  const S = parseSvg(svg);
  const inkBox = (img) => inkBoxOf(img, ink);
  const nodes = doc.nodes;
  const shown = Object.values(nodes).filter((n) => !n.hidden);
  const frames = shown.filter((n) => FRAME.has(n.kind));
  const solids = shown.filter((n) => !FRAME.has(n.kind) && !SKIP_END.has(n.kind));
  const outline = (n) => (geom.nodes[n.id]?.poly ?? []).map(([x, y]) => ({ x, y }));
  const rectOf = (n) => ({ x: n.x, y: n.y, w: n.w, h: n.h });
  const ancestors = (nid) => { const s = new Set(); let c = nodes[nid]; while (c?.parent && !s.has(c.parent)) { s.add(c.parent); c = nodes[c.parent]; } return s; };
  const E = Object.values(doc.edges).filter((e) => !e.hidden && S.edges[e.id]);
  const P = Object.fromEntries(E.map((e) => [e.id, S.edges[e.id].pts]));
  const runs = Object.fromEntries(E.map((e) => [e.id, axisRuns(P[e.id])]));
  const isSeq = (e) => SKIP_END.has(nodes[e.from.node]?.kind) || SKIP_END.has(nodes[e.to.node]?.kind);
  const lbl = (e) => `${e.from.node ?? '·'}→${e.to.node ?? '·'}${e.label ? ` "${e.label}"` : ''}`;
  const R = {};
  const add = (k, item) => { (R[k] ??= []).push(item); };

  // titles: the frame's text bbox as the browser lays it out
  const titleOf = (f) => { const t = geom.nodes[f.id]?.texts?.[0]; return t && t.w > 0 ? { x: t.x, y: t.y, w: t.w, h: t.h, s: t.s } : null; };

  // ── D1 near-parallel (3–9 px) and D10 coincident (< 3 px) runs
  for (let i = 0; i < E.length; i++) for (let j = i + 1; j < E.length; j++) {
    const a = E[i], b = E[j];
    let best = null, bestCo = null;
    for (const ra of runs[a.id]) for (const rb of runs[b.id]) {
      if (ra.axis !== rb.axis) continue;
      const gap = Math.abs(ra.c - rb.c), ov = Math.min(ra.hi, rb.hi) - Math.max(ra.lo, rb.lo);
      if (ov <= T.parMin) continue;
      if (gap >= T.parLo && gap <= T.parHi) { if (!best || ov > best.ov) best = { gap: r1(gap), ov: r1(ov), axis: ra.axis, at: ra.axis === 'h' ? { y: r1(ra.c), x0: r1(Math.max(ra.lo, rb.lo)), x1: r1(Math.min(ra.hi, rb.hi)) } : { x: r1(ra.c), y0: r1(Math.max(ra.lo, rb.lo)), y1: r1(Math.min(ra.hi, rb.hi)) } }; }
      else if (gap < T.parLo) { if (!bestCo || ov > bestCo.ov) bestCo = { gap: r1(gap), ov: r1(ov), axis: ra.axis, at: ra.axis === 'h' ? { y: r1(ra.c), x0: r1(Math.max(ra.lo, rb.lo)), x1: r1(Math.min(ra.hi, rb.hi)) } : { x: r1(ra.c), y0: r1(Math.max(ra.lo, rb.lo)), y1: r1(Math.min(ra.hi, rb.hi)) } }; }
    }
    if (best) add('D1_doubled', { a: lbl(a), b: lbl(b), ...best, sev: best.ov });
    if (bestCo) {
      const bus = (a.from.node && a.from.node === b.from.node) || (a.to.node && a.to.node === b.to.node);
      const differ = (a.label ?? '') !== (b.label ?? '') || S.edges[a.id].cls !== S.edges[b.id].cls;
      // a fan sharing a trunk is a deliberate bus — unless the two lines mean different things
      // (Yes/No out of one decision) or one is not a fan at all
      if (!bus || differ) add('D10_shared_track', { a: lbl(a), b: lbl(b), bus, differ, ...bestCo, sev: bestCo.ov });
    }
  }

  // ── D2 frame titles: crossed text, and runs inside the title band
  for (const f of frames) {
    const t = titleOf(f); if (!t) continue;
    const tr = grow(t, T.titlePad);
    const bandBottom = t.y + t.h + 4;
    for (const e of E) {
      const segs = segsOf(P[e.id]);
      const L = segs.reduce((s, [a, b]) => s + clipLen(a, b, tr), 0);
      if (L > 0) add('D2_title_crossed', { frame: f.text ?? f.id, edge: lbl(e), len: r1(L), title: { x: r1(t.x), y: r1(t.y), w: r1(t.w), h: r1(t.h) }, sev: L });
      for (const r of runs[e.id]) {
        if (r.axis !== 'h' || r.c <= f.y + 1 || r.c >= bandBottom) continue;
        const ov = Math.min(r.hi, f.x + f.w) - Math.max(r.lo, f.x);
        if (ov > 20) add('D2b_in_title_band', { frame: f.text ?? f.id, edge: lbl(e), y: r1(r.c), ov: r1(ov), band: [r1(f.y), r1(bandBottom)], sev: ov });
      }
    }
  }

  // ── D3 end meets drawn content;  D8 arrowheads;  D11 decision vertices;  D9b through own shape
  const heads = {}; // node -> [{p, edge}]
  for (const e of E) {
    if (isSeq(e)) continue;
    const pts = P[e.id]; if (pts.length < 2) continue;
    for (const side of ['from', 'to']) {
      const nid = e[side].node; const n = nid && nodes[nid]; if (!n || FRAME.has(n.kind) || SKIP_END.has(n.kind)) continue;
      const p = side === 'from' ? pts[0] : pts[pts.length - 1];
      const q = side === 'from' ? pts[1] : pts[pts.length - 2];
      const img = S.images[nid];
      let gap, what;
      const caption = geom.nodes[nid]?.texts?.find((t) => t.w > 0);
      if (img && (n.kind === 'cloudTile' || n.kind === 'icon' || n.kind === 'image')) {
        const box = inkBox(img); gap = rectDist(p, box); what = 'glyph ink';
        const capGap = caption ? rectDist(p, caption) : Infinity;
        // a connector that meets the tile under its name (a bus trunk out of a hub tile) is attached
        // to the tile: the name is part of it, and a line through the name would strike it
        // (on the tile's own bottom edge, beneath the name, within the name's width)
        const underName = !!caption && capGap <= n.y + n.h - (caption.y + caption.h) + T.endGap && p.y >= caption.y + caption.h - 1
          && p.y <= n.y + n.h + T.endGap && p.x >= caption.x - T.endGap && p.x <= caption.x + caption.w + T.endGap;
        if (gap > T.endGap && !underName) add('D3_end_gap', { edge: lbl(e), end: side, node: nid, kind: n.kind, gap: r1(gap), p: { x: r1(p.x), y: r1(p.y) }, glyph: { x: r1(box.x), y: r1(box.y), w: r1(box.w), h: r1(box.h) }, meetsCaption: capGap <= T.endGap, sev: gap });
      } else {
        const poly = outline(n);
        if (poly.length > 2) {
          gap = polyDist(p, [...poly, poly[0]]); what = 'outline';
          if (gap > T.endGap) add('D3_end_gap', { edge: lbl(e), end: side, node: nid, kind: n.kind, gap: r1(gap), inside: pointInPoly(p, poly), p: { x: r1(p.x), y: r1(p.y) }, sev: gap });
        }
      }
      void what;
      // through own shape: a connector segment that crosses the drawn content of its own end
      // (outline polygon; glyph ink box for icon tiles) for more than 8 px
      const ownBox = img && (n.kind === 'cloudTile' || n.kind === 'icon' || n.kind === 'image') ? grow(inkBox(img), -2) : null;
      const ownPoly = outline(n);
      const insideLen = (a, b) => {
        if (ownBox) return clipLen(a, b, ownBox);
        if (ownPoly.length < 3) return clipLen(a, b, grow(rectOf(n), -4));
        const L = dist(a, b), k = Math.max(2, Math.ceil(L)); let c = 0;
        for (let s2 = 0; s2 <= k; s2++) { const m = { x: a.x + (b.x - a.x) * s2 / k, y: a.y + (b.y - a.y) * s2 / k }; if (pointInPoly(m, ownPoly) && polyDist(m, [...ownPoly, ownPoly[0]]) > 4) c++; }
        return c * L / k;
      };
      if (side === 'from') {
        const own = segsOf(pts).reduce((s2, [a, b]) => s2 + insideLen(a, b), 0);
        if (own > 8) add('D9b_through_own_shape', { edge: lbl(e), end: 'from', node: nid, len: r1(own), sev: own });
      } else if (e.to.node !== e.from.node) {
        const own = segsOf(pts).reduce((s2, [a, b]) => s2 + insideLen(a, b), 0);
        if (own > 8) add('D9b_through_own_shape', { edge: lbl(e), end: 'to', node: nid, len: r1(own), sev: own });
      }
      // decisions connect at vertices
      if (n.kind === 'decision') {
        const vs = [{ x: n.x + n.w / 2, y: n.y }, { x: n.x + n.w, y: n.y + n.h / 2 }, { x: n.x + n.w / 2, y: n.y + n.h }, { x: n.x, y: n.y + n.h / 2 }];
        const dv = Math.min(...vs.map((v) => dist(v, p)));
        if (dv > T.vertex) add('D11_decision_off_vertex', { edge: lbl(e), end: side, node: nid, fromVertex: r1(dv), p: { x: r1(p.x), y: r1(p.y) }, sev: dv });
      }
      const head = side === 'to' ? S.edges[e.id].end : S.edges[e.id].start;
      if (head) {
        (heads[nid] ??= []).push({ p, e: lbl(e), bus: e.bus || null });
        if (n.kind !== 'decision') {
          // corner: within the corner radius of a bbox corner, measured along the face
          const rad = S.radius[nid] ?? 0;
          const onV = Math.abs(p.x - n.x) < 3 || Math.abs(p.x - n.x - n.w) < 3; // left/right face
          const along = onV ? Math.min(Math.abs(p.y - n.y), Math.abs(p.y - n.y - n.h)) : Math.min(Math.abs(p.x - n.x), Math.abs(p.x - n.x - n.w));
          const onFace = rectDist(p, rectOf(n)) < 3;
          const tile = n.kind === 'cloudTile' || n.kind === 'icon';
          if (onFace && !tile && rad > 0 && along < rad) add('D8a_head_on_corner', { edge: lbl(e), node: nid, kind: n.kind, along: r1(along), radius: r1(rad), p: { x: r1(p.x), y: r1(p.y) }, sev: rad - along });
        }
        // the last straight run before the head
        const stub = dist(p, q);
        if (stub < T.jog && pts.length > 2) add('D4b_head_after_bend', { edge: lbl(e), node: nid, stub: r1(stub), p: { x: r1(p.x), y: r1(p.y) }, sev: T.jog - stub });
      }
    }
  }
  for (const [nid, hs] of Object.entries(heads)) for (let i = 0; i < hs.length; i++) for (let j = i + 1; j < hs.length; j++) {
    // two members of one drawn bus arrive as one: the trunk is the merge (LAYOUT-LOOPS-1)
    if (hs[i].bus && hs[i].bus === hs[j].bus) continue;
    const d = dist(hs[i].p, hs[j].p);
    if (d < T.portSame) add('D8b_heads_same_point', { node: nid, a: hs[i].e, b: hs[j].e, d: r1(d), p: { x: r1(hs[i].p.x), y: r1(hs[i].p.y) }, sev: T.portSame - d + 10 });
    else if (d < T.portCrowd) add('D8c_heads_crowded', { node: nid, a: hs[i].e, b: hs[j].e, d: r1(d), sev: T.portCrowd - d });
  }

  // ── D4 jogs: interior segments shorter than 12 px
  for (const e of E) {
    if (isSeq(e)) continue;
    const pts = P[e.id];
    for (let i = 1; i + 2 < pts.length; i++) {
      const L = dist(pts[i], pts[i + 1]);
      if (L < T.jog) add('D4_jog', { edge: lbl(e), len: r1(L), at: { x: r1(pts[i].x), y: r1(pts[i].y) }, sev: T.jog - L });
    }
  }

  // ── D5 label chips
  const chipList = E.filter((e) => S.chips[e.id]).map((e) => ({ e, r: S.chips[e.id] }));
  const chipOwn = [];
  for (const { e, r } of chipList) {
    const own = Math.min(...segsOf(P[e.id]).map(([a, b]) => segRectDist(a, b, r)));
    chipOwn.push({ edge: lbl(e), own: r1(own) });
    if (own > T.chipFar) add('D5_chip_far', { edge: lbl(e), dist: r1(own), chip: { x: r1(r.x), y: r1(r.y), w: r1(r.w), h: r1(r.h) }, sev: own });
    let nearest = Infinity, nearestE = null;
    for (const o of E) {
      if (o === e) continue;
      const d = Math.min(...segsOf(P[o.id]).map(([a, b]) => segRectDist(a, b, r)));
      if (d <= 1) add('D5b_chip_touches_edge', { edge: lbl(e), other: lbl(o), chip: { x: r1(r.x), y: r1(r.y) }, sev: 10 });
      if (d < nearest) { nearest = d; nearestE = o; }
    }
    if (nearestE && nearest + 4 < own && nearest < 24) add('D5c_chip_ambiguous', { edge: lbl(e), own: r1(own), other: lbl(nearestE), otherDist: r1(nearest), sev: own - nearest });
    // what is drawn: an icon tile is its glyph plus its caption, not its (invisible) box
    const drawn = (n) => S.images[n.id] && (n.kind === 'cloudTile' || n.kind === 'icon') ? [inkBox(S.images[n.id]), ...(geom.nodes[n.id]?.texts ?? []).filter((t) => t.w > 0)] : [rectOf(n)];
    for (const n of solids) if (drawn(n).some((b) => rectsHit(r, b))) add('D5d_chip_on_shape', { edge: lbl(e), node: n.id, own: n.id === e.from.node || n.id === e.to.node, sev: 10 });
    for (const f of frames) { const t = titleOf(f); if (t && rectsHit(r, t)) add('D5e_chip_on_title', { edge: lbl(e), frame: f.text ?? f.id, sev: 10 }); }
  }
  for (let i = 0; i < chipList.length; i++) for (let j = i + 1; j < chipList.length; j++)
    if (rectsHit(chipList[i].r, chipList[j].r)) add('D5f_chip_on_chip', { a: lbl(chipList[i].e), b: lbl(chipList[j].e), sev: 10 });

  // ── D6 transit through a foreign frame;  D6b riding a frame border
  for (const e of E) {
    if (isSeq(e)) continue;
    const anc = new Set([...ancestors(e.from.node), ...ancestors(e.to.node), e.from.node, e.to.node]);
    for (const f of frames) {
      const segs = segsOf(P[e.id]);
      if (!anc.has(f.id)) {
        const L = segs.reduce((s, [a, b]) => s + clipLen(a, b, grow(rectOf(f), -2)), 0);
        if (L > 4) add('D6_through_foreign_frame', { edge: lbl(e), frame: f.text ?? f.id, len: r1(L), sev: L });
      }
      for (const r of runs[e.id]) {
        const lines = r.axis === 'h' ? [[f.y, f.x, f.x + f.w], [f.y + f.h, f.x, f.x + f.w]] : [[f.x, f.y, f.y + f.h], [f.x + f.w, f.y, f.y + f.h]];
        for (const [c, lo, hi] of lines) {
          const ov = Math.min(r.hi, hi) - Math.max(r.lo, lo);
          if (Math.abs(r.c - c) <= T.borderBand && ov > T.borderMin) add('D6b_rides_frame_border', { edge: lbl(e), frame: f.text ?? f.id, off: r1(Math.abs(r.c - c)), ov: r1(ov), sev: ov });
        }
      }
    }
  }

  // ── D9 through a shape that is neither end;  D17 crossings;  D16 detours
  const detours = [];
  for (const e of E) {
    if (isSeq(e)) continue;
    let rode = false;
    for (const n of solids) {
      if (n.id === e.from.node || n.id === e.to.node) continue;
      const L = segsOf(P[e.id]).reduce((s, [a, b]) => s + clipLen(a, b, grow(rectOf(n), -3)), 0);
      if (L > 0) add('D9_through_shape', { edge: lbl(e), node: n.id, len: r1(L), sev: L });
      // D9c: along the shape's outline, on or just off it — the line reads as the box's edge
      // (LAYOUT-LARGE-1: x-etl-td-2's Support tickets drawn along CRM export's top)
      else if (!rode) for (const r of runs[e.id]) {
        const lines = r.axis === 'h' ? [[n.y, n.x, n.x + n.w], [n.y + n.h, n.x, n.x + n.w]] : [[n.x, n.y, n.y + n.h], [n.x + n.w, n.y, n.y + n.h]];
        if (lines.some(([c, lo, hi]) => Math.abs(r.c - c) <= T.outlineBand && Math.min(r.hi, hi) - Math.max(r.lo, lo) > T.borderMin)) { add('D9c_rides_shape_outline', { edge: lbl(e), node: n.id }); rode = true; break; }
      }
    }
    const pts = P[e.id], a = pts[0], b = pts[pts.length - 1];
    const man = Math.abs(a.x - b.x) + Math.abs(a.y - b.y), L = pathLen(pts);
    detours.push({ edge: lbl(e), len: Math.round(L), direct: Math.round(man), ratio: r1(L / Math.max(1, man)) });
    if (L - man > 250 && L > 1.8 * man) add('D16_detour', { edge: lbl(e), len: Math.round(L), direct: Math.round(man), ratio: r1(L / Math.max(1, man)), sev: L - man });
  }
  let crossPairs = 0, crossPts = 0;
  const crossAt = []; // where they cross, for the review sheet's markers (first point per pair)
  for (let i = 0; i < E.length; i++) for (let j = i + 1; j < E.length; j++) {
    const a = E[i], b = E[j];
    const ends = new Set([a.from.node, a.to.node]);
    if (ends.has(b.from.node) || ends.has(b.to.node)) continue;
    let k = 0, at = null;
    for (const [p, q] of segsOf(P[a.id])) for (const [r, s] of segsOf(P[b.id])) if (properlyCross(p, q, r, s)) {
      k++;
      if (!at) { const t = cross(r, s, p) / (cross(r, s, p) - cross(r, s, q)); at = { x: r1(p.x + (q.x - p.x) * t), y: r1(p.y + (q.y - p.y) * t) }; }
    }
    if (k) { crossPairs++; crossPts += k; crossAt.push({ a: lbl(a), b: lbl(b), ...at }); }
  }

  // ── D12 reading order: acyclic connectors that run against the flow, and frames out of order
  const adj = {}; for (const e of E) (adj[e.from.node] ??= []).push(e.to.node);
  const reaches = (s, t) => { const seen = new Set([s]); const st = [s]; while (st.length) { const c = st.pop(); if (c === t) return true; for (const x of adj[c] ?? []) if (!seen.has(x)) { seen.add(x); st.push(x); } } return false; };
  const ctr = (n) => ({ x: n.x + n.w / 2, y: n.y + n.h / 2 });
  const flowE = E.filter((e) => !isSeq(e) && nodes[e.from.node] && nodes[e.to.node] && !FRAME.has(nodes[e.from.node].kind) && !reaches(e.to.node, e.from.node));
  let dir = (doc.meta?.direction ?? '').toString();
  const vote = { R: 0, L: 0, D: 0, U: 0 };
  for (const e of flowE) { const a = ctr(nodes[e.from.node]), b = ctr(nodes[e.to.node]); const dx = b.x - a.x, dy = b.y - a.y; if (Math.abs(dx) > Math.abs(dy)) vote[dx > 0 ? 'R' : 'L']++; else vote[dy > 0 ? 'D' : 'U']++; }
  const main = declared ?? Object.entries(vote).sort((x, y) => y[1] - x[1])[0]?.[0] ?? 'D';
  dir = main;
  const against = (a, b) => (main === 'R' ? b.x - a.x : main === 'L' ? a.x - b.x : main === 'D' ? b.y - a.y : a.y - b.y) < -20;
  // a mind map radiates from its root: no flow to run against (as the review's `radial`)
  if (doc.meta?.kind !== 'mindmap') for (const e of flowE) if (against(ctr(nodes[e.from.node]), ctr(nodes[e.to.node]))) add('D12_against_flow', { edge: lbl(e), main, sev: 1 });
  // the flow's axis: how much of the forward flow (every connector but the back edges of a
  // depth-first walk in declaration order, so a state machine's cycles count too) travels along
  // the declared reading direction. D12 counts only connectors outside cycles running backwards;
  // a declared left-to-right state machine drawn top to bottom has none of those.
  let flowAxis = null;
  if (declared && doc.meta?.kind !== 'mindmap') {
    const ids = solids.map((n) => n.id);
    const out = {}; for (const e of E) if (!isSeq(e) && nodes[e.from.node] && nodes[e.to.node] && e.from.node !== e.to.node) (out[e.from.node] ??= []).push(e);
    const state = {}; const back = new Set();
    const indeg = {}; for (const e of E) indeg[e.to.node] = (indeg[e.to.node] ?? 0) + 1;
    const roots = [...ids.filter((x) => !indeg[x]), ...ids];
    for (const r of roots) {
      if (state[r]) continue;
      const st = [[r, 0]]; state[r] = 1;
      while (st.length) {
        const top = st[st.length - 1]; const es = out[top[0]] ?? [];
        if (top[1] >= es.length) { state[top[0]] = 2; st.pop(); continue; }
        const e = es[top[1]++]; const t = e.to.node;
        if (state[t] === 1) back.add(e.id); else if (!state[t]) { state[t] = 1; st.push([t, 0]); }
      }
    }
    let along = 0, total = 0;
    for (const es of Object.values(out)) for (const e of es) {
      if (back.has(e.id) || FRAME.has(nodes[e.from.node].kind) || FRAME.has(nodes[e.to.node].kind)) continue;
      const a = ctr(nodes[e.from.node]), b = ctr(nodes[e.to.node]);
      const f = main === 'R' ? b.x - a.x : main === 'L' ? a.x - b.x : main === 'D' ? b.y - a.y : a.y - b.y;
      const p = main === 'R' || main === 'L' ? Math.abs(b.y - a.y) : Math.abs(b.x - a.x);
      along += f; total += Math.abs(f) + p;
    }
    if (total > 0) flowAxis = { share: Math.round(1000 * along / total) / 1000, total: Math.round(total) };
    // D12c: the flow mostly runs across (or against) the declared axis (`src/layout/designRules`-free;
    // mirrored in `src/layout/compiler/objective/review.ts`)
    if (flowAxis && flowAxis.share < T.axisShare) add('D12c_off_axis', { share: flowAxis.share, main, sev: T.axisShare - flowAxis.share });
  }
  // D16b: a connector that runs past both its ends along an axis and comes back (a zig-zag:
  // out of the hub's side, beyond the target, back to it) — farther than T.backtrack
  for (const e of E) {
    if (isSeq(e)) continue;
    const pts = P[e.id]; if (!pts || pts.length < 3) continue;
    const a = pts[0], b = pts[pts.length - 1];
    let over = 0;
    for (const k of ['x', 'y']) {
      const lo = Math.min(a[k], b[k]), hi = Math.max(a[k], b[k]);
      const mn = Math.min(...pts.map((q) => q[k])), mx = Math.max(...pts.map((q) => q[k]));
      over = Math.max(over, mx - hi, lo - mn);
    }
    if (over > T.backtrack) add('D16b_backtrack', { edge: lbl(e), over: r1(over), sev: over });
  }
  // D16c: connectors long for the drawing's shapes — the mean centre-to-centre distance over the median shape's
  // w + h (scale-free: a drawing twice the size reads the same), past T.longSlack (LAYOUT-LOOPS-1)
  {
    const es = E.filter((e) => !isSeq(e) && (P[e.id]?.length ?? 0) > 1);
    const sz = solids.map((n) => n.w + n.h).sort((a, b) => a - b);
    if (es.length && sz.length && sz[sz.length >> 1] > 0) {
      let len = 0;
      // centre to centre, along the two axes: the eye's travel between the two shapes — not the route's (a bus's shared
      // trunk is one line; D16 reads detours) nor its ports' (which face a connector arrives on is not how far apart the shapes stand)
      for (const e of es) { const a = nodes[e.from.node], b = nodes[e.to.node]; if (a && b) len += Math.abs(b.x + b.w / 2 - a.x - a.w / 2) + Math.abs(b.y + b.h / 2 - a.y - a.h / 2); }
      const ratio = Math.round(len / es.length / sz[sz.length >> 1] * 100) / 100;
      if (ratio > T.longSlack) add('D16c_long_connectors', { ratio, sev: ratio });
    }
  }
  // frames: a frame-level connector between two frames should run with the flow
  const frameOf = (nid) => { let c = nodes[nid]; while (c?.parent) { if (FRAME.has(nodes[c.parent]?.kind)) return c.parent; c = nodes[c.parent]; } return null; };
  const fe = new Set();
  for (const e of flowE) { const A = frameOf(e.from.node), B = frameOf(e.to.node); if (A && B && A !== B) fe.add(A + '>' + B); }
  for (const k of fe) { const [A, B] = k.split('>'); if (fe.has(B + '>' + A)) continue; if (against(ctr(nodes[A]), ctr(nodes[B]))) add('D12b_frame_against_flow', { from: nodes[A].text ?? A, to: nodes[B].text ?? B, main, sev: 1 }); }

  // ── D13 near-miss alignment: frames and sibling shapes 0.5–24 px (frames) / 0.5–10 px (shapes) off
  for (let i = 0; i < frames.length; i++) for (let j = i + 1; j < frames.length; j++) {
    const a = frames[i], b = frames[j]; if (a.parent !== b.parent) continue;
    const sideBySide = a.x + a.w <= b.x || b.x + b.w <= a.x, stacked = a.y + a.h <= b.y || b.y + b.h <= a.y;
    const vOverlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y), hOverlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    if (sideBySide && vOverlap > 0) { const d = Math.abs(a.y - b.y); if (d > 0.5 && d <= 40) add('D13_frame_misaligned', { a: a.text ?? a.id, b: b.text ?? b.id, edge: 'top', d: r1(d), sev: d }); }
    if (stacked && hOverlap > 0) { const d = Math.abs(a.x - b.x); if (d > 0.5 && d <= 40) add('D13_frame_misaligned', { a: a.text ?? a.id, b: b.text ?? b.id, edge: 'left', d: r1(d), sev: d }); }
  }
  for (let i = 0; i < solids.length; i++) for (let j = i + 1; j < solids.length; j++) {
    const a = solids[i], b = solids[j]; if (a.parent !== b.parent) continue;
    const ca = ctr(a), cb = ctr(b);
    const dy = Math.abs(ca.y - cb.y), dx = Math.abs(ca.x - cb.x);
    if (dy > 0.5 && dy <= 10 && dx > 20) add('D13b_shape_misaligned', { a: a.id, b: b.id, axis: 'row', d: r1(dy), sev: dy });
    if (dx > 0.5 && dx <= 10 && dy > 20) add('D13b_shape_misaligned', { a: a.id, b: b.id, axis: 'col', d: r1(dx), sev: dx });
  }

  // ── D18 a shape's own text spilling over its drawn outline (document wave, diamond facets)
  for (const n of solids) {
    if (S.images[n.id] || ['person', 'actor', 'text'].includes(n.kind)) continue;
    const poly = outline(n); if (poly.length < 3) continue;
    for (const t of geom.nodes[n.id]?.texts ?? []) {
      if (!(t.w > 0)) continue;
      // glyph boxes carry ~20% leading; test the ink band, not the line box
      const ink = { x: t.x + 1, y: t.y + t.h * 0.2, w: t.w - 2, h: t.h * 0.62 };
      const cs = [{ x: ink.x, y: ink.y }, { x: ink.x + ink.w, y: ink.y }, { x: ink.x, y: ink.y + ink.h }, { x: ink.x + ink.w, y: ink.y + ink.h }];
      const out = Math.max(0, ...cs.filter((c) => !pointInPoly(c, poly)).map((c) => polyDist(c, [...poly, poly[0]])));
      if (out > 1.5) add('D18_text_overflows_shape', { node: n.id, kind: n.kind, text: t.s, over: r1(out), sev: out });
    }
  }

  // ── D14 size consistency per kind
  const sizes = {};
  // by type, as the review's `textSizedKinds` (D14-TYPES): a mind map's
  // branches and a sequence's heads, notes and frames follow their words
  const textSized = doc.meta?.kind === 'mindmap' ? 'all'
    : shown.some((n) => n.kind === 'lifeline') ? new Set(['actor', 'note', 'fragment']) : null;
  for (const n of textSized === 'all' ? [] : solids) {
    if (n.kind === 'umlClass' || n.kind === 'umlInterface' || textSized?.has(n.kind)) continue;
    (sizes[n.kind] ??= []).push(n);
  }
  const sizeStats = {};
  for (const [k, ns] of Object.entries(sizes)) {
    if (ns.length < 3) continue;
    const ws = ns.map((n) => n.w), hs = ns.map((n) => n.h);
    const cv = (v) => { const m = v.reduce((s, x) => s + x, 0) / v.length; return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / v.length) / m; };
    const distinct = new Set(ns.map((n) => `${Math.round(n.w)}x${Math.round(n.h)}`)).size;
    sizeStats[k] = { n: ns.length, distinct, cvW: r1(cv(ws) * 100) / 100, cvH: r1(cv(hs) * 100) / 100 };
    if (distinct > 1 && (cv(ws) > 0.12 || cv(hs) > 0.12)) add('D14_size_inconsistent', { kind: k, n: ns.length, distinct, cvW: sizeStats[k].cvW, cvH: sizeStats[k].cvH, sev: Math.max(cv(ws), cv(hs)) * 100 });
  }

  // ── D15 lifelines detached from their headers
  for (const l of shown.filter((n) => n.kind === 'lifeline')) {
    const head = shown.find((n) => !SKIP_END.has(n.kind) && Math.abs(ctr(n).x - ctr(l).x) < 3 && n.y < l.y);
    if (!head) continue;
    const cap = geom.nodes[head.id]?.texts?.find((t) => t.w > 0);
    const bottom = Math.max(head.y + head.h, cap ? cap.y + cap.h : 0);
    const gap = l.y - bottom;
    if (gap > 12) add('D15_lifeline_detached', { lifeline: l.id, header: head.id, gap: r1(gap), sev: gap });
  }

  // ── N1 / N2 notes: a marker, badge, leader or the panel on a shape, a label or text; a note with no anchor
  const NB = noteBoxesFromSvg(svg);
  if (NB.boxes.length || (doc.notes ?? []).length) {
    const ND = noteDefects({
      boxes: NB.boxes, leaders: NB.leaders,
      nodes: shown.filter((n) => !SKIP_END.has(n.kind)).map((n) => ({ id: n.id, rect: rectOf(n), frame: FRAME.has(n.kind) })),
      chips: Object.values(S.chips),
      texts: shown.flatMap((n) => (geom.nodes[n.id]?.texts ?? []).filter((t) => t.w > 0).map((t) => ({ id: n.id, rect: { x: t.x, y: t.y, w: t.w, h: t.h } }))),
      orphans: orphanNoteIds(doc),
    });
    for (const [k, items] of Object.entries(ND)) for (const it of items) add(k, it);
  }

  // ── D7 empty area: content bbox, page fill, aspect, largest empty rectangle, emptiest frame
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const hitB = (x, y) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  for (const n of shown) { hitB(n.x, n.y); hitB(n.x + n.w, n.y + n.h); for (const t of geom.nodes[n.id]?.texts ?? []) if (t.w > 0) { hitB(t.x, t.y); hitB(t.x + t.w, t.y + t.h); } }
  for (const e of E) for (const p of P[e.id]) hitB(p.x, p.y);
  for (const r of Object.values(S.chips)) { hitB(r.x, r.y); hitB(r.x + r.w, r.y + r.h); }
  for (const b of NB.boxes) { hitB(b.rect.x, b.rect.y); hitB(b.rect.x + b.rect.w, b.rect.y + b.rect.h); }
  const cw = x1 - x0, ch = y1 - y0;
  const C = T.cell, gx = Math.ceil(cw / C), gy = Math.ceil(ch / C);
  const occ = Array.from({ length: gy }, () => new Uint8Array(gx));
  const mark = (r) => { for (let y = Math.max(0, Math.floor((r.y - y0) / C)); y <= Math.min(gy - 1, Math.floor((r.y + r.h - y0) / C)); y++) for (let x = Math.max(0, Math.floor((r.x - x0) / C)); x <= Math.min(gx - 1, Math.floor((r.x + r.w - x0) / C)); x++) occ[y][x] = 1; };
  for (const n of solids) mark(rectOf(n));
  for (const n of shown) for (const t of geom.nodes[n.id]?.texts ?? []) if (t.w > 0) mark(t);
  for (const r of Object.values(S.chips)) mark(r);
  for (const b of NB.boxes) mark(b.rect);
  for (const e of E) for (const [a, b] of segsOf(P[e.id])) { const L = dist(a, b), k = Math.max(1, Math.ceil(L / (C / 2))); for (let s = 0; s <= k; s++) { const x = a.x + (b.x - a.x) * s / k, y = a.y + (b.y - a.y) * s / k; mark({ x, y, w: 0, h: 0 }); } }
  // largest all-empty rectangle (histogram method) that is a hole: a maximal empty rectangle in a
  // corner of the content box is the outline's notch (beside a hub, above a tree's root), not
  // room between the drawing's parts (LAYOUT-ARRANGE-1: x-org-lr-1's corner above its CEO)
  const openBelow = (y, sx, ex) => { if (y + 1 >= gy) return false; for (let x = sx; x < ex; x++) if (occ[y + 1][x]) return false; return true; };
  const cornered = (y, sx, ex, sh) => (sx === 0 || ex === gx) && (y - sh + 1 === 0 || y === gy - 1);
  let best = { a: 0 }; const hgt = new Array(gx).fill(0);
  for (let y = 0; y < gy; y++) {
    for (let x = 0; x < gx; x++) hgt[x] = occ[y][x] ? 0 : hgt[x] + 1;
    const st = [];
    for (let x = 0; x <= gx; x++) {
      const h = x < gx ? hgt[x] : 0; let start = x;
      while (st.length && st[st.length - 1][1] >= h) { const [sx, sh] = st.pop(); const a = sh * (x - sx); if (a > best.a && !openBelow(y, sx, x) && !cornered(y, sx, x, sh)) best = { a, x: sx, y: y - sh + 1, w: x - sx, h: sh }; start = sx; }
      st.push([start, h]);
    }
  }
  const usedCells = occ.reduce((s, row) => s + row.reduce((t, v) => t + v, 0), 0);
  const page = S.vb;
  const empty = {
    page: { w: page.w, h: page.h }, content: { x: r1(x0), y: r1(y0), w: r1(cw), h: r1(ch) },
    pageFill: r1((cw * ch) / (page.w * page.h) * 100), aspect: +(cw / ch).toFixed(2),
    inkFill: r1(usedCells / (gx * gy) * 100),
    hole: best.a ? { x: r1(x0 + best.x * C), y: r1(y0 + best.y * C), w: best.w * C, h: best.h * C, pctOfContent: r1(best.a / (gx * gy) * 100) } : null,
  };
  for (const f of frames) {
    const kids = shown.filter((n) => n.parent === f.id);
    if (!kids.length) continue;
    let kx0 = Infinity, ky0 = Infinity, kx1 = -Infinity, ky1 = -Infinity;
    for (const k of kids) { kx0 = Math.min(kx0, k.x); ky0 = Math.min(ky0, k.y); kx1 = Math.max(kx1, k.x + k.w); ky1 = Math.max(ky1, k.y + k.h); }
    const kidArea = kids.filter((k) => !FRAME.has(k.kind)).reduce((s, k) => s + k.w * k.h, 0) + kids.filter((k) => FRAME.has(k.kind)).reduce((s, k) => s + k.w * k.h, 0);
    const fill = kidArea / (f.w * f.h);
    if (fill < 0.25) add('D7b_sparse_frame', { frame: f.text ?? f.id, fill: r1(fill * 100), size: `${Math.round(f.w)}x${Math.round(f.h)}`, kids: kids.length, sev: (0.25 - fill) * 100 });
    // D7e: slack against the frame's own tightest arrangement. A frame of four
    // 132 x 56 boxes in three ranks cannot reach 25 % at the engine's gaps
    // (56 between shapes, 84 between ranks, 24 padding, 28 title), so D7b
    // flags it however well it is packed. This compares the frame with the
    // same ranks packed at those gaps and flags what is more than 1.2x that.
    const horiz = dir === 'R' || dir === 'L';
    const key = (k) => (horiz ? k.x + k.w / 2 : k.y + k.h / 2);
    const cols = [];
    for (const v of kids.map(key).sort((a, b) => a - b)) { const l = cols[cols.length - 1]; if (l && v - l[l.length - 1] <= 20) l.push(v); else cols.push([v]); }
    const per = cols.map((c) => kids.filter((k) => c.includes(key(k))));
    const along = per.reduce((t, c) => t + Math.max(...c.map((k) => (horiz ? k.w : k.h))), 0) + T.rankGap * (per.length - 1);
    const across = Math.max(...per.map((c) => c.reduce((t, k) => t + (horiz ? k.h : k.w), 0) + T.nodeGap * (c.length - 1)));
    const tight = ((horiz ? along : across) + 2 * T.framePad) * ((horiz ? across : along) + 2 * T.framePad + T.frameHead);
    const slack = (f.w * f.h) / tight;
    if (slack > T.frameSlack) add('D7e_frame_slack', { frame: f.text ?? f.id, slack: +slack.toFixed(2), fill: r1(fill * 100), size: `${Math.round(f.w)}x${Math.round(f.h)}`, ranks: per.map((c) => c.length).join(''), sev: (slack - 1) * 100 });
  }
  const aspectBad = empty.aspect > 2.6 || empty.aspect < 0.62;
  if (empty.pageFill < 70) add('D7_page_empty', { pageFill: empty.pageFill, sev: 100 - empty.pageFill });
  if (aspectBad) add('D7c_aspect', { aspect: empty.aspect, sev: Math.abs(Math.log(empty.aspect / 1.6)) * 10 });
  if (empty.hole && empty.hole.pctOfContent > 12) add('D7d_empty_hole', { ...empty.hole, sev: empty.hole.pctOfContent });

  for (const k of Object.keys(R)) R[k].sort((a, b) => (b.sev ?? 0) - (a.sev ?? 0));

  // ── editorial design rules (src/layout/designRules.ts) on the exported geometry. Kept
  // apart from `defects` on purpose: `tools/review/score.mjs` never reads it.
  let design = null;
  try {
    design = designRules({
      svg,
      nodes: shown.map((n) => ({ id: n.id, kind: n.kind, x: n.x, y: n.y, w: n.w, h: n.h, text: n.text, parent: n.parent, emphasis: nodeEmphasis(n), shadow: S.shadows.has(n.id), radius: S.radius[n.id] })),
      edges: E.map((e) => ({
        id: e.id, from: e.from.node, to: e.to.node, label: e.label, pts: P[e.id], chip: S.chips[e.id] ?? null,
        corners: cornerRadiiOfPath(S.edges[e.id].d), hops: hopsOfPath(S.edges[e.id].d),
        orthogonal: e.routing !== 'straight' && e.routing !== 'curved', seq: isSeq(e), emphasis: edgeEmphasis(e),
        ...(e.bus ? { bus: e.bus } : {}),
      })),
    });
  } catch (err) { design = { error: String(err?.message ?? err) }; }
  return { id, edges: E.length, nodes: solids.length, frames: frames.length, dir, flowAxis, chipOwn, crossings: { pairs: crossPairs, points: crossPts, at: crossAt }, detours: detours.sort((a, b) => (b.len - b.direct) - (a.len - a.direct)).slice(0, 3), empty, sizeStats, defects: R, design };
}
