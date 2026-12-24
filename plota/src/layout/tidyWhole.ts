/**
 * The app's two whole-document layouts as pure functions, so every door runs
 * the same one (CONFORMANCE-1).
 *
 * `tidyWholeDoc` is the canvas's Tidy button on the whole drawing
 * (`interact/actions.ts` `tidySelection`): the import pipeline judged on the
 * routed drawing, the layout engine for what the pipeline does not take, and
 * a refusal for a rigid structure. `layoutFor` is the copilot's `auto_layout`
 * op provider (`ai/copilotStore.ts`): the layout engine, and the cheap layered
 * guess only when the engine declines.
 *
 * Before this the MCP's `auto_layout` tool, `import_mermaid {autoLayout}` and
 * its op plans ran that cheap guess (`ai/suggest.ts` `planLayout`) instead: it
 * moves top-level shapes only and never a frame or a note, so shapes landed on
 * frames and notes it had not placed (a C4 boundary, a requirement element, an
 * architecture's VPC), and children were left behind their moved frames.
 */
import type { Doc, ID } from '../engine/types.ts';
import type { AutoLayoutArgs } from '../ai/ops.ts';
import { planLayout } from '../ai/suggest.ts';
import { applyLayoutTo, layoutDoc } from './graph.ts';
import { applyTidyPlan, decidePipelineTidy, pipelineSkip, planPipelineTidy } from './tidyPipeline.ts';
import { computePageResizeFit } from '../engine/pageResize.ts';
import { DEFAULT_SPACING } from './types.ts';

export interface WholeTidy {
  /** shapes and connectors changed */
  changed: ID[];
  /** which layout answered */
  how: 'pipeline' | 'engine' | 'unchanged' | 'refused';
  /** the engine's own words when it declines a rigid structure */
  refusal?: string;
}

/** The Tidy button on the whole document, in place. */
export function tidyWholeDoc(doc: Doc, opts: { compactSections?: boolean } = {}): WholeTidy {
  const decision = decidePipelineTidy(doc, opts);
  if (!('skip' in decision)) {
    if (!decision.apply) return { changed: [], how: 'unchanged' };
    return { changed: applyTidyPlan(doc, decision.plan), how: 'pipeline' };
  }
  const result = layoutDoc(doc, {
    algorithm: 'auto', preserveIntent: true, respectLocks: true, containerAware: true,
    spacing: { nodeGap: DEFAULT_SPACING.nodeGap, rankGap: DEFAULT_SPACING.rankGap },
    structured: 'rebuild',
  });
  if (result.refusal) return { changed: [], how: 'refused', refusal: result.refusal };
  if (result.strategy === 'unchanged') return { changed: [], how: 'unchanged' };
  return { changed: applyLayoutTo(doc, result), how: 'engine' };
}

export type LayoutMap = Map<ID, { x: number; y: number; w?: number; h?: number }> & { refusal?: string };

/** The `auto_layout` op's provider: where each shape goes (and a frame's new size). */
export const layoutFor = (
  doc: Doc, args?: AutoLayoutArgs,
): LayoutMap | null => {
  const a = args ?? {};
  const wholeAuto = (!a.algorithm || a.algorithm === 'auto')
    && !a.direction
    && a.nodeGap === undefined && a.rankGap === undefined
    && a.preserveIntent !== false && a.respectLocks !== false
    && a.containerAware !== false && !a.ids?.length;
  if (wholeAuto) {
    const decision = decidePipelineTidy(doc);
    if (!('skip' in decision)) {
      if (!decision.apply) return new Map();
      const out = new Map<ID, { x: number; y: number; w?: number; h?: number }>();
      const delta = new Map<ID, { dx: number; dy: number }>();
      for (const [id, p] of decision.plan.nodes) {
        out.set(id, p);
        const n = doc.nodes[id];
        if (n) delta.set(id, { dx: p.x - n.x, dy: p.y - n.y });
      }
      for (const n of Object.values(doc.nodes)) {
        if (out.has(n.id) || n.locked) continue;
        let cur = n.parent ? doc.nodes[n.parent] : undefined;
        const seen = new Set<ID>();
        while (cur && !out.has(cur.id) && !seen.has(cur.id)) {
          seen.add(cur.id);
          cur = cur.parent ? doc.nodes[cur.parent] : undefined;
        }
        const d = cur ? delta.get(cur.id) : undefined;
        if (d && (d.dx || d.dy)) out.set(n.id, { x: n.x + d.dx, y: n.y + d.dy });
      }
      return out;
    }
  }
  const result = layoutDoc(doc, {
    algorithm: a.algorithm,
    direction: a.direction,
    spacing: { nodeGap: a.nodeGap, rankGap: a.rankGap },
    preserveIntent: a.preserveIntent,
    respectLocks: a.respectLocks,
    containerAware: a.containerAware,
    only: a.ids,
    structured: wholeAuto ? 'rebuild' : undefined,
  });
  if (result.refusal) return Object.assign(new Map(), { refusal: result.refusal });
  if (result.positions.length) {
    return new Map(result.positions.map((p) => [p.id, { x: p.x, y: p.y, w: p.w, h: p.h }]));
  }
  return planLayout(doc)?.pos ?? null;
};

/**
 * Re-plan and re-route a document when its canvas dimensions change so the
 * diagram adapts to portrait/landscape flips or tighter bounds instead of clipping.
 */
export function reflowForCanvas(doc: Doc): boolean {
  const nodes = Object.values(doc.nodes);
  if (nodes.length < 2) return false;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of nodes) {
    if (n.x < minX) minX = n.x;
    if (n.y < minY) minY = n.y;
    if (n.x + n.w > maxX) maxX = n.x + n.w;
    if (n.y + n.h > maxY) maxY = n.y + n.h;
  }
  const overflows = minX < 16 || minY < 16 || maxX > doc.width - 16 || maxY > doc.height - 16;
  const curDir = typeof doc.meta?.direction === 'string' ? doc.meta.direction.toUpperCase() : '';
  const wantPortrait = doc.width < doc.height * 0.9 && (curDir === 'LR' || curDir === 'RL' || (!curDir && (maxX - minX) > (maxY - minY) * 1.2));
  const wantLandscape = doc.width > doc.height * 1.45 && (curDir === 'TD' || curDir === 'TB' || (!curDir && (maxY - minY) > (maxX - minX) * 1.1));
  if (!overflows && !wantPortrait && !wantLandscape) return false;

  const targetW = doc.width;
  const targetH = doc.height;
  const targetDir = wantPortrait ? 'TD' : wantLandscape ? 'LR' : (curDir === 'LR' || curDir === 'TD' ? curDir : undefined);
  if (!pipelineSkip(doc) && targetDir) {
    const planned = planPipelineTidy(doc, { dir: targetDir, source: 'flow' });
    if (!('skip' in planned)) {
      applyTidyPlan(doc, planned.plan);
      doc.meta = { ...(doc.meta ?? {}), direction: targetDir };
      // Preserve the user's explicit resized canvas dimensions before fitting.
      doc.width = targetW;
      doc.height = targetH;
    }
  }
  if (pipelineSkip(doc) && nodes.some((n) => n.locked || n.parent)) {
    return false;
  }
  const origRects = Object.fromEntries(Object.values(doc.nodes).map((n) => [n.id, { x: n.x, y: n.y, w: n.w, h: n.h }]));
  const fit = computePageResizeFit(origRects, !!doc.banner, targetW, targetH);
  if (fit?.reflowed) {
    for (const [id, r] of Object.entries(fit.nodes)) {
      if (doc.nodes[id]) Object.assign(doc.nodes[id], r);
    }
    for (const e of Object.values(doc.edges)) delete e.waypoints;
    return true;
  }
  return Boolean(targetDir);
}
