/**
 * Diagnostic optimisation (A0 PR 8.8): the objective's measures read back as
 * a list of *troubles* — what is wrong with the drawing, where, how badly,
 * and which move families can act on it — and move generation restricted to
 * the regions of the worst ones.
 *
 *   worst defect → its responsible shapes and connectors → the families that
 *   can move them → candidates from that region only → incremental
 *   evaluation (as every move)
 *
 * A trouble is read off the solve state's own indices (crossings and hops
 * from the crossing index, shared tracks from the overlap index, chips from
 * the label state, the page from the page state) and the structure (ranks,
 * the spine, returns, decisions), so the list is exactly what the search's
 * objective sees, with the review's weights as severities (normalised as the
 * review normalises connector terms: × 10 / max(E, 6)). Two kinds are the
 * compiler's own readings, not review terms, and are weighted light:
 * `longEdge` (a forward connector over more than one rank) and
 * `branchDistance` (a decision's outcome beyond its nearest place, PR 6.2).
 * The order is a proxy (P9): it chooses what to try, never what is kept.
 *
 * The list is also the raw material of a future "why this layout"
 * explanation (A0 Phase 9.4): every trouble names its shapes and connectors.
 * Min-conflicts repair (Minton, Johnston, Philips, Laird 1992) — attack the
 * variables in conflict — is the scheme; the trouble kinds, severities and
 * family table are ours.
 */
import { DEFAULT_SPACING } from '../../types.ts';
import type { EdgeIx, MoveKind, NodeIx, SolveState } from '../state/types.ts';
import { structureOfGraph } from './generators.ts';
import { aspectTerm } from './objective.ts';
import { centres } from './primitives.ts';
import type { Move } from './types.ts';

export type TroubleType =
  | 'crossing' | 'hop' | 'longEdge' | 'sharedCorridor' | 'badAspect' | 'branchDistance'
  | 'spineBend' | 'returnTransit' | 'labelCollision' | 'whitespace';

export interface Trouble {
  type: TroubleType;
  /** review points (the review's weight × 10 / max(E, 6); page terms as the review scores them) */
  severity: number;
  responsibleNodes: NodeIx[];
  responsibleEdges: EdgeIx[];
  /** the families that can act on it, the likeliest first */
  suggestedMoveFamilies: MoveKind[];
}

/** Which families act on which trouble (ours: what each family moves, A0 §10). */
export const FAMILIES_FOR: Readonly<Record<TroubleType, readonly MoveKind[]>> = {
  crossing: ['swapBlocks', 'moveSection', 'moveRegion', 'moveBranch', 'changeRank', 'moveHub', 'straightenSpine', 'createReturnLane'],
  hop: ['swapBlocks', 'moveHub', 'moveRegion', 'moveBranch', 'straightenSpine'],
  sharedCorridor: ['createReturnLane', 'moveRegion', 'swapBlocks', 'straightenSpine', 'moveBranch', 'moveSection'],
  longEdge: ['changeRank', 'moveRegion', 'moveBranch', 'moveSection'],
  returnTransit: ['createReturnLane', 'moveSection', 'swapBlocks'],
  spineBend: ['straightenSpine', 'chooseSpine', 'moveRegion', 'moveBranch'],
  branchDistance: ['moveBranch', 'orientDecision', 'moveRegion'],
  labelCollision: ['moveRegion', 'swapBlocks', 'moveBranch', 'straightenSpine'],
  badAspect: ['foldSpine', 'moveSection', 'mergeRank', 'splitRank'],
  whitespace: ['moveSection', 'foldSpine'],
};

/** Order of kinds for ties (the review's tiers: struck, tracing, tidy, page; ours within a tier). */
const KIND_ORDER: readonly TroubleType[] = ['labelCollision', 'sharedCorridor', 'crossing', 'hop', 'returnTransit', 'longEdge', 'spineBend', 'branchDistance', 'badAspect', 'whitespace'];

const overlaps = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** The troubles of the state as it stands, worst first (deterministic: ties by kind, then first connector, then first shape). */
export function troublesOf(s: SolveState): Trouble[] {
  const g = s.graph, E = g.edges.length, norm = 10 / Math.max(E, 6), r2 = (v: number): number => Math.round(v * 1000) / 1000;
  const ends = (e: EdgeIx): NodeIx[] => [g.nodeIndex.get(g.edges[e].from)!, g.nodeIndex.get(g.edges[e].to)!];
  const out: Trouble[] = [];
  const add = (type: TroubleType, severity: number, edges: EdgeIx[], nodes?: NodeIx[]): void => {
    if (!(severity > 0)) return;
    const ns = nodes ?? [...new Set(edges.flatMap(ends))];
    out.push({ type, severity: r2(severity), responsibleNodes: [...new Set(ns)].sort((a, b) => a - b), responsibleEdges: [...new Set(edges)].sort((a, b) => a - b), suggestedMoveFamilies: [...FAMILIES_FOR[type]] });
  };
  // crossings and hops: one trouble per crossing pair
  for (const p of s.routing.crossings.pairs()) {
    const a = g.edgeIndex.get(p.a), b = g.edgeIndex.get(p.b);
    if (a === undefined || b === undefined) continue;
    add(p.adjacent ? 'hop' : 'crossing', 4 * norm, [a, b]);
  }
  // shared tracks and doubled lines: one per pair
  for (const e of g.edges) for (const id of s.routing.overlaps.sharedWith(e.id)) {
    const o = g.edgeIndex.get(id);
    if (o !== undefined && e.index < o) add('sharedCorridor', 5 * norm, [e.index, o]);
  }
  const { spine, roles } = structureOfGraph(s);
  const returns = new Set(roles.returns);
  // returns that cross: the return should go up the side (P4)
  for (const id of roles.returns) {
    const e = g.edgeIndex.get(id)!;
    const n = s.routing.crossings.crossingsOf(id);
    if (n) add('returnTransit', 4 * n * norm, [e]);
  }
  // long forward edges (ours, light): a forward connector over more than one rank
  const rank = s.structure.rank;
  for (const e of g.edges) {
    if (e.selfLoop || returns.has(e.id)) continue;
    const [u, v] = ends(e.index);
    if (rank[u] < 0 || rank[v] < 0) continue;
    const span = rank[v] - rank[u];
    if (span > 1) add('longEdge', 0.5 * (span - 1) * norm, [e.index]);
  }
  // a bend on the main path (the spine term's weight, PR 6.2)
  for (let i = 1; i < spine.nodes.length; i++) {
    const a = g.nodeIndex.get(spine.nodes[i - 1])!, b = g.nodeIndex.get(spine.nodes[i])!;
    if (Math.abs(centres(s, a).across - centres(s, b).across) > 0.5) add('spineBend', 0.25 * norm, [g.edgeIndex.get(spine.edges[i - 1])!]);
  }
  // a decision's outcome beyond the nearest place beside or below it (ours, light: the branch count of PR 6.2)
  const gap = DEFAULT_SPACING.rankGap;
  for (const dg of s.analysis.decisions) {
    const d = g.nodeIndex.get(dg.decision)!;
    if (g.nodes[d].container) continue;
    const dc = centres(s, d);
    for (const b of dg.branches) {
      const t = g.nodeIndex.get(b.to)!;
      if (t === d || g.nodes[t].container) continue;
      const tc = centres(s, t);
      const far = Math.min(Math.abs(tc.along - dc.along), Math.abs(tc.across - dc.across)) / (gap + 60);
      if (far > 1) add('branchDistance', 0.25 * (far - 1) * norm, [g.edgeIndex.get(b.edge)!]);
    }
  }
  // label chips on a shape that is not one of their connector's ends
  const p = s.placement;
  for (const [e, c] of s.labels.chips) {
    const [u, v] = ends(e);
    for (const n of g.nodes) {
      if (n.container || n.index === u || n.index === v) continue;
      if (overlaps(c, { x: p.x[n.index], y: p.y[n.index], w: p.w[n.index], h: p.h[n.index] })) add('labelCollision', 5 * norm, [e], [u, v, n.index]);
    }
  }
  // the page: aspect out of the band; the drawing filling too little of its sheet
  const leaves = g.nodes.filter((v) => !v.container).map((v) => v.index);
  add('badAspect', aspectTerm(s.page.aspect), [], leaves);
  const sheet = s.page.sheet.w * s.page.sheet.h, box = s.page.box.w * s.page.box.h;
  if (sheet > 0) add('whitespace', Math.min(1.4, Math.max(0, (0.7 - box / sheet) * 2)), [], leaves);
  const firstOf = (xs: number[]): number => (xs.length ? xs[0] : -1);
  return out.sort((a, b) => b.severity - a.severity || KIND_ORDER.indexOf(a.type) - KIND_ORDER.indexOf(b.type)
    || firstOf(a.responsibleEdges) - firstOf(b.responsibleEdges) || firstOf(a.responsibleNodes) - firstOf(b.responsibleNodes));
}

/** How many of the worst troubles the diagnostic search attacks per round (ours, measured: A0 §10, PR 8.8). */
export const DIAGNOSE_TOP = 6;

/**
 * The diagnostic filter: a move is generated only when its family is
 * suggested by one of the `top` worst troubles and it moves a shape of that
 * trouble's region — its responsible shapes and their neighbours (a
 * section moves with everything inside it; a page trouble's region is the
 * whole drawing). Recomputed by the search after every kept move.
 */
export function diagnosticFilter(s: SolveState, top = DIAGNOSE_TOP): (m: Move) => boolean {
  const g = s.graph, worst = troublesOf(s).slice(0, top);
  const byFamily = new Map<MoveKind, Set<NodeIx>>();
  for (const t of worst) {
    const region = new Set<NodeIx>(t.responsibleNodes);
    const ids = new Set(t.responsibleNodes.map((v) => g.nodes[v].id));
    for (const e of g.edges) if (ids.has(e.from) || ids.has(e.to)) { region.add(g.nodeIndex.get(e.from)!); region.add(g.nodeIndex.get(e.to)!); }
    // the containers of the region: a section move carries them
    for (const v of [...region]) for (let c = g.nodes[v].parent; c; c = g.nodes[g.nodeIndex.get(c)!].parent) region.add(g.nodeIndex.get(c)!);
    for (const k of t.suggestedMoveFamilies) {
      const set = byFamily.get(k) ?? byFamily.set(k, new Set()).get(k)!;
      for (const v of region) set.add(v);
    }
  }
  return (m) => {
    const region = byFamily.get(m.kind);
    return !!region && m.scope.nodes.some((v) => region.has(v));
  };
}
