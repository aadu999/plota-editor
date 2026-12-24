/**
 * Tidy Up, through the same pipeline a pasted chart goes through.
 *
 * Reported: "the tidy needs to improve a lot". The whole-diagram Tidy called
 * `layoutDoc` → `runLayout`, the generic engine, which has none of what the
 * Mermaid import has learned: per-container interiors, the top-level candidate
 * search, `foldFrames`, `snapGrid`, `flowPack`, `orderByOutside`,
 * `snakeIfStrip`, diamond port spreading and soft ports — every one of them
 * judged on the routed drawing (principle P9). So the same messy chart came out
 * clean when pasted and stayed messy when tidied.
 *
 * This module is the bridge. It reads a `Doc` back into the flowchart reader's
 * `FlowGraphIR` (nodes keep their current size, containers become groups),
 * runs `docOfFlowIR`, and maps the result back onto the *existing* document as
 * geometry only: node and frame boxes, and cardinal soft ports on the
 * connectors. Text, styles, data, links, layers and ids are never touched —
 * the pipeline's own restyling (section-coloured links, class palettes) is
 * deliberately not carried over, because Tidy is a layout command, not a
 * restyle.
 *
 * What takes part is exactly what `graphOfDoc` lets the old engine see: no
 * hidden shapes, no lifelines/activations, no decorative text or images. Those
 * stay where they are — except that a non-participant inside a frame that
 * moves travels with its frame, so a caption inside a group is not left
 * behind.
 *
 * Whether to apply the result is decided on the routed drawing — crossings
 * plus overlapping runs first, routed length second — never on centre-to-
 * centre lines, which on a framed chart describe a drawing nobody sees.
 */
import type { DEdge, Doc, EdgeEnd, ID } from '../engine/types.ts';
import { docOfFlowIR, withImportBudget, roomForLabels, type FlowEdge, type FlowGraphIR, type FlowGroup, type FlowNode } from '../io/mermaidFlowchart.ts';
import { graphOfDoc } from './graph.ts';
import { detectStructure } from './structured.ts';
import { measureRoutedGeometry, routedExtent, type RoutedGeometryMetrics } from './routedMetrics.ts';
import { contentBounds } from '../io/pageFit.ts';
import { resolveIcon } from '../dsl/icons.ts';
import { bestSideOf } from '../engine/anchors.ts';
import { seatGrids } from './compiler/moves/optimize.ts';
import { frameCovers } from './frameCover.ts';

/** New geometry for one tidy; everything else on the document stays as it is. */
export interface TidyPlan {
  nodes: Map<ID, { x: number; y: number; w: number; h: number }>;
  edges: Map<ID, { from: EdgeEnd; to: EdgeEnd }>;
  /** mermaid direction word the pipeline ran with */
  dir: string;
  /** where `dir` came from */
  dirSource: 'declared' | 'flow' | 'aspect';
}

/** Why the pipeline will not take a document (the old engine then does). */
export type PipelineSkip =
  | 'structured' // sequence diagram or document figure: their own tidy
  | 'mindmap'    // a tree with its own candidate pool, which the old engine serves
  | 'locked'     // a participating shape is locked or on a locked layer
  | 'no-flow';   // fewer than two shapes, or no connector between them

/** What a shape with a picture carries while it is laid out: its place, not its pixels. */
const STAND_IN_PICTURE = { src: 'data:image/svg+xml,', fit: 'contain', alt: '', naturalW: 24, naturalH: 24 } as const;

const DIR_WORDS = new Set(['LR', 'RL', 'TD', 'TB', 'BT']);

/**
 * The direction to lay out in.
 *
 * Declared first: the Mermaid reader stores its header word in
 * `meta.direction`, the DSL its `direction` directive in `meta.dslDirection`.
 * A drawing with neither is read off its connectors — if they mostly run one
 * way (one axis carries 25 % more centre-to-centre travel than the other),
 * that is the author's reading direction. Only when they do not is the
 * drawing's aspect used, wider than tall reading as left to right.
 */
export function tidyDirection(
  doc: Doc, boxes: Map<ID, { x: number; y: number; w: number; h: number }>, edges: { from: ID; to: ID }[],
): { dir: string; source: TidyPlan['dirSource'] } {
  const meta = (doc.meta ?? {}) as Record<string, unknown>;
  const declared = typeof meta.direction === 'string' ? meta.direction.toUpperCase() : '';
  if (DIR_WORDS.has(declared)) return { dir: declared, source: 'declared' };
  if (meta.dslDirection === 'right') return { dir: 'LR', source: 'declared' };
  if (meta.dslDirection === 'down') return { dir: 'TD', source: 'declared' };

  let sx = 0, sy = 0;
  for (const e of edges) {
    const a = boxes.get(e.from), b = boxes.get(e.to);
    if (!a || !b) continue;
    sx += Math.abs(b.x + b.w / 2 - (a.x + a.w / 2));
    sy += Math.abs(b.y + b.h / 2 - (a.y + a.h / 2));
  }
  if (sx > sy * 1.25) return { dir: 'LR', source: 'flow' };
  if (sy > sx * 1.25) return { dir: 'TD', source: 'flow' };

  const all = [...boxes.values()];
  const w = Math.max(...all.map((b) => b.x + b.w)) - Math.min(...all.map((b) => b.x));
  const h = Math.max(...all.map((b) => b.y + b.h)) - Math.min(...all.map((b) => b.y));
  return { dir: w > h ? 'LR' : 'TD', source: 'aspect' };
}

/** Would the pipeline take this document? `null` means yes. */
export function pipelineSkip(doc: Doc): PipelineSkip | null {
  if (detectStructure(doc)) return 'structured';
  if ((doc.meta as Record<string, unknown> | undefined)?.kind === 'mindmap') return 'mindmap';
  const graph = graphOfDoc(doc);
  if (graph.nodes.length < 2 || !graph.edges.length) return 'no-flow';
  const lockedLayers = new Set((doc.layers ?? []).filter((l) => l.locked).map((l) => l.id));
  for (const n of graph.nodes) {
    const d = doc.nodes[n.id];
    if (d?.locked || (d?.layer && lockedLayers.has(d.layer))) return 'locked';
  }
  return null;
}

/**
 * `Doc` → the flowchart reader's model, plus the connector ids in IR order so
 * the result maps back.
 *
 * Containment is the old engine's (`graphOfDoc`): a declared `parent`, a
 * container kind, or a panel that geometrically encloses shapes nobody
 * grouped. A frame that holds nothing that takes part is laid out as a leaf,
 * at its own size — as a group it would be re-sized to an empty 180 × 96.
 */
export function flowIROfDoc(doc: Doc): { ir: FlowGraphIR; edgeIds: ID[] } {
  const graph = graphOfDoc(doc);
  const hasKids = new Set(graph.nodes.filter((n) => n.parent).map((n) => n.parent!));
  const nodes = new Map<string, FlowNode>();
  const groups = new Map<string, FlowGroup>();
  for (const ln of graph.nodes) {
    const d = doc.nodes[ln.id];
    const parent = ln.parent ?? null;
    if (hasKids.has(ln.id)) {
      groups.set(ln.id, { id: ln.id, title: d.text ?? '', parent, direction: null });
      continue;
    }
    const fn: FlowNode = {
      id: ln.id, kind: d.kind, label: d.text ?? '', parent, classes: [], shaped: true,
      // the box the user has: Tidy moves shapes, it does not resize them
      size: { w: d.w, h: d.h },
      styleKey: d.styleKey, style: d.style,
    };
    if (d.body) fn.body = d.body;
    // whether the picture is loaded or only named, the stand-in draws one of the same square proportions
    if (d.image || typeof d.meta?.iconWord === 'string') fn.image = STAND_IN_PICTURE;
    nodes.set(ln.id, fn);
  }
  const edges: FlowEdge[] = [];
  const edgeIds: ID[] = [];
  for (const le of graph.edges) {
    const e = doc.edges[le.id];
    const fe: FlowEdge = { from: le.from, to: le.to };
    if (e.label) fe.label = e.label;
    if (e.style?.strokeStyle === 'dashed') fe.dashed = true;
    if ((e.style?.strokeWidth ?? 0) >= 3) fe.thick = true;
    edges.push(fe);
    edgeIds.push(e.id);
  }
  return {
    ir: { nodes, groups, edges, classDefs: new Map(), inlineStyles: new Map(), warnings: [] },
    edgeIds,
  };
}

/**
 * Run the import pipeline over a document and return the geometry it chose,
 * anchored where the drawing already starts. `null` with the reason when the
 * pipeline should not take this document.
 */
export interface TidyOptions {
  /** wrap a long chain of sections into lines (`compactSections` in the importer) */
  compactSections?: boolean;
  /**
   * The forced direction is the caller's trial, not what anyone asked for, so a large nest may be
   * arranged as a whole (`layout/nested.ts`), which follows no one axis. Unset: so when nothing was
   * forced and the document declares none.
   */
  anyAxis?: boolean;
}

export function planPipelineTidy(
  doc: Doc, force?: { dir: string; source: TidyPlan['dirSource'] }, opts: TidyOptions = {},
): { plan: TidyPlan } | { skip: PipelineSkip } {
  const skip = pipelineSkip(doc);
  if (skip) return { skip };
  const { ir, edgeIds } = flowIROfDoc(doc);

  const current = new Map<ID, { x: number; y: number; w: number; h: number }>();
  for (const id of [...ir.nodes.keys(), ...ir.groups.keys()]) {
    const n = doc.nodes[id];
    current.set(id, { x: n.x, y: n.y, w: n.w, h: n.h });
  }
  const { dir, source } = force ?? tidyDirection(doc, current, ir.edges);
  // no layout portfolio here: Tidy must give one document the same drawing from wherever it
  // starts (the code generator re-tidies a re-printed source to decide its pins), and a
  // ranking judged on one starting point is not judged on another
  // nor the grid seating on the import's stand-in shapes: it is judged below, on the user's own
  const anyAxis = tidyDirection(doc, current, []).source !== 'declared' && (opts.anyAxis ?? !force);
  const out = docOfFlowIR(ir, { dir, compactSections: opts.compactSections, portfolio: false, seatGrids: false, nested: anyAxis });

  // anchor: the tidied drawing starts where the user's drawing started, so a
  // tidy does not throw the diagram across the page (and away from anything
  // decorative the user placed around it)
  const ids = [...current.keys()];
  const minOf = (m: Map<ID, { x: number; y: number }>, k: 'x' | 'y'): number =>
    Math.min(...ids.map((id) => m.get(id)?.[k] ?? Infinity));
  const placed = new Map(ids.filter((id) => out.nodes[id]).map((id) => [id, out.nodes[id]]));
  const dx = Math.round(minOf(current, 'x') - minOf(placed, 'x'));
  const dy = Math.round(minOf(current, 'y') - minOf(placed, 'y'));

  const plan: TidyPlan = { nodes: new Map(), edges: new Map(), dir, dirSource: source };
  for (const [id, n] of placed) {
    const own = doc.nodes[id];
    const frame = ir.groups.has(id);
    plan.nodes.set(id, {
      x: n.x + dx, y: n.y + dy,
      // a leaf keeps its size exactly; only a frame is re-fitted to its contents
      w: frame ? n.w : own.w, h: frame ? n.h : own.h,
    });
  }
  ir.edges.forEach((e, i) => {
    const res = out.edges[`e_${e.from}_${e.to}_${i}`];
    if (!res) return;
    plan.edges.set(edgeIds[i], {
      from: { node: e.from, port: res.from.port, soft: true },
      to: { node: e.to, port: res.to.port, soft: true },
    });
  });
  return { plan: seatedPlan(doc, plan) };
}

/**
 * The plan with its small grid sections seated against the shape that feeds them (`seatGrids`,
 * LAYOUT-WORST-1), judged on the user's own document as the plan leaves it — its tiles, captions
 * and every named icon drawn, so whether pictures are loaded changes nothing. Deterministic from
 * the plan, so a tidied document tidies to itself. Moved shapes' connectors take the faces the
 * new geometry gives them.
 */
function seatedPlan(doc: Doc, plan: TidyPlan): TidyPlan {
  const trial = structuredClone(doc);
  applyTidyPlan(trial, plan);
  // judged as the pipeline draws it: a fan's bus is named after Tidy, on what Tidy leaves
  // (`layout/fanBus.ts`), so one the document already carries does not decide this
  for (const e of Object.values(trial.edges)) delete e.bus;
  // and in an order of its own, not the source's: the router takes connectors in document order, so
  // a re-printed source (statements reordered) must be judged on the same routing
  const key = (e: DEdge): string => `${e.from.node}>${e.to.node}>${e.label ?? ''}`;
  trial.edges = Object.fromEntries(Object.entries(trial.edges).sort(([, a], [, b]) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)));
  trial.nodes = Object.fromEntries(Object.entries(trial.nodes).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  for (const n of Object.values(trial.nodes)) {
    const word = n.meta?.iconWord;
    const ic = typeof word === 'string' ? resolveIcon(word) : undefined;
    if (ic) n.image = { src: ic.src, fit: 'contain', alt: ic.name, naturalW: 24, naturalH: 24 };
  }
  const far = routedExtent(trial);
  const shapes = Object.values(trial.nodes);
  if (shapes.length) {
    trial.width = Math.round(Math.max(...shapes.map((n) => n.x + n.w), far.x) + 80);
    trial.height = Math.round(Math.max(...shapes.map((n) => n.y + n.h), far.y) + 80);
  }
  const once = seatGrids(trial, plan.dir);
  if (once === trial) return plan;
  // with the room its short labels need on the new geometry (a replica beside its primary), as
  // every shipped drawing gets it (`roomForLabels`): the plan carries it, so a re-tidy finds it there
  const seated = roomForLabels(once, plan.dir);
  const out: TidyPlan = { ...plan, nodes: new Map(plan.nodes), edges: new Map(plan.edges) };
  const moved = new Set<ID>();
  for (const [id, p] of plan.nodes) {
    const n = seated.nodes[id];
    if (!n || (n.x === trial.nodes[id].x && n.y === trial.nodes[id].y && n.w === trial.nodes[id].w && n.h === trial.nodes[id].h)) continue;
    out.nodes.set(id, { ...p, x: n.x, y: n.y, w: n.w, h: n.h });
    moved.add(id);
  }
  // the drawing still starts where the plan's did (the anchor a re-tidy reads), so a tidied
  // document tidies to itself
  const minOf = (m: Map<ID, { x: number; y: number }>, k: 'x' | 'y'): number => Math.min(...[...m.values()].map((v) => v[k]));
  const sx = minOf(plan.nodes, 'x') - minOf(out.nodes, 'x'), sy = minOf(plan.nodes, 'y') - minOf(out.nodes, 'y');
  if (sx || sy) for (const [id, p] of out.nodes) { out.nodes.set(id, { ...p, x: p.x + sx, y: p.y + sy }); moved.add(id); }
  for (const [eid, ends] of plan.edges) {
    const a = seated.nodes[ends.from.node ?? ''], b = seated.nodes[ends.to.node ?? ''];
    if (!a || !b || (!moved.has(a.id) && !moved.has(b.id))) continue;
    const ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 }, cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    out.edges.set(eid, { from: { ...ends.from, port: bestSideOf(a, cb) }, to: { ...ends.to, port: bestSideOf(b, ca) } });
  }
  return out;
}

/**
 * Write a plan into a document, in place. Geometry only: every other field of
 * every node and connector is left exactly as it was. Returns the ids changed.
 *
 * A shape the pipeline did not place, but which sits inside a frame it moved,
 * moves by its nearest placed ancestor's offset. Locked shapes never move.
 */
export function applyTidyPlan(doc: Doc, plan: TidyPlan): ID[] {
  const changed: ID[] = [];
  const delta = new Map<ID, { dx: number; dy: number }>();
  for (const [id, p] of plan.nodes) {
    const n = doc.nodes[id];
    if (!n) continue;
    delta.set(id, { dx: p.x - n.x, dy: p.y - n.y });
  }
  for (const n of Object.values(doc.nodes)) {
    if (plan.nodes.has(n.id) || n.locked) continue;
    let cur = n.parent ? doc.nodes[n.parent] : undefined;
    const guard = new Set<ID>();
    while (cur && !plan.nodes.has(cur.id) && !guard.has(cur.id)) {
      guard.add(cur.id);
      cur = cur.parent ? doc.nodes[cur.parent] : undefined;
    }
    const d = cur ? delta.get(cur.id) : undefined;
    if (!d || (!d.dx && !d.dy)) continue;
    n.x += d.dx; n.y += d.dy;
    changed.push(n.id);
  }
  for (const [id, p] of plan.nodes) {
    const n = doc.nodes[id];
    if (!n || n.locked) continue;
    if (n.x === p.x && n.y === p.y && n.w === p.w && n.h === p.h) continue;
    n.x = p.x; n.y = p.y; n.w = p.w; n.h = p.h;
    changed.push(id);
  }
  for (const [id, g] of plan.edges) {
    const e: DEdge | undefined = doc.edges[id];
    if (!e || e.locked) continue;
    const same = (a: EdgeEnd, b: EdgeEnd): boolean =>
      a.node === b.node && a.port === b.port && !!a.soft === !!b.soft && !a.point;
    if (same(e.from, g.from) && same(e.to, g.to) && !e.waypoints) continue;
    e.from = g.from;
    e.to = g.to;
    // hand-dragged bends were drawn for the old arrangement; kept, they
    // would drag every connector back across the page it just left
    delete e.waypoints;
    changed.push(id);
  }
  return changed;
}

/** Crossings and overlapping runs of the drawing as routed — the conflict count. */
export const conflictsOf = (g: RoutedGeometryMetrics): number => g.crossings + g.overlaps;

export interface TidyDecision {
  plan: TidyPlan;
  before: RoutedGeometryMetrics;
  after: RoutedGeometryMetrics;
  /** false when the arrangement the user has already beats the pipeline's */
  apply: boolean;
  /** shapes and connectors the plan would change; 0 means it is already this drawing */
  changed: number;
}

/**
 * Plan the pipeline tidy and judge it against the drawing as it stands, both
 * routed the way the canvas routes them.
 *
 * The current arrangement is kept only when it is strictly better: fewer
 * conflicts, or as few and shorter. A tie on both goes to the pipeline, whose
 * drawing is the one a fresh paste of the same chart would produce.
 */
export function decidePipelineTidy(doc: Doc, opts: TidyOptions = {}): TidyDecision | { skip: PipelineSkip } {
  // both axes' imports spend from one work budget (LAYOUT-SPEED-1)
  return withImportBudget(() => decidePipelineTidyOnce(doc, opts));
}

function decidePipelineTidyOnce(doc: Doc, opts: TidyOptions): TidyDecision | { skip: PipelineSkip } {
  const planned = planPipelineTidy(doc, undefined, opts);
  if ('skip' in planned) return planned;
  const before = measureRoutedGeometry(doc);
  const trialOf = (plan: TidyPlan): { plan: TidyPlan; after: RoutedGeometryMetrics; changed: number } => {
    const trial = structuredClone(doc);
    const changed = applyTidyPlan(trial, plan).length;
    return { plan, after: measureRoutedGeometry(trial), changed };
  };
  let best = trialOf(planned.plan);
  /**
   * An undeclared direction is a guess, and on a chart the import snaked or
   * fanned out the guess is often wrong: a boustrophedon's connectors run
   * mostly *across* its reading axis, and a wide fan-out is wider than tall
   * whichever way it reads. Measured with the direction stripped from the
   * corpus, the guess alone chose the wrong axis on `git`, `fanout` and
   * `gen-flow-a`. So the other axis is laid out too, and the two are judged
   * on the routed drawing; the other axis replaces the guess only with
   * strictly fewer conflicts. A declared direction is never second-guessed (P10).
   */
  if (planned.plan.dirSource !== 'declared') {
    const other = planned.plan.dir === 'LR' ? 'TD' : 'LR';
    const alt = planPipelineTidy(doc, { dir: other, source: planned.plan.dirSource }, { ...opts, anyAxis: true });
    if (!('skip' in alt)) {
      const t = trialOf(alt.plan);
      // fewer conflicts only: on a tie the guess stands, because turning a
      // chart's reading axis for a shorter total length is not a trade a
      // reader would make (measured: it turned `tree` and `grouped` sideways)
      if (conflictsOf(t.after) < conflictsOf(best.after)) best = t;
    }
  }
  /**
   * Growth is charged too: one conflict per doubling of the drawing's area.
   * Counting conflicts alone, Tidy turned the AWS three-tier template — 1270 ×
   * 738, one crossing — into a 1272 × 2140 column with none: 2.9× the paper,
   * mostly empty, for one crossing (P10; the competitor's page proportions).
   * Only growth is charged, so a scattered drawing Tidy packs pays nothing.
   * Measured on the gallery: 2.9× is the outlier; the gains Tidy keeps grow a
   * drawing at most 1.55× (`ecommerce-erd`, 1 → 0), charged 0.63.
   */
  const areaOf = (d: Doc): number => {
    const b = contentBounds(d);
    return b ? Math.max(1, b.w * b.h) : 1;
  };
  const trial = structuredClone(doc);
  applyTidyPlan(trial, best.plan);
  // (a free 1.45× headroom before charging was tried: it let Tidy redraw the
  // cicd-pipeline template, already 0 conflicts, into a wider page with its
  // "No" outcome dropped to the bottom row — the column that template pins)
  const growth = Math.max(0, Math.log2(areaOf(trial) / areaOf(doc)));
  const cb = conflictsOf(before), ca = conflictsOf(best.after) + growth;
  // a frame drawn over a shape it does not hold is wrong, not a matter of conflicts
  // (`frameCover.ts`): fewer such shapes decides before anything else
  const coversBefore = frameCovers(doc).length, coversAfter = frameCovers(trial).length;
  const keep = coversBefore !== coversAfter ? coversAfter > coversBefore
    : cb < ca || (cb === ca && before.length < best.after.length && best.after.bends >= before.bends);
  return {
    plan: best.plan, before, after: best.after, apply: !keep && best.changed > 0, changed: best.changed,
  };
}
