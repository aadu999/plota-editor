/**
 * Where a menu panel lands. Pure geometry so the flipping rules can be tested
 * without a browser (`tests/menuModel.test.mjs`).
 *
 * Root menus prefer to hang down-and-right of the pointer; when they would
 * overflow they flip to the other side of it rather than merely sliding, which
 * is what keeps the pointer outside the panel. Submenus prefer the right edge
 * of their parent row and flip to the left edge, overlapping the parent by a
 * couple of pixels so the mouse can travel between them.
 */
export interface PlaceInput {
  /** anchor: pointer position for a root menu, the parent row's box for a submenu */
  x: number;
  y: number;
  /** width of the anchor — 0 for a pointer, the parent panel's width for a submenu */
  anchorW?: number;
  w: number;
  h: number;
  vw: number;
  vh: number;
  margin?: number;
  /** submenus overlap their parent slightly */
  overlap?: number;
  kind?: 'root' | 'sub';
}

export interface Placement { x: number; y: number; flippedX: boolean; flippedY: boolean }

export function placeMenu(input: PlaceInput): Placement {
  const { x, y, w, h, vw, vh } = input;
  const m = input.margin ?? 8;
  const kind = input.kind ?? 'root';
  const overlap = input.overlap ?? 3;
  const anchorW = input.anchorW ?? 0;

  // ── horizontal
  const preferX = kind === 'sub' ? x + anchorW - overlap : x;
  let nx = preferX;
  let flippedX = false;
  if (preferX + w > vw - m) {
    const altX = kind === 'sub' ? x - w + overlap : x - w;
    if (altX >= m) { nx = altX; flippedX = true; } else { nx = Math.max(m, vw - m - w); }
  }
  if (nx < m) nx = m;

  // ── vertical
  let ny = y;
  let flippedY = false;
  if (y + h > vh - m) {
    // a submenu slides up to stay level with its row; a root menu flips above
    const altY = kind === 'sub' ? vh - m - h : y - h;
    if (altY >= m) { ny = altY; flippedY = true; } else { ny = Math.max(m, vh - m - h); }
  }
  if (ny < m) ny = m;

  return { x: Math.round(nx), y: Math.round(ny), flippedX, flippedY };
}

/** Height a menu may occupy before it must scroll internally. */
export const maxMenuHeight = (vh: number, margin = 8): number => Math.max(160, vh - margin * 2);
