/**
 * Edge connection / data-flow animation contracts, causal stage sequencer,
 * and CSS keyframes.
 *
 * Pure, DOM-free module shared between Canvas (`EdgeView.tsx`), SVG export
 * (`exportSvg.ts`), serialization (`serialize.ts`), and the MCP server so
 * flow playback is byte-identical across surfaces and respects
 * `prefers-reduced-motion`.
 */
import type { DEdge, DNode, Doc, EdgeFlow, EdgeStyle, ID, Theme } from '../engine/types';

export const FLOW_MODES: readonly EdgeFlow[] = ['off', 'comet', 'dash', 'pulse', 'packets'] as const;
export const DOC_FLOW_MODES: readonly Exclude<EdgeFlow, 'off'>[] = ['comet', 'dash', 'pulse', 'packets'] as const;

/**
 * Comet colours by step: vivid, distinct neighbours, readable on a white page
 * and on a dark one. The interactive walkthrough (`io/htmlViewer.ts`) uses the
 * same list, so a step has one colour on the canvas and in the exported page.
 */
export const FLOW_SPECTRUM = ['#06B6D4', '#3B82F6', '#8B5CF6', '#D946EF', '#F43F5E', '#F59E0B', '#10B981'] as const;

/** The comet colour for a step: the spectrum unless the document asks for each connector's own colour. */
export function flowHue(stage: number, palette: 'spectrum' | 'edge' | undefined, edgeColour: string): string {
  if (palette === 'edge') return edgeColour;
  const n = FLOW_SPECTRUM.length;
  return FLOW_SPECTRUM[((Math.round(stage) % n) + n) % n];
}

/** Hard cap on simultaneous animated edge overlays to protect GPU compositing on 1000+ edge graphs. */
export const MAX_ANIMATED_EDGES = 250;

/** Seconds between consecutive causal stages in sequential flow mode. */
export const FLOW_STEP_SEC = 1.0;

export function isValidEdgeFlow(v: unknown): v is EdgeFlow {
  return typeof v === 'string' && (FLOW_MODES as readonly string[]).includes(v);
}

export function isValidDocFlow(v: unknown): v is Exclude<EdgeFlow, 'off'> {
  return typeof v === 'string' && (DOC_FLOW_MODES as readonly string[]).includes(v);
}

/**
 * Precedence:
 *   1. per-edge `edge.style?.flow` (`'off'` suppresses document-level flow)
 *   2. theme class `theme.edge[styleKey]?.flow`
 *   3. document-level `doc.flow`
 *   4. `'off'`
 */
export function resolveEdgeFlow(
  edge: Pick<DEdge, 'style' | 'styleKey'>,
  theme?: Pick<Theme, 'edge'>,
  doc?: Pick<Doc, 'flow'>,
): EdgeFlow {
  const edgeFlow = edge.style?.flow;
  if (edgeFlow && isValidEdgeFlow(edgeFlow)) return edgeFlow;
  const key = edge.styleKey ?? 'default';
  const themeFlow = theme?.edge?.[key]?.flow ?? theme?.edge?.default?.flow;
  if (themeFlow && isValidEdgeFlow(themeFlow)) return themeFlow;
  if (doc?.flow && isValidDocFlow(doc.flow)) return doc.flow;
  return 'off';
}

export function isBidirectionalEdge(s: Pick<EdgeStyle, 'start' | 'end'>): boolean {
  return !!s.start && s.start !== 'none' && !!s.end && s.end !== 'none';
}

export function isReturnEdge(e: Pick<DEdge, 'styleKey'>): boolean {
  return e.styleKey === 'retry' || e.styleKey === 'return';
}

const ROOT_KINDS = new Set(['start', 'actor']);
/** Who a story usually starts from when the drawing has no start shape. */
const ENTRY_TEXT = /\b(user|users|customer|client|browser|visitor|person|people|operator|admin|actor|mobile|web app|frontend|front[- ]end|internet|request|trigger|source|input|start|begin)\b/i;
/** "1", "1.", "(2)", "Step 3", "3)" or "①" at the start of a connector label. */
const NUMBERED_LABEL = /^\s*(?:step\s*)?[([]?\s*(\d{1,3})\s*(?:[.):\]]|\s|$)/i;
const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';

/** The number a connector's label starts with, or null. */
export function edgeStepNumber(e: Pick<DEdge, 'label' | 'meta'>): number | null {
  const lbl = (e.label ?? '').trim();
  if (!lbl) return null;
  const c = CIRCLED.indexOf(lbl[0]);
  if (c >= 0) return c + 1;
  const m = NUMBERED_LABEL.exec(lbl);
  return m ? Number(m[1]) : null;
}

type FlowDoc = Pick<Doc, 'nodes' | 'edges' | 'order'> & { meta?: Doc['meta'] };

const LIFE = new Set(['lifeline', 'activation']);
const lifelineCache = new WeakMap<object, DNode[]>();
function lifelinesOf(nodes: Doc['nodes']): DNode[] {
  let l = lifelineCache.get(nodes);
  if (!l) { l = Object.values(nodes).filter((n) => LIFE.has(n.kind) && !n.hidden); lifelineCache.set(nodes, l); }
  return l;
}

/**
 * A connector end that is only a point: an invisible junction a slide builder
 * pins the arrow to (the deck engine draws every arrow between two such
 * anchors, on the edge of the cards it joins). It is not part of the story;
 * the shape it sits on is.
 */
export function isAnchorNode(n: Pick<DNode, 'kind' | 'style'> | undefined): boolean {
  if (!n || n.kind !== 'junction') return false;
  const s = n.style;
  return s?.opacity === 0 || (s?.fill === 'none' && (s?.stroke === 'none' || s?.strokeWidth === 0));
}

/** Does the shape paint anything of its own (a fill or a line), rather than only hold text? */
function paintsBody(n: DNode): boolean {
  const s = n.style;
  if (!s) return true;
  if (s.opacity === 0) return false;
  const fill = s.fill !== 'none' && s.fill !== 'transparent';
  const line = s.stroke !== 'none' && s.stroke !== 'transparent' && s.strokeWidth !== 0;
  return fill || line;
}

const SLIDE_FRAME = (n: DNode) => (n.meta as { role?: string } | undefined)?.role === 'slide-frame';
/** Kinds a point on a slide never belongs to. */
const NOT_A_HOST = new Set(['junction', 'lifeline', 'activation', 'text', 'line', 'chart']);

/**
 * The shape a point sits on (or within `slack` of its edge): the smallest
 * visible one, never the slide's own frame. Undefined when it is in the open.
 */
export function shapeAtPoint(doc: Pick<Doc, 'nodes'>, p: { x: number; y: number }, slack = 7): ID | undefined {
  let best: DNode | undefined;
  let area = Infinity;
  for (const n of Object.values(doc.nodes)) {
    if (n.hidden || NOT_A_HOST.has(n.kind) || SLIDE_FRAME(n) || !paintsBody(n)) continue;
    if (p.x < n.x - slack || p.x > n.x + n.w + slack || p.y < n.y - slack || p.y > n.y + n.h + slack) continue;
    const a = Math.max(1, n.w * n.h);
    if (a < area) { area = a; best = n; }
  }
  return best?.id;
}

/**
 * The words a shape stands for: its own text, else the text a slide builder
 * laid over it as a separate, unpainted holder (deck cards are a painted body
 * with the title on top). Empty when it has none.
 */
export function shapeLabel(doc: Pick<Doc, 'nodes'>, id: ID): string {
  const n = doc.nodes[id];
  if (!n) return '';
  const own = (n.text ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  if (own) return own;
  const inside = Object.values(doc.nodes)
    .filter((t) => t.id !== id && !t.hidden && (t.text ?? '').trim() && !paintsBody(t)
      && t.x >= n.x - 2 && t.y >= n.y - 2 && t.x + t.w <= n.x + n.w + 2 && t.y + t.h <= n.y + n.h + 2)
    .sort((a, b) => a.y - b.y || a.x - b.x);
  return inside.map((t) => (t.text ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()).join(' · ');
}

/**
 * The shapes a connector joins, as the flow reads it. A sequence message may
 * be attached to a lifeline or drawn as a free line between two points over
 * lifelines (the code editor's sequences are); either way it belongs to the
 * actor heading that lifeline. `row` marks a message, which plays and is
 * framed by its own line rather than by the actors. An end pinned to an
 * invisible anchor (`isAnchorNode`: every arrow a deck slide draws) belongs to
 * the lifeline or the card the anchor sits on, so a slide's architecture and
 * its sequence play step by step like any diagram, not all at once.
 */
export function flowEnds(doc: Pick<Doc, 'nodes'>, e: Pick<DEdge, 'from' | 'to'>): { from?: ID; to?: ID; row: boolean } {
  const lifelineAt = (p: { x: number; y: number }): ID | undefined => {
    const lifelines = lifelinesOf(doc.nodes);
    let best: ID | undefined, bd = 16;
    for (const n of lifelines) {
      const d = Math.abs(n.x + n.w / 2 - p.x);
      if (d < bd && p.y >= n.y - 24 && p.y <= n.y + n.h + 24) { bd = d; best = n.id; }
    }
    return best;
  };
  const at = (end: DEdge['from']): ID | undefined => {
    if (end.node) {
      const n = doc.nodes[end.node];
      if (!isAnchorNode(n)) return end.node;
      const p = { x: n!.x + n!.w / 2, y: n!.y + n!.h / 2 };
      return lifelineAt(p) ?? shapeAtPoint(doc, p) ?? end.node;
    }
    const p = end.point;
    if (!p) return undefined;
    return lifelineAt(p);
  };
  const owner = (id?: ID): ID | undefined => {
    const n = id ? doc.nodes[id] : undefined;
    if (!n || !LIFE.has(n.kind)) return id;
    let up = n;
    for (let hop = 0; up.parent && LIFE.has(up.kind) && hop < 4; hop++) up = doc.nodes[up.parent] ?? up;
    if (!LIFE.has(up.kind)) return up.id;
    // no parent: the shape standing on top of the lifeline (its painted head before a text holder over it)
    const cx = n.x + n.w / 2;
    const head = Object.values(doc.nodes)
      .filter((h) => !LIFE.has(h.kind) && !h.hidden && !isAnchorNode(h) && Math.abs(h.x + h.w / 2 - cx) <= Math.max(12, h.w / 4) && h.y + h.h <= n.y + 40)
      .sort((a, b) => (b.y + b.h - (a.y + a.h)) || (Number(paintsBody(b)) - Number(paintsBody(a))))[0];
    return head?.id ?? n.id;
  };
  const a = at(e.from), b = at(e.to);
  const life = (id?: ID) => !!id && LIFE.has(doc.nodes[id]?.kind ?? '');
  return { from: owner(a), to: owner(b), row: life(a) || life(b) };
}

/** Where a message sits down the page: its own line, not the actors it joins. */
function messageY(doc: Pick<Doc, 'nodes'>, e: DEdge): number {
  const seq = e.meta?.seq;
  if (typeof seq === 'number') return seq * 1e6;
  if (e.waypoints?.length) return e.waypoints[0].y;
  if (e.from.point) return e.from.point.y;
  const n = e.from.node ? doc.nodes[e.from.node] : undefined;
  return n ? n.y + n.h / 2 : 0;
}

/**
 * Compute the causal step (`0, 1, 2, ...`) of every connector, reading the
 * drawing the way a person would explain it:
 *
 * - A connector's own `style.flowStage` always wins.
 * - Sequence diagrams play message by message, top to bottom (replies too:
 *   a reply is a step of the conversation, not an error path).
 * - When most connectors are numbered ("1. Login", "Step 2", "③") the numbers
 *   set the order; unnumbered ones follow the step that reaches their source.
 * - Otherwise the story starts at the entry points (a start shape, an actor,
 *   a user / client / browser...; else any shape nothing points into, in
 *   reading order) and walks forward. A shape waits for all its inputs
 *   (longest path). A loop back to an earlier shape, and a retry / return /
 *   fail connector, plays as soon as its source is reached, beside that
 *   shape's other branches. Parts of the drawing the main story never reaches
 *   (monitoring, logging) play after it rather than over it.
 * - Branches leaving one shape fire together: they are one step.
 */
export function computeFlowStages(
  doc: FlowDoc,
): { stages: Map<ID, number>; maxStage: number; cycleSec: number } {
  const rows = new Set<ID>();
  const rowAt = new Map<ID, number>();
  // every connector with its ends resolved to the shapes the story is about
  const edges = Object.values(doc.edges).filter((e) => !e.hidden).map((e) => {
    rowAt.set(e.id, messageY(doc, e));
    const f = flowEnds(doc, e);
    if (f.row) rows.add(e.id);
    return { ...e, from: { ...e.from, node: f.from }, to: { ...e.to, node: f.to } };
  });
  const stages = new Map<ID, number>();
  if (!edges.length) return { stages, maxStage: 0, cycleSec: flowCycleSec(0) };

  const pinned = (e: DEdge) =>
    typeof e.style?.flowStage === 'number' && Number.isFinite(e.style.flowStage) && e.style.flowStage >= 0;
  const finish = () => {
    let max = 0;
    for (const e of edges) {
      if (pinned(e)) stages.set(e.id, Math.round(e.style!.flowStage!));
      if (!stages.has(e.id)) stages.set(e.id, 0);
      max = Math.max(max, stages.get(e.id)!);
    }
    return { stages, maxStage: max, cycleSec: flowCycleSec(max) };
  };

  // ── sequence diagram: rows top to bottom ──────────────────────────────
  if (rows.size >= 2 && rows.size >= edges.length / 2) {
    const rowY = (e: DEdge) => rowAt.get(e.id) ?? 0;
    rankInto(stages, edges, rowY);
    return finish();
  }

  // ── numbered connectors ───────────────────────────────────────────────
  const numbered = edges.filter((e) => edgeStepNumber(e) !== null);
  if (numbered.length >= 2 && numbered.length >= edges.length / 2) {
    rankInto(stages, numbered, (e) => edgeStepNumber(e)!);
    // an unnumbered connector plays one step after whatever reaches its source
    const reach = new Map<ID, number>();
    for (const e of numbered) {
      const t = e.to.node;
      if (t) reach.set(t, Math.max(reach.get(t) ?? -1, stages.get(e.id)!));
    }
    for (const e of edges) {
      if (stages.has(e.id)) continue;
      const r = e.from.node ? reach.get(e.from.node) : undefined;
      stages.set(e.id, r === undefined ? 0 : r + 1);
    }
    return finish();
  }

  // ── graph: entry points forward ───────────────────────────────────────
  const trailing = (e: DEdge) => isReturnEdge(e) || e.styleKey === 'fail';
  const forward = edges.filter((e) => e.from.node && e.to.node && e.from.node !== e.to.node && !trailing(e));
  const out = new Map<ID, DEdge[]>();
  const inDeg = new Map<ID, number>();
  const nodeIds: ID[] = [];
  const seen = new Set<ID>();
  const addNode = (id: ID) => { if (!seen.has(id)) { seen.add(id); nodeIds.push(id); } };
  for (const e of forward) {
    addNode(e.from.node!); addNode(e.to.node!);
    (out.get(e.from.node!) ?? out.set(e.from.node!, []).get(e.from.node!)!).push(e);
    inDeg.set(e.to.node!, (inDeg.get(e.to.node!) ?? 0) + 1);
  }

  // reading order follows the drawing's main direction
  let dx = 0, dy = 0;
  const centre = (id: ID) => {
    const n = doc.nodes[id];
    return n ? { x: n.x + n.w / 2, y: n.y + n.h / 2 } : { x: 0, y: 0 };
  };
  for (const e of forward) {
    const a = centre(e.from.node!), b = centre(e.to.node!);
    dx += Math.abs(b.x - a.x); dy += Math.abs(b.y - a.y);
  }
  const horizontal = dx > dy;
  const rank = new Map(doc.order.map((id, i) => [id, i]));
  nodeIds.sort((a, b) => {
    const p = centre(a), q = centre(b);
    const [pa, pb, qa, qb] = horizontal ? [p.x, p.y, q.x, q.y] : [p.y, p.x, q.y, q.x];
    if (Math.abs(pa - qa) > 24) return pa - qa;
    if (Math.abs(pb - qb) > 24) return pb - qb;
    return (rank.get(a) ?? 0) - (rank.get(b) ?? 0);
  });

  const isEntry = (id: ID) => {
    const n = doc.nodes[id];
    if (!n) return false;
    if (ROOT_KINDS.has(n.kind)) return true;
    return (inDeg.get(id) ?? 0) === 0 && ENTRY_TEXT.test(`${n.text ?? ''} ${n.image?.alt ?? ''} ${n.image && !n.image.src.startsWith('data:') ? n.image.src : ''}`);
  };
  const sources = nodeIds.filter((id) => (inDeg.get(id) ?? 0) === 0);
  let primary = nodeIds.filter(isEntry);
  if (!primary.length) primary = sources;
  if (!primary.length && nodeIds.length) primary = [nodeIds[0]];

  const depth = new Map<ID, number>();
  const backEdges = new Set<ID>();
  let base = 0;
  // one pass per wave of entry points: the main story, then side stories
  const wave = (seeds: ID[]) => {
    const fresh = seeds.filter((id) => !depth.has(id));
    if (!fresh.length) return;
    // which forward edges are reachable from these seeds and new to this wave,
    // with loops (an edge back to a shape still on the walk) set aside
    const reached = new Set<ID>();
    const waveEdges: DEdge[] = [];
    const state = new Map<ID, 1 | 2>();
    for (const s of fresh) {
      if (state.has(s)) continue;
      const stack: Array<[ID, number]> = [[s, 0]];
      state.set(s, 1); reached.add(s);
      while (stack.length) {
        const top = stack[stack.length - 1];
        const list = out.get(top[0]) ?? [];
        if (top[1] >= list.length) { state.set(top[0], 2); stack.pop(); continue; }
        const e = list[top[1]++];
        const v = e.to.node!;
        if (stages.has(e.id) || backEdges.has(e.id)) continue;
        if (state.get(v) === 1) { backEdges.add(e.id); continue; }
        waveEdges.push(e);
        if (depth.has(v) || state.has(v)) continue; // an earlier wave's shape: stop there
        state.set(v, 1); reached.add(v);
        stack.push([v, 0]);
      }
    }
    // longest path over this wave's acyclic edges (Kahn)
    const indeg = new Map<ID, number>();
    const succ = new Map<ID, DEdge[]>();
    for (const e of waveEdges) {
      if (depth.has(e.to.node!)) continue; // into an earlier wave: no push-back
      indeg.set(e.to.node!, (indeg.get(e.to.node!) ?? 0) + 1);
    }
    for (const e of waveEdges) (succ.get(e.from.node!) ?? succ.set(e.from.node!, []).get(e.from.node!)!).push(e);
    const local = new Map<ID, number>();
    const queue = [...reached].filter((id) => !(indeg.get(id) ?? 0));
    for (const id of queue) local.set(id, base);
    for (let h = 0; h < queue.length; h++) {
      const u = queue[h];
      for (const e of succ.get(u) ?? []) {
        const v = e.to.node!;
        if (depth.has(v)) continue;
        local.set(v, Math.max(local.get(v) ?? 0, local.get(u)! + 1));
        const left = (indeg.get(v) ?? 1) - 1;
        indeg.set(v, left);
        if (left === 0) queue.push(v);
      }
    }
    let max = base - 1;
    for (const e of waveEdges) {
      const s = local.get(e.from.node!) ?? depth.get(e.from.node!) ?? base;
      stages.set(e.id, s);
      max = Math.max(max, s);
    }
    for (const [id, d] of local) depth.set(id, d);
    base = max + 1;
  };

  wave(primary);
  // shapes the story never reached: other sources first, then whatever is left (closed loops)
  for (const s of sources) wave([s]);
  for (const id of nodeIds) wave([id]);

  // A loop back (to a shape earlier on the walk) and a retry / return / fail
  // connector play the moment their source is reached, beside its other
  // branches: "No → back to Validate" fires with "Yes → Ship", the way a
  // person explains a decision. The loop replays with the whole story.
  for (const e of edges) {
    if (stages.has(e.id) || pinned(e)) continue;
    const d = e.from.node ? depth.get(e.from.node) : undefined;
    stages.set(e.id, d ?? base);
  }
  return finish();
}

/** Dense rank of `key` (equal keys share a step) into `stages`. */
function rankInto(stages: Map<ID, number>, edges: DEdge[], key: (e: DEdge) => number) {
  const keys = [...new Set(edges.map(key))].sort((a, b) => a - b);
  const at = new Map(keys.map((k, i) => [k, i]));
  for (const e of edges) stages.set(e.id, at.get(key(e))!);
}

/** Seconds a comet takes to cross one connector; the step after it waits for it to land. */
export const FLOW_TRAVEL_SEC = 0.8;
/** The pause, with the whole path lit, before the story replays. */
export const FLOW_HOLD_SEC = 1.6;

export function flowCycleSec(maxStage: number): number {
  return Number(((maxStage + 1) * FLOW_STEP_SEC + FLOW_HOLD_SEC).toFixed(2));
}

export type FlowSeqPart = 'trail' | 'head' | 'ripple' | 'spark' | 'wire' | 'pkt' | 'pulse' | 'on';

/**
 * Keyframes for one step plan. Fixed percentages can't work: the loop grows
 * with the number of steps while a comet's flight must not, or a long story
 * has five comets in the air at once. So each plan gets its own keyframes
 * (named by its step count), where a flight is exactly `FLOW_TRAVEL_SEC` and
 * step `k` starts `k * FLOW_STEP_SEC` in. The lit wire is per step: it lights
 * when its comet leaves and stays lit to the end of the loop, so the path
 * builds up step by step and the whole story resets together.
 */
export function flowSeqCss(plan: { maxStage: number; cycleSec: number }): string {
  const C = plan.cycleSec, N = plan.maxStage, T = FLOW_TRAVEL_SEC;
  const p = (t: number) => `${Math.max(0, Math.min(100, (t / C) * 100)).toFixed(2)}%`;
  const id = `dg-fs${N}`;
  const L: string[] = [
    `@keyframes ${id}-trail{0%{stroke-dashoffset:26;opacity:0}${p(0.06)}{opacity:.85}${p(T)}{stroke-dashoffset:-100;opacity:.85}${p(T + 0.14)}{stroke-dashoffset:-100;opacity:0}100%{stroke-dashoffset:-100;opacity:0}}`,
    `@keyframes ${id}-head{0%{stroke-dashoffset:4;opacity:0}${p(0.05)}{opacity:1}${p(T)}{stroke-dashoffset:-122;opacity:1}${p(T + 0.08)}{stroke-dashoffset:-122;opacity:0}100%{stroke-dashoffset:-122;opacity:0}}`,
    `@keyframes ${id}-ripple{0%,${p(T - 0.05)}{r:2px;opacity:0;stroke-width:2.4px}${p(T)}{r:3px;opacity:.9}${p(T + 0.6)}{r:20px;opacity:0;stroke-width:.6px}100%{r:20px;opacity:0}}`,
    `@keyframes ${id}-spark{0%,${p(T - 0.04)}{opacity:0;r:0px}${p(T + 0.02)}{opacity:1;r:4.5px}${p(T + 0.34)}{opacity:0;r:1px}100%{opacity:0;r:0px}}`,
    `@keyframes ${id}-pkt{0%{stroke-dashoffset:0;opacity:0}${p(0.04)}{opacity:1}${p(T)}{stroke-dashoffset:-100;opacity:1}${p(T + 0.06)}{stroke-dashoffset:-100;opacity:0}100%{stroke-dashoffset:-100;opacity:0}}`,
    `@keyframes ${id}-pulse{0%{stroke-dashoffset:24;opacity:0}${p(0.05)}{opacity:.45}${p(T)}{stroke-dashoffset:-100;opacity:.45}${p(T + 0.08)}{stroke-dashoffset:-100;opacity:0}100%{stroke-dashoffset:-100;opacity:0}}`,
  ];
  for (let k = 0; k <= N; k++) {
    const t0 = k * FLOW_STEP_SEC;
    // a marching dash shows only while its step plays
    L.push(`@keyframes ${id}-on-${k}{0%,${p(t0)}{opacity:0}${p(t0 + 0.08)}{opacity:.72}${p(t0 + T + 0.25)}{opacity:.72}${p(t0 + T + 0.45)}{opacity:0}100%{opacity:0}}`);
    L.push(`@keyframes ${id}-wire-${k}{0%,${p(t0)}{opacity:0}${p(t0 + 0.12)}{opacity:.6}${p(t0 + T + 0.2)}{opacity:.38}${p(C - 0.4)}{opacity:.38}100%{opacity:0}}`);
  }
  return L.join('\n');
}

/** The animation a part of step `stage` runs under `plan` (inline-style values). */
export function flowSeqAnim(
  plan: { maxStage: number; cycleSec: number },
  part: FlowSeqPart,
  stage: number,
): { animationName: string; animationDuration: string; animationDelay: string } {
  const id = `dg-fs${plan.maxStage}`;
  return part === 'wire' || part === 'on'
    ? { animationName: `${id}-${part}-${stage}`, animationDuration: `${plan.cycleSec}s`, animationDelay: '0s' }
    : { animationName: `${id}-${part}`, animationDuration: `${plan.cycleSec}s`, animationDelay: `${(stage * FLOW_STEP_SEC).toFixed(2)}s` };
}

/** `flowSeqAnim` as a CSS declaration list, for the SVG export. */
export function flowSeqAnimCss(plan: { maxStage: number; cycleSec: number }, part: FlowSeqPart, stage: number): string {
  const a = flowSeqAnim(plan, part, stage);
  return `animation-name:${a.animationName};animation-duration:${a.animationDuration};animation-delay:${a.animationDelay}`;
}

/**
 * Flow played by hand (the presenter's click steps, the HTML deck): the
 * connectors of steps already told stay lit (`dg-step-wire`), the step just
 * reached sends its comets once (`dg-step-trail`, `dg-step-head`) and ripples
 * where they land, later steps wait. Shared by the canvas and the HTML deck.
 */
export const FLOW_STEP_CSS = `
@keyframes dg-step-trail{0%{stroke-dashoffset:26;opacity:0}6%{opacity:.85}86%{stroke-dashoffset:-100;opacity:.85}100%{stroke-dashoffset:-100;opacity:0}}
@keyframes dg-step-head{0%{stroke-dashoffset:4;opacity:0}5%{opacity:1}88%{stroke-dashoffset:-122;opacity:1}100%{stroke-dashoffset:-122;opacity:0}}
@keyframes dg-step-wire{0%{opacity:0}100%{opacity:.62}}
@keyframes dg-step-ripple{0%,78%{r:2px;opacity:0;stroke-width:2.4px}82%{r:3px;opacity:.9}100%{r:22px;opacity:0;stroke-width:.6px}}
@keyframes dg-step-dash{from{stroke-dashoffset:0}to{stroke-dashoffset:-16}}
@keyframes dg-step-pulse{0%{stroke-dashoffset:24;opacity:0}8%{opacity:.5}80%{stroke-dashoffset:-100;opacity:.5}100%{stroke-dashoffset:-100;opacity:0}}
@keyframes dg-step-pkt{0%{stroke-dashoffset:0;opacity:0}6%{opacity:1}90%{stroke-dashoffset:-100;opacity:1}100%{stroke-dashoffset:-100;opacity:0}}
.dg-step-trail{stroke-dasharray:26 100;filter:blur(3px);animation:dg-step-trail 1s cubic-bezier(.45,.05,.35,1) both;pointer-events:none}
.dg-step-head{stroke-dasharray:4 122;animation:dg-step-head 1s cubic-bezier(.45,.05,.35,1) both;pointer-events:none}
.dg-step-wire{opacity:.5;pointer-events:none}
.dg-step-wire.now{animation:dg-step-wire .5s ease-out both}
.dg-step-ripple{fill:none;animation:dg-step-ripple 1.25s ease-out both;pointer-events:none}
.dg-step-dash{stroke-dasharray:5 11;stroke-opacity:.8;animation:dg-step-dash .9s linear infinite;pointer-events:none}
.dg-step-pulse{stroke-dasharray:24 100;stroke-opacity:.9;animation:dg-step-pulse 1.5s linear infinite;pointer-events:none}
.dg-step-pkt{stroke-dasharray:.1 99.9;animation:dg-step-pkt 1.3s linear infinite;pointer-events:none}
@media (prefers-reduced-motion: reduce){.dg-step-trail,.dg-step-head,.dg-step-ripple,.dg-step-dash,.dg-step-pulse,.dg-step-pkt{display:none}.dg-step-wire.now{animation:none;opacity:.62}}
`;

/**
 * One stroke the presenter lays over a connector while it steps the flow by
 * hand: its class, its width (`max(min, w × mul + add)`), its ink (`hue`: the
 * step's colour, `edge`: the connector's own, `white`, `gap`: the dash's gap
 * colour) and whether it is measured in `pathLength=100`.
 */
export interface FlowStepMark { cls: string; add: number; mul?: number; min?: number; ink: 'hue' | 'edge' | 'white' | 'gap'; len?: boolean }

/**
 * What a connector of flow style `style` shows when the presenter steps the
 * flow by hand, in the style's own manner: a comet runs once (the step's hue),
 * a dash marches, a pulse glows along, packets travel (the connector's own
 * colour) — `now` for the step just reached, else the lit wire a told step
 * keeps. `ripple`: a ring at the arrow's end (comet). The canvas (`EdgeView`)
 * and the HTML deck draw the same list.
 */
export function flowStepMarks(style: EdgeFlow, now: boolean): { marks: FlowStepMark[]; ripple: boolean } {
  const hueWire = style === 'comet' || style === 'off';
  const wire: FlowStepMark = { cls: `dg-step-wire${now ? ' now' : ''}`, add: 1.2, ink: hueWire ? 'hue' : 'edge' };
  if (!now) return { marks: [wire], ripple: false };
  switch (style) {
    case 'dash':
      return { marks: [wire, { cls: 'dg-step-dash', add: 0, ink: 'gap' }], ripple: false };
    case 'pulse':
      return { marks: [wire, { cls: 'dg-step-pulse', add: 2.6, ink: 'edge', len: true }], ripple: false };
    case 'packets':
      return { marks: [wire, { cls: 'dg-step-pkt', add: 0, mul: 2.3, min: 4.5, ink: 'edge', len: true }], ripple: false };
    default:
      return {
        marks: [wire,
          { cls: 'dg-step-trail', add: 8, ink: 'hue', len: true },
          { cls: 'dg-step-head', add: 3.2, ink: 'hue', len: true },
          { cls: 'dg-step-head', add: 0, mul: 0.55, min: 1, ink: 'white', len: true }],
        ripple: true,
      };
  }
}

/** A step mark's stroke width on a connector of width `w`. */
export const stepMarkWidth = (m: FlowStepMark, w: number): number => Math.max(m.min ?? 0, w * (m.mul ?? 1) + m.add);

/** Where a connector of step `stage` stands when the presenter is at step `at`. */
export function flowStepState(stage: number, at: number): 'done' | 'now' | 'later' {
  return stage < at ? 'done' : stage === at ? 'now' : 'later';
}

/** Shared CSS keyframes + reduced-motion + gesture-pause rules for Canvas & SVG export. */
export const FLOW_KEYFRAMES_CSS = `
@keyframes dg-flow-dash {
  from { stroke-dashoffset: 0; }
  to   { stroke-dashoffset: -16; }
}
@keyframes dg-flow-pulse {
  from { stroke-dashoffset: 24; }
  to   { stroke-dashoffset: -76; }
}
@keyframes dg-flow-pkt {
  from { stroke-dashoffset: 0; }
  to   { stroke-dashoffset: -33.333; }
}
@keyframes dg-flow-pkt-seq {
  0%   { stroke-dashoffset: 0; opacity: 0; }
  5%   { opacity: 1; }
  35%  { stroke-dashoffset: -100; opacity: 1; }
  40%  { stroke-dashoffset: -100; opacity: 0; }
  100% { stroke-dashoffset: -100; opacity: 0; }
}
@keyframes dg-flow-pulse-seq {
  0%   { stroke-dashoffset: 24; opacity: 0; }
  6%   { opacity: 0.45; }
  36%  { stroke-dashoffset: -100; opacity: 0.45; }
  42%  { stroke-dashoffset: -100; opacity: 0; }
  100% { stroke-dashoffset: -100; opacity: 0; }
}
@keyframes dg-flow-pkt-rev {
  from { stroke-dashoffset: -50; }
  to   { stroke-dashoffset: 0; }
}
.dg-flow-dash {
  stroke-dasharray: 5 11;
  animation: dg-flow-dash 0.9s linear infinite;
  pointer-events: none;
}
.dg-flow-pulse {
  stroke-dasharray: 24 76;
  animation: dg-flow-pulse 1.5s linear infinite;
  pointer-events: none;
}
.dg-flow-pkt {
  stroke-dasharray: 0.1 33.233;
  animation: dg-flow-pkt 1.6s linear infinite;
  pointer-events: none;
}
.dg-flow-pkt-seq {
  stroke-dasharray: 0.1 99.9;
  animation: dg-flow-pkt-seq 3.6s linear infinite;
  animation-fill-mode: backwards;
  pointer-events: none;
}
.dg-flow-pulse-seq {
  stroke-dasharray: 24 100;
  animation: dg-flow-pulse-seq 3.6s linear infinite;
  animation-fill-mode: backwards;
  pointer-events: none;
}
.dg-flow-pkt-rev {
  stroke-dasharray: 0.1 49.9;
  animation: dg-flow-pkt-rev 2.1s linear infinite;
  animation-delay: -0.9s;
  pointer-events: none;
}
.dg-flow-bidir {
  animation-direction: alternate;
  animation-timing-function: ease-in-out;
}
.dg-flow-ret {
  animation-duration: 2.3s;
  opacity: 0.6;
}
/* comet: a glowing trail with a bright head, a ripple where it lands */
@keyframes dg-flow-comet-trail {
  0%   { stroke-dashoffset: 26; opacity: 0; }
  4%   { opacity: 0.8; }
  34%  { stroke-dashoffset: -100; opacity: 0.8; }
  40%  { stroke-dashoffset: -100; opacity: 0; }
  100% { stroke-dashoffset: -100; opacity: 0; }
}
@keyframes dg-flow-comet-head {
  0%   { stroke-dashoffset: 4; opacity: 0; }
  4%   { opacity: 1; }
  34%  { stroke-dashoffset: -122; opacity: 1; }
  38%  { stroke-dashoffset: -122; opacity: 0; }
  100% { stroke-dashoffset: -122; opacity: 0; }
}
@keyframes dg-flow-ripple {
  0%, 30% { r: 2px; opacity: 0; stroke-width: 2.4px; }
  33%     { r: 3px; opacity: 0.9; }
  52%     { r: 18px; opacity: 0; stroke-width: 0.6px; }
  100%    { r: 18px; opacity: 0; }
}
@keyframes dg-flow-spark {
  0%, 31% { opacity: 0; r: 0px; }
  34%     { opacity: 1; r: 4.5px; }
  46%     { opacity: 0; r: 1px; }
  100%    { opacity: 0; r: 0px; }
}
@keyframes dg-flow-wire {
  0%   { opacity: 0; }
  6%   { opacity: 0.5; }
  36%  { opacity: 0.32; }
  56%  { opacity: 0; }
  100% { opacity: 0; }
}
@keyframes dg-flow-comet-trail-free { from { stroke-dashoffset: 26; } to { stroke-dashoffset: -100; } }
@keyframes dg-flow-comet-head-free  { from { stroke-dashoffset: 4; }  to { stroke-dashoffset: -122; } }
.dg-flow-comet-trail {
  stroke-dasharray: 26 100;
  animation: dg-flow-comet-trail 3.6s cubic-bezier(.45,.05,.35,1) infinite backwards;
  filter: blur(3px);
  pointer-events: none;
}
.dg-flow-comet-head {
  stroke-dasharray: 4 122;
  animation: dg-flow-comet-head 3.6s cubic-bezier(.45,.05,.35,1) infinite backwards;
  pointer-events: none;
}
.dg-flow-comet-trail.dg-flow-free { animation: dg-flow-comet-trail-free 1.9s cubic-bezier(.45,.05,.35,1) infinite; opacity: 0.8; }
.dg-flow-comet-head.dg-flow-free  { animation: dg-flow-comet-head-free 1.9s cubic-bezier(.45,.05,.35,1) infinite; }
.dg-flow-wire { animation: dg-flow-wire 3.6s ease-out infinite backwards; opacity: 0; pointer-events: none; }
.dg-flow-ripple { fill: none; animation: dg-flow-ripple 3.6s ease-out infinite backwards; pointer-events: none; }
.dg-flow-spark  { animation: dg-flow-spark 3.6s ease-out infinite backwards; pointer-events: none; }
.dg-scene[data-gesturing="true"] .dg-flow-wire,
body.dg-flow-paused .dg-flow-wire,
.dg-scene[data-gesturing="true"] .dg-flow-comet-trail,
.dg-scene[data-gesturing="true"] .dg-flow-comet-head,
.dg-scene[data-gesturing="true"] .dg-flow-ripple,
.dg-scene[data-gesturing="true"] .dg-flow-spark,
body.dg-flow-paused .dg-flow-comet-trail,
body.dg-flow-paused .dg-flow-comet-head,
body.dg-flow-paused .dg-flow-ripple,
body.dg-flow-paused .dg-flow-spark,
.dg-scene[data-gesturing="true"] .dg-flow-dash,
.dg-scene[data-gesturing="true"] .dg-flow-pulse,
.dg-scene[data-gesturing="true"] .dg-flow-pkt,
.dg-scene[data-gesturing="true"] .dg-flow-pkt-seq,
.dg-scene[data-gesturing="true"] .dg-flow-pulse-seq,
.dg-scene[data-gesturing="true"] .dg-flow-pkt-rev,
body.dg-flow-paused .dg-flow-dash,
body.dg-flow-paused .dg-flow-pulse,
body.dg-flow-paused .dg-flow-pkt,
body.dg-flow-paused .dg-flow-pkt-seq,
body.dg-flow-paused .dg-flow-pulse-seq,
body.dg-flow-paused .dg-flow-pkt-rev {
  animation-play-state: paused;
}
@media (prefers-reduced-motion: reduce) {
  .dg-flow-wire,
  .dg-flow-comet-trail,
  .dg-flow-comet-head,
  .dg-flow-ripple,
  .dg-flow-spark,
  .dg-flow-dash,
  .dg-flow-pulse,
  .dg-flow-pkt,
  .dg-flow-pkt-seq,
  .dg-flow-pulse-seq,
  .dg-flow-pkt-rev {
    animation: none !important;
    opacity: 0 !important;
  }
}
`;
