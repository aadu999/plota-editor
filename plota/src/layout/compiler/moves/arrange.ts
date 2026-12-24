/**
 * Sections closed up along the flow on the finished drawing (LAYOUT-LOOPS-1).
 *
 * The layered build gives each section a rank, so a section with room above it — the rows before
 * it are narrower there — still waits for the rank it was given, and every connector into the
 * sections after it runs the extra distance (x-microservices-td-2: Billing 220 px below the room
 * Shipping leaves it). Each top-level block (a section with what it holds, or a loose shape) is
 * moved back along the flow as far as the blocks before it across the same span, and the blocks
 * feeding it, allow, at the drawing's own smallest gap between such blocks; a feeder beside it
 * keeps its lead. Nothing moves across the flow, nothing leaves its section, the order along the
 * flow of overlapping blocks is kept.
 *
 * Routed and reviewed whole, and kept only when the review's whole score (its review-only terms
 * with it: D16c reads the shorter connectors) improves by `ARRANGE_MARGIN` and the finishing guards
 * hold (no more crossings or hops, bends within the allowance, nothing infeasible, no near-miss
 * added). Evaluated beside it and not kept (LAYOUT-ARRANGE-1, PROGRESS): stores docked beside their
 * consumers' section and sink sections moved to free places, both read worse by the review and by
 * eye on ecommerce and x-microservices-td-2.
 */
import type { DNode, DEdge, Doc, ID, PortSide } from '../../../engine/types.ts';
import { bestSideOf } from '../../../engine/anchors.ts';
import { LONG_CAP, LONG_SLACK, LONG_WEIGHT, reviewOnlyPoints } from '../objective/penalty.ts';
import { evaluateDoc } from '../objective/evaluate.ts';
import { evaluateOnce, seedEvaluation } from '../objective/once.ts';
import { fitted, holds, missesOf } from './optimize.ts';

/** Fewest top-level sections a chart needs for its sections to be closed up (ours). */
export const ARRANGE_SECTIONS = 4;
/** Most shapes a chart may have for it (ours: the candidate is one routing and review, asked only when the travel read off the shapes drops — LAYOUT-BIG-1 took it from 70 to the big charts). */
export const ARRANGE_SHAPES = 150;
/** Least a block must move along the flow for the candidate to be worth a review (ours, px). */
export const ARRANGE_MIN_MOVE = 24;
/** What the candidate must take off the review's whole score to be kept (ours: a near tie is not a reason to move a section). */
export const ARRANGE_MARGIN = 0.05;

type K = 'x' | 'y';
const sz = (k: K): 'w' | 'h' => (k === 'x' ? 'w' : 'h');

interface Block { id: ID; members: ID[]; lo: number; hi: number; clo: number; chi: number }

/** What the last call tried (tools, tests). */
export let lastArrange: { score: number | null; was: number | null; kept: boolean } = { score: null, was: null, kept: false };

export function arrangeSections(doc: Doc, dir: string | undefined): Doc {
  lastArrange = { score: null, was: null, kept: false };
  // what closing up buys is shorter travel (D16c): a drawing whose connected shapes stand no
  // farther apart than the review allows gains nothing it would pay a routing to learn
  const d = compactedDoc(doc, dir, (placed) => longPoints(doc) - longPoints(placed) < ARRANGE_MARGIN);
  if (!d) return doc;
  const ev0 = evaluateOnce(doc, dir);
  const ev = evaluateDoc(d, { dir });
  const whole = (e: ReturnType<typeof evaluateDoc>): number => e.penalty.score + reviewOnlyPoints(e.measures.review);
  const feasible = (e: ReturnType<typeof evaluateDoc>): number => (Object.values(e.penalty.feasibility) as number[]).reduce((t, x) => t + x, 0);
  const ok = feasible(ev) <= feasible(ev0) && whole(ev) < whole(ev0) - ARRANGE_MARGIN
    && ev.penalty.bands.struck <= ev0.penalty.bands.struck + 1e-9
    && holds(ev.measures, ev0.measures, ev0.measures.connectors) && missesOf(d) <= missesOf(doc);
  lastArrange = { score: Math.round(whole(ev) * 100) / 100, was: Math.round(whole(ev0) * 100) / 100, kept: ok };
  if (!ok) return doc;
  seedEvaluation(d, dir, ev);
  return d;
}

/** The drawing with its sections closed up along the flow, on a page that holds it, its moved connectors re-faced; null when nothing would move. */
export function compactedDoc(doc: Doc, dir: string | undefined, skip?: (placed: Doc) => boolean): Doc | null {
  // forward flows only (a Mermaid word or the review's letter)
  const down = dir === 'TD' || dir === 'TB' || dir === 'D', right = dir === 'LR' || dir === 'R';
  if (!down && !right) return null;
  const A: K = right ? 'x' : 'y', C: K = A === 'x' ? 'y' : 'x';
  const nodes = Object.values(doc.nodes).filter((n) => !n.hidden);
  if (nodes.filter((n) => n.kind !== 'group').length > ARRANGE_SHAPES) return null;
  const tops = nodes.filter((n) => !n.parent || !doc.nodes[n.parent]);
  if (tops.filter((n) => n.kind === 'group').length < ARRANGE_SECTIONS) return null;
  const edges = Object.values(doc.edges).filter((e) => !e.hidden && e.from.node && e.to.node && doc.nodes[e.from.node] && doc.nodes[e.to.node]);
  if (edges.some((e) => e.waypoints?.length)) return null;
  const topOf = (id: ID): ID => { let n = doc.nodes[id]; while (n.parent && doc.nodes[n.parent]) n = doc.nodes[n.parent]; return n.id; };
  const membersOf = new Map<ID, ID[]>(tops.map((t) => [t.id, []]));
  for (const n of nodes) membersOf.get(topOf(n.id))?.push(n.id);
  const d = compact(doc, A, C, tops.map((t) => t.id), membersOf, edges, topOf);
  if (!d) return null;
  // the page is fitted only for a placement worth a routing: fitting it routes the whole drawing
  // (LAYOUT-BIG-1: 300 ms of aircraft's build, for a placement the caller then dropped)
  if (skip && skip(d)) return null;
  return fitted(reported(d, doc, edges, A), doc);
}

/** D16c's points of a placement, read off the shapes alone (`review.ts`: centre to centre, in median shapes). */
function longPoints(d: Doc): number {
  const FRAMES = new Set(['group', 'lane', 'plane', 'fragment', 'lifeline', 'text']);
  const solids = Object.values(d.nodes).filter((n) => !n.hidden && !FRAMES.has(n.kind));
  const sz = solids.map((n) => n.w + n.h).sort((a, b) => a - b);
  const es = Object.values(d.edges).filter((e) => !e.hidden && e.from.node && e.to.node && d.nodes[e.from.node] && d.nodes[e.to.node]);
  if (!es.length || !sz.length || !(sz[sz.length >> 1] > 0)) return 0;
  let len = 0;
  for (const e of es) {
    const a = d.nodes[e.from.node!], b = d.nodes[e.to.node!];
    len += Math.abs(b.x + b.w / 2 - a.x - a.w / 2) + Math.abs(b.y + b.h / 2 - a.y - a.h / 2);
  }
  const r = len / es.length / sz[sz.length >> 1];
  return Math.min(LONG_CAP, Math.max(0, LONG_WEIGHT * (r - LONG_SLACK)));
}

/** The blocks of `d` (top-level sections with what they hold, loose shapes) on the two axes. */
function blocksOf(d: Doc, A: K, C: K, tops: ID[], membersOf: Map<ID, ID[]>): Block[] {
  return tops.map((id) => {
    const n = d.nodes[id];
    return { id, members: membersOf.get(id) ?? [id], lo: n[A], hi: n[A] + n[sz(A)], clo: n[C], chi: n[C] + n[sz(C)] };
  });
}

function translate(d: Doc, members: ID[], k: K, by: number): void {
  if (!by) return;
  for (const id of members) d.nodes[id] = { ...d.nodes[id], [k]: d.nodes[id][k] + by };
}

/**
 * Every block moved back along the flow as far as the blocks before it across the same span and
 * the blocks feeding it allow, at the drawing's own smallest gap between such blocks. Null when
 * nothing moves by `ARRANGE_MIN_MOVE` or more.
 */
function compact(d0: Doc, A: K, C: K, tops: ID[], membersOf: Map<ID, ID[]>, edges: DEdge[], topOf: (id: ID) => ID): Doc | null {
  const bl = blocksOf(d0, A, C, tops, membersOf).sort((a, b) => a.lo - b.lo || a.clo - b.clo || (a.id < b.id ? -1 : 1));
  const over = (a: Block, b: Block): boolean => a.clo < b.chi && a.chi > b.clo;
  // the drawing's own gap between a block and the next one across the same span
  let gap = Infinity;
  for (const a of bl) for (const b of bl) if (a !== b && over(a, b) && b.lo >= a.hi) gap = Math.min(gap, b.lo - a.hi);
  if (!isFinite(gap)) return null;
  gap = Math.max(40, Math.min(120, gap));
  const feeds = new Map<ID, Set<ID>>();
  for (const e of edges) {
    const u = topOf(e.from.node!), v = topOf(e.to.node!);
    if (u === v) continue;
    if (!feeds.has(v)) feeds.set(v, new Set());
    feeds.get(v)!.add(u);
  }
  const start = Math.min(...bl.map((b) => b.lo));
  const at = new Map(bl.map((b) => [b.id, b]));
  // the least placement meeting every constraint (longest paths: from the start, raised until stable)
  const newLo = new Map<ID, number>(bl.map((b) => [b.id, start]));
  for (let pass = 0; pass <= bl.length; pass++) {
    let changed = false;
    for (const b of bl) {
      let req = start;
      for (const a of bl) {
        if (a === b) continue;
        const aLo = newLo.get(a.id)!, aHi = aLo + (a.hi - a.lo);
        const feeder = feeds.get(b.id)?.has(a.id);
        // a block before it across the same span; a feeder that stood before it
        if ((over(a, b) && a.lo <= b.lo) || (feeder && a.hi <= b.lo)) req = Math.max(req, aHi + gap);
        // a feeder beside it keeps its lead
        else if (feeder) req = Math.max(req, aLo + (b.lo - a.lo));
      }
      const lo = Math.min(b.lo, req);
      if (lo !== newLo.get(b.id)) { newLo.set(b.id, lo); changed = true; }
    }
    if (!changed) break;
  }
  if (!bl.some((b) => b.lo - newLo.get(b.id)! >= ARRANGE_MIN_MOVE)) return null;
  const d: Doc = { ...d0, nodes: { ...d0.nodes } };
  for (const [id, lo] of newLo) translate(d, at.get(id)!.members, A, lo - at.get(id)!.lo);
  return d;
}

/**
 * Connectors between shapes whose places changed relative to each other keep a face that still
 * faces the other end; one that no longer does leaves from the face that does, the flow's own
 * (out of the end along the flow, into the start) where the other end lies past it.
 */
function reported(d: Doc, was: Doc, edges: DEdge[], A: K): Doc {
  const out: Doc = { ...d, edges: { ...d.edges } };
  const faces = (n: DNode, side: string | undefined, p: { x: number; y: number }): boolean =>
    side === 's' ? p.y > n.y + n.h : side === 'n' ? p.y < n.y : side === 'e' ? p.x > n.x + n.w : side === 'w' ? p.x < n.x : false;
  const pick = (n: DNode, p: { x: number; y: number }): PortSide => {
    if (A === 'y' && p.y > n.y + n.h) return 's';
    if (A === 'y' && p.y < n.y) return 'n';
    if (A === 'x' && p.x > n.x + n.w) return 'e';
    if (A === 'x' && p.x < n.x) return 'w';
    return bestSideOf(n, p);
  };
  for (const e of edges) {
    const a = d.nodes[e.from.node!], b = d.nodes[e.to.node!], a0 = was.nodes[e.from.node!], b0 = was.nodes[e.to.node!];
    if (a.x - a0.x === b.x - b0.x && a.y - a0.y === b.y - b0.y) continue;
    const ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 }, cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    const fa = faces(a, e.from.port, cb) ? e.from.port! : pick(a, cb), fb = faces(b, e.to.port, ca) ? e.to.port! : pick(b, ca);
    if (fa === e.from.port && fb === e.to.port) continue;
    out.edges[e.id] = { ...e, from: { ...e.from, port: fa }, to: { ...e.to, port: fb } };
  }
  return out;
}
