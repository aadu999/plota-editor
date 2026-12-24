/**
 * Where a node's label is drawn. Shared by the canvas renderer and the SVG
 * exporter so the two can never drift.
 *
 * `border` reproduces the treatment connector labels get: the text sits on the
 * outline with a knock-out chip behind it, so the border reads as passing
 * behind the text rather than through it.
 */
import type { NodeStyle, Rect, ShapeKind } from './types';
import { shapeInset } from './shapes.ts';

export type LabelPlacement = 'inside' | 'border' | 'outside';
export type LabelSide = 'n' | 's' | 'e' | 'w';

export interface LabelLayout {
  /** box the text is laid out in */
  box: Rect;
  /** horizontal anchor for the tspans */
  anchor: 'start' | 'middle' | 'end';
  /** x the tspans hang off */
  tx: number;
  /** draw a background chip behind the text */
  knockout: boolean;
  placement: LabelPlacement;
  side: LabelSide;
}

/** How far an `outside` label clears the outline. */
const OUTSIDE_GAP = 8;
/** Nominal width for labels attached to a vertical edge. */
const SIDE_W = 170;

export function labelLayout(
  kind: ShapeKind,
  rect: Rect,
  style: NodeStyle,
  opts: { gutter?: number } = {},
): LabelLayout {
  const placement = style.labelPlacement ?? 'inside';
  const side: LabelSide = style.labelSide ?? 's';
  const off = style.labelOffset ?? 0;
  const gutter = opts.gutter ?? 0;

  if (placement === 'inside') {
    const box = shapeInset(kind, rect);
    const align = style.align ?? 'center';
    const tx = align === 'left' ? box.x + gutter
      : align === 'right' ? box.x + box.w
      : box.x + box.w / 2 + gutter / 2;
    return {
      box: { ...box, w: Math.max(0, box.w - gutter) },
      anchor: align === 'left' ? 'start' : align === 'right' ? 'end' : 'middle',
      tx, knockout: false, placement, side,
    };
  }

  const outward = placement === 'outside' ? OUTSIDE_GAP : 0;
  // width the text may occupy — a little wider than the shape on n/s so short
  // shapes can still carry a readable caption, like an edge label does
  const wide = Math.max(rect.w * 1.35, 90);

  let box: Rect;
  switch (side) {
    case 'n':
      box = { x: rect.x + rect.w / 2 - wide / 2, y: rect.y - off - outward, w: wide, h: 0 };
      break;
    case 's':
      box = { x: rect.x + rect.w / 2 - wide / 2, y: rect.y + rect.h + off + outward, w: wide, h: 0 };
      break;
    case 'w':
      box = { x: rect.x - off - outward - SIDE_W, y: rect.y + rect.h / 2, w: SIDE_W, h: 0 };
      break;
    default: // 'e'
      box = { x: rect.x + rect.w + off + outward, y: rect.y + rect.h / 2, w: SIDE_W, h: 0 };
  }

  const anchor: LabelLayout['anchor'] =
    side === 'w' ? 'end' : side === 'e' ? 'start' : 'middle';
  const tx = side === 'w' ? box.x + box.w : side === 'e' ? box.x : box.x + box.w / 2;

  return { box, anchor, tx, knockout: placement === 'border', placement, side };
}

/**
 * Vertical baseline for the first line of a non-inside label, given the total
 * height of the text block. `border` centres the block on the outline;
 * `outside` pushes the whole block clear of it.
 */
export function labelBaseline(
  layout: LabelLayout, blockH: number, firstLineAscent: number,
): number {
  const { box, side, placement } = layout;
  if (side === 'e' || side === 'w') return box.y - blockH / 2 + firstLineAscent;
  if (placement === 'border') return box.y - blockH / 2 + firstLineAscent;
  return side === 'n' ? box.y - blockH + firstLineAscent : box.y + firstLineAscent;
}

/** Chip rectangle drawn behind a `border` label so the outline reads cleanly. */
export function knockoutRect(
  layout: LabelLayout, textW: number, blockH: number,
): Rect {
  const padX = 6, padY = 3;
  const { box, side, anchor } = layout;
  const w = textW + padX * 2;
  const h = blockH + padY * 2;
  let x: number;
  if (anchor === 'middle') x = box.x + box.w / 2 - w / 2;
  else if (anchor === 'end') x = box.x + box.w - w;
  else x = box.x;
  const y = (side === 'e' || side === 'w') ? box.y - h / 2 : box.y - h / 2;
  return { x, y, w, h };
}
