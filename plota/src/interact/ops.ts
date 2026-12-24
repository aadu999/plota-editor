/**
 * Document surgery for the interaction features: splitting a connector,
 * inserting a shape between two others, swapping a shape's kind, and the two
 * structural selection queries.
 *
 * Every function mutates a `Doc` in place, so the store can run it inside one
 * `mutate()` (one undo step) and a test can run it on a plain object. None of
 * them invent geometry the renderers do not already understand: a split
 * produces two ordinary edges, so `EdgeView` and `io/exportSvg` route them
 * through the same `routeEdge` call and stay identical by construction.
 */
import type { DEdge, DNode, Doc, EdgeStyle, ID, Rect, ShapeKind, Vec } from '../engine/types';
import { uid } from '../engine/types';
import { defaultSize } from '../engine/shapes';
import type { Axis } from './geometry';

// ───────────────────────────────────────────── inserting nodes

export interface NodeSpec extends Partial<Omit<DNode, 'id'>> {
  kind: ShapeKind;
  x: number; y: number;
}

/** Add a shape the way the store's `addNode` would, minus the history frame. */
export function addNode(d: Doc, spec: NodeSpec): ID {
  const [dw, dh] = defaultSize(spec.kind);
  const id = uid('n', d);
  d.nodes[id] = {
    ...spec,
    id, kind: spec.kind,
    x: Math.round(spec.x), y: Math.round(spec.y),
    w: spec.w ?? dw, h: spec.h ?? dh,
    text: spec.text ?? '', styleKey: spec.styleKey ?? spec.kind, layer: spec.layer ?? 'base',
  };
  d.order.push(id);
  return id;
}

/**
 * Split `edgeId` in two around `nodeId`.
 *
 * The first half keeps the original edge's id, so anything already pointing at
 * it — the selection, a z override, a layer — survives. Style is carried on
 * both halves, but the two *arrowheads* are split: the original's start head
 * stays at the start and its end head at the end, and the two new inner ends
 * fall back to the style key's default. That is what stops a diamond-tailed
 * association from suddenly sprouting a second diamond in the middle.
 *
 * Waypoints are dropped: they described a route between two shapes that are no
 * longer directly connected, so keeping them would bend both halves through
 * stale geometry.
 */
export function splitEdgeWith(d: Doc, edgeId: ID, nodeId: ID): ID | null {
  const e = d.edges[edgeId];
  if (!e || !d.nodes[nodeId]) return null;
  if (e.from.node === nodeId || e.to.node === nodeId) return null;

  const tail = e.to;
  // always a fresh object per half: the two edges must not share one style
  // object, or editing the colour of one would silently repaint the other.
  const headStyle = stripKeys(e.style, ['end']);
  const tailStyle = stripKeys(e.style, ['start']);

  const secondId = uid('e', d);
  d.edges[secondId] = {
    ...e,
    id: secondId,
    from: { node: nodeId },
    to: tail,
    waypoints: undefined,
    style: tailStyle,
    // the label described the original transition; it stays on the first half
    label: undefined,
    labelPos: undefined,
  };
  e.to = { node: nodeId };
  e.waypoints = undefined;
  e.style = headStyle;
  return secondId;
}

/** A copy of `style` without `keys`, or undefined when nothing is left. */
function stripKeys(style: EdgeStyle | undefined, keys: (keyof EdgeStyle)[]): EdgeStyle | undefined {
  if (!style) return undefined;
  const out = { ...style };
  for (const k of keys) delete out[k];
  return Object.keys(out).length ? out : undefined;
}

// ───────────────────────────────────────────── insert between

/** Clear space kept either side of a shape inserted into a connector. */
export const INSERT_GAP = 40;

const centre = (n: DNode): Vec => ({ x: n.x + n.w / 2, y: n.y + n.h / 2 });

/** The edge joining `a` and `b`, in either direction. */
export function edgeBetween(d: Doc, a: ID, b: ID): DEdge | null {
  for (const e of Object.values(d.edges)) {
    if ((e.from.node === a && e.to.node === b) || (e.from.node === b && e.to.node === a)) return e;
  }
  return null;
}

/**
 * Push every shape at or past `threshold` along `axis` by `amount`.
 *
 * This is how "make room" stays predictable: the whole downstream half of the
 * drawing slides, so the shapes beyond the insertion keep their relative
 * positions and only the one gap grows.
 */
export function makeRoom(d: Doc, axis: Axis, threshold: number, amount: number, skip: Set<ID>): ID[] {
  if (amount <= 0) return [];
  const moved: ID[] = [];
  for (const n of Object.values(d.nodes)) {
    if (skip.has(n.id) || n.locked) continue;
    const at = axis === 'h' ? n.x : n.y;
    if (at < threshold - 0.5) continue;
    if (axis === 'h') n.x = Math.round(n.x + amount); else n.y = Math.round(n.y + amount);
    moved.push(n.id);
  }
  return moved;
}

export interface InsertResult {
  node: ID;
  /** the second half of the split connector */
  edge: ID;
  /** shapes pushed aside to make room */
  moved: ID[];
}

/**
 * Insert a new shape of `kind` into the connector between `aId` and `bId`,
 * rewiring the connector through it and making room if the two shapes sit too
 * close together to hold it.
 */
export function insertBetween(d: Doc, aId: ID, bId: ID, kind: ShapeKind, grid = 10): InsertResult | null {
  const a = d.nodes[aId];
  const b = d.nodes[bId];
  const edge = edgeBetween(d, aId, bId);
  if (!a || !b || !edge) return null;

  const ca = centre(a), cb = centre(b);
  const axis: Axis = Math.abs(cb.x - ca.x) >= Math.abs(cb.y - ca.y) ? 'h' : 'v';
  const [w, h] = defaultSize(kind);
  const span = axis === 'h' ? w : h;

  // the two facing edges of the gap, in run order
  const first = (axis === 'h' ? a.x < b.x : a.y < b.y) ? a : b;
  const second = first === a ? b : a;
  const lo = axis === 'h' ? first.x + first.w : first.y + first.h;
  const hi = axis === 'h' ? second.x : second.y;

  const need = span + INSERT_GAP * 2;
  const deficit = Math.max(0, need - (hi - lo));
  const moved = makeRoom(d, axis, hi, deficit, new Set([first.id]));

  const gapMid = lo + (hi - lo + deficit) / 2;
  const crossMid = axis === 'h'
    ? (ca.y + cb.y) / 2
    : (ca.x + cb.x) / 2;
  const snap = (v: number): number => (grid > 0 ? Math.round(v / grid) * grid : Math.round(v));
  const rect: Rect = axis === 'h'
    ? { x: snap(gapMid - w / 2), y: snap(crossMid - h / 2), w, h }
    : { x: snap(crossMid - w / 2), y: snap(gapMid - h / 2), w, h };

  const node = addNode(d, { kind, x: rect.x, y: rect.y, w, h, layer: a.layer });
  const second2 = splitEdgeWith(d, edge.id, node);
  if (!second2) { delete d.nodes[node]; d.order = d.order.filter((i) => i !== node); return null; }
  return { node, edge: second2, moved };
}

// ───────────────────────────────────────────── shape swap

/**
 * Change a shape's kind while keeping everything a user would expect to keep.
 *
 * Connectors are untouched — they address the node by id, so they simply
 * re-route to the new outline. Labels, body copy, badge, image and per-node
 * style overrides all stay. Position stays too: the node keeps its centre, and
 * keeps its exact box unless it is still at its old kind's default size, in
 * which case it adopts the new kind's default (a diamond at process
 * proportions reads as a mistake, not as a preserved size).
 *
 * `styleKey` is only re-pointed when it was the implicit "same as the kind"
 * key. A deliberate theme key — `accent.blue`, a named style — is a style
 * choice and survives the swap.
 */
export function swapKind(d: Doc, id: ID, kind: ShapeKind): boolean {
  const n = d.nodes[id];
  if (!n || n.kind === kind) return false;
  const [ow, oh] = defaultSize(n.kind);
  const wasDefaultSize = n.w === ow && n.h === oh;
  if (n.styleKey === n.kind) n.styleKey = kind;
  n.kind = kind;
  if (wasDefaultSize) {
    const [nw, nh] = defaultSize(kind);
    n.x = Math.round(n.x + (n.w - nw) / 2);
    n.y = Math.round(n.y + (n.h - nh) / 2);
    n.w = nw; n.h = nh;
  }
  return true;
}

// ───────────────────────────────────────────── selection queries

export interface SelectionIds { nodes: ID[]; edges: ID[] }

/**
 * The connected component reachable from `seeds`, connectors included.
 *
 * Direction is ignored — a component is what a user would trace with a finger,
 * not what a directed graph algorithm would call reachable.
 */
export function connectedIds(d: Doc, seeds: ID[]): SelectionIds {
  const adj = new Map<ID, { other: ID; edge: ID }[]>();
  for (const e of Object.values(d.edges)) {
    const a = e.from.node, b = e.to.node;
    if (!a || !b || !d.nodes[a] || !d.nodes[b]) continue;
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a)!.push({ other: b, edge: e.id });
    adj.get(b)!.push({ other: a, edge: e.id });
  }
  const seen = new Set<ID>();
  const edges = new Set<ID>();
  const queue = seeds.filter((i) => d.nodes[i]);
  queue.forEach((i) => seen.add(i));
  while (queue.length) {
    const cur = queue.shift()!;
    for (const link of adj.get(cur) ?? []) {
      edges.add(link.edge);
      if (seen.has(link.other)) continue;
      seen.add(link.other);
      queue.push(link.other);
    }
  }
  return { nodes: [...seen], edges: [...edges] };
}

export type SimilarMode = 'kind' | 'style' | 'both';

/** The style traits a person would call "looks the same". */
const STYLE_TRAITS = [
  'fill', 'fillFlat', 'stroke', 'strokeWidth', 'strokeStyle', 'radius',
  'color', 'fontSize', 'fontWeight', 'shadow',
] as const;

/** Signature used by `similarIds`. Exported so a test can pin its shape. */
export function styleSignature(n: DNode): string {
  const s = n.style ?? {};
  const parts = STYLE_TRAITS.map((k) => `${k}=${s[k] ?? ''}`);
  return `${n.styleKey ?? n.kind}|${parts.join(',')}`;
}

/**
 * Every shape matching the selection's kind, style, or both.
 *
 * Hidden shapes never match: they cannot be seen, so they cannot look alike,
 * and pulling them into a selection about to be restyled is a trap.
 */
export function similarIds(d: Doc, seeds: ID[], mode: SimilarMode = 'both'): ID[] {
  const list = seeds.map((i) => d.nodes[i]).filter(Boolean) as DNode[];
  if (!list.length) return [];
  const kinds = new Set(list.map((n) => n.kind));
  const sigs = new Set(list.map(styleSignature));
  const out: ID[] = [];
  for (const id of d.order) {
    const n = d.nodes[id];
    if (!n || n.hidden) continue;
    const kindOk = kinds.has(n.kind);
    const styleOk = sigs.has(styleSignature(n));
    const hit = mode === 'kind' ? kindOk : mode === 'style' ? styleOk : kindOk && styleOk;
    if (hit) out.push(id);
  }
  return out;
}
