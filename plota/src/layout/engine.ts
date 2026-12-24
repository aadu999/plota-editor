/**
 * The layout half of the geometry engine.
 *
 * One entry point, `runLayout`, does the whole job:
 *
 *   1. read the drawing        `infer.ts` turns the existing arrangement into
 *                              soft preferences and a direction hint
 *   2. choose                  `choose.ts` picks the algorithm from the graph's
 *                              shape unless the caller named one
 *   3. recurse into containers each container lays its own children out with
 *                              its own algorithm and is then resized to fit,
 *                              bottom-up, so nesting composes
 *   4. refine                  `constraints.ts` projects hard constraints and
 *                              damps in the soft ones
 *   5. score                   `metrics.ts` measures the candidate; the best
 *                              scoring candidate wins
 *   6. anchor                  the winner is translated back onto the old
 *                              drawing's centre, so nothing teleports
 *
 * Everything is pure: a `LayoutGraph` in, a `LayoutResult` out. `graph.ts`
 * adapts a `Doc` to it and back; the routing half consumes `result.hints`.
 */
import { circular } from './algorithms/circular.ts';
import { force } from './algorithms/force.ts';
import { grid, orthogonal } from './algorithms/grid.ts';
import { layered } from './algorithms/layered.ts';
import { radial } from './algorithms/radial.ts';
import { swimlane, timeline } from './algorithms/swimlane.ts';
import type { Lane } from './algorithms/swimlane.ts';
import { tree } from './algorithms/tree.ts';
import { chooseAlgorithm, classify, LANE_KINDS } from './choose.ts';
import { refine } from './constraints.ts';
import { inferIntent } from './infer.ts';
import { hierarchyOf } from './hierarchy.ts';
import { measure } from './metrics.ts';
import { tidyInPlace } from './tidy.ts';
import type {
  AlgorithmName, BranchingOptions, Direction, HardConstraint, LayoutEdge, LayoutGraph, LayoutHints, LayoutNode,
  LayoutOptions, LayoutResult, LayoutStrategy, Placement, SoftPreference, SpacingOptions,
} from './types.ts';
import { DEFAULT_OPTIONS, DEFAULT_SPACING } from './types.ts';

/**
 * How much a candidate that keeps the user's arrangement is worth over one
 * that discards it. Same size as the identity bias: preserving what someone
 * drew is worth about a point of score, not ten.
 */
const TIDY_BIAS = 1.5;

const rankAxisOf = (d: Direction): 'x' | 'y' => (d === 'right' || d === 'left' ? 'x' : 'y');

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());
/** Graphs smaller than this ignore `budgetMs` (timing must not change the result). */
const BUDGETED_NODES = 150;

interface LevelInput {
  nodes: LayoutNode[];
  edges: LayoutEdge[];
  algorithm: AlgorithmName;
  direction: Direction;
  spacing: SpacingOptions;
  originX: number;
  originY: number;
  seedOrder?: Map<string, number>;
  lanes?: Lane[];
  seed: number;
  warmStart: boolean;
  /** coordinates along the rank for `layered` (M21) */
  coordinates?: 'balanced' | 'relaxed';
  /** decision-aware layering for `layered` (M22) */
  branching?: BranchingOptions;
}

interface LevelOutput {
  placements: Placement[];
  rank: Record<string, number>;
  order: Record<string, number>;
  /** lane frames, when the swimlane algorithm produced them */
  laneRects?: Placement[];
}

/** Run one flat level. Every branch returns boxes in the same coordinate frame. */
export function layoutLevel(input: LevelInput): LevelOutput {
  const base = {
    nodes: input.nodes,
    edges: input.edges,
    spacing: input.spacing,
    originX: input.originX,
    originY: input.originY,
  };
  switch (input.algorithm) {
    case 'layered': {
      const r = layered({ ...base, direction: input.direction, seedOrder: input.seedOrder, coordinates: input.coordinates, branching: input.branching });
      return { placements: r.placements, rank: r.rank, order: r.order };
    }
    case 'orthogonal': {
      const r = orthogonal({ ...base, direction: input.direction });
      return { placements: r.placements, rank: r.rank, order: r.order };
    }
    case 'tree': {
      const r = tree({ ...base, direction: input.direction });
      return { placements: r.placements, rank: r.rank, order: r.order };
    }
    case 'radial': {
      const r = radial(base);
      return { placements: r.placements, rank: r.rank, order: {} };
    }
    case 'circular': {
      const r = circular(base);
      const order: Record<string, number> = {};
      r.order.forEach((id, i) => { order[id] = i; });
      return { placements: r.placements, rank: {}, order };
    }
    case 'grid': {
      const r = grid(base);
      return { placements: r.placements, rank: r.rank, order: r.order };
    }
    case 'swimlane': {
      const lanes = input.lanes ?? [];
      if (!lanes.length) {
        const r = layered({ ...base, direction: input.direction, seedOrder: input.seedOrder, coordinates: input.coordinates, branching: input.branching });
        return { placements: r.placements, rank: r.rank, order: r.order };
      }
      const r = swimlane({ ...base, lanes, direction: input.direction });
      return { placements: r.placements, rank: r.rank, order: r.order, laneRects: r.laneRects };
    }
    case 'timeline': {
      const r = timeline({ ...base, direction: input.direction });
      return { placements: r.placements, rank: r.rank, order: r.order };
    }
    case 'force':
    default: {
      const r = force({ ...base, seed: input.seed, warmStart: input.warmStart });
      return { placements: r.placements, rank: {}, order: {} };
    }
  }
}

// ───────────────────────────────────────────── containers

/** Lift an edge onto the level that owns both of its ends. */
function liftEdges(edges: LayoutEdge[], owner: Map<string, string>, level: Set<string>): LayoutEdge[] {
  const out: LayoutEdge[] = [];
  const seen = new Set<string>();
  for (const e of edges) {
    const a = climb(e.from, owner, level);
    const b = climb(e.to, owner, level);
    if (!a || !b || a === b) continue;
    const k = `${a} ${b}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(e.weight === undefined ? { id: e.id, from: a, to: b } : { id: e.id, from: a, to: b, weight: e.weight });
  }
  return out;
}

function climb(id: string, owner: Map<string, string>, level: Set<string>): string | null {
  let cur: string | undefined = id;
  const guard = new Set<string>();
  while (cur && !guard.has(cur)) {
    if (level.has(cur)) return cur;
    guard.add(cur);
    cur = owner.get(cur);
  }
  return null;
}

/**
 * The graph the top level of a container-aware run actually places.
 *
 * This is not the same graph the caller handed in, and the difference is the
 * whole reason a nested diagram used to be laid out as the wrong shape: with
 * `containerAware` on, the top level is a handful of *frames* with the edges
 * between them lifted onto them, while the graph as a whole is dominated by
 * the leaves inside those frames. Classifying the leaves and then placing the
 * frames picked, for the bundled Kubernetes template, a radial layout for a
 * page of three grouped blocks — a hub-and-spoke reading of a grouping.
 */
export function topLevelGraph(graph: LayoutGraph): LayoutGraph {
  const { children, byId } = hierarchyOf(graph);
  const owner = new Map<string, string>();
  for (const n of graph.nodes) if (n.parent && byId.has(n.parent)) owner.set(n.id, n.parent);
  const top = children.get('') ?? [];
  const level = new Set(top.map((n) => n.id));
  return { nodes: top, edges: liftEdges(graph.edges, owner, level) };
}

// ───────────────────────────────────────────── main

export function runLayout(graph: LayoutGraph, options: LayoutOptions = {}): LayoutResult {
  const t0 = now();
  const opt = { ...DEFAULT_OPTIONS, ...stripUndefined(options) };
  const inferred = opt.preserveIntent
    ? inferIntent(graph)
    : { preferences: [], direction: null, spacing: {}, seedOrder: new Map<string, number>(), notes: [] };
  const spacing: SpacingOptions = {
    ...DEFAULT_SPACING,
    ...(opt.preserveIntent ? inferred.spacing : {}),
    ...stripUndefined(options.spacing ?? {}),
  };

  const hintDir = options.direction ?? inferred.direction ?? undefined;
  const choice = chooseAlgorithm(opt.containerAware ? topLevelGraph(graph) : graph, hintDir ?? null);
  const named = options.algorithm && options.algorithm !== 'auto' ? options.algorithm : null;
  const direction: Direction = options.direction ?? (named ? (inferred.direction ?? DEFAULT_OPTIONS.direction) : choice.direction);

  const soft: SoftPreference[] = [...inferred.preferences, ...(options.preferences ?? [])];
  const hard: HardConstraint[] = [...(options.constraints ?? [])];
  if (opt.respectLocks) {
    for (const n of graph.nodes) if (n.locked) hard.push({ type: 'pin', id: n.id });
  }
  for (const n of graph.nodes) {
    if (n.parent && graph.nodes.some((p) => p.id === n.parent && p.container)) {
      hard.push({ type: 'inContainer', id: n.id, container: n.parent });
    }
  }

  const origin = new Map(graph.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
  const page = options.page;
  const before = measure({
    nodes: graph.nodes,
    edges: graph.edges,
    axis: direction === 'right' || direction === 'left' ? 'x' : 'y',
    page,
  });

  const perpendicular: Direction =
    direction === 'down' || direction === 'up' ? 'right' : 'down';
  /**
   * Candidates the run scores against each other. Besides the classifier's pick
   * and its runner-up, a very wide or very tall layout is worth re-running on
   * the other axis: a 12:1 strip is unreadable on a page whatever its crossing
   * count, and turning it costs one more pass.
   */
  const topContainers = graph.nodes.filter((n) => n.container && !n.parent).length;
  const candidates: { algorithm: AlgorithmName; direction: Direction }[] = named
    ? [{ algorithm: named, direction }]
    : [
      { algorithm: choice.algorithm, direction },
      ...(choice.alternative && choice.alternative !== choice.algorithm
        ? [{ algorithm: choice.alternative, direction }] : []),
      // A page made of several large frames is a page of blocks, not a flow:
      // ranking them produces a strip a mile wide, packing them does not.
      ...(topContainers >= 3 && choice.algorithm !== 'grid' && choice.algorithm !== 'swimlane'
        ? [{ algorithm: 'grid' as AlgorithmName, direction }] : []),
    ];

  let best: {
    placements: Placement[]; hints: LayoutHints; after: ReturnType<typeof measure>;
    violations: string[]; rated: number;
    strategy: LayoutStrategy;
    /** a candidate that is already sitting on the old drawing must not be slid */
    anchored?: boolean;
  } | null = null;
  const tryCandidate = (algorithm: AlgorithmName, dir: Direction, candidateIndex: number): void => {
    // once the budget is spent the first candidate stands; a big document gets
    // one good layout rather than a frozen tab. The budget is wall-clock, so it
    // only applies to documents big enough to need it: below that every
    // candidate is always scored, and the same input lays out the same way
    // however loaded the machine is.
    if (best && graph.nodes.length >= BUDGETED_NODES && now() - t0 > opt.budgetMs) return;
    const run = placeAll(graph, {
      algorithm, direction: dir, spacing, opt, seedOrder: inferred.seedOrder, coordinates: options.coordinates, branching: options.branching,
    });
    const refined = refine({
      nodes: graph.nodes,
      placements: run.placements,
      hard,
      soft,
      spacing,
      origin,
      // the refinement loop is the quadratic part; a big document gets fewer,
      // stronger passes rather than a frozen tab
      passes: graph.nodes.length > 300 ? 3 : 6,
    });
    const positioned = refined.placements;
    const after = measure({
      nodes: graph.nodes,
      edges: graph.edges,
      positions: positioned,
      axis: dir === 'right' || dir === 'left' ? 'x' : 'y',
      page,
    });
    /**
     * A rebuild that hangs off the page, or that introduces an overlap or a
     * child outside its frame, is not a candidate at any score.
     *
     * The aggregate score cannot see these on its own: measured on
     * `microservices-queue`, the grid rebuild scored 68.3 against the hand
     * layout's 67.7 — a 0.6 point "win" — while page fit fell 1 → 0.451 and
     * overlaps went 0 → 5, growing an 1148×1116 drawing to 866×2386. Those are
     * exactly the three regressions `tests/tidyQuality.test.mjs` forbids over
     * the whole gallery, so the engine enforces them instead of hoping the
     * weighted score happens to. Only for an automatic run: naming an
     * algorithm or passing constraints is a request for that layout.
     */
    if (!named && !(options.constraints ?? []).length && (
      after.pageFit < before.pageFit - 1e-9
      || after.overlaps > before.overlaps
      || after.containerViolations > before.containerViolations
    )) return;
    // the classifier's first pick wins ties and near-ties: it is the shape the
    // diagram actually *is*, and a runner-up has to be clearly better to win
    const rated = after.score - refined.violations.length * 4 + (candidateIndex === 0 ? 4 : 0);
    if (!best || rated > best.rated) {
      best = {
        rated,
        strategy: 'algorithm',
        placements: positioned,
        hints: {
          algorithm,
          direction: dir,
          rankAxis: dir === 'right' || dir === 'left' ? 'x' : 'y',
          rank: run.rank,
          order: run.order,
          spacing,
        },
        after,
        violations: refined.violations,
      };
    }
  };

  /**
   * "Leave it alone" is a candidate too.
   *
   * A diagram that someone has already laid out by hand can easily be better
   * than anything an algorithm will produce for it, and a Tidy Up that makes a
   * good diagram worse is the single thing users hate most about auto layout.
   * So the current arrangement is scored on the same scale as the algorithms,
   * with a small bias in its favour, and it wins if it deserves to.
   */
  const tryIdentity = (): void => {
    // Naming an algorithm, or passing constraints, is a request to *change*
    // something - "leave it alone" is not on the table then. Locks and
    // container membership need no check: the drawing satisfies its own.
    if (named || (options.constraints ?? []).length) return;
    const rated = before.score + 1.5;
    if (best && rated <= best.rated) return;
    best = {
      rated,
      strategy: 'unchanged',
      placements: graph.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y, w: n.w, h: n.h })),
      hints: {
        algorithm: named ?? choice.algorithm,
        direction,
        rankAxis: direction === 'right' || direction === 'left' ? 'x' : 'y',
        rank: {},
        order: {},
        spacing,
      },
      after: before,
      violations: [],
    };
  };

  /**
   * "Keep this arrangement and clean up the details" is a candidate too.
   *
   * On a diagram that is already arranged — a page of frames with cards in
   * them — this is what the user means by Tidy Up, and no algorithm can
   * express it, because they all rebuild the arrangement from the connectors.
   * It is scored on the same scale as the rest and only wins if it earns it.
   */
  const tryTidy = (): void => {
    if (named || (options.constraints ?? []).length) return;
    const placements = tidyInPlace(graph, spacing);
    const rated = measure({
      nodes: graph.nodes, edges: graph.edges, positions: placements, axis: rankAxisOf(direction), page,
    });
    if (best && rated.score + TIDY_BIAS <= best.rated) return;
    // it has to beat leaving the drawing alone, or it is movement for nothing
    if (rated.score <= before.score) return;
    best = {
      rated: rated.score + TIDY_BIAS,
      placements,
      hints: {
        algorithm: choice.algorithm,
        direction,
        rankAxis: rankAxisOf(direction),
        rank: {},
        order: {},
        spacing,
      },
      after: rated,
      violations: [],
      anchored: true,
      strategy: 'tidied',
    };
  };

  candidates.forEach((c, i) => tryCandidate(c.algorithm, c.direction, i));
  /**
   * Turning a strip onto its other axis is a last resort, and it is only ours
   * to take when nobody asked for an axis.
   *
   * The guard used to be `!named` alone, which reads as "the caller did not
   * pick an algorithm" and was taken to mean "the caller expressed no opinion".
   * It does not: `direction` is a separate option, and a caller that names one
   * has expressed the only opinion that this branch overturns. Measured on a
   * four-node `flowchart LR` chain, `layoutDoc(doc, { algorithm: 'auto',
   * direction: 'right' })` returned `hints.direction === 'down'` and vertical
   * coordinates — the chain is 13.4:1 across, the perpendicular re-run scores
   * 99.5 against 98.0, and the explicit `right` loses. Asking for left-to-right
   * and getting top-to-bottom is not a better layout, it is the wrong answer.
   *
   * So the rescue now fires only when the axis was left to us. A caller that
   * wants the strip turned can omit `direction` and get exactly the old
   * behaviour; a caller that names one is obeyed. Aspect is still worth fixing
   * for a pinned axis, but by folding the flow *within* that axis rather than
   * by rotating it — which is a different pass, not this one.
   */
  const axisWasOurs = options.direction === undefined;
  if (!named && axisWasOurs && best
      && (best as { after: { aspect: number } }).after.aspect > 3.5) {
    tryCandidate(candidates[0].algorithm, perpendicular, 1);
  }
  tryTidy();
  tryIdentity();

  const chosen = best!;
  // A pinned or locked shape is already an anchor - sliding the whole result to
  // match the old centroid would drag it off its pin, so the two are exclusive.
  const hasPins = hard.some((c) => c.type === 'pin');
  if (opt.anchorToOriginal && !hasPins && !chosen.anchored) anchor(chosen.placements, origin);

  let moved = 0;
  let drift = 0;
  for (const p of chosen.placements) {
    const o = origin.get(p.id);
    if (!o) continue;
    if (o.x !== p.x || o.y !== p.y) moved++;
    drift += Math.hypot(p.x - o.x, p.y - o.y);
  }

  let after = measure({
    nodes: graph.nodes,
    edges: graph.edges,
    positions: chosen.placements,
    axis: chosen.hints.rankAxis,
    page,
  });

  /**
   * The last guarantee: an automatic Tidy Up never hands back something that
   * scores worse than what it was given. Candidates are scored before the final
   * translation, and rounding there can cost a fraction of a point; rather than
   * pretend that cannot happen, the run checks the number it actually reports
   * and falls back to the drawing it was given. A caller who *named* an
   * algorithm or passed constraints asked for a change, and gets one.
   */
  if (!named && !(options.constraints ?? []).length && after.score < before.score) {
    chosen.placements = graph.nodes.map((n) => ({ id: n.id, x: n.x, y: n.y, w: n.w, h: n.h }));
    chosen.violations = [];
    chosen.strategy = 'unchanged';
    after = before;
    moved = 0;
    drift = 0;
  }

  return {
    positions: chosen.placements,
    // a run that moved nothing is "unchanged" whichever candidate produced it
    strategy: moved ? chosen.strategy : 'unchanged',
    hints: chosen.hints,
    before,
    after,
    moved,
    drift: chosen.placements.length ? Math.round(drift / chosen.placements.length) : 0,
    violations: chosen.violations,
    elapsedMs: Math.round(now() - t0),
  };
}

interface PlaceArgs {
  algorithm: AlgorithmName;
  direction: Direction;
  spacing: SpacingOptions;
  opt: typeof DEFAULT_OPTIONS;
  seedOrder: Map<string, number>;
  coordinates?: 'balanced' | 'relaxed';
  branching?: BranchingOptions;
}

/**
 * Bottom-up over the container tree: children first, then the container is
 * resized to hold them, then the level above places the containers as boxes.
 */
function placeAll(graph: LayoutGraph, args: PlaceArgs): {
  placements: Placement[]; rank: Record<string, number>; order: Record<string, number>;
} {
  const { children, byId } = hierarchyOf(graph);
  const owner = new Map<string, string>();
  for (const n of graph.nodes) if (n.parent && byId.has(n.parent)) owner.set(n.id, n.parent);

  const sized = new Map<string, { w: number; h: number }>();
  const inner = new Map<string, Placement[]>();
  const rankOut: Record<string, number> = {};
  const orderOut: Record<string, number> = {};

  const depthOf = (id: string): number => {
    let d = 0;
    let cur = owner.get(id);
    const guard = new Set<string>();
    while (cur && !guard.has(cur)) { d++; guard.add(cur); cur = owner.get(cur); }
    return d;
  };
  const containers = graph.nodes.filter((n) => n.container && (children.get(n.id)?.length ?? 0) > 0);
  containers.sort((a, b) => depthOf(b.id) - depthOf(a.id));      // deepest first

  const runLevel = (levelNodes: LayoutNode[], key: string, laneOverride?: Lane[]): LevelOutput => {
    const set = new Set(levelNodes.map((n) => n.id));
    const edges = liftEdges(graph.edges, owner, set);
    const boxes = levelNodes.map((n) => {
      const s = sized.get(n.id);
      return s ? { ...n, w: s.w, h: s.h } : n;
    });
    const laneNodes = boxes.filter((n) => n.container && LANE_KINDS.has(n.kind ?? ''));
    const lanes: Lane[] = laneOverride ?? laneNodes.map((l) => ({
      id: l.id,
      members: (children.get(l.id) ?? []).map((c) => c.id),
    }));
    // a container picks the algorithm that suits *its* contents
    const sub: LayoutGraph = { nodes: boxes, edges };
    const algorithm = key === '' || laneOverride
      ? args.algorithm
      : (args.opt.containerAware ? chooseAlgorithm(sub, args.direction).algorithm : args.algorithm);
    return layoutLevel({
      nodes: boxes,
      edges,
      algorithm: algorithm === 'swimlane' && !lanes.length ? 'layered' : algorithm,
      direction: args.direction,
      spacing: args.spacing,
      originX: 0,
      originY: 0,
      seedOrder: args.seedOrder,
      lanes,
      seed: args.opt.seed,
      warmStart: args.opt.preserveIntent,
      coordinates: args.coordinates,
      branching: args.branching,
    });
  };

  if (args.opt.containerAware) {
    for (const c of containers) {
      const kids = children.get(c.id) ?? [];
      const out = runLevel(kids, c.id);
      const pad = args.spacing.padding;
      const head = args.spacing.headerHeight;
      const x0 = Math.min(...out.placements.map((p) => p.x));
      const y0 = Math.min(...out.placements.map((p) => p.y));
      const x1 = Math.max(...out.placements.map((p) => p.x + p.w));
      const y1 = Math.max(...out.placements.map((p) => p.y + p.h));
      const local = out.placements.map((p) => ({ ...p, x: p.x - x0 + pad, y: p.y - y0 + pad + head }));
      inner.set(c.id, local);
      sized.set(c.id, {
        w: Math.max(140, Math.round(x1 - x0 + pad * 2)),
        h: Math.max(90, Math.round(y1 - y0 + pad * 2 + head)),
      });
      Object.assign(rankOut, out.rank);
      Object.assign(orderOut, out.order);
    }
  }

  /**
   * Lanes are the one container that is *not* laid out independently: the whole
   * point of a swimlane diagram is that the flow crosses lanes, so ranking has
   * to see every lane's contents at once. So when the top-level algorithm is
   * swimlane, the lane contents are flattened up into the top level and the
   * lane frames come back sized by the algorithm.
   */
  const laneFrames = graph.nodes.filter((n) => n.container && LANE_KINDS.has(n.kind ?? '') && !n.parent);
  const swimlaneRun = args.algorithm === 'swimlane' && laneFrames.length >= 2;

  let top: LayoutNode[];
  if (!args.opt.containerAware) top = graph.nodes;
  else if (swimlaneRun) {
    const laneIds = new Set(laneFrames.map((l) => l.id));
    top = graph.nodes.filter((n) => !laneIds.has(n.id) && (!n.parent || laneIds.has(n.parent)));
    for (const l of laneFrames) inner.delete(l.id);
  } else top = children.get('') ?? [];
  const topOut = runLevel(top, '', swimlaneRun
    ? laneFrames.map((l) => ({ id: l.id, members: (children.get(l.id) ?? []).map((c) => c.id) }))
    : undefined);
  Object.assign(rankOut, topOut.rank);
  Object.assign(orderOut, topOut.order);

  const placements: Placement[] = [];
  const emit = (list: Placement[], dx: number, dy: number): void => {
    for (const p of list) {
      const abs = { id: p.id, x: Math.round(p.x + dx), y: Math.round(p.y + dy), w: p.w, h: p.h };
      placements.push(abs);
      const kids = inner.get(p.id);
      if (kids) emit(kids, abs.x, abs.y);
    }
  };
  // swimlane frames come back sized by the algorithm, not by their contents
  if (topOut.laneRects?.length) {
    const laneById = new Map(topOut.laneRects.map((l) => [l.id, l]));
    for (const p of topOut.placements) {
      const frame = laneById.get(p.id);
      if (frame) { p.x = frame.x; p.y = frame.y; p.w = frame.w; p.h = frame.h; }
    }
    for (const frame of topOut.laneRects) {
      if (!topOut.placements.some((p) => p.id === frame.id)) topOut.placements.push({ ...frame });
    }
  }
  emit(topOut.placements, 0, 0);

  // anything the hierarchy walk never reached (orphaned parent ids) keeps its spot
  const done = new Set(placements.map((p) => p.id));
  for (const n of graph.nodes) {
    if (!done.has(n.id)) placements.push({ id: n.id, x: n.x, y: n.y, w: n.w, h: n.h });
  }
  return { placements, rank: rankOut, order: orderOut };
}

/** Slide the whole result so its centre matches the drawing it replaced. */
function anchor(placements: Placement[], origin: Map<string, { x: number; y: number }>): void {
  const pts = placements.filter((p) => origin.has(p.id));
  if (!pts.length) return;
  let dx = 0;
  let dy = 0;
  for (const p of pts) {
    const o = origin.get(p.id)!;
    dx += o.x - p.x;
    dy += o.y - p.y;
  }
  dx = Math.round(dx / pts.length);
  dy = Math.round(dy / pts.length);
  // a result that already sits where the drawing sat is left exactly alone -
  // including one that the user deliberately placed against the page edge
  if (dx === 0 && dy === 0) return;
  // never push the diagram off the top-left of the page
  const minX = Math.min(...placements.map((p) => p.x)) + dx;
  const minY = Math.min(...placements.map((p) => p.y)) + dy;
  if (minX < 40) dx += 40 - minX;
  if (minY < 40) dy += 40 - minY;
  for (const p of placements) { p.x += dx; p.y += dy; }
}

function stripUndefined<T extends object>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const k of Object.keys(o) as (keyof T)[]) if (o[k] !== undefined) out[k] = o[k];
  return out;
}

export { classify, hierarchyOf };
