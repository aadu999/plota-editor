/**
 * The review's own measurements, headless (A0 PR 6.a). Phase 5 found every
 * wrong pick of a judged candidate came from a review term the objective
 * could not see (arrowheads on one point D8b, jogs D4, the page). This module
 * measures every term of `tools/review/score.mjs` on a routed document,
 * without a browser, so `PenaltyVector.score` is the review's penalty of the
 * drawing and not a subset of it.
 *
 * Two halves:
 *
 * - `reviewGeometry` builds, from the document and its routes, what the
 *   review reads off the exported file: each connector's drawn vertices (the
 *   exporter's own path, hops included — `pathWithJumps` — read back as the
 *   audit reads a path `d`), its arrowheads and style class, the label chips
 *   (`planLabels` at the export's fonts, `edgeLabelChipRect`), corner radii,
 *   picture boxes (narrowed to the glyph's ink, `iconInkBox`), each shape's outline (its `shapePath`, flattened and
 *   resampled as the browser's `getPointAtLength` samples it) and its text
 *   block (`inkBand`, the router's own text box), and the page as the paste
 *   door sizes it (`keepArrivalsOnPage`, `growPageForNodes`).
 * - `reviewDefects` is `tools/audit/detectors.mjs`'s `analyseDiagram`,
 *   detector for detector, over that geometry. `tests/compilerReview.test.mjs`
 *   holds the two equal on the same geometry, so the only difference from the
 *   review is the geometry the browser measures and this module estimates:
 *   text boxes (font metrics), icon glyph ink (rasterised by the review, read
 *   from the icon's own SVG here) and D18 (text spilling over an outline,
 *   which needs the browser's glyphs and is not measured here). A0 §10 PR 6.a has the measured residual.
 *
 * Every threshold is the detectors' (`T` below, "the brief's numbers"); every
 * weight is the review's (`penalty.ts`). Pure: no DOM, no clock.
 */
import type { DEdge, DNode, Doc, NodeStyle, Rect, Vec } from '../../../engine/types.ts';
import { THEME } from '../../../engine/theme.ts';
import { pathWithJumps } from '../../../engine/routing.ts';
import { shapePath, shapeInset } from '../../../engine/shapes.ts';
import type { ShapeKind } from '../../../engine/types.ts';
import { edgeLabelFont } from '../../../io/exportSvg.ts';
import { AUTO_MARGIN, nodesBounds, pageGrowthFor } from '../../../io/pageFit.ts';
import { BANNER_H } from '../../../branding/model.ts';
import { planLabels } from '../../../routing/labels.ts';
import { crossingsOf, edgeTakesJumps } from '../../../routing/render.ts';
import { edgeLabelChipRect } from '../../../style/edgeLabelGeometry.ts';
import { iconInkBox } from '../../../style/iconInk.ts';
import { iconTileIconBox } from '../../../style/iconTileGeometry.ts';
import { inkBand } from '../../../style/labelGeometry.ts';
import { layoutNotes, noteBoxes, type NotesLayout } from '../../../notes/layout.ts';
import { effectiveNotes } from '../../../notes/model.ts';
import { noteDefects, orphanNoteIds } from '../../../notes/defects.ts';
import { arcIsCorner, cornerRadiiOfPath, designRules, edgeEmphasis, hopsOfPath, nodeEmphasis, type DesignReport } from '../../designRules.ts';
import { AXIS_SHARE, BACKTRACK, LONG_SLACK } from './penalty.ts';

// ───────────────────────────── thresholds (detectors.mjs `T`, the brief's numbers)
/** Most cells the empty-hole search lays over the content box (20 px each: 16 M is a page of 80 000 × 80 000 px). */
const HOLE_CELLS_MAX = 16_000_000;
const T = {
  parLo: 3, parHi: 9, parMin: 20,
  titlePad: 3,
  endGap: 6,
  jog: 12,
  chipFar: 40,
  borderBand: 8, borderMin: 30,
  outlineBand: 6,
  cell: 20,
  portSame: 6, portCrowd: 14,
  vertex: 8,
  nodeGap: 56, rankGap: 84,
  framePad: 24, frameHead: 28,
  frameSlack: 1.2,
};
const FRAME = new Set(['group', 'lane', 'plane', 'pool', 'container', 'bpmnPool', 'bpmnLane']);
const SKIP_END = new Set(['lifeline', 'activation']);

/** What the review reads off the exported file, estimated headless. */
export interface ReviewGeometry {
  nodes: Record<string, DNode>;
  /** drawn connectors (not hidden, with a path), in document order */
  edges: DEdge[];
  /** drawn vertices: the exported path read back as the audit reads it */
  pts: Map<string, Vec[]>;
  /** the exported path itself (`d`, hops included), for the design rules' elbow radii and hops */
  paths: Map<string, string>;
  heads: Map<string, { end: boolean; start: boolean }>;
  /** the edge's style class (`e-<key>`) */
  cls: Map<string, string>;
  chips: Map<string, Rect>;
  /** a shape outline's first corner radius (the audit's `S.radius`) */
  radius: Map<string, number>;
  /** picture boxes of image/icon shapes, narrowed to the glyph's ink where `iconInkBox` reads it (the review's ink box) */
  images: Map<string, Rect>;
  outlines: Map<string, Vec[]>;
  /** each shape's text blocks, title first */
  texts: Map<string, Rect[]>;
  /** the exported page */
  page: Rect;
  /**
   * Shape kinds sized to their own words by design in this diagram type, which
   * the size-consistency term (D14) does not compare: 'all' for a mind map,
   * actors, notes and frames for a sequence (`textSizedKinds`)
   */
  textSized?: ReadonlySet<string> | 'all';
  /** a mind map: it radiates from its root, so D12 (against the flow) does not apply */
  radial?: boolean;
  /** the notes layer as the export places it (NOTES-BADGES-2), and the notes with no anchor */
  notes?: NotesLayout;
  noteOrphans?: string[];
}

/** a sequence's heads, notes and frames follow their words and rows, not a grid */
const SEQUENCE_TEXT_SIZED: ReadonlySet<string> = new Set(['actor', 'note', 'fragment']);

/** What D14 leaves alone in this document, by diagram type (D14-TYPES). */
export function textSizedKinds(doc: Doc): ReadonlySet<string> | 'all' | undefined {
  const kind = (doc.meta as Record<string, unknown> | undefined)?.kind;
  if (kind === 'mindmap') return 'all';
  if (Object.values(doc.nodes).some((n) => n.kind === 'lifeline' && !n.hidden)) return SEQUENCE_TEXT_SIZED;
  return undefined;
}

/** One instance of a defect: the measures the score scales or filters by. */
export interface ReviewItem { ids?: string[]; shapes?: string[]; sev?: number; ov?: number; len?: number; own?: boolean; pageFill?: number; pctOfContent?: number }
export interface ReviewReport {
  edges: number;
  crossings: number;
  defects: Record<string, ReviewItem[]>;
  /** the editorial design rules on the same geometry, as `tools/audit/detectors.mjs` feeds them (D1) */
  design?: Pick<DesignReport, 'counts' | 'parallel'>;
  /** D12c: the forward flow's share along the declared axis (declared charts only) */
  flowShare?: number;
}

/**
 * The design rules (`layout/designRules.ts`) on the review's geometry, fed as
 * the audit feeds them from the export: drawn vertices, label chips, elbow
 * radii and hops read off the exported path. Only the rules the review scores
 * matter here (D1: fanTight, the parallel band, crossingUnhopped,
 * portNearCorner, tightElbow, labelLong, focalOver); shadow, radius and a11y
 * are advice and get no input.
 */
function designOf(G: ReviewGeometry, shown: DNode[]): Pick<DesignReport, 'counts' | 'parallel'> | undefined {
  try {
    const r = designRules({
      nodes: shown.map((n) => ({ id: n.id, kind: n.kind, x: n.x, y: n.y, w: n.w, h: n.h, text: n.text, parent: n.parent, emphasis: nodeEmphasis(n) })),
      edges: G.edges.map((e) => {
        const d = G.paths.get(e.id) ?? '';
        return {
          id: e.id, from: e.from.node, to: e.to.node, label: e.label, pts: G.pts.get(e.id) ?? [], chip: G.chips.get(e.id) ?? null,
          corners: cornerRadiiOfPath(d), hops: hopsOfPath(d),
          orthogonal: e.routing !== 'straight' && e.routing !== 'curved',
          seq: SKIP_END.has(G.nodes[e.from.node ?? '']?.kind ?? '') || SKIP_END.has(G.nodes[e.to.node ?? '']?.kind ?? ''),
          emphasis: edgeEmphasis(e),
          ...(e.bus ? { bus: e.bus } : {}),
        };
      }),
    });
    return { counts: r.counts, parallel: r.parallel };
  } catch {
    return undefined;
  }
}

// ───────────────────────────── geometry helpers (as detectors.mjs)
const dist = (a: Vec, b: Vec): number => Math.hypot(a.x - b.x, a.y - b.y);
function segPointDist(p: Vec, a: Vec, b: Vec): number {
  const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy;
  let t = L ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / L : 0; t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
const polyDist = (p: Vec, pts: Vec[]): number => { let d = Infinity; for (let i = 0; i + 1 < pts.length; i++) d = Math.min(d, segPointDist(p, pts[i], pts[i + 1])); return d; };
const rectDist = (p: Vec, r: Rect): number => { const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.w)), dy = Math.max(r.y - p.y, 0, p.y - (r.y + r.h)); return Math.hypot(dx, dy); };
const inRect = (p: Vec, r: Rect, pad = 0): boolean => p.x > r.x + pad && p.x < r.x + r.w - pad && p.y > r.y + pad && p.y < r.y + r.h - pad;
const grow = (r: Rect, g: number): Rect => ({ x: r.x - g, y: r.y - g, w: r.w + 2 * g, h: r.h + 2 * g });
const rectsHit = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
function clipLen(a: Vec, b: Vec, r: Rect): number {
  const x0 = r.x, y0 = r.y, x1 = r.x + r.w, y1 = r.y + r.h;
  if (x1 <= x0 || y1 <= y0) return 0;
  let t0 = 0, t1 = 1; const dx = b.x - a.x, dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]] as [number, number][]) {
    if (p === 0) { if (q < 0) return 0; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return 0; if (t > t0) t0 = t; } else { if (t < t0) return 0; if (t < t1) t1 = t; }
  }
  return t1 > t0 ? (t1 - t0) * Math.hypot(dx, dy) : 0;
}
const segRectDist = (a: Vec, b: Vec, r: Rect): number => {
  if (clipLen(a, b, r) > 0 || inRect(a, r) || inRect(b, r)) return 0;
  const cs = [{ x: r.x, y: r.y }, { x: r.x + r.w, y: r.y }, { x: r.x + r.w, y: r.y + r.h }, { x: r.x, y: r.y + r.h }];
  let d = Math.min(rectDist(a, r), rectDist(b, r));
  for (const c of cs) d = Math.min(d, segPointDist(c, a, b));
  return d;
};
const cross = (o: Vec, a: Vec, b: Vec): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
const properlyCross = (p: Vec, q: Vec, r: Vec, s: Vec): boolean => {
  const d1 = cross(r, s, p), d2 = cross(r, s, q), d3 = cross(p, q, r), d4 = cross(p, q, s);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
};
function pointInPoly(p: Vec, poly: Vec[]): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}
const polyBox = (poly: Vec[]): { x0: number; y0: number; x1: number; y1: number } => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of poly) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  return { x0, y0, x1, y1 };
};
type Seg = [Vec, Vec];
const segsOf = (pts: Vec[]): Seg[] => { const s: Seg[] = []; for (let i = 0; i + 1 < pts.length; i++) s.push([pts[i], pts[i + 1]]); return s; };
interface AxisRun { axis: 'h' | 'v'; c: number; lo: number; hi: number }
function axisRuns(pts: Vec[]): AxisRun[] {
  const out: AxisRun[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    if (Math.abs(a.y - b.y) < 0.6 && Math.abs(a.x - b.x) > 0.6) out.push({ axis: 'h', c: (a.y + b.y) / 2, lo: Math.min(a.x, b.x), hi: Math.max(a.x, b.x) });
    else if (Math.abs(a.x - b.x) < 0.6 && Math.abs(a.y - b.y) > 0.6) out.push({ axis: 'v', c: (a.x + b.x) / 2, lo: Math.min(a.y, b.y), hi: Math.max(a.y, b.y) });
  }
  return out;
}
const pathLen = (pts: Vec[]): number => segsOf(pts).reduce((s, [a, b]) => s + dist(a, b), 0);

/**
 * A connector path `d` → its vertex list, as the audit reads it (`parseD`):
 * a Q's control point is the drawn corner, as is the corner a quarter-arc bend
 * rounds; a hop's arc end is the hop's far side;
 * duplicates and collinear same-direction middles dropped.
 */
export function drawnVertices(d: string): Vec[] {
  const tok = d.match(/[A-Za-z]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? [];
  const pts: Vec[] = []; let i = 0, cmd = '', cur = { x: 0, y: 0 };
  const n = (): number => parseFloat(tok[i++]);
  while (i < tok.length) {
    if (/[A-Za-z]/.test(tok[i])) cmd = tok[i++];
    if (cmd === 'M' || cmd === 'L') { cur = { x: n(), y: n() }; pts.push(cur); }
    else if (cmd === 'H') { cur = { x: n(), y: cur.y }; pts.push(cur); }
    else if (cmd === 'V') { cur = { x: cur.x, y: n() }; pts.push(cur); }
    else if (cmd === 'Q') { const c = { x: n(), y: n() }; cur = { x: n(), y: n() }; pts.push(c, cur); }
    else if (cmd === 'C') { n(); n(); n(); n(); cur = { x: n(), y: n() }; pts.push(cur); }
    else if (cmd === 'A') {
      const r = n(); n(); n(); n(); n();
      const e = { x: n(), y: n() };
      // a rounded bend (a quarter arc) is drawn at its corner, as a Q's control
      // point is; a hop's arc only carries the run to its far side
      // (the run it leaves is the last one of any length: two tight bends may
      // meet with a zero-length line between them)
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
    else break;
  }
  const out: Vec[] = [];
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

/**
 * A shape path `d` flattened, then resampled at `n` points evenly by length
 * — what the review's `geom.js` takes with `getPointAtLength` (n from the
 * total length: one point per 3 px, 48 to 600), rounded to 0.1 px. Absolute
 * and relative M, L, H, V, Q, C, A and Z.
 */
export function outlineOf(d: string, round = true): Vec[] {
  const tok = d.match(/[A-Za-z]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? [];
  const poly: Vec[][] = [];
  let line: Vec[] = [];
  let i = 0, cmd = '', cur = { x: 0, y: 0 }, start = { x: 0, y: 0 };
  const n = (): number => parseFloat(tok[i++]);
  const at = (rel: boolean, x: number, y: number): Vec => (rel ? { x: cur.x + x, y: cur.y + y } : { x, y });
  const push = (p: Vec): void => { line.push(p); cur = p; };
  const STEPS = 16;
  while (i < tok.length) {
    if (/[A-Za-z]/.test(tok[i])) cmd = tok[i++];
    const rel = cmd === cmd.toLowerCase();
    const c = cmd.toUpperCase();
    if (c === 'M') {
      if (line.length) poly.push(line);
      cur = at(rel, n(), n()); start = cur; line = [cur];
      cmd = rel ? 'l' : 'L';
    } else if (c === 'L') push(at(rel, n(), n()));
    else if (c === 'H') { const x = n(); push({ x: rel ? cur.x + x : x, y: cur.y }); }
    else if (c === 'V') { const y = n(); push({ x: cur.x, y: rel ? cur.y + y : y }); }
    else if (c === 'Q') {
      const p0 = cur, q = at(rel, n(), n()), p1 = at(rel, n(), n());
      for (let k = 1; k <= STEPS; k++) { const t = k / STEPS, u = 1 - t; line.push({ x: u * u * p0.x + 2 * u * t * q.x + t * t * p1.x, y: u * u * p0.y + 2 * u * t * q.y + t * t * p1.y }); }
      cur = p1;
    } else if (c === 'C') {
      const p0 = cur, c1 = at(rel, n(), n()), c2 = at(rel, n(), n()), p1 = at(rel, n(), n());
      for (let k = 1; k <= STEPS; k++) {
        const t = k / STEPS, u = 1 - t;
        line.push({ x: u * u * u * p0.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * p1.x, y: u * u * u * p0.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * p1.y });
      }
      cur = p1;
    } else if (c === 'A') {
      let rx = Math.abs(n()), ry = Math.abs(n());
      const phi = (n() * Math.PI) / 180, large = n() !== 0, sweep = n() !== 0;
      const p0 = cur, p1 = at(rel, n(), n());
      if (!rx || !ry) { push(p1); continue; }
      // endpoint → centre parameterisation (SVG 1.1, appendix F.6.5)
      const cp = Math.cos(phi), sp = Math.sin(phi);
      const dx2 = (p0.x - p1.x) / 2, dy2 = (p0.y - p1.y) / 2;
      const x1 = cp * dx2 + sp * dy2, y1 = -sp * dx2 + cp * dy2;
      const lam = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
      if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
      const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
      const co = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / (rx * rx * y1 * y1 + ry * ry * x1 * x1)));
      const cx1 = (co * rx * y1) / ry, cy1 = (-co * ry * x1) / rx;
      const cx = cp * cx1 - sp * cy1 + (p0.x + p1.x) / 2, cy = sp * cx1 + cp * cy1 + (p0.y + p1.y) / 2;
      const ang = (ux: number, uy: number, vx: number, vy: number): number => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
      const t1 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
      let dt = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
      if (!sweep && dt > 0) dt -= 2 * Math.PI; else if (sweep && dt < 0) dt += 2 * Math.PI;
      const k0 = Math.max(4, Math.ceil(Math.abs(dt) / (Math.PI / 16)));
      for (let k = 1; k <= k0; k++) {
        const t = t1 + (dt * k) / k0;
        line.push({ x: cx + rx * Math.cos(t) * cp - ry * Math.sin(t) * sp, y: cy + rx * Math.cos(t) * sp + ry * Math.sin(t) * cp });
      }
      cur = p1;
    } else if (c === 'Z') { line.push(start); cur = start; }
    else break;
  }
  if (line.length) poly.push(line);
  // resample by length over all subpaths (moves add no length)
  const segs: Seg[] = [];
  for (const l of poly) for (let k = 0; k + 1 < l.length; k++) segs.push([l[k], l[k + 1]]);
  const L = segs.reduce((s, [a, b]) => s + dist(a, b), 0);
  if (!(L > 0)) return [];
  const count = Math.min(600, Math.max(48, Math.ceil(L / 3)));
  const out: Vec[] = [];
  let si = 0, acc = 0;
  for (let k = 0; k < count; k++) {
    const want = (L * k) / count;
    while (si < segs.length - 1 && acc + dist(segs[si][0], segs[si][1]) < want) { acc += dist(segs[si][0], segs[si][1]); si++; }
    const [a, b] = segs[si], sl = dist(a, b), t = sl ? Math.min(1, (want - acc) / sl) : 0;
    const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t;
    out.push(round ? { x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 } : { x, y });
  }
  return out;
}

/**
 * Per-shape geometry that depends only on the shape's kind, size, text and
 * style — its outline (relative, before rounding), first corner radius and
 * text block (relative) — memoised across measurements: a move translates
 * shapes, it does not resize them. Bounded; cleared when full.
 */
const shapeMemo = new Map<string, { outline: Vec[] | null; radius: number | null; band: Rect | null }>();
const SHAPE_MEMO_MAX = 4000;
function shapeGeometry(n: DNode, st: NodeStyle): { outline: Vec[] | null; radius: number | null; band: Rect | null } {
  const key = JSON.stringify([n.kind, n.w, n.h, n.text ?? '', n.body ?? '', n.flag ?? null, st]);
  let g = shapeMemo.get(key);
  if (g) return g;
  const at0 = { ...n, x: 0, y: 0 };
  let outline: Vec[] | null = null, radius: number | null = null;
  if (n.kind !== 'text') {
    const d = shapePath(n.kind as ShapeKind, { x: 0, y: 0, w: n.w, h: n.h }, st.radius);
    if (d) {
      const m = /^M[^A]*A([\d.]+)/.exec(d);
      if (m) radius = +m[1];
      outline = outlineOf(d, false);
    }
  }
  g = { outline, radius, band: inkBand(at0, st, 0) };
  if (shapeMemo.size >= SHAPE_MEMO_MAX) shapeMemo.clear();
  shapeMemo.set(key, g);
  return g;
}

const nodeStyleOf = (doc: Doc, n: DNode): NodeStyle => {
  const th = doc.theme?.node as Record<string, NodeStyle | undefined> | undefined;
  const base = THEME.node as Record<string, NodeStyle | undefined>;
  return { ...(base[n.kind] ?? {}), ...(th?.[n.styleKey ?? n.kind] ?? th?.[n.kind] ?? base[n.kind] ?? base.process ?? {}), ...(n.style ?? {}) };
};
const isSeqAnchor = (nodes: Record<string, DNode>, id?: string): boolean =>
  !!id && !!nodes[id] && (nodes[id].kind === 'lifeline' || nodes[id].kind === 'activation');

/**
 * The page the paste door gives the drawing (`buildMermaid` in the review:
 * arrivals moved onto the page, the page grown to hold them), in the
 * document's own coordinates.
 */
function pageOf(doc: Doc): Rect {
  const ids = Object.keys(doc.nodes);
  const b = nodesBounds(doc, ids);
  const w0 = Math.max(1, doc.width || 1200), h0 = Math.max(1, doc.height || 800);
  if (!b) return { x: 0, y: 0, w: w0, h: h0 };
  const top = (doc.banner ? BANNER_H : 0) + AUTO_MARGIN;
  const dx = Math.max(0, Math.ceil(AUTO_MARGIN - b.x)), dy = Math.max(0, Math.ceil(top - b.y));
  const grown = pageGrowthFor({ w: doc.width, h: doc.height }, { x: b.x + dx, y: b.y + dy, w: b.w, h: b.h });
  const w = Math.max(1, grown ? grown.w : (doc.width || 1200)), h = Math.max(1, grown ? grown.h : (doc.height || 800));
  return { x: -dx, y: -dy, w, h };
}

/** Everything the review reads off the exported file, from the document and its canvas routes. */
export function reviewGeometry(doc: Doc, routes: Record<string, Vec[]>): ReviewGeometry {
  const nodes = doc.nodes;
  const theme = doc.theme ?? THEME;
  const all = Object.values(doc.edges);
  const pointsOf = (e: DEdge): Vec[] => {
    const wp = e.waypoints ?? [];
    // sequence messages are drawn along their waypoints (`edgeGeometry`)
    if (e.routing === 'straight' && wp.length >= 2 && (isSeqAnchor(nodes, e.from.node) || isSeqAnchor(nodes, e.to.node))) return wp;
    return routes[e.id] ?? [];
  };
  // hops, as the canvas and the export draw them unless the document turns them off
  const jumps = doc.exportOptions?.edgeJumps !== false;
  const edges: DEdge[] = [];
  const pts = new Map<string, Vec[]>(), heads = new Map<string, { end: boolean; start: boolean }>(), cls = new Map<string, string>();
  const paths = new Map<string, string>();
  for (const e of all) {
    if (e.hidden) continue;
    const p = pointsOf(e);
    if (p.length < 2) continue;
    edges.push(e);
    const d = pathWithJumps(p, jumps && edgeTakesJumps(e) ? crossingsOf(e.id, routes) : []);
    pts.set(e.id, drawnVertices(d));
    paths.set(e.id, d);
    const key = e.styleKey && theme.edge[e.styleKey] ? e.styleKey : 'default';
    const st = { ...THEME.edge.default, ...(theme.edge[key] ?? theme.edge.default ?? {}), ...(e.style ?? {}) };
    heads.set(e.id, { end: !!st.end && st.end !== 'none', start: !!st.start && st.start !== 'none' });
    cls.set(e.id, key.replace(/[^a-zA-Z0-9_-]/g, '-'));
  }
  // label chips: the export's plan, at the export's fonts
  const chips = new Map<string, Rect>();
  const font = (e: DEdge): { fs: number; weight: number } => (doc.theme ? edgeLabelFont(doc, e) : { fs: 11.5, weight: 600 });
  const labelled = edges.filter((e) => e.label);
  if (labelled.length) {
    const plan = planLabels({ edges: all, nodes, points: pointsOf, metrics: font, theme: doc.theme });
    for (const e of labelled) {
      const p = pointsOf(e);
      const spot = e.labelPos !== undefined ? { t: e.labelPos, dx: 0, dy: 0 } : plan[e.id] ?? { t: 0.5, dx: 0, dy: 0 };
      const f = font(e);
      chips.set(e.id, edgeLabelChipRect(p, spot.t, e.label!, f.fs, f.weight, spot));
    }
  }
  const radius = new Map<string, number>(), images = new Map<string, Rect>(), outlines = new Map<string, Vec[]>(), texts = new Map<string, Rect[]>();
  for (const n of Object.values(nodes)) {
    if (n.hidden) continue;
    const st = nodeStyleOf(doc, n);
    const r = { x: n.x, y: n.y, w: n.w, h: n.h };
    const sg = shapeGeometry(n, st);
    if (sg.radius !== null) radius.set(n.id, sg.radius);
    if (sg.outline) outlines.set(n.id, sg.outline.map((q) => ({ x: Math.round((q.x + n.x) * 10) / 10, y: Math.round((q.y + n.y) * 10) / 10 })));
    if (n.image?.src) {
      // the picture box as the exporter draws it, narrowed to the glyph's ink where it can be read
      const graphic = n.kind === 'image' || n.kind === 'icon' || st.iconOnly === true;
      let img: Rect;
      if (graphic) img = n.kind === 'cloudTile' ? iconTileIconBox(r) : n.kind === 'icon' ? { x: r.x + 4, y: r.y + 4, w: Math.max(4, r.w - 8), h: Math.max(4, r.h - 8) } : r;
      else { const box = shapeInset(n.kind as ShapeKind, r); img = { x: box.x, y: box.y + 2, w: 20, h: 20 }; }
      const ink = iconInkBox(n.image.src);
      if (ink) {
        const side = Math.min(img.w, img.h), sx = img.x + (img.w - side) / 2, sy = img.y + (img.h - side) / 2;
        img = { x: sx + ink.x * side, y: sy + ink.y * side, w: ink.w * side, h: ink.h * side };
      }
      images.set(n.id, img);
    }
    const band = sg.band;
    texts.set(n.id, band ? [{ x: band.x + n.x, y: band.y + n.y, w: band.w, h: band.h }] : []);
  }
  // notes: placed against these routes and chips, and the page grown to hold them as the export grows it
  let page = pageOf(doc);
  let notes: NotesLayout | undefined, noteOrphans: string[] | undefined;
  if (effectiveNotes(doc).length) {
    notes = layoutNotes(doc, { route: (id) => pts.get(id), chip: (id) => chips.get(id) });
    noteOrphans = orphanNoteIds(doc);
    const ex = notes.extent;
    if (ex) {
      const right = Math.max(page.x + page.w, ex.x + ex.w + 32), bottom = Math.max(page.y + page.h, ex.y + ex.h + 32);
      page = { x: page.x, y: page.y, w: right - page.x, h: bottom - page.y };
    }
  }
  return {
    nodes, edges, pts, paths, heads, cls, chips, radius, images, outlines, texts, page, textSized: textSizedKinds(doc), radial: (doc.meta as Record<string, unknown> | undefined)?.kind === 'mindmap',
    ...(notes ? { notes, noteOrphans } : {}),
  };
}

/**
 * The audit's detectors (`tools/audit/detectors.mjs`, `analyseDiagram`) over
 * headless geometry: every defect the review scores, with the measures its
 * score reads (severity lengths, the page fill, the hole), except D18.
 * `declared`: the reading direction the source declares ('R' | 'L' | 'D' |
 * 'U'), or null to let the connectors vote, as the review does.
 */
export function reviewDefects(G: ReviewGeometry, declared: string | null): ReviewReport {
  const nodes = G.nodes;
  const shown = Object.values(nodes).filter((n) => !n.hidden);
  const frames = shown.filter((n) => FRAME.has(n.kind));
  const solids = shown.filter((n) => !FRAME.has(n.kind) && !SKIP_END.has(n.kind));
  const outline = (n: DNode): Vec[] => G.outlines.get(n.id) ?? [];
  const rectOf = (n: DNode): Rect => ({ x: n.x, y: n.y, w: n.w, h: n.h });
  const ancestors = (nid: string | undefined): Set<string> => { const s = new Set<string>(); let c = nid ? nodes[nid] : undefined; while (c?.parent && !s.has(c.parent)) { s.add(c.parent); c = nodes[c.parent]; } return s; };
  const E = G.edges;
  const P = (e: DEdge): Vec[] => G.pts.get(e.id) ?? [];
  const runs = new Map(E.map((e) => [e.id, axisRuns(P(e))]));
  const segments = new Map(E.map((e) => [e.id, segsOf(P(e))]));
  const SG = (e: DEdge): Seg[] => segments.get(e.id)!;
  const isSeq = (e: DEdge): boolean => SKIP_END.has(nodes[e.from.node ?? '']?.kind) || SKIP_END.has(nodes[e.to.node ?? '']?.kind);
  const R: Record<string, ReviewItem[]> = {};
  /** ids of the connectors the detector loop is on (diagnostic only; the score never reads them) */
  let cur: string[] = [];
  const add = (k: string, item: ReviewItem): void => { (R[k] ??= []).push(cur.length ? { ...item, ids: cur } : item); };
  const titleOf = (f: DNode): Rect | null => { const t = G.texts.get(f.id)?.[0]; return t && t.w > 0 ? t : null; };
  const textsOf = (n: DNode): Rect[] => (G.texts.get(n.id) ?? []).filter((t) => t.w > 0);

  // ── D1 near-parallel (3–9 px) and D10 coincident (< 3 px) runs
  for (let i = 0; i < E.length; i++) for (let j = i + 1; j < E.length; j++) {
    const a = E[i], b = E[j];
    cur = [a.id, b.id];
    let best: number | null = null, bestCo: number | null = null;
    for (const ra of runs.get(a.id)!) for (const rb of runs.get(b.id)!) {
      if (ra.axis !== rb.axis) continue;
      const gap = Math.abs(ra.c - rb.c), ov = Math.min(ra.hi, rb.hi) - Math.max(ra.lo, rb.lo);
      if (ov <= T.parMin) continue;
      if (gap >= T.parLo && gap <= T.parHi) { if (best === null || ov > best) best = ov; }
      else if (gap < T.parLo) { if (bestCo === null || ov > bestCo) bestCo = ov; }
    }
    if (best !== null) add('D1_doubled', { ov: Math.round(best * 10) / 10 });
    if (bestCo !== null) {
      const bus = (!!a.from.node && a.from.node === b.from.node) || (!!a.to.node && a.to.node === b.to.node);
      const differ = (a.label ?? '') !== (b.label ?? '') || G.cls.get(a.id) !== G.cls.get(b.id);
      if (!bus || differ) add('D10_shared_track', { ov: bestCo });
    }
  }

  // ── D2 frame titles: crossed text, and runs inside the title band
  for (const f of frames) {
    const t = titleOf(f); if (!t) continue;
    const tr = grow(t, T.titlePad);
    const bandBottom = t.y + t.h + 4;
    for (const e of E) {
      cur = [e.id];
      const L = SG(e).reduce((s, [a, b]) => s + clipLen(a, b, tr), 0);
      if (L > 0) add('D2_title_crossed', { len: L });
      for (const r of runs.get(e.id)!) {
        if (r.axis !== 'h' || r.c <= f.y + 1 || r.c >= bandBottom) continue;
        const ov = Math.min(r.hi, f.x + f.w) - Math.max(r.lo, f.x);
        if (ov > 20) add('D2b_in_title_band', { ov: Math.round(ov * 10) / 10 });
      }
    }
  }

  // ── D3 end meets drawn content;  D8 arrowheads;  D11 decision vertices;  D9b through own shape
  const heads = new Map<string, (Vec & { bus?: string | null })[]>();
  for (const e of E) {
    if (isSeq(e)) continue;
    cur = [e.id];
    const pts = P(e); if (pts.length < 2) continue;
    for (const side of ['from', 'to'] as const) {
      const nid = e[side].node; const n = nid ? nodes[nid] : undefined; if (!n || FRAME.has(n.kind) || SKIP_END.has(n.kind)) continue;
      const p = side === 'from' ? pts[0] : pts[pts.length - 1];
      const q = side === 'from' ? pts[1] : pts[pts.length - 2];
      const img = G.images.get(n.id);
      const tile = n.kind === 'cloudTile' || n.kind === 'icon' || n.kind === 'image';
      if (img && tile) {
        // a connector meeting the tile under its name is attached to it (as the audit's detector)
        const caption = (G.texts.get(n.id) ?? []).find((t) => t.w > 0);
        const underName = !!caption && rectDist(p, caption) <= n.y + n.h - (caption.y + caption.h) + T.endGap && p.y >= caption.y + caption.h - 1
          && p.y <= n.y + n.h + T.endGap && p.x >= caption.x - T.endGap && p.x <= caption.x + caption.w + T.endGap;
        if (rectDist(p, img) > T.endGap && !underName) add('D3_end_gap', {});
      } else {
        const poly = outline(n);
        if (poly.length > 2 && polyDist(p, [...poly, poly[0]]) > T.endGap) add('D3_end_gap', {});
      }
      const ownBox = img && tile ? grow(img, -2) : null;
      const ownPoly = outline(n);
      const pb = polyBox(ownPoly), ring = ownPoly.length ? [...ownPoly, ownPoly[0]] : ownPoly;
      const insideLen = (a: Vec, b: Vec): number => {
        if (ownBox) return clipLen(a, b, ownBox);
        if (ownPoly.length < 3) return clipLen(a, b, grow(rectOf(n), -4));
        // no sample clear of the outline's box lies inside it (a cut, not a change)
        if (Math.max(a.x, b.x) < pb.x0 || Math.min(a.x, b.x) > pb.x1 || Math.max(a.y, b.y) < pb.y0 || Math.min(a.y, b.y) > pb.y1) return 0;
        const L = dist(a, b), k = Math.max(2, Math.ceil(L)); let c = 0;
        // only the samples inside the outline's box can count: their index range is read off
        // the segment's own span over the box, so a segment a billion pixels long costs its
        // stretch over the shape, not a sample per pixel (LAYOUT-ROBUST-1); the same samples
        let t0 = 0, t1 = 1;
        for (const [d, lo, hi, o] of [[b.x - a.x, pb.x0, pb.x1, a.x], [b.y - a.y, pb.y0, pb.y1, a.y]] as const) {
          if (d === 0) continue;
          const u = (lo - o) / d, v = (hi - o) / d;
          t0 = Math.max(t0, Math.min(u, v)); t1 = Math.min(t1, Math.max(u, v));
        }
        const sLo = Math.max(0, Math.floor(t0 * k) - 1), sHi = Math.min(k, Math.ceil(t1 * k) + 1);
        for (let s2 = sLo; s2 <= sHi; s2++) {
          const m = { x: a.x + (b.x - a.x) * s2 / k, y: a.y + (b.y - a.y) * s2 / k };
          if (m.x < pb.x0 || m.x > pb.x1 || m.y < pb.y0 || m.y > pb.y1) continue;
          if (pointInPoly(m, ownPoly) && polyDist(m, ring) > 4) c++;
        }
        return c * L / k;
      };
      if (side === 'from' || e.to.node !== e.from.node) {
        const own = segsOf(pts).reduce((s2, [a, b]) => s2 + insideLen(a, b), 0);
        if (own > 8) add('D9b_through_own_shape', {});
      }
      if (n.kind === 'decision') {
        const vs = [{ x: n.x + n.w / 2, y: n.y }, { x: n.x + n.w, y: n.y + n.h / 2 }, { x: n.x + n.w / 2, y: n.y + n.h }, { x: n.x, y: n.y + n.h / 2 }];
        if (Math.min(...vs.map((v) => dist(v, p))) > T.vertex) add('D11_decision_off_vertex', {});
      }
      const hd = G.heads.get(e.id);
      if (side === 'to' ? hd?.end : hd?.start) {
        (heads.get(n.id) ?? heads.set(n.id, []).get(n.id)!).push({ x: p.x, y: p.y, bus: e.bus || null });
        if (n.kind !== 'decision') {
          const rad = G.radius.get(n.id) ?? 0;
          const onV = Math.abs(p.x - n.x) < 3 || Math.abs(p.x - n.x - n.w) < 3;
          const along = onV ? Math.min(Math.abs(p.y - n.y), Math.abs(p.y - n.y - n.h)) : Math.min(Math.abs(p.x - n.x), Math.abs(p.x - n.x - n.w));
          const onFace = rectDist(p, rectOf(n)) < 3;
          const icon = n.kind === 'cloudTile' || n.kind === 'icon';
          if (onFace && !icon && rad > 0 && along < rad) add('D8a_head_on_corner', {});
        }
        if (dist(p, q) < T.jog && pts.length > 2) add('D4b_head_after_bend', {});
      }
    }
  }
  for (const hs of heads.values()) for (let i = 0; i < hs.length; i++) for (let j = i + 1; j < hs.length; j++) {
  cur = [];
    // two members of one drawn bus arrive as one (as the audit's detector)
    if (hs[i].bus && hs[i].bus === hs[j].bus) continue;
    const d = dist(hs[i], hs[j]);
    if (d < T.portSame) add('D8b_heads_same_point', {});
    else if (d < T.portCrowd) add('D8c_heads_crowded', {});
  }

  // ── D4 jogs: interior segments shorter than 12 px
  for (const e of E) {
    if (isSeq(e)) continue;
    cur = [e.id];
    const pts = P(e);
    for (let i = 1; i + 2 < pts.length; i++) if (dist(pts[i], pts[i + 1]) < T.jog) add('D4_jog', {});
  }

  // ── D5 label chips
  const chipList = E.filter((e) => G.chips.has(e.id)).map((e) => ({ e, r: G.chips.get(e.id)! }));
  for (const { e, r } of chipList) {
    const own = Math.min(...SG(e).map(([a, b]) => segRectDist(a, b, r)));
    if (own > T.chipFar) add('D5_chip_far', {});
    let nearest = Infinity, found = false;
    for (const o of E) {
      if (o === e) continue;
      const d = Math.min(...SG(o).map(([a, b]) => segRectDist(a, b, r)));
      if (d <= 1) add('D5b_chip_touches_edge', {});
      if (d < nearest) { nearest = d; found = true; }
    }
    if (found && nearest + 4 < own && nearest < 24) add('D5c_chip_ambiguous', {});
    const drawn = (n: DNode): Rect[] => (G.images.has(n.id) && (n.kind === 'cloudTile' || n.kind === 'icon') ? [G.images.get(n.id)!, ...textsOf(n)] : [rectOf(n)]);
    // a sequence's `alt`/`loop` fragment is a frame round its messages: their labels sit inside it
    for (const n of solids) if (n.kind !== 'fragment' && drawn(n).some((b) => rectsHit(r, b))) add('D5d_chip_on_shape', { own: n.id === e.from.node || n.id === e.to.node, shapes: [n.id] });
    for (const f of frames) { const t = titleOf(f); if (t && rectsHit(r, t)) add('D5e_chip_on_title', {}); }
  }
  cur = [];
  for (let i = 0; i < chipList.length; i++) for (let j = i + 1; j < chipList.length; j++)
    if (rectsHit(chipList[i].r, chipList[j].r)) add('D5f_chip_on_chip', {});

  // ── D6 transit through a foreign frame;  D6b riding a frame border
  for (const e of E) {
    if (isSeq(e)) continue;
    cur = [e.id];
    const anc = new Set([...ancestors(e.from.node), ...ancestors(e.to.node), e.from.node, e.to.node]);
    const segs = SG(e);
    for (const f of frames) {
      if (!anc.has(f.id)) {
        const L = segs.reduce((s, [a, b]) => s + clipLen(a, b, grow(rectOf(f), -2)), 0);
        if (L > 4) add('D6_through_foreign_frame', { len: Math.round(L * 10) / 10 });
      }
      for (const r of runs.get(e.id)!) {
        const lines = r.axis === 'h' ? [[f.y, f.x, f.x + f.w], [f.y + f.h, f.x, f.x + f.w]] : [[f.x, f.y, f.y + f.h], [f.x + f.w, f.y, f.y + f.h]];
        for (const [c, lo, hi] of lines) {
          const ov = Math.min(r.hi, hi) - Math.max(r.lo, lo);
          if (Math.abs(r.c - c) <= T.borderBand && ov > T.borderMin) add('D6b_rides_frame_border', { ov: Math.round(ov * 10) / 10 });
        }
      }
    }
  }

  // ── D9 through a shape that is neither end;  D17 crossings;  D16 detours
  for (const e of E) {
    if (isSeq(e)) continue;
    cur = [e.id];
    let rode = false;
    for (const n of solids) {
      if (n.id === e.from.node || n.id === e.to.node) continue;
      if (SG(e).reduce((s, [a, b]) => s + clipLen(a, b, grow(rectOf(n), -3)), 0) > 0) add('D9_through_shape', { shapes: [n.id] });
      // D9c: along the shape's outline (as the audit's detector)
      else if (!rode) for (const r of runs.get(e.id)!) {
        const lines = r.axis === 'h' ? [[n.y, n.x, n.x + n.w], [n.y + n.h, n.x, n.x + n.w]] : [[n.x, n.y, n.y + n.h], [n.x + n.w, n.y, n.y + n.h]];
        if (lines.some(([c, lo, hi]) => Math.abs(r.c - c) <= T.outlineBand && Math.min(r.hi, hi) - Math.max(r.lo, lo) > T.borderMin)) { add('D9c_rides_shape_outline', { shapes: [n.id] }); rode = true; break; }
      }
    }
    const pts = P(e), a = pts[0], b = pts[pts.length - 1];
    const man = Math.abs(a.x - b.x) + Math.abs(a.y - b.y), L = pathLen(pts);
    if (L - man > 250 && L > 1.8 * man) add('D16_detour', {});
  }
  let crossPairs = 0;
  for (let i = 0; i < E.length; i++) for (let j = i + 1; j < E.length; j++) {
    const a = E[i], b = E[j];
    cur = [a.id, b.id];
    const ends = new Set([a.from.node, a.to.node]);
    if (ends.has(b.from.node) || ends.has(b.to.node)) continue;
    let hit = false;
    const sb = SG(b);
    for (const [p, q] of SG(a)) { for (const [r, s] of sb) if (properlyCross(p, q, r, s)) { hit = true; break; } if (hit) break; }
    if (hit) crossPairs++;
  }

  cur = [];
  // ── D12 reading order: acyclic connectors against the flow, and frames out of order
  const adj = new Map<string | undefined, (string | undefined)[]>();
  for (const e of E) (adj.get(e.from.node) ?? adj.set(e.from.node, []).get(e.from.node)!).push(e.to.node);
  const reaches = (s: string | undefined, t: string | undefined): boolean => { const seen = new Set([s]); const st = [s]; while (st.length) { const c = st.pop(); if (c === t) return true; for (const x of adj.get(c) ?? []) if (!seen.has(x)) { seen.add(x); st.push(x); } } return false; };
  const ctr = (n: DNode): Vec => ({ x: n.x + n.w / 2, y: n.y + n.h / 2 });
  const flowE = E.filter((e) => !isSeq(e) && nodes[e.from.node ?? ''] && nodes[e.to.node ?? ''] && !FRAME.has(nodes[e.from.node!].kind) && !reaches(e.to.node, e.from.node));
  const vote: Record<string, number> = { R: 0, L: 0, D: 0, U: 0 };
  for (const e of flowE) { const a = ctr(nodes[e.from.node!]), b = ctr(nodes[e.to.node!]); const dx = b.x - a.x, dy = b.y - a.y; if (Math.abs(dx) > Math.abs(dy)) vote[dx > 0 ? 'R' : 'L']++; else vote[dy > 0 ? 'D' : 'U']++; }
  const main = declared ?? Object.entries(vote).sort((x, y) => y[1] - x[1])[0]?.[0] ?? 'D';
  const against = (a: Vec, b: Vec): boolean => (main === 'R' ? b.x - a.x : main === 'L' ? a.x - b.x : main === 'D' ? b.y - a.y : a.y - b.y) < -20;
  // a mind map radiates from its root: it has no flow to run against (TYPE-READINGS)
  if (!G.radial) for (const e of flowE) if (against(ctr(nodes[e.from.node!]), ctr(nodes[e.to.node!]))) add('D12_against_flow', {});
  // D12c: the forward flow's share along the declared axis (every connector but the back edges
  // of a depth-first walk in declaration order, so a cyclic state machine counts too) — as the
  // audit's detector (`tools/audit/detectors.mjs`)
  let flowShare: number | undefined;
  if (declared && !G.radial) {
    const out = new Map<string, DEdge[]>();
    for (const e of E) if (!isSeq(e) && nodes[e.from.node ?? ''] && nodes[e.to.node ?? ''] && e.from.node !== e.to.node) (out.get(e.from.node!) ?? out.set(e.from.node!, []).get(e.from.node!)!).push(e);
    const indeg = new Map<string, number>(); for (const e of E) if (e.to.node) indeg.set(e.to.node, (indeg.get(e.to.node) ?? 0) + 1);
    const ids = solids.map((n) => n.id);
    const state = new Map<string, number>(); const back = new Set<string>();
    for (const r of [...ids.filter((x) => !indeg.get(x)), ...ids]) {
      if (state.get(r)) continue;
      const st: [string, number][] = [[r, 0]]; state.set(r, 1);
      while (st.length) {
        const top = st[st.length - 1]; const es = out.get(top[0]) ?? [];
        if (top[1] >= es.length) { state.set(top[0], 2); st.pop(); continue; }
        const e = es[top[1]++]; const t = e.to.node!;
        if (state.get(t) === 1) back.add(e.id); else if (!state.get(t)) { state.set(t, 1); st.push([t, 0]); }
      }
    }
    let along = 0, total = 0;
    for (const es of out.values()) for (const e of es) {
      if (back.has(e.id) || FRAME.has(nodes[e.from.node!].kind) || FRAME.has(nodes[e.to.node!].kind)) continue;
      const a = ctr(nodes[e.from.node!]), b = ctr(nodes[e.to.node!]);
      const f = main === 'R' ? b.x - a.x : main === 'L' ? a.x - b.x : main === 'D' ? b.y - a.y : a.y - b.y;
      const p = main === 'R' || main === 'L' ? Math.abs(b.y - a.y) : Math.abs(b.x - a.x);
      along += f; total += Math.abs(f) + p;
    }
    if (total > 0) {
      flowShare = Math.round(1000 * along / total) / 1000;
      if (flowShare < AXIS_SHARE) add('D12c_off_axis', { sev: AXIS_SHARE - flowShare });
    }
  }
  // D16b: past both ends along an axis and back (as the audit's detector)
  for (const e of E) {
    if (isSeq(e)) continue;
    const pts = P(e); if (pts.length < 3) continue;
    const a = pts[0], b = pts[pts.length - 1];
    let over = 0;
    for (const k of ['x', 'y'] as const) {
      const lo = Math.min(a[k], b[k]), hi = Math.max(a[k], b[k]);
      let mn = Infinity, mx = -Infinity;
      for (const q of pts) { mn = Math.min(mn, q[k]); mx = Math.max(mx, q[k]); }
      over = Math.max(over, mx - hi, lo - mn);
    }
    if (over > BACKTRACK) add('D16b_backtrack', {});
  }
  // D16c: the mean centre-to-centre distance of connected shapes over the median shape's w + h, past LONG_SLACK (as the
  // audit's detector)
  {
    const es = E.filter((e) => !isSeq(e) && P(e).length > 1);
    const sz = solids.map((n) => n.w + n.h).sort((a, b) => a - b);
    if (es.length && sz.length && sz[sz.length >> 1] > 0) {
      let len = 0;
      for (const e of es) { const a = nodes[e.from.node!], b = nodes[e.to.node!]; if (a && b) len += Math.abs(b.x + b.w / 2 - a.x - a.w / 2) + Math.abs(b.y + b.h / 2 - a.y - a.h / 2); }
      const ratio = Math.round(len / es.length / sz[sz.length >> 1] * 100) / 100;
      if (ratio > LONG_SLACK) add('D16c_long_connectors', { sev: ratio });
    }
  }
  const frameOf = (nid: string | undefined): string | null => { let c = nid ? nodes[nid] : undefined; while (c?.parent) { if (FRAME.has(nodes[c.parent]?.kind)) return c.parent; c = nodes[c.parent]; } return null; };
  const fe = new Set<string>();
  for (const e of flowE) { const A = frameOf(e.from.node), B = frameOf(e.to.node); if (A && B && A !== B) fe.add(A + '>' + B); }
  for (const k of fe) { const [A, B] = k.split('>'); if (fe.has(B + '>' + A)) continue; if (against(ctr(nodes[A]), ctr(nodes[B]))) add('D12b_frame_against_flow', {}); }

  // ── D13 near-miss alignment
  for (let i = 0; i < frames.length; i++) for (let j = i + 1; j < frames.length; j++) {
    const a = frames[i], b = frames[j]; if (a.parent !== b.parent) continue;
    const sideBySide = a.x + a.w <= b.x || b.x + b.w <= a.x, stacked = a.y + a.h <= b.y || b.y + b.h <= a.y;
    const vOverlap = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y), hOverlap = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
    if (sideBySide && vOverlap > 0) { const d = Math.abs(a.y - b.y); if (d > 0.5 && d <= 40) add('D13_frame_misaligned', {}); }
    if (stacked && hOverlap > 0) { const d = Math.abs(a.x - b.x); if (d > 0.5 && d <= 40) add('D13_frame_misaligned', {}); }
  }
  for (let i = 0; i < solids.length; i++) for (let j = i + 1; j < solids.length; j++) {
    const a = solids[i], b = solids[j]; if (a.parent !== b.parent) continue;
    const ca = ctr(a), cb = ctr(b);
    const dy = Math.abs(ca.y - cb.y), dx = Math.abs(ca.x - cb.x);
    if (dy > 0.5 && dy <= 10 && dx > 20) add('D13b_shape_misaligned', {});
    if (dx > 0.5 && dx <= 10 && dy > 20) add('D13b_shape_misaligned', {});
  }

  // ── D14 size consistency per kind
  const sizes = new Map<string, DNode[]>();
  // a class box is as big as its members: its size differs by design (no review chart has one)
  // and a mind map's branches, a sequence's heads, notes and frames, by type (`textSizedKinds`)
  const textSized = G.textSized;
  for (const n of textSized === 'all' ? [] : solids) {
    if (n.kind === 'umlClass' || n.kind === 'umlInterface' || (textSized !== 'all' && textSized?.has(n.kind))) continue;
    (sizes.get(n.kind) ?? sizes.set(n.kind, []).get(n.kind)!).push(n);
  }
  for (const ns of sizes.values()) {
    if (ns.length < 3) continue;
    const cv = (v: number[]): number => { const m = v.reduce((s, x) => s + x, 0) / v.length; return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / v.length) / m; };
    const distinct = new Set(ns.map((n) => `${Math.round(n.w)}x${Math.round(n.h)}`)).size;
    if (distinct > 1 && (cv(ns.map((n) => n.w)) > 0.12 || cv(ns.map((n) => n.h)) > 0.12)) add('D14_size_inconsistent', {});
  }

  // ── D15 lifelines detached from their headers
  for (const l of shown.filter((n) => n.kind === 'lifeline')) {
    const head = shown.find((n) => !SKIP_END.has(n.kind) && Math.abs(ctr(n).x - ctr(l).x) < 3 && n.y < l.y);
    if (!head) continue;
    const cap = textsOf(head)[0];
    const bottom = Math.max(head.y + head.h, cap ? cap.y + cap.h : 0);
    if (l.y - bottom > 12) add('D15_lifeline_detached', {});
  }

  // ── N1 / N2 notes (`notes/defects.ts`, the audit's own function)
  const noteRects: Rect[] = [];
  if (G.notes) {
    const boxes = noteBoxes(G.notes).map((b) => ({ part: b.kind as 'marker' | 'badge' | 'panel', rect: b.rect, noteId: b.noteId, anchorId: b.anchorId }));
    for (const b of boxes) noteRects.push(b.rect);
    const anchorOf = new Map(G.notes.markers.map((m) => [m.noteId, m.anchorId]));
    const ND = noteDefects({
      boxes,
      leaders: G.notes.leaders.map((l) => ({ noteId: l.noteId, anchorId: anchorOf.get(l.noteId), pts: l.pts })),
      nodes: shown.filter((n) => !SKIP_END.has(n.kind)).map((n) => ({ id: n.id, rect: rectOf(n), frame: FRAME.has(n.kind) })),
      chips: [...G.chips.values()],
      texts: shown.flatMap((n) => textsOf(n).map((rect) => ({ id: n.id, rect }))),
      orphans: G.noteOrphans ?? [],
    });
    for (const [k, items] of Object.entries(ND)) for (const it of items) add(k, { sev: it.sev });
  }

  // ── D7 empty area: content box, page fill, aspect, largest empty rectangle, emptiest frame
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const hitB = (x: number, y: number): void => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); };
  for (const n of shown) { hitB(n.x, n.y); hitB(n.x + n.w, n.y + n.h); for (const t of textsOf(n)) { hitB(t.x, t.y); hitB(t.x + t.w, t.y + t.h); } }
  for (const e of E) for (const p of P(e)) hitB(p.x, p.y);
  for (const r of G.chips.values()) { hitB(r.x, r.y); hitB(r.x + r.w, r.y + r.h); }
  for (const r of noteRects) { hitB(r.x, r.y); hitB(r.x + r.w, r.y + r.h); }
  // (the hole search keeps a cell per 20 px of the content box: a shape a billion pixels away
  // asked for 10¹⁵ of them — past HOLE_CELLS_MAX it is not searched; LAYOUT-ROBUST-1)
  if (Number.isFinite(x0) && Math.ceil((x1 - x0) / T.cell) * Math.ceil((y1 - y0) / T.cell) <= HOLE_CELLS_MAX) {
    const cw = x1 - x0, ch = y1 - y0;
    const C = T.cell, gx = Math.ceil(cw / C), gy = Math.ceil(ch / C);
    const occ = Array.from({ length: gy }, () => new Uint8Array(gx));
    const mark = (r: Rect): void => { for (let y = Math.max(0, Math.floor((r.y - y0) / C)); y <= Math.min(gy - 1, Math.floor((r.y + r.h - y0) / C)); y++) for (let x = Math.max(0, Math.floor((r.x - x0) / C)); x <= Math.min(gx - 1, Math.floor((r.x + r.w - x0) / C)); x++) occ[y][x] = 1; };
    for (const n of solids) mark(rectOf(n));
    for (const n of shown) for (const t of textsOf(n)) mark(t);
    for (const r of G.chips.values()) mark(r);
    for (const r of noteRects) mark(r);
    for (const e of E) for (const [a, b] of SG(e)) { const L = dist(a, b), k = Math.max(1, Math.ceil(L / (C / 2))); for (let s = 0; s <= k; s++) mark({ x: a.x + (b.x - a.x) * s / k, y: a.y + (b.y - a.y) * s / k, w: 0, h: 0 }); }
    // the largest maximal empty rectangle not in a corner of the content box (a corner is the
    // outline's notch, not a hole: as the review's detector)
    // taken[x]: cells in use left of x in the row below, so one look answers for any span
    const taken = new Int32Array(gx + 1);
    const openBelow = (y: number, sx: number, ex: number): boolean => y + 1 < gy && taken[ex] === taken[sx];
    const cornered = (y: number, sx: number, ex: number, sh: number): boolean => (sx === 0 || ex === gx) && (y - sh + 1 === 0 || y === gy - 1);
    let best = 0; const hgt = new Array<number>(gx).fill(0);
    for (let y = 0; y < gy; y++) {
      for (let x = 0; x < gx; x++) hgt[x] = occ[y][x] ? 0 : hgt[x] + 1;
      if (y + 1 < gy) for (let x = 0; x < gx; x++) taken[x + 1] = taken[x] + occ[y + 1][x];
      const st: [number, number][] = [];
      for (let x = 0; x <= gx; x++) {
        const h = x < gx ? hgt[x] : 0; let start = x;
        while (st.length && st[st.length - 1][1] >= h) { const [sx, sh] = st.pop()!; const a = sh * (x - sx); if (a > best && !openBelow(y, sx, x) && !cornered(y, sx, x, sh)) best = a; start = sx; }
        st.push([start, h]);
      }
    }
    const page = G.page;
    const pageFill = Math.round((cw * ch) / (page.w * page.h) * 100 * 10) / 10;
    const aspect = +(cw / ch).toFixed(2);
    const horiz = main === 'R' || main === 'L';
    for (const f of frames) {
      const kids = shown.filter((n) => n.parent === f.id);
      if (!kids.length) continue;
      const kidArea = kids.reduce((s, k) => s + k.w * k.h, 0);
      const fill = kidArea / (f.w * f.h);
      if (fill < 0.25) add('D7b_sparse_frame', {});
      const key = (k: DNode): number => (horiz ? k.x + k.w / 2 : k.y + k.h / 2);
      const cols: number[][] = [];
      for (const v of kids.map(key).sort((a, b) => a - b)) { const l = cols[cols.length - 1]; if (l && v - l[l.length - 1] <= 20) l.push(v); else cols.push([v]); }
      const per = cols.map((c) => kids.filter((k) => c.includes(key(k))));
      const along = per.reduce((t, c) => t + Math.max(...c.map((k) => (horiz ? k.w : k.h))), 0) + T.rankGap * (per.length - 1);
      const across = Math.max(...per.map((c) => c.reduce((t, k) => t + (horiz ? k.h : k.w), 0) + T.nodeGap * (c.length - 1)));
      const tight = ((horiz ? along : across) + 2 * T.framePad) * ((horiz ? across : along) + 2 * T.framePad + T.frameHead);
      if ((f.w * f.h) / tight > T.frameSlack) add('D7e_frame_slack', {});
    }
    if (pageFill < 70) add('D7_page_empty', { pageFill });
    if (aspect > 2.6 || aspect < 0.62) add('D7c_aspect', { sev: Math.abs(Math.log(aspect / 1.6)) * 10 });
    const pct = gx * gy ? Math.round(best / (gx * gy) * 100 * 10) / 10 : 0;
    if (best && pct > 12) add('D7d_empty_hole', { pctOfContent: pct });
  }
  return { edges: E.length, crossings: crossPairs, defects: R, design: designOf(G, shown), ...(flowShare === undefined ? {} : { flowShare }) };
}
