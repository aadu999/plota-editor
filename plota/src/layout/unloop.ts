/**
 * Loop-backs re-faced (LAYOUT-LOOPS-1).
 *
 * A connector whose ends are soft — the router may slide them round the shape — sometimes leaves
 * one side, runs past its target and comes back into the target's far side (the review's D16b:
 * past both its ends along an axis and back): x-microservices-td-2's Shipping service ran 180 px
 * past its database and back. Each such connector, the farthest first, is tried with stated faces —
 * the ones that look at each other along the flow, across it, or one of each — and a try is kept
 * when the review's whole score drops and nothing strikes, crosses or hops more. At most
 * `UNLOOP_TRIES` routings a chart, up to `UNLOOP_SHAPES` shapes.
 */
import type { DEdge, Doc, PortSide, Vec } from '../engine/types.ts';
import { BACKTRACK } from './compiler/objective/penalty.ts';
import { ridesOutline, routeEdge } from '../engine/routing.ts';
import { pathIsClear } from '../engine/router.ts';

/** Most whole routings and reviews the pass may spend on a chart (ours). */
export const UNLOOP_TRIES = 8;
/** A drawing the review scores at least this badly may spend `UNLOOP_POOR_TRIES` (ours). */
export const UNLOOP_POOR = 8, UNLOOP_POOR_TRIES = 20;
/** The share of a chart's connectors the pass may route the whole drawing for (ours). */
export const UNLOOP_SHARE = 0.1;
/** On a drawing the review does not score poorly, only a loop past its end by this much is worth a routing (ours, px: a lane's sidestep round a shape is half of it). */
export const UNLOOP_FAR = 48;
/** Most shapes, sections not counted, a chart may have for the passes to look at it (ours: gen-arch-a's 60 cost 1.5x its time). */
export const UNLOOP_SHAPES = 50;

/** How far a route runs past both its ends along an axis (D16b's measure). */
export function overshoot(pts: Vec[] | undefined): number {
  if (!pts || pts.length < 3) return 0;
  const a = pts[0], b = pts[pts.length - 1];
  let o = 0;
  for (const k of ['x', 'y'] as const) {
    const lo = Math.min(a[k], b[k]), hi = Math.max(a[k], b[k]);
    let mn = Infinity, mx = -Infinity;
    for (const q of pts) { mn = Math.min(mn, q[k]); mx = Math.max(mx, q[k]); }
    o = Math.max(o, mx - hi, lo - mn);
  }
  return o;
}

interface Judged {
  routes: Record<string, Vec[]>;
  whole: number;
  struck: number;
  crossings: number;
  feasible: number;
}

export function unloopedDoc<D extends Doc>(doc: D, judge: (d: D) => Judged): D {
  if (shapesOf(doc) > UNLOOP_SHAPES) return doc;
  let cur = doc, jc = judge(doc);
  // a drawing the review scores poorly gets every pair of faces tried and the best kept; another,
  // only its far loops, the pairs a lone route screens, shortest first, the first the review prefers
  const poor = jc.whole >= UNLOOP_POOR;
  const shown = Object.values(doc.nodes).filter((n) => !n.hidden);
  const loops = Object.values(doc.edges)
    .filter((e) => !e.hidden && !(e.waypoints && e.waypoints.length) && e.from.node && e.to.node && e.from.node !== e.to.node
      && e.from.soft && e.to.soft && overshoot(jc.routes[e.id]) > (poor ? BACKTRACK : UNLOOP_FAR))
    .sort((a, b) => overshoot(jc.routes[b.id]) - overshoot(jc.routes[a.id]) || (a.id < b.id ? -1 : 1));
  // a whole routing per try, a few per chart: a tenth of its connectors (at least two)
  // more where the reader is served worst (as the portfolio's poor drawings: LAYOUT-LOOPS-1's swimlanes needed them)
  const budget = poor ? UNLOOP_POOR_TRIES : Math.min(UNLOOP_TRIES, Math.max(2, Math.ceil(UNLOOP_SHARE * Object.keys(doc.edges).length)));
  let tries = 0;
  for (const e0 of loops) {
    if (tries >= budget) break;
    const e = cur.edges[e0.id];
    if (overshoot(jc.routes[e.id]) <= BACKTRACK) continue;
    const A = cur.nodes[e.from.node!], B = cur.nodes[e.to.node!];
    if (!A || !B) continue;
    const ca = { x: A.x + A.w / 2, y: A.y + A.h / 2 }, cb = { x: B.x + B.w / 2, y: B.y + B.h / 2 };
    const vert = (p: Vec, q: Vec): PortSide => (q.y > p.y ? 's' : 'n'), horz = (p: Vec, q: Vec): PortSide => (q.x > p.x ? 'e' : 'w');
    // the faces that look at each other: along the larger offset, across it, or one of each
    const mainV = Math.abs(cb.y - ca.y) >= Math.abs(cb.x - ca.x);
    const m = mainV ? vert : horz, c = mainV ? horz : vert;
    const pairs: [PortSide, PortSide][] = [[m(ca, cb), m(cb, ca)], [c(ca, cb), m(cb, ca)], [m(ca, cb), c(cb, ca)], [c(ca, cb), c(cb, ca)]];
    // the cheap screen first (LAYOUT-LARGE-1): the connector routed alone between each pair of
    // faces; a pair whose lone route still runs past its end is not asked of the whole drawing,
    // and the rest are asked shortest first
    const screened: { next: DEdge; len: number }[] = [];
    for (const [f, t] of pairs) {
      // the faces it already asks for, on no bus, would route as it does
      if (f === e.from.port && t === e.to.port && !e.bus) continue;
      // a member of a named bus that runs past its end is not on its trunk (the router left it out): it leaves the bus
      const { bus: _bus, ...rest } = e;
      const next: DEdge = { ...rest, from: { ...e.from, port: f, soft: true }, to: { ...e.to, port: t, soft: true } };
      if (poor) { screened.push({ next, len: 0 }); continue; }
      const alone = routeEdge({ ...next, from: { ...next.from, soft: false }, to: { ...next.to, soft: false } }, cur.nodes, { avoid: true, obstacles: shown, soloPass: true }).points;
      if (overshoot(alone) > BACKTRACK || ridesOutline(alone, [cur.nodes[e.from.node!], cur.nodes[e.to.node!], ...shown.filter((n) => n.kind !== 'group' && n.id !== e.from.node && n.id !== e.to.node)])) continue;
      const len = lengthOf(alone);
      // nor one that would run longer than the loop it replaces, or cross more of the drawing's lines
      if (len > lengthOf(jc.routes[e.id] ?? []) || crossingsWith(alone, e.id, jc.routes) > crossingsWith(jc.routes[e.id] ?? [], e.id, jc.routes)) continue;
      screened.push({ next, len });
    }
    if (!poor) screened.sort((x, y) => x.len - y.len);
    let best: { d: D; j: Judged } | null = null;
    for (const { next } of screened) {
      if (tries >= budget) break;
      const d = { ...cur, edges: { ...cur.edges, [e.id]: next } };
      tries++;
      const j = judge(d);
      if (j.feasible <= jc.feasible && j.struck <= jc.struck + 1e-9 && j.crossings <= jc.crossings && j.whole < (best?.j ?? jc).whole - 1e-9
        && overshoot(j.routes[e.id]) <= BACKTRACK) { best = { d, j }; if (!poor) break; }
    }
    if (best) { cur = best.d; jc = best.j; }
  }
  return cur;
}

/** Most whole routings the crossing pass may spend on a poor drawing (ours). */
export const UNCROSS_TRIES = 16;
/** Least whole review score a drawing must have for its crossings to be re-faced (ours: from 4, the corpus paid 1.1x routing work for no gain under 8). */
export const UNCROSS_FAIR = 8;

/**
 * Crossings re-faced (LAYOUT-LARGE-1): on a drawing the review scores poorly, each connector that
 * crosses others, the most crossed first, is tried with other faces at either end — screened by the
 * connector routed alone (no loop past its end, fewer crossings with the drawing's lines than its
 * route has now) — and a try is kept when the drawing's crossings and hops drop, the review's whole
 * score drops and nothing strikes more. Deterministic: connectors by crossings then id, faces in a
 * fixed order.
 */
export function uncrossedDoc<D extends Doc>(doc: D, judge: (d: D) => Judged): D {
  if (shapesOf(doc) > UNLOOP_SHAPES) return doc;
  let cur = doc, jc = judge(doc);
  if (jc.whole < UNCROSS_FAIR || jc.crossings === 0) return doc;
  // a poor drawing may spend `UNCROSS_TRIES`; a fair one, a tenth of its connectors (at least two)
  const budget = jc.whole >= UNLOOP_POOR ? UNCROSS_TRIES : Math.min(UNCROSS_TRIES, Math.max(2, Math.ceil(UNLOOP_SHARE * Object.keys(doc.edges).length)));
  const shown = Object.values(doc.nodes).filter((n) => !n.hidden);
  const crossed = Object.values(doc.edges)
    .filter((e) => !e.hidden && !e.bus && !(e.waypoints && e.waypoints.length) && e.from.node && e.to.node && e.from.node !== e.to.node && e.from.soft && e.to.soft)
    .map((e) => ({ id: e.id, n: crossingsWith(jc.routes[e.id] ?? [], e.id, jc.routes) }))
    .filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || (a.id < b.id ? -1 : 1));
  const SIDES: PortSide[] = ['n', 'e', 's', 'w'];
  let tries = 0;
  for (const { id } of crossed) {
    if (tries >= budget) break;
    const e = cur.edges[id];
    const now = crossingsWith(jc.routes[id] ?? [], id, jc.routes);
    if (!now) continue;
    const screened: { next: DEdge; n: number; len: number }[] = [];
    for (const f of SIDES) for (const t of SIDES) {
      if (f === e.from.port && t === e.to.port) continue;
      const next: DEdge = { ...e, from: { ...e.from, port: f, soft: true }, to: { ...e.to, port: t, soft: true } };
      const alone = routeEdge({ ...next, from: { ...next.from, soft: false }, to: { ...next.to, soft: false } }, cur.nodes, { avoid: true, obstacles: shown, soloPass: true }).points;
      if (overshoot(alone) > BACKTRACK || ridesOutline(alone, [cur.nodes[e.from.node!], cur.nodes[e.to.node!], ...shown.filter((n) => n.kind !== 'group' && n.id !== e.from.node && n.id !== e.to.node)])) continue;
      const n = crossingsWith(alone, id, jc.routes);
      if (n >= now) continue;
      screened.push({ next, n, len: lengthOf(alone) });
    }
    screened.sort((a, b) => a.n - b.n || a.len - b.len);
    for (const { next } of screened.slice(0, 2)) {
      if (tries >= budget) break;
      const d = { ...cur, edges: { ...cur.edges, [id]: next } };
      tries++;
      const j = judge(d);
      if (j.feasible <= jc.feasible && j.struck <= jc.struck + 1e-9 && j.crossings < jc.crossings && j.whole < jc.whole - 1e-9) { cur = d; jc = j; break; }
    }
  }
  return cur;
}

/** Most shapes a chart may have for the local re-facing pass (ours: the corpus's largest is 75). */
export const BIG_SHAPES = 150;
/** Most connectors the local pass looks at, and most changes it applies before its one global judgement (ours). */
export const BIG_EDGES = 16, BIG_CHANGES = 8;

/**
 * Loop-backs and crossings re-faced on a chart too large for a whole routing per try
 * (LAYOUT-BIG-1: aircraft, the gen-arch charts, over `UNLOOP_SHAPES` shapes). Each connector that
 * runs past its end or crosses others, worst first, is tried on other pairs of faces with the
 * connector routed alone, and judged locally against the drawing's other routes as they stand:
 * no loop past its end, no ride along an outline, clear of every shape, fewer crossings (or as
 * few and no loop where it had one), not the long way round. The best of each is taken into the
 * working routes, so the next connector is judged against it. The changes are then judged once,
 * globally, by the review: kept together when the whole score and the crossings and hops drop and
 * nothing strikes more; else, when together they read better but failed another count, the single
 * best change alone, judged the same way; else nothing.
 * Deterministic: connectors by measure then id, faces in a fixed order.
 */
export function bigRefacedDoc<D extends Doc>(doc: D, judge: (d: D) => Judged): D {
  const shapes = shapesOf(doc);
  if (shapes <= UNLOOP_SHAPES || shapes > BIG_SHAPES) return doc;
  const jc = judge(doc);
  // as the crossing pass, on a drawing the review scores poorly (gen-arch-b and -c, under it, paid
  // a routing for changes it refused)
  if (jc.whole < UNCROSS_FAIR) return doc;
  const shown = Object.values(doc.nodes).filter((n) => !n.hidden);
  const solids = shown.filter((n) => n.kind !== 'group');
  const routes: Record<string, Vec[]> = { ...jc.routes };
  const work = Object.values(doc.edges)
    .filter((e) => !e.hidden && !e.bus && !(e.waypoints && e.waypoints.length) && e.from.node && e.to.node && e.from.node !== e.to.node
      && e.from.soft && e.to.soft && routes[e.id])
    .map((e) => ({ e, over: overshoot(routes[e.id]), n: crossingsWith(routes[e.id], e.id, routes) }))
    .filter((x) => x.over > BACKTRACK || x.n > 0)
    .sort((a, b) => b.n - a.n || b.over - a.over || (a.e.id < b.e.id ? -1 : 1))
    .slice(0, BIG_EDGES);
  const SIDES: PortSide[] = ['n', 'e', 's', 'w'];
  const changes: { id: string; next: DEdge; gain: number }[] = [];
  for (const { e } of work) {
    if (changes.length >= BIG_CHANGES) break;
    const now = routes[e.id];
    const nowN = crossingsWith(now, e.id, routes), nowOver = overshoot(now) > BACKTRACK, nowLen = lengthOf(now);
    const ends = [doc.nodes[e.from.node!], doc.nodes[e.to.node!]];
    const others = solids.filter((n) => n.id !== e.from.node && n.id !== e.to.node);
    // the sections it has no business in (D6): its own ends' sections and their ancestors excepted
    const home = new Set<string>();
    for (const id of [e.from.node!, e.to.node!]) { let c = doc.nodes[id]; while (c?.parent && doc.nodes[c.parent]) { home.add(c.parent); c = doc.nodes[c.parent]; } }
    const foreign = shown.filter((n) => n.kind === 'group' && !home.has(n.id));
    const nowBends = now.length - 2, nowForeign = foreignLength(now, foreign);
    let best: { next: DEdge; pts: Vec[]; n: number; len: number } | null = null;
    for (const f of SIDES) for (const t of SIDES) {
      if (f === e.from.port && t === e.to.port) continue;
      // one end at a time: the other keeps the face the router gave it
      if (f !== e.from.port && t !== e.to.port) continue;
      const next: DEdge = { ...e, from: { ...e.from, port: f, soft: true }, to: { ...e.to, port: t, soft: true } };
      const pts = routeEdge({ ...next, from: { ...next.from, soft: false }, to: { ...next.to, soft: false } }, doc.nodes, { avoid: true, obstacles: shown, soloPass: true }).points;
      if (overshoot(pts) > BACKTRACK || ridesOutline(pts, [ends[0], ends[1], ...others]) || !pathIsClear(pts, others, 1)) continue;
      const len = lengthOf(pts);
      if (len > 1.5 * nowLen + 120 || pts.length - 2 > nowBends + 1 || foreignLength(pts, foreign) > nowForeign + 4) continue;
      const n = crossingsWith(pts, e.id, routes);
      if (!(n < nowN || (n === nowN && nowOver))) continue;
      if (!best || n < best.n || (n === best.n && len < best.len)) best = { next, pts, n, len };
    }
    if (!best) continue;
    changes.push({ id: e.id, next: best.next, gain: nowN - best.n + (nowOver ? 1 : 0) });
    routes[e.id] = best.pts;
  }
  if (!changes.length) return doc;
  const holds = (j: Judged): boolean => j.feasible <= jc.feasible && j.struck <= jc.struck + 1e-9 && j.crossings <= jc.crossings && j.whole < jc.whole - 1e-9;
  const all = { ...doc, edges: { ...doc.edges } };
  for (const c of changes) all.edges[c.id] = c.next;
  const ja = judge(all);
  if (holds(ja)) return all;
  // the single best change alone, only when the changes together read better and failed on another count
  if (changes.length < 2 || ja.whole >= jc.whole) return doc;
  const top = changes.slice().sort((a, b) => b.gain - a.gain || (a.id < b.id ? -1 : 1))[0];
  const one = { ...doc, edges: { ...doc.edges, [top.id]: top.next } };
  return holds(judge(one)) ? one : doc;
}

const lengthOf = (pts: Vec[]): number => {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.abs(pts[i].x - pts[i - 1].x) + Math.abs(pts[i].y - pts[i - 1].y);
  return len;
};

/** Proper crossings of a route with every other connector's (orthogonal runs crossing at an interior point). */
function crossingsWith(pts: Vec[], self: string, routes: Record<string, Vec[]>): number {
  let n = 0;
  for (const [id, r] of Object.entries(routes)) {
    if (id === self) continue;
    for (let i = 1; i < pts.length; i++) for (let j = 1; j < r.length; j++) {
      const a = pts[i - 1], b = pts[i], c = r[j - 1], d = r[j];
      const h1 = Math.abs(a.y - b.y) < 0.5, h2 = Math.abs(c.y - d.y) < 0.5;
      if (h1 === h2) continue;
      const [h, v] = h1 ? [[a, b], [c, d]] : [[c, d], [a, b]];
      const y = h[0].y, x = v[0].x;
      if (x > Math.min(h[0].x, h[1].x) + 0.5 && x < Math.max(h[0].x, h[1].x) - 0.5 && y > Math.min(v[0].y, v[1].y) + 0.5 && y < Math.max(v[0].y, v[1].y) - 0.5) n++;
    }
  }
  return n;
}

/** The shapes a chart draws, its sections not counted (a 48-service chart in 14 sections is a 48-shape chart). */
const shapesOf = (d: Doc): number => Object.values(d.nodes).filter((n) => !n.hidden && n.kind !== 'group').length;

/** Length of a route inside the given frames (a connector through a section it does not belong to, D6). */
function foreignLength(pts: Vec[], frames: { x: number; y: number; w: number; h: number }[]): number {
  let L = 0;
  for (const f of frames) for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    const x0 = Math.max(Math.min(a.x, b.x), f.x + 2), x1 = Math.min(Math.max(a.x, b.x), f.x + f.w - 2);
    const y0 = Math.max(Math.min(a.y, b.y), f.y + 2), y1 = Math.min(Math.max(a.y, b.y), f.y + f.h - 2);
    if (x1 >= x0 && y1 >= y0) L += (x1 - x0) + (y1 - y0);
  }
  return L;
}
