/**
 * Shape anchors — where a connector actually meets a shape.
 *
 * The old port helpers were pure bounding-box arithmetic, so a connector into
 * a diamond stopped on the box (up to 46 px off the real outline for a
 * triangle's north port) and slotting slid the attachment along the box edge,
 * which for a diamond is empty space. Everything here works on the shape's
 * *real* outline instead.
 *
 * How it works
 *  1. Each (kind, size, radius) gets one closed **ring** of points in the
 *     shape's local frame — analytic for the shapes that have a closed form
 *     (rounded rect, ellipse, diamond, triangle, hexagon, parallelogram,
 *     cylinder), otherwise flattened straight out of the registry's own
 *     `shapePath()` so a newly added stencil is correct with no extra work.
 *     Rings are memoised, so this costs nothing per frame.
 *  2. A port side is a ray from the centre; the anchor is the outermost place
 *     that ray leaves the ring.
 *  3. Slotting walks along the ring **by arc length** towards the neighbouring
 *     port, so five connectors fan out along the face they actually arrive on
 *     and can never leave the shape.
 *  4. The normal is the outline's normal at that point (diagonal on a
 *     diamond's faces), not the box's.
 *  5. `n.rotation` is applied last: everything above is local geometry.
 *
 * No DOM is involved anywhere, so this is importable under `node --test`.
 */
import type { PortSide, ShapeKind, Vec } from './types';
import { shapePath, SHAPES } from './shapes.ts';
import { flattenPath } from './pathFlatten.ts';
import { iconTileIconBox } from '../style/iconTileGeometry.ts';
import { iconInkBox, type InkBox } from '../style/iconInk.ts';

export interface Anchor {
  /** the point on the outline, in document coordinates */
  p: Vec;
  /** outward unit normal of the outline there, in document coordinates */
  n: Vec;
}

/** Clockwise on screen, matching PORT_SIDES. */
const SIDE_ORDER: PortSide[] = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw'];
const SIDE_INDEX: Record<string, number> =
  Object.fromEntries(SIDE_ORDER.map((s, i) => [s, i]));

/** Direction from the centre towards a side, aimed at the box corner for the
 *  diagonals so `ne` means "the north-east corner", not "45°". */
function sideDir(side: PortSide, w: number, h: number): Vec {
  const hw = Math.max(w, 1) / 2, hh = Math.max(h, 1) / 2;
  switch (side) {
    case 'n': return { x: 0, y: -1 };
    case 's': return { x: 0, y: 1 };
    case 'w': return { x: -1, y: 0 };
    case 'e': return { x: 1, y: 0 };
    case 'nw': return norm({ x: -hw, y: -hh });
    case 'ne': return norm({ x: hw, y: -hh });
    case 'sw': return norm({ x: -hw, y: hh });
    case 'se': return norm({ x: hw, y: hh });
  }
}

const norm = (v: Vec): Vec => {
  const l = Math.hypot(v.x, v.y) || 1;
  return { x: v.x / l, y: v.y / l };
};

/**
 * Tangential direction that a positive slot moves in. Chosen so the historic
 * convention is preserved exactly: `t > 0` always moves towards +x, and
 * towards +y on a face whose tangent is vertical.
 */
function slotTangent(d: Vec): Vec {
  let t = { x: -d.y, y: d.x };
  if (t.x < -1e-9 || (Math.abs(t.x) <= 1e-9 && t.y < 0)) t = { x: -t.x, y: -t.y };
  return t;
}

// ───────────────────────────────────────────── ring construction

interface Ring {
  /** closed loop; the edge from the last point back to the first is implied */
  pts: Vec[];
  /** cumulative arc length, length pts.length + 1 (cum[N] === total) */
  cum: number[];
  total: number;
  /** outward unit normal per segment */
  nrm: Vec[];
  c: Vec;
  /** true when the ring's point order runs clockwise on screen */
  cw: boolean;
  /** arc-length position of each of the eight port directions */
  hit: Record<string, number>;
  /** true when the source was analytic rather than flattened */
  analytic: boolean;
}

/** Quarter-arc segment count for a given radius — chord error stays < 0.02 px. */
const arcSegs = (r: number): number =>
  Math.max(6, Math.min(48, Math.ceil(Math.sqrt(Math.max(r, 0.1) / 0.02) / 2)));

/** A rounded-rectangle ring. `rad <= 0` gives the plain rectangle. */
function roundRectRing(w: number, h: number, rad: number): Vec[] {
  const k = Math.max(0, Math.min(rad, w / 2, h / 2));
  if (k < 0.01) return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
  const pts: Vec[] = [];
  const segs = arcSegs(k);
  const corner = (cx: number, cy: number, a0: number) => {
    for (let i = 0; i <= segs; i++) {
      const a = a0 + (Math.PI / 2) * (i / segs);
      pts.push({ x: cx + Math.cos(a) * k, y: cy + Math.sin(a) * k });
    }
  };
  corner(w - k, k, -Math.PI / 2);          // NE
  corner(w - k, h - k, 0);                 // SE
  corner(k, h - k, Math.PI / 2);           // SW
  corner(k, k, Math.PI);                   // NW
  return pts;
}

function ellipseRing(w: number, h: number, segs = 0): Vec[] {
  if (!segs) segs = 4 * arcSegs(Math.max(w, h) / 2);
  const pts: Vec[] = [];
  for (let i = 0; i < segs; i++) {
    const a = (2 * Math.PI * i) / segs;
    pts.push({ x: w / 2 + (w / 2) * Math.cos(a), y: h / 2 + (h / 2) * Math.sin(a) });
  }
  return pts;
}

/** The `store` / `database` cylinder, matching `cylBody` in the registry. */
function cylinderRing(w: number, h: number): Vec[] {
  const ry = Math.min(13, h * 0.18);
  const rx = w / 2;
  const pts: Vec[] = [];
  const half = (cy: number, from: number, to: number) => {
    const n = 2 * arcSegs(Math.max(rx, ry));
    for (let i = 0; i <= n; i++) {
      const a = from + (to - from) * (i / n);
      pts.push({ x: rx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
    }
  };
  half(ry, Math.PI, 2 * Math.PI);          // top lid, left → right, going up
  half(h - ry, 0, Math.PI);                // bottom, right → left, going down
  return pts;
}

/**
 * Corner radius used by every `rr()`-based kind in the registry. Kept in one
 * place so the analytic fast path and the drawn path cannot drift; the
 * `anchors` test asserts the two agree for every one of these kinds.
 */
function rrRadius(kind: ShapeKind, w: number, h: number, styleRadius?: number): number | null {
  void w;
  switch (kind) {
    case 'process': return styleRadius ?? 10;
    case 'rect': return styleRadius ?? 0;
    case 'start': case 'end': case 'stop': case 'queue': return h / 2;
    case 'actor': return 9;
    case 'activation': return 3;
    case 'fragment': return 8;
    case 'lane': return 6;
    case 'plane': case 'group': return 12;
    case 'component': return 6;
    case 'card': return 12;
    case 'image': return 6;
    case 'icon': return 8;
    default: return null;
  }
}

/** Analytic rings, in the shape's local frame with the origin at its top-left. */
export function analyticRing(
  kind: ShapeKind, w: number, h: number, styleRadius?: number,
  /** a service tile's glyph ink, as fractions of its square (`style/iconInk.ts`) */
  ink?: InkBox | null,
): Vec[] | null {
  const rad = rrRadius(kind, w, h, styleRadius);
  if (rad !== null) return roundRectRing(w, h, rad);
  switch (kind) {
    case 'cloudTile': {
      // What is drawn is the glyph square with its caption beneath — the
      // tile's outline is painted `none`. Anchored on that outline, every
      // connector stopped ~26 px short of the glyph, in empty space ("the
      // connectors are not correctly connected" on the AWS template). So the
      // ring is a column the glyph's width, from its top to the caption's foot.
      const sq = iconTileIconBox({ x: 0, y: 0, w, h });
      // narrowed to the mark's own ink when it can be read: Kafka is a column
      // inside its square, and connectors stopped short of it by the margin
      const g = ink
        ? { x: sq.x + ink.x * sq.w, y: sq.y + ink.y * sq.h, w: Math.max(4, ink.w * sq.w), h: Math.max(4, ink.h * sq.h) }
        : sq;
      // the glyph alone: the caption beneath is text, and no connector
      // attaches to (or starts under) text — `captionedTile` in routing.ts
      // keeps connectors off a captioned tile's bottom
      // (down to just past the tile's centre at least: anchors are rays from
      // the centre, so the ring has to contain it — on a normal 148 × 164
      // tile the glyph already does)
      const foot = Math.max(g.y + g.h, h / 2 + 1);
      return [{ x: g.x, y: g.y }, { x: g.x + g.w, y: g.y }, { x: g.x + g.w, y: foot }, { x: g.x, y: foot }];
    }
    case 'decision':
      return [{ x: w / 2, y: 0 }, { x: w, y: h / 2 }, { x: w / 2, y: h }, { x: 0, y: h / 2 }];
    case 'triangle':
      return [{ x: w / 2, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
    case 'gate': {
      const c = Math.min(20, w * 0.14);
      return [{ x: c, y: 0 }, { x: w - c, y: 0 }, { x: w, y: h / 2 },
              { x: w - c, y: h }, { x: c, y: h }, { x: 0, y: h / 2 }];
    }
    case 'data': {
      const s = Math.min(20, w * 0.12);
      return [{ x: s, y: 0 }, { x: w, y: 0 }, { x: w - s, y: h }, { x: 0, y: h }];
    }
    case 'note': {
      const f = 16;
      return [{ x: 0, y: 0 }, { x: w - f, y: 0 }, { x: w, y: f },
              { x: w, y: h }, { x: 0, y: h }];
    }
    case 'ellipse':
      return ellipseRing(w, h);
    case 'store': case 'database':
      return cylinderRing(w, h);
    default:
      return null;
  }
}

const dedupeRing = (pts: Vec[]): Vec[] => {
  const out: Vec[] = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p.x - q.x, p.y - q.y) > 1e-6) out.push(p);
  }
  while (out.length > 1) {
    const a = out[0], b = out[out.length - 1];
    if (Math.hypot(a.x - b.x, a.y - b.y) <= 1e-6) out.pop();
    else break;
  }
  return out;
};

/**
 * Kinds whose drawing is a glyph rather than a silhouette. A stick figure's
 * head is a perfectly good closed circle, but a connector should meet the
 * person's box, not their skull. These anchor to the bounding box, which is
 * also what draw.io and Visio do for the same shapes.
 */
// `figChevron` and `figKey` are the figure kit's two glyph kinds: a small
// triangle and a 12 px swatch drawn inside a much wider node, so their drawn
// outline is not their silhouette and their ports belong on the node box.
// The three Mermaid comment braces are strokes too — a `{` has no interior,
// and the node box is where a reader expects the connector to meet it.
const GLYPH_KINDS = new Set<string>([
  'person', 'lifeline', 'text', 'image', 'figChevron', 'figKey',
  'braceL', 'braceR', 'braces',
]);

/** Largest closed subpath of a drawn path, as a ring. */
function sampledRing(kind: ShapeKind, w: number, h: number, styleRadius?: number): Vec[] | null {
  if (GLYPH_KINDS.has(kind)) return null;
  let d = '';
  try {
    d = shapePath(kind, { x: 0, y: 0, w, h }, styleRadius);
  } catch {
    return null;
  }
  if (!d) return null;
  const subs = flattenPath(d, 0.15);
  let best: Vec[] | null = null;
  let bestArea = 0;
  for (const s of subs) {
    const ring = dedupeRing(s.points);
    if (ring.length < 3) continue;
    // an open stroke (person's limbs, a lifeline, a BPMN annotation bracket)
    // has no interior to anchor to
    const closed = s.closed ||
      Math.hypot(s.points[0].x - s.points[s.points.length - 1].x,
                 s.points[0].y - s.points[s.points.length - 1].y) < 0.01;
    if (!closed) continue;
    // …and a closed *detail* is not the silhouette either. A person's head is
    // a perfectly good circle sitting in the top third of the node; anchoring
    // to it would drag every connector into the middle of the shape. Only a
    // ring that spans most of the node counts as its outline.
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const q of ring) {
      if (q.x < x0) x0 = q.x; if (q.x > x1) x1 = q.x;
      if (q.y < y0) y0 = q.y; if (q.y > y1) y1 = q.y;
    }
    if (x1 - x0 < w * 0.5 && y1 - y0 < h * 0.5) continue;
    const a = Math.abs(signedArea(ring));
    if (a > bestArea) { bestArea = a; best = ring; }
  }
  // guard against a degenerate outline that would make every anchor nonsense
  if (!best || bestArea < w * h * 0.05) return null;
  return best;
}

const signedArea = (pts: Vec[]): number => {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
};

function buildRing(kind: ShapeKind, w: number, h: number, styleRadius?: number, ink?: InkBox | null): Ring {
  let pts = analyticRing(kind, w, h, styleRadius, ink);
  const analytic = !!pts;
  if (!pts) pts = sampledRing(kind, w, h, styleRadius);
  // last resort — the bounding box (text, lifeline, person: open strokes)
  if (!pts || pts.length < 3) pts = roundRectRing(w, h, 0);
  pts = dedupeRing(pts);

  const N = pts.length;
  const cum = new Array<number>(N + 1);
  cum[0] = 0;
  for (let i = 0; i < N; i++) {
    const a = pts[i], b = pts[(i + 1) % N];
    cum[i + 1] = cum[i] + Math.hypot(b.x - a.x, b.y - a.y);
  }
  const total = cum[N];

  const area = signedArea(pts);
  const outSign = area > 0 ? 1 : -1;
  const nrm: Vec[] = [];
  for (let i = 0; i < N; i++) {
    const a = pts[i], b = pts[(i + 1) % N];
    const d = norm({ x: b.x - a.x, y: b.y - a.y });
    nrm.push({ x: d.y * outSign, y: -d.x * outSign });
  }

  // A service tile's outline is its glyph, a square inside a taller box: rays
  // aimed from the box's centre at the box's corners put the diagonal ports on
  // the glyph's bottom face, and a slot sliding from `e` towards `se` walked
  // round the corner onto it — under the caption, at the corner (aws-three-
  // tier, "the connectors are not properly connected"). So the tile's rays
  // come from its outline's own centre, aimed at its own corners.
  let c = { x: w / 2, y: h / 2 }, rw = w, rh = h;
  if (kind === 'cloudTile') {
    const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    c = { x: (x0 + x1) / 2, y: (y0 + y1) / 2 }; rw = x1 - x0; rh = y1 - y0;
  }
  const ring: Ring = {
    pts, cum, total, nrm, c, hit: {}, analytic, cw: area > 0,
  };
  for (const s of SIDE_ORDER) ring.hit[s] = rayArc(ring, sideDir(s, rw, rh));
  return ring;
}

// ───────────────────────────────────────────── ray / ring intersection

/**
 * Arc-length position where a ray from the ring's centre leaves the ring.
 * The *outermost* crossing is taken, so a concave outline (cloud, document)
 * still anchors on its silhouette rather than in a dent.
 */
function rayArc(ring: Ring, dir: Vec): number {
  const { pts, cum, c } = ring;
  const N = pts.length;
  let bestT = -1, bestArc = 0;
  for (let i = 0; i < N; i++) {
    const a = pts[i], b = pts[(i + 1) % N];
    const ex = b.x - a.x, ey = b.y - a.y;
    const den = dir.x * ey - dir.y * ex;
    if (Math.abs(den) < 1e-12) continue;
    const qx = a.x - c.x, qy = a.y - c.y;
    const t = (qx * ey - qy * ex) / den;          // along the ray
    const u = (qx * dir.y - qy * dir.x) / den;    // along the segment
    if (t < -1e-9 || u < -1e-9 || u > 1 + 1e-9) continue;
    if (t > bestT) {
      bestT = t;
      bestArc = cum[i] + Math.max(0, Math.min(1, u)) * (cum[i + 1] - cum[i]);
    }
  }
  if (bestT < 0) {
    // should not happen for a closed ring containing its centre
    return 0;
  }
  return bestArc;
}

/** Point + outward normal at an arc-length position. */
function atArc(ring: Ring, s: number): Anchor {
  const { pts, cum, total, nrm } = ring;
  const N = pts.length;
  let q = s % total;
  if (q < 0) q += total;
  let lo = 0, hi = N;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= q) lo = mid; else hi = mid;
  }
  const i = Math.min(lo, N - 1);
  const segLen = cum[i + 1] - cum[i];
  const f = segLen > 1e-9 ? (q - cum[i]) / segLen : 0;
  const a = pts[i], b = pts[(i + 1) % N];
  const p = { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f };

  // at (or very near) a vertex the normal is the average of the two faces
  let n = nrm[i];
  const EPS = Math.min(0.25, segLen * 0.02 + 1e-6);
  if (q - cum[i] < EPS) {
    const j = (i - 1 + N) % N;
    n = norm({ x: nrm[i].x + nrm[j].x, y: nrm[i].y + nrm[j].y });
  } else if (cum[i + 1] - q < EPS) {
    const j = (i + 1) % N;
    n = norm({ x: nrm[i].x + nrm[j].x, y: nrm[i].y + nrm[j].y });
  }
  return { p, n };
}

// ───────────────────────────────────────────── memoisation

const RING_CACHE = new Map<string, Ring>();
const RING_CACHE_MAX = 800;

type ShapeLike = {
  kind?: ShapeKind; w: number; h: number; style?: { radius?: number };
  image?: { src?: string };
};

function ringFor(n: ShapeLike): Ring {
  const kind = (n.kind ?? 'process') as ShapeKind;
  const w = Math.max(1, n.w || 1), h = Math.max(1, n.h || 1);
  const rad = n.style?.radius;
  const ink = kind === 'cloudTile' ? iconInkBox(n.image?.src) : null;
  const inkKey = ink ? [ink.x, ink.y, ink.w, ink.h].map((v) => v.toFixed(3)).join(',') : '';
  const key = `${kind}|${w}|${h}|${rad ?? ''}|${inkKey}`;
  const hit = RING_CACHE.get(key);
  if (hit) return hit;
  const ring = buildRing(kind, w, h, rad, ink);
  if (RING_CACHE.size >= RING_CACHE_MAX) {
    RING_CACHE.delete(RING_CACHE.keys().next().value as string);
  }
  RING_CACHE.set(key, ring);
  return ring;
}

/** Test / tooling hook. */
export function clearAnchorCache(): void { RING_CACHE.clear(); }
export function anchorCacheSize(): number { return RING_CACHE.size; }

/** The outline used for anchoring, in local coordinates. Exported for tests. */
export function outlineRing(n: ShapeLike): { pts: Vec[]; analytic: boolean } {
  const r = ringFor(n);
  return { pts: r.pts, analytic: r.analytic };
}

// ───────────────────────────────────────────── public API

const rotate = (p: Vec, c: Vec, deg: number): Vec => {
  const a = (deg * Math.PI) / 180, s = Math.sin(a), co = Math.cos(a);
  const dx = p.x - c.x, dy = p.y - c.y;
  return { x: c.x + dx * co - dy * s, y: c.y + dx * s + dy * co };
};

const rotateVec = (v: Vec, deg: number): Vec => {
  const a = (deg * Math.PI) / 180, s = Math.sin(a), c = Math.cos(a);
  return { x: v.x * c - v.y * s, y: v.x * s + v.y * c };
};

/** How far off the midpoint a slot may sit, as a fraction of the face. */
export const SLOT_LIMIT = 0.5;

type NodeLike = ShapeLike & { x: number; y: number; rotation?: number };

/**
 * Where a connector attached to `side` (optionally slid by `t` along that
 * face) meets the shape, plus the outline's outward normal there.
 *
 * `t` keeps its historic meaning: a signed fraction of the face, 0 at the
 * port itself and ±0.5 at the neighbouring port, positive towards +x (or +y
 * on a vertical face). It is clamped, so a slot can never leave the shape.
 */
export function anchorAt(n: NodeLike, side: PortSide, t = 0): Anchor {
  const ring = ringFor(n);
  const s0 = ring.hit[side] ?? 0;
  let s = s0;
  const k = Math.max(-SLOT_LIMIT, Math.min(SLOT_LIMIT, t || 0));
  if (Math.abs(k) > 1e-6) {
    const i = SIDE_INDEX[side];
    const prev = SIDE_ORDER[(i + 7) % 8], next = SIDE_ORDER[(i + 1) % 8];
    let plusSide: PortSide;
    if (side === 'n' || side === 's' || side === 'e' || side === 'w') {
      // Cardinal faces keep the historic convention exactly: t > 0 moves
      // towards +x, or towards +y on a vertical face.
      const tan = slotTangent(sideDir(side, Math.max(1, n.w || 1), Math.max(1, n.h || 1)));
      const here = atArc(ring, s0).p;
      const pPrev = atArc(ring, ring.hit[prev]).p;
      const pNext = atArc(ring, ring.hit[next]).p;
      const dotPrev = (pPrev.x - here.x) * tan.x + (pPrev.y - here.y) * tan.y;
      const dotNext = (pNext.x - here.x) * tan.x + (pNext.y - here.y) * tan.y;
      plusSide = dotNext >= dotPrev ? next : prev;
    } else {
      // A corner port has no meaningful "along the face" axis — on a skewed
      // shape both neighbours can lie the same way in x. Walk the ring
      // instead, so ±t always fan in genuinely opposite directions.
      plusSide = ring.cw ? next : prev;
    }
    const minusSide = plusSide === next ? prev : next;
    const bound = ring.hit[k > 0 ? plusSide : minusSide];
    let delta = bound - s0;
    // shortest way round the ring
    while (delta > ring.total / 2) delta -= ring.total;
    while (delta < -ring.total / 2) delta += ring.total;
    s = s0 + delta * (Math.abs(k) / SLOT_LIMIT);
  }
  const a = atArc(ring, s);
  const px = n.x + a.p.x, py = n.y + a.p.y;
  const rot = n.rotation ?? 0;
  if (!rot) return { p: { x: px, y: py }, n: a.n };
  const c = { x: n.x + (n.w || 0) / 2, y: n.y + (n.h || 0) / 2 };
  return { p: rotate({ x: px, y: py }, c, rot), n: rotateVec(a.n, rot) };
}

/** Anchor facing an arbitrary external point — used for floating ends. */
export function anchorTowards(n: NodeLike, target: Vec): Anchor {
  return anchorAt(n, bestSideOf(n, target), 0);
}

/** Which side of `n` best faces `target`, in the shape's own (rotated) frame. */
export function bestSideOf(n: NodeLike, target: Vec): PortSide {
  const cx = n.x + (n.w || 0) / 2, cy = n.y + (n.h || 0) / 2;
  const rot = n.rotation ?? 0;
  const t = rot ? rotate(target, { x: cx, y: cy }, -rot) : target;
  const dx = t.x - cx, dy = t.y - cy;
  const w = Math.max(1, n.w || 1), h = Math.max(1, n.h || 1);
  if (Math.abs(dx) * h > Math.abs(dy) * w) return dx > 0 ? 'e' : 'w';
  return dy > 0 ? 's' : 'n';
}

/**
 * The orthogonal router plans against axis-aligned boxes and requires its
 * start point to be outside the shape's box. An outline anchor can sit well
 * inside that box (a diamond's `ne` face), so the search is given this point
 * on the box border instead and the real anchor is stitched back on
 * afterwards. The two are collinear, so the connector still leaves the shape
 * along one straight axis-aligned run.
 */
export function launchPoint(n: NodeLike, p: Vec, side: PortSide): Vec {
  const d = axialDir(n, side);
  if (d.x > 0) return { x: Math.max(p.x, n.x + (n.w || 0)), y: p.y };
  if (d.x < 0) return { x: Math.min(p.x, n.x), y: p.y };
  if (d.y > 0) return { x: p.x, y: Math.max(p.y, n.y + (n.h || 0)) };
  return { x: p.x, y: Math.min(p.y, n.y) };
}

/** Axis-aligned take-off direction for a side, after rotation. */
export function axialDir(n: NodeLike, side: PortSide): Vec {
  const v = rotateVec(sideDir(side, Math.max(1, n.w || 1), Math.max(1, n.h || 1)), n.rotation ?? 0);
  return Math.abs(v.x) >= Math.abs(v.y)
    ? { x: v.x >= 0 ? 1 : -1, y: 0 }
    : { x: 0, y: v.y >= 0 ? 1 : -1 };
}

/** True outward normal of the outline at a port, for stubs and arrowheads. */
export function anchorNormal(n: NodeLike, side: PortSide, t = 0): Vec {
  return anchorAt(n, side, t).n;
}

/** Is `kind` anchored analytically (exact) or by sampling its drawn path? */
export function anchorMode(kind: ShapeKind, w = 180, h = 90): 'analytic' | 'sampled' | 'box' {
  if (analyticRing(kind, w, h)) return 'analytic';
  return sampledRing(kind, w, h) ? 'sampled' : 'box';
}

/** Every kind the registry knows about. Convenience for tests and tooling. */
export const ALL_KINDS = Object.keys(SHAPES) as ShapeKind[];
