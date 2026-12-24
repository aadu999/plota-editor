/**
 * Pure geometry + structure helpers for grouping, rotation, multi-select
 * scaling, and lock/visibility resolution.
 *
 * Everything here is a *pure function*: it takes plain data (node maps, arrays,
 * layers) and returns plain data. Nothing imports the store, nothing touches
 * React. That keeps it unit-testable from `node:test` and keeps the canvas free
 * of geometry maths.
 */
import type { DEdge, DNode, ID, Layer, Rect, ShapeKind, Vec } from './types';

export type NodeMap = Record<ID, DNode>;

// ───────────────────────────────────────────────────────── containers

/** Shape kinds that accept children when something is dropped on them. */
export const CONTAINER_KINDS: ShapeKind[] = ['group', 'lane', 'plane', 'fragment'];
const CONTAINER_SET = new Set<string>(CONTAINER_KINDS);

export const isContainerKind = (k: ShapeKind | string): boolean => CONTAINER_SET.has(k);
export const isContainer = (n: DNode | undefined | null): boolean => !!n && isContainerKind(n.kind);

/** Padding a new group leaves around its members. */
export const GROUP_PADDING = 18;

// ───────────────────────────────────────────────────────── hierarchy

/** Direct children of `id`, in document order when an order array is given. */
export function childIdsOf(nodes: NodeMap, id: ID, order?: ID[]): ID[] {
  const ids = order ? order.filter((i) => nodes[i]) : Object.keys(nodes);
  return ids.filter((i) => nodes[i]?.parent === id);
}

/**
 * Every descendant of `id`, depth-first, cycle-safe. `includeSelf` prepends the
 * root. A malformed document with a parent cycle yields each node once.
 */
export function collectSubtree(nodes: NodeMap, id: ID, includeSelf = false): ID[] {
  const out: ID[] = [];
  const seen = new Set<ID>([id]);
  const walk = (pid: ID): void => {
    for (const key of Object.keys(nodes)) {
      if (nodes[key]?.parent !== pid || seen.has(key)) continue;
      seen.add(key);
      out.push(key);
      walk(key);
    }
  };
  walk(id);
  return includeSelf ? [id, ...out] : out;
}

/** Chain of ancestors from the immediate parent upward. Cycle-safe. */
export function ancestorIds(nodes: NodeMap, id: ID): ID[] {
  const out: ID[] = [];
  const seen = new Set<ID>([id]);
  let cur = nodes[id]?.parent;
  while (cur && nodes[cur] && !seen.has(cur)) {
    seen.add(cur);
    out.push(cur);
    cur = nodes[cur].parent;
  }
  return out;
}

export const isDescendantOf = (nodes: NodeMap, id: ID, ancestor: ID): boolean =>
  ancestorIds(nodes, id).includes(ancestor);

/** True when setting `parent` on `id` would create a cycle. */
export const wouldCycle = (nodes: NodeMap, id: ID, parent: ID | null | undefined): boolean =>
  !!parent && (parent === id || isDescendantOf(nodes, parent, id));

/**
 * Drop any id whose ancestor is also selected. Dragging a container and one of
 * its children must move that child exactly once, not twice.
 */
export function topLevelSelection(nodes: NodeMap, ids: ID[]): ID[] {
  const set = new Set(ids);
  return ids.filter((i) => !ancestorIds(nodes, i).some((a) => set.has(a)));
}

/**
 * The full set of nodes a drag of `ids` moves: the top-level members of the
 * selection plus every descendant, each listed exactly once.
 */
export function expandSelection(nodes: NodeMap, ids: ID[]): ID[] {
  const out: ID[] = [];
  const seen = new Set<ID>();
  for (const id of topLevelSelection(nodes, ids)) {
    for (const i of collectSubtree(nodes, id, true)) {
      if (!seen.has(i)) { seen.add(i); out.push(i); }
    }
  }
  return out;
}

// ───────────────────────────────────────────────────────── boxes

export const rectOfNode = (n: DNode): Rect => ({ x: n.x, y: n.y, w: n.w, h: n.h });

export function bboxOf(rects: Rect[]): Rect | null {
  if (!rects.length) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const r of rects) {
    x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export const padRect = (r: Rect, p: number): Rect =>
  ({ x: r.x - p, y: r.y - p, w: r.w + p * 2, h: r.h + p * 2 });

export const rectContains = (outer: Rect, inner: Rect): boolean =>
  inner.x >= outer.x && inner.y >= outer.y &&
  inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;

export const rectsOverlap = (a: Rect, b: Rect): boolean =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

export const pointInRect = (r: Rect, p: Vec): boolean =>
  p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;

/** Smallest rect containing both. */
export function unionRect(a: Rect, b: Rect): Rect {
  const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.w, b.x + b.w), y1 = Math.max(a.y + a.h, b.y + b.h);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The bounding box a new group around `ids` should take. */
export function groupBBox(nodes: NodeMap, ids: ID[], padding = GROUP_PADDING): Rect | null {
  const rects = ids.map((i) => nodes[i]).filter(Boolean).map(rotatedBounds);
  const b = bboxOf(rects);
  return b ? roundRect(padRect(b, padding)) : null;
}

export const roundRect = (r: Rect): Rect =>
  ({ x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) });

// ───────────────────────────────────────────────────────── rotation

export const DEG = Math.PI / 180;
export const centreOfRect = (r: Rect): Vec => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** Rotate `p` around `c` by `deg` degrees (clockwise, SVG convention). */
export function rotatePoint(p: Vec, c: Vec, deg: number): Vec {
  const a = deg * DEG, cos = Math.cos(a), sin = Math.sin(a);
  const dx = p.x - c.x, dy = p.y - c.y;
  return { x: c.x + dx * cos - dy * sin, y: c.y + dx * sin + dy * cos };
}

/** Degrees of the vector c→p, 0 = pointing up (12 o'clock), clockwise positive. */
export function angleOf(c: Vec, p: Vec): number {
  return normalizeAngle(Math.atan2(p.x - c.x, c.y - p.y) / DEG);
}

export function normalizeAngle(deg: number): number {
  const d = deg % 360;
  return d < 0 ? d + 360 : d;
}

/** Nearest multiple of `step`, normalised to [0,360). */
export const snapAngle = (deg: number, step = 15): number =>
  step > 0 ? normalizeAngle(Math.round(deg / step) * step) : normalizeAngle(deg);

/** Signed shortest difference b-a, in (-180,180]. */
export function angleDelta(a: number, b: number): number {
  let d = (b - a) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

/** Axis-aligned bounds of a node once its own `rotation` is applied. */
export function rotatedBounds(n: DNode): Rect {
  if (!n.rotation) return rectOfNode(n);
  const c = centreOfRect(n);
  const pts = [
    { x: n.x, y: n.y }, { x: n.x + n.w, y: n.y },
    { x: n.x + n.w, y: n.y + n.h }, { x: n.x, y: n.y + n.h },
  ].map((p) => rotatePoint(p, c, n.rotation!));
  return bboxOf(pts.map((p) => ({ x: p.x, y: p.y, w: 0, h: 0 })))!;
}

/** A document point expressed in the node's own un-rotated frame. */
export const localPoint = (n: DNode, p: Vec): Vec =>
  n.rotation ? rotatePoint(p, centreOfRect(n), -n.rotation) : p;

/** Hit-test that respects the rotated frame rather than the AABB. */
export const hitTestNode = (n: DNode, p: Vec, slop = 0): boolean => {
  const q = localPoint(n, p);
  return q.x >= n.x - slop && q.x <= n.x + n.w + slop &&
         q.y >= n.y - slop && q.y <= n.y + n.h + slop;
};

export interface RotationPatch { x: number; y: number; rotation: number }

/**
 * Rotate a whole selection about `centre` by `delta` degrees: each node's own
 * rotation increases by delta and its centre orbits the pivot. Rotating a
 * single node about its own centre therefore only changes `rotation`.
 */
export function rotationPlan(
  nodes: NodeMap, ids: ID[], centre: Vec, delta: number,
): Record<ID, RotationPatch> {
  const out: Record<ID, RotationPatch> = {};
  for (const id of ids) {
    const n = nodes[id];
    if (!n) continue;
    const c = rotatePoint(centreOfRect(n), centre, delta);
    out[id] = {
      x: Math.round((c.x - n.w / 2) * 100) / 100,
      y: Math.round((c.y - n.h / 2) * 100) / 100,
      rotation: normalizeAngle((n.rotation ?? 0) + delta),
    };
  }
  return out;
}

// ───────────────────────────────────────────────────────── scaling

/** Map a rect from the `from` box into the `to` box, proportionally. */
export function scaleRect(r: Rect, from: Rect, to: Rect): Rect {
  const sx = from.w === 0 ? 1 : to.w / from.w;
  const sy = from.h === 0 ? 1 : to.h / from.h;
  return {
    x: to.x + (r.x - from.x) * sx,
    y: to.y + (r.y - from.y) * sy,
    w: r.w * sx,
    h: r.h * sy,
  };
}

/**
 * New rects for every node in `ids` when the box `from` becomes `to`.
 * Used for both multi-select scaling and container resize.
 */
export function scalePlan(
  nodes: NodeMap, ids: ID[], from: Rect, to: Rect, minW = 8, minH = 8,
): Record<ID, Rect> {
  const origs: Record<ID, Rect> = {};
  for (const id of ids) if (nodes[id]) origs[id] = rectOfNode(nodes[id]);
  return scaleRectsPlan(origs, from, to, minW, minH);
}

/** Same as `scalePlan` but from a snapshot of rects taken at gesture start. */
export function scaleRectsPlan(
  origs: Record<ID, Rect>, from: Rect, to: Rect, minW = 8, minH = 8,
): Record<ID, Rect> {
  const out: Record<ID, Rect> = {};
  for (const [id, orig] of Object.entries(origs)) {
    const r = scaleRect(orig, from, to);
    out[id] = {
      x: Math.round(r.x), y: Math.round(r.y),
      w: Math.max(minW, Math.round(r.w)), h: Math.max(minH, Math.round(r.h)),
    };
  }
  return out;
}

export interface ResizeOpts {
  /** preserve the original aspect ratio (Shift) */
  aspect?: boolean;
  /** grow/shrink about the box centre (Alt) */
  fromCentre?: boolean;
  minW?: number;
  minH?: number;
  /** grid to round the result to; 0/undefined disables */
  grid?: number;
}

/**
 * Apply a handle drag to a box. `handle` is one of nw n ne e se s sw w.
 * Returns the new box; the opposite edge/corner is the anchor unless
 * `fromCentre` is set.
 */
export function resizeBox(box: Rect, handle: string, dx: number, dy: number, o: ResizeOpts = {}): Rect {
  const minW = o.minW ?? 8, minH = o.minH ?? 8;
  const east = handle.includes('e'), west = handle.includes('w');
  const south = handle.includes('s'), north = handle.includes('n');
  const mult = o.fromCentre ? 2 : 1;

  let w = box.w, h = box.h;
  if (east) w = box.w + dx * mult;
  else if (west) w = box.w - dx * mult;
  if (south) h = box.h + dy * mult;
  else if (north) h = box.h - dy * mult;

  if (o.aspect && box.w > 0 && box.h > 0) {
    const hasX = east || west;
    const hasY = north || south;
    const sx = Math.max(minW / box.w, w / box.w);
    const sy = Math.max(minH / box.h, h / box.h);
    const s = hasX && !hasY ? sx : hasY && !hasX ? sy : Math.max(sx, sy);
    w = box.w * s; h = box.h * s;
  }

  w = Math.max(minW, w); h = Math.max(minH, h);
  if (o.grid && o.grid > 0) {
    w = Math.max(minW, Math.round(w / o.grid) * o.grid);
    h = Math.max(minH, Math.round(h / o.grid) * o.grid);
  }

  let x = box.x, y = box.y;
  if (o.fromCentre) {
    x = box.x + box.w / 2 - w / 2;
    y = box.y + box.h / 2 - h / 2;
  } else {
    if (west) x = box.x + box.w - w;
    if (north) y = box.y + box.h - h;
    if (o.aspect) {
      // keep the anchor corner put on the axis the handle does not drive
      if (!east && !west) x = box.x + box.w / 2 - w / 2;
      if (!north && !south) y = box.y + box.h / 2 - h / 2;
    }
  }
  if (o.grid && o.grid > 0) {
    x = Math.round(x / o.grid) * o.grid;
    y = Math.round(y / o.grid) * o.grid;
  }
  return { x, y, w, h };
}

// ───────────────────────────────────────────────────────── lock & visibility

export const layerMap = (layers: Layer[]): Record<ID, Layer> =>
  Object.fromEntries(layers.map((l) => [l.id, l]));

/** A node is visible when neither it nor its layer nor any ancestor is hidden. */
export function isNodeVisible(n: DNode, layers: Layer[], nodes?: NodeMap): boolean {
  if (n.hidden) return false;
  const lm = layerMap(layers);
  if (n.layer && lm[n.layer] && !lm[n.layer].visible) return false;
  if (nodes) {
    for (const a of ancestorIds(nodes, n.id)) {
      const p = nodes[a];
      if (!p) continue;
      if (p.hidden) return false;
      if (p.layer && lm[p.layer] && !lm[p.layer].visible) return false;
    }
  }
  return true;
}

/** A node is locked when it is locked itself, or its layer is. */
export function isNodeLocked(n: DNode, layers: Layer[]): boolean {
  if (n.locked) return true;
  const l = n.layer ? layerMap(layers)[n.layer] : undefined;
  return !!l?.locked;
}

export function isEdgeVisible(e: DEdge, layers: Layer[]): boolean {
  if (e.hidden) return false;
  const l = e.layer ? layerMap(layers)[e.layer] : undefined;
  return !l || l.visible;
}

/** Nodes that render, hit-test, marquee-select and act as router obstacles. */
export const visibleNodes = (list: DNode[], layers: Layer[], nodes?: NodeMap): DNode[] =>
  list.filter((n) => isNodeVisible(n, layers, nodes));

/** Ids from `ids` that may actually be moved/resized/rotated. */
export const movableIds = (nodes: NodeMap, ids: ID[], layers: Layer[]): ID[] =>
  ids.filter((i) => nodes[i] && !isNodeLocked(nodes[i], layers));

/** How many objects sit on each layer. */
export function layerCounts(nodes: DNode[], edges: DEdge[]): Record<ID, number> {
  const out: Record<ID, number> = {};
  for (const n of nodes) { const k = n.layer ?? 'base'; out[k] = (out[k] ?? 0) + 1; }
  for (const e of edges) { const k = e.layer ?? 'base'; out[k] = (out[k] ?? 0) + 1; }
  return out;
}

// ───────────────────────────────────────────────────────── drop targets

/**
 * The container a dragged set should be re-parented into: the topmost visible,
 * unlocked container under `p` that is not itself being dragged and not a
 * descendant of anything being dragged. `order` is back-to-front paint order.
 */
export function findDropParent(
  nodes: NodeMap, order: ID[], p: Vec, movingIds: ID[], layers: Layer[] = [],
): ID | null {
  const moving = new Set(movingIds);
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i];
    const n = nodes[id];
    if (!n || !isContainer(n)) continue;
    if (moving.has(id)) continue;
    if (movingIds.some((m) => isDescendantOf(nodes, id, m))) continue;
    if (layers.length && (!isNodeVisible(n, layers, nodes) || isNodeLocked(n, layers))) continue;
    if (hitTestNode(n, p)) return id;
  }
  return null;
}

// ───────────────────────────────────────────────────────── container fitting

/** The rect a container needs so that its whole subtree fits with `padding`. */
export function fitRect(nodes: NodeMap, id: ID, padding = GROUP_PADDING): Rect | null {
  const kids = collectSubtree(nodes, id);
  if (!kids.length) return null;
  const b = bboxOf(kids.map((k) => rotatedBounds(nodes[k])));
  return b ? roundRect(padRect(b, padding)) : null;
}

/**
 * Grow (never shrink) each ancestor container of `movedIds` so it still
 * contains its children. Returns the rects that actually changed.
 */
export function autoFitPlan(
  nodes: NodeMap, movedIds: ID[], padding = GROUP_PADDING, layers: Layer[] = [],
): Record<ID, Rect> {
  const out: Record<ID, Rect> = {};
  const seen = new Set<ID>();
  for (const id of movedIds) for (const a of ancestorIds(nodes, id)) seen.add(a);
  // deepest containers first, so an outer one sees its inner one's new box
  const queue = [...seen].sort((a, b) => ancestorIds(nodes, b).length - ancestorIds(nodes, a).length);
  for (const cid of queue) {
    const container = nodes[cid];
    if (!container || isNodeLocked(container, layers)) continue;
    let box: Rect = out[cid] ?? rectOfNode(container);
    for (const k of collectSubtree(nodes, cid)) {
      const kid = out[k] ?? rotatedBounds(nodes[k]);
      box = unionRect(box, padRect(kid, padding));
    }
    const r = roundRect(box);
    if (r.x !== container.x || r.y !== container.y || r.w !== container.w || r.h !== container.h) {
      out[cid] = r;
    }
  }
  return out;
}

// ───────────────────────────────────────────────────────── arrange

export type MatchMode = 'w' | 'h' | 'both';

/** Match widths/heights/size to the *first* (largest-area) unlocked node. */
export function matchSizePlan(
  list: DNode[], mode: MatchMode, layers: Layer[] = [],
): Record<ID, { w?: number; h?: number }> {
  const out: Record<ID, { w?: number; h?: number }> = {};
  if (list.length < 2) return out;
  const ref = list.reduce((a, b) => (a.w * a.h >= b.w * b.h ? a : b));
  for (const n of list) {
    if (n.id === ref.id || isNodeLocked(n, layers)) continue;
    const patch: { w?: number; h?: number } = {};
    if (mode === 'w' || mode === 'both') patch.w = ref.w;
    if (mode === 'h' || mode === 'both') patch.h = ref.h;
    if (patch.w !== n.w || patch.h !== n.h) out[n.id] = patch;
  }
  return out;
}

/**
 * Equal *gaps* (not equal centres) between nodes along an axis. Locked nodes
 * stay put and act as fixed walls: the run is laid out between the first and
 * last node either way, and locked members simply are not written.
 */
export function spaceEvenlyPlan(
  list: DNode[], axis: 'h' | 'v', layers: Layer[] = [],
): Record<ID, { x?: number; y?: number }> {
  const out: Record<ID, { x?: number; y?: number }> = {};
  if (list.length < 3) return out;
  const size = (n: DNode) => (axis === 'h' ? n.w : n.h);
  const pos = (n: DNode) => (axis === 'h' ? n.x : n.y);
  const ns = [...list].sort((a, b) => pos(a) - pos(b));
  const start = pos(ns[0]);
  const end = pos(ns[ns.length - 1]) + size(ns[ns.length - 1]);
  const used = ns.reduce((s, n) => s + size(n), 0);
  const gap = (end - start - used) / (ns.length - 1);
  let cursor = start;
  for (const n of ns) {
    const target = Math.round(cursor);
    cursor += size(n) + gap;
    if (isNodeLocked(n, layers)) continue;
    if (target === pos(n)) continue;
    out[n.id] = axis === 'h' ? { x: target } : { y: target };
  }
  return out;
}

// ───────────────────────────────────────────────────────── grouping plan

export interface GroupPlan {
  /** members that become children, in paint order */
  members: ID[];
  box: Rect;
  /** index in `order` the container should be spliced into */
  orderIndex: number;
}

/**
 * Work out the container box and z-position for grouping `ids`.
 * Returns null when there is nothing sensible to group (< 2 top-level members).
 */
export function planGroup(
  nodes: NodeMap, order: ID[], ids: ID[], padding = GROUP_PADDING,
): GroupPlan | null {
  const members = topLevelSelection(nodes, ids).filter((i) => nodes[i]);
  if (members.length < 2) return null;
  const box = groupBBox(nodes, members, padding);
  if (!box) return null;
  const idxs = members.map((i) => order.indexOf(i)).filter((i) => i >= 0);
  const orderIndex = idxs.length ? Math.min(...idxs) : order.length;
  const ordered = order.filter((i) => members.includes(i));
  return { members: ordered.length ? ordered : members, box, orderIndex };
}
