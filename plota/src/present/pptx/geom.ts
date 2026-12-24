/**
 * DrawingML geometry → path commands in the shape's own box (0..w × 0..h).
 *
 * Custom geometry (`a:custGeom`) is evaluated the way the spec defines it:
 * the guide formulas (`*\/`, `+-`, `pin`, `at2`, `cat2`, …) over the built-in
 * names (w, h, ss, wd2, cd4, …), then the path commands, each path scaled from
 * its own `w`/`h` to the box. Arcs become cubic Béziers, so every consumer
 * only meets M, L, C and Z and an affine transform maps a path exactly.
 *
 * Preset geometry (`a:prstGeom`) covers the shapes templates actually use;
 * anything else draws as its bounding rectangle and is reported.
 */
import { type El, kid, kids, num } from './xml.ts';

export type Cmd = { k: 'M' | 'L'; p: [number, number] } | { k: 'C'; p: [number, number, number, number, number, number] } | { k: 'Z' };

export interface GeoPath {
  cmds: Cmd[];
  /** false for `fill="none"` paths (outlines only) */
  fill: boolean;
  stroke: boolean;
  /** `darken` / `lighten` fills PowerPoint shades */
  shade?: number;
  /** overlapping sub-paths fill as one (a cloud's lobes), not even-odd */
  nonzero?: boolean;
}

export interface Geometry { paths: GeoPath[]; preset?: string; unknown?: boolean }

const DEG = 60000;
const rad = (a: number): number => (a / DEG) * Math.PI / 180;

/** Built-in guide values for a w × h box. */
function builtins(w: number, h: number): Map<string, number> {
  const ss = Math.min(w, h);
  const m = new Map<string, number>([
    ['w', w], ['h', h], ['l', 0], ['t', 0], ['r', w], ['b', h], ['hc', w / 2], ['vc', h / 2],
    ['ss', ss], ['ls', Math.max(w, h)],
    ['cd2', 10800000], ['cd4', 5400000], ['cd8', 2700000], ['3cd4', 16200000], ['3cd8', 8100000], ['5cd8', 13500000], ['7cd8', 18900000],
  ]);
  for (const d of [2, 3, 4, 5, 6, 8, 10, 12, 16, 24, 32]) {
    m.set(`wd${d}`, w / d); m.set(`hd${d}`, h / d); m.set(`ssd${d}`, ss / d);
  }
  return m;
}

function evalFmla(f: string, vars: Map<string, number>): number {
  const parts = f.trim().split(/\s+/);
  const op = parts[0];
  const v = (i: number): number => {
    const s = parts[i];
    if (s === undefined) return 0;
    const n = Number(s);
    return Number.isFinite(n) ? n : (vars.get(s) ?? 0);
  };
  const x = v(1); const y = v(2); const z = v(3);
  switch (op) {
    case 'val': return x;
    case '*/': return z === 0 ? 0 : (x * y) / z;
    case '+-': return x + y - z;
    case '+/': return z === 0 ? 0 : (x + y) / z;
    case '?:': return x > 0 ? y : z;
    case 'abs': return Math.abs(x);
    case 'at2': return (Math.atan2(y, x) * 180 / Math.PI) * DEG;
    case 'cat2': return x * Math.cos(Math.atan2(z, y));
    case 'sat2': return x * Math.sin(Math.atan2(z, y));
    case 'cos': return x * Math.cos(rad(y));
    case 'sin': return x * Math.sin(rad(y));
    case 'tan': return x * Math.tan(rad(y));
    case 'max': return Math.max(x, y);
    case 'min': return Math.min(x, y);
    case 'mod': return Math.sqrt(x * x + y * y + z * z);
    case 'pin': return y < x ? x : y > z ? z : y;
    case 'sqrt': return Math.sqrt(Math.max(0, x));
    default: return 0;
  }
}

/** Evaluate `a:avLst` + `a:gdLst` (adjust values first, then guides in order). */
function guides(avLst: El | undefined, gdLst: El | undefined, w: number, h: number, defaults: Record<string, number> = {}): Map<string, number> {
  const vars = builtins(w, h);
  for (const [k, v] of Object.entries(defaults)) vars.set(k, v);
  for (const gd of kids(avLst, 'a:gd')) if (gd.a.name && gd.a.fmla) vars.set(gd.a.name, evalFmla(gd.a.fmla, vars));
  for (const gd of kids(gdLst, 'a:gd')) if (gd.a.name && gd.a.fmla) vars.set(gd.a.name, evalFmla(gd.a.fmla, vars));
  return vars;
}

// ───────────────────────────────────────────── path building

class PathBuilder {
  cmds: Cmd[] = [];
  x = 0;
  y = 0;
  private sx = 0;
  private sy = 0;
  M(x: number, y: number): this { this.cmds.push({ k: 'M', p: [x, y] }); this.x = x; this.y = y; this.sx = x; this.sy = y; return this; }
  L(x: number, y: number): this { this.cmds.push({ k: 'L', p: [x, y] }); this.x = x; this.y = y; return this; }
  C(a: number, b: number, c: number, d: number, x: number, y: number): this {
    this.cmds.push({ k: 'C', p: [a, b, c, d, x, y] }); this.x = x; this.y = y; return this;
  }
  Q(a: number, b: number, x: number, y: number): this {
    // quadratic → cubic
    return this.C(this.x + (2 / 3) * (a - this.x), this.y + (2 / 3) * (b - this.y), x + (2 / 3) * (a - x), y + (2 / 3) * (b - y), x, y);
  }
  Z(): this { this.cmds.push({ k: 'Z' }); this.x = this.sx; this.y = this.sy; return this; }
  /**
   * DrawingML arcTo: the current point lies on an ellipse (radii wR, hR) at
   * visual angle `st`; sweep `sw` (both in 60000ths of a degree).
   */
  arc(wR: number, hR: number, st: number, sw: number): this {
    if (wR <= 0 || hR <= 0) return this;
    const param = (a: number): number => Math.atan2(wR * Math.sin(a), hR * Math.cos(a));
    const a1 = rad(st);
    const a2 = rad(st + sw);
    let t1 = param(a1);
    let t2 = param(a2);
    if (Math.abs(sw) >= 360 * DEG) t2 = t1 + (sw > 0 ? 2 * Math.PI : -2 * Math.PI);
    else {
      // keep the sweep's direction and its full extent (it can pass several quadrants)
      const turns = Math.trunc(Math.abs(sw) / (360 * DEG));
      if (sw > 0) { while (t2 < t1) t2 += 2 * Math.PI; t2 += turns * 2 * Math.PI; }
      else { while (t2 > t1) t2 -= 2 * Math.PI; t2 -= turns * 2 * Math.PI; }
    }
    const cx = this.x - wR * Math.cos(t1);
    const cy = this.y - hR * Math.sin(t1);
    const segs = Math.max(1, Math.ceil(Math.abs(t2 - t1) / (Math.PI / 2) - 1e-9));
    const dt = (t2 - t1) / segs;
    const k = (4 / 3) * Math.tan(dt / 4);
    let t = t1;
    for (let i = 0; i < segs; i++) {
      const c1 = Math.cos(t); const s1 = Math.sin(t);
      const c2 = Math.cos(t + dt); const s2 = Math.sin(t + dt);
      this.C(
        cx + wR * (c1 - k * s1), cy + hR * (s1 + k * c1),
        cx + wR * (c2 + k * s2), cy + hR * (s2 - k * c2),
        cx + wR * c2, cy + hR * s2,
      );
      t += dt;
    }
    return this;
  }
  /** A whole ellipse in the box. */
  ellipse(x: number, y: number, w: number, h: number): this {
    this.M(x + w, y + h / 2);
    this.arc(w / 2, h / 2, 0, 360 * DEG);
    return this.Z();
  }
}

// ───────────────────────────────────────────── custom geometry

export function customGeometry(cg: El, w: number, h: number): Geometry {
  const vars = guides(kid(cg, 'a:avLst'), kid(cg, 'a:gdLst'), w, h);
  const paths: GeoPath[] = [];
  for (const p of kids(kid(cg, 'a:pathLst'), 'a:path')) {
    const pw = num(p, 'w', 0);
    const ph = num(p, 'h', 0);
    const sx = pw > 0 ? w / pw : 1;
    const sy = ph > 0 ? h / ph : 1;
    // a path with its own w/h evaluates guides in its own space
    const pv = pw > 0 || ph > 0 ? guides(kid(cg, 'a:avLst'), kid(cg, 'a:gdLst'), pw || w, ph || h) : vars;
    const val = (s: string | undefined): number => {
      if (s === undefined) return 0;
      const n = Number(s);
      return Number.isFinite(n) ? n : (pv.get(s) ?? 0);
    };
    const pt = (el: El | undefined): [number, number] => [val(el?.a.x) * sx, val(el?.a.y) * sy];
    const b = new PathBuilder();
    for (const c of p.c) {
      if (c.n === 'a:moveTo') b.M(...pt(kid(c, 'a:pt')));
      else if (c.n === 'a:lnTo') b.L(...pt(kid(c, 'a:pt')));
      else if (c.n === 'a:cubicBezTo') {
        const ps = kids(c, 'a:pt').map(pt);
        if (ps.length === 3) b.C(ps[0][0], ps[0][1], ps[1][0], ps[1][1], ps[2][0], ps[2][1]);
      } else if (c.n === 'a:quadBezTo') {
        const ps = kids(c, 'a:pt').map(pt);
        if (ps.length === 2) b.Q(ps[0][0], ps[0][1], ps[1][0], ps[1][1]);
      } else if (c.n === 'a:arcTo') {
        b.arc(val(c.a.wR) * sx, val(c.a.hR) * sy, val(c.a.stAng), val(c.a.swAng));
      } else if (c.n === 'a:close') b.Z();
    }
    const fillMode = p.a.fill ?? 'norm';
    paths.push({
      cmds: b.cmds, fill: fillMode !== 'none', stroke: p.a.stroke !== '0' && p.a.stroke !== 'false',
      ...(fillMode === 'darken' ? { shade: -0.4 } : fillMode === 'darkenLess' ? { shade: -0.2 } : fillMode === 'lighten' ? { shade: 0.4 } : fillMode === 'lightenLess' ? { shade: 0.2 } : {}),
    });
  }
  return { paths };
}

// ───────────────────────────────────────────── preset geometry

type Preset = (b: PathBuilder, w: number, h: number, adj: (name: string, d: number) => number) => GeoPath[] | void;

const one = (b: PathBuilder): GeoPath[] => [{ cmds: b.cmds, fill: true, stroke: true }];
const poly = (b: PathBuilder, pts: [number, number][]): void => {
  pts.forEach((p, i) => (i ? b.L(p[0], p[1]) : b.M(p[0], p[1])));
  b.Z();
};

function roundRectPath(b: PathBuilder, w: number, h: number, r: [number, number, number, number]): void {
  // r: top-left, top-right, bottom-right, bottom-left
  const [tl, tr, br, bl] = r;
  b.M(tl, 0).L(w - tr, 0);
  if (tr) b.arc(tr, tr, 270 * DEG, 90 * DEG);
  b.L(w, h - br);
  if (br) b.arc(br, br, 0, 90 * DEG);
  b.L(bl, h);
  if (bl) b.arc(bl, bl, 90 * DEG, 90 * DEG);
  b.L(0, tl);
  if (tl) b.arc(tl, tl, 180 * DEG, 90 * DEG);
  b.Z();
}

const PRESETS: Record<string, Preset> = {
  rect: (b, w, h) => poly(b, [[0, 0], [w, 0], [w, h], [0, h]]),
  roundRect: (b, w, h, adj) => {
    const r = Math.min(w, h) * Math.min(adj('adj', 16667), 50000) / 100000;
    roundRectPath(b, w, h, [r, r, r, r]);
  },
  round1Rect: (b, w, h, adj) => {
    const r = Math.min(w, h) * Math.min(adj('adj', 16667), 50000) / 100000;
    roundRectPath(b, w, h, [0, r, 0, 0]);
  },
  round2SameRect: (b, w, h, adj) => {
    const ss = Math.min(w, h);
    const r1 = ss * Math.min(adj('adj1', 16667), 50000) / 100000;
    const r2 = ss * Math.min(adj('adj2', 0), 50000) / 100000;
    roundRectPath(b, w, h, [r1, r1, r2, r2]);
  },
  round2DiagRect: (b, w, h, adj) => {
    const ss = Math.min(w, h);
    const r1 = ss * Math.min(adj('adj1', 16667), 50000) / 100000;
    const r2 = ss * Math.min(adj('adj2', 0), 50000) / 100000;
    roundRectPath(b, w, h, [r1, r2, r1, r2]);
  },
  snip1Rect: (b, w, h, adj) => {
    const s = Math.min(w, h) * Math.min(adj('adj', 16667), 50000) / 100000;
    poly(b, [[0, 0], [w - s, 0], [w, s], [w, h], [0, h]]);
  },
  snip2SameRect: (b, w, h, adj) => {
    const ss = Math.min(w, h);
    const s1 = ss * adj('adj1', 16667) / 100000;
    const s2 = ss * adj('adj2', 0) / 100000;
    poly(b, [[s1, 0], [w - s1, 0], [w, s1], [w, h - s2], [w - s2, h], [s2, h], [0, h - s2], [0, s1]]);
  },
  ellipse: (b, w, h) => { b.ellipse(0, 0, w, h); },
  flowChartConnector: (b, w, h) => { b.ellipse(0, 0, w, h); },
  triangle: (b, w, h, adj) => poly(b, [[w * adj('adj', 50000) / 100000, 0], [w, h], [0, h]]),
  rtTriangle: (b, w, h) => poly(b, [[0, 0], [w, h], [0, h]]),
  diamond: (b, w, h) => poly(b, [[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]),
  flowChartDecision: (b, w, h) => poly(b, [[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]),
  parallelogram: (b, w, h, adj) => {
    const x = Math.min(w, h) * adj('adj', 25000) / 100000;
    poly(b, [[x, 0], [w, 0], [w - x, h], [0, h]]);
  },
  trapezoid: (b, w, h, adj) => {
    const x = Math.min(w, h) * adj('adj', 25000) / 100000;
    poly(b, [[x, 0], [w - x, 0], [w, h], [0, h]]);
  },
  hexagon: (b, w, h, adj) => {
    const x = Math.min(w, h) * adj('adj', 25000) / 100000;
    poly(b, [[x, 0], [w - x, 0], [w, h / 2], [w - x, h], [x, h], [0, h / 2]]);
  },
  octagon: (b, w, h, adj) => {
    const x = Math.min(w, h) * adj('adj', 29289) / 100000;
    poly(b, [[x, 0], [w - x, 0], [w, x], [w, h - x], [w - x, h], [x, h], [0, h - x], [0, x]]);
  },
  pentagon: (b, w, h) => poly(b, [[w / 2, 0], [w, h * 0.382], [w * 0.809, h], [w * 0.191, h], [0, h * 0.382]]),
  homePlate: (b, w, h, adj) => {
    const x = Math.min(w, h) * adj('adj', 50000) / 100000;
    poly(b, [[0, 0], [w - x, 0], [w, h / 2], [w - x, h], [0, h]]);
  },
  chevron: (b, w, h, adj) => {
    const x = Math.min(w, h) * adj('adj', 50000) / 100000;
    poly(b, [[0, 0], [w - x, 0], [w, h / 2], [w - x, h], [0, h], [x, h / 2]]);
  },
  plus: (b, w, h, adj) => {
    const x = Math.min(w, h) * adj('adj', 25000) / 100000;
    poly(b, [[x, 0], [w - x, 0], [w - x, x], [w, x], [w, h - x], [w - x, h - x], [w - x, h], [x, h], [x, h - x], [0, h - x], [0, x], [x, x]]);
  },
  rightArrow: (b, w, h, adj) => {
    const a1 = adj('adj1', 50000) / 100000; const hd = Math.min(w, h) * adj('adj2', 50000) / 100000;
    const y1 = h / 2 - (h * a1) / 2; const y2 = h / 2 + (h * a1) / 2;
    poly(b, [[0, y1], [w - hd, y1], [w - hd, 0], [w, h / 2], [w - hd, h], [w - hd, y2], [0, y2]]);
  },
  leftArrow: (b, w, h, adj) => {
    const a1 = adj('adj1', 50000) / 100000; const hd = Math.min(w, h) * adj('adj2', 50000) / 100000;
    const y1 = h / 2 - (h * a1) / 2; const y2 = h / 2 + (h * a1) / 2;
    poly(b, [[w, y1], [hd, y1], [hd, 0], [0, h / 2], [hd, h], [hd, y2], [w, y2]]);
  },
  upArrow: (b, w, h, adj) => {
    const a1 = adj('adj1', 50000) / 100000; const hd = Math.min(w, h) * adj('adj2', 50000) / 100000;
    const x1 = w / 2 - (w * a1) / 2; const x2 = w / 2 + (w * a1) / 2;
    poly(b, [[x1, h], [x1, hd], [0, hd], [w / 2, 0], [w, hd], [x2, hd], [x2, h]]);
  },
  downArrow: (b, w, h, adj) => {
    const a1 = adj('adj1', 50000) / 100000; const hd = Math.min(w, h) * adj('adj2', 50000) / 100000;
    const x1 = w / 2 - (w * a1) / 2; const x2 = w / 2 + (w * a1) / 2;
    poly(b, [[x1, 0], [x2, 0], [x2, h - hd], [w, h - hd], [w / 2, h], [0, h - hd], [x1, h - hd]]);
  },
  leftRightArrow: (b, w, h, adj) => {
    const a1 = adj('adj1', 50000) / 100000; const hd = Math.min(w, h) * adj('adj2', 50000) / 100000;
    const y1 = h / 2 - (h * a1) / 2; const y2 = h / 2 + (h * a1) / 2;
    poly(b, [[0, h / 2], [hd, 0], [hd, y1], [w - hd, y1], [w - hd, 0], [w, h / 2], [w - hd, h], [w - hd, y2], [hd, y2], [hd, h]]);
  },
  star5: (b, w, h) => {
    const pts: [number, number][] = [];
    for (let i = 0; i < 10; i++) {
      const r = i % 2 ? 0.382 : 1;
      const a = -Math.PI / 2 + (i * Math.PI) / 5;
      pts.push([w / 2 + (w / 2) * r * Math.cos(a), h / 2 + (h / 2) * r * Math.sin(a) * 1.05 + h * 0.025]);
    }
    poly(b, pts);
  },
  donut: (b, w, h, adj) => {
    const d = Math.min(w, h) * adj('adj', 25000) / 100000;
    b.ellipse(0, 0, w, h);
    // inner hole, drawn the other way round
    b.M(w - d, h / 2);
    b.arc(w / 2 - d, h / 2 - d, 0, -360 * DEG);
    b.Z();
  },
  frame: (b, w, h, adj) => {
    const d = Math.min(w, h) * adj('adj1', 12500) / 100000;
    poly(b, [[0, 0], [w, 0], [w, h], [0, h]]);
    poly(b, [[d, d], [d, h - d], [w - d, h - d], [w - d, d]]);
  },
  flowChartTerminator: (b, w, h) => {
    const r = Math.min(w / 2, h / 2);
    roundRectPath(b, w, h, [r, r, r, r]);
  },
  flowChartProcess: (b, w, h) => poly(b, [[0, 0], [w, 0], [w, h], [0, h]]),
  flowChartAlternateProcess: (b, w, h) => {
    const r = Math.min(w, h) / 6;
    roundRectPath(b, w, h, [r, r, r, r]);
  },
  pie: (b, w, h, adj) => {
    const st = adj('adj1', 0); const en = adj('adj2', 16200000);
    let sw = en - st;
    if (sw <= 0) sw += 21600000;
    const a = rad(st);
    const t = Math.atan2((w / 2) * Math.sin(a), (h / 2) * Math.cos(a));
    b.M(w / 2, h / 2).L(w / 2 + (w / 2) * Math.cos(t), h / 2 + (h / 2) * Math.sin(t)).arc(w / 2, h / 2, st, sw).Z();
  },
  arc: (b, w, h, adj) => {
    const st = adj('adj1', 16200000); const en = adj('adj2', 0);
    let sw = en - st;
    if (sw <= 0) sw += 21600000;
    const a = rad(st);
    const t = Math.atan2((w / 2) * Math.sin(a), (h / 2) * Math.cos(a));
    b.M(w / 2 + (w / 2) * Math.cos(t), h / 2 + (h / 2) * Math.sin(t)).arc(w / 2, h / 2, st, sw);
    return [{ cmds: b.cmds, fill: false, stroke: true }];
  },
  blockArc: (b, w, h, adj) => {
    const st = adj('adj1', 10800000); const en = adj('adj2', 0); const d = Math.min(w, h) * adj('adj3', 25000) / 100000;
    let sw = en - st;
    if (sw <= 0) sw += 21600000;
    const pt = (rx: number, ry: number, ang: number): [number, number] => {
      const a = rad(ang);
      const t = Math.atan2(rx * Math.sin(a), ry * Math.cos(a));
      return [w / 2 + rx * Math.cos(t), h / 2 + ry * Math.sin(t)];
    };
    b.M(...pt(w / 2, h / 2, st)).arc(w / 2, h / 2, st, sw);
    b.L(...pt(w / 2 - d, h / 2 - d, st + sw)).arc(w / 2 - d, h / 2 - d, st + sw, -sw).Z();
  },
  line: (b, w, h) => { b.M(0, 0).L(w, h); return [{ cmds: b.cmds, fill: false, stroke: true }]; },
  straightConnector1: (b, w, h) => { b.M(0, 0).L(w, h); return [{ cmds: b.cmds, fill: false, stroke: true }]; },
  bentConnector2: (b, w, h) => { b.M(0, 0).L(w, 0).L(w, h); return [{ cmds: b.cmds, fill: false, stroke: true }]; },
  bentConnector3: (b, w, h, adj) => {
    const x = w * adj('adj1', 50000) / 100000;
    b.M(0, 0).L(x, 0).L(x, h).L(w, h);
    return [{ cmds: b.cmds, fill: false, stroke: true }];
  },
  curvedConnector3: (b, w, h, adj) => {
    const x = w * adj('adj1', 50000) / 100000;
    b.M(0, 0).C(x / 2, 0, x, h / 4, x, h / 2).C(x, (3 * h) / 4, (w + x) / 2, h, w, h);
    return [{ cmds: b.cmds, fill: false, stroke: true }];
  },
  wedgeRectCallout: (b, w, h, adj) => {
    const tx = w / 2 + (w * adj('adj1', -20833)) / 100000;
    const ty = h / 2 + (h * adj('adj2', 62500)) / 100000;
    b.M(0, 0).L(w, 0).L(w, h).L(w * 0.5833, h).L(tx, ty).L(w * 0.3333, h).L(0, h).Z();
  },
  teardrop: (b, w, h) => {
    b.M(0, h / 2).arc(w / 2, h / 2, 180 * DEG, 90 * DEG).L(w, 0).L(w, h / 2).arc(w / 2, h / 2, 0, 180 * DEG).Z();
  },
};
// ── more of the preset catalogue: callouts, 3-D solids, symbols, flowchart, stars and brackets
const starN = (n: number, inner: number): Preset => (b, w, h, adj) => {
  const r = Math.min(0.5, adj('adj', inner) / 100000);
  const pts: [number, number][] = [];
  for (let i = 0; i < 2 * n; i++) {
    const k = i % 2 ? r * 2 : 1;
    const a = -Math.PI / 2 + (i * Math.PI) / n;
    pts.push([w / 2 + (w / 2) * k * Math.cos(a), h / 2 + (h / 2) * k * Math.sin(a)]);
  }
  poly(b, pts);
};
const regular = (n: number): Preset => (b, w, h) => {
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / n;
    pts.push([w / 2 + (w / 2) * Math.cos(a), h / 2 + (h / 2) * Math.sin(a)]);
  }
  poly(b, pts);
};
const stroke = (b: PathBuilder): GeoPath[] => [{ cmds: b.cmds, fill: false, stroke: true }];
Object.assign(PRESETS, {
  wedgeRoundRectCallout: (b, w, h, adj) => {
    const tx = w / 2 + (w * adj('adj1', -20833)) / 100000;
    const ty = h / 2 + (h * adj('adj2', 62500)) / 100000;
    const r = Math.min(w, h) * adj('adj3', 16667) / 100000;
    b.M(r, 0).L(w - r, 0).arc(r, r, 270 * DEG, 90 * DEG).L(w, h - r).arc(r, r, 0, 90 * DEG)
      .L(w * 0.5833, h).L(tx, ty).L(w * 0.3333, h).L(r, h).arc(r, r, 90 * DEG, 90 * DEG).L(0, r).arc(r, r, 180 * DEG, 90 * DEG).Z();
  },
  wedgeEllipseCallout: (b, w, h, adj) => {
    const tx = w / 2 + (w * adj('adj1', -20833)) / 100000;
    const ty = h / 2 + (h * adj('adj2', 62500)) / 100000;
    const a = Math.atan2((ty - h / 2) / h, (tx - w / 2) / w);
    const pts: [number, number][] = [];
    for (let i = 0; i <= 48; i++) {
      const t = a + 0.22 + (i / 48) * (2 * Math.PI - 0.44);
      pts.push([w / 2 + (w / 2) * Math.cos(t), h / 2 + (h / 2) * Math.sin(t)]);
    }
    poly(b, [...pts, [tx, ty]]);
  },
  cloud: (b, w, h) => { cloudPath(b, w, h); return [{ cmds: b.cmds, fill: true, stroke: true, nonzero: true }]; },
  cloudCallout: (b, w, h, adj) => {
    cloudPath(b, w, h);
    const tx = w / 2 + (w * adj('adj1', -20833)) / 100000;
    const ty = h / 2 + (h * adj('adj2', 62500)) / 100000;
    const r = Math.min(w, h) * 0.05;
    const mx = (w / 2 + tx) / 2; const my = (h / 2 + ty) / 2;
    b.ellipse(tx - r, ty - r, 2 * r, 2 * r);
    b.ellipse(mx + (tx - mx) * 0.35 - r * 1.5, my + (ty - my) * 0.35 - r * 1.5, 3 * r, 3 * r);
    return [{ cmds: b.cmds, fill: true, stroke: true, nonzero: true }];
  },
  flowChartDocument: (b, w, h) => {
    b.M(0, 0).L(w, 0).L(w, h * 0.8).C(w * 0.75, h * 0.62, w * 0.5, h * 0.8, w * 0.5, h * 0.9).C(w * 0.5, h * 1.0, w * 0.25, h * 1.04, 0, h * 0.9).Z();
  },
  flowChartMultidocument: (b, w, h) => {
    const d = w * 0.1;
    b.M(d * 2, 0).L(w, 0).L(w, h * 0.65).L(w - d, h * 0.68).L(w - d, h * 0.1).L(d * 2, h * 0.1).Z();
    b.M(d, h * 0.05).L(w - d, h * 0.05).L(w - d, h * 0.72).L(w - 2 * d, h * 0.74).L(w - 2 * d, h * 0.15).L(d, h * 0.15).Z();
    b.M(0, h * 0.15).L(w - 2 * d, h * 0.15).L(w - 2 * d, h * 0.8).C((w - 2 * d) * 0.75, h * 0.66, (w - 2 * d) * 0.5, h * 0.8, (w - 2 * d) * 0.5, h * 0.9)
      .C((w - 2 * d) * 0.5, h, (w - 2 * d) * 0.25, h * 1.03, 0, h * 0.9).Z();
  },
  can: (b, w, h, adj) => {
    const ry = Math.min(h / 2, Math.min(w, h) * adj('adj', 25000) / 200000);
    b.M(0, ry).arc(w / 2, ry, 180 * DEG, -180 * DEG).L(w, h - ry).arc(w / 2, ry, 0, 180 * DEG).Z();
    const top = new PathBuilder();
    top.ellipse(0, 0, w, 2 * ry);
    return [{ cmds: b.cmds, fill: true, stroke: true }, { cmds: top.cmds, fill: true, stroke: true, shade: 0.2 }];
  },
  flowChartMagneticDisk: (b, w, h) => PRESETS.can(b, w, h, () => 25000),
  cube: (_b, w, h, adj) => {
    const d = Math.min(w, h) * adj('adj', 25000) / 100000;
    const front = new PathBuilder(); poly(front, [[0, d], [w - d, d], [w - d, h], [0, h]]);
    const top = new PathBuilder(); poly(top, [[0, d], [d, 0], [w, 0], [w - d, d]]);
    const side = new PathBuilder(); poly(side, [[w - d, d], [w, 0], [w, h - d], [w - d, h]]);
    return [{ cmds: front.cmds, fill: true, stroke: true }, { cmds: top.cmds, fill: true, stroke: true, shade: 0.2 }, { cmds: side.cmds, fill: true, stroke: true, shade: -0.2 }];
  },
  heart: (b, w, h) => {
    b.M(w / 2, h * 0.25).C(w * 0.5, h * -0.05, w * -0.05, h * 0.02, w * 0.02, h * 0.35).C(w * 0.08, h * 0.6, w * 0.4, h * 0.8, w / 2, h)
      .C(w * 0.6, h * 0.8, w * 0.92, h * 0.6, w * 0.98, h * 0.35).C(w * 1.05, h * 0.02, w * 0.5, h * -0.05, w / 2, h * 0.25).Z();
  },
  lightningBolt: (b, w, h) => poly(b, [[0.39, 0], [0.62, 0.24], [0.54, 0.28], [0.79, 0.5], [0.71, 0.55], [1, 1], [0.45, 0.62], [0.55, 0.57], [0.21, 0.38], [0.32, 0.33], [0, 0.17]].map(([x, y]) => [x * w, y * h] as [number, number])),
  moon: (b, w, h, adj) => {
    const g = w * adj('adj', 50000) / 100000;
    b.M(w, 0).C(w * 0.45, 0, 0, h * 0.22, 0, h / 2).C(0, h * 0.78, w * 0.45, h, w, h).C(g * 1.1, h * 0.85, g, h * 0.68, g, h / 2).C(g, h * 0.32, g * 1.1, h * 0.15, w, 0).Z();
  },
  star4: starN(4, 12500), star6: starN(6, 28868), star7: starN(7, 34601), star8: starN(8, 37500), star10: starN(10, 42533), star12: starN(12, 37500),
  star16: starN(16, 37500), star24: starN(24, 37500), star32: starN(32, 37500),
  heptagon: regular(7), decagon: regular(10), dodecagon: regular(12),
  flowChartInputOutput: (b, w, h) => poly(b, [[w * 0.2, 0], [w, 0], [w * 0.8, h], [0, h]]),
  flowChartPreparation: (b, w, h) => poly(b, [[w * 0.2, 0], [w * 0.8, 0], [w, h / 2], [w * 0.8, h], [w * 0.2, h], [0, h / 2]]),
  flowChartManualInput: (b, w, h) => poly(b, [[0, h * 0.2], [w, 0], [w, h], [0, h]]),
  flowChartManualOperation: (b, w, h) => poly(b, [[0, 0], [w, 0], [w * 0.8, h], [w * 0.2, h]]),
  flowChartOffpageConnector: (b, w, h) => poly(b, [[0, 0], [w, 0], [w, h * 0.8], [w / 2, h], [0, h * 0.8]]),
  flowChartPunchedCard: (b, w, h) => poly(b, [[w * 0.2, 0], [w, 0], [w, h], [0, h], [0, h * 0.2]]),
  flowChartMerge: (b, w, h) => poly(b, [[0, 0], [w, 0], [w / 2, h]]),
  flowChartExtract: (b, w, h) => poly(b, [[w / 2, 0], [w, h], [0, h]]),
  flowChartDelay: (b, w, h) => { b.M(0, 0).L(w / 2, 0).arc(w / 2, h / 2, 270 * DEG, 180 * DEG).L(0, h).Z(); },
  flowChartOnlineStorage: (b, w, h) => { b.M(w / 6, 0).L(w, 0).arc(w / 6, h / 2, 270 * DEG, -180 * DEG).L(w / 6, h).arc(w / 6, h / 2, 90 * DEG, 180 * DEG).Z(); },
  flowChartCollate: (b, w, h) => { poly(b, [[0, 0], [w, 0], [w / 2, h / 2]]); poly(b, [[w / 2, h / 2], [w, h], [0, h]]); },
  flowChartSort: (b, w, h) => poly(b, [[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]]),
  flowChartOr: (b, w, h) => { b.ellipse(0, 0, w, h); },
  flowChartSummingJunction: (b, w, h) => { b.ellipse(0, 0, w, h); },
  plaque: (b, w, h, adj) => {
    const r = Math.min(w, h) * adj('adj', 16667) / 100000;
    b.M(0, r).arc(r, r, 90 * DEG, -90 * DEG).L(w - r, 0).arc(r, r, 180 * DEG, -90 * DEG).L(w, h - r).arc(r, r, 270 * DEG, -90 * DEG).L(r, h).arc(r, r, 0, -90 * DEG).Z();
  },
  foldedCorner: (_b, w, h, adj) => {
    const d = Math.min(w, h) * adj('adj', 16667) / 100000;
    const body = new PathBuilder(); poly(body, [[0, 0], [w, 0], [w, h - d], [w - d, h], [0, h]]);
    const fold = new PathBuilder(); poly(fold, [[w - d, h], [w - d * 0.8, h - d * 0.8], [w, h - d]]);
    return [{ cmds: body.cmds, fill: true, stroke: true }, { cmds: fold.cmds, fill: true, stroke: true, shade: -0.2 }];
  },
  bevel: (_b, w, h, adj) => {
    const d = Math.min(w, h) * adj('adj', 12500) / 100000;
    const out = new PathBuilder(); poly(out, [[0, 0], [w, 0], [w, h], [0, h]]);
    const inner = new PathBuilder(); poly(inner, [[d, d], [w - d, d], [w - d, h - d], [d, h - d]]);
    return [{ cmds: out.cmds, fill: true, stroke: true, shade: -0.15 }, { cmds: inner.cmds, fill: true, stroke: true }];
  },
  halfFrame: (b, w, h, adj) => {
    const d1 = Math.min(w, h) * adj('adj1', 33333) / 100000; const d2 = Math.min(w, h) * adj('adj2', 33333) / 100000;
    poly(b, [[0, 0], [w, 0], [w - (w * d1) / h, d1], [d2, d1], [d2, h - (h * d2) / w], [0, h]]);
  },
  corner: (b, w, h, adj) => {
    const d1 = Math.min(w, h) * adj('adj1', 50000) / 100000; const d2 = Math.min(w, h) * adj('adj2', 50000) / 100000;
    poly(b, [[0, 0], [d2, 0], [d2, h - d1], [w, h - d1], [w, h], [0, h]]);
  },
  diagStripe: (b, w, h, adj) => {
    const d = adj('adj', 50000) / 100000;
    poly(b, [[0, h * d], [w * d, 0], [w, 0], [0, h]]);
  },
  nonIsoscelesTrapezoid: (b, w, h, adj) => {
    const a = Math.min(w, h) * adj('adj1', 25000) / 100000; const c = Math.min(w, h) * adj('adj2', 25000) / 100000;
    poly(b, [[a, 0], [w - c, 0], [w, h], [0, h]]);
  },
  snipRoundRect: (b, w, h, adj) => {
    const r = Math.min(w, h) * adj('adj1', 16667) / 100000; const s = Math.min(w, h) * adj('adj2', 16667) / 100000;
    b.M(r, 0).L(w - s, 0).L(w, s).L(w, h).L(0, h).L(0, r).arc(r, r, 180 * DEG, 90 * DEG).Z();
  },
  snip2DiagRect: (b, w, h, adj) => {
    const s1 = Math.min(w, h) * adj('adj1', 0) / 100000; const s2 = Math.min(w, h) * adj('adj2', 16667) / 100000;
    poly(b, [[s1, 0], [w - s2, 0], [w, s2], [w, h - s1], [w - s1, h], [s2, h], [0, h - s2], [0, s1]]);
  },
  upDownArrow: (b, w, h, adj) => {
    const a1 = adj('adj1', 50000) / 100000; const hd = Math.min(w, h) * adj('adj2', 50000) / 100000;
    const x1 = w / 2 - (w * a1) / 2; const x2 = w / 2 + (w * a1) / 2;
    poly(b, [[w / 2, 0], [w, hd], [x2, hd], [x2, h - hd], [w, h - hd], [w / 2, h], [0, h - hd], [x1, h - hd], [x1, hd], [0, hd]]);
  },
  notchedRightArrow: (b, w, h, adj) => {
    const a1 = adj('adj1', 50000) / 100000; const hd = Math.min(w, h) * adj('adj2', 50000) / 100000;
    const y1 = h / 2 - (h * a1) / 2; const y2 = h / 2 + (h * a1) / 2; const n = (hd * a1) / 2;
    poly(b, [[0, y1], [w - hd, y1], [w - hd, 0], [w, h / 2], [w - hd, h], [w - hd, y2], [0, y2], [n, h / 2]]);
  },
  stripedRightArrow: (b, w, h, adj) => PRESETS.rightArrow(b, w, h, adj),
  quadArrow: (b, w, h) => {
    const s = Math.min(w, h); const a = s * 0.1125; const hd = s * 0.225;
    poly(b, [[w / 2, 0], [w / 2 + hd, hd], [w / 2 + a, hd], [w / 2 + a, h / 2 - a], [w - hd, h / 2 - a], [w - hd, h / 2 - hd], [w, h / 2], [w - hd, h / 2 + hd], [w - hd, h / 2 + a], [w / 2 + a, h / 2 + a], [w / 2 + a, h - hd], [w / 2 + hd, h - hd], [w / 2, h], [w / 2 - hd, h - hd], [w / 2 - a, h - hd], [w / 2 - a, h / 2 + a], [hd, h / 2 + a], [hd, h / 2 + hd], [0, h / 2], [hd, h / 2 - hd], [hd, h / 2 - a], [w / 2 - a, h / 2 - a], [w / 2 - a, hd], [w / 2 - hd, hd]]);
  },
  bentArrow: (b, w, h, adj) => {
    const t = Math.min(w, h) * adj('adj1', 25000) / 100000; const hw = Math.min(w, h) * adj('adj2', 25000) / 100000 * 2; const hd = Math.min(w, h) * adj('adj3', 25000) / 100000;
    const y0 = hw / 2 - t / 2;
    poly(b, [[0, h], [0, y0 + t * 1.5], [t * 1.5, y0], [w - hd, y0], [w - hd, 0], [w, hw / 2], [w - hd, hw], [w - hd, y0 + t], [t * 1.5 + t * 0.2, y0 + t], [t, y0 + t * 1.7], [t, h]]);
  },
  chevronLeft: (b, w, h, adj) => PRESETS.chevron(b, w, h, adj),
  leftBracket: (b, w, h, adj) => { const r = Math.min(h / 2, w * adj('adj', 8333) / 100000 * 12); b.M(w, 0).arc(w, r, 270 * DEG, -90 * DEG).L(0, h - r).arc(w, r, 180 * DEG, -90 * DEG); return stroke(b); },
  rightBracket: (b, w, h, adj) => { const r = Math.min(h / 2, w * adj('adj', 8333) / 100000 * 12); b.M(0, 0).arc(w, r, 270 * DEG, 90 * DEG).L(w, h - r).arc(w, r, 0, 90 * DEG); return stroke(b); },
  leftBrace: (b, w, h) => { b.M(w, 0).C(w / 2, 0, w / 2, 0, w / 2, h * 0.08).L(w / 2, h * 0.42).C(w / 2, h / 2, 0, h / 2, 0, h / 2).C(0, h / 2, w / 2, h / 2, w / 2, h * 0.58).L(w / 2, h * 0.92).C(w / 2, h, w / 2, h, w, h); return stroke(b); },
  rightBrace: (b, w, h) => { b.M(0, 0).C(w / 2, 0, w / 2, 0, w / 2, h * 0.08).L(w / 2, h * 0.42).C(w / 2, h / 2, w, h / 2, w, h / 2).C(w, h / 2, w / 2, h / 2, w / 2, h * 0.58).L(w / 2, h * 0.92).C(w / 2, h, w / 2, h, 0, h); return stroke(b); },
  bracketPair: (b, w, h) => { const r = Math.min(w, h) * 0.1667; b.M(r, h).arc(r, r, 90 * DEG, 90 * DEG).L(0, r).arc(r, r, 180 * DEG, 90 * DEG); b.M(w - r, 0).arc(r, r, 270 * DEG, 90 * DEG).L(w, h - r).arc(r, r, 0, 90 * DEG); return stroke(b); },
  sun: (b, w, h) => {
    b.ellipse(w * 0.25, h * 0.25, w * 0.5, h * 0.5);
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4; const c = Math.cos(a); const s2 = Math.sin(a);
      const tip: [number, number] = [w / 2 + (w / 2) * c, h / 2 + (h / 2) * s2];
      const l: [number, number] = [w / 2 + w * 0.34 * c - w * 0.06 * s2, h / 2 + h * 0.34 * s2 + h * 0.06 * c];
      const r: [number, number] = [w / 2 + w * 0.34 * c + w * 0.06 * s2, h / 2 + h * 0.34 * s2 - h * 0.06 * c];
      poly(b, [tip, l, r]);
    }
  },
  smileyFace: (b, w, h) => {
    b.ellipse(0, 0, w, h);
    const face = b.cmds.slice();
    const eyes = new PathBuilder(); eyes.ellipse(w * 0.3, h * 0.3, w * 0.1, h * 0.1); eyes.ellipse(w * 0.6, h * 0.3, w * 0.1, h * 0.1);
    const mouth = new PathBuilder(); mouth.M(w * 0.25, h * 0.65).C(w * 0.4, h * 0.82, w * 0.6, h * 0.82, w * 0.75, h * 0.65);
    return [{ cmds: face, fill: true, stroke: true }, { cmds: eyes.cmds, fill: true, stroke: true, shade: -0.2 }, { cmds: mouth.cmds, fill: false, stroke: true }];
  },
  noSmoking: (b, w, h, adj) => PRESETS.donut(b, w, h, adj),
  ribbon2: (b, w, h) => poly(b, [[0, h * 0.25], [w * 0.2, h * 0.25], [w * 0.2, 0], [w * 0.8, 0], [w * 0.8, h * 0.25], [w, h * 0.25], [w * 0.9, h * 0.55], [w, h * 0.85], [w * 0.8, h * 0.85], [w * 0.8, h * 0.6], [w * 0.2, h * 0.6], [w * 0.2, h * 0.85], [0, h * 0.85], [w * 0.1, h * 0.55]]),
  callout1: (b, w, h) => poly(b, [[0, 0], [w, 0], [w, h], [0, h]]),
  borderCallout1: (b, w, h) => poly(b, [[0, 0], [w, 0], [w, h], [0, h]]),
  accentCallout1: (b, w, h) => poly(b, [[0, 0], [w, 0], [w, h], [0, h]]),
  borderCallout2: (b, w, h) => poly(b, [[0, 0], [w, 0], [w, h], [0, h]]),
  rightArrowCallout: (b, w, h) => poly(b, [[0, 0], [w * 0.7, 0], [w * 0.7, h * 0.35], [w * 0.85, h * 0.35], [w * 0.85, h * 0.25], [w, h / 2], [w * 0.85, h * 0.75], [w * 0.85, h * 0.65], [w * 0.7, h * 0.65], [w * 0.7, h], [0, h]]),
  downArrowCallout: (b, w, h) => poly(b, [[0, 0], [w, 0], [w, h * 0.7], [w * 0.65, h * 0.7], [w * 0.65, h * 0.85], [w * 0.75, h * 0.85], [w / 2, h], [w * 0.25, h * 0.85], [w * 0.35, h * 0.85], [w * 0.35, h * 0.7], [0, h * 0.7]]),
  gear6: (b, w, h) => { regular(12)(b, w, h, () => 0); },
  doubleWave: (b, w, h) => { b.M(0, h * 0.06).C(w * 0.17, h * -0.06, w * 0.33, h * 0.18, w / 2, h * 0.06).C(w * 0.67, h * -0.06, w * 0.83, h * 0.18, w, h * 0.06).L(w, h * 0.94).C(w * 0.83, h * 1.06, w * 0.67, h * 0.82, w / 2, h * 0.94).C(w * 0.33, h * 1.06, w * 0.17, h * 0.82, 0, h * 0.94).Z(); },
  wave: (b, w, h) => { b.M(0, h * 0.12).C(w / 3, h * -0.12, w * 2 / 3, h * 0.36, w, h * 0.12).L(w, h * 0.88).C(w * 2 / 3, h * 1.12, w / 3, h * 0.64, 0, h * 0.88).Z(); },
} as Record<string, Preset>);

function cloudPath(b: PathBuilder, w: number, h: number): void {
  // nine overlapping lobes round the box, as one outline
  const lobes: [number, number, number][] = [[0.17, 0.62, 0.17], [0.23, 0.33, 0.2], [0.45, 0.2, 0.22], [0.68, 0.22, 0.2], [0.85, 0.42, 0.16], [0.83, 0.7, 0.17], [0.62, 0.82, 0.18], [0.38, 0.84, 0.18], [0.5, 0.52, 0.3]];
  for (const [cx, cy, r] of lobes) b.ellipse((cx - r) * w, (cy - r) * h, 2 * r * w, 2 * r * h);
}

PRESETS.roundedRectangle = PRESETS.roundRect;
PRESETS.flowChartPredefinedProcess = PRESETS.rect;
PRESETS.chord = PRESETS.pie;

/** Preset names drawn without a note. */
export const KNOWN_PRESETS = new Set([...Object.keys(PRESETS), 'textNoShape']);

/** Path commands for a preset; an unknown preset draws as its box (`unknown: true`). */
export function presetGeometry(prst: string, avLst: El | undefined, w: number, h: number): Geometry {
  if (prst === 'textNoShape') return { paths: [], preset: prst };
  const fn = PRESETS[prst];
  const av = new Map<string, number>();
  for (const gd of kids(avLst, 'a:gd')) {
    const m = /^val\s+(-?[\d.]+)/.exec(gd.a.fmla ?? '');
    if (gd.a.name && m) av.set(gd.a.name, Number(m[1]));
  }
  const adj = (name: string, d: number): number => av.get(name) ?? (name === 'adj1' && av.has('adj') ? av.get('adj')! : d);
  const b = new PathBuilder();
  if (!fn) {
    PRESETS.rect(b, w, h, adj);
    return { paths: one(b), preset: prst, unknown: true };
  }
  const out = fn(b, w, h, adj);
  return { paths: out ?? one(b), preset: prst };
}

/** The geometry of an `spPr` (custom or preset), or a rectangle. */
export function shapeGeometry(spPr: El | undefined, w: number, h: number): Geometry {
  const cg = kid(spPr, 'a:custGeom');
  if (cg) return customGeometry(cg, w, h);
  const pg = kid(spPr, 'a:prstGeom');
  return presetGeometry(pg?.a.prst ?? 'rect', kid(pg, 'a:avLst'), w, h);
}

/** Adjust value of a preset (`adj`, `adj1`, …) as a 0..1 fraction, for native corner radii. */
export function presetAdj(spPr: El | undefined, name: string, d: number): number {
  const pg = kid(spPr, 'a:prstGeom');
  for (const gd of kids(kid(pg, 'a:avLst'), 'a:gd')) {
    const m = /^val\s+(-?[\d.]+)/.exec(gd.a.fmla ?? '');
    if (gd.a.name === name && m) return Number(m[1]) / 100000;
  }
  return d / 100000;
}
