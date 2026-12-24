/**
 * Pure geometry for the inline text editor overlay.
 *
 * Kept out of the .tsx so it can be unit tested directly (node's type
 * stripping does not handle JSX) and so the JSX stays free of layout maths.
 */

export interface InsetRect { x: number; y: number; w: number; h: number }
export interface ViewLike { x: number; y: number; zoom: number }
export interface MinSize { w: number; h: number }

/** Smallest usable editor, in CSS pixels. Diamonds and pills have a tiny
 *  inset box; without a floor the textareas end up a few pixels tall. */
export const EDITOR_MIN: MinSize = { w: 140, h: 54 };

/** Height reserved for the floating format bar (bar + its gap), CSS pixels. */
export const FMT_BAR_H = 30;

export interface EditorBox { left: number; top: number; width: number; height: number }

/**
 * Screen-space box for the editor: the shape's inset rect scaled by the
 * viewport, expanded about its own centre to at least `min`. Staying centred
 * on the inset means the caret sits where the label does, even when the floor
 * kicks in on a small shape.
 */
export function editorBox(inset: InsetRect, view: ViewLike, min: MinSize = EDITOR_MIN): EditorBox {
  const width = Math.max(min.w, inset.w * view.zoom);
  const height = Math.max(min.h, inset.h * view.zoom);
  const cx = view.x + (inset.x + inset.w / 2) * view.zoom;
  const cy = view.y + (inset.y + inset.h / 2) * view.zoom;
  return { left: cx - width / 2, top: cy - height / 2, width, height };
}

/**
 * The format bar floats just above the editor so it never covers the text.
 * When the editor is close to the top of the canvas there is no room, so the
 * bar flips underneath instead of sliding off-screen.
 *
 * @param boxTopScreenPx editor top edge, relative to the canvas viewport
 */
export function formatBarPlacement(boxTopScreenPx: number, barH: number = FMT_BAR_H): 'above' | 'below' {
  return boxTopScreenPx - barH >= 0 ? 'above' : 'below';
}
