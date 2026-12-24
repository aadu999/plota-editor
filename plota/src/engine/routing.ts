/**
 * Edge routing.
 *  - orthogonal: obstacle-aware Manhattan route on a sparse visibility grid
 *  - elbow: simple 3-segment L/Z with a rounded corner
 *  - straight / curved: direct
 * Everything returns an SVG path plus the point list (for label placement
 * and waypoint handles).
 */
import type { DNode, DEdge, ID, Vec, PortSide, Rect } from "./types"
import { captionBand, inkBand } from "../style/labelGeometry.ts"
import { edgeLabelChipRect, labelOffsets, labelAmbiguity, offTrack, LABEL_GAP_LEGACY } from "../style/edgeLabelGeometry.ts"
import { THEME } from "./theme.ts"
import type { Theme } from "./types"
import { portNormal, bestSide, centerOf } from "./types.ts"
import { anchorAt, launchPoint, outlineRing } from "./anchors.ts"
import { isBus, LANE_PITCH, OVERLAP_GAP, OVERLAP_MIN, runOverlap, runsOf, sharedLength, type Run } from "../routing/overlap.ts"
import { routeOrthogonal, pathIsClear, inflateRect, softPenalty, type SoftRegion } from "./router.ts"
import { planBuses } from "../routing/bus.ts"
import { addEffort, EFFORT } from "./effort.ts"
import { bundleRoutes } from "../routing/bundle.ts"
import { reduceCrossings, type Chord } from "../routing/crossings.ts"

/** A route's bounding box, so pairs far apart skip the exact comparisons. */
const boxOf = (pts: Vec[]): Rect => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const p of pts) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y) }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}
// two runs on one track are at most OVERLAP_GAP apart (`runOverlap`); 4 px is above it
const boxesNear = (a: Rect, b: Rect): boolean =>
  a.x <= b.x + b.w + 4 && b.x <= a.x + a.w + 4 && a.y <= b.y + b.h + 4 && b.y <= a.y + a.h + 4

const STUB = 18 // take-off distance from a port
/**
 * May two connectors share a track in the separation passes? No: every
 * connector keeps a lane of its own, a fan included — two lines on one track
 * read as one, whatever they mean (P2). M17 let a fan whose branches mean the
 * same share a trunk (`sharesTrunk`); with paste and import horizontal by
 * default that drew the fans out of a gateway as one clump. Over the eight
 * framed or gateway charts: shared tracks 34 → 2 (cluster buses off too),
 * routed crossings 33 → 35.
 */
const TRUNK = (_a: DEdge, _b: DEdge): boolean => false
/**
 * Extra cost per pixel a connector runs inside a frame it neither starts nor
 * ends in (P14, D6 "through a foreign frame"). 1 means a pixel inside costs
 * as two outside, so a detour round the frame through its gutter wins when it
 * is shorter than about twice the transit it saves.
 */
const FOREIGN_FRAME_COST = 1
/** How far outside a foreign frame its charge reaches: past the audit's 8 px border band (D6b). */
const FOREIGN_BORDER = 10
const SMART_CLEAR = 20 // wider clearance in smart mode — swept: best label/penetration trade
const BASE_CLEAR = 10 // baseline clearance in standard mode

/** Kinds a connector routes *through* rather than around — they are backdrops. */
export const PASSTHROUGH_KINDS = new Set<string>([
  "lane",
  "plane",
  "group",
  "fragment",
  "bpmnPool",
  "bpmnLane",
  "lifeline",
  "text",
])

/**
 * A frame is transparent to connectors *passing through* it — an edge to a
 * child has to cross the boundary — but not to a connector that ends **on the
 * frame itself**. Measured: an edge into a group's far-side port was routed
 * straight across the group's interior (3 path vertices inside it), and since
 * the group's fill paints over connectors the only visible trace was an
 * arrowhead stranded on the opposite edge. The identical edge into a `rect` or
 * a `card` routed around the outside, 0 vertices inside, because those are
 * obstacles. So a frame is made solid for its own endpoints only.
 */
const endpointFrames = (e: DEdge, nodes: Record<string, DNode>): Set<ID> => {
  const out = new Set<ID>()
  for (const id of [e.from.node, e.to.node]) {
    const n = id ? nodes[id] : undefined
    if (n && PASSTHROUGH_KINDS.has(n.kind) && !n.hidden) out.add(n.id)
  }
  return out
}

const isObstacle = (n: DNode): boolean =>
  !n.hidden && !PASSTHROUGH_KINDS.has(n.kind)

/**
 * Node boxes plus the caption bands of outside-placed labels.
 *
 * A band carries its node's own id, so every existing per-edge filter
 * (`verifyAgainst`, the waypoint leg filter) already exempts an endpoint's
 * caption without further work — which matters, because an edge leaving a
 * south port has to cross its own caption to get anywhere.
 *
 * Measured on the reported AWS Serverless document: without the bands, 5 of 21
 * connectors were routed through a caption and 3 edge labels landed on one.
 */
function obstacleRects(
  obstacles: DNode[],
  theme: Theme = THEME,
  solidIds?: Set<ID>,
): RouterRect[] {
  const rects: RouterRect[] = []
  for (const n of obstacles) {
    if (!isObstacle(n) && !solidIds?.has(n.id)) continue
    rects.push({ id: n.id, x: n.x, y: n.y, w: n.w, h: n.h })
  }
  for (const n of obstacles) {
    if (!isObstacle(n)) continue
    const st = {
      ...(theme.node[n.styleKey ?? n.kind] ?? {}),
      ...(n.style ?? {}),
    }
    if ((st.labelPlacement ?? "inside") !== "outside") continue
    const band = captionBand(n, st)
    if (band) rects.push({ id: n.id, band: true, ...band })
  }
  return rects
}

/**
 * The titles of frames, as bands a connector should not run through.
 *
 * A frame is passed through, but its title is text: a connector drawn through
 * "Data tier" or "Operations" reads as striking it out — 15 such strikes over
 * the Mermaid corpus, and two on the AWS three-tier template. The band is the
 * title's ink only, so the rest of the frame's top edge stays open for the
 * connectors entering it. Not part of `obstacleRects`: added to the whole
 * graph's obstacles, the bands reshaped the routing grid for every connector
 * and cost crossings on charts where nothing touched a title (`gen-arch-b`
 * 2 → 5). `routeGraph` gives them only to the connectors that need them.
 */
function titleBands(obstacles: DNode[], theme: Theme = THEME): RouterRect[] {
  const rects: RouterRect[] = []
  for (const n of obstacles) {
    if (n.hidden || (n.kind !== "group" && n.kind !== "plane")) continue
    const st = { ...(theme.node[n.styleKey ?? n.kind] ?? {}), ...(n.style ?? {}) }
    const band = inkBand(n, st)
    if (band) rects.push({ id: n.id, band: true, ...band })
  }
  return rects
}

/** Drop the caption bands belonging to this edge's own two endpoints. */
const withoutOwnBands = (rects: RouterRect[], e: DEdge): RouterRect[] =>
  rects.filter((o) => !(o.band && (o.id === e.from.node || o.id === e.to.node)))

export interface RouteResult {
  points: Vec[]
  d: string
}

/**
 * Put the true outline anchors back on the ends of a routed polyline whose
 * search was run from the bounding-box launch points. The launch point is on
 * the same axis as the anchor, so the extra run is axis-aligned; a launch that
 * coincides with its anchor collapses away.
 */
function stitchEnds(pts: Vec[], a: Vec, b: Vec): Vec[] {
  if (pts.length < 2) return [a, b]
  const near = (p: Vec, q: Vec) =>
    Math.abs(p.x - q.x) < 0.01 && Math.abs(p.y - q.y) < 0.01
  const out = pts.slice()
  if (!near(out[0], a)) out.unshift(a)
  else out[0] = a
  const last = out.length - 1
  if (!near(out[last], b)) out.push(b)
  else out[last] = b
  return out
}

/**
 * Segment vs rect, as a bounding-box overlap. Exact-equality axis tests used
 * to let a segment that is a hair off axis slip through unchecked.
 */
const hitsRect = (a: Vec, b: Vec, r: Rect): boolean =>
  Math.max(a.x, b.x) >= r.x &&
  Math.min(a.x, b.x) <= r.x + r.w &&
  Math.max(a.y, b.y) >= r.y &&
  Math.min(a.y, b.y) <= r.y + r.h

const blocked = (a: Vec, b: Vec, obs: Rect[]) =>
  obs.some((r) => hitsRect(a, b, r))

const pathBlocked = (pts: Vec[], obs: Rect[]) => {
  for (let i = 1; i < pts.length; i++) {
    if (blocked(pts[i - 1], pts[i], obs)) return true
  }
  return false
}

/** How near a shape's outline a run reads as riding it, and how far along it (px; ROUTER-RIDE-1). */
export const RIDE_BAND = 6
export const RIDE_OWN = 8
export const RIDE_OTHER = 30
/** How much longer than the riding route its replacement may run (ROUTER-RIDE-1). */
const RIDE_DETOUR = 1.5

/**
 * A route that runs along a shape's outline — on it or within `RIDE_BAND` outside it — for more
 * than `RIDE_OWN` along the first two shapes (the connector's own ends) or `RIDE_OTHER` along any
 * other: the line reads as the box's edge (the review's D9c).
 */
export function ridesOutline(pts: Vec[], shapes: (Rect | undefined)[]): boolean {
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i]
    const h = Math.abs(a.y - b.y) < 0.5, v = Math.abs(a.x - b.x) < 0.5
    if (h === v) continue
    for (const [k, r] of shapes.entries()) {
      if (!r) continue
      const min = k < 2 ? RIDE_OWN : RIDE_OTHER
      const c = h ? a.y : a.x
      const lines = h ? [r.y, r.y + r.h] : [r.x, r.x + r.w]
      const lo = h ? Math.min(a.x, b.x) : Math.min(a.y, b.y), hi = h ? Math.max(a.x, b.x) : Math.max(a.y, b.y)
      const span = h ? [r.x, r.x + r.w] : [r.y, r.y + r.h]
      const along = Math.min(hi, span[1]) - Math.max(lo, span[0])
      if (along > min && lines.some((l) => Math.abs(c - l) <= RIDE_BAND)) return true
    }
  }
  return false
}

function bestSafeFallback(
  a: Vec,
  s: Vec,
  t: Vec,
  b: Vec,
  obs: Rect[],
  clear: number,
): Vec[] {
  const ys = new Set<number>([s.y, t.y])
  const xs = new Set<number>([s.x, t.x])
  for (const r of obs) {
    ys.add(r.y - clear)
    ys.add(r.y + r.h + clear)
    xs.add(r.x - clear)
    xs.add(r.x + r.w + clear)
  }
  const cand: Vec[][] = []
  for (const y of ys) cand.push([a, s, { x: s.x, y }, { x: t.x, y }, t, b])
  for (const x of xs) cand.push([a, s, { x, y: s.y }, { x, y: t.y }, t, b])

  let best: Vec[] | null = null
  let bestCost = Infinity
  for (const p of cand) {
    if (pathBlocked(p, obs)) continue
    let c = 0
    for (let i = 1; i < p.length; i++)
      c += Math.abs(p[i].x - p[i - 1].x) + Math.abs(p[i].y - p[i - 1].y)
    if (c < bestCost) {
      best = p
      bestCost = c
    }
  }
  return (
    best ?? [
      a,
      s,
      { x: (s.x + t.x) / 2, y: s.y },
      { x: (s.x + t.x) / 2, y: t.y },
      t,
      b,
    ]
  )
}

/** Resolve an edge end to a concrete point + outward direction. */
export function resolveEnd(
  end: DEdge["from"],
  nodes: Record<string, DNode>,
  other: Vec,
): { p: Vec; side: PortSide | null; normal: Vec | null } {
  if (end.node && nodes[end.node]) {
    const n = nodes[end.node]
    const side = end.port ?? bestSide(n, other)
    // `normal` is the outline's own normal — diagonal on a diamond's face —
    // which is what a curved or elbow take-off should follow. The orthogonal
    // lattice router still needs an axis, so it keeps using `portNormal`.
    const a = anchorAt(n, side)
    return { p: a.p, side, normal: a.n }
  }
  return { p: end.point ?? { x: 0, y: 0 }, side: null, normal: null }
}

/**
 * The plain (Smart Route off) route's end on a captioned service tile.
 *
 * `resolveEnd` picks the face towards the other end, which for a shape below
 * is the bottom — on a tile, that is the caption. Smart Route never uses that
 * face (`sidePreference`); the plain route now follows the same rule, taking
 * the best other face and a take-off long enough to clear the tile's own box,
 * so the turn down happens beside the caption rather than through it. An end
 * the author pinned to a port is left exactly where it was.
 */
function offCaption(
  end: DEdge["from"],
  nodes: Record<string, DNode>,
  other: Vec,
  at: { p: Vec; side: PortSide | null },
): { p: Vec; side: PortSide | null; stub: number; moved: boolean } {
  const n = end.node ? nodes[end.node] : undefined
  if ((end.port && !end.soft) || !n || at.side !== "s" || !captionedTile(n))
    return { p: at.p, side: at.side, stub: STUB, moved: false }
  const side = sidePreference(n, other)[0]
  // slid down the face towards the shape below, so the end does not share the
  // face's midpoint with a connector already attached there
  const p = anchorAt(n, side, side === "e" || side === "w" ? 0.25 : 0).p
  const toEdge =
    side === "e" ? n.x + n.w - p.x : side === "w" ? p.x - n.x : side === "n" ? p.y - n.y : 0
  return { p, side, stub: Math.max(STUB, toEdge + STUB / 2), moved: side === "e" || side === "w" }
}

function roundCorners(pts: Vec[], r = 6): string {
  if (pts.length < 2) return ""
  if (pts.length === 2)
    return `M${pts[0].x},${pts[0].y} L${pts[1].x},${pts[1].y}`
  let d = `M${pts[0].x},${pts[0].y}`
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i],
      a = pts[i - 1],
      b = pts[i + 1]
    const d1 = Math.hypot(p.x - a.x, p.y - a.y)
    const d2 = Math.hypot(b.x - p.x, b.y - p.y)
    const k = Math.min(r, d1 / 2, d2 / 2)
    if (k < 1.5) {
      d += ` L${p.x},${p.y}`
      continue
    }
    const u1 = { x: (p.x - a.x) / (d1 || 1), y: (p.y - a.y) / (d1 || 1) }
    const u2 = { x: (b.x - p.x) / (d2 || 1), y: (b.y - p.y) / (d2 || 1) }
    const cross = u1.x * u2.y - u1.y * u2.x
    d += ` L${(p.x - u1.x * k).toFixed(1)},${(p.y - u1.y * k).toFixed(1)}`
    if (Math.abs(cross) > 0.1) {
      const sweep = cross > 0 ? 1 : 0
      d += ` A${k.toFixed(1)},${k.toFixed(1)} 0 0 ${sweep} ${(p.x + u2.x * k).toFixed(1)},${(p.y + u2.y * k).toFixed(1)}`
    } else {
      d += ` Q${p.x},${p.y} ${(p.x + u2.x * k).toFixed(1)},${(p.y + u2.y * k).toFixed(1)}`
    }
  }
  const last = pts[pts.length - 1]
  d += ` L${last.x},${last.y}`
  return d
}

export interface PortSlot {
  side: PortSide
  t: number
}

export interface RouteOptions {
  obstacles?: DNode[]
  avoid?: boolean
  /**
   * Theme used to resolve `labelPlacement`, so an outside caption becomes an
   * obstacle. Defaults to the app theme; a document with its own theme should
   * pass it, but omitting it never makes routing worse than it was.
   */
  theme?: Theme
  /**
   * The whole edge set of the document. Optional: when supplied, `routeEdge`
   * serves its answer from a memoised whole-graph pass that can see every
   * connector at once, which is what enables even port distribution and lane
   * separation. Without it the per-edge behaviour is unchanged, so callers
   * that cannot supply it (and the exporter, if it is not updated) still get
   * exactly the geometry they got before.
   */
  edges?: DEdge[]
  /** Attachment overrides, set by the whole-graph pass. Not for callers. */
  slots?: { from?: PortSlot; to?: PortSlot }
  /** Internal: suppress the graph pass to avoid recursion. */
  soloPass?: boolean
  /**
   * The point list this edge had on the previous frame. Supplying it during a
   * drag switches on hysteresis: the connector keeps the face pair it already
   * used unless a different one is *materially* better, so it stops flipping
   * between homotopy classes while the shape moves.
   */
  prev?: Vec[]
}

/** Radius of the stub a self-connection loops around. */
const LOOP = 30

/**
 * A connector whose two ends are the same shape. Without this it degenerates
 * to a zero-length path (both ports resolve to the same point). We draw a
 * small rounded rectangle stub off one free face instead.
 */
function selfLoop(n: DNode, edge: DEdge, obstacles: Rect[]): Vec[] {
  const order: PortSide[] =
    edge.from.port && sideIsCardinal(edge.from.port)
      ? [edge.from.port, "e", "n", "s", "w"]
      : ["e", "n", "s", "w"]
  const seen = new Set<PortSide>()
  const others = obstacles.filter((o) => (o as { id?: string }).id !== n.id)
  let fallback: Vec[] | null = null
  for (const side of order) {
    if (seen.has(side)) continue
    seen.add(side)
    const horiz = side === "e" || side === "w"
    const sgn = side === "e" || side === "s" ? 1 : -1
    const span = horiz ? n.h : n.w
    const off = Math.min(LOOP, Math.max(10, span / 4))
    const base = horiz
      ? { x: side === "e" ? n.x + n.w : n.x, y: n.y + n.h / 2 }
      : { x: n.x + n.w / 2, y: side === "s" ? n.y + n.h : n.y }
    const pts: Vec[] = horiz
      ? [
          { x: base.x, y: base.y - off },
          { x: base.x + sgn * LOOP, y: base.y - off },
          { x: base.x + sgn * LOOP, y: base.y + off },
          { x: base.x, y: base.y + off },
        ]
      : [
          { x: base.x - off, y: base.y },
          { x: base.x - off, y: base.y + sgn * LOOP },
          { x: base.x + off, y: base.y + sgn * LOOP },
          { x: base.x + off, y: base.y },
        ]
    if (!fallback) fallback = pts
    if (!pathBlocked(pts, others)) return pts
  }
  return fallback!
}

/**
 * Routing work done so far, in connectors routed (OPTIMIZER-PORTFOLIO-1): one per
 * `routeEdge` call, and a whole-graph answer served from the memo counts what
 * routing it would have cost, so the count is the same whatever the memo held —
 * a deterministic measure of how expensive a build was.
 */
let routingWork = 0
export const routingWorkDone = (): number => routingWork

export function routeEdge(
  edge: DEdge,
  nodes: Record<string, DNode>,
  opts: RouteOptions = {},
): RouteResult {
  routingWork++
  const nA = edge.from.node ? nodes[edge.from.node] : undefined
  const nB = edge.to.node ? nodes[edge.to.node] : undefined
  const cA = nA ? centerOf(nA) : (edge.from.point ?? { x: 0, y: 0 })
  const cB = nB ? centerOf(nB) : (edge.to.point ?? { x: 0, y: 0 })

  const A = resolveEnd(edge.from, nodes, cB)
  const B = resolveEnd(edge.to, nodes, cA)
  const wp = edge.waypoints ?? []
  // `smart` is the automatic choice made explicit on the edge: it avoids
  // shapes whatever the document-wide Smart Route toggle says, while plain
  // `orthogonal` keeps following that toggle, which is what every document
  // written before this mode existed relies on.
  const avoid = opts.avoid || edge.routing === "smart"

  if (edge.routing === "straight") {
    // Sequence-style edges carry their own y in the waypoints. A lifeline's
    // port sits at the middle of a very tall node, so anchoring to it would
    // draw a large V. When waypoints are present they are authoritative for y;
    // x still tracks the attached node so dragging a lifeline re-routes.
    let pts: Vec[]
    if (wp.length >= 2) {
      const ax = nA ? nA.x + nA.w / 2 : wp[0].x
      const bx = nB ? nB.x + nB.w / 2 : wp[wp.length - 1].x
      pts = [
        { x: ax, y: wp[0].y },
        ...wp.slice(1, -1),
        { x: bx, y: wp[wp.length - 1].y },
      ]
    } else {
      pts = [A.p, ...wp, B.p]
    }
    return {
      points: pts,
      d: pts.map((p, i) => `${i ? "L" : "M"}${p.x},${p.y}`).join(" "),
    }
  }

  if (edge.routing === "curved") {
    const pts = [A.p, ...wp, B.p]
    if (pts.length === 2) {
      const dx = (B.p.x - A.p.x) * 0.5
      const an = A.normal ?? { x: 1, y: 0 }
      const bn = B.normal ?? { x: -1, y: 0 }
      const c1 = {
        x: A.p.x + an.x * Math.abs(dx || 60),
        y: A.p.y + an.y * Math.abs(dx || 60),
      }
      const c2 = {
        x: B.p.x + bn.x * Math.abs(dx || 60),
        y: B.p.y + bn.y * Math.abs(dx || 60),
      }
      return {
        points: pts,
        d: `M${A.p.x},${A.p.y} C${c1.x},${c1.y} ${c2.x},${c2.y} ${B.p.x},${B.p.y}`,
      }
    }
    let d = `M${pts[0].x},${pts[0].y}`
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i],
        q = pts[i - 1]
      d += ` Q${q.x},${p.y} ${p.x},${p.y}`
    }
    return { points: pts, d }
  }

  const an = A.side ? portNormal(A.side) : { x: 0, y: 0 }
  const bn = B.side ? portNormal(B.side) : { x: 0, y: 0 }

  if (edge.routing === "elbow") {
    const s = { x: A.p.x + an.x * STUB, y: A.p.y + an.y * STUB }
    const t = { x: B.p.x + bn.x * STUB, y: B.p.y + bn.y * STUB }
    let mid: Vec[]
    if (wp.length) mid = wp
    else if (Math.abs(an.x) > 0.5)
      mid = [
        { x: (s.x + t.x) / 2, y: s.y },
        { x: (s.x + t.x) / 2, y: t.y },
      ]
    else
      mid = [
        { x: s.x, y: (s.y + t.y) / 2 },
        { x: t.x, y: (s.y + t.y) / 2 },
      ]
    const pts = [A.p, s, ...mid, t, B.p].filter(
      (p, i, arr) => i === 0 || p.x !== arr[i - 1].x || p.y !== arr[i - 1].y,
    )
    return { points: pts, d: roundCorners(pts) }
  }

  const clear = avoid ? SMART_CLEAR : BASE_CLEAR
  // ── obstacle-avoiding path ────────────────────────────────────
  // Every real shape is an obstacle, *including this edge's own endpoints*:
  // the take-off stub already clears them, so keeping them in the set is what
  // stops a connector from cutting back across the shape it started on.
  // Built on demand: the canvas asks for every connector on every render, and
  // when the whole-graph memo below answers, the O(shapes) obstacle list was
  // pure waste — the largest single cost of a zoom or pan on a big chart.
  const obstaclesFor = (): RouterRect[] =>
    withoutOwnBands(
      [
        ...obstacleRects(opts.obstacles ?? [], opts.theme, endpointFrames(edge, nodes)),
        ...titleBands(opts.obstacles ?? [], opts.theme),
      ],
      edge,
    )

  // Same shape at both ends: a lattice search would return a zero-length path.
  if (nA && nB && nA === nB && !wp.length) {
    const pts = selfLoop(nA, edge, obstaclesFor())
    return { points: pts, d: roundCorners(pts) }
  }

  // Whole-graph pass: when the caller hands us the full edge set we route
  // every connector together (shared port slots, separated lanes) and memoise
  // the result, so the per-edge call signature is preserved.
  if (avoid && opts.edges && !opts.soloPass) {
    const hit = graphRoutes(
      opts.edges,
      nodes,
      opts.obstacles ?? [],
      opts.theme,
    )[edge.id]
    if (hit) return hit
  }

  const allObstacles = obstaclesFor()
  // A finished route MUST touch its own endpoints, so those two shapes are
  // excluded when judging whether a path is clean. They stay in the set the
  // router plans against, which is what stops a connector cutting back across
  // the shape it started from.
  const verifyAgainst = allObstacles.filter(
    (o) => o.id !== edge.from.node && o.id !== edge.to.node,
  )

  if (wp.length) {
    // Waypoints are authoritative for shape, but each leg still routes around
    // whatever is in the way instead of ploughing through it.
    const legs: Vec[] = [A.p]
    let cursor = A.p
    let dir = an
    const seq = [...wp, B.p]
    for (let i = 0; i < seq.length; i++) {
      const target = seq[i]
      const last = i === seq.length - 1
      const tDir = last ? bn : { x: 0, y: 0 }
      if (avoid) {
        const legObs = allObstacles.filter(
          (o) => o.id !== edge.from.node && o.id !== edge.to.node,
        )
        const r = routeOrthogonal({
          from: cursor,
          fromDir: dir,
          to: target,
          toDir: tDir,
          obstacles: legObs,
          clearance: clear,
        })
        legs.push(...r.points.slice(1))
      } else {
        legs.push(target)
      }
      cursor = target
      dir = { x: 0, y: 0 }
    }
    const pts = orthogonalize(legs, an, bn)
    return { points: pts, d: roundCorners(pts) }
  }

  if (!avoid) {
    // A captioned service tile is left by a side even here: the plain route
    // used to take the bottom face, and its first run went straight down
    // through the tile's own caption (aws-three-tier with Smart Route off:
    // "Web servers", "API service" and "Aurora primary" struck through).
    const As = offCaption(edge.from, nodes, cB, A)
    const Bs = offCaption(edge.to, nodes, cA, B)
    const an2 = As.side ? portNormal(As.side) : an
    const bn2 = Bs.side ? portNormal(Bs.side) : bn
    const s0 = { x: As.p.x + an2.x * As.stub, y: As.p.y + an2.y * As.stub }
    const t0 = { x: Bs.p.x + bn2.x * Bs.stub, y: Bs.p.y + bn2.y * Bs.stub }
    // a relocated end turns once, outside its tile, towards the other end
    const mid =
      As.moved && !Bs.moved
        ? [{ x: s0.x, y: t0.y }]
        : Bs.moved && !As.moved
          ? [{ x: t0.x, y: s0.y }]
          : Math.abs(an2.x) > 0.5
        ? [
            { x: (s0.x + t0.x) / 2, y: s0.y },
            { x: (s0.x + t0.x) / 2, y: t0.y },
          ]
        : [
            { x: s0.x, y: (s0.y + t0.y) / 2 },
            { x: t0.x, y: (s0.y + t0.y) / 2 },
          ]
    const pts = [As.p, s0, ...mid, t0, Bs.p].filter(
      (p, i, arr) => i === 0 || p.x !== arr[i - 1].x || p.y !== arr[i - 1].y,
    )
    return { points: pts, d: roundCorners(pts) }
  }

  // Smart Route — see smartRoute() below.
  const smart = smartRoute({
    edge,
    nA,
    nB,
    A,
    B,
    an,
    bn,
    clear,
    obstacles: allObstacles,
    verifyAgainst,
    fromSlot: opts.slots?.from,
    toSlot: opts.slots?.to,
    prevSides: opts.prev ? sidesOfPolyline(opts.prev) : undefined,
  })
  return { points: smart.points, d: roundCorners(smart.points) }
}

// ── whole-graph pass ─────────────────────────────────────────────
//
// Routing one connector at a time cannot know that four other connectors want
// the same corridor, or that three of them land on the same face of the same
// shape. This pass sees them all: it picks a face per end as usual, then
// distributes the attachment points along each face and pushes overlapping
// collinear runs into parallel lanes. It is memoised on the geometry so a
// React re-render that changes nothing re-uses the previous answer, and the
// per-edge `routeEdge` signature is untouched.

/** Spacing between two connectors that would otherwise share a line. */
/** Fraction of a face across which automatic slots are spread. */
const SLOT_SPREAD = 0.62
/** How many distinct documents to remember. */
const GRAPH_CACHE_MAX = 4

const graphCache = new Map<string, Record<string, RouteResult>>()
/** the routing work each memoised answer cost (`routingWork`) */
const hitWork = new WeakMap<Record<string, RouteResult>, number>()

const routableInGraph = (e: DEdge): boolean =>
  !e.hidden &&
  (!e.routing || e.routing === "orthogonal" || e.routing === "smart") &&
  !(e.waypoints && e.waypoints.length) &&
  !!e.from.node &&
  !!e.to.node &&
  e.from.node !== e.to.node

function graphKey(
  edges: DEdge[],
  nodes: Record<string, DNode>,
  obstacles: DNode[],
): string {
  const parts: string[] = []
  for (const n of obstacles) {
    // A frame is not an obstacle, but its box still shapes the routes: its
    // title is a band connectors keep out of, and a connector keeps out of
    // frames it does not belong to (`leaveForeignFrames`). Left out of the
    // key, a frame grown to a snapped edge (M16) was drawn with the routes
    // memoised for its old size — measured on e-commerce, a 138 px transit
    // through Third parties drawn as 311.
    if (!n.hidden && PASSTHROUGH_KINDS.has(n.kind)) {
      parts.push(`${n.id}:${n.x},${n.y},${n.w},${n.h}:${n.kind}:${n.parent ?? "-"}`)
      continue
    }
    if (!isObstacle(n)) continue
    // `parent` is in the key because bus grouping reads it: moving a shape
    // between clusters changes the trunks even though no rectangle moved.
    parts.push(
      `${n.id}:${n.x},${n.y},${n.w},${n.h}:${n.kind}:${n.rotation ?? 0}:${n.parent ?? "-"}`,
    )
  }
  parts.sort()
  const ep: string[] = []
  for (const e of edges) {
    if (!routableInGraph(e)) continue
    const a = nodes[e.from.node!],
      b = nodes[e.to.node!]
    if (!a || !b) continue
    // The endpoint shapes' geometry has to be part of the key, not just their
    // ids: a passthrough kind (lane, group, fragment, lifeline, text) is not an
    // obstacle, so moving one would otherwise leave the key unchanged and the
    // memoised polyline would still be drawn where the shape used to be.
    ep.push(
      `${e.id}>${e.from.node}.${e.from.port ?? "-"}@${a.x},${a.y},${a.w},${a.h}` +
        `>${e.to.node}.${e.to.port ?? "-"}@${b.x},${b.y},${b.w},${b.h}` +
        `#${e.bus ?? "-"}` +
        // what the passes read besides geometry: a soft port slides (separateStubs), a label asks
        // for room and keeps a branch off another meaning's trunk (sharesTrunk) — left out, a document
        // differing only there was drawn with another's routes (LAYOUT-WORST-1: two equal documents
        // reviewed differently after different predecessors)
        `~${e.from.soft ? 1 : 0}${e.to.soft ? 1 : 0}~${e.label ?? ""}~${e.styleKey ?? ""}~${e.style?.strokeStyle ?? ""}`,
    )
  }
  // in document order, not sorted: the graph pass takes connectors in that order, so two documents
  // listing the same connectors differently are routed differently and must not share an answer
  return `${parts.join("|")}#${ep.join("|")}${lean ? "#lean" : ""}`
}

interface GraphEnd {
  edgeId: string
  which: "from" | "to"
  nodeId: string
  side: PortSide
  key: number
  /** breaks a tie on `key`: the far end's distance from this face, signed */
  tie: number
}

/**
 * Which of the depth passes run. All three are on for a real render; the flags
 * exist so a harness can route the *same* document with a pass switched off
 * and quote the difference, rather than asserting an improvement by eye.
 */
export interface GraphPasses {
  bus?: boolean
  bundle?: boolean
  crossings?: boolean
  /** take connectors off each other's tracks, stubs included (`separateStubs`) */
  stubs?: boolean
  /** send a connector round the outside of the drawing when that crosses less (`perimeterRoutes`) */
  perimeter?: boolean
  /** take a connector out of frames it does not belong to when that crosses no more (`leaveForeignFrames`) */
  foreign?: boolean
}

/**
 * Most connectors a whole-graph routing runs its repair passes on (out of
 * foreign frames, round the perimeter, stubs and label room). The review set's
 * largest chart has 90; the large framed budget chart 300 shapes. Past it a
 * routing is the first clean pass alone: at 500 connectors the repairs were
 * most of a 4 s routing and grew with the square of the count (LAYOUT-ROBUST-1).
 */
export const ROUTE_REPAIRS_MAX = 320

/**
 * Lean routing (LAYOUT-SPEED-1): an import past its work budget routes the drawings it still judges
 * with the first clean pass only, as past `ROUTE_REPAIRS_MAX`. Set and cleared by the import around
 * its own work; part of the whole-graph memo's key, so a lean routing is never handed to a full one.
 */
let lean = false
export function setLeanRouting(on: boolean): boolean { const was = lean; lean = on; return was }
export const leanRouting = (): boolean => lean

/** Route every connector in one go. Exported for tests and tooling. */
export function routeGraph(
  edges: DEdge[],
  nodes: Record<string, DNode>,
  obstacleNodes: DNode[],
  passes: GraphPasses = {},
  theme?: Theme,
): Record<string, RouteResult> {
  // past ROUTE_REPAIRS_MAX connectors the repair passes (each compares every
  // connector with every other, some per candidate move) are not run: the
  // drawing keeps its first, clean routes (LAYOUT-ROBUST-1)
  const repairs = !lean && edges.length <= ROUTE_REPAIRS_MAX
  const doForeign = passes.foreign ?? repairs
  const doPerimeter = passes.perimeter ?? repairs
  const doStubs = passes.stubs ?? repairs
  const doBus = passes.bus !== false
  const doBundle = passes.bundle !== false
  const doCross = passes.crossings !== false
  const clear = SMART_CLEAR
  const allObstacles = obstacleRects(obstacleNodes, theme)
  const titles = titleBands(obstacleNodes, theme)
  /** connectors routed with the frame titles as obstacles — see `titleBands` */
  const titled = new Set<string>()
  const titlesFor = (e: DEdge): RouterRect[] => withoutOwnBands(titles, e)
  // Frames are transparent in the shared set (an edge to a child must cross
  // them) and made solid per edge below, for the edges that end on them.
  const frameRects = new Map<ID, RouterRect>()
  for (const n of obstacleNodes) {
    if (!n.hidden && PASSTHROUGH_KINDS.has(n.kind)) {
      frameRects.set(n.id, { id: n.id, x: n.x, y: n.y, w: n.w, h: n.h })
    }
  }
  /**
   * Frames a connector neither starts nor ends in, nor sits inside: it may
   * cross them, at a cost per pixel, and goes round through the gutters
   * between them when that is not much longer (P14, D6). Only the outermost
   * foreign frame of a nest is charged, so a pixel is never charged twice.
   */
  const foreignFor = (e: DEdge): SoftRegion[] => {
    if (!FOREIGN_FRAME_COST || !frameRects.size) return []
    const mine = new Set<ID>()
    for (const id of [e.from.node, e.to.node]) {
      let cur = id ? nodes[id] : undefined
      const guard = new Set<ID>()
      while (cur && !guard.has(cur.id)) { mine.add(cur.id); guard.add(cur.id); cur = cur.parent ? nodes[cur.parent] : undefined }
    }
    const out: SoftRegion[] = []
    for (const [id, r] of frameRects) {
      if (mine.has(id)) continue
      const f = nodes[id]
      if (f?.kind !== "group") continue
      const p = f.parent ? nodes[f.parent] : undefined
      if (p && frameRects.has(p.id) && !mine.has(p.id)) continue
      // the border band too: a run along the outside of a frame's edge
      // reads as part of it (D6b), so the way round keeps a lane off it
      const k = FOREIGN_BORDER
      out.push({ x: r.x - k, y: r.y - k, w: r.w + 2 * k, h: r.h + 2 * k, cost: FOREIGN_FRAME_COST })
    }
    return out
  }
  const solidFor = (e: DEdge): RouterRect[] => {
    const extra: RouterRect[] = []
    for (const id of [e.from.node, e.to.node]) {
      const r = id ? frameRects.get(id) : undefined
      if (r) extra.push(r)
    }
    return extra
  }

  const work = edges
    .filter(routableInGraph)
    .filter((e) => nodes[e.from.node!] && nodes[e.to.node!])
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

  const ctxOf = (e: DEdge) => {
    const nA = nodes[e.from.node!],
      nB = nodes[e.to.node!]
    const cA = centerOf(nA),
      cB = centerOf(nB)
    const A = resolveEnd(e.from, nodes, cB)
    const B = resolveEnd(e.to, nodes, cA)
    return {
      edge: e,
      nA,
      nB,
      A,
      B,
      an: A.side ? portNormal(A.side) : { x: 0, y: 0 },
      bn: B.side ? portNormal(B.side) : { x: 0, y: 0 },
      clear,
      obstacles: [
        ...withoutOwnBands(allObstacles, e), ...solidFor(e),
        ...(titled.has(e.id) ? titlesFor(e) : []),
      ],
      verifyAgainst: [
        ...allObstacles.filter((o) => o.id !== e.from.node && o.id !== e.to.node),
        ...(titled.has(e.id) ? titlesFor(e) : []),
      ],
    }
  }

  // pass 1 — learn which face each end wants
  const chosen = new Map<string, { fs: PortSide; ts: PortSide }>()
  for (const e of work) {
    const r = smartRoute(ctxOf(e))
    chosen.set(e.id, {
      fs:
        r.fromSide ??
        bestSide(nodes[e.from.node!], centerOf(nodes[e.to.node!])),
      ts:
        r.toSide ?? bestSide(nodes[e.to.node!], centerOf(nodes[e.from.node!])),
    })
  }

  // pass 2 — spread the attachments of every face that carries more than one
  const faces = new Map<string, GraphEnd[]>()
  for (const e of work) {
    const c = chosen.get(e.id)!
    const add = (
      which: "from" | "to",
      nodeId: string,
      side: PortSide,
      other: DNode,
    ) => {
      if (which === "from" ? e.from.port : e.to.port) return // pinned by the user
      const oc = centerOf(other)
      const key = side === "n" || side === "s" ? oc.x : oc.y
      // Two far ends level with each other (one grid row: Fargate and EKS
      // both into Kinesis' east face) tie on `key`, and the id used to break
      // it — so half the time the nearer one took the outer slot and the two
      // crossed just short of the shape. The nearer one goes round inside, so
      // it takes the slot on the side they come from.
      const sc = centerOf(nodes[nodeId])
      const vertical = side === "n" || side === "s"
      const dist = vertical ? Math.abs(oc.y - sc.y) : Math.abs(oc.x - sc.x)
      const tie = key < (vertical ? sc.x : sc.y) ? dist : -dist
      const k = `${nodeId}|${side}`
      const list = faces.get(k) ?? []
      list.push({ edgeId: e.id, which, nodeId, side, key, tie })
      faces.set(k, list)
    }
    add("from", e.from.node!, c.fs, nodes[e.to.node!])
    add("to", e.to.node!, c.ts, nodes[e.from.node!])
  }

  const slots = new Map<string, PortSlot>() // `${edgeId}|${which}`
  /** where an end sits in its face's running order — the crossing pass permutes this */
  const ranked = new Map<
    string,
    { faceKey: string; rank: number; side: PortSide; n: number }
  >()
  for (const [faceKey, list] of faces) {
    if (list.length < 2) continue
    list.sort((a, b) => (Math.abs(a.key - b.key) >= 1 ? a.key - b.key : a.tie - b.tie) || (a.edgeId < b.edgeId ? -1 : 1))
    const n = list.length
    for (let i = 0; i < n; i++) {
      slots.set(`${list[i].edgeId}|${list[i].which}`, {
        side: list[i].side,
        t: slotT(i, n),
      })
      ranked.set(`${list[i].edgeId}|${list[i].which}`, {
        faceKey,
        rank: i,
        side: list[i].side,
        n,
      })
    }
  }

  // pass 2b — minimise crossings.
  //
  // The order in which a face hands out its slots is what decides whether two
  // connectors leaving the same shape cross on the way out. Sorting by the far
  // endpoint's coordinate (above) is right for one face in isolation and wrong
  // as soon as two faces disagree. This searches the permutations directly,
  // against a straight-chord proxy of the finished routes, and only ever
  // *permutes slots* — the path search that follows is unchanged, so the
  // optimality guarantee is untouched.
  if (doCross && work.length >= 2 && work.length <= CROSSING_EDGE_MAX) {
    const chords: Chord[] = []
    const back: {
      edgeId: string
      which: "from" | "to"
      end: Chord["from"]
      side: PortSide
      n: number
    }[] = []
    for (const e of work) {
      const c = chosen.get(e.id)!
      const mk = (
        which: "from" | "to",
        self: DNode,
        side: PortSide,
        other: DNode,
      ): Chord["from"] => {
        const r = ranked.get(`${e.id}|${which}`)
        if (r) {
          const end = {
            group: r.faceKey,
            rank: r.rank,
            point: (k: number) => slotPoint(self, side, slotT(k, r.n)),
          }
          back.push({ edgeId: e.id, which, end, side, n: r.n })
          return end
        }
        // A pinned or lone attachment has nothing to trade with, so it gets a
        // group of its own and can never be swapped.
        const fixed = slotPoint(
          self,
          side,
          naturalSlot(self, side, centerOf(other)),
        )
        return { group: `fixed:${e.id}|${which}`, rank: 0, point: () => fixed }
      }
      chords.push({
        id: e.id,
        from: mk("from", nodes[e.from.node!], c.fs, nodes[e.to.node!]),
        to: mk("to", nodes[e.to.node!], c.ts, nodes[e.from.node!]),
      })
    }
    if (reduceCrossings(chords).swaps) {
      for (const b of back)
        slots.set(`${b.edgeId}|${b.which}`, {
          side: b.side,
          t: slotT(b.end.rank, b.n),
        })
    }
  }

  // pass 3 — re-route with the shared slots
  const out: Record<string, RouteResult> = {}
  const geom = new Map<string, { pts: Vec[]; verify: Rect[] }>()
  const slotsOf = new Map<string, { fromSlot?: PortSlot; toSlot?: PortSlot }>()
  for (const e of work) {
    const c = chosen.get(e.id)!
    const ctx = ctxOf(e)
    const fromSlot =
      slots.get(`${e.id}|from`) ??
      (e.from.port
        ? undefined
        : { side: c.fs, t: naturalSlot(ctx.nA, c.fs, centerOf(ctx.nB)) })
    const toSlot =
      slots.get(`${e.id}|to`) ??
      (e.to.port
        ? undefined
        : { side: c.ts, t: naturalSlot(ctx.nB, c.ts, centerOf(ctx.nA)) })
    slotsOf.set(e.id, { fromSlot, toSlot })
    let r = smartRoute({ ...ctx, fromSlot, toSlot })
    // through a frame's title: route this one again, round the titles, and
    // keep that only when it is clear of them
    const bands = titlesFor(e)
    if (bands.length && pathBlocked(r.points, bands)) {
      titled.add(e.id)
      // Round the titles. The slot it had may sit right under one (a shape
      // at its frame's top-left), and the way round from there is a hook back
      // onto its own line — beside the next connector's stub, on its track
      // (aircraft, compact). So the far ends of the face and a free choice of
      // faces are tried too, and the clear route with the fewest bends wins.
      const tries = [
        { fromSlot, toSlot },
        ...(toSlot ? [{ fromSlot, toSlot: { ...toSlot, t: SLOT_MAX } }, { fromSlot, toSlot: { ...toSlot, t: -SLOT_MAX } }] : []),
        ...(fromSlot ? [{ fromSlot: { ...fromSlot, t: SLOT_MAX }, toSlot }, { fromSlot: { ...fromSlot, t: -SLOT_MAX }, toSlot }] : []),
        { fromSlot: undefined, toSlot: undefined },
      ]
      let best: { r: SmartRouteResult; score: number } | null = null
      // a soft port (the importer's guess) may change face; a stated one not
      const free: DEdge = {
        ...e,
        from: e.from.soft ? { ...e.from, port: undefined } : e.from,
        to: e.to.soft ? { ...e.to, port: undefined } : e.to,
      }
      for (const [k, t] of tries.entries()) {
        const last = k === tries.length - 1
        const again = smartRoute({ ...ctxOf(last ? free : e), ...t })
        if (pathBlocked(again.points, bands)) continue
        const p = again.points
        let len = 0
        for (let i = 1; i < p.length; i++) len += Math.abs(p[i].x - p[i - 1].x) + Math.abs(p[i].y - p[i - 1].y)
        const score = (p.length - 2) * BEND_PENALTY + len
        if (!best || score < best.score) best = { r: again, score }
      }
      if (best) r = best.r
      else titled.delete(e.id)
    }
    // a connector clear of the titles stays clear: the later passes check
    // their moves against them
    const verify = pathBlocked(r.points, bands) ? ctx.verifyAgainst : [...ctx.verifyAgainst, ...bands]
    geom.set(e.id, { pts: r.points, verify: titled.has(e.id) ? ctxOf(e).verifyAgainst : verify })
  }

  // pass 3b — out of frames a connector does not belong to (P14, D6)
  if (doForeign) {
    leaveForeignFrames(geom, work, foreignFor, (e, soft, slot) => {
      if (slot) return smartRoute({ ...ctxOf(e), ...(slotsOf.get(e.id) ?? {}), soft }).points
      // a soft port (the importer's guess) may change face; a stated one not
      const free: DEdge = {
        ...e,
        from: e.from.soft ? { ...e.from, port: undefined } : e.from,
        to: e.to.soft ? { ...e.to, port: undefined } : e.to,
      }
      return smartRoute({ ...ctxOf(free), soft }).points
    }, titlesFor)
  }

  // pass 4 — lane separation
  separateLanes(geom)

  // pass 5 — bus trunks. Members are re-drawn as spur/trunk/spur and then held
  // still: sharing the trunk is the point, so the bundler must not push them
  // apart again.
  const frozen = new Set<string>()
  const sofar: Record<string, Vec[]> = {}
  if (doBus) for (const [id, g] of geom) sofar[id] = g.pts
  for (const plan of doBus ? planBuses(work, nodes, allObstacles, sofar) : []) {
    for (const id of plan.edgeIds) {
      const g = geom.get(id)
      if (!g) continue
      g.pts = plan.routes[id]
      frozen.add(id)
    }
  }

  // pass 6 — bundling. `separateLanes` shoves colliding pairs apart; this
  // re-seats the whole corridor on evenly spaced lanes, which is what turns a
  // group of near-misses into a readable ribbon.
  if (doBundle) {
    const routes: Record<string, Vec[]> = {}
    for (const [id, g] of geom) routes[id] = g.pts
    bundleRoutes(routes, (id) => geom.get(id)?.verify ?? [], { frozen })
    for (const [id, g] of geom) g.pts = routes[id]
  }

  // pass 7 — stubs. Everything above separates *interior* runs; the first
  // and last segment of a connector are pinned to its port, so two
  // connectors whose ports line up on one axis were left drawn on top of
  // each other. See `separateStubs`.
  // the long way round first (`perimeterRoutes`), so stub separation below
  // also takes any connector it moved off another's track
  if (doPerimeter) perimeterRoutes(geom, work, nodes, frozen)
  const beforeStubs = new Map([...geom].map(([id, g]) => [id, g.pts]))
  if (doStubs) separateStubs(geom, work, nodes, frozen, doForeign ? foreignFor : undefined, titles)
  squareEnds(geom, work, nodes)
  if (doStubs) straightenLoneJogs(geom, work, nodes)
  // pass 8 — off the outlines (ROUTER-RIDE-1): the passes above can leave a take-off a few pixels
  // long, its next run along the shape's own face; the run steps out to a stub's length
  if (repairs) unrideEnds(geom, work, nodes)
  // none of the three may take a connector through a shape it is attached to: a
  // return into a decision's far vertex ("Retry payment" -> "Payment ok?"), its
  // loop pulled straight, was drawn across the decision
  for (const e of work) {
    const g = geom.get(e.id), was = beforeStubs.get(e.id)
    if (g && was && g.pts !== was && throughOwnShape(e, g.pts, nodes) && !throughOwnShape(e, was, nodes)) {
      g.pts = nearFaces(e, g.pts, nodes) ?? was
    }
  }
  // pass 8b — what stepping out could not mend (a frame's title in the way): the connector routed
  // again from the far ends of its faces and from free faces (a stated port keeps its face), and
  // the clean route that rides neither end, crosses no more connectors and is not the long way
  // round is kept. Only for the few left riding, so nothing else is re-decided
  for (const e of repairs ? work : []) {
    const g = geom.get(e.id)
    if (!g || frozen.has(e.id)) continue
    const ends = [nodes[e.from.node ?? ""], nodes[e.to.node ?? ""]]
    if (!ridesOutline(g.pts, ends)) continue
    const { fromSlot, toSlot } = slotsOf.get(e.id) ?? {}
    const free: DEdge = {
      ...e,
      from: e.from.soft ? { ...e.from, port: undefined } : e.from,
      to: e.to.soft ? { ...e.to, port: undefined } : e.to,
    }
    const tries = [
      ...(toSlot ? [{ fromSlot, toSlot: { ...toSlot, t: SLOT_MAX } }, { fromSlot, toSlot: { ...toSlot, t: -SLOT_MAX } }] : []),
      ...(fromSlot ? [{ fromSlot: { ...fromSlot, t: SLOT_MAX }, toSlot }, { fromSlot: { ...fromSlot, t: -SLOT_MAX }, toSlot }] : []),
      { fromSlot: undefined, toSlot: undefined },
    ]
    const was = lengthOfRoute(g.pts), crossedNow = crossingsIn(geom, g.pts, e.id)
    let best: { pts: Vec[]; score: number } | null = null
    for (const [k, t] of tries.entries()) {
      const p = smartRoute({ ...ctxOf(k === tries.length - 1 ? free : e), ...t }).points
      if (!pathIsClear(p, g.verify, 1) || ridesOutline(p, ends)) continue
      const len = lengthOfRoute(p)
      if (len > RIDE_DETOUR * was + 8 * STUB || crossingsIn(geom, p, e.id) > crossedNow) continue
      const score = (p.length - 2) * BEND_PENALTY + len
      if (!best || score < best.score) best = { pts: p, score }
    }
    if (best) g.pts = best.pts
  }

  for (const [id, g] of geom) {
    g.pts = simplifyRun(g.pts)
    out[id] = { points: g.pts, d: roundCorners(g.pts) }
  }
  return out
}

/** Proper crossings of a route with every other connector's route in `geom`. */
function crossingsIn(geom: Map<string, { pts: Vec[] }>, pts: Vec[], self: string): number {
  let n = 0
  for (const [id, g] of geom) {
    if (id === self) continue
    for (let i = 1; i < pts.length; i++) for (let j = 1; j < g.pts.length; j++) {
      const a = pts[i - 1], b = pts[i], c = g.pts[j - 1], d = g.pts[j]
      const h1 = Math.abs(a.y - b.y) < 0.5, h2 = Math.abs(c.y - d.y) < 0.5
      if (h1 === h2) continue
      const [h, v] = h1 ? [[a, b], [c, d]] : [[c, d], [a, b]]
      const y = h[0].y, x = v[0].x
      if (x > Math.min(h[0].x, h[1].x) + 0.5 && x < Math.max(h[0].x, h[1].x) - 0.5 && y > Math.min(v[0].y, v[1].y) + 0.5 && y < Math.max(v[0].y, v[1].y) - 0.5) n++
    }
  }
  return n
}

const lengthOfRoute = (p: Vec[]): number => {
  let len = 0
  for (let i = 1; i < p.length; i++) len += Math.abs(p[i].x - p[i - 1].x) + Math.abs(p[i].y - p[i - 1].y)
  return len
}

/** The take-off a run along a shape's face is stepped out to (px; ROUTER-RIDE-1: past `RIDE_BAND`, a lane's width). */
const UNRIDE_STUB = 14

/**
 * Ends whose take-off is shorter than `RIDE_BAND` and whose next run lies along the shape's own
 * face (ROUTER-RIDE-1: x-etl-td-2's re-run loop drawn 6 px beside the Transform column): the run
 * moves out to `UNRIDE_STUB` from the face, the stub and the segment after it growing with it — kept
 * only when the route stays clear of the shapes it is checked against and crosses no more connectors.
 */
function unrideEnds(
  geom: Map<string, { pts: Vec[]; verify: Rect[] }>,
  work: DEdge[],
  nodes: Record<string, DNode>,
): void {
  const crossingsOf = (pts: Vec[], self: string): number => crossingsIn(geom, pts, self)
  for (const e of work) {
    const g = geom.get(e.id)
    if (!g || g.pts.length < 4) continue
    for (const end of ["from", "to"] as const) {
      const n = nodes[e[end].node ?? ""]
      if (!n) continue
      const pts = end === "from" ? g.pts.slice() : g.pts.slice().reverse()
      const [p0, p1, p2] = pts
      const stub = Math.abs(p1.x - p0.x) + Math.abs(p1.y - p0.y)
      if (stub >= UNRIDE_STUB || !ridesOutline([p1, p2], [n])) continue
      // the stub's direction, out of the face
      const dx = Math.sign(p1.x - p0.x), dy = Math.sign(p1.y - p0.y)
      if (!dx === !dy) continue
      const by = UNRIDE_STUB - stub
      const moved = pts.slice()
      moved[1] = { x: p1.x + dx * by, y: p1.y + dy * by }
      moved[2] = { x: p2.x + dx * by, y: p2.y + dy * by }
      const next = end === "from" ? moved : moved.reverse()
      const was = end === "from" ? pts : pts.slice().reverse()
      if (!pathIsClear(next, g.verify, 1)) continue
      if (crossingsOf(next, e.id) > crossingsOf(was, e.id)) continue
      g.pts = next
    }
  }
}

/**
 * Square up an end the passes above left diagonal.
 *
 * Lane separation and bundling move a connector's last run onto a new lane
 * and leave its end where it was, so the piece joining run to shape goes off
 * at an angle. On a shape whose outline sits inside its box (a service tile's
 * glyph, measured on the k8s-cluster template) that piece is long: two
 * connectors 9 px apart converged diagonally on one point and read as one
 * doubled line. The end is re-seated where the run's line meets the outline,
 * which is what a slot would have been. A pinned port, a rotated shape, or a
 * line that misses the outline (a diamond's slanted face) is left as it was.
 */
function squareEnds(
  geom: Map<string, { pts: Vec[]; verify: Rect[] }>,
  work: DEdge[],
  nodes: Record<string, DNode>,
): void {
  const axisAligned = (a: Vec, b: Vec): boolean => Math.abs(a.x - b.x) < 0.5 || Math.abs(a.y - b.y) < 0.5
  const reseat = (n: DNode | undefined, run: [Vec, Vec], end: Vec): Vec | null => {
    if (!n || n.rotation) return null
    const horizontal = Math.abs(run[0].y - run[1].y) < 0.5
    if (!horizontal && Math.abs(run[0].x - run[1].x) >= 0.5) return null
    const c = horizontal ? run[1].y : run[1].x
    const ring = outlineRing(n).pts.map((p) => ({ x: p.x + n.x, y: p.y + n.y }))
    let best: Vec | null = null
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length]
      let hit: Vec | null = null
      if (horizontal) {
        if ((a.y - c) * (b.y - c) > 0 || a.y === b.y) continue
        hit = { x: a.x + ((c - a.y) / (b.y - a.y)) * (b.x - a.x), y: c }
      } else {
        if ((a.x - c) * (b.x - c) > 0 || a.x === b.x) continue
        hit = { x: c, y: a.y + ((c - a.x) / (b.x - a.x)) * (b.y - a.y) }
      }
      if (!best || Math.hypot(hit.x - end.x, hit.y - end.y) < Math.hypot(best.x - end.x, best.y - end.y)) best = hit
    }
    // only a face that runs across the line: the end slides along it
    if (!best || Math.hypot(best.x - end.x, best.y - end.y) > Math.max(n.w, n.h) / 2) return null
    // and not onto the corner itself: a square end a little nearer the corner
    // than `CORNER_CLEAR` still beats a diagonal one
    if (!VERTEX_KINDS.has(n.kind)) {
      const lo = horizontal ? n.y : n.x, hi = horizontal ? n.y + n.h : n.x + n.w
      if (Math.min(c - lo, hi - c) < 10) return null
    }
    return best
  }
  for (const e of work) {
    const g = geom.get(e.id)
    if (!g || g.pts.length < 3) continue
    const pts = g.pts.slice()
    const last = pts.length - 1
    /**
     * Where the run's line misses the outline (a short glyph: the run sits
     * below the face it should meet), the end keeps its anchor and the
     * diagonal becomes a right-angled step halfway along it — inside the
     * shape's own margin, between the drawn outline and the box.
     */
    const elbow = (a: Vec, b: Vec, run: [Vec, Vec]): Vec[] => {
      const horizontal = Math.abs(run[0].y - run[1].y) < 0.5
      return horizontal
        ? [a, { x: (a.x + b.x) / 2, y: a.y }, { x: (a.x + b.x) / 2, y: b.y }, b]
        : [a, { x: a.x, y: (a.y + b.y) / 2 }, { x: b.x, y: (a.y + b.y) / 2 }, b]
    }
    let head: Vec[] = [pts[0]], tail: Vec[] = [pts[last]]
    const mid = pts.slice(1, last)
    if (!axisAligned(pts[0], pts[1]) && !pinned(e.from)) {
      const p = reseat(nodes[e.from.node!], [pts[2], pts[1]], pts[0])
      if (p) head = [p]
      else head = elbow(pts[0], pts[1], [pts[2], pts[1]]).slice(0, -1)
    }
    if (!axisAligned(pts[last - 1], pts[last]) && !pinned(e.to)) {
      const p = reseat(nodes[e.to.node!], [pts[last - 2], pts[last - 1]], pts[last])
      if (p) tail = [p]
      else tail = elbow(pts[last - 1], pts[last], [pts[last - 2], pts[last - 1]]).slice(1)
    }
    g.pts = simplifyRun([...head, ...mid, ...tail])
  }
}

/**
 * Does the end at `end` leave the face it sits on, rather than run along it?
 *
 * A later pass that slides an end along its face and then cuts the detour
 * short can leave the first run lying *along* that face: a service tile's
 * glyph left by its east face and the line turning straight down its right
 * edge, through the caption and on into the tile beneath ("an arrow appears
 * to land on Kinesis, not Fargate"; Macie into Quarantine down Macie's own
 * border). The face is read off the outline's bounding box; a point on a
 * slanted face (a diamond, an ellipse off its axis) is not judged.
 */
const ALONG_FACE = 12
function leavesFace(n: DNode | undefined, end: Vec, next: Vec | undefined): boolean {
  // a frame is entered through, not attached to
  if (!n || !next || n.rotation || PASSTHROUGH_KINDS.has(n.kind)) return true
  const ring = outlineRing(n).pts
  if (!ring.length) return true
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity
  for (const p of ring) {
    if (p.x < x0) x0 = p.x
    if (p.x > x1) x1 = p.x
    if (p.y < y0) y0 = p.y
    if (p.y > y1) y1 = p.y
  }
  const lx = end.x - n.x, ly = end.y - n.y
  const dx = next.x - end.x, dy = next.y - end.y
  const horiz = Math.abs(dy) < 0.5 && Math.abs(dx) >= 0.5
  const vert = Math.abs(dx) < 0.5 && Math.abs(dy) >= 0.5
  const onSide = Math.abs(lx - x1) < 1 || Math.abs(lx - x0) < 1
  const onTopBottom = Math.abs(ly - y1) < 1 || Math.abs(ly - y0) < 1
  // a corner may be left either way; a slanted or diagonal end is not this
  // check's to judge (`squareEnds` squares it later)
  if (onSide === onTopBottom) return true
  // a few pixels along the face is a jog into the port, not a ride (`JOG`)
  if (Math.abs(dx) + Math.abs(dy) < ALONG_FACE) return true
  return onSide ? !vert : !horiz
}

/** Both ends of `pts` leave their shapes square (`leavesFace`). */
export function endsLeaveFaces(e: DEdge, pts: Vec[], nodes: Record<string, DNode>): boolean {
  if (pts.length < 2) return true
  const last = pts.length - 1
  return leavesFace(e.from.node ? nodes[e.from.node] : undefined, pts[0], pts[1])
    && leavesFace(e.to.node ? nodes[e.to.node] : undefined, pts[last], pts[last - 1])
}

/**
 * Two runs on one line, end to end with a gap shorter than `ABUT_GAP`.
 *
 * They share no length, so `sharedLength` passes them, but they read as one
 * line: Fargate's connector into Kinesis leaving east at the height EKS's
 * leaves west, the two stubs 14 px apart drawing what looks like a Fargate –
 * EKS link. The stub pass treats such a pair as being on one track.
 */
const ABUT_GAP = 24
const runsAbut = (r: Run, t: Run): boolean => {
  if (r.axis !== t.axis || Math.abs(r.c - t.c) > OVERLAP_GAP) return false
  const gap = Math.max(r.lo, t.lo) - Math.min(r.hi, t.hi)
  return gap >= -OVERLAP_MIN && gap < ABUT_GAP
}
/** The shape `r` is the stub of — its route's first or last run — or undefined. */
const stubOf = (e: DEdge, r: Run, pts: Vec[]): ID | undefined => {
  // a stub may be drawn as several collinear segments (the launch point
  // stitched onto the outline anchor), so it is the run on the end's line
  const onLine = (i: number): boolean => {
    const a = pts[i], b = pts[i + 1]
    return r.axis === "h" ? Math.abs(a.y - r.c) < 0.5 && Math.abs(b.y - r.c) < 0.5 : Math.abs(a.x - r.c) < 0.5 && Math.abs(b.x - r.c) < 0.5
  }
  let i = 0
  while (i <= r.index && onLine(i)) i++
  if (i > r.index) return e.from.node
  let j = pts.length - 2
  while (j >= r.index && onLine(j)) j--
  return j < r.index ? e.to.node : undefined
}
/**
 * Two stubs, at two different shapes, on one line end to end: they read as a
 * link between those shapes. A connector passing a shape on its way in and
 * out (its runs either side of the shape's side) is not one, and a decision's
 * ends sit on its vertices by design (moving them off one costs more).
 */
const stubsAbut = (e: DEdge, r: Run, ep: Vec[], f: DEdge, t: Run, fp: Vec[], nodes: Record<string, DNode>): boolean => {
  if (!runsAbut(r, t)) return false
  const x = stubOf(e, r, ep), y = stubOf(f, t, fp)
  return !!x && !!y && x !== y && !VERTEX_KINDS.has(nodes[x]?.kind ?? "") && !VERTEX_KINDS.has(nodes[y]?.kind ?? "")
}
const abutting = (e: DEdge, a: Run[], ep: Vec[], f: DEdge, b: Run[], fp: Vec[], nodes: Record<string, DNode>): boolean =>
  a.some((r) => b.some((t) => stubsAbut(e, r, ep, f, t, fp, nodes)))

/**
 * How many runs of `pts` lie on or inside one of its own end shapes' boxes.
 *
 * The router keeps every connector `SMART_CLEAR` off the shapes it passes,
 * but its own two shapes are exempt from the later passes' checks (an end has
 * to reach them), so a lane or label move could park the run beside the port
 * on the very edge of its tile: down the right-hand side of a service tile,
 * past its caption, read as part of the tile (EKS into DBC Registry). Only
 * the stub that meets a shape may be inside that shape's box. The band is
 * the box edge itself: a run turning into a port a lane off the box is the
 * ordinary approach, and measured, holding it further off moved etl and
 * swimlane runs onto frame borders instead.
 * Frames (`PASSTHROUGH_KINDS`) are entered through, so they are not judged.
 */
const OWN_BAND = 2
export function hugsOwnShapes(e: DEdge, raw: Vec[], nodes: Record<string, DNode>): number {
  const pts = simplifyRun(raw)
  if (pts.length < 3 || !e.from.node || e.from.node === e.to.node) return 0
  const a = nodes[e.from.node], b = e.to.node ? nodes[e.to.node] : undefined
  let n = 0
  for (let i = 0; i + 1 < pts.length; i++) {
    for (const [stub, node] of [[0, a], [pts.length - 2, b]] as const) {
      if (!node || node.rotation || i === stub || PASSTHROUGH_KINDS.has(node.kind)) continue
      const r = { x: node.x - OWN_BAND, y: node.y - OWN_BAND, w: node.w + 2 * OWN_BAND, h: node.h + 2 * OWN_BAND }
      if (hitsRect(pts[i], pts[i + 1], r)) { n++; break }
    }
  }
  return n
}

/** Does the route pass through the middle of a shape it ends on? A frame is not one: its connectors may run inside. */
function throughOwnShape(e: DEdge, pts: Vec[], nodes: Record<string, DNode>): boolean {
  for (const id of new Set([e.from.node, e.to.node])) {
    const n = id ? nodes[id] : undefined
    if (!n || n.rotation || PASSTHROUGH_KINDS.has(n.kind)) continue
    const core = { x: n.x + n.w * 0.3, y: n.y + n.h * 0.3, w: n.w * 0.4, h: n.h * 0.4 }
    for (let i = 0; i + 1 < pts.length; i++) if (hitsRect(pts[i], pts[i + 1], core)) return true
  }
  return false
}

/** The straight line between the faces that look at each other, for a line whose movable ends sit on the far ones; null when it is not one. */
function nearFaces(e: DEdge, pts: Vec[], nodes: Record<string, DNode>): Vec[] | null {
  const a = nodes[e.from.node!], b = nodes[e.to.node!]
  if (pts.length !== 2 || !a || !b || pinned(e.from) || pinned(e.to)) return null
  const [p, q] = pts
  const alongX = Math.abs(p.y - q.y) < 0.5
  if (!alongX && Math.abs(p.x - q.x) >= 0.5) return null
  const ahead = alongX ? q.x > p.x : q.y > p.y
  const out = [
    anchorAt(a, alongX ? (ahead ? "e" : "w") : ahead ? "s" : "n").p,
    anchorAt(b, alongX ? (ahead ? "w" : "e") : ahead ? "n" : "s").p,
  ]
  const level = alongX ? Math.abs(out[0].y - out[1].y) : Math.abs(out[0].x - out[1].x)
  if (level >= 0.5 || (alongX ? out[1].x > out[0].x : out[1].y > out[0].y) !== ahead) return null
  return [out[0], alongX ? { x: out[1].x, y: out[0].y } : { x: out[0].x, y: out[1].y }]
}

/**
 * Straighten a step next to an end that is alone on its face.
 *
 * A slot spread on a busy face (three connectors leaving Step Functions' east
 * side) puts one end off the centre its far end sits on, and the line steps
 * across just before arriving ("status enters awkwardly" — 21 px down, 30 px
 * short of the tile). Where the route is one such step (a Z) and the far end
 * is the only connector on its face, that end slides along its face onto the
 * line and the route becomes straight. The busy face keeps its order; the end
 * stays `CORNER_CLEAR` off the face's ends and on the outline; nothing is hit
 * and no track is shared or crossing added.
 */
const WIDE_JOG = 40
/** the widest step next to an end of a longer route that is slid out: a slot rounded to a half pixel */
const JOG_NEAR_END = 3
function straightenLoneJogs(
  geom: Map<string, { pts: Vec[]; verify: Rect[] }>,
  work: DEdge[],
  nodes: Record<string, DNode>,
): void {
  /** every connector end at each node, read live from `geom` */
  const endsAt = new Map<ID, { id: string; at: () => Vec | undefined }[]>()
  for (const o of work) {
    for (const [nid, first] of [[o.from.node, true], [o.to.node, false]] as const) {
      if (!nid) continue
      const list = endsAt.get(nid) ?? []
      list.push({ id: o.id, at: () => { const q = geom.get(o.id)?.pts ?? []; return first ? q[0] : q[q.length - 1] } })
      endsAt.set(nid, list)
    }
  }
  for (const e of work) {
    const g = geom.get(e.id)
    if (!g) continue
    const z = simplifyRun(g.pts)
    if (z.length < 4) continue
    for (const which of ["to", "from"] as const) {
      // the step next to this end: stub, jog, and the run before it (a Z of
      // four points; on a longer route only a jog under `JOG_NEAR_END`)
      const k = z.length
      const [q0, q1, q2, q3] = which === "to" ? z.slice(k - 4) : z.slice(0, 4).reverse()
      const vertJog = Math.abs(q1.x - q2.x) < 0.5
      const horizJog = Math.abs(q1.y - q2.y) < 0.5
      if (vertJog === horizJog) continue
      // the run before the jog and the stub after it are parallel
      if (vertJog ? Math.abs(q0.y - q1.y) >= 0.5 || Math.abs(q2.y - q3.y) >= 0.5 : Math.abs(q0.x - q1.x) >= 0.5 || Math.abs(q2.x - q3.x) >= 0.5) continue
      const jog = Math.abs(q1.x - q2.x) + Math.abs(q1.y - q2.y)
      if (jog < 0.5 || jog >= (k === 4 ? WIDE_JOG : JOG_NEAR_END)) continue
      const end = which === "from" ? e.from : e.to
      const n = end.node ? nodes[end.node] : undefined
      if (!n || n.rotation || pinned(end)) continue
      const at = q3
      const onto = q1
      // the end's face runs along the jog: slide `at` onto the other end's
      // line, re-seated where that line meets the outline (a pill's end is
      // curved, so the point moves across a little as well as along)
      const c = vertJog ? onto.y : onto.x
      const ring = outlineRing(n).pts.map((q) => ({ x: q.x + n.x, y: q.y + n.y }))
      let p: Vec | null = null
      for (let i = 0; i < ring.length; i++) {
        const u = ring[i], v = ring[(i + 1) % ring.length]
        const ua = vertJog ? u.y : u.x, va = vertJog ? v.y : v.x
        if ((ua - c) * (va - c) > 0 || ua === va) continue
        const t = (c - ua) / (va - ua)
        const hit = vertJog ? { x: u.x + t * (v.x - u.x), y: c } : { x: c, y: u.y + t * (v.y - u.y) }
        if (!p || Math.hypot(hit.x - at.x, hit.y - at.y) < Math.hypot(p.x - at.x, p.y - at.y)) p = hit
      }
      if (!p || Math.hypot(p.x - at.x, p.y - at.y) > WIDE_JOG + 4) continue
      // off a flat face only for a small step: on a curved one a wide slide
      // walks the end round the shape
      if (Math.abs(vertJog ? p.x - at.x : p.y - at.y) > 0.5 && jog >= JOG_NEAR_END) continue
      // alone on the face
      let alone = true
      for (const o of endsAt.get(n.id) ?? []) {
        if (o.id === e.id) continue
        const q = o.at()
        if (q && (vertJog ? Math.abs(q.x - at.x) < 1 : Math.abs(q.y - at.y) < 1)) alone = false
      }
      if (!alone) continue
      // clear of the face's ends
      const along = ring.map((q) => (vertJog ? q.y : q.x))
      if (c < Math.min(...along) + CORNER_CLEAR - 0.5 || c > Math.max(...along) - CORNER_CLEAR + 0.5) continue
      const next = simplifyRun(which === "from" ? [p, ...z.slice(2)] : [...z.slice(0, k - 2), p])
      if (pathBlocked(next, g.verify.map((o) => inflateRect(o, 2)))) continue
      if (!endsLeaveFaces(e, next, nodes)) continue
      const mine = runsOf(next)
      let bad = false
      for (const o of work) {
        if (o.id === e.id || !geom.has(o.id)) continue
        const q = geom.get(o.id)!.pts
        if (sharedLength(mine, runsOf(q)) > 0) { bad = true; break }
        if (crossPoints(next, q) > crossPoints(z, q)) { bad = true; break }
      }
      if (bad) continue
      g.pts = next
      break
    }
  }
}

/**
 * Take connectors off each other's tracks, port stubs included.
 *
 * Reported on the incident-response runbook: "the connectors are cluttered and
 * overlapping". Measured, every overlap on it — and on `delivery`, `parcel`,
 * `dense` and `aircraft` — was on a first or last segment, which `separateLanes`
 * never moves because a stub is pinned to its port. Two shapes stacked on one
 * axis put their ports on one line (`Service runbook → Assess` entering where
 * `Ack → Escalate` leaves), and a loop's two halves leave and arrive at the
 * same apex. Switching off buses, bundling or the crossing search changed
 * none of it.
 *
 * So for each ambiguous pair (`routing/overlap.ts` — a bus is not one) this
 * tries sliding one run sideways by one or two lane pitches. An interior run
 * just moves; a stub moves with its port, which is re-seated where the moved
 * line meets the shape's own outline — so on a diamond it slides down the
 * slanted face rather than leaving it. A move is kept only when the route
 * stays orthogonal, clears every shape, has fewer overlaps than before, and
 * reveals no more crossings than the overlaps it removes (see the loop).
 * Ports the user pinned, rotated shapes and bus members never move.
 */
/** Overlap tests one stub-separation pass may make (LAYOUT-SPEED-1; see `separateStubs`). */
export const STUB_SEPARATION_EVALS = 1500

/**
 * Pairs of moves the label-room step may try for one label (LAYOUT-ROBUST-1):
 * the review set's most is 606; a 250-shape chart spent 88 s here.
 */
export const LABEL_ROOM_PAIRS = 2000

function separateStubs(
  geom: Map<string, { pts: Vec[]; verify: Rect[] }>,
  work: DEdge[],
  nodes: Record<string, DNode>,
  frozen: Set<string>,
  foreignFor?: (e: DEdge) => SoftRegion[],
  titles?: RouterRect[],
): void {
  const byId = new Map(work.map((e) => [e.id, e]))
  // no move here may take a connector further into frames it does not
  // belong to (`leaveForeignFrames` took it out; a shortcut put it back)
  const softOf = new Map<string, SoftRegion[]>()
  const foreignIn = (e: DEdge, pts: Vec[]): number => {
    if (!foreignFor) return 0
    let soft = softOf.get(e.id)
    // the frames themselves, not their border band: moving a run off a
    // border (below) is this pass's job, moving it inside the frame is not
    const k = FOREIGN_BORDER
    if (!soft) {
      soft = foreignFor(e).map((r) => ({ x: r.x + k, y: r.y + k, w: Math.max(0, r.w - 2 * k), h: Math.max(0, r.h - 2 * k), cost: 1 }))
      softOf.set(e.id, soft)
    }
    return softPenalty(pts, soft)
  }
  // a route's runs and box, once per route array: the checks below ask about
  // the same arrays many times per move (no array is changed in place here)
  const runsMemo = new WeakMap<Vec[], Run[]>(), boxMemo = new WeakMap<Vec[], Rect>()
  const runsOfM = (pts: Vec[]): Run[] => { let r = runsMemo.get(pts); if (!r) runsMemo.set(pts, (r = runsOf(pts))); return r }
  const boxOfM = (pts: Vec[]): Rect => { let r = boxMemo.get(pts); if (!r) boxMemo.set(pts, (r = boxOf(pts))); return r }
  const runs = new Map<string, Run[]>()
  /** each route's bounding box, so pairs far apart skip the run comparison */
  const boxes = new Map<string, Rect>()
  const refresh = (id: string) => {
    const pts = geom.get(id)!.pts
    runs.set(id, runsOfM(pts))
    boxes.set(id, boxOfM(pts))
  }
  for (const id of geom.keys()) refresh(id)

  // the pass's work, counted in overlap tests of one route against the page: past
  // STUB_SEPARATION_EVALS the pass stops where it is (the review set's most is 492; a dense
  // 14-shape clique asked 8 720 per routing and spent most of a minute here — LAYOUT-SPEED-1)
  let evals = 0
  const spent = (): boolean => evals > STUB_SEPARATION_EVALS
  const conflicts = (id: string, pts: Vec[]): number => {
    evals++
    addEffort(EFFORT.overlapRoute * runs.size)
    const mine = runsOfM(pts)
    const box = boxOfM(pts)
    const e = byId.get(id)!
    let n = 0
    for (const [other, r] of runs) {
      if (other === id || !boxesNear(box, boxes.get(other)!)) continue
      const o = byId.get(other)
      if (!o || TRUNK(e, o)) continue
      if (sharedLength(mine, r) > 0 || abutting(e, mine, pts, o, r, geom.get(other)!.pts, nodes)) n++
    }
    return n
  }
  /** the overlaps that are ambiguous whatever the labels say (`isBus`): a move may never add one */
  const hardConflicts = (id: string, pts: Vec[]): number => {
    const mine = runsOfM(pts)
    const box = boxOfM(pts)
    const e = byId.get(id)!
    let n = 0
    for (const [other, r] of runs) {
      if (other === id || !boxesNear(box, boxes.get(other)!)) continue
      const o = byId.get(other)
      if (!o || isBus(e, o)) continue
      if (sharedLength(mine, r) > 0) n++
    }
    return n
  }
  const crossesOf = (id: string, pts: Vec[]): number => {
    const e = byId.get(id)!
    const box = boxOfM(pts)
    let n = 0
    for (const [other, g] of geom) {
      // the box from the route as it stands: some passes set `g.pts` without `refresh`
      if (other === id || !boxesNear(box, boxOfM(g.pts))) continue
      const o = byId.get(other)!
      if ([o.from.node, o.to.node].some((k) => k === e.from.node || k === e.to.node)) continue
      if (polylinesCross(pts, g.pts)) n++
    }
    return n
  }
  /** every crossing point with every other connector, siblings included */
  const hopsOf = (id: string, pts: Vec[]): number => {
    let n = 0
    for (const [other, g] of geom) if (other !== id) n += crossPoints(pts, g.pts)
    return n
  }
  const offVertices = (e: DEdge, pts: Vec[]): number => {
    if (pts.length < 2) return 0
    let n = 0
    for (const [nid, p] of [[e.from.node, pts[0]], [e.to.node, pts[pts.length - 1]]] as const) {
      const node = nid ? nodes[nid] : undefined
      if (!node || node.kind !== "decision") continue
      const vs = [
        { x: node.x + node.w / 2, y: node.y },
        { x: node.x + node.w, y: node.y + node.h / 2 },
        { x: node.x + node.w / 2, y: node.y + node.h },
        { x: node.x, y: node.y + node.h / 2 },
      ]
      if (Math.min(...vs.map((v) => Math.hypot(v.x - p.x, v.y - p.y))) > 3) n++
    }
    return n
  }
  const BORDER = 8, ALONG = 30
  const frameEdges: Run[] = []
  for (const n of Object.values(nodes)) {
    if (n.hidden || !PASSTHROUGH_KINDS.has(n.kind)) continue
    frameEdges.push(
      { axis: "h", c: n.y, lo: n.x, hi: n.x + n.w, index: -1 },
      { axis: "h", c: n.y + n.h, lo: n.x, hi: n.x + n.w, index: -1 },
      { axis: "v", c: n.x, lo: n.y, hi: n.y + n.h, index: -1 },
      { axis: "v", c: n.x + n.w, lo: n.y, hi: n.y + n.h, index: -1 },
    )
  }
  const ridesBorder = (r: Run): boolean => frameEdges.some((f) =>
    f.axis === r.axis && Math.abs(f.c - r.c) > 0.5 && Math.abs(f.c - r.c) < BORDER
    && Math.min(f.hi, r.hi) - Math.max(f.lo, r.lo) > ALONG)
  const riders = (pts: Vec[]): number => runsOf(pts).filter(ridesBorder).length

  const titleBandsList: { y0: number; y1: number; x0: number; x1: number }[] = []
  for (const t of titles ?? []) {
    if (!t?.id) continue
    const f = nodes[t.id]
    if (!f) continue
    titleBandsList.push({ y0: f.y + 1, y1: t.y + t.h + 4, x0: f.x, x1: f.x + f.w })
  }
  const inTitleBand = (r: Run): boolean =>
    r.axis === "h" && titleBandsList.some((b) =>
      r.c > b.y0 && r.c < b.y1 && Math.min(r.hi, b.x1) - Math.max(r.lo, b.x0) > 20)
  const inTitleBands = (pts: Vec[]): number => runsOf(pts).filter(inTitleBand).length

  const orthogonal = (pts: Vec[]): boolean => pts.every((p, i) =>
    i === 0 || Math.abs(p.x - pts[i - 1].x) < 0.5 || Math.abs(p.y - pts[i - 1].y) < 0.5)

  /** Where a line along `axis` at `c` meets `n`'s outline on the face nearest `near`. */
  const onOutline = (n: DNode, axis: "h" | "v", c: number, near: Vec): Vec | null => {
    if (n.rotation) return null
    const ring = outlineRing(n).pts.map((p) => ({ x: p.x + n.x, y: p.y + n.y }))
    let best: Vec | null = null
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length]
      let hit: Vec | null = null
      if (axis === "v") {
        if ((a.x - c) * (b.x - c) > 0 || a.x === b.x) continue
        const t = (c - a.x) / (b.x - a.x)
        hit = { x: c, y: a.y + t * (b.y - a.y) }
      } else {
        if ((a.y - c) * (b.y - c) > 0 || a.y === b.y) continue
        const t = (c - a.y) / (b.y - a.y)
        hit = { x: a.x + t * (b.x - a.x), y: c }
      }
      if (!best || Math.hypot(hit.x - near.x, hit.y - near.y) < Math.hypot(best.x - near.x, best.y - near.y)) best = hit
    }
    // never onto a captioned tile's bottom: that is its caption
    if (best && captionedTile(n) && axis === "v" && best.y > n.y + n.h / 2) return null
    // stay off the very corner, where an arrowhead would sit on two faces.
    // Not `CORNER_CLEAR`: measured, holding stub moves that far off a corner
    // cost 60 bends and 23 jogs over the corpus to move ends the slot clamp
    // had already taken off the corners.
    if (!best) return null
    const inset = 6
    if (axis === "v" && (c < n.x + inset || c > n.x + n.w - inset)) return null
    if (axis === "h" && (c < n.y + inset || c > n.y + n.h - inset)) return null
    return best
  }

  /** Is every point up to `upTo` (or from `from`) at the shape, not yet in open space? */
  const near = (n: DNode | undefined, p: Vec): boolean =>
    !!n && p.x >= n.x - 10 && p.x <= n.x + n.w + 10 && p.y >= n.y - 10 && p.y <= n.y + n.h + 10

  /**
   * `pts` with run `index` moved `d` across its axis, or null when it cannot.
   *
   * A run is the connector's *stub* when everything before it (or after it)
   * is still at the shape: the port, and on a diamond the short jog from the
   * apex to the launch point, which is not axis-aligned. Moving a stub drops
   * that jog and re-seats the end where the moved line meets the outline — so
   * three connectors bunched on one apex can spread down its two faces.
   */
  const shifted = (e: DEdge, pts: Vec[], index: number, d: number): Vec[] | null => {
    const a = pts[index], b = pts[index + 1]
    const axis: "h" | "v" = Math.abs(a.y - b.y) < 0.5 ? "h" : "v"
    const move = (p: Vec): Vec => (axis === "v" ? { x: p.x + d, y: p.y } : { x: p.x, y: p.y + d })
    const last = pts.length - 1
    const nA = nodes[e.from.node!], nB = nodes[e.to.node!]
    const isStart = pts.slice(0, index + 1).every((p) => near(nA, p))
    const isEnd = pts.slice(index + 1).every((p) => near(nB, p))
    const c = axis === "v" ? a.x + d : a.y + d
    let head: Vec[]
    if (isStart) {
      if (pinned(e.from)) return null
      const p = onOutline(nA, axis, c, pts[0])
      if (!p) return null
      head = [p]
    } else {
      head = pts.slice(0, index)
    }
    let tail: Vec[]
    if (isEnd) {
      if (pinned(e.to)) return null
      const p = onOutline(nB, axis, c, pts[last])
      if (!p) return null
      tail = [p]
    } else {
      tail = pts.slice(index + 2)
    }
    const out = [...head, move(a), move(b), ...tail]
    // only the segments this move made have to be axis-aligned: a jog that
    // was there before (a diamond's apex) is not this pass's to judge
    const k = head.length
    const touched = [out.slice(0, k + 3).slice(Math.max(0, k - 1))]
    return touched.every(orthogonal) ? dedupe(out) : null
  }
  const dedupe = (pts: Vec[]): Vec[] => pts.filter((p, i) =>
    i === 0 || Math.abs(p.x - pts[i - 1].x) > 0.1 || Math.abs(p.y - pts[i - 1].y) > 0.1)
  /** a move may not leave an end lying along its own face (`leavesFace`) */
  // nor run along the edge of one of its own shapes (`hugsOwnShapes`)
  const square = (e: DEdge, pts: Vec[]): boolean => endsLeaveFaces(e, pts, nodes)
    && hugsOwnShapes(e, pts, nodes) <= hugsOwnShapes(e, geom.get(e.id)?.pts ?? [], nodes)

  for (let round = 0; round < 3 && !spent(); round++) {
    let improved = false
    for (const e of work) {
      if (spent()) break
      if (frozen.has(e.id) || !geom.has(e.id)) continue
      const g = geom.get(e.id)!
      const before = conflicts(e.id, g.pts)
      if (!before) continue
      const hardBefore = hardConflicts(e.id, g.pts)
      const foreignBefore = foreignIn(e, g.pts)
      const crossBefore = crossesOf(e.id, g.pts)
      const blockers = g.verify.map((o) => inflateRect(o, 2))
      let best: { pts: Vec[]; score: number } | null = null
      for (const r of runsOf(g.pts)) {
        // only the runs actually on someone else's track (a route whose box is further from the
        // run than any overlap or abutment reaches is not asked: the same answer — LAYOUT-SPEED-1)
        const reach = Math.max(ABUT_GAP, OVERLAP_GAP) + 1
        const rx0 = r.axis === "h" ? r.lo : r.c, rx1 = r.axis === "h" ? r.hi : r.c
        const ry0 = r.axis === "h" ? r.c : r.lo, ry1 = r.axis === "h" ? r.c : r.hi
        let hit = false
        for (const [other, rs] of runs) {
          if (other === e.id) continue
          const b = boxes.get(other)!
          if (b.x > rx1 + reach || b.x + b.w < rx0 - reach || b.y > ry1 + reach || b.y + b.h < ry0 - reach) continue
          const o = byId.get(other)
          if (o && !TRUNK(e, o) && rs.some((t) => runOverlap(r, t) > 0 || stubsAbut(e, r, g.pts, o, t, geom.get(other)!.pts, nodes))) { hit = true; break }
        }
        if (!hit) continue
        for (const d of [LANE_PITCH, -LANE_PITCH, 2 * LANE_PITCH, -2 * LANE_PITCH]) {
          const pts = shifted(e, g.pts, r.index, d)
          if (!pts || pathBlocked(pts, blockers) || !square(e, pts)) continue
          const after = conflicts(e.id, pts)
          // Two connectors on one track that part on opposite sides already
          // cross — the overlap was hiding it. Separating them shows the
          // crossing, which reads (the canvas draws a hop) where the overlap
          // did not. So a move may reveal at most as many crossings as the
          // overlaps it removes, and never more.
          const revealed = crossesOf(e.id, pts) - crossBefore
          if (after >= before || revealed > before - after) continue
          if (hardConflicts(e.id, pts) > hardBefore || foreignIn(e, pts) > foreignBefore + 2) continue
          const score = after * 1000 + Math.max(0, revealed) * 100 + Math.abs(d)
          if (!best || score < best.score) best = { pts, score }
        }
      }
      if (best) {
        g.pts = best.pts
        refresh(e.id)
        improved = true
      }
    }
    if (!improved) break
  }

  // Small jogs. Two ends on facing sides a few pixels out of line — a slot
  // spread on one end and not the other — drew a kink the reader takes for a
  // mistake ("connectors are not correctly connected": Promote to production
  // into its smoke test, Order items into Products). A jog shorter than
  // `JOG` next to a port stub is removed by sliding that stub across by the
  // jog's length, on the same terms as above: the port stays on the outline,
  // a pinned port stays, nothing is hit, and no overlap or crossing is added.
  const JOG = 12
  const segLen = (a: Vec, b: Vec): number => Math.abs(a.x - b.x) + Math.abs(a.y - b.y)
  for (const e of work) {
    if (frozen.has(e.id) || !geom.has(e.id)) continue
    const g = geom.get(e.id)!
    const blockers = g.verify.map((o) => inflateRect(o, 2))
    for (let pass = 0; pass < 2; pass++) {
      const pts = g.pts
      const last = pts.length - 1
      if (pts.length < 4) break
      let done = false
      // the jog is segment k (pts[k] → pts[k+1]); its neighbours are parallel
      for (const k of [1, last - 2]) {
        if (k < 1 || k + 2 > last) continue
        const a = pts[k], b = pts[k + 1]
        const jog = segLen(a, b)
        if (jog < 0.5 || jog >= JOG) continue
        const before = { overlaps: conflicts(e.id, pts), hard: hardConflicts(e.id, pts), crosses: crossesOf(e.id, pts), foreign: foreignIn(e, pts) }
        // slide the stub on this side of the jog onto the line beyond it
        const stub = k === 1 ? 0 : k + 1
        const horizontalJog = Math.abs(a.y - b.y) < 0.5
        const d = horizontalJog
          ? (k === 1 ? b.x - a.x : a.x - b.x)
          : (k === 1 ? b.y - a.y : a.y - b.y)
        const moved = shifted(e, pts, stub, d)
        if (!moved) continue
        const next = simplifyRun(moved)
        if (next.length >= pts.length || pathBlocked(next, blockers) || !square(e, next)) continue
        if (conflicts(e.id, next) > before.overlaps || hardConflicts(e.id, next) > before.hard || crossesOf(e.id, next) > before.crosses || foreignIn(e, next) > before.foreign + 2) continue
        g.pts = next
        refresh(e.id)
        done = true
        break
      }
      if (!done) break
    }
  }

  // Shortcuts. A route that runs past its turn and doubles back — out to
  // the right, down, and back to the left onto the line it left — draws a
  // hook, and a hook beside another connector's stub shares its track
  // (Step Functions into Signature Validation, aircraft compact). Wherever two
  // points of a route are on one axis and the straight run between them is
  // clear, the detour between them is dropped, on the stub pass's terms: no
  // shape hit, no overlap or crossing added.
  for (const e of work) {
    if (frozen.has(e.id) || !geom.has(e.id)) continue
    const g = geom.get(e.id)!
    const blockers = g.verify.map((o) => inflateRect(o, 2))
    let pts = g.pts
    let cut = true
    while (cut) {
      cut = false
      const before = { overlaps: conflicts(e.id, pts), hard: hardConflicts(e.id, pts), crosses: crossesOf(e.id, pts), foreign: foreignIn(e, pts), offV: offVertices(e, pts) }
      outer: for (let i = 0; i + 3 < pts.length; i++) {
        for (let j = pts.length - 1; j >= i + 3; j--) {
          const a = pts[i], b = pts[j]
          if (Math.abs(a.x - b.x) >= 0.5 && Math.abs(a.y - b.y) >= 0.5) continue
          const next = simplifyRun([...pts.slice(0, i + 1), ...pts.slice(j)])
          if (next.length >= pts.length || pathBlocked(next, blockers) || !square(e, next)) continue
          // the end stubs stay on their shapes' faces: never cut through a
          // shape's own box to get there
          if (i === 0 && j === pts.length - 1) continue
          if (offVertices(e, next) > before.offV) continue
          if (conflicts(e.id, next) > before.overlaps || hardConflicts(e.id, next) > before.hard || crossesOf(e.id, next) > before.crosses || foreignIn(e, next) > before.foreign + 2) continue
          pts = next
          cut = true
          break outer
        }
      }
    }
    // Still hooked: the straight way is blocked at the end itself — the
    // target sits under its frame's title, and a line straight down into its
    // slot would strike the title. Slide that end along its face, a lane at a
    // time, until the shortcut is clear.
    const hooked = (p: Vec[]): boolean => {
      for (let i = 0; i + 3 < p.length; i++) {
        for (let j = i + 3; j < p.length; j++) {
          if (Math.abs(p[i].x - p[j].x) < 0.5 || Math.abs(p[i].y - p[j].y) < 0.5) return true
        }
      }
      return false
    }
    if (hooked(pts) && pts.length >= 4) {
      const before = { overlaps: conflicts(e.id, pts), hard: hardConflicts(e.id, pts), crosses: crossesOf(e.id, pts), foreign: foreignIn(e, pts), offV: offVertices(e, pts) }
      const runs = runsOf(pts)
      let done = false
      for (const r of [runs[runs.length - 1], runs[0]]) {
        if (!r || done) continue
        for (let k = 1; k <= 6 && !done; k++) {
          for (const d of [k * LANE_PITCH, -k * LANE_PITCH]) {
            const moved = shifted(e, pts, r.index, d)
            if (!moved) continue
            let p = simplifyRun(moved)
            // shortcut the moved route the same way
            for (let again = true; again;) {
              again = false
              for (let i = 0; i + 3 < p.length && !again; i++) {
                for (let j = p.length - 1; j >= i + 3; j--) {
                  if (Math.abs(p[i].x - p[j].x) >= 0.5 && Math.abs(p[i].y - p[j].y) >= 0.5) continue
                  const q = simplifyRun([...p.slice(0, i + 1), ...p.slice(j)])
                  if (q.length >= p.length || pathBlocked(q, blockers)) continue
                  p = q; again = true; break
                }
              }
            }
            if (p.length >= pts.length || pathBlocked(p, blockers) || !square(e, p)) continue
            if (offVertices(e, p) > before.offV) continue
            if (conflicts(e.id, p) > before.overlaps || hardConflicts(e.id, p) > before.hard || crossesOf(e.id, p) > before.crosses || foreignIn(e, p) > before.foreign + 2) continue
            pts = p; done = true; break
          }
        }
      }
    }
    if (pts !== g.pts) { g.pts = pts; refresh(e.id) }
  }

  // Off frame borders. A connector running along a frame's edge a few
  // pixels from it reads as part of the border (38 such runs over corpus and
  // templates, the audit's D6b). Such a run is moved a lane or two away, on
  // the same terms as above: nothing hit, no overlap, no crossing added, and
  // the move must leave it clear of every border.
  if (frameEdges.length) {
    for (const e of work) {
      if (frozen.has(e.id) || !geom.has(e.id)) continue
      const g = geom.get(e.id)!
      if (!riders(g.pts)) continue
      const blockers = g.verify.map((o) => inflateRect(o, 2))
      for (let pass = 0; pass < 2; pass++) {
        const now = riders(g.pts)
        if (!now) break
        const before = { overlaps: conflicts(e.id, g.pts), hard: hardConflicts(e.id, g.pts), crosses: crossesOf(e.id, g.pts), hops: hopsOf(e.id, g.pts), titles: inTitleBands(g.pts), foreign: foreignIn(e, g.pts), offV: offVertices(e, g.pts) }
        let moved: Vec[] | null = null
        for (const r of runsOf(g.pts)) {
          if (!ridesBorder(r) || moved) continue
          for (const d of [LANE_PITCH, -LANE_PITCH, 2 * LANE_PITCH, -2 * LANE_PITCH]) {
            const pts = shifted(e, g.pts, r.index, d)
            if (!pts || pathBlocked(pts, blockers) || !square(e, pts)) continue
            if (riders(pts) >= now || inTitleBands(pts) > before.titles || offVertices(e, pts) > before.offV) continue
            if (conflicts(e.id, pts) > before.overlaps || hardConflicts(e.id, pts) > before.hard || crossesOf(e.id, pts) > before.crosses || foreignIn(e, pts) > before.foreign + 2) continue
            moved = simplifyRun(pts)
            break
          }
        }
        if (!moved) break
        g.pts = moved
        refresh(e.id)
      }
    }
  }

  // Out of frame title bands (D2b). A horizontal run inside a frame's top
  // title band (f.y + 1 < r.c < t.y + t.h + 4, overlapping horizontally by
  // more than 20 px) crowds the section header even when it misses the title
  // text itself. Nudge it down or up out of the band on the same strict terms.
  if (titleBandsList.length) {
    for (const e of work) {
      if (frozen.has(e.id) || !geom.has(e.id)) continue
      const g = geom.get(e.id)!
      if (!inTitleBands(g.pts)) continue
      const blockers = g.verify.map((o) => inflateRect(o, 2))
      for (let pass = 0; pass < 2; pass++) {
        const now = inTitleBands(g.pts)
        if (!now) break
        const before = { overlaps: conflicts(e.id, g.pts), hard: hardConflicts(e.id, g.pts), crosses: crossesOf(e.id, g.pts), hops: hopsOf(e.id, g.pts), riders: riders(g.pts), foreign: foreignIn(e, g.pts), offV: offVertices(e, g.pts) }
        let moved: Vec[] | null = null
        for (const r of runsOf(g.pts)) {
          if (!inTitleBand(r) || moved) continue
          for (const d of [LANE_PITCH, -LANE_PITCH, 2 * LANE_PITCH, -2 * LANE_PITCH, 3 * LANE_PITCH, -3 * LANE_PITCH]) {
            const pts = shifted(e, g.pts, r.index, d)
            if (!pts || pathBlocked(pts, blockers) || !square(e, pts)) continue
            if (inTitleBands(pts) >= now || riders(pts) > before.riders || offVertices(e, pts) > before.offV) continue
            if (conflicts(e.id, pts) > before.overlaps || hardConflicts(e.id, pts) > before.hard || crossesOf(e.id, pts) > before.crosses || hopsOf(e.id, pts) > before.hops || foreignIn(e, pts) > before.foreign + 2) continue
            moved = simplifyRun(pts)
            break
          }
        }
        if (!moved) break
        g.pts = moved
        refresh(e.id)
      }
    }
  }

  // Head after bend (D4b) and head on pill corner (D8a). A bend less than
  // `JOG` (12 px) before an arrowhead leaves the head turning on the corner,
  // and a vertical stub landing inside the rounded cap of a stadium/pill
  // (`start` / `end` / `stop`, `rad = h / 2`) sits on the curved corner.
  const PILL_KINDS = new Set<string>(['start', 'end', 'stop'])
  const shortHead = (e: DEdge, pts: Vec[]): number => {
    const head = (e.style?.end ?? 'arrow') !== 'none'
    if (!head || pts.length <= 2) return 0
    const len = segLen(pts[pts.length - 2], pts[pts.length - 1])
    return len < JOG ? JOG - len : 0
  }
  const pillCornerHead = (e: DEdge, pts: Vec[]): number => {
    const head = (e.style?.end ?? 'arrow') !== 'none'
    if (!head || pts.length < 2) return 0
    const n = e.to.node ? nodes[e.to.node] : undefined
    if (!n || !PILL_KINDS.has(n.kind)) return 0
    const p = pts[pts.length - 1]
    const rad = Math.min(n.w, n.h) / 2
    const onTopBot = Math.abs(p.y - n.y) < 3 || Math.abs(p.y - (n.y + n.h)) < 3
    const along = Math.min(Math.abs(p.x - n.x), Math.abs(p.x - (n.x + n.w)))
    return onTopBot && along < rad ? rad - along : 0
  }
  for (const e of work) {
    if (frozen.has(e.id) || !geom.has(e.id)) continue
    const g = geom.get(e.id)!
    const d4b = shortHead(e, g.pts) > 0
    const d8a = pillCornerHead(e, g.pts) > 0
    if (!d4b && !d8a) continue
    const blockers = g.verify.map((o) => inflateRect(o, 2))
    const before = { overlaps: conflicts(e.id, g.pts), hard: hardConflicts(e.id, g.pts), crosses: crossesOf(e.id, g.pts), hops: hopsOf(e.id, g.pts), titles: inTitleBands(g.pts), riders: riders(g.pts), foreign: foreignIn(e, g.pts), offV: offVertices(e, g.pts) }
    const idx = d4b ? g.pts.length - 3 : g.pts.length - 2
    if (idx < 0) continue
    const shifts = d4b ? [LANE_PITCH, -LANE_PITCH, 2 * LANE_PITCH, -2 * LANE_PITCH] : [LANE_PITCH, -LANE_PITCH, 2 * LANE_PITCH, -2 * LANE_PITCH, 3 * LANE_PITCH, -3 * LANE_PITCH]
    for (const d of shifts) {
      const pts = shifted(e, g.pts, idx, d)
      if (!pts || pathBlocked(pts, blockers) || !square(e, pts)) continue
      const next = simplifyRun(pts)
      if (shortHead(e, next) > 0 || pillCornerHead(e, next) > 0) continue
      if (inTitleBands(next) > before.titles || riders(next) > before.riders || offVertices(e, next) > before.offV) continue
      if (conflicts(e.id, next) > before.overlaps || hardConflicts(e.id, next) > before.hard || crossesOf(e.id, next) > before.crosses || hopsOf(e.id, next) > before.hops || foreignIn(e, next) > before.foreign + 2) continue
      g.pts = next
      refresh(e.id)
      break
    }
  }

  // Room for labels (P11). A label sits on its connector between the lines
  // that cross it; where they cross so densely that no spot the label planner
  // tries is clear, the label has to sit on one of them. Measured on the
  // e-commerce chart: three connectors into Orders DB crossed the 109 px
  // "cleared" segment and left no clear spot for its 50 px chip. So one
  // crossing run is nudged by a lane or two until a spot opens, on the stub
  // pass's terms: nothing hit, no overlap, no crossing added. The spots are
  // the planner's own (`routing/labels.ts`), so a gap opened here is one it
  // will find.
  const solid = Object.values(nodes)
    .filter((n) => !n.hidden && !PASSTHROUGH_KINDS.has(n.kind))
    .map((n) => ({ x: n.x - 2, y: n.y - 2, w: n.w + 4, h: n.h + 4 }))
  const overlapsRect = (a: Rect, b: Rect): boolean =>
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h
  const stripsOf = (pts: Vec[]): Rect[] => {
    const out: Rect[] = []
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i], b = pts[i + 1]
      out.push({ x: Math.min(a.x, b.x) - 2, y: Math.min(a.y, b.y) - 2, w: Math.abs(a.x - b.x) + 4, h: Math.abs(a.y - b.y) + 4 })
    }
    return out
  }
  const SPOTS = [0.5, 0.42, 0.58, 0.34, 0.66, 0.28, 0.72, 0.22, 0.78, 0.16, 0.84]
  // Only spots AT the line count (M18, L4): a lifted chip is what this step
  // exists to avoid, so a line whose only clear spot is a lift gets room made.
  // ...and only spots that read as this line's: clear, and no other line
  // nearer than its own (`labelAmbiguity`, the planner's own test)
  //
  // The spots are the planner's at the legacy 4 px gap (decision 1,
  // 2026-10-08): the planner takes the 7 px gap where it is clear and keeps
  // the 4 px spot where it is not, so room at 4 px is room it will use, and
  // the routes stay as they were — moving a run for 3 px of label gap cost
  // more (a run re-entered its own end shape on an org chart) than it gave.
  //
  // Both are pure in their arguments and asked about the same route arrays
  // over and over (every candidate move, and every pair of them, re-asks for
  // the connector's own spots): memoised per array, they cost once. Without
  // it 19 shapes with long labels on parallel connectors took 7–50 s here
  // (LAYOUT-ROBUST-1). No route array is changed in place in this pass.
  const atLineMemo = new WeakMap<Vec[], Map<string, Rect[]>>()
  const atLine = (pts: Vec[], label: string): Rect[] => {
    let memo = atLineMemo.get(pts)
    if (!memo) atLineMemo.set(pts, (memo = new Map()))
    const hit = memo.get(label)
    if (hit) return hit
    const out: Rect[] = []
    for (const tier of labelOffsets(pts, label, 11, 600, LABEL_GAP_LEGACY)) {
      if (tier.lifted) break
      for (const t of SPOTS) for (const off of tier.offsets(t)) out.push(edgeLabelChipRect(pts, t, label, 11, 600, off))
    }
    memo.set(label, out)
    return out
  }
  const offTrackMemo = new WeakMap<Vec[], WeakMap<Vec[], Vec[][]>>()
  const offTrackM = (other: Vec[], own: Vec[]): Vec[][] => {
    let memo = offTrackMemo.get(other)
    if (!memo) offTrackMemo.set(other, (memo = new WeakMap()))
    let r = memo.get(own)
    if (!r) memo.set(own, (r = offTrack(other, own)))
    return r
  }
  const hasClearSpot = (pts: Vec[], label: string, lines: Rect[], paths: Vec[][]): boolean => {
    const others = paths.flatMap((o) => offTrackM(o, pts))
    for (const r of atLine(pts, label)) {
      if (lines.some((l) => overlapsRect(r, l)) || solid.some((b) => overlapsRect(r, b))) continue
      if (!labelAmbiguity(pts, others, r).amb) return true
    }
    return false
  }
  for (const e of work) {
    if (spent()) break
    if (e.hidden || !e.label || !geom.has(e.id)) continue
    const pts = geom.get(e.id)!.pts
    if (pts.length < 2) continue
    const others = [...geom].filter(([id]) => id !== e.id)
    const linesWith = (id?: string, moved?: Vec[]): Rect[] =>
      others.flatMap(([k, g]) => stripsOf(k === id && moved ? moved : g.pts))
    if (hasClearSpot(pts, e.label, linesWith(), others.map(([, g]) => g.pts))) continue
    // the runs worth moving: those that cut across this connector, and those
    // crowding the spots its chip could take — a run parallel to it a chip's
    // width away leaves no side free, and no crossing would show that
    const mine = [...stripsOf(pts), ...atLine(pts, e.label).map((r) => inflateRect(r, 6))]
    type Move = { id: string; pts: Vec[] }
    const moves: Move[] = []
    for (const [id, g] of others) {
      if (spent()) break
      const o = byId.get(id)
      if (!o || frozen.has(id)) continue
      // (what the line costs as it is, measured only for a line with a run in the way: the same
      // moves, without measuring every line on the page for every label — LAYOUT-SPEED-1)
      let blockers: Rect[] | null = null
      let before: { overlaps: number; crosses: number; hops: number; riders: number; titles: number; foreign: number; offV: number } | null = null
      for (const r of runsOf(g.pts)) {
        const run = stripsOf([g.pts[r.index], g.pts[r.index + 1]])[0]
        if (!mine.some((m) => overlapsRect(m, run))) continue
        blockers ??= g.verify.map((rr) => inflateRect(rr, 2))
        before ??= { overlaps: conflicts(id, g.pts), crosses: crossesOf(id, g.pts), hops: hopsOf(id, g.pts), riders: riders(g.pts), titles: inTitleBands(g.pts), foreign: foreignIn(o, g.pts), offV: offVertices(o, g.pts) }
        for (const d of [LANE_PITCH, -LANE_PITCH, 2 * LANE_PITCH, -2 * LANE_PITCH, 3 * LANE_PITCH, -3 * LANE_PITCH]) {
          const moved = shifted(o, g.pts, r.index, d)
          if (!moved || pathBlocked(moved, blockers) || !square(o, moved)) continue
          if (conflicts(id, moved) > before.overlaps || crossesOf(id, moved) > before.crosses) continue
          // room for a label is not worth a run along a frame's border (D6b)
          // or one further into a frame the connector has no business in (D6)
          if (riders(moved) > before.riders || inTitleBands(moved) > before.titles || offVertices(o, moved) > before.offV || foreignIn(o, moved) > before.foreign + 2) continue
          // nor a hop over a sibling: `crossesOf` forgives connectors that
          // share an end, but the page still draws the crossing
          if (hopsOf(id, moved) > before.hops) continue
          moves.push({ id, pts: simplifyRun(moved) })
        }
      }
    }
    const pathsAfter = (ms: Move[]): Vec[][] => others.map(([k, g]) => ms.find((m) => m.id === k)?.pts ?? g.pts)
    const apply = (ms: Move[]) => { for (const m of ms) { geom.get(m.id)!.pts = m.pts; refresh(m.id) } }
    // Which moves could make room at all: a spot stays blocked while a line
    // that is not moved crosses it, and a shape never moves. So a spot's
    // blockers are read once, and a move (or pair) that leaves every spot
    // blocked by some other line is not tried — exactly the moves the test
    // below would refuse, without building the whole page's lines for each
    // (with many moves the pairs below are thousands; LAYOUT-ROBUST-1). A
    // spot blocked by no line at all was refused for its ambiguity, which any
    // move may change: then every move is tried, as before.
    // every spot's own blockers among the unmoved lines, read once: a move (or pair) then asks
    // only whether its own new runs touch the spot — the same answer as rebuilding the page's lines
    // for every move and pair (LAYOUT-SPEED-1)
    const spots = atLine(pts, e.label)
    const spotSolid = spots.map((r) => solid.some((b) => overlapsRect(r, b)))
    const spotLines = spots.map((r) => others.filter(([, g]) => stripsOf(g.pts).some((l) => overlapsRect(r, l))).map(([k]) => k))
    const clearWith = (ms: Move[]): boolean => {
      const moved = ms.map((m) => stripsOf(m.pts))
      const paths = pathsAfter(ms).flatMap((o) => offTrackM(o, pts))
      for (let i = 0; i < spots.length; i++) {
        const r = spots[i]
        if (spotLines[i].some((k) => !ms.some((m) => m.id === k)) || moved.some((ls) => ls.some((l) => overlapsRect(r, l))) || spotSolid[i]) continue
        if (!labelAmbiguity(pts, paths, r).amb) return true
      }
      return false
    }
    const blockers = spotLines.filter((_, i) => !spotSolid[i])
    const anyUnblocked = blockers.some((b) => b.length === 0)
    // a spot's blockers are distinct lines, so only a spot blocked by one or two lines can be
    // cleared by moving one or two: those, keyed, answer each move or pair at once (the same
    // answer as testing every spot — LAYOUT-SPEED-1)
    const pairKey = (a: string, b: string): string => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`)
    const clearable = new Set<string>()
    for (const b of blockers) if (b.length === 1) clearable.add(b[0]); else if (b.length === 2) clearable.add(pairKey(b[0], b[1]))
    const mayClear = (ids: string[]): boolean => anyUnblocked || ids.some((k) => clearable.has(k))
      || (ids.length === 2 && clearable.has(pairKey(ids[0], ids[1])))
    const single = moves.find((m) => mayClear([m.id]) && clearWith([m]))
    if (single) { apply([single]); continue }
    // two lines may have to move: the second must still pass the stub terms
    // once the first has moved, so the pair is checked in that order
    let pairsTried = 0
    pairs: for (let i = 0; i < moves.length; i++) {
      for (let j = 0; j < moves.length; j++) {
        const a = moves[i], b = moves[j]
        if (a.id === b.id || !mayClear([a.id, b.id])) continue
        // a bounded search: each pair tried rebuilds the page's lines, and on
        // a large drawing a label had tens of thousands of them (the review
        // set's most is 606); past the budget the label keeps the room it has
        if (++pairsTried > LABEL_ROOM_PAIRS) break pairs
        if (!clearWith([a, b])) continue
        const keep = geom.get(a.id)!.pts
        const aBefore = { overlaps: conflicts(a.id, keep), crosses: crossesOf(a.id, keep), hops: hopsOf(a.id, keep) }
        apply([a])
        if (conflicts(b.id, b.pts) > conflicts(b.id, geom.get(b.id)!.pts)
          || crossesOf(b.id, b.pts) > crossesOf(b.id, geom.get(b.id)!.pts)
          || hopsOf(b.id, b.pts) > hopsOf(b.id, geom.get(b.id)!.pts)) {
          geom.get(a.id)!.pts = keep; refresh(a.id)
          continue
        }
        const keepB = geom.get(b.id)!.pts
        apply([b])
        // and the first must still pass once the second has moved: checked
        // only one way, two moved runs crossed each other twice (M18,
        // x-erd-td-3 "has" and "places")
        if (conflicts(a.id, a.pts) > aBefore.overlaps || crossesOf(a.id, a.pts) > aBefore.crosses || hopsOf(a.id, a.pts) > aBefore.hops) {
          geom.get(b.id)!.pts = keepB; refresh(b.id)
          geom.get(a.id)!.pts = keep; refresh(a.id)
          continue
        }
        break pairs
      }
    }
  }
}

/**
 * Take connectors out of frames they neither start nor end in (P14, D6).
 *
 * A frame is passed through by the router — an edge into a child has to
 * cross its border — so the shortest path from one section to another often
 * cuts straight across a third, and reads as if it belonged there. Charging
 * the foreign frames during the main pass sent every such connector into the
 * gutters at once, where they crossed each other: measured over the sectioned
 * review set, transits 63 → 47 but routed crossings 211 → 228. So it is a
 * repair instead, worst transit first: the connector is routed again with its
 * foreign frames charged per pixel inside (`SoftRegion`), with its slots and
 * then with free faces, and the new route is kept only when it runs less
 * inside foreign frames (and never more inside the frames proper), crosses
 * no more of the connectors already drawn, stays clear of every shape and of
 * frame titles it was clear of, and is not much longer (≤ +240 px, or +50 %).
 * Measured as a repair, over the 77 review diagrams against no repair at all:
 * transits 59 → 39, routed crossings 236 → 224.
 */
export function leaveForeignFrames(
  geom: Map<string, { pts: Vec[]; verify: Rect[] }>,
  work: DEdge[],
  foreignFor: (e: DEdge) => SoftRegion[],
  reroute: (e: DEdge, soft: SoftRegion[], keepSlots: boolean) => Vec[],
  titlesFor: (e: DEdge) => RouterRect[],
): void {
  if (!FOREIGN_FRAME_COST) return
  const byId = new Map(work.map((e) => [e.id, e]))
  const inside = (pts: Vec[], soft: SoftRegion[]): number => {
    let t = 0
    for (const r of soft) t += softPenalty(pts, [{ ...r, cost: 1 }])
    return t
  }
  // the frames themselves, without the border band: what the reader sees
  // as a line through a section (the audit's D6). A route may trade a run
  // along a border for less of the band, never for more of the frame.
  const k = FOREIGN_BORDER
  const core = (pts: Vec[], soft: SoftRegion[]): number =>
    inside(pts, soft.map((r) => ({ ...r, x: r.x + k, y: r.y + k, w: Math.max(0, r.w - 2 * k), h: Math.max(0, r.h - 2 * k) })))
  const length = (pts: Vec[]): number => {
    let t = 0
    for (let i = 0; i + 1 < pts.length; i++) t += Math.abs(pts[i + 1].x - pts[i].x) + Math.abs(pts[i + 1].y - pts[i].y)
    return t
  }
  const crossesOf = (e: DEdge, pts: Vec[]): number => {
    let n = 0
    for (const [other, g] of geom) {
      if (other === e.id) continue
      const o = byId.get(other)
      if (!o || [o.from.node, o.to.node].some((k) => k === e.from.node || k === e.to.node)) continue
      if (polylinesCross(pts, g.pts)) n++
    }
    return n
  }
  const todo = work
    .filter((e) => geom.has(e.id))
    .map((e) => {
      const soft = foreignFor(e)
      return { e, soft, t: soft.length ? inside(geom.get(e.id)!.pts, soft) : 0 }
    })
    .filter((x) => x.t > 4)
    .sort((a, b) => b.t - a.t || (a.e.id < b.e.id ? -1 : 1))
  for (const { e, soft, t } of todo) {
    const g = geom.get(e.id)!
    const c0 = crossesOf(e, g.pts)
    const len0 = length(g.pts)
    const core0 = core(g.pts, soft)
    const bands = titlesFor(e)
    const clearOfTitles = !pathBlocked(g.pts, bands)
    let best: { pts: Vec[]; c: number; t: number; len: number } | null = null
    for (const keep of [true, false]) {
      let pts: Vec[]
      try { pts = reroute(e, soft, keep) } catch { continue }
      if (pts.length < 2) continue
      const t1 = inside(pts, soft)
      if (t1 > t - 4 || core(pts, soft) > core0 + 1) continue
      if (!pathIsClear(pts, g.verify, 1)) continue
      if (clearOfTitles && pathBlocked(pts, bands)) continue
      const len = length(pts)
      if (len > len0 + Math.max(FOREIGN_DETOUR, 0.5 * len0)) continue
      // A new track beside another connector's is fine here: lane separation
      // and the bundler run after this and give it a lane of its own.
      // (Refusing it, 312 of 1288 tries were lost and transits stayed.)
      const c = crossesOf(e, pts)
      if (c > c0) continue
      if (!best || c < best.c || (c === best.c && (t1 < best.t - 1 || (Math.abs(t1 - best.t) <= 1 && len < best.len)))) best = { pts, c, t: t1, len }
    }
    if (best) g.pts = best.pts
  }
}

/** How much longer, at least, a connector taken out of a foreign frame may get, px. */
const FOREIGN_DETOUR = 240

/**
 * Send a connector round the outside of the drawing when the way through the
 * middle crosses other connectors.
 *
 * The principle the competitor publishes for exactly this: "the return from
 * Disconnecting to Idle is a line up the side, not an arc across the middle
 * of the diagram". Measured on the reported e-commerce chart, the two
 * webhooks returning to the Edge section and the nightly job's connectors
 * crossed 16 others between them by running through the middle — the
 * shortest path is not the readable one when it has to cut the whole flow.
 *
 * For each *returning* connector that still crosses something, worst first
 * (direction read off the connectors themselves): leave the
 * source by one face, run along a channel just outside everything drawn,
 * and enter the target by the same face — tried on all four sides. Kept
 * only when it clears every shape and crosses strictly fewer connectors,
 * and is not absurdly long (≤ 2× the route it replaces, plus 200 px).
 * It may add at most four turns and may not run on another connector's
 * track. Each side's channel takes connectors on separate lanes, and at most
 * three, so they stay inside the page margin. Pinned ports and bus members
 * stay.
 */
function perimeterRoutes(
  geom: Map<string, { pts: Vec[]; verify: Rect[] }>,
  work: DEdge[],
  nodes: Record<string, DNode>,
  frozen: Set<string>,
): void {
  const byId = new Map(work.map((e) => [e.id, e]))
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
  for (const n of Object.values(nodes)) {
    if (n.hidden) continue
    x0 = Math.min(x0, n.x); y0 = Math.min(y0, n.y)
    x1 = Math.max(x1, n.x + n.w); y1 = Math.max(y1, n.y + n.h)
  }
  if (!Number.isFinite(x0)) return
  const MARGIN = 18
  const PITCH = LANE_PITCH
  const MAX_LANES = 3
  const crossesOf = (id: string, pts: Vec[]): number => {
    const e = byId.get(id)!
    const box = boxOf(pts)
    let n = 0
    for (const [other, g] of geom) {
      // the box from the route as it stands: some passes set `g.pts` without `refresh`
      if (other === id || !boxesNear(box, boxOf(g.pts))) continue
      const o = byId.get(other)
      if (!o || [o.from.node, o.to.node].some((k) => k === e.from.node || k === e.to.node)) continue
      if (polylinesCross(pts, g.pts)) n++
    }
    return n
  }
  const length = (pts: Vec[]): number => {
    let t = 0
    for (let i = 0; i + 1 < pts.length; i++) t += Math.abs(pts[i + 1].x - pts[i].x) + Math.abs(pts[i + 1].y - pts[i].y)
    return t
  }
  // Only *returns* go round. The principle is about a connector flowing back
  // against the reading direction; sent round the outside, a forward one is a
  // detour, not a readable line — measured, Catalogue → Session cache looped
  // under the whole Data section. The router is not told the direction, so it
  // is read off the connectors: the axis they travel most, the way most go.
  let sx = 0, sy = 0, ax = 0, ay = 0
  for (const e of work) {
    const a = nodes[e.from.node!], b = nodes[e.to.node!]
    if (!a || !b) continue
    const dx = b.x + b.w / 2 - (a.x + a.w / 2), dy = b.y + b.h / 2 - (a.y + a.h / 2)
    sx += Math.sign(dx); sy += Math.sign(dy); ax += Math.abs(dx); ay += Math.abs(dy)
  }
  const flowX = ax >= ay
  const flowSign = (flowX ? sx : sy) >= 0 ? 1 : -1
  const returns = (e: DEdge): boolean => {
    const a = nodes[e.from.node!], b = nodes[e.to.node!]
    if (!a || !b) return false
    const d = flowX ? b.x + b.w / 2 - (a.x + a.w / 2) : b.y + b.h / 2 - (a.y + a.h / 2)
    return d * flowSign < -(flowX ? Math.min(a.w, b.w) : Math.min(a.h, b.h))
  }
  const lanes: Record<string, number> = { n: 0, s: 0, e: 0, w: 0 }
  const todo = work
    .filter((e) => geom.has(e.id) && !frozen.has(e.id) && !pinned(e.from) && !pinned(e.to) && returns(e))
    .map((e) => ({ e, c: crossesOf(e.id, geom.get(e.id)!.pts) }))
    .filter((t) => t.c > 0)
    .sort((a, b) => b.c - a.c || (a.e.id < b.e.id ? -1 : 1))
  for (const { e } of todo) {
    const g = geom.get(e.id)!
    const c0 = crossesOf(e.id, g.pts)
    if (!c0) continue
    const A = nodes[e.from.node!], B = nodes[e.to.node!]
    if (!A || !B || A === B || A.rotation || B.rotation) continue
    const len0 = length(g.pts)
    const blockers = g.verify.map((o) => inflateRect(o, 2))
    let best: { pts: Vec[]; c: number; len: number; side: PortSide } | null = null
    // Side channels too for a labelled connector — a return up the side is
    // the point. (Its label can sit past the page's margin; the page grows
    // to hold routed lines and labels on paste — `routedExtent`.)
    const sides = ["s", "n", "w", "e"] as PortSide[]
    const through = (pts: Vec[], n: DNode): boolean => {
      const r = { x: n.x + 2, y: n.y + 2, w: n.w - 4, h: n.h - 4 }
      for (let i = 1; i + 2 < pts.length; i++) if (pathBlocked([pts[i], pts[i + 1]], [r])) return true
      return false
    }
    for (const side of sides) {
      if (lanes[side] >= MAX_LANES) continue
      // the channel is joined by the same face at both ends; a captioned
      // tile has no bottom face to join by (`captionedTile`)
      if (side === "s" && (captionedTile(A) || captionedTile(B))) continue
      const k = lanes[side] * PITCH
      const pa = anchorAt(A, side, 0).p, pb = anchorAt(B, side, 0).p
      const out = portNormal(side)
      // the two points where the connector joins and leaves the channel
      let p1: Vec, p2: Vec
      if (side === "s") { const Y = y1 + MARGIN + k; p1 = { x: pa.x, y: Y }; p2 = { x: pb.x, y: Y } }
      else if (side === "n") { const Y = y0 - MARGIN - k; p1 = { x: pa.x, y: Y }; p2 = { x: pb.x, y: Y } }
      else if (side === "w") { const X = x0 - MARGIN - k; p1 = { x: X, y: pa.y }; p2 = { x: X, y: pb.y } }
      else { const X = x1 + MARGIN + k; p1 = { x: X, y: pa.y }; p2 = { x: X, y: pb.y } }
      // each leg found by the obstacle-avoiding search, so a shape between a
      // node and the edge of the drawing is walked round, not refused
      let pts: Vec[]
      try {
        const into = { x: -out.x, y: -out.y }
        const leg1 = routeOrthogonal({ from: pa, fromDir: out, to: p1, toDir: into, obstacles: g.verify, clearance: SMART_CLEAR }).points
        const leg2 = routeOrthogonal({ from: p2, fromDir: into, to: pb, toDir: out, obstacles: g.verify, clearance: SMART_CLEAR }).points
        pts = simplifyRun([...leg1, ...leg2])
      } catch {
        continue
      }
      if (pts.length < 2 || pathBlocked(pts, blockers)) continue
      // its own ends are not obstacles to the search, so it could reach the
      // far face of a shape by going straight through it — measured, into
      // Orders DB from below, through the cylinder; only the first and last
      // runs may touch the shapes they join
      if (through(pts, A) || through(pts, B)) continue
      // no more than four extra turns: a detour that zig-zags round the
      // drawing is not a line up the side
      if (pts.length - g.pts.length > 4) continue
      // and never onto another connector's track (P2) — measured, one did,
      // on the incident runbook, and stub separation could not undo it
      const mine = runsOf(pts)
      let onTrack = false
      for (const [other, og] of geom) {
        if (other === e.id) continue
        const o = byId.get(other)
        if (o && !TRUNK(e, o) && sharedLength(mine, runsOf(og.pts)) > 0) { onTrack = true; break }
      }
      if (onTrack) continue
      const c = crossesOf(e.id, pts)
      if (c >= c0) continue
      const len = length(pts)
      // the long way round has to pay for itself: each crossing it saves
      // buys at most `DETOUR_PER_CROSSING` of extra line, and never more than
      // 1.6× the direct route. Allowed 2× + 200 for one crossing, it sent
      // Step Functions → Workload Router round the top of the whole aircraft
      // chart when a short path through open space was free
      // the long way round has to pay for itself: per crossing saved, at most
      // the larger of 600 px or 30 % of the direct route. Allowed 2× + 200
      // for one crossing, it sent Step Functions → Workload Router over the
      // top of the whole aircraft chart, 3222 → 4643 px, to save one crossing
      if (len > 2 * len0 + 200 || len - len0 > (c0 - c) * Math.max(600, 0.3 * len0)) continue
      if (!best || c < best.c || (c === best.c && len < best.len)) best = { pts, c, len, side }
    }
    if (best) {
      g.pts = best.pts
      lanes[best.side]++
    }
  }
}

/** Drop repeated points and interior points on a straight run. */
function simplifyRun(pts: Vec[]): Vec[] {
  const out = [...pts]
  let changed = true
  while (changed) {
    changed = false
    for (let i = out.length - 1; i >= 1; i--) {
      if (Math.abs(out[i - 1].x - out[i].x) < 0.5 && Math.abs(out[i - 1].y - out[i].y) < 0.5) {
        out.splice(i, 1)
        changed = true
      }
    }
    for (let i = out.length - 2; i >= 1; i--) {
      const a = out[i - 1], b = out[i], c = out[i + 1]
      if ((Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - c.x) < 0.5) || (Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - c.y) < 0.5)) {
        out.splice(i, 1)
        changed = true
      }
    }
  }
  return out
}

const turn = (o: Vec, a: Vec, b: Vec): number =>
  (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)

/** Do two polylines properly cross anywhere? Touching and collinear runs do not count. */
/** How many times two polylines properly cross — each one a hop on the page. */
function crossPoints(a: Vec[], b: Vec[]): number {
  let n = 0
  for (let i = 0; i + 1 < a.length; i++) {
    for (let j = 0; j + 1 < b.length; j++) {
      const p = a[i], q = a[i + 1], r = b[j], s = b[j + 1]
      const d1 = turn(r, s, p), d2 = turn(r, s, q), d3 = turn(p, q, r), d4 = turn(p, q, s)
      if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) n++
    }
  }
  return n
}

function polylinesCross(a: Vec[], b: Vec[]): boolean {
  for (let i = 0; i + 1 < a.length; i++) {
    for (let j = 0; j + 1 < b.length; j++) {
      const p = a[i], q = a[i + 1], r = b[j], s = b[j + 1]
      const d1 = turn(r, s, p), d2 = turn(r, s, q), d3 = turn(p, q, r), d4 = turn(p, q, s)
      if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true
    }
  }
  return false
}

/**
 * An end whose attachment point `separateStubs` may not move. A soft cardinal
 * port only names the face (`EdgeEnd.soft`), so it may slide along it.
 *
 * Only the stub pass reads this. Letting slot spreading (pass 2) slide soft
 * ports too was measured and rejected: it added crossings with no overlap to
 * show for them — `git` 0 → 2. The stub pass never trades worse than one
 * crossing revealed for one overlap removed.
 */
const pinned = (end: DEdge["from"]): boolean =>
  !!end.port && !(end.soft && sideIsCardinal(end.port))

/** Slot fraction for rank `i` of `n` attachments sharing one face. */
const slotT = (i: number, n: number): number =>
  ((i + 1) / (n + 1) - 0.5) * SLOT_SPREAD * 2

/**
 * Above this many connectors the crossing search costs more than the frame it
 * would improve — it is O(rounds · pairs · E²) on the chord proxy.
 */
const CROSSING_EDGE_MAX = 120

interface LaneSeg {
  id: string
  index: number
  axis: "h" | "v"
  c: number
  lo: number
  hi: number
}

/**
 * Push apart interior runs that different connectors would draw on top of one
 * another. Only runs that touch neither port are movable, and any shift that
 * would drive a route into a shape is rolled back, so this can improve the
 * picture but never break the no-penetration guarantee.
 */
function separateLanes(
  geom: Map<string, { pts: Vec[]; verify: Rect[] }>,
): void {
  const segs: LaneSeg[] = []
  for (const [id, g] of geom) {
    const p = g.pts
    for (let i = 1; i + 2 < p.length; i++) {
      const a = p[i],
        b = p[i + 1]
      const dx = Math.abs(b.x - a.x),
        dy = Math.abs(b.y - a.y)
      if (dx < 1 && dy < 1) continue
      segs.push(
        dx >= dy
          ? {
              id,
              index: i,
              axis: "h",
              c: a.y,
              lo: Math.min(a.x, b.x),
              hi: Math.max(a.x, b.x),
            }
          : {
              id,
              index: i,
              axis: "v",
              c: a.x,
              lo: Math.min(a.y, b.y),
              hi: Math.max(a.y, b.y),
            },
      )
    }
  }
  // bucket by axis + quantised coordinate so near-collinear runs meet
  const groups = new Map<string, LaneSeg[]>()
  for (const s of segs) {
    const k = `${s.axis}|${Math.round(s.c / LANE_PITCH)}`
    ;(groups.get(k) ?? groups.set(k, []).get(k)!).push(s)
  }

  const shifts = new Map<
    string,
    { index: number; axis: "h" | "v"; d: number }[]
  >()
  for (const list of groups.values()) {
    if (list.length < 2) continue
    // only the ones that genuinely overlap each other
    const byEdge = new Map<string, LaneSeg>()
    for (const s of list) {
      const prev = byEdge.get(s.id)
      if (!prev || s.hi - s.lo > prev.hi - prev.lo) byEdge.set(s.id, s)
    }
    const uniq = [...byEdge.values()].sort((a, b) => (a.id < b.id ? -1 : 1))
    if (uniq.length < 2) continue
    const overlapping = uniq.filter((s) =>
      uniq.some(
        (o) =>
          o !== s && Math.min(s.hi, o.hi) - Math.max(s.lo, o.lo) > LANE_PITCH,
      ),
    )
    if (overlapping.length < 2) continue
    const n = overlapping.length
    for (let i = 0; i < n; i++) {
      const d = (i - (n - 1) / 2) * LANE_PITCH
      if (!d) continue
      const s = overlapping[i]
      ;(shifts.get(s.id) ?? shifts.set(s.id, []).get(s.id)!).push({
        index: s.index,
        axis: s.axis,
        d,
      })
    }
  }

  for (const [id, list] of shifts) {
    const g = geom.get(id)!
    const moved = g.pts.map((p) => ({ ...p }))
    for (const { index, axis, d } of list) {
      if (index < 1 || index + 2 >= moved.length) continue
      if (axis === "h") {
        moved[index].y += d
        moved[index + 1].y += d
      } else {
        moved[index].x += d
        moved[index + 1].x += d
      }
    }
    // Reject a shift that would push the route into — or hard up against —
    // a shape; a lane that hugs a border looks worse than the overlap did.
    if (
      !pathBlocked(
        moved,
        g.verify.map((o) => inflateRect(o, LANE_PITCH)),
      )
    )
      g.pts = moved
  }
}

/**
 * The cache key is a digest of every node rect and every edge endpoint, so on
 * a 500-shape document it is a 60 kB string — and building it once per edge
 * costs more than the memo saves. Since a React render hands the same three
 * arrays to every `routeEdge` call, remembering the last argument identities
 * skips the digest entirely for all but the first edge of a frame.
 */
let lastKeyArgs: {
  e: DEdge[]
  n: Record<string, DNode>
  o: DNode[]
  key: string
} | null = null

function graphRoutes(
  edges: DEdge[],
  nodes: Record<string, DNode>,
  obstacles: DNode[],
  theme?: Theme,
): Record<string, RouteResult> {
  let key: string
  if (
    lastKeyArgs &&
    lastKeyArgs.e === edges &&
    lastKeyArgs.n === nodes &&
    lastKeyArgs.o === obstacles
  ) {
    key = lastKeyArgs.key
  } else {
    key = graphKey(edges, nodes, obstacles)
    lastKeyArgs = { e: edges, n: nodes, o: obstacles, key }
  }
  const hit = graphCache.get(key)
  if (hit) {
    routingWork += hitWork.get(hit) ?? 0
    return hit
  }
  const w0 = routingWork
  const out = routeGraph(edges, nodes, obstacles, {}, theme)
  hitWork.set(out, routingWork - w0)
  graphCache.set(key, out)
  if (graphCache.size > GRAPH_CACHE_MAX) {
    graphCache.delete(graphCache.keys().next().value as string)
  }
  return out
}

const sideIsCardinal = (s: PortSide): boolean =>
  s === "n" || s === "s" || s === "e" || s === "w"

const CARDINALS: PortSide[] = ["n", "e", "s", "w"]

/**
 * A port point shifted along its own side. `t` is a signed fraction of the
 * side length, 0 = the midpoint, ±0.5 = the corners. Slotting is what stops
 * five connectors arriving at one node from all stacking on the same pixel.
 */
export function slotPoint(n: DNode, side: PortSide, t = 0): Vec {
  // In pixels as well as in fractions: 0.34 of a 64 px face is 10 px from
  // its end, which on a rounded box is the corner — 97 arrowheads sat on a
  // corner at exactly that clamp (the audit's D8a). A slot keeps clear of the
  // corner by `CORNER_CLEAR`, and on a face too short for that it stays
  // central.
  // the face the connector meets — the outline's, not the box's: a service
  // tile's glyph is a 95 px face inside a 164 px box, and clamped against the
  // box its spread slots slid onto the glyph's corners ("the connectors are not
  // properly connected", aws-three-tier). For a box-shaped outline the two
  // are the same.
  const ring = outlineRing(n).pts
  const ext = ring.length ? ringExtent(ring) : null
  const rw = ext ? ext.w : n.w
  const rh = ext ? ext.h : n.h
  const face = side === "n" || side === "s" ? rw : side === "e" || side === "w" ? rh : 0
  const lim = face > 0 && !VERTEX_KINDS.has(n.kind)
    ? Math.max(0, Math.min(SLOT_MAX, 0.5 - CORNER_CLEAR / face))
    : SLOT_MAX
  const k = Math.max(-lim, Math.min(lim, t))
  // The attachment slides along the shape's own outline, by arc length —
  // sliding it along the bounding box is what left connectors hanging in the
  // empty corner of a diamond. `anchorAt` clamps, so a slot can never leave
  // the shape. On a straight axis-aligned face this reproduces the old
  // arithmetic exactly.
  const a = anchorAt(n, side, k)
  // Whole pixels along a flat face: two nearly-aligned ports must produce a
  // segment that is exactly axis-aligned, not one that is 0.2 px off and
  // therefore neither simplifiable nor testable. Only the coordinate that
  // runs *along* the face is rounded, so the point stays on the outline.
  if (Math.abs(a.n.x) > 0.999) return { x: a.p.x, y: Math.round(a.p.y) }
  if (Math.abs(a.n.y) > 0.999) return { x: Math.round(a.p.x), y: a.p.y }
  return a.p
}

/** An outline's width and height, once per (cached, shared) ring (A0 PR 7.3: measured per slot before). */
const ringExtents = new WeakMap<Vec[], { w: number; h: number }>()
function ringExtent(ring: Vec[]): { w: number; h: number } {
  let e = ringExtents.get(ring)
  if (!e) {
    e = {
      w: Math.max(...ring.map((p) => p.x)) - Math.min(...ring.map((p) => p.x)),
      h: Math.max(...ring.map((p) => p.y)) - Math.min(...ring.map((p) => p.y)),
    }
    ringExtents.set(ring, e)
  }
  return e
}

/** How near a box corner an attachment may come, px. */
const CORNER_CLEAR = 18

/** Shapes whose ports are vertices, so a lone connector sits on the point. */
const VERTEX_KINDS = new Set<string>(["decision"])

/** How far off the midpoint an automatic slot may sit, as a fraction of the side. */
const SLOT_MAX = 0.34
/** Continuous slot for a free port: lean towards the far end of the connector. */
function naturalSlot(n: DNode, side: PortSide, other: Vec): number {
  // A decision's faces meet at its vertices, and a flowchart's branches leave
  // by them: leaning towards the far end slid a lone connector down a slanted
  // face (59 decision ends off their vertex across corpus and templates, the
  // audit's D11). Two on one vertex are still spread, by `slotT`.
  if (VERTEX_KINDS.has(n.kind)) return 0
  const c = centerOf(n)
  if (side === "n" || side === "s") {
    const span = Math.max(n.w, 1) * 2
    return Math.max(-SLOT_MAX, Math.min(SLOT_MAX, (other.x - c.x) / span))
  }
  if (side === "e" || side === "w") {
    const span = Math.max(n.h, 1) * 2
    return Math.max(-SLOT_MAX, Math.min(SLOT_MAX, (other.y - c.y) / span))
  }
  return 0
}

/** Preference order for the faces of `n` when heading towards `other`. */
/**
 * A cloud service tile with a caption: its glyph on top, its name beneath.
 *
 * Connectors meet the glyph (the tile's anchor ring is the glyph's ink box,
 * `engine/anchors.ts`) on its top, left and right — never its bottom, where
 * the caption is: a connector from there either crosses the name or starts
 * under it, short of the icon (25–75 px on the cloud templates, the review's
 * "stops short of its shape"). A connector to something below leaves by a side
 * and turns down: one more bend, but attached, and clear of the text — the
 * same rules every other shape follows. A tile with no caption keeps all four.
 */
export const captionedTile = (n: DNode | undefined): boolean =>
  !!n && n.kind === "cloudTile" && !!(n.text ?? "").trim()

function sidePreference(n: DNode, other: Vec): PortSide[] {
  if (captionedTile(n)) return sidePreferenceOpen(n, other).filter((s) => s !== "s")
  return sidePreferenceOpen(n, other)
}

function sidePreferenceOpen(n: DNode, other: Vec): PortSide[] {
  const c = centerOf(n)
  const dx = other.x - c.x,
    dy = other.y - c.y
  const w: Record<string, number> = {
    e: dx,
    w: -dx,
    s: dy,
    n: -dy,
  }
  return [...CARDINALS].sort(
    (a, b) => w[b] - w[a] || CARDINALS.indexOf(a) - CARDINALS.indexOf(b),
  )
}

interface SmartArgs {
  edge: DEdge
  nA?: DNode
  nB?: DNode
  A: { p: Vec; side: PortSide | null }
  B: { p: Vec; side: PortSide | null }
  an: Vec
  bn: Vec
  clear: number
  obstacles: RouterRect[]
  verifyAgainst: RouterRect[]
  /** explicit attachment override from the whole-graph pass */
  fromSlot?: { side: PortSide; t: number }
  toSlot?: { side: PortSide; t: number }
  /** Face pair used on the previous frame — see RouteOptions.prev. */
  prevSides?: { fs: PortSide; ts: PortSide }
  /** frames this connector neither starts nor ends in: crossed at a cost (P14) */
  soft?: SoftRegion[]
}

interface RouterRect extends Rect {
  id?: string
  band?: boolean
}

const sideOfDir = (dx: number, dy: number): PortSide =>
  Math.abs(dx) >= Math.abs(dy) ? (dx >= 0 ? "e" : "w") : dy >= 0 ? "s" : "n"

/** Which faces a finished polyline left from and arrived at. */
export function sidesOfPolyline(
  pts: Vec[],
): { fs: PortSide; ts: PortSide } | undefined {
  if (pts.length < 2) return undefined
  const a = pts[0],
    b = pts[1]
  const y = pts[pts.length - 1],
    x = pts[pts.length - 2]
  return {
    fs: sideOfDir(b.x - a.x, b.y - a.y),
    ts: sideOfDir(x.x - y.x, x.y - y.y),
  }
}

/**
 * How much better a different face pair has to be before a dragged connector
 * is allowed to jump to it. 1 would mean "flip on any improvement".
 */
const HYSTERESIS = 1.18

export interface SmartRouteResult {
  points: Vec[]
  fromSide: PortSide | null
  toSide: PortSide | null
  score: number
}

/**
 * Window a *verification* set down to the shapes near the two ports. This is
 * only ever used for the degraded dogleg fallback, never for the search
 * itself: `routeOrthogonal` proves its own window is wide enough to contain
 * an optimal path, so windowing its obstacle set would be unsound.
 */
function windowObstacles(
  all: RouterRect[],
  a: Vec,
  b: Vec,
  margin: number,
): RouterRect[] {
  if (all.length <= 24) return all
  const x0 = Math.min(a.x, b.x) - margin,
    x1 = Math.max(a.x, b.x) + margin
  const y0 = Math.min(a.y, b.y) - margin,
    y1 = Math.max(a.y, b.y) + margin
  return all.filter(
    (r) => r.x < x1 && r.x + r.w > x0 && r.y < y1 && r.y + r.h > y0,
  )
}

/**
 * Pick the face pair. The *path* for a given pair is already provably optimal
 * (see router.ts), so the only remaining choice is which of the sixteen face
 * pairs to attach to. The four geometrically plausible pairs are always
 * costed; the remaining twelve are only reached when none of those produces
 * something close to the straight-line bound, which is the case where a
 * back-face take-off genuinely wins.
 */
export function smartRoute(args: SmartArgs): SmartRouteResult {
  const { edge, nA, nB, A, B, an, bn, clear, obstacles, verifyAgainst } = args

  const cA = nA ? centerOf(nA) : A.p
  const cB = nB ? centerOf(nB) : B.p

  // a captioned tile's bottom is its caption: a side chosen for it (a slot,
  // or an importer's soft port) is re-chosen; a port the author stated stays
  const freeOf = (n: DNode | undefined, side: PortSide | undefined, hard: boolean): PortSide | undefined =>
    side && side === "s" && !hard && captionedTile(n) ? undefined : side
  const pinnedFrom = freeOf(nA, args.fromSlot?.side ?? edge.from.port, !!edge.from.port && !edge.from.soft && !args.fromSlot)
  const pinnedTo = freeOf(nB, args.toSlot?.side ?? edge.to.port, !!edge.to.port && !edge.to.soft && !args.toSlot)

  const fromSides: PortSide[] = pinnedFrom
    ? [pinnedFrom]
    : nA
      ? sidePreference(nA, cB)
      : [A.side ?? "e"]
  const toSides: PortSide[] = pinnedTo
    ? [pinnedTo]
    : nB
      ? sidePreference(nB, cA)
      : [B.side ?? "w"]

  const lowerBound = Math.abs(cB.x - cA.x) + Math.abs(cB.y - cA.y)
  const margin = Math.max(200, clear * 6 + Math.min(600, lowerBound * 0.4))

  let best: {
    pts: Vec[]
    score: number
    fs: PortSide | null
    ts: PortSide | null
  } | null = null
  let lastPts: Vec[] = []
  let lastScore = Infinity

  const evaluate = (fs: PortSide, ts: PortSide): number => {
    const fp = nA
      ? slotPoint(
          nA,
          fs,
          args.fromSlot ? args.fromSlot.t : naturalSlot(nA, fs, cB),
        )
      : A.p
    const tp = nB
      ? slotPoint(nB, ts, args.toSlot ? args.toSlot.t : naturalSlot(nB, ts, cA))
      : B.p
    const fd = nA ? portNormal(fs) : an
    const td = nB ? portNormal(ts) : bn
    // The lattice router plans against axis-aligned boxes and needs to start
    // outside one. An outline anchor can sit well inside the box (a triangle's
    // east port is on the hypotenuse), so it is launched from the box border
    // and the real anchor is stitched back on — collinear, so the connector
    // still leaves along one straight axis-aligned run.
    const r = routeOrthogonal({
      from: nA ? launchPoint(nA, fp, fs) : fp,
      fromDir: fd,
      to: nB ? launchPoint(nB, tp, ts) : tp,
      toDir: td,
      obstacles,
      clearance: clear,
      bendCost: BEND_LAMBDA,
      soft: args.soft,
    })
    r.points = stitchEnds(r.points, fp, tp)
    const clean = pathIsClear(r.points, verifyAgainst, 1) ? 0 : 100_000
    const score = clean + r.length + r.bends * BEND_PENALTY + r.penalty
    lastPts = r.points
    lastScore = score
    if (!best || score < best.score) best = { pts: r.points, score, fs, ts }
    return score
  }

  const goodEnough = lowerBound + 2 * BEND_PENALTY + 2 * clear + 4 * STUB
  void margin

  const settle = () => {
    const prev = args.prevSides
    let picked = best!
    if (
      prev &&
      !pinnedFrom &&
      !pinnedTo &&
      (picked.fs !== prev.fs || picked.ts !== prev.ts) &&
      fromSides.includes(prev.fs) &&
      toSides.includes(prev.ts)
    ) {
      const before = picked
      evaluate(prev.fs, prev.ts)
      // `evaluate` only replaces `best` on a strict improvement, so re-read it
      const again = best!
      picked =
        again.fs === prev.fs && again.ts === prev.ts
          ? again
          : lastScore <= before.score * HYSTERESIS
            ? { pts: lastPts, score: lastScore, fs: prev.fs, ts: prev.ts }
            : before
    }
    return finish(picked, args)
  }

  // the four plausible face pairs, always
  for (const fs of fromSides.slice(0, 2)) {
    for (const ts of toSides.slice(0, 2)) evaluate(fs, ts)
  }
  // lean (an import past its budget, `setLeanRouting`): the four plausible face pairs only
  if (best!.score < goodEnough || lean) return settle()

  // nothing plausible worked out — cost the rest
  for (const fs of fromSides) {
    for (const ts of toSides) {
      if (fromSides.indexOf(fs) < 2 && toSides.indexOf(ts) < 2) continue
      evaluate(fs, ts)
    }
  }
  return settle()
}

/**
 * λ — the weight of one bend against one pixel of length, inside the router's
 * own objective. Swept across the 957-route corpus: below ~20 the search
 * starts producing staircases, above ~45 it buys long detours to save a
 * corner. 30 is the flat part of the curve.
 */
const BEND_LAMBDA = 30

/**
 * Bend penalty used when *comparing whole candidate face pairs* against one
 * another. Deliberately higher than λ: a face pair that needs an extra corner
 * to reach the same place is usually the wrong face pair, even when the two
 * paths are close on raw cost.
 */
const BEND_PENALTY = 60

function finish(
  best: { pts: Vec[]; score: number; fs: PortSide | null; ts: PortSide | null },
  args: SmartArgs,
): SmartRouteResult {
  const { A, B, an, bn, clear, verifyAgainst } = args
  let pts = best.pts.length >= 2 ? best.pts : [A.p, B.p]
  const grazed = verifyAgainst.map((o) => inflateRect(o, 2))
  // Belt and braces: if the lattice result still grazes a shape (degenerate
  // geometry, zero-size nodes), fall back to the exhaustive single-dogleg
  // search, which only ever returns a verified-clean path. The candidate set
  // is windowed to the shapes near the two ports — the dogleg cannot use a
  // corridor derived from a shape on the far side of the page anyway, and the
  // unwindowed version costs O(shapes²) per edge.
  if (pathBlocked(pts, grazed)) {
    const sideDir = (side: PortSide | null, fallback: Vec): Vec => {
      switch (side) {
        case 'n': return { x: 0, y: -1 };
        case 's': return { x: 0, y: 1 };
        case 'e': return { x: 1, y: 0 };
        case 'w': return { x: -1, y: 0 };
        case 'ne': return { x: Math.SQRT1_2, y: -Math.SQRT1_2 };
        case 'nw': return { x: -Math.SQRT1_2, y: -Math.SQRT1_2 };
        case 'se': return { x: Math.SQRT1_2, y: Math.SQRT1_2 };
        case 'sw': return { x: -Math.SQRT1_2, y: Math.SQRT1_2 };
        default: return fallback;
      }
    };
    const sn = sideDir(best.fs, an);
    const tn = sideDir(best.ts, bn);
    const s0 = { x: pts[0].x + sn.x * STUB, y: pts[0].y + sn.y * STUB }
    const e0 = pts[pts.length - 1]
    const t0 = { x: e0.x + tn.x * STUB, y: e0.y + tn.y * STUB }
    const near = windowObstacles(verifyAgainst, pts[0], e0, clear * 8 + 120)
    const alt = bestSafeFallback(
      pts[0],
      s0,
      t0,
      e0,
      near.map((o) => inflateRect(o, clear)),
      clear,
    )
    if (!pathBlocked(alt, grazed)) pts = alt
  }
  void B
  return { points: pts, fromSide: best.fs, toSide: best.ts, score: best.score }
}

/** Point at fraction t along a polyline — used to place labels. */
export function pointAt(pts: Vec[], t: number): Vec {
  if (pts.length < 2) return pts[0] ?? { x: 0, y: 0 }
  const segs: number[] = []
  let total = 0
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
    segs.push(l)
    total += l
  }
  let want = total * Math.max(0, Math.min(1, t))
  for (let i = 0; i < segs.length; i++) {
    if (want <= segs[i]) {
      const f = segs[i] ? want / segs[i] : 0
      return {
        x: pts[i].x + (pts[i + 1].x - pts[i].x) * f,
        y: pts[i].y + (pts[i + 1].y - pts[i].y) * f,
      }
    }
    want -= segs[i]
  }
  return pts[pts.length - 1]
}

/** Nearest point on the polyline — used for hit-testing and waypoint insert. */
export function nearestOnPath(
  pts: Vec[],
  p: Vec,
): { point: Vec; dist: number; index: number } {
  let best = { point: pts[0], dist: Infinity, index: 0 }
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1],
      b = pts[i]
    const dx = b.x - a.x,
      dy = b.y - a.y
    const len2 = dx * dx + dy * dy || 1
    let t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2
    t = Math.max(0, Math.min(1, t))
    const q = { x: a.x + dx * t, y: a.y + dy * t }
    const d = Math.hypot(p.x - q.x, p.y - q.y)
    if (d < best.dist) best = { point: q, dist: d, index: i }
  }
  return best
}

/**
 * Insert corner points so every consecutive pair is axis-aligned. Used when a
 * route is driven by explicit waypoints — the user places a point, we keep the
 * right angles. Never removes a user point; only adds the corner between two.
 */
export function orthogonalize(pts: Vec[], an?: Vec, bn?: Vec): Vec[] {
  if (pts.length < 2) return pts
  const out: Vec[] = [pts[0]]
  for (let i = 1; i < pts.length; i++) {
    const a = out[out.length - 1]
    const b = pts[i]
    const dx = Math.abs(b.x - a.x),
      dy = Math.abs(b.y - a.y)
    if (dx < 0.5 || dy < 0.5) {
      out.push(b)
      continue
    }
    // choose the corner that continues the current direction where we can
    const prev = out.length >= 2 ? out[out.length - 2] : undefined
    let horizFirst: boolean
    if (i === 1 && an && (Math.abs(an.x) > 0.5 || Math.abs(an.y) > 0.5)) {
      horizFirst = Math.abs(an.x) > Math.abs(an.y)
    } else if (
      i === pts.length - 1 &&
      bn &&
      (Math.abs(bn.x) > 0.5 || Math.abs(bn.y) > 0.5)
    ) {
      horizFirst = !(Math.abs(bn.x) > Math.abs(bn.y))
    } else if (prev) {
      horizFirst = Math.abs(a.y - prev.y) < 0.5 // we arrived horizontally
    } else {
      horizFirst = dx >= dy
    }
    out.push(horizFirst ? { x: b.x, y: a.y } : { x: a.x, y: b.y })
    out.push(b)
  }
  // strip duplicates and collinear runs
  const clean: Vec[] = []
  for (const p of out) {
    const last = clean[clean.length - 1]
    if (last && Math.abs(last.x - p.x) < 0.5 && Math.abs(last.y - p.y) < 0.5)
      continue
    clean.push(p)
  }
  const simp: Vec[] = clean.length ? [clean[0]] : []
  for (let i = 1; i < clean.length - 1; i++) {
    const p = clean[i - 1],
      c = clean[i],
      n = clean[i + 1]
    const col =
      (Math.abs(p.x - c.x) < 0.5 && Math.abs(c.x - n.x) < 0.5) ||
      (Math.abs(p.y - c.y) < 0.5 && Math.abs(c.y - n.y) < 0.5)
    if (!col) simp.push(c)
  }
  if (clean.length > 1) simp.push(clean[clean.length - 1])
  return simp
}

export interface RouteSegment {
  index: number // segment between points[index] and points[index+1]
  axis: "h" | "v"
  a: Vec
  b: Vec
  mid: Vec
  length: number
  /** an end that coincides with a node anchor cannot be freely moved */
  movable: boolean
}

/**
 * Draggable straight runs of a route. The first and last segments touch the
 * node anchors, so moving them would tear the connector off its port — those
 * are reported with `movable:false` and the UI does not offer a handle.
 */
export function segmentsOf(points: Vec[], minLength = 22): RouteSegment[] {
  const out: RouteSegment[] = []
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i],
      b = points[i + 1]
    const dx = Math.abs(b.x - a.x),
      dy = Math.abs(b.y - a.y)
    const axis: "h" | "v" = dx >= dy ? "h" : "v"
    const length = Math.max(dx, dy)
    if (length < minLength) continue
    if ((axis === "h" && dy > 0.6) || (axis === "v" && dx > 0.6)) continue // not axis-aligned
    const movable = i > 0 && i < points.length - 2
    out.push({
      index: i,
      axis,
      a,
      b,
      mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      length,
      movable,
    })
  }
  return out
}

/**
 * Move one straight run perpendicular to itself, returning the new interior
 * point list (route points minus the two node anchors). Point COUNT never
 * changes — dragging reshapes the existing route rather than littering it with
 * new points. Explicit insertion is a separate, user-invoked action.
 */
export function moveSegment(
  points: Vec[],
  index: number,
  axis: "h" | "v",
  to: Vec,
): Vec[] {
  let pts = points.map((p) => ({ ...p }))
  if (index < 0 || index + 1 >= pts.length) return pts.slice(1, -1)
  const last = pts.length - 1
  // Reported: "when I try to move it, it is not moving the connector
  // seamlessly — it creates many more random waypoints and breaks it", and "even
  // if the connector overlaps itself it doesn't subtract that and form a clean
  // shorter path". Moving the first or last run moved the point beside the
  // anchor but not the anchor, leaving a diagonal the router then patched with
  // extra turns; and every point of the result was kept, collinear ones,
  // zero-length ones and back-and-forth spikes included.
  //
  // So an end run that moves keeps its anchor with a short elbow off the
  // shape, and the whole path is normalised before it is stored.
  const ELBOW = 20
  const set = (p: Vec): void => { if (axis === "h") p.y = to.y; else p.x = to.x }
  if (index === 0 && last >= 1) {
    const a = pts[0], b = pts[1]
    const dir = axis === "h" ? Math.sign(b.x - a.x) || 1 : Math.sign(b.y - a.y) || 1
    const off = axis === "h" ? { x: a.x + dir * ELBOW, y: a.y } : { x: a.x, y: a.y + dir * ELBOW }
    const bend = axis === "h" ? { x: off.x, y: to.y } : { x: to.x, y: off.y }
    set(pts[1])
    pts = [a, off, bend, ...pts.slice(1)]
  } else if (index + 1 === last) {
    const a = pts[last - 1], b = pts[last]
    const dir = axis === "h" ? Math.sign(a.x - b.x) || 1 : Math.sign(a.y - b.y) || 1
    const off = axis === "h" ? { x: b.x + dir * ELBOW, y: b.y } : { x: b.x, y: b.y + dir * ELBOW }
    const bend = axis === "h" ? { x: off.x, y: to.y } : { x: to.x, y: off.y }
    set(pts[last - 1])
    pts = [...pts.slice(0, last), bend, off, b]
  } else {
    set(pts[index]); set(pts[index + 1])
  }
  // the two node anchors stay put; drop them from the stored waypoints
  return normalizeOrthogonal(pts).slice(1, -1)
}

/**
 * The same orthogonal path with nothing redundant in it: no repeated points,
 * no point in the middle of a straight run, and no spike — a run that goes out
 * and comes back along itself, which draws the connector over its own line.
 * A spike folds into the shorter path it was hiding. The two ends never move.
 */
export function normalizeOrthogonal(points: Vec[]): Vec[] {
  let pts = points.map((p) => ({ x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 }))
  const same = (a: Vec, b: Vec): boolean => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5
  for (let changed = true; changed;) {
    changed = false
    const out: Vec[] = []
    for (const p of pts) if (!out.length || !same(out[out.length - 1], p)) out.push(p)
    for (let i = out.length - 2; i >= 1; i--) {
      const a = out[i - 1], b = out[i], c = out[i + 1]
      const vertical = Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - c.x) < 0.5
      const horizontal = Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - c.y) < 0.5
      // collinear, whether it carries on (a straight run) or turns back on
      // itself (a spike): either way b is redundant, and dropping a spike's
      // tip leaves the shorter path
      if (vertical || horizontal) { out.splice(i, 1); changed = true }
    }
    pts = out
  }
  return pts
}

/** Materialise a computed route as waypoints without changing its shape. */
export const interiorOf = (points: Vec[]): Vec[] =>
  points.slice(1, -1).map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) }))

// ── crossing jumps ───────────────────────────────────────────────
interface Seg {
  a: Vec
  b: Vec
  axis: "h" | "v"
}

const segsOf = (pts: Vec[]): Seg[] => {
  const out: Seg[] = []
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i],
      b = pts[i + 1]
    const dx = Math.abs(b.x - a.x),
      dy = Math.abs(b.y - a.y)
    if (dx < 0.5 && dy < 0.5) continue
    out.push({ a, b, axis: dx >= dy ? "h" : "v" })
  }
  return out
}

/**
 * Build the path string, hopping over other routes where this one crosses
 * them.
 *
 * Convention: a horizontal run hops a vertical one, and never the other way
 * round. Both used to hop, which drew *two* arcs at every crossing — one on
 * each connector, bulging away from each other — so a crossing read as a
 * collision rather than as one line passing over another. With the rule
 * one-sided the crossing is drawn exactly once, whichever edge paints first,
 * and the two renderers cannot disagree about who owns it.
 */
export function pathWithJumps(
  points: Vec[],
  others: Vec[][],
  radius = 5,
  corner = 9,
  onHop?: (at: Vec) => void,
): string {
  if (points.length < 2) return ""
  const verticals: Seg[] = []
  for (const o of others) {
    for (const s of segsOf(o)) if (s.axis === "v") verticals.push(s)
  }
  if (!verticals.length) return roundCorners(points, corner)

  const hops: { i: number; at: number; axis: "h" | "v" }[] = []
  const segs = segsOf(points)
  for (const [si, s] of segs.entries()) {
    if (s.axis !== "h") continue
    const y = s.a.y
    const x0 = Math.min(s.a.x, s.b.x),
      x1 = Math.max(s.a.x, s.b.x)
    for (const v of verticals) {
      const vx = v.a.x
      const vy0 = Math.min(v.a.y, v.b.y),
        vy1 = Math.max(v.a.y, v.b.y)
      if (vx > x0 + radius && vx < x1 - radius && y > vy0 + 1 && y < vy1 - 1) {
        hops.push({ i: si, at: vx, axis: "h" })
      }
    }
  }
  if (!hops.length) return roundCorners(points, corner)

  // Rebuild the polyline, splicing an arc into each hop. Corners are rounded
  // with exactly the same radius rule roundCorners() uses, so switching edge
  // jumps on does not turn every bend square.
  const len = (s: Seg) =>
    s.axis === "h" ? Math.abs(s.b.x - s.a.x) : Math.abs(s.b.y - s.a.y)
  const radii: number[] = []
  for (let i = 0; i < segs.length - 1; i++) {
    radii.push(Math.min(corner, len(segs[i]) / 2, len(segs[i + 1]) / 2))
  }
  const along = (s: Seg, from: Vec, dist: number): Vec => {
    const ux = s.axis === "h" ? Math.sign(s.b.x - s.a.x) : 0
    const uy = s.axis === "v" ? Math.sign(s.b.y - s.a.y) : 0
    return { x: from.x + ux * dist, y: from.y + uy * dist }
  }

  let d = ""
  const emit = (p: Vec, cmd: "M" | "L") => {
    d += `${cmd}${p.x.toFixed(1)},${p.y.toFixed(1)} `
  }
  emit(points[0], "M")
  for (let si = 0; si < segs.length; si++) {
    const s = segs[si]
    const kOut = si < segs.length - 1 ? radii[si] : 0
    const stop = kOut > 1.5 ? along(s, s.b, -kOut) : s.b
    // hops arrive in the order the run is drawn in, so the arcs come out in
    // path order and the pen never doubles back
    const mine = hops
      .filter((h) => h.i === si)
      .map((h) => h.at)
      .sort((a, b) => (s.b.x >= s.a.x ? a - b : b - a))
    if (s.axis === "h" && mine.length) {
      const dir = s.b.x >= s.a.x ? 1 : -1
      for (const x of mine) {
        if ((x + radius * dir - stop.x) * dir > 0) continue // hop would land past the corner
        emit({ x: x - radius * dir, y: s.a.y }, "L")
        d += `A${radius},${radius} 0 0 ${dir > 0 ? 1 : 0} ${(x + radius * dir).toFixed(1)},${s.a.y.toFixed(1)} `
        onHop?.({ x, y: s.a.y })
      }
    }
    emit(stop, "L")
    if (kOut > 1.5) {
      const next = segs[si + 1]
      const after = along(next, next.a, kOut)
      const d1 = Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) || 1
      const d2 = Math.hypot(next.b.x - next.a.x, next.b.y - next.a.y) || 1
      const u1x = (s.b.x - s.a.x) / d1, u1y = (s.b.y - s.a.y) / d1
      const u2x = (next.b.x - next.a.x) / d2, u2y = (next.b.y - next.a.y) / d2
      const cross = u1x * u2y - u1y * u2x
      if (Math.abs(cross) > 0.1) {
        const sweep = cross > 0 ? 1 : 0
        d += `A${kOut.toFixed(1)},${kOut.toFixed(1)} 0 0 ${sweep} ${after.x.toFixed(1)},${after.y.toFixed(1)} `
      } else {
        d += `Q${s.b.x.toFixed(1)},${s.b.y.toFixed(1)} ${after.x.toFixed(1)},${after.y.toFixed(1)} `
      }
    }
  }
  return d.trim()
}

/**
 * Where `pathWithJumps` draws a hop over another route: the centre of each
 * arc, in path order. The same walk, so a hop the drawing drops (one that
 * would land past a corner) is not reported either.
 */
export function jumpsOf(points: Vec[], others: Vec[][], radius = 5, corner = 9): Vec[] {
  const out: Vec[] = []
  pathWithJumps(points, others, radius, corner, (at) => out.push(at))
  return out
}
