/**
 * Tidying a drawing without rearranging it.
 *
 * "Tidy Up" means two very different things depending on what it is pointed
 * at. On a scatter of shapes it means *place these for me*, which is what the
 * algorithms in `./algorithms` do. On a diagram someone has already arranged —
 * a page of labelled frames, each holding a handful of cards — it means *keep
 * my arrangement and clean up the details*: line the cards up, make the gaps
 * equal, shrink each frame onto its contents, stop the frames overlapping.
 *
 * That second job is what this module does, and it is why it exists separately
 * from the algorithms: none of them can do it, because every one of them
 * discards the arrangement and rebuilds it from the connectors. On a
 * container-heavy diagram that reliably produces something the user calls
 * ruined — a column of frames a mile tall, or a grid of frames with the
 * connectors flying across it — while the thing they actually wanted was a
 * millimetre of alignment.
 *
 * The transform is deliberately narrow, and every guarantee is structural
 * rather than emergent:
 *
 *   - reading order is preserved. Rows stay rows, and left-to-right order
 *     inside a row stays; nothing is re-ranked, re-sorted or re-parented.
 *   - rows align and gaps equalise, per level, using the gap the user already
 *     used where they used one consistently (`modalGap`).
 *   - containers are packed inside-out (deepest first) and resized onto their
 *     contents, so a child can never end up outside its frame.
 *   - a level never ends up overlapping: the repack lays a level out on a grid,
 *     so separation is by construction, not by relaxation.
 */
import { hierarchyOf } from './hierarchy.ts';
import { modalGap } from './infer.ts';
import type { LayoutGraph, LayoutNode, Placement, SpacingOptions } from './types.ts';

/** A box being moved around; `id` maps it back to the graph. */
interface Item { id: string; x: number; y: number; w: number; h: number }

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, Math.round(v)));

const boundsOf = (items: Item[]): { x0: number; y0: number; x1: number; y1: number } | null =>
  items.length
    ? {
      x0: Math.min(...items.map((b) => b.x)),
      y0: Math.min(...items.map((b) => b.y)),
      x1: Math.max(...items.map((b) => b.x + b.w)),
      y1: Math.max(...items.map((b) => b.y + b.h)),
    }
    : null;

export interface RepackResult {
  /** boxes in a local frame whose top-left is (0, 0) */
  items: Item[];
  w: number;
  h: number;
}

/**
 * The gap to use along one axis.
 *
 * First choice is the gap the drawing already uses consistently. Failing that
 * it is the *median* of the gaps actually present, clamped to something sane —
 * not the engine's default, which is tuned for laying a diagram out from
 * scratch and is routinely much wider than the one the user chose. Reaching
 * for the default here is what made tidying inflate a drawing until it hung
 * off the page, which is precisely the "tidy ruined it" complaint.
 */
export function gapFrom(samples: number[], fallback: number): number {
  const modal = modalGap(samples);
  if (modal !== null) return modal;
  const good = samples.filter((v) => v > 4 && v < 400).sort((a, b) => a - b);
  if (!good.length) return fallback;
  const median = good[good.length >> 1];
  return Math.max(16, Math.min(fallback * 2, Math.round(median)));
}

/**
 * The rows a level is already drawn in.
 *
 * Rows are bands of *vertical overlap*, not clusters of centre-y, and the
 * difference is the one that decides whether tidying keeps an arrangement or
 * quietly rewrites it: a 50 px card sitting beside a 280 px frame shares no
 * centre line with it but is unmistakably on the same row, and clustering
 * centre-y pushes it onto a row of its own — turning a two-band page into a
 * three-band one and making the drawing taller every time it is tidied.
 *
 * A box joins the band it overlaps by at least half the *shorter* of the two
 * heights, scanning top-down, so a tall frame and the small cards beside it
 * read as one band while a genuinely lower row still starts a new one.
 */
export function rowsOf(boxes: Item[]): Item[][] {
  const sorted = [...boxes].sort((a, b) => a.y - b.y || a.x - b.x);
  const rows: Item[][] = [];
  let span: { y0: number; y1: number } | null = null;
  for (const b of sorted) {
    const overlap = span ? Math.min(span.y1, b.y + b.h) - Math.max(span.y0, b.y) : -1;
    if (span && overlap >= Math.min(b.h, span.y1 - span.y0) * 0.5) {
      rows[rows.length - 1].push(b);
      span.y1 = Math.max(span.y1, b.y + b.h);
    } else {
      rows.push([b]);
      span = { y0: b.y, y1: b.y + b.h };
    }
  }
  return rows.map((r) => [...r].sort((a, b) => a.x - b.x));
}

/**
 * Do these rows read as a grid?
 *
 * Column alignment is what makes a 2x2 block of cards look placed, and what
 * makes a page of mixed frames and loose shapes look mangled: aligning a
 * 90 px icon under a 520 px frame stretches the whole level to the width of
 * its widest member times its column count. So it is applied only when the
 * rows really are a grid — same length, and comparable widths down each
 * column.
 */
function gridLike(rows: Item[][]): boolean {
  if (rows.length < 2) return true;
  const len = rows[0].length;
  if (!rows.every((r) => r.length === len)) return false;
  for (let c = 0; c < len; c++) {
    const ws = rows.map((r) => r[c].w);
    if (Math.max(...ws) > Math.min(...ws) * 1.6) return false;
  }
  return true;
}

/**
 * One level, laid back out on the grid its own rows imply.
 *
 * Rows come from clustering centre-y: two shapes a user put side by side share
 * a centre line to within a fraction of their height, and a shape they put
 * below does not. Row order and the left-to-right order inside each row are
 * kept exactly; only the gaps and the cross-axis alignment change.
 */
export function repackLevel(boxes: Item[], gapX: number, gapY: number): RepackResult {
  if (!boxes.length) return { items: [], w: 0, h: 0 };
  const rows = rowsOf(boxes);

  const hGaps: number[] = [];
  for (const r of rows) for (let i = 1; i < r.length; i++) hGaps.push(r[i].x - (r[i - 1].x + r[i - 1].w));
  const vGaps: number[] = [];
  for (let i = 1; i < rows.length; i++) {
    const prev = Math.max(...rows[i - 1].map((b) => b.y + b.h));
    vGaps.push(Math.min(...rows[i].map((b) => b.y)) - prev);
  }
  const gx = gapFrom(hGaps, gapX);
  const gy = gapFrom(vGaps, gapY);

  const levelX0 = Math.min(...boxes.map((b) => b.x));
  const grid = gridLike(rows);
  const colX: number[] = [];
  const colW: number[] = [];
  if (grid) {
    let x = 0;
    for (let c = 0; c < rows[0].length; c++) {
      colW.push(Math.max(...rows.map((r) => r[c].w)));
      colX.push(x);
      x += colW[c] + gx;
    }
  }

  const items: Item[] = [];
  let y = 0;
  for (const r of rows) {
    const rowH = Math.max(...r.map((b) => b.h));
    // a ragged level keeps each row where the user started it, so a frame that
    // sits half way across the page stays there instead of snapping left
    let x = grid ? 0 : Math.min(...r.map((b) => b.x)) - levelX0;
    r.forEach((b, c) => {
      items.push({
        id: b.id,
        // centred in its column and in its row: a short card between two tall
        // ones reads as belonging to the row rather than hanging off its top
        x: Math.round(grid ? colX[c] + (colW[c] - b.w) / 2 : x),
        y: Math.round(y + (rowH - b.h) / 2),
        w: b.w,
        h: b.h,
      });
      x += b.w + gx;
    });
    y += rowH + gy;
  }
  const w = Math.max(...items.map((it) => it.x + it.w));
  return { items, w: Math.round(w), h: Math.round(y - gy) };
}

/**
 * Tidy the whole graph in place. Returns a placement for every node.
 *
 * Locked shapes are left exactly where they are and are excluded from the
 * repack, so a pinned shape does not drag its whole level around.
 */
export function tidyInPlace(graph: LayoutGraph, spacing: SpacingOptions): Placement[] {
  const { children, byId } = hierarchyOf(graph);
  const out = new Map<string, Item>(
    graph.nodes.map((n) => [n.id, { id: n.id, x: n.x, y: n.y, w: n.w, h: n.h }]),
  );

  const depthOf = (n: LayoutNode): number => {
    let d = 0;
    let cur = n.parent && byId.has(n.parent) ? byId.get(n.parent) : undefined;
    const guard = new Set<string>();
    while (cur && !guard.has(cur.id)) { d++; guard.add(cur.id); cur = cur.parent ? byId.get(cur.parent) : undefined; }
    return d;
  };

  /** Move a subtree by (dx, dy) — a container's children follow their frame. */
  const shift = (id: string, dx: number, dy: number): void => {
    for (const kid of children.get(id) ?? []) {
      const b = out.get(kid.id);
      if (!b) continue;
      b.x += dx; b.y += dy;
      shift(kid.id, dx, dy);
    }
  };

  /** Lay one level out and move its members (and their subtrees) onto it. */
  const place = (level: LayoutNode[], originX: number, originY: number): { w: number; h: number } => {
    const movable = level.filter((n) => !n.locked);
    if (!movable.length) return { w: 0, h: 0 };
    const packed = repackLevel(movable.map((n) => ({ ...out.get(n.id)! })), spacing.nodeGap, spacing.rankGap);
    for (const it of packed.items) {
      const b = out.get(it.id)!;
      const dx = originX + it.x - b.x;
      const dy = originY + it.y - b.y;
      if (!dx && !dy) continue;
      b.x += dx; b.y += dy;
      shift(it.id, dx, dy);
    }
    return { w: packed.w, h: packed.h };
  };

  // inside-out: a frame is only worth resizing once its contents are settled
  const containers = graph.nodes
    .filter((n) => n.container && (children.get(n.id)?.length ?? 0) > 0)
    .sort((a, b) => depthOf(b) - depthOf(a));

  for (const c of containers) {
    const frame = out.get(c.id)!;
    const kids = children.get(c.id) ?? [];
    /**
     * The frame's *own* insets, read off the drawing and only defaulted when
     * the frame is not yet holding anything sensibly. A group's title band and
     * padding are part of how the diagram looks; replacing them with the
     * engine's own numbers on every tidy is a visible, pointless change, and
     * on the bundled templates it grew every frame.
     */
    const kb = boundsOf(kids.map((k) => out.get(k.id)!));
    const inset = kb
      ? {
        left: clamp(kb.x0 - frame.x, 8, spacing.padding * 2),
        top: clamp(kb.y0 - frame.y, 12, (spacing.padding + spacing.headerHeight) * 2),
        right: clamp(frame.x + frame.w - kb.x1, 8, spacing.padding * 2),
        bottom: clamp(frame.y + frame.h - kb.y1, 8, spacing.padding * 2),
      }
      : {
        left: spacing.padding, top: spacing.padding + spacing.headerHeight,
        right: spacing.padding, bottom: spacing.padding,
      };
    const inner = place(kids, frame.x + inset.left, frame.y + inset.top);
    if (c.locked) continue;
    frame.w = Math.max(140, Math.round(inner.w + inset.left + inset.right));
    frame.h = Math.max(90, Math.round(inner.h + inset.top + inset.bottom));
  }

  // the top level last, anchored where the drawing already started
  const top = children.get('') ?? [];
  if (top.length) {
    const x0 = Math.min(...top.map((n) => out.get(n.id)!.x));
    const y0 = Math.min(...top.map((n) => out.get(n.id)!.y));
    place(top, x0, y0);
  }

  return [...out.values()].map((b) => ({ id: b.id, x: Math.round(b.x), y: Math.round(b.y), w: b.w, h: b.h }));
}
