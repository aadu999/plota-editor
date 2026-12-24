/**
 * UML stencil set.
 *
 * `umlClass`, `umlInterface` and the ERD entities are *content driven*: their
 * compartment dividers follow the node's `body` lines, which are looked up
 * through `nodeContext`. When the node cannot be resolved (a foreign document
 * being previewed) they fall back to proportional dividers, so the shape is
 * never blank or broken.
 *
 * Convention for a class: `text` is the class name, `body` holds the members,
 * and a line consisting of `--` (or `—`) separates attributes from operations.
 */
import type { Rect } from '../engine/types.ts';
import type { ShapeDef } from '../engine/shapes.ts';
import {
  captionBelow, clamp, decorPath, decorText, ellipseIn, fitLabel, inset, linePath, n2,
  polyPath, rrPath, safeH, safeW,
} from './geom.ts';
import { nodeAt, nodeInks } from './nodeContext.ts';

const SEP = /^\s*(--+|—+|=+)\s*$/;

export interface Compartments {
  /** height of the name band, from the top of the node */
  nameH: number;
  /** y of the divider between attributes and operations, or null when absent */
  opsY: number | null;
  attributes: string[];
  operations: string[];
}

/** Split `body` into the two lower compartments and place the dividers. */
export function compartments(r: Rect, body: string | undefined, titleSize = 13): Compartments {
  const h = safeH(r);
  const nameH = clamp(h * 0.3, Math.min(16, h * 0.5), titleSize * 2.1);
  const lines = String(body ?? '').split(/\r?\n/);
  const at = lines.findIndex((l) => SEP.test(l));
  const attributes = (at >= 0 ? lines.slice(0, at) : lines).filter((l) => l.trim() !== '');
  const operations = at >= 0 ? lines.slice(at + 1).filter((l) => l.trim() !== '') : [];
  const rest = h - nameH;
  if (rest < 14) return { nameH, opsY: null, attributes, operations };
  if (!operations.length && at < 0) return { nameH, opsY: null, attributes, operations };
  const total = Math.max(1, attributes.length + operations.length);
  const frac = clamp(attributes.length / total, 0.25, 0.75);
  return { nameH, opsY: r.y + nameH + rest * frac, attributes, operations };
}

// ─────────────────────────────── members drawn by the stencil (VISUAL-1)
/**
 * A class whose body the shared label renderer is told not to paint
 * (`bodyColor: 'none'`, which the Mermaid class importer sets) is drawn like an
 * ERD entity: the stencil lays out the name band and one row per member
 * itself, so the dividers and the text cannot disagree. Before this, nothing
 * drew those members at all — every imported class showed empty compartments,
 * and the name band (30 % of a 56 px box) was shorter than the name, so the
 * divider struck through it.
 *
 * The importer sizes a class as `34 + rows × 18` (`io/mermaidTypes.ts`
 * `boxFor`), so the name band takes 28 px and each member an 18 px row.
 */
export const MEMBER_ROW = 18;
export const MEMBER_HEAD = 28;

export const membersByStencil = (n: { style?: { bodyColor?: string } } | undefined): boolean =>
  (n?.style?.bodyColor ?? '') === 'none';

export interface MemberRows {
  headH: number;
  rows: { text: string; baseline: number }[];
  /** y of the divider between attributes and operations, or null */
  opsY: number | null;
  size: number;
}

export function memberRows(r: Rect, body: string | undefined, bodySize = 11.5): MemberRows {
  const h = safeH(r);
  const lines = String(body ?? '').split(/\r?\n/);
  const at = lines.findIndex((l) => SEP.test(l));
  const attributes = (at >= 0 ? lines.slice(0, at) : lines).filter((l) => l.trim() !== '');
  const operations = at >= 0 ? lines.slice(at + 1).filter((l) => l.trim() !== '') : [];
  const all = [...attributes, ...operations];
  // never let the rows push past the box: the band shrinks first, then the rows
  const headH = Math.max(Math.min(16, h * 0.5), Math.min(MEMBER_HEAD, h - all.length * MEMBER_ROW - 2));
  const rowH = all.length ? Math.max(6, Math.min(MEMBER_ROW, (h - headH - 2) / all.length)) : MEMBER_ROW;
  const size = clamp(bodySize, 6, Math.max(6, rowH * 0.68));
  const top = r.y + headH + 1;
  const rows = all.map((text, i) => ({ text, baseline: top + rowH * i + rowH / 2 + size * 0.36 }));
  const opsY = attributes.length && operations.length ? top + rowH * attributes.length : null;
  return { headH, rows, opsY, size };
}

function memberDecor(r: Rect, top = 0): string {
  const node = nodeAt(r);
  const { base, full } = nodeInks(node);
  const box = top ? { x: r.x, y: r.y + top, w: r.w, h: Math.max(1, safeH(r) - top) } : r;
  const g = memberRows(box, node?.body, full.bodySize ?? 11.5);
  const right = r.x + safeW(r);
  let d = linePath(r.x, box.y + g.headH, right, box.y + g.headH);
  if (g.opsY !== null) d += ' ' + linePath(r.x, g.opsY, right, g.opsY);
  let out = decorPath(d, { width: 1 });
  // the member text in the body ink the theme gives this kind (the node's own
  // `bodyColor` is the 'none' that hands the rows to us), the name ink if not
  const ink = base.bodyColor && base.bodyColor !== 'none' ? base.bodyColor : (full.color ?? '#33465A');
  const p = clamp(safeW(r) * 0.05, 4, 12);
  for (const row of g.rows) {
    out += decorText(r.x + p, row.baseline, fitLabel(row.text, safeW(r) - 2 * p, g.size),
      { size: g.size, fill: ink, weight: 400 });
  }
  return out;
}

/** The name band of a stencil-drawn class: the title centred in it. */
function memberHeadInset(r: Rect, top = 0): Rect {
  const node = nodeAt(r);
  const fs = nodeInks(node).full.fontSize ?? 13;
  const box = top ? { x: r.x, y: r.y + top, w: r.w, h: Math.max(1, safeH(r) - top) } : r;
  const headH = memberRows(box, node?.body).headH;
  const p = clamp(safeW(r) * 0.05, 4, 12);
  const y = box.y + Math.max(1, headH / 2 - fs * 0.64);
  return { x: r.x + p, y, w: Math.max(1, safeW(r) - 2 * p), h: Math.max(1, headH - (y - box.y) - 1) };
}

const IFACE_TOP = 12;

const classDecor = (r: Rect): string => {
  const node = nodeAt(r);
  if (membersByStencil(node)) return memberDecor(r);
  const c = compartments(r, node?.body, node?.style?.fontSize ?? 13);
  let d = linePath(r.x, r.y + c.nameH, r.x + safeW(r), r.y + c.nameH);
  if (c.opsY !== null) d += ' ' + linePath(r.x, c.opsY, r.x + safeW(r), c.opsY);
  return decorPath(d, { width: 1.1 });
};

export const UML_SHAPES: Record<string, ShapeDef> = {
  umlClass: {
    label: 'Class', group: 'uml', size: [220, 140],
    path: (r) => rrPath(r, 2),
    decor: classDecor,
    inset: (r) => {
      if (membersByStencil(nodeAt(r))) return memberHeadInset(r);
      const p = clamp(safeW(r) * 0.05, 4, 12);
      return { x: r.x + p, y: r.y + clamp(safeH(r) * 0.04, 2, 7), w: Math.max(1, safeW(r) - 2 * p), h: Math.max(1, safeH(r) - clamp(safeH(r) * 0.08, 4, 12)) };
    },
  },
  umlInterface: {
    label: 'Interface', group: 'uml', size: [220, 120],
    path: (r) => rrPath(r, 2),
    decor: (r) => {
      const node = nodeAt(r);
      if (membersByStencil(node)) {
        // the stereotype in a 12 px band of its own, above the name band
        const ink = nodeInks(node).full.color ?? '#0B1F3A';
        return decorText(r.x + safeW(r) / 2, r.y + 10.5, '«interface»', { size: 8.5, anchor: 'middle', italic: true, fill: ink }) +
          memberDecor(r, IFACE_TOP);
      }
      const size = clamp(safeH(r) * 0.1, 7, 11);
      const ink = node?.style?.color ?? '#0B1F3A';
      return decorText(r.x + safeW(r) / 2, r.y + size * 1.5, '«interface»', { size, anchor: 'middle', italic: true, fill: ink }) +
        classDecor(r);
    },
    inset: (r) => {
      if (membersByStencil(nodeAt(r))) return memberHeadInset(r, IFACE_TOP);
      const p = clamp(safeW(r) * 0.05, 4, 12);
      const top = clamp(safeH(r) * 0.16, 10, 22);
      return { x: r.x + p, y: r.y + top, w: Math.max(1, safeW(r) - 2 * p), h: Math.max(1, safeH(r) - top - 6) };
    },
  },
  umlPackage: {
    label: 'Package', group: 'uml', size: [260, 160],
    path: (r) => {
      const w = safeW(r), h = safeH(r);
      const tw = clamp(w * 0.38, 28, 150), th = clamp(h * 0.16, 10, 26);
      return polyPath([
        [r.x, r.y], [r.x + tw, r.y], [r.x + tw, r.y + th], [r.x + w, r.y + th],
        [r.x + w, r.y + h], [r.x, r.y + h],
      ]);
    },
    decor: (r) => {
      const th = clamp(safeH(r) * 0.16, 10, 26);
      const tw = clamp(safeW(r) * 0.38, 28, 150);
      return decorPath(linePath(r.x, r.y + th, r.x + tw, r.y + th), { width: 1 });
    },
    inset: (r) => {
      const th = clamp(safeH(r) * 0.16, 10, 26);
      const p = clamp(safeW(r) * 0.05, 4, 14);
      return { x: r.x + p, y: r.y + th + 4, w: Math.max(1, safeW(r) - 2 * p), h: Math.max(1, safeH(r) - th - 10) };
    },
  },
  umlComponent: {
    label: 'Component', group: 'uml', size: [210, 110],
    path: (r) => rrPath(r, 2),
    decor: (r) => {
      const w = safeW(r), h = safeH(r);
      const iw = clamp(w * 0.14, 12, 26), ih = clamp(h * 0.22, 9, 20);
      const ix = r.x + w - iw - clamp(w * 0.04, 3, 10), iy = r.y + clamp(h * 0.08, 3, 10);
      const sw = iw * 0.4, sh = ih * 0.22;
      const stub = (y: number) =>
        `<rect x="${n2(ix - sw / 2)}" y="${n2(y)}" width="${n2(sw)}" height="${n2(sh)}" fill="currentColor" opacity="0.9" stroke="none"/>`;
      return decorPath(polyPath([[ix, iy], [ix + iw, iy], [ix + iw, iy + ih], [ix, iy + ih]]), { width: 1 }) +
        stub(iy + ih * 0.22) + stub(iy + ih * 0.6);
    },
    inset: (r) => {
      const iw = clamp(safeW(r) * 0.14, 12, 26);
      const p = clamp(safeW(r) * 0.05, 4, 12);
      return { x: r.x + p, y: r.y + clamp(safeH(r) * 0.1, 4, 12), w: Math.max(1, safeW(r) - p - iw - 10), h: Math.max(1, safeH(r) - clamp(safeH(r) * 0.2, 8, 24)) };
    },
  },
  umlActor: {
    label: 'Actor', group: 'uml', size: [70, 110],
    path: (r) => {
      const w = safeW(r), h = safeH(r), cx = r.x + w / 2;
      const hr = Math.min(w * 0.28, h * 0.16);
      const headY = r.y + hr;
      const neck = r.y + hr * 2;
      const hip = r.y + h * 0.62;
      return `M${n2(cx - hr)},${n2(headY)} A${n2(hr)},${n2(hr)} 0 1 1 ${n2(cx + hr)},${n2(headY)} ` +
        `A${n2(hr)},${n2(hr)} 0 1 1 ${n2(cx - hr)},${n2(headY)} ` +
        `M${n2(cx)},${n2(neck)} L${n2(cx)},${n2(hip)} ` +
        `M${n2(r.x + w * 0.12)},${n2(r.y + h * 0.4)} L${n2(r.x + w * 0.88)},${n2(r.y + h * 0.4)} ` +
        `M${n2(cx)},${n2(hip)} L${n2(r.x + w * 0.14)},${n2(r.y + h)} ` +
        `M${n2(cx)},${n2(hip)} L${n2(r.x + w * 0.86)},${n2(r.y + h)}`;
    },
    inset: captionBelow,
  },
  umlUseCase: {
    label: 'Use case', group: 'uml', size: [190, 90],
    path: ellipseIn,
    inset: (r) => inset(r, safeW(r) * 0.17, safeH(r) * 0.22),
  },
  umlNote: {
    label: 'Note (anchored)', group: 'uml', size: [200, 96],
    path: (r) => {
      const w = safeW(r), h = safeH(r), f = clamp(Math.min(w, h) * 0.2, 6, 20);
      return polyPath([[r.x, r.y], [r.x + w - f, r.y], [r.x + w, r.y + f], [r.x + w, r.y + h], [r.x, r.y + h]]);
    },
    decor: (r) => {
      const w = safeW(r), h = safeH(r), f = clamp(Math.min(w, h) * 0.2, 6, 20);
      const anchor = clamp(w * 0.1, 6, 18);
      return decorPath(polyPath([[r.x + w - f, r.y], [r.x + w - f, r.y + f], [r.x + w, r.y + f]], false), { width: 1 }) +
        // the dashed anchor stub that ties a note to the element it annotates
        decorPath(linePath(r.x, r.y + h / 2, r.x - anchor, r.y + h / 2), { width: 1, dash: '3 3' }) +
        `<circle cx="${n2(r.x - anchor)}" cy="${n2(r.y + h / 2)}" r="${n2(clamp(w * 0.012, 1.4, 2.6))}" fill="currentColor" stroke="none"/>`;
    },
    inset: (r) => {
      const f = clamp(Math.min(safeW(r), safeH(r)) * 0.2, 6, 20);
      return { x: r.x + 8, y: r.y + 6, w: Math.max(1, safeW(r) - 16), h: Math.max(1, safeH(r) - f - 8) };
    },
  },
};
