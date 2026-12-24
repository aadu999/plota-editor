/**
 * Keeping the legend's nodes in step with the drawing.
 *
 * `syncLegendDraft` is idempotent by construction: it builds the nodes the
 * document *should* have and writes only the ones that differ, so running it
 * on every store tick costs one comparison and produces no immer patches when
 * nothing moved. That is what lets the legend be regenerated continuously
 * (through `applyDerived`, which keeps it out of the undo stack) while the
 * user draws.
 *
 * The panel's position is the user's wherever the user's choice still works:
 * the spot it is in now is kept as long as it covers nothing. It is only when
 * that spot is *illegal* — over a shape, over the banner, over the footnote,
 * or off the page — that `placeLegend` looks for a clear one, which is what
 * makes the panel get out of the way as the diagram grows under it instead of
 * being drawn on top of the drawing it is supposed to explain.
 */
import type { Doc, DNode } from '../engine/types.ts';
import { textWidth } from '../style/interMetrics.ts';
import { BANNER_H } from '../branding/model.ts';
import { LEGEND_BOX_ID, LEGEND_ROLE, legendConfig, visibleEntries } from './derive.ts';
import { entryNodeId, legendBoxNode, legendEntryNode, legendLayout } from './layout.ts';
import { boundsOf, placeLegend } from './place.ts';
import type { LegendPlacement, PRect } from './place.ts';

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const isLegendNode = (meta: unknown): boolean =>
  !!meta && typeof meta === 'object' && (meta as Record<string, unknown>)[LEGEND_ROLE] !== undefined;

/** Remove every node the legend owns. Used when the legend is switched off. */
export function clearLegendDraft(draft: Doc): boolean {
  const doomed = Object.keys(draft.nodes).filter((id) => isLegendNode(draft.nodes[id]?.meta));
  if (!doomed.length) return false;
  for (const id of doomed) delete draft.nodes[id];
  draft.order = draft.order.filter((id) => !doomed.includes(id));
  return true;
}

/**
 * The bands the page chrome paints, as obstacles.
 *
 * Both renderers draw these — `Canvas.tsx` and `docToSvg` — from the same
 * numbers, so the legend has to dodge them in both. The footnote's height is
 * derived the way the exporter derives it: one 15 px line per wrapped line of
 * `doc.note`, measured with the same font metrics.
 */
export function chromeBands(doc: Doc): PRect[] {
  const w = Math.max(1, doc.width || 1200);
  const h = Math.max(1, doc.height || 800);
  const out: PRect[] = [];
  if (doc.banner) out.push({ x: 0, y: 0, w, h: BANNER_H });
  if (doc.note) {
    const lines = Math.max(1, Math.ceil(textWidth(doc.note, 11.5, false) / Math.max(1, w - 68)));
    const band = 56 + (lines - 1) * 15;
    out.push({ x: 0, y: h - band, w, h: band });
  }
  return out;
}

const drawn = (doc: Doc, n: DNode): boolean => {
  if (n.hidden || isLegendNode(n.meta)) return false;
  const layer = (doc.layers ?? []).find((l) => l.id === n.layer);
  return !layer || layer.visible;
};

const rectOf = (n: DNode): PRect => ({ x: n.x, y: n.y, w: n.w, h: n.h });

/** Bring the legend's nodes in line with the document. True when it changed. */
export function syncLegendDraft(draft: Doc, report?: (p: LegendPlacement) => void): boolean {
  const cfg = legendConfig(draft);
  if (!cfg.enabled) return clearLegendDraft(draft);

  const entries = visibleEntries(draft, cfg);
  if (!entries.length) return clearLegendDraft(draft);

  const existingBox = draft.nodes[LEGEND_BOX_ID];
  // the panel is measured before it is placed: its size decides where it fits
  const measured = legendLayout(entries, { x: 0, y: 0 }).box;
  const shapes = Object.values(draft.nodes).filter((n) => drawn(draft, n)).map(rectOf);
  const placement = placeLegend({
    content: boundsOf(shapes),
    page: { w: Math.max(1, draft.width || 1200), h: Math.max(1, draft.height || 800) },
    size: { w: measured.w, h: measured.h },
    obstacles: [...shapes, ...chromeBands(draft)],
    current: existingBox ? { x: existingBox.x, y: existingBox.y } : { x: cfg.x, y: cfg.y },
  });
  report?.(placement);
  const { box, rows } = legendLayout(entries, placement);

  let dirty = false;
  // No clear slot on the page: the panel goes below the drawing, and the page
  // grows to hold it — hung past the edge, the export clipped it off.
  if (placement.overflow) {
    const PAD = 24;
    const w = Math.max(draft.width || 0, Math.ceil(box.x + box.w + PAD));
    const h = Math.max(draft.height || 0, Math.ceil(box.y + box.h + PAD));
    if (w !== draft.width || h !== draft.height) { draft.width = w; draft.height = h; dirty = true; }
  }
  const wanted = new Map<string, ReturnType<typeof legendEntryNode>>();
  const boxNode = legendBoxNode(box, cfg.title);
  if (!existingBox || !same(existingBox, boxNode)) { draft.nodes[LEGEND_BOX_ID] = boxNode; dirty = true; }

  entries.forEach((e, i) => {
    const node = legendEntryNode(e, rows[i].rect);
    wanted.set(node.id, node);
    const prev = draft.nodes[node.id];
    if (!prev || !same(prev, node)) { draft.nodes[node.id] = node; dirty = true; }
  });

  // stale rows: an entry the drawing no longer implies, or the user hid
  for (const id of Object.keys(draft.nodes)) {
    if (id === LEGEND_BOX_ID || !isLegendNode(draft.nodes[id]?.meta)) continue;
    if (!wanted.has(id)) { delete draft.nodes[id]; dirty = true; }
  }

  // paint order: the panel, then its rows, always last so nothing hides them
  const ids = [LEGEND_BOX_ID, ...entries.map((e) => entryNodeId(e.key))];
  const rest = draft.order.filter((id) => !ids.includes(id) && !!draft.nodes[id]);
  const next = [...rest, ...ids];
  if (!same(draft.order, next)) { draft.order = next; dirty = true; }

  return dirty;
}
