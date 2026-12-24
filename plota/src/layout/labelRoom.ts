/**
 * Label room (OPTIMIZER-PORTFOLIO-1): a short connector label between two
 * shapes that face each other across a gap is drawn on one line only when the
 * gap holds it. `layered` spaces ranks at a fixed gap, and every arrangement
 * after it (strips, snakes, folds, flow packing, the compiler's constructor)
 * re-spaces at that gap, so room asked for early never reached the drawing
 * (QUALITY-6). This pass runs on the finished boxes, wherever a placement
 * becomes a document, so whatever arranged the shapes the room is there.
 *
 * The room is opened by a monotone shift: every box wholly past a line drawn
 * through the middle of the gap moves along by the shortfall, and every frame
 * the line passes through grows by it. A shift of that kind keeps every
 * separation it does not widen, every shape inside its frame, every order and
 * every alignment on either side of the line, so it cannot create an overlap.
 * Idempotent: a gap that already holds its label is left alone.
 */
import { drawnTextWidth } from '../io/text.ts';
import { isShortLabel } from '../style/edgeLabelGeometry.ts';

export interface RoomBox { x: number; y: number; w: number; h: number }

export interface RoomLink { from: string; to: string; label?: string }

/** The chip's own padding (`edgeLabelChip`: text + 12) and clearance from each shape for the head and the stub. */
const CHIP_PAD = 12;
const END_CLEAR = 12;
/** the least overlap across the gap that lets a connector run straight between the two */
const FACING = 12;

/**
 * The boxes with room opened for every short label between facing shapes,
 * along x (labels read along a horizontal run; a vertical run carries its
 * chip beside it and needs no length). `boxes` maps id → box; `isFrame`
 * names containers. Returns a new map when anything moved, else `boxes`.
 */
export function withLabelRoom<B extends RoomBox>(
  boxes: Map<string, B>,
  links: readonly RoomLink[],
  isFrame: (id: string) => boolean,
  font: { fontSize: number; fontWeight: number },
  /** counts the gaps opened */
  opened: { n: number } = { n: 0 },
): Map<string, B> {
  const wanted = links.filter((l) => l.label && l.from !== l.to && isShortLabel(l.label) && !isFrame(l.from) && !isFrame(l.to));
  if (!wanted.length) return boxes;
  let cur = boxes;
  // each opening can only widen gaps, so a few sweeps settle every label
  for (let sweep = 0; sweep < 4; sweep++) {
    let moved = false;
    for (const l of wanted) {
      const p = cur.get(l.from), q = cur.get(l.to);
      if (!p || !q) continue;
      const [a, b, aId, bId] = p.x <= q.x ? [p, q, l.from, l.to] : [q, p, l.to, l.from];
      const lo = a.x + a.w, hi = b.x;
      const gap = hi - lo;
      if (gap <= 0) continue;
      const top = Math.max(a.y, b.y), bottom = Math.min(a.y + a.h, b.y + b.h);
      if (bottom - top < FACING) continue;
      const need = Math.ceil(drawnTextWidth(l.label!.trim().split(/\s+/).join(' '), font.fontSize, font.fontWeight) + CHIP_PAD + 2 * END_CLEAR);
      if (gap >= need) continue;
      // a shape standing between the two takes the run; the label is not theirs to make room for
      let blocked = false;
      for (const [id, o] of cur) {
        if (id === aId || id === bId || isFrame(id)) continue;
        if (o.x < hi && o.x + o.w > lo && o.y < bottom && o.y + o.h > top) { blocked = true; break; }
      }
      if (blocked) continue;
      const extra = need - gap;
      const line = lo + gap / 2;
      const next = new Map<string, B>();
      for (const [id, o] of cur) {
        if (o.x >= line) next.set(id, { ...o, x: o.x + extra });
        else if (isFrame(id) && o.x + o.w > line) next.set(id, { ...o, w: o.w + extra });
        else next.set(id, o);
      }
      cur = next;
      moved = true;
      opened.n++;
    }
    if (!moved) break;
  }
  return cur;
}

/**
 * The same room on a document in place (the code templates' own layout):
 * frames are `group` shapes. Nothing moves when a shift would move a shape in
 * `pinned` (an author's `at:`). The number of gaps opened (0: nothing moved).
 */
export function applyLabelRoom(
  doc: { nodes: Record<string, { x: number; y: number; w: number; h: number; kind: string }>; edges: Record<string, { from: { node?: string }; to: { node?: string }; label?: string; hidden?: boolean }> },
  font: { fontSize: number; fontWeight: number },
  pinned: ReadonlySet<string> = new Set(),
): number {
  const boxes = new Map(Object.entries(doc.nodes).map(([id, n]) => [id, { x: n.x, y: n.y, w: n.w, h: n.h }]));
  const links = Object.values(doc.edges).filter((e) => !e.hidden && e.from.node && e.to.node)
    .map((e) => ({ from: e.from.node!, to: e.to.node!, label: e.label }));
  const opened = { n: 0 };
  const out = withLabelRoom(boxes, links, (id) => doc.nodes[id]?.kind === 'group', font, opened);
  if (out === boxes) return 0;
  for (const id of pinned) {
    const a = boxes.get(id), b = out.get(id);
    if (a && b && (a.x !== b.x || a.y !== b.y)) return 0;
  }
  for (const [id, b] of out) Object.assign(doc.nodes[id], b);
  return opened.n;
}
