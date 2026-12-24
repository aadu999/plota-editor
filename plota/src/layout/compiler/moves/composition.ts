/**
 * Composition terms (A0 PR 6.2): what a skilled drawer composes for — read
 * off the solve state, from the graph's structure (`ir/spine.ts`,
 * `ir/roles.ts`, the decisions and chains of `ir/analyze.ts`) — each a count
 * the search may weigh beside the review's terms:
 *
 *  - `spine` — spine connectors whose ends are not on one axis across the
 *    flow (a bend on the main path; HOLA's "main path straight", P5);
 *  - `branch` — branch locality: for each decision's branch, how far its
 *    target sits beyond the nearest place it could (beside or below the
 *    decision), in rank gaps (Gestalt proximity, P7);
 *  - `returns` — return locality: crossings on the return edges (a return in
 *    its own corridor crosses nothing; P4 "up the side");
 *  - `hub` — hub centrality: each hub's distance across the flow from its
 *    neighbours' centroid, in node gaps (fan centring, Brandes & Köpf 2001);
 *  - `flow` — flow continuity: chain steps A → B → C drawn with B not between
 *    A and C along the flow (A → C ↓ B; Ware et al. 2002 continuity).
 *
 * A term enters the objective only with a weight, in review points per
 * instance, normalised as the review normalises connector terms (× 10 /
 * max(E, 6)). The weights are ours and set by measurement (A0 §10, PR 6.2):
 * a term is weighted only where it makes the review better.
 *
 * Computed from scratch on every call (O(V + E)): incremental and full are
 * the same function, so the identity of A0 §3.5 holds trivially for them.
 */
import { DEFAULT_SPACING } from '../../types.ts';
import type { NodeIx, SolveState } from '../state/types.ts';
import { centres } from './primitives.ts';
import { structureOfGraph } from './generators.ts';
import type { ExtraTerms } from './objective.ts';

export interface CompositionWeights { spine?: number; branch?: number; returns?: number; hub?: number; flow?: number }
export interface CompositionCounts { spine: number; branch: number; returns: number; hub: number; flow: number }

const sizeAcross = (s: SolveState, v: NodeIx): number => (s.graph.direction === 'down' || s.graph.direction === 'up' ? s.placement.w[v] : s.placement.h[v]);
const sizeAlong = (s: SolveState, v: NodeIx): number => (s.graph.direction === 'down' || s.graph.direction === 'up' ? s.placement.h[v] : s.placement.w[v]);

/** The five counts of the state as it stands (only those `want` names, the rest 0). */
export function compositionCounts(s: SolveState, want: Partial<Record<keyof CompositionCounts, boolean>> = { spine: true, branch: true, returns: true, hub: true, flow: true }): CompositionCounts {
  const g = s.graph, ix = (id: string): NodeIx => g.nodeIndex.get(id)!;
  const { spine, roles } = structureOfGraph(s);
  let spineN = 0;
  for (let i = 1; want.spine && i < spine.nodes.length; i++) {
    const a = ix(spine.nodes[i - 1]), b = ix(spine.nodes[i]);
    if (Math.abs(centres(s, a).across - centres(s, b).across) > 0.5) spineN++;
  }
  let branch = 0;
  const gap = DEFAULT_SPACING.rankGap, side = DEFAULT_SPACING.nodeGap;
  for (const dg of want.branch ? s.analysis.decisions : []) {
    const d = ix(dg.decision);
    if (g.nodes[d].container) continue;
    const dc = centres(s, d);
    for (const b of dg.branches) {
      const t = ix(b.to);
      if (t === d || g.nodes[t].container) continue;
      const tc = centres(s, t);
      const da = Math.abs(tc.along - dc.along), dx = Math.abs(tc.across - dc.across);
      // the nearest places: below (along by a rank gap, on the axis) or beside (on the rank, a node gap off)
      const below = sizeAlong(s, d) / 2 + gap + sizeAlong(s, t) / 2, beside = sizeAcross(s, d) / 2 + side + sizeAcross(s, t) / 2;
      const extra = Math.min(Math.max(0, da - below) + dx, Math.max(0, dx - beside) + da);
      branch += extra / (gap + sizeAlong(s, t));
    }
  }
  let returns = 0;
  for (const id of want.returns ? roles.returns : []) returns += s.routing.crossings.crossingsOf(id);
  let hub = 0;
  for (const hid of want.hub ? roles.hubs : []) {
    const h = ix(hid);
    const nb = new Set<NodeIx>();
    for (const e of g.edges) if (!e.selfLoop) { if (e.from === hid) nb.add(ix(e.to)); else if (e.to === hid) nb.add(ix(e.from)); }
    const ps = [...nb].filter((v) => !g.nodes[v].container);
    if (ps.length < 2) continue;
    const mean = ps.reduce((a, v) => a + centres(s, v).across, 0) / ps.length;
    hub += Math.abs(centres(s, h).across - mean) / side;
  }
  let flow = 0;
  for (const ch of want.flow ? s.analysis.chains : []) {
    const seq = [ch.entry, ...ch.nodes, ch.exit].filter((x): x is string => !!x).map(ix);
    for (let i = 1; i + 1 < seq.length; i++) {
      const a = centres(s, seq[i - 1]).along, b = centres(s, seq[i]).along, c = centres(s, seq[i + 1]).along;
      if ((b - a) * (c - b) < 0) flow++;
    }
  }
  return { spine: spineN, branch: Math.round(branch * 100) / 100, returns, hub: Math.round(hub * 100) / 100, flow };
}

/**
 * The weights the optimizer uses (A0 §10, PR 6.2), each measured alone on the
 * review set with every family: spine 0.25 took the review 4.87 → 4.85 (12
 * better, 0 worse; 0.5 and 1 gave 4.85 and 4.86 with fewer better); branch
 * 0.5, returns 1 and flow 1 changed nothing; hub 0.5 made it worse (4.90).
 * Only the spine term is weighted.
 */
export const COMPOSITION_WEIGHTS: Readonly<CompositionWeights> = { spine: 0.25 };

/** The weighted terms as the objective's `extra`, in review points (× 10 / max(E, 6)). */
export function compositionTerms(s0: SolveState, w: CompositionWeights): ExtraTerms {
  const denom = Math.max(s0.graph.edges.length, 6);
  const want = { spine: !!w.spine, branch: !!w.branch, returns: !!w.returns, hub: !!w.hub, flow: !!w.flow };
  return (s) => {
    const c = compositionCounts(s, want);
    return (10 * ((w.spine ?? 0) * c.spine + (w.branch ?? 0) * c.branch + (w.returns ?? 0) * c.returns + (w.hub ?? 0) * c.hub + (w.flow ?? 0) * c.flow)) / denom;
  };
}
