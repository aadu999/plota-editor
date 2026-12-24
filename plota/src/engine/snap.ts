/** Smart alignment guides + grid snapping, drawio/Figma style. */
import type { DNode, Guide, Vec, ID } from './types';

const TOL = 6;          // px in document space

export interface SnapResult { dx: number; dy: number; guides: Guide[] }

interface Cand { v: number; from: number; to: number; id: ID }

/**
 * Given the moving bounding box and the static nodes, return the delta that
 * snaps it to alignment with neighbours (edges + centres) and the guides to draw.
 */
export function snapMove(
  box: { x: number; y: number; w: number; h: number },
  others: DNode[],
  grid: number,
  useGrid: boolean,
): SnapResult {
  const guides: Guide[] = [];
  const mx = [
    { key: 'l', v: box.x },
    { key: 'c', v: box.x + box.w / 2 },
    { key: 'r', v: box.x + box.w },
  ];
  const my = [
    { key: 't', v: box.y },
    { key: 'm', v: box.y + box.h / 2 },
    { key: 'b', v: box.y + box.h },
  ];

  const tol = useGrid ? 4 : TOL;
  const nearOthers = others.filter((o) =>
    !o.hidden
    && Math.abs((o.x + o.w / 2) - (box.x + box.w / 2)) <= box.w + o.w + 640
    && Math.abs((o.y + o.h / 2) - (box.y + box.h / 2)) <= box.h + o.h + 640);

  const xc: Cand[] = [];
  const yc: Cand[] = [];
  for (const o of nearOthers) {
    xc.push({ v: o.x, from: o.y, to: o.y + o.h, id: o.id });
    xc.push({ v: o.x + o.w / 2, from: o.y, to: o.y + o.h, id: o.id });
    xc.push({ v: o.x + o.w, from: o.y, to: o.y + o.h, id: o.id });
    yc.push({ v: o.y, from: o.x, to: o.x + o.w, id: o.id });
    yc.push({ v: o.y + o.h / 2, from: o.x, to: o.x + o.w, id: o.id });
    yc.push({ v: o.y + o.h, from: o.x, to: o.x + o.w, id: o.id });
  }

  let dx = 0, dy = 0;
  let bestX = tol + 1, bestY = tol + 1;

  for (const m of mx) {
    for (const c of xc) {
      const d = c.v - m.v;
      if (Math.abs(d) < Math.abs(bestX)) { bestX = d; }
    }
  }
  for (const m of my) {
    for (const c of yc) {
      const d = c.v - m.v;
      if (Math.abs(d) < Math.abs(bestY)) { bestY = d; }
    }
  }

  if (Math.abs(bestX) <= tol) dx = bestX;
  else {
    const eqX = equalGapSnap(box, nearOthers, 'x', tol);
    if (eqX) { dx = eqX.delta; guides.push(...eqX.guides); }
    else if (useGrid && grid > 0) dx = Math.round(box.x / grid) * grid - box.x;
  }

  if (Math.abs(bestY) <= tol) dy = bestY;
  else {
    const eqY = equalGapSnap(box, nearOthers, 'y', tol);
    if (eqY) { dy = eqY.delta; guides.push(...eqY.guides); }
    else if (useGrid && grid > 0) dy = Math.round(box.y / grid) * grid - box.y;
  }

  // collect the guide lines that are actually satisfied after the delta
  const nb = { x: box.x + dx, y: box.y + dy, w: box.w, h: box.h };
  const nmx = [nb.x, nb.x + nb.w / 2, nb.x + nb.w];
  const nmy = [nb.y, nb.y + nb.h / 2, nb.y + nb.h];

  for (const c of xc) {
    if (nmx.some((v) => Math.abs(v - c.v) < 0.6)) {
      guides.push({
        axis: 'x', at: c.v,
        from: Math.min(c.from, nb.y) - 12,
        to: Math.max(c.to, nb.y + nb.h) + 12,
        kind: 'align',
      });
    }
  }
  for (const c of yc) {
    if (nmy.some((v) => Math.abs(v - c.v) < 0.6)) {
      guides.push({
        axis: 'y', at: c.v,
        from: Math.min(c.from, nb.x) - 12,
        to: Math.max(c.to, nb.x + nb.w) + 12,
        kind: 'align',
      });
    }
  }

  // de-duplicate
  const seen = new Set<string>();
  const uniq = guides.filter((g) => {
    const k = g.axis + ':' + Math.round(g.at);
    if (seen.has(k)) return false;
    seen.add(k); return true;
  });

  return { dx, dy, guides: uniq.slice(0, 6) };
}

/**
 * Equal-spacing snap (ArkDraw / Figma style):
 * 1) Centers `box` between two siblings on the same band (equal left & right / top & bottom gap).
 * 2) Matches the gap of an adjacent sibling pair when placed immediately before/after it.
 */
function equalGapSnap(
  box: { x: number; y: number; w: number; h: number },
  others: DNode[],
  axis: 'x' | 'y',
  tol: number,
): { delta: number; guides: Guide[] } | null {
  const pos = (r: { x: number; y: number }) => (axis === 'x' ? r.x : r.y);
  const size = (r: { w: number; h: number }) => (axis === 'x' ? r.w : r.h);
  const crossStart = (r: { x: number; y: number }) => (axis === 'x' ? r.y : r.x);
  const crossEnd = (r: { x: number; y: number; w: number; h: number }) =>
    (axis === 'x' ? r.y + r.h : r.x + r.w);

  const b0 = crossStart(box);
  const b1 = crossEnd(box);
  const band = others
    .filter((o) => !o.hidden && Math.min(b1, crossEnd(o)) > Math.max(b0, crossStart(o)))
    .sort((a, b) => pos(a) - pos(b));
  if (band.length < 2) return null;

  const bPos = pos(box);
  const bSz = size(box);
  const guideAxis: 'x' | 'y' = axis === 'x' ? 'y' : 'x';
  const midCross = (b0 + b1) / 2;

  // 1) Centered between two siblings L and R
  for (let i = 0; i < band.length - 1; i++) {
    const l = band[i];
    const r = band[i + 1];
    const lEnd = pos(l) + size(l);
    const rStart = pos(r);
    if (rStart - lEnd < bSz + 4) continue;
    const ideal = lEnd + (rStart - lEnd - bSz) / 2;
    const delta = ideal - bPos;
    if (Math.abs(delta) <= tol) {
      const gap = Math.round(ideal - lEnd);
      return {
        delta,
        guides: [
          { axis: guideAxis, at: midCross, from: lEnd, to: ideal, kind: 'spacing', label: String(gap) },
          { axis: guideAxis, at: midCross, from: ideal + bSz, to: rStart, kind: 'spacing', label: String(gap) },
        ],
      };
    }
  }

  // 2) Equal interval next to an adjacent pair (a, b)
  for (let i = 0; i < band.length - 1; i++) {
    const a = band[i];
    const b = band[i + 1];
    const gap = pos(b) - (pos(a) + size(a));
    if (gap <= 2) continue;
    const afterB = pos(b) + size(b) + gap;
    if (Math.abs(afterB - bPos) <= tol) {
      const g = Math.round(gap);
      return {
        delta: afterB - bPos,
        guides: [
          { axis: guideAxis, at: midCross, from: pos(a) + size(a), to: pos(b), kind: 'spacing', label: String(g) },
          { axis: guideAxis, at: midCross, from: pos(b) + size(b), to: afterB, kind: 'spacing', label: String(g) },
        ],
      };
    }
    const beforeA = pos(a) - gap - bSz;
    if (Math.abs(beforeA - bPos) <= tol) {
      const g = Math.round(gap);
      return {
        delta: beforeA - bPos,
        guides: [
          { axis: guideAxis, at: midCross, from: beforeA + bSz, to: pos(a), kind: 'spacing', label: String(g) },
          { axis: guideAxis, at: midCross, from: pos(a) + size(a), to: pos(b), kind: 'spacing', label: String(g) },
        ],
      };
    }
  }
  return null;
}

/** Equal-spacing detection — shows distance badges when gaps match. */
export function spacingGuides(box: { x: number; y: number; w: number; h: number }, others: DNode[]): Guide[] {
  const out: Guide[] = [];
  const sameRow = others
    .filter((o) => Math.abs((o.y + o.h / 2) - (box.y + box.h / 2)) < 24)
    .sort((a, b) => a.x - b.x);
  if (sameRow.length >= 2) {
    const gaps: number[] = [];
    for (let i = 1; i < sameRow.length; i++) gaps.push(sameRow[i].x - (sameRow[i - 1].x + sameRow[i - 1].w));
    const g0 = gaps[0];
    if (gaps.every((g) => Math.abs(g - g0) < 2)) {
      const last = sameRow[sameRow.length - 1];
      const want = last.x + last.w + g0;
      if (Math.abs(box.x - want) < 8) {
        out.push({ axis: 'y', at: box.y + box.h / 2, from: last.x + last.w, to: box.x,
                   kind: 'spacing', label: Math.round(g0) + '' });
      }
    }
  }
  return out;
}

export const snapPoint = (p: Vec, grid: number, on: boolean): Vec =>
  on && grid > 0 ? { x: Math.round(p.x / grid) * grid, y: Math.round(p.y / grid) * grid } : p;
