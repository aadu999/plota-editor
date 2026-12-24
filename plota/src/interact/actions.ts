/**
 * The interaction features, bound to the editor store.
 *
 * Each one is a single `mutate()` so it is a single undo step, and each one is
 * a thin wrapper over a pure function in `ops.ts` / `geometry.ts` — the logic
 * that decides geometry lives there, where a test can reach it without a DOM.
 */
import { useEditor, peekNodeInit } from '../engine/store';
import type { Doc, ID, Selection, ShapeKind, Vec } from '../engine/types';
import { applyLayoutTo, layoutDoc } from '../layout/graph';
import { DEFAULT_SPACING } from '../layout/types';
import { applyTidyPlan, conflictsOf, decidePipelineTidy, pipelineSkip, planPipelineTidy, tidyDirection } from '../layout/tidyPipeline';
import { nodesBounds, noteRoom, AUTO_MARGIN, ARRIVAL_MIN_W, MIN_PAGE } from '../io/pageFit';
import { routedExtent } from '../layout/routedMetrics';
import { BANNER_H } from '../branding/model';
import { visibleNodes } from '../engine/transform';
import { nodeList } from '../engine/store';
import { useUI } from '../ui/uiState';
import {
  quickAddRect, respacePlan, runsOf, type Dir, type SpacingRun,
} from './geometry';
import {
  addNode, connectedIds, insertBetween, similarIds, splitEdgeWith, swapKind,
  type SimilarMode,
} from './ops';

const ed = (): ReturnType<typeof useEditor.getState> => useEditor.getState();
const notify = (m: string): void => useUI.getState().notify(m);

// ───────────────────────────────────────────── drop a shape on a connector

/**
 * Drop `kind` onto the connector `edgeId`, splitting it in two around the new
 * shape. `at` is the point on the route the cursor released over, so the shape
 * lands where it was aimed instead of at the connector's midpoint.
 */
export function dropOnEdge(edgeId: ID, kind: ShapeKind, at: Vec): ID | null {
  const st = ed();
  if (!st.doc.edges[edgeId]) return null;
  const init = peekNodeInit();
  st.armNodeInit(null);
  const { silent: _silent, ...patch } = init ?? {};
  let created: ID | null = null;
  st.mutate(init ? 'Insert icon into connector' : 'Insert shape into connector', (d: Doc) => {
    const node = addNode(d, {
      ...patch,
      kind: patch.kind ?? kind,
      x: at.x,
      y: at.y,
      layer: d.nodes[d.edges[edgeId].from.node ?? '']?.layer,
    });
    const n = d.nodes[node];
    // `addNode` takes a top-left; the drop point is where the connector was
    n.x = Math.round(at.x - n.w / 2);
    n.y = Math.round(at.y - n.h / 2);
    if (!splitEdgeWith(d, edgeId, node)) {
      delete d.nodes[node];
      d.order = d.order.filter((i) => i !== node);
      return;
    }
    created = node;
  });
  if (created) st.select({ nodes: [created], edges: [] });
  return created;
}

// ───────────────────────────────────────────── insert between

/** Insert a shape into the connector joining two selected shapes. */
export function insertBetweenNodes(a: ID, b: ID, kind: ShapeKind = 'process'): ID | null {
  const st = ed();
  let created: ID | null = null;
  let pushed = 0;
  st.mutate('Insert shape between', (d: Doc) => {
    const r = insertBetween(d, a, b, kind, st.gridSize);
    if (!r) return;
    created = r.node;
    pushed = r.moved.length;
  });
  if (created) {
    st.select({ nodes: [created], edges: [] });
    notify(pushed ? `Inserted — ${pushed} shape(s) moved to make room` : 'Inserted between');
  }
  return created;
}

/** Insert a shape into the middle of one selected connector. */
export function insertIntoEdge(edgeId: ID, kind: ShapeKind = 'process'): ID | null {
  const st = ed();
  const e = st.doc.edges[edgeId];
  if (!e?.from.node || !e.to.node) return null;
  return insertBetweenNodes(e.from.node, e.to.node, kind);
}

/**
 * What the insert-between affordance can act on right now: two connected
 * shapes, or one connector. Returned rather than acted on so the toolbar and
 * the command can share one definition of "enabled".
 */
export function insertTarget(doc: Doc, sel: Selection): { a: ID; b: ID } | null {
  if (sel.nodes.length === 2) {
    const [a, b] = sel.nodes;
    for (const e of Object.values(doc.edges)) {
      if ((e.from.node === a && e.to.node === b) || (e.from.node === b && e.to.node === a)) return { a, b };
    }
    return null;
  }
  if (sel.nodes.length === 0 && sel.edges.length === 1) {
    const e = doc.edges[sel.edges[0]];
    if (e?.from.node && e.to.node && e.from.node !== e.to.node) return { a: e.from.node, b: e.to.node };
  }
  return null;
}

// ───────────────────────────────────────────── quick add

/**
 * Create a connected sibling one grid-aligned gap away from `id` in `dir`, and
 * select it with its label open — the shape a "+" ghost promises.
 */
export function quickAdd(id: ID, dir: Dir, kind?: ShapeKind): ID | null {
  const st = ed();
  const src = st.doc.nodes[id];
  if (!src) return null;
  const shape = kind ?? (src.kind === 'decision' ? 'process' : src.kind);
  const others = visibleNodes(nodeList(st.doc), st.doc.layers, st.doc.nodes)
    .filter((n) => n.id !== id)
    .map((n) => ({ x: n.x, y: n.y, w: n.w, h: n.h }));
  const rect = quickAddRect(src, dir, others, st.gridSize);

  let created: ID | null = null;
  st.mutate('Quick add', (d: Doc) => {
    const node = addNode(d, {
      kind: shape, x: rect.x, y: rect.y, w: rect.w, h: rect.h, layer: src.layer,
    });
    // a sibling of a styled shape should look like its sibling
    if (src.styleKey && src.styleKey !== src.kind) d.nodes[node].styleKey = src.styleKey;
    if (src.style) d.nodes[node].style = { ...src.style };
    const eid = 'e_' + node.slice(2);
    // ghosts on the north and west sides point *at* the selection, so the new
    // shape is the source there — otherwise every quick-add would draw an
    // arrow running backwards up the page.
    const back = dir === 'n' || dir === 'w';
    d.edges[eid] = {
      id: eid,
      from: { node: back ? node : id },
      to: { node: back ? id : node },
      routing: 'orthogonal', styleKey: 'default', layer: src.layer ?? 'base',
    };
    created = node;
  });
  if (created) {
    st.select({ nodes: [created], edges: [] });
    st.setEditingText(created);
  }
  return created;
}

// ───────────────────────────────────────────── shape swap

export function swapSelectedKind(kind: ShapeKind): number {
  const st = ed();
  const ids = st.sel.nodes.filter((i) => st.doc.nodes[i]);
  if (!ids.length) return 0;
  let n = 0;
  st.mutate('Change shape', (d: Doc) => { for (const i of ids) if (swapKind(d, i, kind)) n++; });
  return n;
}

// ───────────────────────────────────────────── selection helpers

export function selectConnected(): number {
  const st = ed();
  if (!st.sel.nodes.length) return 0;
  const found = connectedIds(st.doc, st.sel.nodes);
  st.select({ nodes: found.nodes, edges: found.edges });
  notify(`Selected ${found.nodes.length} shape(s) and ${found.edges.length} connector(s)`);
  return found.nodes.length;
}

export function selectSimilar(mode: SimilarMode = 'both'): number {
  const st = ed();
  if (!st.sel.nodes.length) return 0;
  const ids = similarIds(st.doc, st.sel.nodes, mode);
  st.select({ nodes: ids, edges: [] });
  notify(`Selected ${ids.length} similar shape(s)`);
  return ids.length;
}

// ───────────────────────────────────────────── tidy the selection

/**
 * Run the layout engine over the selection only, and commit it as one undo
 * step. With fewer than two shapes selected there is nothing to arrange
 * relative to anything, so the whole diagram is tidied instead — through the
 * import pipeline when the diagram is a flow, the engine otherwise.
 */
export function tidySelection(opts: { compactSections?: boolean } = {}): number {
  const st = ed();
  const only = st.sel.nodes.length >= 2 ? st.sel.nodes : undefined;
  const doc = st.doc;
  if (Object.keys(doc.nodes).length < 2) { notify('Nothing to lay out yet'); return 0; }
  /**
   * The whole diagram goes through the pipeline a pasted chart goes through
   * (`layout/tidyPipeline.ts`), judged on the routed drawing. A selection, a
   * sequence diagram, a figure, a mind map, a drawing with a locked shape and
   * a drawing with no connectors keep the engine below — see `pipelineSkip`.
   */
  if (!only) {
    const decision = decidePipelineTidy(doc, opts);
    if (!('skip' in decision)) {
      const conflicts = conflictsOf(decision.before);
      if (!decision.apply) {
        notify(`Already tidy — nothing beat your arrangement (${conflicts} crossing`
          + `${conflicts === 1 ? '' : 's'} or overlap${conflicts === 1 ? '' : 's'} as drawn)`);
        return 0;
      }
      let changed = 0;
      st.mutate('Tidy up', (d: Doc) => { changed = applyTidyPlan(d, decision.plan).length; });
      notify(`Tidy Up: ${changed} moved, crossings and overlaps ${conflicts} → `
        + `${conflictsOf(decision.after)}`);
      return changed;
    }
  }
  const result = layoutDoc(doc, {
    algorithm: 'auto', preserveIntent: true, respectLocks: true, containerAware: true,
    spacing: { nodeGap: DEFAULT_SPACING.nodeGap, rankGap: DEFAULT_SPACING.rankGap },
    only,
    // this button commits through `applyLayoutTo`, which writes the carried
    // connector endpoints as well as the boxes — so it can ask for a rigid
    // structure's own tidy rather than settling for the refusal
    structured: 'rebuild',
  });
  // A document the engine will not rearrange says so in its own words. Saying
  // "0 shapes moved" instead is what made this read as a broken button.
  if (result.refusal) { notify(result.refusal); return 0; }
  // "0 shape(s) placed, quality 82.9 → 82.9" reads as a broken button, and it
  // was the whole of the reported "tidy doesn't work" on an already-tidy
  // drawing. `strategy` says whether nothing moved because nothing *beat* the
  // user's arrangement, which is a result, not a failure — and in that case
  // there is no reason to spend an undo step either.
  if (result.strategy === 'unchanged') {
    notify(`Already tidy — nothing beat your arrangement (quality ${result.after.score}/100)`);
    return 0;
  }
  let changed = 0;
  st.mutate('Tidy up selection', (d: Doc) => { changed = applyLayoutTo(d, result).length; });
  notify(result.hints.structure === 'sequence'
    ? `Sequence tidy: ${changed} moved — actors, lifelines and messages together`
    : `Tidy Up: ${changed} shape${changed === 1 ? '' : 's'} moved, quality `
      + `${result.before.score} → ${result.after.score}`);
  return changed;
}

// ───────────────────────────────────────────── spacing handles

/** The run the current selection sits in, on its most populated axis. */
export function selectionRun(): SpacingRun | null {
  const st = ed();
  const seedId = st.sel.nodes[0];
  const seed = seedId ? st.doc.nodes[seedId] : undefined;
  if (!seed) return null;
  const all = visibleNodes(nodeList(st.doc), st.doc.layers, st.doc.nodes);
  const runs = runsOf(all, seed);
  if (!runs.length) return null;
  // with several shapes selected, prefer the axis they are all aligned on
  if (st.sel.nodes.length > 1) {
    const covering = runs.find((r) => st.sel.nodes.every((i) => r.ids.includes(i)));
    if (covering) return covering;
  }
  return runs[0];
}

/** Re-space a whole run to a uniform gap, without a history entry (drag). */
export function respaceQuiet(run: SpacingRun, gap: number): void {
  const st = ed();
  const plan = respacePlan(run, st.doc.nodes, gap);
  if (!Object.keys(plan).length) return;
  st.mutateQuiet((d: Doc) => {
    for (const [id, p] of Object.entries(plan)) {
      const n = d.nodes[id];
      if (!n || n.locked) continue;
      n.x = p.x; n.y = p.y;
    }
  });
}

/** Seal a spacing drag as one undo step. */
export const commitRespace = (): void => ed().commit('Re-space');

// ───────────────────────────────────────────── quick style

/**
 * Paint the selected shapes' fill, merging into whatever overrides they
 * already carry — a fill swatch must not silently drop a node's stroke or type
 * settings, which a wholesale `style` replacement would.
 */
export function setSelectionFill(colour: string): void {
  const st = ed();
  const ids = st.sel.nodes.filter((i) => st.doc.nodes[i]);
  if (!ids.length) return;
  st.mutate('Fill', (d: Doc) => {
    for (const i of ids) {
      const n = d.nodes[i];
      if (!n || n.locked) continue;
      n.style = { ...(n.style ?? {}), fill: colour };
      // a flat fill supersedes a gradient; leaving the gradient behind would
      // keep painting the old colour through `fill: url(#…)`
      delete n.style.fillGradient;
      delete n.style.fillFlat;
    }
  });
}

// ───────────────────────────────────────────── orientation

export type Orientation = 'vertical' | 'horizontal';

/** Which way the diagram reads now: its declared direction, else its connectors. */
export function currentOrientation(doc: Doc = ed().doc): Orientation {
  const ids = Object.keys(doc.nodes);
  const boxes = new Map(ids.map((id) => [id, doc.nodes[id]]));
  const edges = Object.values(doc.edges).filter((e) => e.from.node && e.to.node)
    .map((e) => ({ from: e.from.node!, to: e.to.node! }));
  const { dir } = tidyDirection(doc, boxes, edges);
  return dir === 'LR' || dir === 'RL' ? 'horizontal' : 'vertical';
}

/**
 * Lay the whole diagram out top to bottom or left to right.
 *
 * Reported as missing and mandatory: "an option to put the diagram from
 * horizontal to vertical". The Layout panel's direction only steered the
 * generic engine, and Tidy kept whatever direction the diagram declared. This
 * re-lays the diagram through the same pipeline as a paste and a Tidy, with
 * the chosen direction declared (so a later Tidy keeps it), then fits the page
 * to the new shape — a flip changes the drawing's proportions completely, so
 * the old page is no guide. A diagram the pipeline does not take (a sequence,
 * a figure, a drawing with locked shapes) goes through the layout engine with
 * the same direction instead. One undo step.
 */
export function setOrientation(next: Orientation): number {
  const st = ed();
  const doc = st.doc;
  if (Object.keys(doc.nodes).length < 2) { notify('Nothing to lay out yet'); return 0; }
  const dir = next === 'horizontal' ? 'LR' : 'TD';
  let changed = 0;
  if (!pipelineSkip(doc)) {
    const planned = planPipelineTidy(doc, { dir, source: 'declared' });
    if (!('skip' in planned)) {
      st.mutate(next === 'horizontal' ? 'Lay out left to right' : 'Lay out top to bottom', (d: Doc) => {
        changed = applyTidyPlan(d, planned.plan).length;
        d.meta = { ...(d.meta ?? {}), direction: dir, ...(d.meta?.dslDirection ? { dslDirection: next === 'horizontal' ? 'right' : 'down' } : {}) };
        fitPageToDrawing(d);
      });
    }
  } else {
    const result = layoutDoc(doc, {
      algorithm: 'auto', preserveIntent: false, respectLocks: true, containerAware: true,
      direction: next === 'horizontal' ? 'right' : 'down',
      spacing: { nodeGap: DEFAULT_SPACING.nodeGap, rankGap: DEFAULT_SPACING.rankGap },
      structured: 'rebuild',
    });
    if (result.refusal) { notify(result.refusal); return 0; }
    st.mutate(next === 'horizontal' ? 'Lay out left to right' : 'Lay out top to bottom', (d: Doc) => {
      changed = applyLayoutTo(d, result).length;
      d.meta = { ...(d.meta ?? {}), direction: dir };
      fitPageToDrawing(d);
    });
  }
  notify(next === 'horizontal' ? `Laid out left to right: ${changed} moved` : `Laid out top to bottom: ${changed} moved`);
  // the drawing's proportions changed completely: the view follows the page
  if (changed && typeof window !== 'undefined' && typeof setTimeout === 'function') {
    setTimeout(() => { void import('../ui/util').then((m) => m.zoomFitViewport()); }, 30);
  }
  return changed;
}

/** The page around the drawing, connectors and labels included, after a re-layout. */
function fitPageToDrawing(d: Doc): void {
  const ids = Object.keys(d.nodes).filter((id) => !d.nodes[id].hidden);
  const b = nodesBounds(d, ids);
  if (!b) return;
  // keep the drawing clear of the banner and the left edge
  const top = (d.banner ? BANNER_H : 0) + AUTO_MARGIN;
  const dx = Math.max(0, Math.ceil(AUTO_MARGIN - b.x)), dy = Math.max(0, Math.ceil(top - b.y));
  if (dx || dy) for (const id of ids) { d.nodes[id].x += dx; d.nodes[id].y += dy; }
  const far = routedExtent(d);
  const fit = nodesBounds(d, ids)!;
  const w = Math.max(ARRIVAL_MIN_W, Math.ceil(Math.max(fit.x + fit.w, far.x) + AUTO_MARGIN));
  const h = Math.max(MIN_PAGE, Math.ceil(Math.max(fit.y + fit.h, far.y) + AUTO_MARGIN + noteRoom(d)));
  d.width = w; d.height = h;
  if (d.autoPage?.on) d.autoPage = { ...d.autoPage, baseW: w, baseH: h };
}

