/**
 * Connectors on a slide against what else is on it: the measure the slide lint
 * takes (LINKBOX, LINKTEXT), and the paths the architecture layout chooses
 * from so that its own slides pass it.
 *
 * Everything is in slide coordinates. A path only has to clear boxes it does
 * not belong to; its own two boxes are touched at their edge.
 */
export type Pt = [number, number];
export interface Area { x: number; y: number; w: number; h: number }
export type Side = 'n' | 'e' | 's' | 'w';

/** Does the path pass through the area, `inset` px in from its edges? */
export function crosses(pts: readonly Pt[], a: Area, inset = 2): boolean {
  const x0 = a.x + inset, y0 = a.y + inset, x1 = a.x + a.w - inset, y1 = a.y + a.h - inset;
  if (x1 <= x0 || y1 <= y0) return false;
  for (let i = 0; i + 1 < pts.length; i++) {
    const [px, py] = pts[i];
    const dx = pts[i + 1][0] - px;
    const dy = pts[i + 1][1] - py;
    let t0 = 0;
    let t1 = 1;
    let out = false;
    for (const [d, lo, hi] of [[dx, x0 - px, x1 - px], [dy, y0 - py, y1 - py]]) {
      if (Math.abs(d) < 1e-9) { if (lo >= 0 || hi <= 0) out = true; continue; }
      t0 = Math.max(t0, Math.min(lo / d, hi / d));
      t1 = Math.min(t1, Math.max(lo / d, hi / d));
    }
    if (!out && t1 - t0 > 1e-6) return true;
  }
  return false;
}

/** Proper crossings of two paths, and the length they run on one track. */
export function between(a: readonly Pt[], b: readonly Pt[]): { crossings: number; shared: number } {
  let crossings = 0;
  let shared = 0;
  const side = (p: Pt, q: Pt, r: Pt): number => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  for (let i = 0; i + 1 < a.length; i++) {
    for (let j = 0; j + 1 < b.length; j++) {
      const [p, q, r, s] = [a[i], a[i + 1], b[j], b[j + 1]];
      for (const k of [0, 1] as const) {
        const o = k === 0 ? 1 : 0;
        // both along axis o, within 5 px of one line
        if (Math.abs(p[k] - q[k]) < 0.6 && Math.abs(r[k] - s[k]) < 0.6 && Math.abs(p[k] - r[k]) < 5) {
          shared += Math.max(0, Math.min(Math.max(p[o], q[o]), Math.max(r[o], s[o])) - Math.max(Math.min(p[o], q[o]), Math.min(r[o], s[o])));
        }
      }
      if (side(p, q, r) * side(p, q, s) < 0 && side(r, s, p) * side(r, s, q) < 0) crossings++;
    }
  }
  return { crossings, shared };
}

const across = (s: Side): boolean => s === 'e' || s === 'w';
const OUT: Record<Side, Pt> = { e: [1, 0], w: [-1, 0], n: [0, -1], s: [0, 1] };

/** Where a connector leaves a side: its middle, or `off` px along it. */
function portAt(a: Area, s: Side, off: number): Pt {
  if (across(s)) return [s === 'e' ? a.x + a.w : a.x, a.y + a.h / 2 + off];
  return [a.x + a.w / 2 + off, s === 'n' ? a.y : a.y + a.h];
}

/** Drop repeated points and corners on a straight run. */
function clean(pts: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (q && Math.abs(q[0] - p[0]) < 0.6 && Math.abs(q[1] - p[1]) < 0.6) continue;
    const o = out[out.length - 2];
    if (q && o && ((Math.abs(o[0] - q[0]) < 0.6 && Math.abs(q[0] - p[0]) < 0.6) || (Math.abs(o[1] - q[1]) < 0.6 && Math.abs(q[1] - p[1]) < 0.6))) out.pop();
    out.push(p);
  }
  return out;
}

/** The paths from one side to another: straight, one elbow, or a run at each of `lanes` between two stubs. */
function pathsBetween(a: Area, b: Area, sa: Side, sb: Side, offA: number, offB: number, lanesX: readonly number[], lanesY: readonly number[]): Pt[][] {
  const p = portAt(a, sa, offA);
  const q = portAt(b, sb, offB);
  if (across(sa) !== across(sb)) return [clean(across(sa) ? [p, [q[0], p[1]], q] : [p, [p[0], q[1]], q])];
  if (across(sa) && Math.abs(p[1] - q[1]) < 0.6) return [[p, q]];
  if (!across(sa) && Math.abs(p[0] - q[0]) < 0.6) return [[p, q]];
  return across(sa)
    ? lanesX.map((x) => clean([p, [x, p[1]], [x, q[1]], q]))
    : lanesY.map((y) => clean([p, [p[0], y], [q[0], y], q]));
}

/** A path leaves its box outwards and arrives from outside. */
function leavesWell(pts: Pt[], sa: Side, sb: Side): boolean {
  if (pts.length < 2) return false;
  const step = (p: Pt, q: Pt, s: Side): boolean => (q[0] - p[0]) * OUT[s][0] + (q[1] - p[1]) * OUT[s][1] >= 12;
  return step(pts[0], pts[1], sa) && step(pts[pts.length - 1], pts[pts.length - 2], sb);
}

export interface LinkScene {
  /** every box on the slide, the link's own two among them */
  boxes: readonly Area[];
  /** chips and labels no line should strike */
  labels: readonly Area[];
  /** paths already drawn; `fan` when they share an end with this one */
  drawn: readonly { pts: readonly Pt[]; fan: boolean }[];
  /** where lines may run */
  area: Area;
  /** the link has a label: a long run then wants room for it beside a box */
  labelled?: boolean;
}

/** Room a label's chip takes beside its line. */
const LABEL_ROOM = 28;

/** What a path costs the reader; under 1 it hits nothing (`WRONG`). */
function costOf(pts: readonly Pt[], a: Area, b: Area, sc: LinkScene): number {
  let c = 0;
  for (const x of sc.boxes) if (crosses(pts, x, x === a || x === b ? 2 : -5)) c += 100;
  for (const l of sc.labels) if (crosses(pts, l, -2)) c += 40;
  if (sc.labelled) for (const x of sc.boxes) if (x !== a && x !== b && crosses(pts, x, -LABEL_ROOM)) c += 3;
  for (const d of sc.drawn) {
    const m = between(pts, d.pts);
    c += m.crossings * 12 + (m.shared > 4 && !d.fan ? 30 : 0);
  }
  for (const [x, y] of pts) if (x < sc.area.x || y < sc.area.y || x > sc.area.x + sc.area.w || y > sc.area.y + sc.area.h) c += 60;
  return c;
}
/** From here a path crosses a box, a label or another line, or lies on one. */
const WRONG = 12;

const SIDES: readonly Side[] = ['e', 's', 'w', 'n'];

/**
 * The path of one link. `asked` is the one the slide states (its `sides`, or
 * the default), kept whenever it crosses nothing; otherwise the cheapest path
 * between any two sides, the asked sides first.
 */
export function choosePath(a: Area, b: Area, asked: Pt[], askedSides: string, sc: LinkScene): Pt[] {
  const first = costOf(asked, a, b, sc);
  if (first < WRONG) return asked;
  const lanes = (k: 'x' | 'y', len: 'w' | 'h'): number[] => {
    const mids = [(a[k] + a[len] / 2 + b[k] + b[len] / 2) / 2];
    // half way between the two, and beside every box
    const [p, q] = a[k] < b[k] ? [a, b] : [b, a];
    if (q[k] > p[k] + p[len]) mids.unshift((p[k] + p[len] + q[k]) / 2);
    for (const x of sc.boxes) mids.push(x[k] - 16, x[k] + x[len] + 16, x[k] - 26, x[k] + x[len] + 26, x[k] - LABEL_ROOM - 2, x[k] + x[len] + LABEL_ROOM + 2);
    return [...new Set(mids.map((v) => Math.round(v * 2) / 2))];
  };
  const lx = lanes('x', 'w');
  const ly = lanes('y', 'h');
  let best = asked;
  let bestCost = first + pathLength(asked) / 400;
  for (const sa of SIDES) {
    for (const sb of SIDES) {
      const kept = askedSides === sa + sb ? 0 : askedSides[0] === sa || askedSides[1] === sb ? 1 : 2;
      for (const [oa, ob] of [[0, 0], [-10, 0], [10, 0], [0, -10], [0, 10], [-10, -10], [10, 10]] as const) {
        for (const pts of pathsBetween(a, b, sa, sb, oa, ob, lx, ly)) {
          if (!leavesWell(pts, sa, sb)) continue;
          const ease = kept + (pts.length - 2) * 1.5 + pathLength(pts) / 400 + (oa || ob ? 0.8 : 0);
          if (ease >= bestCost) continue;
          const c = ease + costOf(pts, a, b, sc);
          if (c < bestCost - 1e-9) { best = pts; bestCost = c; }
        }
      }
    }
  }
  return best;
}

function pathLength(pts: readonly Pt[]): number {
  let s = 0;
  for (let i = 0; i + 1 < pts.length; i++) s += Math.abs(pts[i + 1][0] - pts[i][0]) + Math.abs(pts[i + 1][1] - pts[i][1]);
  return s;
}

/** Do two areas share more than a hair? */
export const overlaps = (a: Area, b: Area, by = 1): boolean =>
  Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > by && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > by;

/**
 * A route drawn at one size, for boxes at another: the same corners, with both
 * ends moved to the middle of the side they leave (where a port is), so the
 * connector stays attached to its boxes. `pts` is already in the new scale.
 */
export function seatedRoute(pts: readonly Pt[], a: Area, b: Area): { sides: [Side, Side]; pts: Pt[] } | null {
  const q = clean(pts.map(([x, y]): Pt => [x, y]));
  if (q.length < 2) return null;
  if (q.some((c, i) => i > 0 && Math.abs(c[0] - q[i - 1][0]) > 0.6 && Math.abs(c[1] - q[i - 1][1]) > 0.6)) return null;
  const sideOf = (p: Pt, r: Pt): Side => (Math.abs(r[0] - p[0]) >= Math.abs(r[1] - p[1]) ? (r[0] > p[0] ? 'e' : 'w') : (r[1] > p[1] ? 's' : 'n'));
  const sa = sideOf(q[0], q[1]);
  const sb = sideOf(q[q.length - 1], q[q.length - 2]);
  const p0 = portAt(a, sa, 0);
  const p1 = portAt(b, sb, 0);
  // the route must really leave the side it points out of
  const off = (p: Pt, port: Pt, s: Side): number => Math.abs(across(s) ? p[0] - port[0] : p[1] - port[1]);
  if (off(q[0], p0, sa) > 3 || off(q[q.length - 1], p1, sb) > 3) return null;
  if (q.length === 2) {
    const k = across(sa) ? 1 : 0;
    if (Math.abs(p0[k] - p1[k]) < 1) return { sides: [sa, sb], pts: [p0, p1] };
    const mid: Pt[] = across(sa) ? [[(p0[0] + p1[0]) / 2, p0[1]], [(p0[0] + p1[0]) / 2, p1[1]]] : [[p0[0], (p0[1] + p1[1]) / 2], [p1[0], (p0[1] + p1[1]) / 2]];
    return { sides: [sa, sb], pts: [p0, ...mid, p1] };
  }
  const out = q.map((c): Pt => [c[0], c[1]]);
  const n = out.length;
  out[0] = p0; out[n - 1] = p1;
  if (across(sa)) out[1][1] = p0[1]; else out[1][0] = p0[0];
  if (across(sb)) out[n - 2][1] = p1[1]; else out[n - 2][0] = p1[0];
  return { sides: [sa, sb], pts: out };
}
