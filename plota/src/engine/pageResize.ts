import { BANNER_H } from '../branding/model.ts';
import type { ID, Rect } from './types.ts';

export interface PageResizeFit {
  nodes: Record<ID, Rect>;
  reflowed: boolean;
}

function rectsOverlap(a: Rect, b: Rect, pad = 12): boolean {
  return (
    a.x < b.x + b.w + pad &&
    a.x + a.w + pad > b.x &&
    a.y < b.y + b.h + pad &&
    a.y + a.h + pad > b.y
  );
}

/**
 * Re-organize and compact a document's nodes inside a resized page container
 * `[targetW, targetH]` without shrinking icons/shapes into tiny miniatures.
 *
 * 1. If all original nodes already fit within the safe margins, return them unchanged.
 * 2. Otherwise, compress whitespace gaps along X and Y independently while keeping
 *    readable node dimensions.
 * 3. If compressing gaps would cause node overlaps or overflow a narrow width,
 *    reflow/wrap the nodes into clean multi-row bands inside `[sidePad..targetW - sidePad]`.
 */
export function computePageResizeFit(
  origNodes: Record<ID, Rect>,
  banner: boolean,
  targetW: number,
  targetH: number,
): PageResizeFit | null {
  const entries = Object.entries(origNodes);
  if (!entries.length) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [, r] of entries) {
    if (r.x < minX) minX = r.x;
    if (r.y < minY) minY = r.y;
    if (r.x + r.w > maxX) maxX = r.x + r.w;
    if (r.y + r.h > maxY) maxY = r.y + r.h;
  }

  const sidePad = 28;
  const bottomPad = 28;
  const topPad = banner ? BANNER_H + 28 : 28;

  const fitsAlready =
    minX >= sidePad &&
    minY >= topPad &&
    maxX <= targetW - sidePad &&
    maxY <= targetH - bottomPad;

  if (fitsAlready) {
    return { nodes: origNodes, reflowed: false };
  }

  const availW = Math.max(120, targetW - sidePad * 2);
  const availH = Math.max(120, targetH - topPad - bottomPad);
  const contentW = Math.max(1, maxX - minX);
  const contentH = Math.max(1, maxY - minY);

  // Stage 1: Compact positions along X and Y independently, keeping node sizes readable
  const sx = Math.min(1, availW / contentW);
  const sy = Math.min(1, availH / contentH);
  // Only gently reduce node size when severely constrained, never below 0.85x
  const sizeScale = Math.max(0.85, Math.min(1, Math.min(sx, sy) * 1.15));

  const compacted: Record<ID, Rect> = {};
  for (const [id, r] of entries) {
    const nw = Math.round(r.w * sizeScale);
    const nh = Math.round(r.h * sizeScale);
    const nx = Math.round(sidePad + (r.x - minX) * sx);
    const ny = Math.round(topPad + (r.y - minY) * sy);
    compacted[id] = {
      x: Math.min(Math.max(sidePad, nx), Math.max(sidePad, targetW - sidePad - nw)),
      y: Math.min(Math.max(topPad, ny), Math.max(topPad, targetH - bottomPad - nh)),
      w: nw,
      h: nh,
    };
  }

  const compactList = Object.values(compacted);
  let hasOverlap = false;
  for (let i = 0; i < compactList.length && !hasOverlap; i++) {
    for (let j = i + 1; j < compactList.length; j++) {
      if (rectsOverlap(compactList[i], compactList[j], 10)) {
        hasOverlap = true;
        break;
      }
    }
  }

  if (!hasOverlap) {
    return { nodes: compacted, reflowed: false };
  }

  // Stage 2: Reflow/wrap nodes into readable rows inside [sidePad .. targetW - sidePad]
  const sorted = [...entries].sort(([, a], [, b]) => {
    const rowA = Math.round(a.y / 90);
    const rowB = Math.round(b.y / 90);
    return rowA !== rowB ? rowA - rowB : a.x - b.x;
  });

  const gapX = 28;
  const gapY = 34;
  const reflowed: Record<ID, Rect> = {};
  let cx = sidePad;
  let cy = topPad;
  let rowH = 0;

  for (const [id, r] of sorted) {
    const nw = Math.min(availW, Math.round(r.w * sizeScale));
    const nh = Math.round(r.h * sizeScale);
    if (cx > sidePad && cx + nw > targetW - sidePad) {
      cx = sidePad;
      cy += rowH + gapY;
      rowH = 0;
    }
    reflowed[id] = { x: Math.round(cx), y: Math.round(cy), w: nw, h: nh };
    cx += nw + gapX;
    if (nh > rowH) rowH = nh;
  }

  return { nodes: reflowed, reflowed: true };
}
