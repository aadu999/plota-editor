/**
 * "Where is that mouse actually going?" — the safe-triangle heuristic.
 *
 * The classic submenu bug: the pointer is on `Arrange ▸`, the submenu opens to
 * the right, and the user moves diagonally towards it. On the way the pointer
 * crosses two or three *other* rows of the parent menu, and a naive
 * implementation closes the submenu out from under them.
 *
 * The fix (Amazon's mega-menu trick, and what Figma/draw.io do) is to notice
 * that the pointer is inside the triangle whose apex is where it was when it
 * left the row and whose base is the near edge of the open submenu. While it
 * stays inside that wedge, and is still broadly heading that way, the submenu
 * survives; step outside it, or dawdle inside it past `graceMs`, and normal
 * hover rules resume.
 *
 * All of it is pure geometry so `tests/submenuIntent.test.mjs` can drive real
 * mouse paths through it with no browser at all.
 */

export interface Pt { x: number; y: number }
export interface Rect { left: number; top: number; right: number; bottom: number }

/** Delay before a hovered parent row opens its submenu. */
export const OPEN_DELAY_MS = 90;
/** Delay before a submenu the pointer has genuinely left closes. */
export const CLOSE_DELAY_MS = 260;
/** How long the safe triangle stays valid without any progress towards it. */
export const GRACE_MS = 500;
/** Movement below this is no evidence of intent either way. */
export const MIN_TRAVEL_PX = 3;

const cross = (o: Pt, a: Pt, b: Pt): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** Inclusive point-in-triangle, orientation independent. */
export function pointInTriangle(p: Pt, a: Pt, b: Pt, c: Pt): boolean {
  const d1 = cross(p, a, b);
  const d2 = cross(p, b, c);
  const d3 = cross(p, c, a);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}

/**
 * The wedge from `origin` to the submenu's near edge, widened by `pad` so the
 * corners are forgiving.
 */
export function safeTriangle(origin: Pt, sub: Rect, pad = 12): [Pt, Pt, Pt] {
  // near edge = whichever vertical side of the submenu faces the origin
  const nearX = Math.abs(sub.left - origin.x) <= Math.abs(sub.right - origin.x) ? sub.left : sub.right;
  return [
    origin,
    { x: nearX, y: sub.top - pad },
    { x: nearX, y: sub.bottom + pad },
  ];
}

export interface IntentInput {
  /** where the pointer was when it left the parent row */
  origin: Pt;
  /** where the pointer is now */
  pointer: Pt;
  /** the open submenu panel */
  sub: Rect;
  /** ms since the pointer left the parent row */
  elapsedMs: number;
  /** horizontal distance the pointer must be closing for the wedge to count */
  graceMs?: number;
  pad?: number;
}

/**
 * True while the pointer is plausibly travelling towards the open submenu, so
 * the caller should keep it open even though the parent row is no longer
 * hovered.
 */
export function travellingToSubmenu(i: IntentInput): boolean {
  const grace = i.graceMs ?? GRACE_MS;
  if (i.elapsedMs > grace) return false;
  // pointer already inside the panel: unambiguously fine
  if (i.pointer.x >= i.sub.left && i.pointer.x <= i.sub.right
    && i.pointer.y >= i.sub.top && i.pointer.y <= i.sub.bottom) return true;
  // no measurable movement yet: the apex is a vertex of its own triangle, so
  // without this every stationary sample would read as "heading that way"
  const dx = i.pointer.x - i.origin.x;
  const dy = i.pointer.y - i.origin.y;
  if (dx * dx + dy * dy < MIN_TRAVEL_PX * MIN_TRAVEL_PX) return false;
  const [a, b, c] = safeTriangle(i.origin, i.sub, i.pad ?? 12);
  if (!pointInTriangle(i.pointer, a, b, c)) return false;
  // and it must not be moving *away* from the panel horizontally
  const nearX = Math.abs(i.sub.left - i.origin.x) <= Math.abs(i.sub.right - i.origin.x) ? i.sub.left : i.sub.right;
  const was = Math.abs(nearX - i.origin.x);
  const now = Math.abs(nearX - i.pointer.x);
  return now <= was + 4;
}

/** Whole decision for one pointer sample. */
export function shouldKeepSubmenu(i: IntentInput & { overParentRow?: boolean; overSub?: boolean }): boolean {
  if (i.overParentRow || i.overSub) return true;
  return travellingToSubmenu(i);
}
