/**
 * Where the legend's nodes go.
 *
 * The legend is a **real element of the document**, not a floating panel: one
 * container node with one `figKey` node per entry parented to it. That is the
 * whole reason it exports — `docToSvg` and the canvas both just draw nodes, so
 * there is no second renderer to keep in step, and dragging the container
 * drags the rows with it (containers move their descendants).
 *
 * This module is the pure geometry half, so the layout can be asserted in
 * isolation.
 */
import type { DNode, Rect } from '../engine/types.ts';
import { textWidth } from '../style/interMetrics.ts';
import type { LegendEntry } from './derive.ts';
import { LEGEND_BOX_ID, LEGEND_ENTRY_PREFIX, LEGEND_ROLE } from './derive.ts';

export const LEGEND = {
  /** inner margin of the panel */
  PAD: 12,
  /** clear space above the first row, under the panel's own caption */
  HEAD: 30,
  /** height of one entry row */
  ROW_H: 18,
  /** the swatch column `figKey` draws into */
  SWATCH_W: 18,
  CAPTION_SIZE: 10,
  MIN_W: 150,
  MAX_W: 420,
} as const;

/** FNV-1a — the same cheap hash the asset table uses. Keeps node ids short. */
export function entryNodeId(key: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return LEGEND_ENTRY_PREFIX + h.toString(36);
}

export interface LegendLayout {
  box: Rect;
  rows: { key: string; rect: Rect }[];
}

/** Panel and row rectangles for a set of entries anchored at `origin`. */
export function legendLayout(entries: LegendEntry[], origin: { x: number; y: number }): LegendLayout {
  const widest = entries.reduce(
    (m, e) => Math.max(m, textWidth(e.label, LEGEND.CAPTION_SIZE, false)), 0);
  const w = Math.round(Math.min(LEGEND.MAX_W,
    Math.max(LEGEND.MIN_W, widest + LEGEND.SWATCH_W + LEGEND.PAD * 2 + 6)));
  const h = Math.round(LEGEND.HEAD + entries.length * LEGEND.ROW_H + LEGEND.PAD);
  const box: Rect = { x: Math.round(origin.x), y: Math.round(origin.y), w, h };
  const rows = entries.map((e, i) => ({
    key: e.key,
    rect: {
      x: box.x + LEGEND.PAD,
      y: box.y + LEGEND.HEAD + i * LEGEND.ROW_H,
      w: w - LEGEND.PAD * 2,
      h: LEGEND.ROW_H,
    },
  }));
  return { box, rows };
}

/** The container node. `rect` styling is set explicitly so it is theme-proof. */
export function legendBoxNode(rect: Rect, title: string): DNode {
  return {
    id: LEGEND_BOX_ID,
    kind: 'rect',
    styleKey: 'rect',
    layer: 'base',
    x: rect.x, y: rect.y, w: rect.w, h: rect.h,
    text: title,
    style: {
      fill: '#FFFFFF', stroke: '#DDE5EE', strokeWidth: 1, radius: 12, shadow: false,
      color: '#0B1F3A', fontSize: 10, fontWeight: 800, letterSpacing: 1.4,
      textCase: 'upper', align: 'left', valign: 'top', padding: 12, autoFit: 'off',
    },
    meta: { [LEGEND_ROLE]: 'box' },
  };
}

/**
 * One entry row.
 *
 * `figKey` draws a 12 px swatch at the left of the node and lays the caption
 * out beside it. A **shape** entry paints the swatch with the style's own fill
 * and stroke; a **connector** entry leaves it hollow and draws its outline in
 * the connector's colour, weight and dash pattern, so a dashed amber retry
 * link reads as a dashed amber swatch rather than a solid amber block.
 */
export function legendEntryNode(entry: LegendEntry, rect: Rect): DNode {
  const paint = entry.kind === 'edge'
    ? {
      fill: 'none',
      stroke: entry.stroke,
      strokeWidth: Math.max(1.4, Math.min(3, entry.strokeWidth)),
      strokeStyle: entry.dash,
    }
    : {
      fill: entry.fill,
      stroke: entry.stroke === 'none' ? '#CBD8E5' : entry.stroke,
      strokeWidth: 1.2,
      strokeStyle: entry.dash,
    };
  return {
    id: entryNodeId(entry.key),
    kind: 'figKey',
    styleKey: 'figKey',
    layer: 'base',
    parent: LEGEND_BOX_ID,
    x: rect.x, y: rect.y, w: rect.w, h: rect.h,
    text: entry.label,
    style: { ...paint, shadow: false, radius: 3, autoFit: 'off' },
    meta: { [LEGEND_ROLE]: 'entry', legendKey: entry.key },
  };
}
