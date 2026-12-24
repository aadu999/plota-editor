/**
 * A dependency-free SVG path parser + flattener.
 *
 * `getPointAtLength` would be the obvious way to sample a shape's outline, but
 * it only exists in a DOM. The engine has to stay importable under
 * `node --test` (and under the exporter, which runs headless), so the outline
 * sampler in `anchors.ts` is built on this instead: pure arithmetic, no DOM,
 * fully testable.
 *
 * Supports the whole path grammar the shape registry actually emits —
 * M/m L/l H/h V/v C/c S/s Q/q T/t A/a Z/z — and flattens curves adaptively so
 * a big shape gets more samples than a small one.
 */
import type { Vec } from './types';

export interface SubPath {
  points: Vec[];
  closed: boolean;
}

const NUM_RE = /[+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?/g;

interface Cmd { op: string; args: number[] }

/** Split a `d` attribute into commands with their numeric arguments. */
export function parsePath(d: string): Cmd[] {
  const out: Cmd[] = [];
  if (!d) return out;
  // one pass: every letter starts a command, everything between is numbers
  const re = /([MmLlHhVvCcSsQqTtAaZz])([^MmLlHhVvCcSsQqTtAaZz]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(d))) {
    const op = m[1];
    const raw = m[2];
    const args: number[] = [];
    if (op === 'A' || op === 'a') {
      // flags in an arc may be written unseparated ("0 0 1 100,0"), and a flag
      // is always a single character, so parse arcs field by field.
      let i = 0;
      const nums = raw.match(NUM_RE) ?? [];
      // the regex above already splits "1 0 1" correctly for our own output;
      // guard the pathological "011" form by re-splitting when the count is off
      if (nums.length % 7 === 0) {
        for (const n of nums) args.push(parseFloat(n));
      } else {
        const fields = splitArcs(raw);
        for (const n of fields) args.push(n);
      }
      void i;
    } else {
      const nums = raw.match(NUM_RE);
      if (nums) for (const n of nums) args.push(parseFloat(n));
    }
    out.push({ op, args });
  }
  return out;
}

/** Field-by-field arc argument reader, tolerant of unseparated flags. */
function splitArcs(raw: string): number[] {
  const out: number[] = [];
  let i = 0;
  const skip = () => { while (i < raw.length && /[\s,]/.test(raw[i])) i++; };
  const num = () => {
    skip();
    const m = /^[+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?/.exec(raw.slice(i));
    if (!m) return NaN;
    i += m[0].length;
    return parseFloat(m[0]);
  };
  const flag = () => {
    skip();
    const c = raw[i];
    if (c === '0' || c === '1') { i++; return c === '1' ? 1 : 0; }
    return num() ? 1 : 0;
  };
  for (;;) {
    skip();
    if (i >= raw.length) break;
    const rx = num(), ry = num(), rot = num();
    const laf = flag(), sf = flag();
    const x = num(), y = num();
    if ([rx, ry, rot, x, y].some((v) => Number.isNaN(v))) break;
    out.push(rx, ry, rot, laf, sf, x, y);
  }
  return out;
}

// ───────────────────────────────────────────── curve flattening

/** Number of straight segments to split a curve of this size into. */
const segsFor = (size: number, tol: number): number =>
  Math.max(3, Math.min(64, Math.ceil(Math.sqrt(Math.max(size, 1) / Math.max(tol, 0.01)) * 1.6)));

function cubic(out: Vec[], p0: Vec, p1: Vec, p2: Vec, p3: Vec, tol: number): void {
  const size = Math.hypot(p3.x - p0.x, p3.y - p0.y)
    + Math.hypot(p1.x - p0.x, p1.y - p0.y) + Math.hypot(p2.x - p3.x, p2.y - p3.y);
  const n = segsFor(size, tol);
  for (let i = 1; i <= n; i++) {
    const t = i / n, u = 1 - t;
    out.push({
      x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
      y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y,
    });
  }
}

function quad(out: Vec[], p0: Vec, p1: Vec, p2: Vec, tol: number): void {
  const size = Math.hypot(p2.x - p0.x, p2.y - p0.y) + Math.hypot(p1.x - p0.x, p1.y - p0.y);
  const n = segsFor(size, tol);
  for (let i = 1; i <= n; i++) {
    const t = i / n, u = 1 - t;
    out.push({
      x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
      y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y,
    });
  }
}

/** Endpoint-parameterised elliptical arc → polyline (SVG F.6.5). */
function arc(
  out: Vec[], p0: Vec, rx: number, ry: number, rotDeg: number,
  largeArc: number, sweep: number, p1: Vec, tol: number,
): void {
  if (p0.x === p1.x && p0.y === p1.y) return;
  rx = Math.abs(rx); ry = Math.abs(ry);
  if (!rx || !ry) { out.push(p1); return; }
  const phi = (rotDeg * Math.PI) / 180;
  const cosP = Math.cos(phi), sinP = Math.sin(phi);
  const dx2 = (p0.x - p1.x) / 2, dy2 = (p0.y - p1.y) / 2;
  const x1 = cosP * dx2 + sinP * dy2;
  const y1 = -sinP * dx2 + cosP * dy2;
  const l = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (l > 1) { const s = Math.sqrt(l); rx *= s; ry *= s; }
  const sign = largeArc === sweep ? -1 : 1;
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  const co = sign * Math.sqrt(Math.max(0, num / (den || 1)));
  const cx1 = (co * rx * y1) / ry;
  const cy1 = (-co * ry * x1) / rx;
  const cx = cosP * cx1 - sinP * cy1 + (p0.x + p1.x) / 2;
  const cy = sinP * cx1 + cosP * cy1 + (p0.y + p1.y) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => {
    const dot = ux * vx + uy * vy;
    const len = Math.hypot(ux, uy) * Math.hypot(vx, vy) || 1;
    let a = Math.acos(Math.max(-1, Math.min(1, dot / len)));
    if (ux * vy - uy * vx < 0) a = -a;
    return a;
  };
  const th0 = ang(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
  let dth = ang((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
  if (!sweep && dth > 0) dth -= 2 * Math.PI;
  if (sweep && dth < 0) dth += 2 * Math.PI;
  const n = segsFor(Math.abs(dth) * Math.max(rx, ry), tol);
  for (let i = 1; i <= n; i++) {
    const th = th0 + (dth * i) / n;
    const ex = Math.cos(th) * rx, ey = Math.sin(th) * ry;
    out.push({ x: cosP * ex - sinP * ey + cx, y: sinP * ex + cosP * ey + cy });
  }
}

/**
 * Flatten a path into one polyline per subpath.
 * `tol` is the maximum chord error in px; 0.2 is well under the 0.75 px
 * accuracy the anchor layer promises.
 */
export function flattenPath(d: string, tol = 0.2): SubPath[] {
  const subs: SubPath[] = [];
  let cur: Vec[] = [];
  let start: Vec = { x: 0, y: 0 };
  let p: Vec = { x: 0, y: 0 };
  let prevCtrl: Vec | null = null;
  let prevOp = '';

  const flush = (closed: boolean) => {
    if (cur.length > 1) subs.push({ points: cur, closed });
    cur = [];
  };

  for (const { op, args } of parsePath(d)) {
    const rel = op >= 'a';
    const U = op.toUpperCase();
    const rx = rel ? p.x : 0, ry = rel ? p.y : 0;

    if (U === 'Z') {
      if (cur.length > 1) { cur.push({ ...start }); flush(true); }
      else cur = [];
      p = { ...start };
      prevCtrl = null; prevOp = U;
      continue;
    }

    const step = U === 'M' || U === 'L' || U === 'T' ? 2
      : U === 'H' || U === 'V' ? 1
      : U === 'C' ? 6 : U === 'S' || U === 'Q' ? 4 : 7;

    for (let i = 0; i + step <= args.length; i += step) {
      const a = args.slice(i, i + step);
      const bx = rel ? p.x : 0, by = rel ? p.y : 0;
      void rx; void ry;
      switch (U) {
        case 'M': {
          const to = { x: bx + a[0], y: by + a[1] };
          if (i === 0) { flush(false); start = to; cur = [to]; }
          else cur.push(to);
          p = to; prevCtrl = null;
          break;
        }
        case 'L': {
          const to = { x: bx + a[0], y: by + a[1] };
          cur.push(to); p = to; prevCtrl = null;
          break;
        }
        case 'H': { const to = { x: bx + a[0], y: p.y }; cur.push(to); p = to; prevCtrl = null; break; }
        case 'V': { const to = { x: p.x, y: by + a[0] }; cur.push(to); p = to; prevCtrl = null; break; }
        case 'C': {
          const c1 = { x: bx + a[0], y: by + a[1] };
          const c2 = { x: bx + a[2], y: by + a[3] };
          const to = { x: bx + a[4], y: by + a[5] };
          cubic(cur, p, c1, c2, to, tol);
          prevCtrl = c2; p = to;
          break;
        }
        case 'S': {
          const refl = prevOp === 'C' || prevOp === 'S';
          const c1: Vec = refl && prevCtrl ? { x: 2 * p.x - prevCtrl.x, y: 2 * p.y - prevCtrl.y } : { ...p };
          const c2 = { x: bx + a[0], y: by + a[1] };
          const to = { x: bx + a[2], y: by + a[3] };
          cubic(cur, p, c1, c2, to, tol);
          prevCtrl = c2; p = to;
          break;
        }
        case 'Q': {
          const c1 = { x: bx + a[0], y: by + a[1] };
          const to = { x: bx + a[2], y: by + a[3] };
          quad(cur, p, c1, to, tol);
          prevCtrl = c1; p = to;
          break;
        }
        case 'T': {
          const refl = prevOp === 'Q' || prevOp === 'T';
          const c1: Vec = refl && prevCtrl ? { x: 2 * p.x - prevCtrl.x, y: 2 * p.y - prevCtrl.y } : { ...p };
          const to = { x: bx + a[0], y: by + a[1] };
          quad(cur, p, c1, to, tol);
          prevCtrl = c1; p = to;
          break;
        }
        case 'A': {
          const to = { x: bx + a[5], y: by + a[6] };
          arc(cur, p, a[0], a[1], a[2], a[3] ? 1 : 0, a[4] ? 1 : 0, to, tol);
          prevCtrl = null; p = to;
          break;
        }
        default: break;
      }
      if (U === 'M') prevOp = 'L'; else prevOp = U;
    }
    if (U !== 'M') prevOp = U;
  }
  flush(false);
  return subs;
}
