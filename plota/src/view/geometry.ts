/**
 * Pure view geometry: document bounds, minimap fitting, world↔minimap mapping
 * and viewport maths. No React, no store — everything here is testable in
 * isolation and is what `tests/view.test.mjs` exercises.
 */
import type { Doc, Vec, Viewport } from '../engine/types';

export interface Box { x: number; y: number; w: number; h: number }

/** Scale + offset that maps document coordinates into a minimap panel. */
export interface MiniFit {
  scale: number;
  /** panel-space position of document origin */
  ox: number;
  oy: number;
  /** panel size the fit was computed for */
  pw: number;
  ph: number;
}

export const EMPTY_BOX: Box = { x: 0, y: 0, w: 0, h: 0 };

/**
 * The on-screen size of the canvas element, falling back to the window, and
 * to a reasonable desktop size when run outside a browser (module-level
 * store setup, Node tests) where neither exists.
 */
export function canvasBox(): { w: number; h: number } {
  if (typeof document === 'undefined') return { w: 1200, h: 800 };
  const el = document.querySelector('.dg-canvas');
  const r = el?.getBoundingClientRect();
  if (r && r.width > 0 && r.height > 0) return { w: r.width, h: r.height };
  if (typeof window === 'undefined') return { w: 1200, h: 800 };
  return { w: window.innerWidth, h: window.innerHeight };
}

export function unionBox(a: Box, b: Box): Box {
  if (a.w <= 0 && a.h <= 0) return b;
  if (b.w <= 0 && b.h <= 0) return a;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  const x1 = Math.max(a.x + a.w, b.x + b.w);
  const y1 = Math.max(a.y + a.h, b.y + b.h);
  return { x, y, w: x1 - x, h: y1 - y };
}

export function padBox(b: Box, pad: number): Box {
  return { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 };
}

/**
 * Bounding box of everything worth showing: the page plus any node that spills
 * outside it. Hidden nodes are ignored.
 */
export function contentBounds(doc: Pick<Doc, 'nodes' | 'width' | 'height'>): Box {
  let box: Box = { x: 0, y: 0, w: Math.max(1, doc.width), h: Math.max(1, doc.height) };
  for (const n of Object.values(doc.nodes)) {
    if (n.hidden) continue;
    box = unionBox(box, { x: n.x, y: n.y, w: n.w, h: n.h });
  }
  return box;
}

/** Bounding box of just the given nodes (used by "fit selection"). */
export function nodesBounds(nodes: { x: number; y: number; w: number; h: number }[]): Box {
  if (!nodes.length) return EMPTY_BOX;
  let box: Box = { x: nodes[0].x, y: nodes[0].y, w: nodes[0].w, h: nodes[0].h };
  for (const n of nodes.slice(1)) box = unionBox(box, { x: n.x, y: n.y, w: n.w, h: n.h });
  return box;
}

/** Uniform, centred fit of `content` inside a `pw × ph` panel. */
export function fitToPanel(content: Box, pw: number, ph: number, pad = 6): MiniFit {
  const iw = Math.max(1, pw - pad * 2);
  const ih = Math.max(1, ph - pad * 2);
  const cw = Math.max(1, content.w);
  const ch = Math.max(1, content.h);
  const scale = Math.min(iw / cw, ih / ch);
  return {
    scale,
    ox: pad + (iw - cw * scale) / 2 - content.x * scale,
    oy: pad + (ih - ch * scale) / 2 - content.y * scale,
    pw, ph,
  };
}

export const worldToMini = (p: Vec, f: MiniFit): Vec =>
  ({ x: f.ox + p.x * f.scale, y: f.oy + p.y * f.scale });

export const miniToWorld = (p: Vec, f: MiniFit): Vec =>
  ({ x: (p.x - f.ox) / f.scale, y: (p.y - f.oy) / f.scale });

/** Map a document-space box into panel space. */
export function boxToMini(b: Box, f: MiniFit): Box {
  const p = worldToMini({ x: b.x, y: b.y }, f);
  return { x: p.x, y: p.y, w: b.w * f.scale, h: b.h * f.scale };
}

/** What part of the document the canvas viewport currently shows. */
export function viewportBox(view: Viewport, cw: number, ch: number): Box {
  const z = view.zoom || 1;
  return { x: -view.x / z, y: -view.y / z, w: cw / z, h: ch / z };
}

/** The viewport offset that puts document point `at` in the canvas centre. */
export function centreView(at: Vec, view: Viewport, cw: number, ch: number): Vec {
  const z = view.zoom || 1;
  return { x: cw / 2 - at.x * z, y: ch / 2 - at.y * z };
}

/** Screen point (relative to the canvas box) → document point. */
export const screenToDoc = (p: Vec, view: Viewport): Vec =>
  ({ x: (p.x - view.x) / (view.zoom || 1), y: (p.y - view.y) / (view.zoom || 1) });

/** Document point → screen point relative to the canvas box. */
export const docToScreen = (p: Vec, view: Viewport): Vec =>
  ({ x: p.x * (view.zoom || 1) + view.x, y: p.y * (view.zoom || 1) + view.y });

export const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));
