/**
 * Layout strategies for the DSL, one per diagram mode.
 *
 * Everything here is pure: boxes in (already sized), positions out. The
 * layered engine (`layerLayout`) is the generic one — `ai/outline.ts` uses it
 * too, so text→diagram and code→diagram place their shapes identically.
 */

import { layered } from '../layout/algorithms/layered.ts';

export interface LBox { id: string; w: number; h: number; x?: number; y?: number }
export interface LLink { from: string; to: string }

export interface LayerOpts {
  originX?: number;
  originY?: number;
  colGap?: number;
  rowGap?: number;
  /** 'down' ranks top-to-bottom (default); 'right' ranks left-to-right */
  direction?: 'down' | 'right';
  /**
   * Hand the ranking and ordering to the full Sugiyama implementation in
   * `src/layout/algorithms/layered.ts` - back-edge reversal, dummy chains for
   * long edges, median sweeps with adjacent transposition and priority
   * coordinate assignment - instead of the cheap longest-path placement below.
   *
   * Off by default: the DSL compiler wants the same boxes on the same rows
   * every time it recompiles a file, and the cheap path is what it has always
   * produced. Turn it on when the result is going in front of a reader rather
   * than being round-tripped: `layout.tidy` on the canvas does exactly that
   * through the layout engine.
   */
  reduceCrossings?: boolean;
}

export interface Placed { id: string; x: number; y: number; w: number; h: number; rank: number; order: number }

/**
 * Longest-path layered placement.
 *
 * Rank = longest path from a root, computed by relaxation and made cycle-safe
 * the same way the outline layout always was: an edge only pushes a
 * *later-declared* node down, so a back edge can never loop forever. Ranks are
 * then centred over each other.
 */
export function layerLayout(boxes: LBox[], links: LLink[], opts: LayerOpts = {}): Placed[] {
  if (opts.reduceCrossings) return sugiyamaLayout(boxes, links, opts);
  const originX = opts.originX ?? 80;
  const originY = opts.originY ?? 110;
  const colGap = opts.colGap ?? 60;
  const rowGap = opts.rowGap ?? 80;
  const across = opts.direction === 'right';

  const ids = boxes.map((b) => b.id);
  const index = new Map(ids.map((id, i) => [id, i]));
  const succ = new Map<string, string[]>(ids.map((id) => [id, []]));
  for (const l of links) {
    if (!succ.has(l.from) || !index.has(l.to)) continue;
    succ.get(l.from)!.push(l.to);
  }

  const rank = new Map<string, number>(ids.map((id) => [id, 0]));
  for (let pass = 0; pass < ids.length; pass++) {
    let moved = false;
    for (const id of ids) {
      for (const nx of succ.get(id)!) {
        if ((index.get(nx) ?? 0) <= (index.get(id) ?? 0)) continue;   // back edge
        const want = (rank.get(id) ?? 0) + 1;
        if (want > (rank.get(nx) ?? 0)) { rank.set(nx, want); moved = true; }
      }
    }
    if (!moved) break;
  }

  const rows: string[][] = [];
  for (const id of ids) (rows[rank.get(id) ?? 0] ??= []).push(id);
  for (let r = 0; r < rows.length; r++) rows[r] ??= [];

  const byId = new Map(boxes.map((b) => [b.id, b]));
  /** size along the rank axis / across it */
  const along = (b: LBox): number => (across ? b.h : b.w);
  const deep = (b: LBox): number => (across ? b.w : b.h);
  const gapAlong = across ? rowGap : colGap;
  const gapDeep = across ? colGap : rowGap;

  const rowSpan = rows.map((r) =>
    r.reduce((s, id) => s + along(byId.get(id)!), 0) + gapAlong * Math.max(0, r.length - 1));
  const widest = Math.max(1, ...rowSpan);

  const out: Placed[] = [];
  let depth = across ? originX : originY;
  rows.forEach((r, ri) => {
    const bandDeep = Math.max(0, ...r.map((id) => deep(byId.get(id)!)));
    let pos = (across ? originY : originX) + (widest - rowSpan[ri]) / 2;
    r.forEach((id, ci) => {
      const b = byId.get(id)!;
      const alongPos = pos;
      const deepPos = depth + (bandDeep - deep(b)) / 2;
      out.push({
        id,
        x: Math.round(across ? deepPos : alongPos),
        y: Math.round(across ? alongPos : deepPos),
        w: b.w, h: b.h, rank: ri, order: ci,
      });
      pos += along(b) + gapAlong;
    });
    depth += bandDeep + gapDeep;
  });
  return out;
}

/**
 * The crossing-reducing path. Kept as a separate function so the cheap
 * longest-path layout above stays exactly what it always was, byte for byte.
 */
function sugiyamaLayout(boxes: LBox[], links: LLink[], opts: LayerOpts): Placed[] {
  const out = layered({
    nodes: boxes.map((b) => ({ id: b.id, x: b.x ?? 0, y: b.y ?? 0, w: b.w, h: b.h })),
    edges: links.map((l, i) => ({ id: `l${i}`, from: l.from, to: l.to })),
    direction: opts.direction === 'right' ? 'right' : 'down',
    spacing: {
      nodeGap: opts.colGap ?? 60,
      rankGap: opts.rowGap ?? 80,
      padding: 26,
      headerHeight: 28,
    },
    originX: opts.originX ?? 80,
    originY: opts.originY ?? 110,
  });
  return out.placements.map((p) => ({
    id: p.id, x: p.x, y: p.y, w: p.w, h: p.h,
    rank: out.rank[p.id] ?? 0,
    order: out.order[p.id] ?? 0,
  }));
}

// ───────────────────────────────────────────── sequence
/** `caption`: height of a caption drawn under the head (a person's name), 0 for a box */
export interface SeqActor { id: string; w: number; h: number; caption?: number }
export interface SeqMessage { from: string; to: string }
export interface SeqOpts {
  originX?: number;
  originY?: number;
  /** minimum gap between two lifelines */
  colGap?: number;
  /** vertical distance between consecutive messages */
  rowGap?: number;
  /** distance from the actor box to the first message */
  headGap?: number;
}
export interface SeqLayout {
  /** actor boxes along the top */
  actors: { id: string; x: number; y: number; w: number; h: number; cx: number }[];
  /** dashed vertical lifeline under each actor */
  lifelines: { id: string; x: number; y: number; w: number; h: number }[];
  /** y coordinate of message i */
  messageY: number[];
  height: number;
  width: number;
}

/**
 * Lifeline layout: actors evenly spaced across the top, one dashed lifeline
 * each, messages on evenly spaced rows in declaration order.
 */
export function layoutSequence(actors: SeqActor[], messages: SeqMessage[], opts: SeqOpts = {}): SeqLayout {
  const originX = opts.originX ?? 90;
  const originY = opts.originY ?? 110;
  const colGap = opts.colGap ?? 70;
  const rowGap = opts.rowGap ?? 58;
  const headGap = opts.headGap ?? 54;

  const cell = Math.max(...actors.map((a) => a.w), 120) + colGap;
  const headH = Math.max(...actors.map((a) => a.h), 56);
  // each lifeline starts just under its own head (a caption box — a person's
  // name — already carries its padding: at its foot). Under the tallest head
  // instead, a 58 px box beside a 120 px person left its lifeline 72 px below
  // it (review D15, SEQ-LIFELINES). Heads keep their top row (Tidy's grid).
  const placed = actors.map((a, i) => {
    const cx = originX + cell * i + cell / 2;
    return { id: a.id, x: Math.round(cx - a.w / 2), y: originY, w: a.w, h: a.h, cx: Math.round(cx) };
  });
  const top = originY + headH + 10;
  const bottom = top + headGap + rowGap * Math.max(0, messages.length - 1) + 46;
  const lifelines = placed.map((p, i) => {
    const y = originY + p.h + (actors[i].caption || 10);
    return { id: p.id, x: p.cx - 1, y, w: 2, h: Math.max(80, bottom - y) };
  });
  const messageY = messages.map((_, i) => Math.round(top + headGap + rowGap * i));
  return {
    actors: placed, lifelines, messageY,
    height: bottom + 40,
    width: originX * 2 + cell * Math.max(1, actors.length),
  };
}

// ───────────────────────────────────────────── ERD
export interface GridOpts {
  originX?: number;
  originY?: number;
  gapX?: number;
  gapY?: number;
  /** wrap to a new row past this many columns (default: near-square) */
  columns?: number;
}

/**
 * Relationship-aware grid: entities are visited breadth-first from the most
 * connected one, so tables that reference each other end up adjacent, then
 * dropped into a column grid whose rows are as tall as their tallest member.
 */
export function layoutErd(boxes: LBox[], links: LLink[], opts: GridOpts = {}): Placed[] {
  const order = connectivityOrder(boxes, links);
  return gridPack(order, opts);
}

/** Breadth-first from the highest-degree box, ties broken by declaration order. */
export function connectivityOrder(boxes: LBox[], links: LLink[]): LBox[] {
  const byId = new Map(boxes.map((b) => [b.id, b]));
  const adj = new Map<string, string[]>(boxes.map((b) => [b.id, []]));
  for (const l of links) {
    if (!adj.has(l.from) || !adj.has(l.to)) continue;
    adj.get(l.from)!.push(l.to);
    adj.get(l.to)!.push(l.from);
  }
  const seen = new Set<string>();
  const out: LBox[] = [];
  const remaining = (): string | undefined =>
    boxes.filter((b) => !seen.has(b.id))
      .sort((a, b) => (adj.get(b.id)!.length - adj.get(a.id)!.length))[0]?.id;
  let seed = remaining();
  while (seed) {
    const queue = [seed];
    seen.add(seed);
    while (queue.length) {
      const id = queue.shift()!;
      out.push(byId.get(id)!);
      for (const nb of adj.get(id)!) {
        if (seen.has(nb)) continue;
        seen.add(nb);
        queue.push(nb);
      }
    }
    seed = remaining();
  }
  return out;
}

/** Left-to-right, wrapping grid with per-row heights and per-column widths. */
export function gridPack(boxes: LBox[], opts: GridOpts = {}): Placed[] {
  const originX = opts.originX ?? 80;
  const originY = opts.originY ?? 110;
  const gapX = opts.gapX ?? 72;
  const gapY = opts.gapY ?? 72;
  const cols = Math.max(1, opts.columns ?? Math.ceil(Math.sqrt(Math.max(1, boxes.length))));

  const rows: LBox[][] = [];
  boxes.forEach((b, i) => { (rows[Math.floor(i / cols)] ??= []).push(b); });

  const colW: number[] = [];
  for (const row of rows) row.forEach((b, c) => { colW[c] = Math.max(colW[c] ?? 0, b.w); });

  const out: Placed[] = [];
  let y = originY;
  rows.forEach((row, ri) => {
    const rowH = Math.max(...row.map((b) => b.h));
    let x = originX;
    row.forEach((b, ci) => {
      out.push({
        id: b.id, x: Math.round(x + (colW[ci] - b.w) / 2), y: Math.round(y + (rowH - b.h) / 2),
        w: b.w, h: b.h, rank: ri, order: ci,
      });
      x += colW[ci] + gapX;
    });
    y += rowH + gapY;
  });
  return out;
}

// ───────────────────────────────────────────── cloud / architecture
export interface CloudGroup { id: string; label?: string; children: LBox[] }
export interface CloudOpts {
  originX?: number;
  originY?: number;
  /** padding inside a container */
  pad?: number;
  /** height of a container's title band */
  headerH?: number;
  gap?: number;
  /** wrap containers past this width */
  maxWidth?: number;
}
export interface CloudLayout {
  groups: { id: string; x: number; y: number; w: number; h: number }[];
  nodes: Placed[];
  width: number;
  height: number;
}

/**
 * Grouped-container layout: each container packs its members into a near-square
 * grid and is then sized to fit; containers and loose shapes are flowed
 * left-to-right, wrapping at `maxWidth`, tallest-first inside a band.
 */
const isGroup = (x: CloudGroup | LBox): x is CloudGroup =>
  Array.isArray((x as CloudGroup).children);

export function layoutCloud(items: (CloudGroup | LBox)[], opts: CloudOpts = {}): CloudLayout {
  const originX = opts.originX ?? 70;
  const originY = opts.originY ?? 110;
  const pad = opts.pad ?? 26;
  const headerH = opts.headerH ?? 26;
  const gap = opts.gap ?? 56;
  const maxWidth = opts.maxWidth ?? 1500;

  // ── size every container from its own internal grid
  interface Blob { id: string; w: number; h: number; group?: CloudGroup; inner: Placed[]; box?: LBox }
  const blobs: Blob[] = [];
  for (const item of items) {
    if (!isGroup(item)) { blobs.push({ id: item.id, w: item.w, h: item.h, inner: [], box: item }); continue; }
    const g = item;
    const inner = gridPack(g.children, {
      originX: 0, originY: 0, gapX: 38, gapY: 34,
      columns: Math.max(1, Math.ceil(Math.sqrt(Math.max(1, g.children.length)))),
    });
    const w = inner.length ? Math.max(...inner.map((p) => p.x + p.w)) : 140;
    const h = inner.length ? Math.max(...inner.map((p) => p.y + p.h)) : 80;
    blobs.push({
      id: g.id, group: g, inner,
      w: Math.max(w + pad * 2, 180),
      h: h + pad * 2 + headerH,
    });
  }

  // ── flow the blobs into bands
  const outGroups: CloudLayout['groups'] = [];
  const outNodes: Placed[] = [];
  let x = originX;
  let y = originY;
  let bandH = 0;
  let rank = 0;
  let order = 0;
  for (const b of blobs) {
    if (x > originX && x + b.w > maxWidth) {
      x = originX; y += bandH + gap; bandH = 0; rank++; order = 0;
    }
    if (b.group) {
      outGroups.push({ id: b.id, x: Math.round(x), y: Math.round(y), w: Math.round(b.w), h: Math.round(b.h) });
      for (const p of b.inner) {
        outNodes.push({
          ...p,
          x: Math.round(x + pad + p.x),
          y: Math.round(y + pad + headerH + p.y),
          rank, order,
        });
      }
    } else {
      outNodes.push({ id: b.id, x: Math.round(x), y: Math.round(y), w: b.w, h: b.h, rank, order });
    }
    x += b.w + gap;
    bandH = Math.max(bandH, b.h);
    order++;
  }
  const width = Math.max(...outGroups.map((g) => g.x + g.w), ...outNodes.map((n) => n.x + n.w), 800);
  const height = Math.max(...outGroups.map((g) => g.y + g.h), ...outNodes.map((n) => n.y + n.h), 400);
  return { groups: outGroups, nodes: outNodes, width: width + originX, height: height + originY };
}
