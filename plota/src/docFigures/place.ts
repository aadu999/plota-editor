/**
 * Putting a document image to work: on the canvas, or beside its editable twin.
 *
 * Three verbs, because they answer three different questions the user has when
 * they are looking at the spec and at the editor at the same time:
 *
 *   placeDocFigureNode  — "just give me the picture" (a normal image node).
 *   placeDocFigureUnderlay — "let me redraw on top of it": the same picture,
 *       locked, dimmed and pushed to the back of the page at the size the
 *       document lays it out at, so a trace lands at the right scale.
 *   openVectorForDocFigure — "show me the editable one instead".
 */
import type { ID } from '../engine/types';
import { useEditor } from '../engine/store';
import { placeImageNode, viewCentre } from '../assets/images';
import { useUI } from '../ui/uiState';
import { FIGURE_INDEX } from '../figures';
import { loadFigure } from '../ui/FigureBrowser';
import { DOC_FIGURES, getDocFigure, loadDocFigure } from './index.ts';

/** Node box for a document image: the document's own layout size, capped. */
export function docFigureBox(num: number, cap = 900): { w: number; h: number } {
  const f = getDocFigure(num);
  if (!f) return { w: 320, h: 200 };
  const w = f.docWidthPx || f.width;
  const h = f.docHeightPx || f.height;
  const k = Math.min(1, cap / Math.max(w, h));
  return { w: Math.round(w * k), h: Math.round(h * k) };
}

async function pixels(num: number): Promise<string | null> {
  try {
    return await loadDocFigure(num);
  } catch (err) {
    useUI.getState().notify(
      `Could not load the image for Figure ${num}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

/** Drop the document's rendered picture on the page as an ordinary image node. */
export async function placeDocFigureNode(num: number): Promise<ID | null> {
  const fig = getDocFigure(num);
  if (!fig) { useUI.getState().notify(`There is no Figure ${num} in the document image pack`); return null; }
  const src = await pixels(num);
  if (!src) return null;
  const box = docFigureBox(num);
  const id = placeImageNode(
    { src, w: fig.width, h: fig.height, name: `Figure ${fig.num} (document image)`, mime: 'image/webp' },
    { at: viewCentre() },
  );
  const st = useEditor.getState();
  st.updateNode(id, { w: box.w, h: box.h }, 'Size document image');
  st.select({ nodes: [id], edges: [] });
  useUI.getState().notify(`Placed Figure ${fig.num} — ${fig.title}`);
  return id;
}

/**
 * Same picture, but as a tracing underlay: locked so it cannot be nudged while
 * drawing over it, dimmed so new work reads clearly against it, and first in
 * the paint order so everything else sits on top.
 */
export async function placeDocFigureUnderlay(num: number): Promise<ID | null> {
  const fig = getDocFigure(num);
  if (!fig) return null;
  const src = await pixels(num);
  if (!src) return null;
  const box = docFigureBox(num, 1200);
  const id = placeImageNode(
    { src, w: fig.width, h: fig.height, name: `Figure ${fig.num} underlay`, mime: 'image/webp' },
    { at: viewCentre() },
  );
  useEditor.getState().mutate('Place tracing underlay', (d) => {
    const n = d.nodes[id];
    if (!n) return;
    n.w = box.w; n.h = box.h;
    n.x = Math.round(n.x - (box.w - 240) / 2);
    n.y = Math.round(n.y - (box.h - 240) / 2);
    n.locked = true;
    n.style = { ...(n.style ?? {}), opacity: 0.35 };
    d.order = [id, ...d.order.filter((o) => o !== id)];
  });
  useEditor.getState().clearSel();
  useUI.getState().notify(
    `Figure ${fig.num} placed as a locked tracing underlay — press Ctrl/Cmd+L with it selected to unlock.`,
  );
  return id;
}

/** Jump from a document image to the editable vector rebuild of the same figure. */
export async function openVectorForDocFigure(num: number): Promise<boolean> {
  const fig = getDocFigure(num);
  const slug = fig?.vectorSlug;
  const entry = slug ? FIGURE_INDEX.find((f) => f.slug === slug) : undefined;
  if (!entry) {
    useUI.getState().notify(`Figure ${num} has no editable vector counterpart bundled`);
    return false;
  }
  return loadFigure(entry);
}

export const DOC_FIGURE_COUNT = DOC_FIGURES.length;
