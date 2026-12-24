/**
 * Slide builds (PowerPoint's click animations): a slide's content arrives one
 * group per →, with an effect (`appear`, `fade`, `fly` up, `zoom`), before
 * its chart's story steps and its flow steps.
 *
 * The groups are read off the slide the way a person sees it, so any page
 * builds — a deck slide, an imported template page, a diagram:
 *
 *   - the chrome stays (the slide frame, the title band, the footer band);
 *   - what sits inside another shape belongs to it (a card's title, body and
 *     icon), a small shape beside or over a bigger one rides with it (a
 *     bullet's dot, a marker on a card's corner, a zone's name chip, a
 *     participant's lifeline);
 *   - a frame that holds several cards (a zone, a subgraph) builds card by
 *     card, the frame arriving with its first one; table cells build row by
 *     row;
 *   - groups go in reading order (sections first, then what is inside);
 *     more than 12 become rows, so a busy slide never takes 30 clicks;
 *   - a connector arrives with the later of the two shapes it joins.
 *
 * `by: "all"` makes the whole content one build. Pure and DOM-free: the
 * presenter, the HTML deck and the .pptx writer (click builds PowerPoint
 * plays) share it.
 */
import type { DNode, Doc, ID, SlideBuild, BuildEffect } from '../../engine/types';
import { flowEnds, isAnchorNode } from '../../style/edgeFlow.ts';

export type { SlideBuild, BuildEffect };

export interface BuildGroup { nodes: ID[]; edges: ID[] }
export interface BuildPlan { effect: BuildEffect; groups: BuildGroup[] }

export const BUILD_EFFECTS: readonly BuildEffect[] = ['appear', 'fade', 'fly', 'zoom'];
/** at most this many clicks on one slide: past it the groups merge into rows */
export const MAX_BUILDS = 12;

/** `present.build` from a spec value: `true`, an effect name, or `{effect, by}`. */
export function normalizeBuild(v: unknown): SlideBuild | undefined {
  if (v === true) return { effect: 'fade' };
  if (typeof v === 'string') return (BUILD_EFFECTS as readonly string[]).includes(v) ? { effect: v as BuildEffect } : undefined;
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  const out: SlideBuild = { effect: (BUILD_EFFECTS as readonly string[]).includes(o.effect as string) ? o.effect as BuildEffect : 'fade' };
  if (o.by === 'all' || o.by === 'item') out.by = o.by;
  return out;
}

interface Box { x: number; y: number; w: number; h: number }
interface Unit { root: DNode; box: Box; members: ID[]; kids: Unit[] }

const role = (n: DNode): string | undefined => (n.meta as { role?: string } | undefined)?.role;
const area = (b: Box): number => Math.max(1, b.w * b.h);
const inside = (a: Box, b: Box, tol = 2): boolean =>
  a.x >= b.x - tol && a.y >= b.y - tol && a.x + a.w <= b.x + b.w + tol && a.y + a.h <= b.y + b.h + tol;
function inter(a: Box, b: Box): number {
  const x = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const y = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return x * y;
}
function gap(a: Box, b: Box): number {
  const dx = Math.max(0, Math.max(a.x, b.x) - Math.min(a.x + a.w, b.x + b.w));
  const dy = Math.max(0, Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h));
  return Math.hypot(dx, dy);
}
const union = (a: Box, b: Box): Box => {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};
const boxOf = (n: DNode): Box => ({ x: n.x, y: n.y, w: n.w, h: n.h });

/** The slide's frame: its `slide-frame` shape, else everything drawn. */
function frameOf(all: DNode[]): Box | null {
  const f = all.find((n) => role(n) === 'slide-frame');
  if (f) return boxOf(f);
  return null;
}

/** Is `n` part of the slide's chrome (frame, title band, footer band) rather than its content? */
function chrome(n: DNode, frame: Box | null): boolean {
  const r = role(n);
  if (r === 'slide-frame' || r === 'slide-scrim') return true;
  if (!frame) return false;
  if (n.locked && n.w >= frame.w * 0.9 && n.h >= frame.h * 0.9) return true;
  // the title band (kicker, title, subtitle, badge, top rule) and the footer band (divider, footer, number, logo)
  return n.y + n.h <= frame.y + frame.h * 0.205 || n.y >= frame.y + frame.h * 0.925;
}

const flatten = (u: Unit): ID[] => [u.root.id, ...u.kids.flatMap(flatten)];

/** Text holders, pictures, charts and lines hold nothing: a shape over them is not theirs. */
function canHold(m: DNode): boolean {
  if (m.kind === 'chart' || m.kind === 'text' || m.kind === 'image' || m.kind === 'icon') return false;
  if (role(m) === 'text' || role(m) === 'icon') return false;
  const st = m.style;
  const fill = st?.fill && st.fill !== 'none' && st.fill !== 'transparent';
  const line = st?.stroke && st.stroke !== 'none' && st.stroke !== 'transparent' && st.strokeWidth !== 0;
  return !st || !!fill || !!line;
}

/** Reading order: rows (top to bottom, a row is what overlaps vertically), then left to right. */
function reading<T extends { box: Box }>(list: T[]): T[] {
  const byTop = [...list].sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  const rows: { top: number; bottom: number; items: T[] }[] = [];
  for (const u of byTop) {
    const cy = u.box.y + u.box.h / 2;
    const row = rows.find((r) => cy >= r.top && cy <= r.bottom && u.box.y < r.bottom);
    if (row) { row.items.push(u); row.bottom = Math.max(row.bottom, Math.min(u.box.y + u.box.h, row.bottom + u.box.h * 0.2)); }
    else rows.push({ top: u.box.y, bottom: u.box.y + u.box.h, items: [u] });
  }
  return rows.flatMap((r) => r.items.sort((a, b) => a.box.x - b.box.x));
}

/** Units that are small and touch or overlap a bigger sibling ride with it (dots, chips, markers, lifelines). */
function attachSmall(units: Unit[]): Unit[] {
  const out = [...units];
  const small = (u: Unit) => area(u.box) < 48 * 48 || (u.root.kind === 'lifeline');
  let changed = true;
  while (changed) {
    changed = false;
    for (const u of out) {
      if (!small(u)) continue;
      let best: Unit | undefined, bs = Infinity;
      for (const v of out) {
        if (v === u || area(v.box) <= area(u.box)) continue;
        const g = gap(u.box, v.box);
        if (g > 28) continue;
        // beside it on the same line (a bullet's dot), over its edge (a chip, a marker), under it (a lifeline)
        const sameRow = Math.min(u.box.y + u.box.h, v.box.y + v.box.h) - Math.max(u.box.y, v.box.y) > Math.min(u.box.h, v.box.h) * 0.4;
        const over = inter(u.box, v.box) > 0;
        const below = u.root.kind === 'lifeline' && Math.abs(u.box.x + u.box.w / 2 - (v.box.x + v.box.w / 2)) < Math.max(12, v.box.w / 4);
        if (u.root.kind === 'lifeline' ? !below : (!sameRow && !over)) continue;
        const s = g + (over ? 0 : 10);
        if (s < bs) { bs = s; best = v; }
      }
      if (best) {
        best.members.push(...u.members, ...u.kids.flatMap(flatten));
        best.box = union(best.box, u.box);
        out.splice(out.indexOf(u), 1);
        changed = true;
        break;
      }
    }
  }
  return out;
}

/** The content units of a slide, each a list of node ids, in build order. */
function units(doc: Doc, max = MAX_BUILDS): ID[][] {
  const all = Object.values(doc.nodes).filter((n) => !n.hidden);
  const frame = frameOf(all);
  const content = all.filter((n) => !isAnchorNode(n) && !chrome(n, frame) && (!frame || inter(boxOf(n), frame) > 0));
  // a table builds row by row
  const table: DNode[] = [];
  const rest: DNode[] = [];
  for (const n of content) {
    const r = role(n);
    if (r === 'table-cell' || r === 'table-text' || r === 'table-rule') table.push(n);
    else rest.push(n);
  }
  // containment: each shape's parent is the smallest bigger shape holding it
  const sorted = [...rest].sort((a, b) => area(boxOf(b)) - area(boxOf(a)));
  const unitOf = new Map<ID, Unit>();
  const roots: Unit[] = [];
  for (const n of sorted) {
    const b = boxOf(n);
    let host: Unit | undefined;
    for (const m of sorted) {
      if (m === n) break;
      const mb = boxOf(m);
      if (area(mb) <= area(b) || !inside(b, mb) || !canHold(m)) continue;
      const u = unitOf.get(m.id);
      if (u && (!host || area(u.box) < area(host.box))) host = u;
    }
    const u: Unit = { root: n, box: b, members: [n.id], kids: [] };
    unitOf.set(n.id, u);
    if (host) host.kids.push(u);
    else roots.push(u);
  }
  // a unit is everything under it, unless it is a frame of several cards (then it builds card by card)
  const isCard = (u: Unit) => u.kids.length > 0 && area(u.box) >= 48 * 48;
  const expand = (list: Unit[]): ID[][] => {
    const merged = attachSmall(list.map((u) => ({ ...u, members: [u.root.id], kids: [...u.kids] })));
    const out: ID[][] = [];
    for (const u of reading(merged)) {
      // its items: cards, or rows that carry a marker (a bullet and its dot)
      const kids = attachSmall(u.kids.map((k) => ({ ...k, members: [k.root.id], kids: [...k.kids] })));
      const cards = kids.filter((k) => isCard(k) || k.members.length >= 2);
      if (cards.length >= 2) {
        // a frame of several cards builds card by card: the frame and its header (what sits above
        // its first card: a name chip, a title) arrive with the first one
        const firstTop = Math.min(...cards.map((c) => c.box.y));
        const head = kids.filter((k) => !cards.includes(k) && k.box.y + k.box.h <= firstTop + 2);
        const headIds = new Set(head.flatMap((k) => [...k.members, ...k.kids.flatMap(flatten)]));
        const inner = expand(u.kids.filter((k) => !headIds.has(k.root.id)));
        if (inner.length) { inner[0].unshift(...u.members, ...headIds); out.push(...inner); continue; }
      }
      out.push([...new Set([...u.members, ...u.kids.flatMap(flatten)])]);
    }
    return out;
  };
  let groups = expand(roots);
  // the table's rows, each placed where its top is
  if (table.length) {
    // a row is a cell's band: the cells first, then the text and rules that sit in it
    const bands: { y0: number; y1: number; ids: ID[] }[] = [];
    const cells = table.filter((n) => role(n) === 'table-cell').sort((a, b) => a.y - b.y);
    for (const n of [...cells, ...table.filter((n) => role(n) !== 'table-cell')]) {
      const cy = n.y + n.h / 2;
      const band = bands.find((b) => cy >= b.y0 - 1 && cy <= b.y1 + 1);
      if (band) band.ids.push(n.id);
      else bands.push({ y0: n.y, y1: n.y + n.h, ids: [n.id] });
    }
    const top = (g: ID[]) => Math.min(...g.map((id) => doc.nodes[id].y));
    groups = [...groups.map((g) => ({ ids: g, y: top(g) })), ...bands.map((b) => ({ ids: b.ids, y: b.y0 }))]
      .sort((a, b) => a.y - b.y).map((g) => g.ids);
  }
  // too many clicks: merge into rows
  if (groups.length > max) {
    const boxes = groups.map((g) => ({ ids: g, box: g.map((id) => boxOf(doc.nodes[id])).reduce(union) }));
    const rows: { ids: ID[]; box: Box }[] = [];
    for (const g of [...boxes].sort((a, b) => a.box.y - b.box.y)) {
      const r = rows.find((x) => g.box.y + g.box.h / 2 <= x.box.y + x.box.h && g.box.y >= x.box.y - 2);
      if (r) { r.ids.push(...g.ids); r.box = union(r.box, g.box); } else rows.push({ ids: [...g.ids], box: g.box });
    }
    groups = rows.map((r) => r.ids);
    while (groups.length > max) {
      // pair neighbours until it fits
      const next: ID[][] = [];
      for (let i = 0; i < groups.length; i += 2) next.push([...groups[i], ...(groups[i + 1] ?? [])]);
      groups = next;
    }
  }
  return groups.filter((g) => g.length);
}

/** Is `c` within `d` of the segment p–q (and no further than `past` beyond its ends)? */
function nearSegment(c: { x: number; y: number }, p: { x: number; y: number }, q: { x: number; y: number }, d: number, past: number): boolean {
  const vx = q.x - p.x, vy = q.y - p.y, L = Math.hypot(vx, vy) || 1;
  const t = ((c.x - p.x) * vx + (c.y - p.y) * vy) / L;
  if (t < -past || t > L + past) return false;
  return Math.abs((c.x - p.x) * vy - (c.y - p.y) * vx) / L <= d;
}

/**
 * The build plan of a page (`present.build`), or null when it has none or
 * nothing to build. Group `k` is what the k-th → shows.
 */
export function buildPlan(doc: Doc, build: SlideBuild | undefined = doc.present?.build, max = MAX_BUILDS): BuildPlan | null {
  if (!build) return null;
  let groups = units(doc, max);
  if (!groups.length) return null;
  if (build.by === 'all') groups = [groups.flat()];
  const at = new Map<ID, number>();
  groups.forEach((g, k) => g.forEach((id) => at.set(id, k)));
  const out: BuildGroup[] = groups.map((nodes) => ({ nodes, edges: [] }));
  for (const e of Object.values(doc.edges)) {
    if (e.hidden) continue;
    const f = flowEnds(doc, e);
    const ks = [f.from, f.to, e.from.node, e.to.node].map((id) => (id ? at.get(id) : undefined)).filter((k): k is number => k !== undefined);
    // the later end decides; a connector of the chrome (none of its ends builds) stays
    if (!ks.length) continue;
    out[Math.max(...ks)].edges.push(e.id);
  }
  // what is written along a connector (a message's words and number) arrives with it
  const centre = (n: DNode) => ({ x: n.x + n.w / 2, y: n.y + n.h / 2 });
  for (const e of Object.values(doc.edges)) {
    if (e.hidden) continue;
    const a = e.from.node ? doc.nodes[e.from.node] : undefined, b = e.to.node ? doc.nodes[e.to.node] : undefined;
    const p = e.from.point ?? (a && isAnchorNode(a) ? centre(a) : undefined);
    const q = e.to.point ?? (b && isAnchorNode(b) ? centre(b) : undefined);
    const k = out.findIndex((g) => g.edges.includes(e.id));
    if (!p || !q || k < 0) continue;
    const f = flowEnds(doc, e);
    for (const g of out) {
      for (const id of [...g.nodes]) {
        const n = doc.nodes[id];
        if (id === f.from || id === f.to || n.kind === 'lifeline') continue;
        // the words of the cards it joins stay with their cards
        if ([f.from, f.to].some((h) => h && doc.nodes[h] && inside(boxOf(n), boxOf(doc.nodes[h]), 4))) continue;
        const small = n.w * n.h < 48 * 48 || role(n) === 'text';
        if (!small || !nearSegment(centre(n), p, q, 16, 24)) continue;
        g.nodes.splice(g.nodes.indexOf(id), 1);
        out[k].nodes.push(id);
      }
    }
  }
  const groupsLeft = out.filter((g) => g.nodes.length || g.edges.length);
  return { effect: build.effect ?? 'fade', groups: groupsLeft };
}

/**
 * A slide as its items, whether or not it builds: the shapes and words of each
 * item together, in reading order. Null for a page that is not a slide. The
 * guided tour (`tour.ts`) walks it.
 */
export function slideItems(doc: Doc): { items: BuildGroup[]; chrome: ID[]; backdrop: ID[] } | null {
  const all = Object.values(doc.nodes).filter((n) => !n.hidden);
  const frame = frameOf(all);
  if (!frame) return null;
  const items = buildPlan(doc, { effect: 'fade' }, Infinity)?.groups ?? [];
  const back = (n: DNode) => role(n) === 'slide-frame' || role(n) === 'slide-scrim' || (!!n.locked && n.w >= frame.w * 0.9 && n.h >= frame.h * 0.9);
  return {
    items,
    chrome: all.filter((n) => chrome(n, frame) && !back(n)).map((n) => n.id),
    backdrop: all.filter(back).map((n) => n.id),
  };
}

/** Everything on the page that a build hides until its group: node and connector ids. */
export function buildHidden(plan: BuildPlan, shown: number): { nodes: ID[]; edges: ID[] } {
  const later = plan.groups.slice(shown + 1);
  return { nodes: later.flatMap((g) => g.nodes), edges: later.flatMap((g) => g.edges) };
}

/** Is a node part of the plan at all (for writers that walk shapes)? */
export function buildIndex(plan: BuildPlan | null): Map<ID, number> {
  const m = new Map<ID, number>();
  plan?.groups.forEach((g, k) => { for (const id of g.nodes) m.set(id, k); for (const id of g.edges) m.set(id, k); });
  return m;
}

