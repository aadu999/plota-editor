/**
 * BPMN 2.0 stencil set.
 *
 * Every outline is proportional to the node rectangle, so the same definition
 * reads correctly in a 46×30 palette thumbnail, at 80×48 and at 600×400.
 * Ring conventions follow the spec: a start event is a thin single circle, an
 * intermediate event a double circle, an end event a thick single circle.
 */
import type { Rect } from '../engine/types.ts';
import type { ShapeDef } from '../engine/shapes.ts';
import {
  captionBelow, circlePath, clamp, cylinderLid, cylinderPath, decorPath, diamondIn,
  inset, linePath, n2, polyPath, rrPath, safeH, safeW,
} from './geom.ts';

/** radius of the biggest circle that fits, scaled by k */
const rad = (r: Rect, k = 1): number => (Math.min(safeW(r), safeH(r)) / 2) * k;
const cx = (r: Rect): number => r.x + safeW(r) / 2;
const cy = (r: Rect): number => r.y + safeH(r) / 2;

/** events keep their label clear of the ring, BPMN-style */
const eventInset = (r: Rect): Rect => captionBelow(r);

export const BPMN_SHAPES: Record<string, ShapeDef> = {
  bpmnStart: {
    label: 'Start event', group: 'flow', size: [64, 64], square: true,
    path: (r) => circlePath(cx(r), cy(r), rad(r, 0.94)),
    inset: eventInset,
  },
  bpmnIntermediate: {
    label: 'Intermediate event', group: 'flow', size: [64, 64], square: true,
    path: (r) => circlePath(cx(r), cy(r), rad(r, 0.94)),
    decor: (r) => decorPath(circlePath(cx(r), cy(r), rad(r, 0.76))),
    inset: eventInset,
  },
  bpmnEnd: {
    label: 'End event', group: 'flow', size: [64, 64], square: true,
    path: (r) => circlePath(cx(r), cy(r), rad(r, 0.94)),
    // the spec's "thick ring" — a second circle just inside the outline reads
    // as a heavy border at every zoom, without touching stroke-width styling
    decor: (r) => decorPath(circlePath(cx(r), cy(r), rad(r, 0.83)), { width: clamp(rad(r) * 0.14, 1.2, 5) }),
    inset: eventInset,
  },
  bpmnTask: {
    label: 'Task', group: 'flow', size: [170, 90],
    path: (r) => rrPath(r, clamp(Math.min(safeW(r), safeH(r)) * 0.12, 3, 12)),
    inset: (r) => inset(r, clamp(safeW(r) * 0.08, 6, 16), clamp(safeH(r) * 0.12, 5, 14)),
  },
  bpmnSubprocess: {
    label: 'Sub-process', group: 'flow', size: [180, 100],
    path: (r) => rrPath(r, clamp(Math.min(safeW(r), safeH(r)) * 0.12, 3, 12)),
    decor: (r) => {
      const s = clamp(Math.min(safeW(r), safeH(r)) * 0.16, 7, 16);
      const bx = cx(r) - s / 2, by = r.y + safeH(r) - s - clamp(safeH(r) * 0.06, 2, 8);
      return decorPath(
        polyPath([[bx, by], [bx + s, by], [bx + s, by + s], [bx, by + s]]) + ' ' +
        linePath(bx + s / 2, by + s * 0.22, bx + s / 2, by + s * 0.78) + ' ' +
        linePath(bx + s * 0.22, by + s / 2, bx + s * 0.78, by + s / 2),
        { width: 1.2 },
      );
    },
    inset: (r) => {
      const p = clamp(safeW(r) * 0.08, 6, 16);
      const bottom = clamp(Math.min(safeW(r), safeH(r)) * 0.16, 7, 16) + clamp(safeH(r) * 0.12, 5, 14);
      return { x: r.x + p, y: r.y + clamp(safeH(r) * 0.1, 4, 12), w: Math.max(1, safeW(r) - 2 * p), h: Math.max(1, safeH(r) - bottom - clamp(safeH(r) * 0.1, 4, 12)) };
    },
  },
  bpmnGatewayExclusive: {
    label: 'Exclusive gateway (×)', group: 'flow', size: [76, 76], square: true,
    path: diamondIn,
    decor: (r) => {
      const k = rad(r, 0.4);
      return decorPath(
        linePath(cx(r) - k, cy(r) - k, cx(r) + k, cy(r) + k) + ' ' +
        linePath(cx(r) + k, cy(r) - k, cx(r) - k, cy(r) + k),
        { width: clamp(k * 0.28, 1.2, 4) },
      );
    },
    inset: captionBelow,
  },
  bpmnGatewayParallel: {
    label: 'Parallel gateway (+)', group: 'flow', size: [76, 76], square: true,
    path: diamondIn,
    decor: (r) => {
      const k = rad(r, 0.46);
      return decorPath(
        linePath(cx(r), cy(r) - k, cx(r), cy(r) + k) + ' ' +
        linePath(cx(r) - k, cy(r), cx(r) + k, cy(r)),
        { width: clamp(k * 0.26, 1.2, 4) },
      );
    },
    inset: captionBelow,
  },
  bpmnGatewayInclusive: {
    label: 'Inclusive gateway (○)', group: 'flow', size: [76, 76], square: true,
    path: diamondIn,
    decor: (r) => decorPath(circlePath(cx(r), cy(r), rad(r, 0.42)), { width: clamp(rad(r) * 0.11, 1.2, 4) }),
    inset: captionBelow,
  },
  bpmnGatewayEvent: {
    label: 'Event-based gateway', group: 'flow', size: [76, 76], square: true,
    path: diamondIn,
    decor: (r) => {
      const k = rad(r, 0.46);
      const pts: Array<[number, number]> = [];
      for (let i = 0; i < 5; i++) {
        const a = -Math.PI / 2 + (i * 2 * Math.PI) / 5;
        pts.push([cx(r) + Math.cos(a) * k * 0.62, cy(r) + Math.sin(a) * k * 0.62]);
      }
      return decorPath(circlePath(cx(r), cy(r), k)) +
             decorPath(circlePath(cx(r), cy(r), k * 0.82)) +
             decorPath(polyPath(pts), { width: 1.1 });
    },
    inset: captionBelow,
  },
  bpmnDataObject: {
    label: 'Data object', group: 'flow', size: [76, 96],
    path: (r) => {
      const w = safeW(r), h = safeH(r), f = clamp(Math.min(w, h) * 0.24, 5, 22);
      return polyPath([
        [r.x, r.y], [r.x + w - f, r.y], [r.x + w, r.y + f],
        [r.x + w, r.y + h], [r.x, r.y + h],
      ]);
    },
    decor: (r) => {
      const w = safeW(r), h = safeH(r), f = clamp(Math.min(w, h) * 0.24, 5, 22);
      return decorPath(polyPath([[r.x + w - f, r.y], [r.x + w - f, r.y + f], [r.x + w, r.y + f]], false), { width: 1.1 });
    },
    inset: (r) => {
      const f = clamp(Math.min(safeW(r), safeH(r)) * 0.24, 5, 22);
      return { x: r.x + 4, y: r.y + f + 3, w: Math.max(1, safeW(r) - 8), h: Math.max(1, safeH(r) - f - 8) };
    },
  },
  bpmnDataStore: {
    label: 'Data store', group: 'flow', size: [96, 80],
    path: (r) => cylinderPath(r, 0.18),
    decor: (r) => {
      const h = safeH(r), ry = clamp(h * 0.18, 3, h / 2.2);
      const w = safeW(r);
      return decorPath(cylinderLid(r, 0.18), { width: 1.2 }) +
        decorPath(
          `M${n2(r.x)},${n2(r.y + ry * 2.1)} A${n2(w / 2)},${n2(ry)} 0 0 0 ${n2(r.x + w)},${n2(r.y + ry * 2.1)}`,
          { width: 1, opacity: 0.6 },
        );
    },
    inset: (r) => inset(r, clamp(safeW(r) * 0.1, 4, 14), clamp(safeH(r) * 0.3, 8, 28)),
  },
  bpmnPool: {
    label: 'Pool', group: 'arch', size: [880, 240],
    path: (r) => rrPath(r, 3),
    decor: (r) => {
      const band = clamp(safeW(r) * 0.06, 18, 46);
      return decorPath(linePath(r.x + band, r.y, r.x + band, r.y + safeH(r)), { width: 1.2 });
    },
    inset: (r) => {
      // the label lives in the vertical header band, so reserve exactly that
      const band = clamp(safeW(r) * 0.06, 18, 46);
      return { x: r.x + 2, y: r.y + safeH(r) / 2 - 12, w: Math.max(1, band - 4), h: 24 };
    },
  },
  bpmnLane: {
    label: 'Lane', group: 'arch', size: [860, 120],
    path: (r) => rrPath(r, 2),
    decor: (r) => {
      const band = clamp(safeW(r) * 0.05, 16, 40);
      return decorPath(linePath(r.x + band, r.y, r.x + band, r.y + safeH(r)), { width: 1 });
    },
    inset: (r) => {
      const band = clamp(safeW(r) * 0.05, 16, 40);
      return { x: r.x + 2, y: r.y + safeH(r) / 2 - 11, w: Math.max(1, band - 4), h: 22 };
    },
  },
  bpmnAnnotation: {
    label: 'Text annotation', group: 'annotate', size: [200, 80],
    // the open left bracket only — BPMN annotations have no closed outline
    path: (r) => {
      const w = safeW(r), h = safeH(r), t = clamp(w * 0.09, 5, 18);
      return polyPath([[r.x + t, r.y], [r.x, r.y], [r.x, r.y + h], [r.x + t, r.y + h]], false);
    },
    inset: (r) => {
      const t = clamp(safeW(r) * 0.09, 5, 18);
      return { x: r.x + t + 5, y: r.y + 5, w: Math.max(1, safeW(r) - t - 10), h: Math.max(1, safeH(r) - 10) };
    },
  },
};
