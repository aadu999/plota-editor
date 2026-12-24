/**
 * Fans drawn as buses (FANOUT-ROUTING-1): one shape feeding three or more others that stand
 * together on one side of it (a hub above a row of services), or three or more feeding one, is
 * drawn the way a reader expects — one trunk out of the middle of the shared face, a bus across,
 * a short drop into each — instead of seven independent routes leaving from corners and sides.
 *
 * The router already draws a named bus (`routing/bus.ts` `planBuses`: trunk in the gap between
 * the two sides, spurs at the shapes' midlines, dropped whole when any spur would cross a shape);
 * this names the buses a fan implies. A fan qualifies when its connectors say the same thing
 * (`sharesTrunk`: one label or none, one style), none is hand-routed or already on a bus, and
 * every far end lies beyond the same face of the shared shape with room for a trunk.
 */
import type { DEdge, DNode, Doc } from '../engine/types.ts';
import { sharesTrunk } from '../routing/bus.ts';
import { isShortLabel } from '../style/edgeLabelGeometry.ts';

/** fewest connectors that make a fan a bus */
export const FAN_BUS_MIN = 3;
/** the trunk's room: the far shapes stand at least this far beyond the shared face */
const FAN_GAP = 40;

const FRAMES = new Set(['group', 'lane', 'plane', 'fragment', 'lifeline']);

type Side = 'below' | 'above' | 'right' | 'left';

/** The face of `hub` every one of `far` lies beyond, with room for a trunk, or null. */
function sideOf(hub: DNode, far: DNode[]): Side | null {
  if (far.every((n) => n.y >= hub.y + hub.h + FAN_GAP)) return 'below';
  if (far.every((n) => n.y + n.h <= hub.y - FAN_GAP)) return 'above';
  if (far.every((n) => n.x >= hub.x + hub.w + FAN_GAP)) return 'right';
  if (far.every((n) => n.x + n.w <= hub.x - FAN_GAP)) return 'left';
  return null;
}

/**
 * The buses a document's fans imply: edge id → bus name. Fan-outs first, then fan-ins, the
 * larger first; a connector joins one bus at most. Deterministic (ids sorted).
 */
export function fanBuses(doc: Pick<Doc, 'nodes' | 'edges'>): Map<string, string> {
  const nodes = doc.nodes;
  const edges = Object.values(doc.edges).filter((e) =>
    !e.hidden && !e.bus && !(e.waypoints && e.waypoints.length)
    // a face the author stated is theirs: a bus would leave from another
    && !(e.from.port && !e.from.soft) && !(e.to.port && !e.to.soft)
    && e.from.node && e.to.node && e.from.node !== e.to.node
    && nodes[e.from.node] && nodes[e.to.node]
    && !FRAMES.has(nodes[e.from.node].kind) && !FRAMES.has(nodes[e.to.node].kind)
    && (!e.label || isShortLabel(e.label)));
  const groups: { key: string; hub: string; list: DEdge[]; far: (e: DEdge) => string }[] = [];
  for (const end of ['from', 'to'] as const) {
    const by = new Map<string, DEdge[]>();
    for (const e of edges) { const k = e[end].node!; (by.get(k) ?? by.set(k, []).get(k)!).push(e); }
    for (const [hub, list] of by) {
      if (list.length < FAN_BUS_MIN) continue;
      groups.push({ key: `fan-${end === 'from' ? 'out' : 'in'}:${hub}`, hub, list: list.sort((a, b) => (a.id < b.id ? -1 : 1)), far: (e) => (end === 'from' ? e.to.node! : e.from.node!) });
    }
  }
  groups.sort((a, b) => b.list.length - a.list.length || (a.key < b.key ? -1 : 1));
  const out = new Map<string, string>();
  for (const g of groups) {
    const list = g.list.filter((e) => !out.has(e.id));
    if (list.length < FAN_BUS_MIN) continue;
    // one meaning on the trunk: the connectors agree with the first pairwise
    if (!list.every((e) => sharesTrunk(list[0], e) || e === list[0])) continue;
    const farIds = new Set(list.map(g.far));
    if (farIds.size !== list.length) continue;
    if (!sideOf(nodes[g.hub], [...farIds].map((id) => nodes[id]))) continue;
    for (const e of list) out.set(e.id, g.key);
  }
  return out;
}

/**
 * The document with its fans drawn as buses where that strikes, confuses and clutters nothing
 * more: feasibility and bands A (struck), B (which line goes where) and C (untidy) of the review
 * no worse, the page terms within `FAN_PAGE_SLACK` —
 * a bus that the router could not draw cleanly is dropped whole by the router, and one that
 * would cross or overlap more is not taken. The page terms are not asked: a fan drawn as a bus
 * leaves the corners beside the hub empty, which the hole term reads as a gap in the drawing.
 */
export function judgedFanBuses<D extends Doc>(doc: D, evaluate: (d: D) => { feasibility: object; bands: { struck: number; tracing: number; tidy: number; page: number } }): D {
  const next = withFanBuses(doc);
  if (next === doc) return doc;
  type P = ReturnType<typeof evaluate>;
  const f = (p: P): number => (Object.values(p.feasibility) as number[]).reduce((s, x) => s + x, 0);
  const better = (a: P, b: P): boolean => f(a) <= f(b) && a.bands.struck <= b.bands.struck + 1e-9 && a.bands.tracing <= b.bands.tracing + 1e-9
    && a.bands.tidy <= b.bands.tidy + 1e-9 && a.bands.page <= b.bands.page + FAN_PAGE_SLACK;
  const b0 = evaluate(doc), all = evaluate(next);
  if (better(all, b0)) return next;
  // LAYOUT-ARRANGE-1: one fan that draws worse no longer costs the others theirs — each bus
  // judged alone, the largest first, against the drawing as the ones before it left it
  // (x-microservices-td-3: API gateway's seven services on one trunk, refused beside CDN's fan-in)
  const buses = fanBuses(doc);
  const names = [...new Set(buses.values())];
  if (names.length < 2 || Object.keys(doc.nodes).length > FAN_JUDGED_BIG_SHAPES) return doc;
  let cur = doc, pc = b0;
  // a chart past `FAN_JUDGED_SHAPES` judges its two largest fans alone (LAYOUT-BIG-1: each is a whole routing)
  for (const name of names.slice(0, Object.keys(doc.nodes).length > FAN_JUDGED_SHAPES ? FAN_JUDGED_BIG : FAN_JUDGED)) {
    const edges: Record<string, DEdge> = { ...cur.edges };
    for (const [id, bus] of buses) if (bus === name) edges[id] = { ...edges[id], bus };
    const trial = { ...cur, edges };
    const pt = evaluate(trial);
    // and drawn: a bus the router dropped whole (a spur would cross a shape) changes nothing
    const sum = (p: P): number => p.bands.struck + p.bands.tracing + p.bands.tidy + p.bands.page;
    if (better(pt, pc) && sum(pt) < sum(pc) - 1e-9) { cur = trial; pc = pt; }
  }
  return cur;
}

/** Most fans judged one by one when all of them together draw worse (ours: each is a routing). */
export const FAN_JUDGED = 4;
/** Most shapes (frames included) a chart may have for its fans to be judged one by one (ours: as the portfolio's poor-drawing cap). */
export const FAN_JUDGED_SHAPES = 60;
/** Past that, up to this many (frames included), only the two largest fans are judged alone (LAYOUT-BIG-1). */
export const FAN_JUDGED_BIG_SHAPES = 150, FAN_JUDGED_BIG = 2;

/** what a bus may cost on the page terms: the empty corners beside the hub read as a hole (fan7: +0.57) */
export const FAN_PAGE_SLACK = 0.6;

/** The document with its fans named as buses (edges copied; nothing else changes), or `doc` when none. */
export function withFanBuses<D extends Pick<Doc, 'nodes' | 'edges'>>(doc: D): D {
  const buses = fanBuses(doc);
  if (!buses.size) return doc;
  const edges: Record<string, DEdge> = {};
  for (const [id, e] of Object.entries(doc.edges)) edges[id] = buses.has(id) ? { ...e, bus: buses.get(id)! } : e;
  return { ...doc, edges };
}
