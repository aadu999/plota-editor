/**
 * The compiler's own drawing of a Mermaid flowchart (A0 PR 6.9 Compiler
 * Alpha; frames and contracts PR 7.1–7.3): FlowGraphIR → SemanticGraph →
 * constructed placement (`placement/hierarchy.ts` over `placement/construct.ts`:
 * no legacy layered layout and no import build) → Doc → the composition
 * search (`moves/`, routing mode A) → global routing (mode B). The document's
 * appearance — kinds, text, classes and styles, edge labels and style keys,
 * section link hues, ports read off the geometry — is the import's own
 * (`flowDocOfBoxes`); every coordinate is the compiler's, and the faces of a
 * return's corridor are the constructor's contract.
 *
 * After the search the drawing is emitted again from its final boxes (ports
 * read off the geometry the search left, the contracts reapplied) and that
 * one ships when the review prefers it: a search moves shapes, and a port
 * face chosen for where a shape was is a bend where it is (Alpha's chain:
 * the S-bend on the first connector).
 */
import type { Doc, ID, PortSide } from '../../engine/types.ts';
import { FINISH_SHAPES, flowDocOfBoxes, parseFlowchartIR, type BuildOptions, type FlowGraphIR } from '../../io/mermaidFlowchart.ts';
import { joinQuotedLines } from '../../io/mermaid.ts';
import type { Placement } from '../types.ts';
import { flowDirection, semanticGraphOfFlow } from './ir/adapters.ts';
import type { FlowDirection, SemanticGraph } from './ir/types.ts';
import { constructHierarchy, type Composed } from './placement/hierarchy.ts';
import { COMPOSITION_WEIGHTS, compositionTerms } from './moves/composition.ts';
import { SEARCH_ORDER } from './moves/generators.ts';
import { budgetFor, optimizeDoc } from './moves/optimize.ts';
import { evaluateDoc } from './objective/evaluate.ts';
import { evaluateOnce, routedCountsOnce } from './objective/once.ts';
import { comparePenalty, type PenaltyVector } from './objective/penalty.ts';

/** Where the drawing starts on the page (the import's margin). */
const ORIGIN = 48;

export interface AlphaResult { doc: Doc; kept: string[]; composed: Composed }

/** A container's reading direction: its own, else its nearest ancestor's that has one, else the chart's. */
function directions(ir: FlowGraphIR, dir: string): (c: string) => FlowDirection {
  return (c) => {
    for (let g = ir.groups.get(c); g; g = g.parent ? ir.groups.get(g.parent) : undefined) {
      if (g.direction) return flowDirection(g.direction);
    }
    return flowDirection(dir);
  };
}

/** The constructor's contract faces on the document's connectors (soft: the router slides along the face). */
function withFaces(doc: Doc, c: Composed): Doc {
  for (const [id, f] of c.faces) {
    const e = doc.edges[id];
    if (!e) continue;
    e.from = { ...e.from, port: f.from as PortSide, soft: true };
    e.to = { ...e.to, port: f.to as PortSide, soft: true };
  }
  return doc;
}

/** The document the boxes draw, in the import's appearance, with the contracts' faces. */
function emit(ir: FlowGraphIR, options: BuildOptions, boxes: Map<ID, { x: number; y: number; w: number; h: number }>, c: Composed): Doc {
  const abs = new Map<string, Placement>();
  const box = new Map<string, { w: number; h: number }>();
  for (const [id, b] of boxes) { abs.set(id, { id, ...b }); box.set(id, { w: b.w, h: b.h }); }
  return withFaces(flowDocOfBoxes(ir, options, abs, box), c);
}

/** The review's aspect band (D7c): a page outside it is a defect. */
const ASPECT_BAND: [number, number] = [0.62, 2.6];
/** A fold is proposed only for a level this deep (ours: a six-step chain is the shortest strip a reader folds). */
export const FOLD_MIN_RANKS = 6;
/** A chart of at least this many top-level sections is also judged with its sections wrapped in two lines (ours: the legacy macro arrangement's own threshold scale; measured on PHM and the framed corpus). */
export const WRAP_SECTIONS = 8;
/** … and on charts of at most this many shapes (ours: each fold is one more routed review; no fold past 10 shapes verified on the review set). */
export const FOLD_MAX_SHAPES = 24;
/** A fold's routes may be this much longer than the strip's (ours). */
export const FOLD_LENGTH = 1.25;
/** The review's preferred aspect (the centre of its D7c term, `pageTerm`). */
const ASPECT_CENTRE = 1.6;
/** Folds routed and judged per strip: the ones whose boxes come nearest `ASPECT_CENTRE` (ours, by measurement: the nearest estimate alone found every fold the five did on the review set but one). */
export const FOLD_TRIES = 2;
/** Folded candidates a strip is judged with: wrapped in chunks, or folded into columns (ours, by measurement). */
export const WRAPS: readonly { wrap?: number; snake?: boolean; columns?: number }[] = [
  // (the snake — alternate chunks back along the flow — never verified on the review set: dropped)
  { wrap: 2 }, { wrap: 3 }, { columns: 2 }, { columns: 3 }, { columns: 4 },
];

type AlphaOptions = { compose?: boolean; options?: BuildOptions; root?: { wrap?: number; snake?: boolean; columns?: number; maxRankWidth?: number }; folds?: boolean };

/** The flow IR drawn by the compiler. */
export function compileFlowAlpha(ir: FlowGraphIR, dir = 'TD', opts: AlphaOptions = {}): AlphaResult {
  return compileFlow(ir, dir, opts)!;
}

/**
 * The flow IR drawn by the compiler, when `admit` admits its construction: asked of the placement
 * alone, before anything is emitted or routed (A0 PR 7.5, the production pre-check); null when not.
 */
export function compileFlowAlphaIf(ir: FlowGraphIR, dir: string, opts: AlphaOptions, admit: (c: Composed, g: SemanticGraph) => boolean): AlphaResult | null {
  return compileFlow(ir, dir, opts, admit);
}

function compileFlow(ir: FlowGraphIR, dir = 'TD', opts: AlphaOptions = {}, admit?: (c: Composed, g: SemanticGraph) => boolean): AlphaResult | null {
  const options: BuildOptions = { ...(opts.options ?? {}), dir };
  const g = semanticGraphOfFlow(ir, dir);
  const dirs = directions(ir, dir);
  const emitted = (composed: Composed): { doc: Doc; composed: Composed } => {
    const boxes = new Map<ID, { x: number; y: number; w: number; h: number }>();
    for (const [id, b] of composed.boxes) boxes.set(id, { x: b.x + ORIGIN, y: b.y + ORIGIN, w: b.w, h: b.h });
    return { doc: emit(ir, options, boxes, composed), composed };
  };
  const build = (root: { wrap?: number; snake?: boolean; columns?: number; maxRankWidth?: number } = {}): { doc: Doc; composed: Composed } => emitted(constructHierarchy(g, dirs, root));
  const first = constructHierarchy(g, dirs, opts.root ?? {});
  if (admit && !admit(first, g)) return null;
  let { doc, composed } = emitted(first);
  // a long strip outside the review's aspect band is also built folded (Rüegg et al. 2018), and the
  // routed review decides (P9) — under guards, because the page terms alone would buy a fold of any
  // small chart (looked at: a five-shape decision folded into a sideways serpentine scored 1.07 →
  // 0.09): a fold ships only on a level of at least `FOLD_MIN_RANKS` ranks, with no more crossings,
  // hops or connector points than the strip, bends within one more per cut, and routes at most
  // `FOLD_LENGTH` × as long
  const level = composed.levels.get('');
  const ext = [...composed.boxes.values()].reduce((m, b) => ({ w: Math.max(m.w, b.x + b.w), h: Math.max(m.h, b.y + b.h) }), { w: 1, h: 1 });
  const aspect = ext.w / ext.h;
  if (!opts.root && opts.folds !== false && !ir.groups.size && ir.nodes.size <= FOLD_MAX_SHAPES && (level?.layers.length ?? 0) >= FOLD_MIN_RANKS && (aspect > ASPECT_BAND[1] || aspect < ASPECT_BAND[0])) {
    const c0 = routedCountsOnce(doc);
    const conn = (p: PenaltyVector): number => p.score - p.bands.page;
    const extremeStrip = (level?.layers.length ?? 0) >= 8 && (aspect > 3.5 || aspect < 1 / 3.5);
    let best: PenaltyVector | null = null;
    // each fold's page estimated from the strip's own ranks (no build): per rank, as laid (thickness
    // along the flow, extent across it) and as a column turns it (its shapes side by side along the
    // flow, its thickness across)
    const across = g.direction === 'down' || g.direction === 'up';
    const GAP = 84, NODE_GAP = 56;
    const ranks = (level?.layers ?? []).map((l) => {
      const bs = l.map((id) => composed.boxes.get(id)!).filter(Boolean);
      const lo = Math.min(...bs.map((b) => (across ? b.x : b.y))), hi = Math.max(...bs.map((b) => (across ? b.x + b.w : b.y + b.h)));
      const al = (b: { w: number; h: number }): number => (across ? b.h : b.w), ac = (b: { w: number; h: number }): number => (across ? b.w : b.h);
      return {
        thick: Math.max(...bs.map(al)), extent: hi - lo,
        turnedAlong: bs.reduce((t, b) => t + al(b), 0) + NODE_GAP * (bs.length - 1), turnedThick: Math.max(...bs.map(ac)),
      };
    });
    type R = (typeof ranks)[number];
    const estimate = (w: (typeof WRAPS)[number]): number => {
      const per = w.wrap ? Math.ceil(ranks.length / w.wrap) : (w.columns ?? 1);
      const chunks = Array.from({ length: Math.ceil(ranks.length / per) }, (_, c) => ranks.slice(c * per, (c + 1) * per));
      const sum = (rs: R[], f: (r: R) => number): number => rs.reduce((t, r) => t + f(r), 0) + GAP * (rs.length - 1);
      const most = (rs: R[], f: (r: R) => number): number => Math.max(...rs.map(f));
      // wrapped: chunks side by side across the flow; columns: each chunk turned, the chunks along it
      const al = w.wrap ? Math.max(...chunks.map((rs) => sum(rs, (r) => r.thick))) : chunks.reduce((t, rs) => t + most(rs, (r) => r.turnedAlong), 0) + GAP * (chunks.length - 1);
      const ac = w.wrap ? chunks.reduce((t, rs) => t + most(rs, (r) => r.extent), 0) + GAP * (chunks.length - 1) : Math.max(...chunks.map((rs) => sum(rs, (r) => r.turnedThick)));
      return Math.abs(Math.log((across ? ac / al : al / ac) / ASPECT_CENTRE));
    };
    const tries = WRAPS.map((w) => ({ w, off: estimate(w) })).sort((p, q) => p.off - q.off).slice(0, FOLD_TRIES)
      .map(({ w }) => ({ w, c: build(w) }));
    for (const { w, c } of tries) {
      const cuts = (w.wrap ?? Math.ceil((level?.layers.length ?? 1) / (w.columns ?? 1))) - 1;
      const k = routedCountsOnce(c.doc);
      const maxBends = c0.bends + (extremeStrip && w.wrap ? 2 * cuts : cuts);
      const maxLen = (extremeStrip && w.wrap ? 1.6 : FOLD_LENGTH) * c0.length;
      if (!(k.crossings <= c0.crossings && k.hops <= c0.hops && k.bends <= maxBends && k.length <= maxLen)) continue;
      best ??= evaluateOnce(doc, dir).penalty;
      const ev = evaluateOnce(c.doc, dir);
      const connOk = extremeStrip && w.wrap
        ? ev.penalty.bands.struck <= best.bands.struck && ev.penalty.bands.tracing <= best.bands.tracing
        : conn(ev.penalty) <= conn(best);
      if (connOk && comparePenalty(ev.penalty, best) < 0) { best = ev.penalty; doc = c.doc; composed = c.composed; }
    }
  }
  const maxLayer = Math.max(0, ...(level?.layers.map((l) => l.length) ?? []));
  if (!opts.root && opts.folds !== false && !ir.groups.size && ir.nodes.size <= FOLD_MAX_SHAPES && maxLayer >= 6 && (aspect > ASPECT_BAND[1] || aspect < ASPECT_BAND[0])) {
    const c = build({ maxRankWidth: 4 });
    const k = routedCountsOnce(c.doc), k0 = routedCountsOnce(doc);
    if (k.crossings <= k0.crossings && k.hops <= k0.hops && comparePenalty(evaluateOnce(c.doc, dir).penalty, evaluateOnce(doc, dir).penalty) < 0) {
      doc = c.doc; composed = c.composed;
    }
  }
  // a chart of many sections is also built with its sections wrapped in two lines (the level of
  // blocks cut in two and laid side by side across the flow: Rüegg et al. 2018 at the section level,
  // the compiler's counterpart of the legacy macro arrangement's wrapped columns) and kept when it
  // crosses and hops no more and the review prefers it. Measured on PHM (12 sections): routed
  // crossings 237 → 171, hops 39 → 29, review 67.9 → 50.0
  const sectionsTop = [...ir.groups.values()].filter((x) => !x.parent || !ir.groups.has(x.parent)).length;
  if (opts.folds !== false && !opts.root && sectionsTop >= WRAP_SECTIONS) {
    const c = build({ wrap: 2 });
    const k = routedCountsOnce(c.doc), k0 = routedCountsOnce(doc);
    if (k.crossings <= k0.crossings && k.hops <= k0.hops && comparePenalty(evaluateOnce(c.doc, dir).penalty, evaluateOnce(doc, dir).penalty) < 0) {
      doc = c.doc; composed = c.composed;
    }
  }
  let kept: string[] = [];
  const sections = [...ir.groups.values()].filter((x) => !x.parent || !ir.groups.has(x.parent)).length;
  if (opts.compose !== false && ir.nodes.size <= FINISH_SHAPES && sections <= 12) {
    const r = optimizeDoc(doc, { dir, gens: SEARCH_ORDER, steps: budgetFor(g.edges.length), extra: (s) => compositionTerms(s, COMPOSITION_WEIGHTS) });
    if (r.kept.length) {
      kept = r.kept;
      // emitted again from the boxes the search left: ports read off the final geometry
      const again = emit(ir, options, new Map(Object.values(r.doc.nodes).map((n) => [n.id, { x: n.x, y: n.y, w: n.w, h: n.h }])), composed);
      doc = comparePenalty(evaluateDoc(again, { dir }).penalty, r.after ?? evaluateDoc(r.doc, { dir }).penalty) < 0 ? again : r.doc;
    }
  }
  return { doc, kept, composed };
}

/** Mermaid flowchart source → the compiler's drawing (`null`: not a flowchart). */
export function compileMermaidAlpha(src: string, opts: { compose?: boolean } = {}): AlphaResult | null {
  const lines = joinQuotedLines(src.split(/\r?\n/));
  const at = lines.findIndex((l) => /^\s*(flowchart|graph)\b/i.test(l));
  if (at < 0) return null;
  const dir = (/^\s*(?:flowchart|graph)\s+([A-Za-z]{2})/i.exec(lines[at])?.[1] ?? 'TD').toUpperCase();
  const ir = parseFlowchartIR(lines.slice(at + 1));
  if (!ir.nodes.size) return null;
  return compileFlowAlpha(ir, dir, opts);
}
