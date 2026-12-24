/**
 * Diagram-quality measurement.
 *
 * Every number here is computed from geometry alone — boxes and the straight
 * centre-to-centre segments between them — so it can be taken *before* a layout
 * run and again after, on the same graph, and compared. `score` rolls the lot
 * into a 0..100 readout; the engine optimises against it (it keeps the best of
 * several candidate placements) and the UI reports it.
 */
import type { LayoutEdge, LayoutNode, Placement, QualityMetrics, LabelBox
} from './types.ts';

const TOL = 3;

export interface Box { id: string; x: number; y: number; w: number; h: number }

const cx = (b: Box): number => b.x + b.w / 2;
const cy = (b: Box): number => b.y + b.h / 2;

/** Proper segment intersection: shared endpoints and touching do not count. */
export function segmentsCross(
  ax: number, ay: number, bx: number, by: number,
  cxx: number, cyy: number, dx: number, dy: number,
): boolean {
  const d1 = (bx - ax) * (cyy - ay) - (by - ay) * (cxx - ax);
  const d2 = (bx - ax) * (dy - ay) - (by - ay) * (dx - ax);
  const d3 = (dx - cxx) * (ay - cyy) - (dy - cyy) * (ax - cxx);
  const d4 = (dx - cxx) * (by - cyy) - (dy - cyy) * (bx - cxx);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

export function countCrossings(boxes: Map<string, Box>, edges: LayoutEdge[]): number {
  const segs: [number, number, number, number, string, string][] = [];
  for (const e of edges) {
    const a = boxes.get(e.from);
    const b = boxes.get(e.to);
    if (!a || !b || e.from === e.to) continue;
    segs.push([cx(a), cy(a), cx(b), cy(b), e.from, e.to]);
  }
  let n = 0;
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const s = segs[i];
      const t = segs[j];
      // edges that share an endpoint fan out from the same box; not a crossing
      if (s[4] === t[4] || s[4] === t[5] || s[5] === t[4] || s[5] === t[5]) continue;
      if (segmentsCross(s[0], s[1], s[2], s[3], t[0], t[1], t[2], t[3])) n++;
    }
  }
  return n;
}

/**
 * Does the segment a->b pass through the rectangle?
 *
 * Liang-Barsky clipping against the box shrunk by `TOL`, so a connector that
 * merely grazes a neighbour's edge (or leaves from it) is not counted.
 */
export function segmentHitsRect(
  ax: number, ay: number, bx: number, by: number, r: Box,
): boolean {
  const x0 = r.x + TOL, y0 = r.y + TOL, x1 = r.x + r.w - TOL, y1 = r.y + r.h - TOL;
  if (x1 <= x0 || y1 <= y0) return false;
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dy = by - ay;
  for (const [p, q] of [[-dx, ax - x0], [dx, x1 - ax], [-dy, ay - y0], [dy, y1 - ay]] as [number, number][]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
    else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  return t1 > t0;
}

/**
 * Connector runs struck through an unrelated shape.
 *
 * Containers are skipped on purpose: an edge that ends on a shape inside a
 * frame has to cross the frame, and counting that would penalise every
 * grouped diagram for being grouped.
 */
export function countEdgeOcclusions(
  nodes: LayoutNode[], boxes: Map<string, Box>, edges: LayoutEdge[],
): number {
  const obstacles = nodes.filter((n) => !n.container).map((n) => boxes.get(n.id)).filter((b): b is Box => !!b);
  let n = 0;
  for (const e of edges) {
    const a = boxes.get(e.from);
    const b = boxes.get(e.to);
    if (!a || !b || e.from === e.to) continue;
    for (const o of obstacles) {
      if (o.id === e.from || o.id === e.to) continue;
      if (segmentHitsRect(cx(a), cy(a), cx(b), cy(b), o)) n++;
    }
  }
  return n;
}

/**
 * Share of the drawing's area that lands on the page.
 *
 * Measured on the bounding box rather than per shape, because a diagram whose
 * frame hangs over the edge reads as broken even when every individual card
 * happens to be inside.
 */
export function pageFit(boxes: Box[], page?: { w: number; h: number }): number {
  if (!page || !(page.w > 0) || !(page.h > 0) || !boxes.length) return 1;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const b of boxes) {
    x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
  }
  const area = Math.max(1, (x1 - x0) * (y1 - y0));
  const ix = Math.max(0, Math.min(x1, page.w) - Math.max(x0, 0));
  const iy = Math.max(0, Math.min(y1, page.h) - Math.max(y0, 0));
  return Math.max(0, Math.min(1, (ix * iy) / area));
}

/**
 * Bends the placement forces on an orthogonal router: an edge whose endpoints
 * share a centre line needs none, any other edge needs at least one, and an
 * edge that runs backwards along the flow axis needs a detour, so two.
 */
export function countBends(boxes: Map<string, Box>, edges: LayoutEdge[], axis: 'x' | 'y'): number {
  let n = 0;
  for (const e of edges) {
    const a = boxes.get(e.from);
    const b = boxes.get(e.to);
    if (!a || !b || e.from === e.to) continue;
    const dx = Math.abs(cx(a) - cx(b));
    const dy = Math.abs(cy(a) - cy(b));
    if (dx <= TOL || dy <= TOL) continue;
    const forward = axis === 'y' ? cy(b) > cy(a) : cx(b) > cx(a);
    n += forward ? 1 : 2;
  }
  return n;
}

export function edgeLengths(boxes: Map<string, Box>, edges: LayoutEdge[]): { total: number; mean: number } {
  let total = 0;
  let n = 0;
  for (const e of edges) {
    const a = boxes.get(e.from);
    const b = boxes.get(e.to);
    if (!a || !b || e.from === e.to) continue;
    total += Math.hypot(cx(a) - cx(b), cy(a) - cy(b));
    n++;
  }
  return { total, mean: n ? total / n : 0 };
}

/**
 * Overlapping pairs. A sweep along x keeps this near-linear on the sparse
 * layouts we actually measure, instead of O(n^2) on a 500-shape document.
 */
export function countOverlaps(list: Box[]): { pairs: number; area: number } {
  let pairs = 0;
  let area = 0;
  const sorted = [...list].sort((a, b) => a.x - b.x);
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    for (let j = i + 1; j < sorted.length; j++) {
      const b = sorted[j];
      if (b.x >= a.x + a.w - TOL) break;              // nothing further right can touch a
      const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
      const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
      if (ox > TOL && oy > TOL) { pairs++; area += ox * oy; }
    }
  }
  return { pairs, area };
}

/**
 * Cluster values that sit within `tol` of their neighbour, by sorting rather
 * than by bucketing on absolute coordinates. That matters: a bucketed metric
 * changes when the whole diagram is translated, and the engine translates the
 * winning candidate to sit where the old drawing sat - so a bucketed score
 * would disagree with the score the candidate was chosen on.
 */
function groupsWithin<T>(items: T[], value: (t: T) => number, tol: number): T[][] {
  const sorted = [...items].sort((a, b) => value(a) - value(b));
  const out: T[][] = [];
  let cur: T[] = [];
  let last = NaN;
  for (const it of sorted) {
    const v = value(it);
    if (cur.length && v - last > tol) { out.push(cur); cur = []; }
    cur.push(it);
    last = v;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** Share of shapes that share a centre line or an outer edge with another. */
export function alignmentScore(list: Box[]): number {
  if (list.length < 2) return 1;
  const aligned = new Set<string>();
  for (const value of [cx, cy, (b: Box) => b.x, (b: Box) => b.y]) {
    for (const g of groupsWithin(list, value, TOL)) {
      if (g.length > 1) for (const b of g) aligned.add(b.id);
    }
  }
  return aligned.size / list.length;
}

const consistency = (gaps: number[]): number | null => {
  const good = gaps.filter((g) => g > 0 && Number.isFinite(g));
  if (good.length < 2) return null;
  const mean = good.reduce((s, g) => s + g, 0) / good.length;
  if (mean <= 0) return null;
  const sd = Math.sqrt(good.reduce((s, g) => s + (g - mean) ** 2, 0) / good.length);
  return Math.max(0, 1 - sd / mean);
};

/**
 * 1 when every gap between neighbours in a row (or column) is the same.
 *
 * Gaps are only compared **between shapes in the same container**. Across
 * containers the "gap" is really the distance between two frames plus their
 * padding, which no layout controls and no reader perceives as a gap at all;
 * pooling those with the real ones made the number read 0 on every grouped
 * template in the gallery, whether its spacing was even or not — a metric that
 * says the same thing about every diagram cannot help choose between two.
 */
export function spacingConsistency(list: Box[], parentOf?: Map<string, string>): number {
  if (list.length < 3) return 1;
  const groups = new Map<string, Box[]>();
  for (const b of list) {
    const key = parentOf?.get(b.id) ?? '';
    const g = groups.get(key);
    if (g) g.push(b); else groups.set(key, [b]);
  }
  const gaps: number[] = [];
  for (const members of groups.values()) {
    if (members.length < 3) continue;
    for (const row of groupsWithin(members, cy, 8)) {
      if (row.length < 3) continue;
      const s = [...row].sort((a, b) => a.x - b.x);
      for (let i = 1; i < s.length; i++) gaps.push(s[i].x - (s[i - 1].x + s[i - 1].w));
    }
    for (const col of groupsWithin(members, cx, 8)) {
      if (col.length < 3) continue;
      const s = [...col].sort((a, b) => a.y - b.y);
      for (let i = 1; i < s.length; i++) gaps.push(s[i].y - (s[i - 1].y + s[i - 1].h));
    }
  }
  return consistency(gaps) ?? 1;
}

/** Children escaping their container, plus containers that overlap each other. */
export function containerViolations(nodes: LayoutNode[], boxes: Map<string, Box>): number {
  let n = 0;
  const byId = new Map(nodes.map((x) => [x.id, x]));
  for (const node of nodes) {
    if (!node.parent) continue;
    const parent = byId.get(node.parent);
    if (!parent?.container) continue;
    const c = boxes.get(node.id);
    const p = boxes.get(node.parent);
    if (!c || !p) continue;
    if (c.x < p.x - TOL || c.y < p.y - TOL ||
        c.x + c.w > p.x + p.w + TOL || c.y + c.h > p.y + p.h + TOL) n++;
  }
  const tops = nodes.filter((x) => x.container && !x.parent);
  for (let i = 0; i < tops.length; i++) {
    for (let j = i + 1; j < tops.length; j++) {
      const a = boxes.get(tops[i].id);
      const b = boxes.get(tops[j].id);
      if (!a || !b) continue;
      if (a.x < b.x + b.w - TOL && a.x + a.w > b.x + TOL &&
          a.y < b.y + b.h - TOL && a.y + a.h > b.y + TOL) n++;
    }
  }
  return n;
}

export interface MeasureInput {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  /** overrides for node geometry; falls back to the node's own x/y/w/h */
  positions?: Placement[];
  axis?: 'x' | 'y';
  /** the sheet the drawing has to fit on; omitted = page-blind, `pageFit` 1 */
  page?: { w: number; h: number };
  /**
   * Edge label boxes, when the caller has them.
   *
   * Omitted = the label terms report 0 and `score` is unchanged, so every
   * existing call site keeps its current number. That is the guard that this
   * is additive.
   */
  labels?: LabelBox[];
}

/**
 * Labels striking a node, and labels striking each other.
 *
 * The cheap tier: each label is a box centred at a point along the straight
 * centre-to-centre line. The real pipeline routes orthogonally and then runs an
 * avoidance pass, so this understates — measured on the parcel chart this model
 * finds 0 node hits where the real router needs a perpendicular lift on 8 of 11
 * labels and still leaves 7 pairs overlapping. It is a floor, and a floor is
 * worth having where there was no number at all.
 */
function countLabelHits(
  boxes: Map<string, Box>, edges: LayoutEdge[], labels: LabelBox[] | undefined,
): { nodeHits: number; labelHits: number } {
  if (!labels?.length) return { nodeHits: 0, labelHits: 0 };
  const byEdge = new Map(edges.map((e) => [e.id, e]));
  const placed: Box[] = [];
  for (const l of labels) {
    const e = byEdge.get(l.edge);
    if (!e) continue;
    const a = boxes.get(e.from);
    const b = boxes.get(e.to);
    if (!a || !b) continue;
    const t = l.t ?? 0.5;
    const cx = (a.x + a.w / 2) + ((b.x + b.w / 2) - (a.x + a.w / 2)) * t;
    const cy = (a.y + a.h / 2) + ((b.y + b.h / 2) - (a.y + a.h / 2)) * t;
    placed.push({ id: l.edge, x: cx - l.w / 2, y: cy - l.h / 2, w: l.w, h: l.h });
  }
  const hit = (p: Box, q: Box): boolean =>
    p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h;

  let nodeHits = 0;
  for (const l of placed) {
    const e = byEdge.get(l.id)!;
    for (const [id, n] of boxes) {
      // a label sitting on the shape at either of its own ends is not a
      // collision — that is where a caption legitimately lives
      if (id === e.from || id === e.to) continue;
      if (hit(l, n)) { nodeHits++; break; }
    }
  }
  let labelHits = 0;
  for (let i = 0; i < placed.length; i++) {
    for (let j = i + 1; j < placed.length; j++) if (hit(placed[i], placed[j])) labelHits++;
  }
  return { nodeHits, labelHits };
}

/** The whole readout, on one graph, in one pass. */
export function measure(input: MeasureInput): QualityMetrics {
  const { nodes, edges } = input;
  const boxes = new Map<string, Box>();
  for (const n of nodes) boxes.set(n.id, { id: n.id, x: n.x, y: n.y, w: n.w, h: n.h });
  for (const p of input.positions ?? []) boxes.set(p.id, { id: p.id, x: p.x, y: p.y, w: p.w, h: p.h });

  const all = [...boxes.values()];
  // overlap and packing are about the shapes people read, not the frames
  const leaves = nodes.filter((n) => !n.container).map((n) => boxes.get(n.id)!).filter(Boolean);
  const pool = leaves.length ? leaves : all;

  const crossings = countCrossings(boxes, edges);
  const bends = countBends(boxes, edges, input.axis ?? 'y');
  const { total, mean } = edgeLengths(boxes, edges);
  const { pairs, area: oArea } = countOverlaps(pool);
  const align = alignmentScore(pool);
  const spacing = spacingConsistency(pool, new Map(nodes.filter((n) => n.parent).map((n) => [n.id, n.parent!])));
  const violations = containerViolations(nodes, boxes);
  const occlusions = countEdgeOcclusions(nodes, boxes, edges);
  const fit = pageFit(all, input.page);
  const { nodeHits: labelNodeHits, labelHits: labelLabelHits } =
    countLabelHits(boxes, edges, input.labels);

  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const b of all) {
    x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h);
  }
  const bw = Math.max(1, x1 - x0);
  const bh = Math.max(1, y1 - y0);
  const area = Number.isFinite(bw * bh) ? bw * bh : 0;
  const ink = pool.reduce((s, b) => s + b.w * b.h, 0);
  const compactness = area > 0 ? Math.min(1, ink / area) : 0;
  const aspect = Math.max(bw / bh, bh / bw);

  const n = Math.max(1, pool.length);
  const e = Math.max(1, edges.length);
  // Crossings are counted per edge and then log-scaled: a spaghetti diagram
  // can have twenty crossings per edge, and a linear term would saturate long
  // before the layout stopped improving, hiding exactly the progress the
  // engine is optimising for.
  const ratio = crossings / e;
  const crossTerm = Math.min(1, Math.log2(1 + ratio) / Math.log2(7));
  const penalty =
    30 * crossTerm +
    10 * Math.min(1, bends / (e * 2)) +
    16 * Math.min(1, pairs / n) +
    10 * Math.min(1, violations / n) +
    14 * Math.min(1, occlusions / e) +
    // A drawing that hangs off the sheet is the one failure a user calls
    // "ruined" without looking at anything else, so it is worth as much as the
    // crossing term at its worst.
    22 * (1 - fit) +
    12 * (1 - align) +
    7 * (1 - spacing) +
    6 * Math.min(1, Math.max(0, (aspect - 1.8) / 7)) +
    9 * (1 - Math.min(1, compactness / 0.16));

  return {
    crossings,
    bends,
    totalEdgeLength: Math.round(total),
    meanEdgeLength: Math.round(mean),
    overlaps: pairs,
    overlapArea: Math.round(oArea),
    labelNodeHits,
    labelLabelHits,
    alignmentScore: round3(align),
    spacingConsistency: round3(spacing),
    containerViolations: violations,
    aspect: round3(aspect),
    compactness: round3(compactness),
    area: Math.round(area),
    edgeOcclusions: occlusions,
    pageFit: round3(fit),
    score: Math.max(0, Math.min(100, Math.round((100 - penalty) * 10) / 10)),
  };
}

const round3 = (v: number): number => Math.round(v * 1000) / 1000;

/** One line per metric, in the order the panel shows them. */
export function metricLines(m: QualityMetrics): string[] {
  return [
    `score ${m.score}/100`,
    `crossings ${m.crossings}`,
    `bends ${m.bends}`,
    `edge length ${m.totalEdgeLength}px (mean ${m.meanEdgeLength})`,
    `overlaps ${m.overlaps}`,
    `shapes struck through ${m.edgeOcclusions}`,
    `on the page ${Math.round(m.pageFit * 100)}%`,
    `alignment ${Math.round(m.alignmentScore * 100)}%`,
    `spacing consistency ${Math.round(m.spacingConsistency * 100)}%`,
    `container violations ${m.containerViolations}`,
    `aspect ${m.aspect}`,
    `compactness ${Math.round(m.compactness * 100)}%`,
  ];
}
