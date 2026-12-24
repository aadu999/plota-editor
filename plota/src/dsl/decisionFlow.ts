/**
 * The decision conventions for a code flowchart (M23).
 *
 * A `mode: flowchart` document is placed by the DSL's own cheap layered step
 * (`layerLayout`): every child of a decision one rank down, a back edge
 * pushing nothing, and a tall column folded in two (`fold.ts`). A pasted
 * Mermaid chart is drawn by the conventions instead (M22, M23): a decision's
 * south branch aligned with it, its outcomes on its own row either side of it
 * (flat edges), sinks on one row — each a candidate, judged on the routed
 * drawing (P9). This brings the code templates the same: the layered step's
 * decision-aware variants (`layered`, `BranchingOptions`) on the document's
 * own boxes, each folded as the column would be, routed as the canvas routes
 * it, and kept only when it reads better than the drawing the mode layout
 * made, or as well and clearly more compact (`compactWins`) — by the same
 * rules the import uses (`layout/form.ts`) — and only if Tidy would leave it
 * as it is.
 *
 * Only a plain flowchart: no frames, no shape pinned with `at:`, no connector
 * routed by hand — those coordinates were written against the mode layout.
 */
import type { DEdge, DNode, Doc } from '../engine/types';
import { layered } from '../layout/algorithms/layered.ts';
import type { BranchingOptions, LayoutEdge, LayoutNode } from '../layout/types.ts';
import { adjacentCrossings, geometryOfRoutes, measureRouted } from '../layout/routedMetrics.ts';
import { routedPolylines } from '../routing/render.ts';
import { spreadDiamondPorts } from '../io/mermaidFlowchart.ts';
import { estimateTextWidth } from '../io/text.ts';
import { compactWins, decisionRowsHeld, formOf, rowsMayWin, type Verdict } from '../layout/form.ts';
import { decidePipelineTidy } from '../layout/tidyPipeline.ts';
import { foldTallFlow } from './fold.ts';
import type { Placed } from './layout.ts';

/**
 * A candidate is folded (`fold.ts`) from this height-to-width ratio — the
 * edge of the page band the judge charges (aspect 0.62, D7c) — not from the
 * mode layout's 3: the candidates are judged against a drawing that may have
 * been folded already, and an unfolded column of the conventions loses to it
 * on the page term alone (`incident-response`: 4 bends against 8, half the
 * length, at 0.39 : 1).
 */
const FOLD_FROM = 1 / 0.62;

/** The variants tried, as `docOfFlowIR` builds them (`branchVariants`). */
const VARIANTS: { lateral: boolean; sinksLast: boolean; rows: boolean }[] = [
  { lateral: false, sinksLast: false, rows: false },
  { lateral: true, sinksLast: false, rows: false },
  { lateral: false, sinksLast: true, rows: false },
  { lateral: false, sinksLast: false, rows: true },
  { lateral: false, sinksLast: true, rows: true },
];

/**
 * The routed verdict of a document, on the review's weights as the import's
 * judge counts them for a frameless flow: crossings 4, overlaps 5, a label a
 * connector runs through 6, a lifted label 0.5, and the aspect page term
 * outside 0.62–2.6 (D7c). `keep` says which ends' ports the author stated.
 */
export function flowVerdict(doc: Doc, keep: (e: DEdge, w: 'from' | 'to') => boolean, dir?: string): Verdict {
  const d = structuredClone(doc);
  spreadDiamondPorts(d.nodes, d.edges, keep);
  const edges = Object.values(d.edges).filter((e) => !e.hidden);
  const shapes = Object.values(d.nodes).filter((n) => !n.hidden);
  const routes = routedPolylines(edges, d.nodes, shapes, true);
  const g = geometryOfRoutes(edges, d.nodes, routes);
  const lab = measureRouted(d);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const n of shapes) { x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y); x1 = Math.max(x1, n.x + n.w); y1 = Math.max(y1, n.y + n.h); }
  for (const pts of Object.values(routes)) for (const q of pts) { x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y); }
  const aspect = (x1 - x0) / Math.max(1, y1 - y0);
  const off = aspect > 2.6 || aspect < 0.62 ? Math.min(1.5, Math.abs(Math.log(aspect / 1.6)) * 0.6) : 0;
  const area = (x1 - x0) * (y1 - y0);
  return {
    penalty: 4 * g.crossings + 5 * g.overlaps + 6 * lab.labelEdgeHits + 0.5 * lab.lifted + off * Math.max(edges.length, 6) / 10,
    conflicts: g.crossings + g.overlaps, titles: 0, labelHits: lab.labelEdgeHits,
    bends: g.bends, length: g.length, area, form: formOf(d, area, dir), shared: g.sharedTrack,
    hops: adjacentCrossings(edges, routes),
    aspect, inBand: !off && !(dir === 'LR' && aspect < 1),
  };
}

/**
 * Re-place `doc`'s shapes by the decision conventions when a variant reads
 * better (see the file comment). In place; returns the variant taken, or
 * null when the mode layout stays.
 */
export function decisionFlowInto(
  doc: Doc, direction: 'down' | 'right', keep: (e: DEdge, w: 'from' | 'to') => boolean,
): { lateral: boolean; sinksLast: boolean; rows: boolean } | null {
  const shapes = Object.values(doc.nodes).filter((n): n is DNode => !!n && n.kind !== 'group' && !n.hidden);
  if (shapes.length < 3 || shapes.length > 60) return null;
  const ids = new Set(shapes.map((n) => n.id));
  const edges = Object.values(doc.edges).filter((e) => ids.has(e.from.node ?? '') && ids.has(e.to.node ?? ''));
  const decisions = new Set(shapes.filter((n) => n.kind === 'decision').map((n) => n.id));
  const outs = new Map<string, Set<string>>();
  for (const e of edges) if (decisions.has(e.from.node!) && e.from.node !== e.to.node) {
    (outs.get(e.from.node!) ?? outs.set(e.from.node!, new Set()).get(e.from.node!)!).add(e.to.node!);
  }
  if (![...outs.values()].some((s) => s.size >= 2)) return null;
  const dir = direction === 'right' ? 'LR' : 'TD';

  const nodes: LayoutNode[] = shapes.map((n) => ({ id: n.id, x: 0, y: 0, w: n.w, h: n.h, parent: null, container: false }));
  const links: LayoutEdge[] = edges.map((e, i) => ({ id: `l${i}`, from: e.from.node!, to: e.to.node! }));
  const flatRoom = new Map<string, number>();
  for (const e of edges) {
    const w = e.label ? estimateTextWidth(e.label, 11, 500) + 16 : 0;
    const k = `${e.from.node} ${e.to.node}`;
    flatRoom.set(k, Math.max(flatRoom.get(k) ?? 0, w + 40));
  }

  let best = flowVerdict(doc, keep, dir);
  let bestDoc: Doc = doc;
  /** each variant that took the lead, in order */
  const leads: { v: (typeof VARIANTS)[number]; d: Doc }[] = [];
  const seen = new Set<string>();
  for (const v of VARIANTS) {
    const branching: BranchingOptions = { decisions, lateral: v.lateral, sinksLast: v.sinksLast, rows: v.rows, flatRoom };
    const out = layered({
      nodes, edges: links, direction, spacing: { nodeGap: 60, rankGap: 80, padding: 0, headerHeight: 0 },
      originX: 80, originY: 100, coordinates: 'balanced', branching,
    });
    const key = out.placements.map((p) => `${p.id}@${p.x},${p.y}`).join('|');
    if (seen.has(key)) continue;
    seen.add(key);
    const trial = structuredClone(doc);
    for (const p of out.placements) { trial.nodes[p.id].x = p.x; trial.nodes[p.id].y = p.y; }
    // a tall column folds as the mode layout's would (`fold.ts`)
    if (direction === 'down') {
      const placed: Placed[] = out.placements.map((p) => ({ ...p, rank: out.rank[p.id] ?? 0, order: out.order[p.id] ?? 0 }));
      foldTallFlow(trial, placed, FOLD_FROM);
    }
    // a decision-row variant must draw more decisions by the convention than the leader
    if (v.rows && decisionRowsHeld(trial, dir) <= decisionRowsHeld(bestDoc, dir)) continue;
    const j = flowVerdict(trial, keep, dir);
    const better = j.conflicts <= best.conflicts && j.labelHits <= best.labelHits && j.shared <= best.shared && j.hops <= best.hops
      && (j.penalty < best.penalty || (j.penalty === best.penalty
        && (j.bends < best.bends || (j.bends === best.bends && j.length < best.length))));
    if ((better && (!v.rows || rowsMayWin(j, best))) || compactWins(j, best)) {
      best = j; bestDoc = trial;
      leads.push({ v, d: trial });
    }
  }
  if (!leads.length) return null;
  // A code document ships as the drawing Tidy would leave when the mode
  // layout did (the gallery's promise, `templatesTidy.test`): Tidy keeps an
  // arrangement only with fewer conflicts, or as few and shorter, so a leader
  // it would rearrange gives way to the one before it (`cicd-pipeline`: sinks
  // on one row, 3037 px, against Tidy's 2105 at 0 conflicts — the mode layout
  // stays). When Tidy would rearrange the mode layout too, the promise is not
  // the mode layout's to keep, and the judge's leader ships.
  const tidyKeeps = (d: Doc): boolean => {
    const trial = structuredClone(d);
    spreadDiamondPorts(trial.nodes, trial.edges, keep);
    const t = decidePipelineTidy(trial);
    return 'skip' in t || !t.apply;
  };
  const take = (i: number): (typeof VARIANTS)[number] => {
    for (const n of shapes) { n.x = leads[i].d.nodes[n.id].x; n.y = leads[i].d.nodes[n.id].y; }
    return leads[i].v;
  };
  for (let i = leads.length - 1; i >= 0; i--) if (tidyKeeps(leads[i].d)) return take(i);
  return tidyKeeps(doc) ? null : take(leads.length - 1);
}
