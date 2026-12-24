/**
 * Bus routing — the wiring-diagram idiom.
 *
 * When a handful of connectors all run from one cluster of shapes to another,
 * drawing them as N independent routes produces N near-parallel lines with N
 * different corridors. A wiring diagram draws one trunk between the clusters
 * and a short spur off it per signal. That is what this module plans.
 *
 * Membership is deliberately explicit rather than guessed from geometry:
 *  - `edge.bus` names a trunk directly, or
 *  - both endpoints sit in *different* container groups (`node.parent`), which
 *    is the diagram's own statement that these are two clusters.
 * Guessing "these five look like a column" would merge connectors the author
 * never said were related, and a merged trunk is lossy — the reader can no
 * longer tell which spur pairs with which.
 */
import type { DNode, DEdge, Vec, Rect } from '../engine/types';
import { pathIsClear } from '../engine/router.ts';
import { isBus } from './overlap.ts';
import { anchorAt } from '../engine/anchors.ts';

interface Meaning {
  from: { node?: string }; to: { node?: string };
  label?: string; styleKey?: string;
  style?: { strokeStyle?: string };
}

/**
 * Whether two connectors may be drawn on one trunk (D10). A fan-out from one
 * source or a fan-in to one target may share its trunk (`isBus`) — but only
 * when the branches say the same thing. "Yes" and "No" out of one decision,
 * "pass" and "fail" into one notifier, are two meanings: on one track the
 * reader cannot tell which branch is which, so each keeps a trunk of its own.
 * The router's separation passes ask this, not `isBus`; the measure of what
 * is drawn (`routedMetrics`) still counts any fan as a bus, so the change is
 * in what the router does, not in what is counted.
 */
export function sharesTrunk(a: Meaning, b: Meaning): boolean {
  if (!isBus(a, b)) return false;
  return (a.label ?? '') === (b.label ?? '') && (a.styleKey ?? '') === (b.styleKey ?? '')
    && (a.style?.strokeStyle ?? '') === (b.style?.strokeStyle ?? '');
}

/** Fewest connectors an inferred (cluster-to-cluster) bus needs. */
export const BUS_MIN = 3;
/** Fewest connectors an explicitly named bus needs. */
const BUS_MIN_EXPLICIT = 2;
/** A trunk needs this much clear space between the two clusters to sit in. */
const MIN_GAP = 40;

export interface BusPlan {
  key: string;
  /** 'v' — a vertical trunk, i.e. the connectors flow left-to-right */
  axis: 'v' | 'h';
  /** x of a vertical trunk, y of a horizontal one */
  trunk: number;
  edgeIds: string[];
  routes: Record<string, Vec[]>;
}

const rectOf = (n: DNode): Rect => ({ x: n.x, y: n.y, w: n.w, h: n.h });
const span = (rs: Rect[], k: 'x' | 'y') => {
  const lo = Math.min(...rs.map((r) => r[k]));
  const hi = Math.max(...rs.map((r) => r[k] + (k === 'x' ? r.w : r.h)));
  return { lo, hi };
};

/** The bus a connector belongs to, or null. */
export function busKeyOf(e: DEdge, nodes: Record<string, DNode>): string | null {
  if (typeof e.bus === 'string' && e.bus) return `named:${e.bus}`;
  const a = e.from.node ? nodes[e.from.node] : undefined;
  const b = e.to.node ? nodes[e.to.node] : undefined;
  if (!a || !b || a === b) return null;
  if (!a.parent || !b.parent || a.parent === b.parent) return null;
  return `cluster:${a.parent}>${b.parent}`;
}

/**
 * Plan every bus in the document. `obstacles` is the full shape set; each
 * candidate route is verified against it minus that connector's own two
 * endpoints, and a bus whose *any* member cannot be drawn cleanly is dropped
 * whole — half a trunk is worse than none.
 */
export function planBuses(
  edges: DEdge[], nodes: Record<string, DNode>, obstacles: (Rect & { id?: string })[],
  /** every connector's route so far: a spur sent round a shape keeps off them (`spurAround`) */
  others: Record<string, Vec[]> = {},
): BusPlan[] {
  const groups = new Map<string, DEdge[]>();
  for (const e of [...edges].sort((p, q) => (p.id < q.id ? -1 : 1))) {
    const k = busKeyOf(e, nodes);
    // only a bus the author named: an inferred cluster-to-cluster trunk puts
    // several connectors on one track, which reads as an overlap (P2)
    if (!k || !k.startsWith('named:')) continue;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(e);
  }

  const out: BusPlan[] = [];
  for (const key of [...groups.keys()].sort()) {
    const list = groups.get(key)!;
    const min = key.startsWith('named:') ? BUS_MIN_EXPLICIT : BUS_MIN;
    if (list.length < min) continue;
    const plan = planOne(key, list, nodes, obstacles, others);
    if (plan) out.push(plan);
  }
  return out;
}

function planOne(
  key: string, list: DEdge[], nodes: Record<string, DNode>,
  obstacles: (Rect & { id?: string })[], others: Record<string, Vec[]>,
): BusPlan | null {
  const src = list.map((e) => rectOf(nodes[e.from.node!]));
  const dst = list.map((e) => rectOf(nodes[e.to.node!]));

  // Pick the trunk axis from whichever direction has a real gap between the
  // two clusters; a trunk inside the clusters would cut through the shapes.
  const sx = span(src, 'x'), dx = span(dst, 'x');
  const sy = span(src, 'y'), dy = span(dst, 'y');
  const gapX = dx.lo - sx.hi >= MIN_GAP ? { lo: sx.hi, hi: dx.lo, sign: 1 }
    : sx.lo - dx.hi >= MIN_GAP ? { lo: dx.hi, hi: sx.lo, sign: -1 } : null;
  const gapY = dy.lo - sy.hi >= MIN_GAP ? { lo: sy.hi, hi: dy.lo, sign: 1 }
    : sy.lo - dy.hi >= MIN_GAP ? { lo: dy.hi, hi: sy.lo, sign: -1 } : null;
  // Prefer the wider gap: the trunk has more room and the spurs stay short.
  const useV = gapX && (!gapY || gapX.hi - gapX.lo >= gapY.hi - gapY.lo);
  const gap = useV ? gapX : gapY;
  if (!gap) return null;
  const axis: 'v' | 'h' = useV ? 'v' : 'h';
  // the trunk in the middle of the gap, or near either end where something stands in the middle
  // (LAYOUT-LOOPS-1: x-microservices-td-2's Observability between Catalogue and its database);
  // the place where most members' spurs are clear, the middle first
  const near = Math.min(MIN_GAP / 2, (gap.hi - gap.lo) / 4);
  const places = [Math.round((gap.lo + gap.hi) / 2), Math.round(gap.sign > 0 ? gap.hi - near : gap.lo + near), Math.round(gap.sign > 0 ? gap.lo + near : gap.hi - near)];
  // ... and just outside the section the far ends stand in, when the near ends are not in it: a
  // trunk inside it would run through its title
  const k = axis === 'v' ? 'x' : 'y', kz = axis === 'v' ? 'w' : 'h';
  const farEnd = (e: DEdge): DNode => nodes[(gap.sign > 0 ? e.to.node : e.from.node)!] ?? nodes[e.to.node!];
  const nearEnd = (e: DEdge): DNode => nodes[(gap.sign > 0 ? e.from.node : e.to.node)!] ?? nodes[e.from.node!];
  const home = farEnd(list[0]).parent;
  const F = home ? nodes[home] : undefined;
  if (F && list.every((e) => farEnd(e).parent === home && nearEnd(e).parent !== home)) {
    const edge = gap.sign > 0 ? F[k] - near : F[k] + F[kz] + near;
    if (edge > gap.lo && edge < gap.hi) places.splice(1, 0, Math.round(edge));
  }
  // the sections' title bands are in a spur's way as shapes are (D2: a line through a section's name)
  const titles: Rect[] = Object.values(nodes).filter((n) => !n.hidden && n.kind === 'group')
    .map((n) => ({ x: n.x, y: n.y, w: Math.min(n.w, TITLE_PAD + TITLE_CHAR * (n.text ?? "").length), h: TITLE_BAND }));
  let best: { trunk: number; routes: Record<string, Vec[]> } | null = null;
  for (const trunk of places) {
    const routes: Record<string, Vec[]> = {};
    for (const e of list) {
      const a = nodes[e.from.node!], b = nodes[e.to.node!];
      // Spur off the face that looks at the trunk, at the shape's own midline —
      // every spur on a cluster therefore leaves at the same offset, which is
      // what makes the bundle read as one bus rather than a fan.
      // On the shape's own outline (a tile's picture, a diamond's vertex), as every other
      // connector ends: a spur stopped at the bounding box stood short of the shape (D3).
      const sideA = axis === 'v' ? (gap.sign > 0 ? 'e' : 'w') : (gap.sign > 0 ? 's' : 'n');
      const sideB = axis === 'v' ? (gap.sign > 0 ? 'w' : 'e') : (gap.sign > 0 ? 'n' : 's');
      // ... except a bottom face, which on a service tile is its caption: a spur from the picture
      // would strike the name, so it leaves from under the caption (the box's own bottom)
      const at = (n: DNode, side: 'n' | 's' | 'e' | 'w'): Vec => (side === 's' ? { x: n.x + n.w / 2, y: n.y + n.h } : anchorAt(n, side).p);
      const pa = at(a, sideA), qb = at(b, sideB);
      const p = axis === 'v' ? { x: pa.x, y: Math.round(a.y + a.h / 2) } : { x: Math.round(a.x + a.w / 2), y: pa.y };
      const q = axis === 'v' ? { x: qb.x, y: Math.round(b.y + b.h / 2) } : { x: Math.round(b.x + b.w / 2), y: qb.y };
      const pts: Vec[] = axis === 'v'
        ? [p, { x: trunk, y: p.y }, { x: trunk, y: q.y }, q]
        : [p, { x: p.x, y: trunk }, { x: q.x, y: trunk }, q];
      // collapse the middle pair when the spur is already on the trunk
      const clean = pts.filter((pt, i, arr) =>
        i === 0 || Math.abs(pt.x - arr[i - 1].x) > 0.5 || Math.abs(pt.y - arr[i - 1].y) > 0.5);
      const verify = [...obstacles.filter((o) => o.id !== e.from.node && o.id !== e.to.node), ...titles];
      // a member whose spur would cross a shape keeps its own route; the rest still share the trunk
      // (LAYOUT-LOOPS-1: one spur blocked dropped the whole bus — x-microservices-td-2's Catalogue DB)
      if (pathIsClear(clean, verify, 1)) routes[e.id] = clean;
      else {
        // ... or round what stands on its spur: out of the face, aside past the shape, on to the trunk
        const round = spurAround(p, q, trunk, axis, verify, Object.entries(others).filter(([id]) => !list.some((m) => m.id === id)).map(([, r]) => r));
        if (round) routes[e.id] = round;
      }
    }
    if (!best || Object.keys(routes).length > Object.keys(best.routes).length) best = { trunk, routes };
    if (Object.keys(routes).length === list.length) break;
  }
  const kept = list.filter((e) => best!.routes[e.id]);
  // half a trunk is worse than none: most of the bus, and at least its minimum, or nothing
  if (kept.length < Math.max(key.startsWith('named:') ? BUS_MIN_EXPLICIT : BUS_MIN, Math.ceil(list.length / 2 + 0.01))) return null;
  return { key, axis, trunk: best!.trunk, edgeIds: kept.map((e) => e.id), routes: best!.routes };
}

/** A section's title band, from its top (px: the layout's header height). */
const TITLE_BAND = 28;
/** A section title's width, roughly: its inset and a character's width (px; the title is set small). */
const TITLE_PAD = 24, TITLE_CHAR = 8;
/** How far a spur stays from a shape it goes round (px). */
const SPUR_CLEAR = 16;
/** How far aside a spur may go round what is in its way, and how many lanes it tries (ours). */
const SPUR_REACH = 320, SPUR_TRIES = 16;

/**
 * A member's spur round the shapes on its straight way to the trunk (LAYOUT-LOOPS-1): out of its
 * face, halfway to the first shape in the way, aside to just past that shape (the nearer side
 * first), along to the trunk, the trunk, and the far spur as before. Null when no such way is clear.
 */
function spurAround(p: Vec, q: Vec, trunk: number, axis: 'v' | 'h', obstacles: Rect[], others: Vec[][]): Vec[] | null {
  // worked with the trunk across y (axis 'h'); a vertical trunk is the same with x and y swapped
  const sw = (v: Vec): Vec => (axis === 'h' ? v : { x: v.y, y: v.x });
  const swr = (r: Rect): Rect => (axis === 'h' ? r : { x: r.y, y: r.x, w: r.h, h: r.w });
  const P = sw(p), Q = sw(q), rects = obstacles.map(swr);
  const dir = Math.sign(trunk - P.y) || 1;
  const lo = Math.min(P.y, trunk), hi = Math.max(P.y, trunk);
  const inWay = rects.filter((r) => r.x - SPUR_CLEAR < P.x && r.x + r.w + SPUR_CLEAR > P.x && r.y + r.h > lo && r.y < hi);
  if (!inWay.length) return null;
  const first = inWay.reduce((m, r) => (dir > 0 ? (r.y < m.y ? r : m) : (r.y + r.h > m.y + m.h ? r : m)));
  const face = dir > 0 ? first.y : first.y + first.h;
  // the jog halfway to the first shape in the way, or just out of the face when halfway is taken
  const levels = [Math.round((P.y + face) / 2), Math.round(P.y + dir * SPUR_CLEAR)].filter((s, i, a) => (s - P.y) * dir >= SPUR_CLEAR / 2 && a.indexOf(s) === i);
  // aside to just past any shape between the jog and the trunk (LAYOUT-LARGE-1: the first one's
  // sides were often blocked by the next — x-microservices-td-2's Observability under Catalogue),
  // or a lane further out where that one runs beside another connector; the nearest first
  const band = rects.filter((r) => r.y + r.h > lo && r.y < hi);
  const xs = new Set<number>();
  for (const r of band) for (const k of [0, 1]) {
    const edge = k ? r.x + r.w + SPUR_CLEAR : r.x - SPUR_CLEAR;
    xs.add(Math.round(edge));
    xs.add(Math.round(edge + (k ? 1 : -1) * SPUR_CLEAR));
  }
  const sides = [...xs].filter((x) => Math.abs(x - P.x) <= SPUR_REACH).sort((a, b) => Math.abs(a - P.x) - Math.abs(b - P.x) || a - b).slice(0, SPUR_TRIES);
  for (const s of levels) for (const xf of sides) {
    const pts = [P, { x: P.x, y: s }, { x: xf, y: s }, { x: xf, y: trunk }, { x: Q.x, y: trunk }, Q]
      .filter((pt, i, arr) => i === 0 || Math.abs(pt.x - arr[i - 1].x) > 0.5 || Math.abs(pt.y - arr[i - 1].y) > 0.5).map(sw);
    if (pathIsClear(pts, obstacles, 1) && !beside(pts, others)) return pts;
  }
  return null;
}

/** A route running along another within `SPUR_CLEAR` of it for more than that (a doubled line, D1). */
function beside(pts: Vec[], others: Vec[][]): boolean {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    for (const r of others) for (let j = 1; j < r.length; j++) {
      const c = r[j - 1], d = r[j];
      for (const [k, o] of [['x', 'y'], ['y', 'x']] as const) {
        if (Math.abs(a[k] - b[k]) > 0.5 || Math.abs(c[k] - d[k]) > 0.5 || Math.abs(a[k] - c[k]) >= SPUR_CLEAR) continue;
        const ov = Math.min(Math.max(a[o], b[o]), Math.max(c[o], d[o])) - Math.max(Math.min(a[o], b[o]), Math.min(c[o], d[o]));
        if (ov > SPUR_CLEAR) return true;
      }
    }
  }
  return false;
}

/**
 * Total ink of a route set, counting a stretch of trunk that several
 * connectors share exactly once. This is the number that says a bus is worth
 * drawing: N separate routes pay for N corridors, a bus pays for one.
 */
export function sharedInk(routes: Record<string, Vec[]>, quant = 1): number {
  // Runs are keyed by axis + constant coordinate, then their spans are merged,
  // so overlapping trunk is charged once.
  const lines = new Map<string, [number, number][]>();
  for (const id of Object.keys(routes).sort()) {
    const p = routes[id];
    for (let i = 0; i + 1 < p.length; i++) {
      const a = p[i], b = p[i + 1];
      const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
      if (dx < 0.5 && dy < 0.5) continue;
      const horiz = dx >= dy;
      const k = `${horiz ? 'h' : 'v'}|${Math.round((horiz ? a.y : a.x) / quant)}`;
      const lo = horiz ? Math.min(a.x, b.x) : Math.min(a.y, b.y);
      const hi = horiz ? Math.max(a.x, b.x) : Math.max(a.y, b.y);
      (lines.get(k) ?? lines.set(k, []).get(k)!).push([lo, hi]);
    }
  }
  let ink = 0;
  for (const spans of lines.values()) {
    spans.sort((a, b) => a[0] - b[0]);
    let curLo = spans[0][0], curHi = spans[0][1];
    for (let i = 1; i < spans.length; i++) {
      if (spans[i][0] <= curHi) curHi = Math.max(curHi, spans[i][1]);
      else { ink += curHi - curLo; curLo = spans[i][0]; curHi = spans[i][1]; }
    }
    ink += curHi - curLo;
  }
  return ink;
}
