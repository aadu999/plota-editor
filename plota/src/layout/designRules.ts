/**
 * Editorial design rules, measured — a report beside the review, never in it.
 *
 * The rules are the connector rules, the focal rule and the complexity budget
 * of the open-source `diagram-design` skill (Cathryn Lavery, MIT, 2025:
 * `skills/diagram-design/SKILL.md` §1, §6, §7 and `references/primitives-core.md`,
 * `layout-budget.md`, `style-guide.md`). That project hand-draws SVG and checks
 * its drawings with a geometry linter; Plota lays diagrams out automatically,
 * so the same *principles* are restated here in Plota's own measures and run
 * over what Plota actually draws. No code is taken from it: the thresholds are
 * the published rule values, the measurements are ours (see `PROVENANCE.md`).
 *
 * **Partly scored.** The product owner approved (2026-10-08) a light tier-C
 * weight for some of them in `tools/review/score.mjs` (`DESIGN_TERMS`,
 * `DESIGN_PAGE_TERMS`: fanTight, the 9–12 px parallel band, crossingUnhopped,
 * portNearCorner, tightElbow, labelLong, focalOver); the rest stay a report
 * (`docs/internal/architecture/85-design-rules.md`). The layout compiler's
 * objective does not read them.
 *
 * Pure and type-only imports, so the plain-Node audit (`tools/audit/
 * detectors.mjs`, which feeds it the exported SVG's geometry) and the app and
 * MCP server (`routedMetrics.measureRoutedDesign`, which feed it the routed
 * document) share one statement of every rule.
 */
import type { Doc, DNode, DEdge, Vec } from '../engine/types';

interface Rect { x: number; y: number; w: number; h: number }

/** The published rule values (diagram-design), in px, with the rule they come from. */
export const DESIGN_RULES = {
  /** §6.1: an elbow is a quarter arc of r = 8, r = 6 the minimum in tight layouts */
  elbowMin: 6,
  /** §6.2: a connector label is 14 characters at most */
  labelMax: 14,
  /** §6.2: a visible 6–10 px gap between a label's mask and its connector */
  labelGap: [6, 10] as const,
  /** §6.3: parallel routes at least 12 px apart (closer than 3 px is one track — D10/overlap) */
  parallelMin: 12, parallelFloor: 3, parallelRun: 20,
  /** up to this gap a pair is the review's D1 (doubled line, 3–9 px); over it, the 9–12 px band */
  parallelDoubled: 9,
  /** §6.4: connectors on one face each get their own point, ≥ 12 px apart (8 px on a face under 48 px) */
  fanMin: 12, fanMinSmall: 8, smallFace: 48,
  /** primitives-core rule 1: a port sits at least 8 px from a corner */
  cornerClear: 8,
  /** §5 focal rule: the accent on 1–2 elements (a headline path counts once) */
  focalMax: 2,
  /** §4: corner radius 6–10 at most */
  radiusMax: 10,
  /** a crossing counts as hopped when a hop arc sits this close to it */
  hopNear: 4,
} as const;

/** §7 and layout-budget.md: the complexity budget per visual type. */
export const BUDGETS: Record<DiagramType, { nodes: number; edges: number; note?: string }> = {
  flowchart: { nodes: 9, edges: 12 },
  architecture: { nodes: 9, edges: 12 },
  state: { nodes: 9, edges: 12, note: 'more transitions than states × 2 is likely two state machines' },
  sequence: { nodes: 5, edges: 12, note: '5 lifelines, 12 messages' },
  swimlane: { nodes: 9, edges: 12, note: '5 lanes at most' },
  er: { nodes: 8, edges: 12, note: '8 entities' },
  uml: { nodes: 7, edges: 8, note: '7 classes, 8 relationships' },
  org: { nodes: 12, edges: 12, note: '12 nodes, 4 tiers, 5 direct reports' },
  deployment: { nodes: 6, edges: 8, note: '3 zones, 6 nodes, 8 paths' },
  dependency: { nodes: 9, edges: 14, note: '9 nodes, 14 edges, 4 ranks' },
  diagram: { nodes: 9, edges: 12 },
};

export type DiagramType =
  | 'flowchart' | 'architecture' | 'state' | 'sequence' | 'swimlane' | 'er' | 'uml' | 'org'
  | 'deployment' | 'dependency' | 'diagram';

/** One shape, as the rules need it. */
export interface RuleNode {
  id: string; kind: string; x: number; y: number; w: number; h: number;
  text?: string; parent?: string;
  /** drawn with an accent (focal) treatment */
  emphasis?: boolean;
  /** drawn with a drop shadow */
  shadow?: boolean;
  /** corner radius as drawn */
  radius?: number;
}

/** One connector, as drawn. */
export interface RuleEdge {
  id: string; from?: string; to?: string; label?: string;
  /** the routed polyline (corners at their vertices) */
  pts: Vec[];
  /** the label chip, when the connector has one */
  chip?: Rect | null;
  /** radius of every bend as drawn (0 = a square corner); computed from `pts` when absent */
  corners?: number[];
  /** centres of the crossing hops drawn on this connector */
  hops?: Vec[];
  /** an orthogonal connector (diagonal segments and hops apply); default true */
  orthogonal?: boolean;
  /** a sequence message (lifeline/activation end): only the label rules apply */
  seq?: boolean;
  emphasis?: boolean;
  /** a named bus (`DEdge.bus`): its members leave one point on purpose — one trunk, not a crowded fan */
  bus?: string;
}

export interface RuleInput {
  nodes: RuleNode[];
  edges: RuleEdge[];
  /** the visual type; inferred from the shapes when absent */
  type?: DiagramType;
  /** the exported SVG text, for the accessibility rule */
  svg?: string;
}

export type RuleKey =
  | 'diagonal' | 'tightElbow' | 'labelLong' | 'labelOnLine' | 'labelGapTight' | 'parallelClose'
  | 'crossingUnhopped' | 'fanTight' | 'portNearCorner' | 'focalOver' | 'overBudget' | 'shadow'
  | 'radius' | 'a11y';

/** What each key measures, in words, with the rule it states. */
export const RULE_TEXT: Record<RuleKey, { label: string; rule: string }> = {
  diagonal: { label: 'diagonal segment on an orthogonal connector', rule: '§6.1 orthogonal only' },
  tightElbow: { label: 'elbow tighter than r = 6', rule: '§6.1 r ≈ 8 elbows' },
  labelLong: { label: 'connector label over 14 characters', rule: '§6.2 labels ≤ 14 characters' },
  labelOnLine: { label: 'label chip over its own line', rule: '§6.2 6–10 px gap from the stroke' },
  labelGapTight: { label: 'label chip under 6 px from its line', rule: '§6.2 6–10 px gap from the stroke' },
  parallelClose: { label: 'parallel runs 3–12 px apart', rule: '§6.3 parallel routes ≥ 12 px apart' },
  crossingUnhopped: { label: 'crossing without a hop', rule: '§6.3 a hop at a crossing' },
  fanTight: { label: 'attach points under 12 px apart on one face', rule: '§6.4 fan attach points ≥ 12 px apart' },
  portNearCorner: { label: 'port within 8 px of a corner', rule: 'primitives-core rule 1, ports ≥ 8 px from a corner' },
  focalOver: { label: 'more than 2 accented elements', rule: '§5 focal rule, accent on 1–2 elements' },
  overBudget: { label: 'over the complexity budget', rule: '§7 complexity budget → overview + detail' },
  shadow: { label: 'shape with a drop shadow', rule: '§4 borders, not shadows' },
  radius: { label: 'corner radius over 10 px', rule: '§4 radius ≤ 6–10' },
  a11y: { label: 'SVG without <title>/<desc>/aria-labelledby', rule: '§12 accessible SVG contract' },
};

export const RULE_KEYS = Object.keys(RULE_TEXT) as RuleKey[];

export interface DesignReport {
  type: DiagramType;
  counts: Record<RuleKey, number>;
  /** up to 8 instances per rule, worst first where there is a measure */
  instances: Partial<Record<RuleKey, Record<string, unknown>[]>>;
  budget: { type: DiagramType; nodes: number; edges: number; maxNodes: number; maxEdges: number; over: boolean };
  /** where every labelled connector's chip sits relative to its own line */
  labelGap: { onLine: number; tight: number; ok: number; far: number };
  /**
   * `parallelClose` pairs split by their closest run: `doubled` has a run
   * 3–9 px apart (the review's D1), `band` only runs over 9 and under 12 px —
   * the part of the rule the review's D1 does not already score.
   */
  parallel: { doubled: number; band: number };
  focal: number;
  /** actionable sentences, most useful first; empty when nothing applies */
  advice: string[];
}

// ───────────────────────────────────────────────── geometry
const dist = (a: Vec, b: Vec): number => Math.hypot(a.x - b.x, a.y - b.y);
const r1 = (v: number): number => Math.round(v * 10) / 10;
function segPointDist(p: Vec, a: Vec, b: Vec): number {
  const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy;
  let t = L ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / L : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
const rectDist = (p: Vec, r: Rect): number => {
  const dx = Math.max(r.x - p.x, 0, p.x - (r.x + r.w)), dy = Math.max(r.y - p.y, 0, p.y - (r.y + r.h));
  return Math.hypot(dx, dy);
};
/** Length of segment a→b inside rect r (Liang–Barsky). */
function clipLen(a: Vec, b: Vec, r: Rect): number {
  const x0 = r.x, y0 = r.y, x1 = r.x + r.w, y1 = r.y + r.h;
  if (x1 <= x0 || y1 <= y0) return 0;
  let t0 = 0, t1 = 1;
  const dx = b.x - a.x, dy = b.y - a.y;
  for (const [p, q] of [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]] as [number, number][]) {
    if (p === 0) { if (q < 0) return 0; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return 0; if (t > t0) t0 = t; } else { if (t < t0) return 0; if (t < t1) t1 = t; }
  }
  return t1 > t0 ? (t1 - t0) * Math.hypot(dx, dy) : 0;
}
/** Gap between a segment and a rectangle; 0 when it touches or passes through. */
function segRectGap(a: Vec, b: Vec, r: Rect): number {
  if (clipLen(a, b, r) > 0) return 0;
  const cs = [{ x: r.x, y: r.y }, { x: r.x + r.w, y: r.y }, { x: r.x + r.w, y: r.y + r.h }, { x: r.x, y: r.y + r.h }];
  let d = Math.min(rectDist(a, r), rectDist(b, r));
  for (const c of cs) d = Math.min(d, segPointDist(c, a, b));
  return d;
}
const cross = (o: Vec, a: Vec, b: Vec): number => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
function crossPoint(p: Vec, q: Vec, r: Vec, s: Vec): Vec | null {
  const d1 = cross(r, s, p), d2 = cross(r, s, q), d3 = cross(p, q, r), d4 = cross(p, q, s);
  if (!(((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0)))) return null;
  const t = d1 / (d1 - d2);
  return { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t };
}
interface Run { axis: 'h' | 'v'; c: number; lo: number; hi: number }
function runsOf(pts: Vec[]): Run[] {
  const out: Run[] = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], b = pts[i + 1];
    if (Math.abs(a.y - b.y) < 0.6 && Math.abs(a.x - b.x) > 0.6) out.push({ axis: 'h', c: (a.y + b.y) / 2, lo: Math.min(a.x, b.x), hi: Math.max(a.x, b.x) });
    else if (Math.abs(a.x - b.x) < 0.6 && Math.abs(a.y - b.y) > 0.6) out.push({ axis: 'v', c: (a.x + b.x) / 2, lo: Math.min(a.y, b.y), hi: Math.max(a.y, b.y) });
  }
  return out;
}

/**
 * The radius every bend of a polyline is drawn with, by the rule the router's
 * path builder uses (`roundCorners` / `pathWithJumps` in `engine/routing.ts`):
 * `min(corner, half of each neighbouring segment)`, square under 1.5 px.
 */
export function cornerRadiiOfPolyline(pts: Vec[], corner = 9): number[] {
  const out: number[] = [];
  for (let i = 1; i + 1 < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], c = pts[i + 1];
    const k = Math.abs(cross(a, b, c)) / Math.max(1e-9, dist(a, c));
    if (k < 0.5) continue; // collinear: not a bend
    const r = Math.min(corner, dist(a, b) / 2, dist(b, c) / 2);
    out.push(r > 1.5 ? r : 0);
  }
  return out;
}

/**
 * The radius of every bend as an exported path draws it: a `Q` corner's radius
 * is the run from the point before it to its control point; an `A` that turns
 * the run (a quarter arc) is a bend of its own radius; a turn between two
 * straight commands is a square corner (0). Arcs on a run (the crossing hops)
 * are not bends.
 */
export function cornerRadiiOfPath(d: string): number[] {
  const tok = d.match(/[A-Za-z]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? [];
  const out: number[] = [];
  let i = 0, cmd = '', cur: Vec = { x: 0, y: 0 }, dir: Vec | null = null;
  const n = (): number => parseFloat(tok[i++]);
  const turn = (to: Vec, square: boolean): void => {
    const d2 = { x: to.x - cur.x, y: to.y - cur.y };
    const L = Math.hypot(d2.x, d2.y);
    if (L < 0.3) return;
    const u = { x: d2.x / L, y: d2.y / L };
    if (square && dir && Math.abs(dir.x * u.y - dir.y * u.x) > 0.5) out.push(0);
    dir = u; cur = to;
  };
  while (i < tok.length) {
    if (/[A-Za-z]/.test(tok[i])) cmd = tok[i++];
    if (cmd === 'M') { cur = { x: n(), y: n() }; dir = null; }
    else if (cmd === 'L') turn({ x: n(), y: n() }, true);
    else if (cmd === 'H') turn({ x: n(), y: cur.y }, true);
    else if (cmd === 'V') turn({ x: cur.x, y: n() }, true);
    else if (cmd === 'Q') {
      const c = { x: n(), y: n() }, e = { x: n(), y: n() };
      out.push(r1(dist(cur, c)));
      const L = Math.max(1e-9, dist(c, e));
      dir = { x: (e.x - c.x) / L, y: (e.y - c.y) / L }; cur = e;
    } else if (cmd === 'C') { for (let k = 0; k < 4; k++) n(); cur = { x: n(), y: n() }; dir = null; }
    else if (cmd === 'A') {
      const rx = n(); for (let k = 0; k < 4; k++) n();
      const e = { x: n(), y: n() };
      if (arcIsCorner(cur, e)) {
        out.push(r1(rx));
        // a quarter arc of radius r: chord = r·(u_in + u_out), so u_out = chord / r − u_in
        if (dir && rx > 1e-9) {
          const o: { x: number; y: number } = { x: (e.x - cur.x) / rx - dir.x, y: (e.y - cur.y) / rx - dir.y };
          const L = Math.hypot(o.x, o.y);
          dir = L > 1e-9 ? { x: o.x / L, y: o.y / L } : null;
        } else dir = null;
      }
      cur = e;
    } else if (cmd === 'Z' || cmd === 'z') { /* closed */ }
    else break;
  }
  return out;
}

/**
 * Whether an `A` command from `a` to `b` rounds a bend (its chord runs across
 * both axes) rather than hopping a crossing (its chord lies on the run it
 * interrupts). The router draws rounded corners as quarter arcs and hops as
 * half circles on the run, so the chord's direction tells them apart.
 */
export function arcIsCorner(a: Vec, b: Vec): boolean {
  const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
  return Math.min(dx, dy) > 0.3 * Math.max(dx, dy) && Math.max(dx, dy) > 0.3;
}

/** Centres of the crossing hops in an exported path (`A` arcs between two points on one run). */
export function hopsOfPath(d: string): Vec[] {
  const tok = d.match(/[A-Za-z]|-?\d*\.?\d+(?:e-?\d+)?/g) ?? [];
  const out: Vec[] = [];
  let i = 0, cmd = '', cur: Vec = { x: 0, y: 0 };
  const n = (): number => parseFloat(tok[i++]);
  while (i < tok.length) {
    if (/[A-Za-z]/.test(tok[i])) cmd = tok[i++];
    if (cmd === 'M' || cmd === 'L') cur = { x: n(), y: n() };
    else if (cmd === 'H') cur = { x: n(), y: cur.y };
    else if (cmd === 'V') cur = { x: cur.x, y: n() };
    else if (cmd === 'Q') { n(); n(); cur = { x: n(), y: n() }; }
    else if (cmd === 'C') { for (let k = 0; k < 4; k++) n(); cur = { x: n(), y: n() }; }
    else if (cmd === 'A') {
      for (let k = 0; k < 5; k++) n();
      const e = { x: n(), y: n() };
      // a rounded bend is drawn with an arc too; only an arc on the run is a hop
      if (!arcIsCorner(cur, e)) out.push({ x: (cur.x + e.x) / 2, y: (cur.y + e.y) / 2 });
      cur = e;
    } else if (cmd === 'Z' || cmd === 'z') { /* closed */ }
    else break;
  }
  return out;
}

// ───────────────────────────────────────────────── classification
const FRAME = new Set(['group', 'lane', 'plane', 'pool', 'container', 'fragment', 'bpmnPool', 'bpmnLane']);
const SEQ_END = new Set(['lifeline', 'activation']);
/** shapes whose connectors meet a point (a vertex, a glyph, a dot), not a face */
const POINT_PORTS = new Set([
  'decision', 'junction', 'smallCircle', 'doubleCircle', 'forkBar', 'cloudTile', 'icon', 'image', 'person',
  'actor', 'ellipse', 'triangle', 'text', 'bpmnStart', 'bpmnIntermediate', 'bpmnEnd',
  'bpmnGatewayExclusive', 'bpmnGatewayParallel', 'bpmnGatewayInclusive', 'bpmnGatewayEvent', 'umlActor',
]);

/** The visual type a set of shapes reads as — the budget row that applies. */
export function diagramTypeOf(nodes: Pick<RuleNode, 'kind'>[]): DiagramType {
  const k = new Map<string, number>();
  for (const n of nodes) k.set(n.kind, (k.get(n.kind) ?? 0) + 1);
  const has = (...ks: string[]): number => ks.reduce((s, x) => s + (k.get(x) ?? 0), 0);
  if (has('lifeline', 'activation', 'figLifeline')) return 'sequence';
  if (has('erdEntity', 'erdWeakEntity', 'table')) return 'er';
  if (has('umlClass', 'umlInterface')) return 'uml';
  if (has('lane', 'bpmnLane', 'bpmnPool')) return 'swimlane';
  if (has('netServer', 'netVm', 'netContainer', 'netCluster', 'netRack')) return 'deployment';
  if (has('cloudTile', 'icon')) return 'architecture';
  if (has('decision', 'start', 'end', 'stop', 'bpmnGatewayExclusive')) return 'flowchart';
  return 'diagram';
}

/**
 * Boxes whose corner radius is a style choice. Terminators are pills and
 * stores cylinders by shape, and an icon tile's box is not drawn: the radius
 * rule does not apply to them.
 */
const RECTISH = new Set([
  'process', 'rect', 'card', 'component', 'lane', 'group', 'plane', 'table', 'subroutine', 'gate',
  'bpmnTask', 'bpmnSubprocess', 'umlClass', 'umlInterface', 'umlPackage', 'umlComponent', 'erdEntity',
  'erdWeakEntity', 'netServer', 'netVm', 'netContainer', 'netCluster',
]);

// ───────────────────────────────────────────────── the rules
const CAP = 8;

/** Every rule over one drawing. Pure. */
export function designRules(input: RuleInput): DesignReport {
  const R = DESIGN_RULES;
  const nodes = input.nodes;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const solids = nodes.filter((n) => !FRAME.has(n.kind) && !SEQ_END.has(n.kind));
  const type = input.type ?? diagramTypeOf(nodes);
  const edges = input.edges.filter((e) => e.pts.length >= 2);
  const geo = edges.filter((e) => !e.seq);
  const counts = Object.fromEntries(RULE_KEYS.map((k) => [k, 0])) as Record<RuleKey, number>;
  const instances: DesignReport['instances'] = {};
  const add = (k: RuleKey, it: Record<string, unknown>): void => {
    counts[k]++;
    const l = (instances[k] ??= []);
    if (l.length < CAP) l.push(it);
  };
  const name = (id?: string): string => (id ? (byId.get(id)?.text ?? id).replace(/\s+/g, ' ').trim() || id : '·');
  const lbl = (e: RuleEdge): string => `${name(e.from)} → ${name(e.to)}${e.label ? ` "${e.label}"` : ''}`;

  // §6.1 orthogonal only; elbows r ≈ 8 (r = 6 the floor)
  for (const e of geo) {
    if (e.orthogonal === false) continue;
    for (let i = 0; i + 1 < e.pts.length; i++) {
      const a = e.pts[i], b = e.pts[i + 1];
      if (Math.abs(a.x - b.x) > 1 && Math.abs(a.y - b.y) > 1 && dist(a, b) > 4) {
        add('diagonal', { edge: lbl(e), at: { x: r1(a.x), y: r1(a.y) } }); break;
      }
    }
    const corners = e.corners ?? cornerRadiiOfPolyline(e.pts);
    const tight = corners.filter((r) => r < R.elbowMin);
    if (tight.length) add('tightElbow', { edge: lbl(e), corners: tight.length, smallest: r1(Math.min(...tight)) });
  }

  // §6.2 labels: ≤ 14 characters, a 6–10 px gap from their own line
  const labelGap = { onLine: 0, tight: 0, ok: 0, far: 0 };
  for (const e of edges) {
    const text = (e.label ?? '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    if ([...text].length > R.labelMax) add('labelLong', { edge: lbl(e), chars: [...text].length });
    if (!e.chip || e.seq) continue;
    let gap = Infinity;
    for (let i = 0; i + 1 < e.pts.length; i++) gap = Math.min(gap, segRectGap(e.pts[i], e.pts[i + 1], e.chip));
    if (gap <= 0.5) { labelGap.onLine++; add('labelOnLine', { edge: lbl(e) }); }
    else if (gap < R.labelGap[0]) { labelGap.tight++; add('labelGapTight', { edge: lbl(e), gap: r1(gap) }); }
    else if (gap <= R.labelGap[1]) labelGap.ok++;
    else labelGap.far++;
  }

  // §6.3 parallel routes ≥ 12 px apart; a hop at every crossing
  const runs = new Map(geo.map((e) => [e.id, runsOf(e.pts)]));
  const parallel = { doubled: 0, band: 0 };
  for (let i = 0; i < geo.length; i++) for (let j = i + 1; j < geo.length; j++) {
    const a = geo[i], b = geo[j];
    let best: { gap: number; ov: number } | null = null, doubled = false;
    for (const ra of runs.get(a.id)!) for (const rb of runs.get(b.id)!) {
      if (ra.axis !== rb.axis) continue;
      const gap = Math.abs(ra.c - rb.c), ov = Math.min(ra.hi, rb.hi) - Math.max(ra.lo, rb.lo);
      if (ov <= R.parallelRun || gap < R.parallelFloor || gap >= R.parallelMin) continue;
      if (gap <= R.parallelDoubled) doubled = true;
      if (!best || ov > best.ov) best = { gap, ov };
    }
    if (!best) continue;
    add('parallelClose', { a: lbl(a), b: lbl(b), gap: r1(best.gap), run: r1(best.ov) });
    if (doubled) parallel.doubled++; else parallel.band++;
  }
  const orth = geo.filter((e) => e.orthogonal !== false);
  for (let i = 0; i < orth.length; i++) for (let j = i + 1; j < orth.length; j++) {
    const a = orth[i], b = orth[j];
    const ends = new Set([a.from, a.to]);
    if (ends.has(b.from) || ends.has(b.to)) continue;
    for (let s = 0; s + 1 < a.pts.length; s++) for (let t = 0; t + 1 < b.pts.length; t++) {
      const p = crossPoint(a.pts[s], a.pts[s + 1], b.pts[t], b.pts[t + 1]);
      if (!p) continue;
      const hopped = [...(a.hops ?? []), ...(b.hops ?? [])].some((h) => dist(h, p) <= R.hopNear);
      if (!hopped) add('crossingUnhopped', { a: lbl(a), b: lbl(b), at: { x: r1(p.x), y: r1(p.y) } });
    }
  }

  // §6.4 fan attach points ≥ 12 px apart on one face; ports ≥ 8 px from a corner
  const ends = new Map<string, { p: Vec; e: RuleEdge }[]>();
  for (const e of geo) {
    if (e.from) (ends.get(e.from) ?? ends.set(e.from, []).get(e.from)!).push({ p: e.pts[0], e });
    if (e.to && e.to !== e.from) (ends.get(e.to) ?? ends.set(e.to, []).get(e.to)!).push({ p: e.pts[e.pts.length - 1], e });
  }
  for (const [nid, list] of ends) {
    const n = byId.get(nid);
    if (!n || FRAME.has(n.kind) || SEQ_END.has(n.kind) || POINT_PORTS.has(n.kind)) continue;
    const faces: Record<string, { along: number; e: RuleEdge }[]> = {};
    for (const { p, e } of list) {
      const dl = Math.abs(p.x - n.x), dr = Math.abs(p.x - n.x - n.w), dt = Math.abs(p.y - n.y), db = Math.abs(p.y - n.y - n.h);
      const m = Math.min(dl, dr, dt, db);
      if (m > 3) continue; // not on the box outline (a shaped port)
      const face = m === dl ? 'left' : m === dr ? 'right' : m === dt ? 'top' : 'bottom';
      const vertical = face === 'left' || face === 'right';
      const along = vertical ? p.y - n.y : p.x - n.x;
      const L = vertical ? n.h : n.w;
      (faces[face] ??= []).push({ along, e });
      const fromCorner = Math.min(along, L - along);
      if (L >= 3 * R.cornerClear && fromCorner < R.cornerClear) add('portNearCorner', { node: name(nid), face, fromCorner: r1(fromCorner), edge: lbl(e) });
    }
    for (const [face, ps] of Object.entries(faces)) {
      const L = face === 'left' || face === 'right' ? n.h : n.w;
      const min = L < R.smallFace ? R.fanMinSmall : R.fanMin;
      ps.sort((a, b) => a.along - b.along);
      for (let k = 0; k + 1 < ps.length; k++) {
        const d = ps[k + 1].along - ps[k].along;
        // two members of one bus on its trunk's point: one line leaving, not two crowded ones
        if (d < 1 && ps[k].e.bus && ps[k].e.bus === ps[k + 1].e.bus) continue;
        if (d < min) add('fanTight', { node: name(nid), face, d: r1(d), a: lbl(ps[k].e), b: lbl(ps[k + 1].e) });
      }
    }
  }

  // §5 focal rule: an accented shape is one element; a headline path (accented
  // connectors joined end to end) is one element however many connectors it has
  const accented = edges.filter((e) => e.emphasis);
  const root = new Map<string, string>();
  const find = (x: string): string => { while (root.get(x) !== x) { root.set(x, root.get(root.get(x)!)!); x = root.get(x)!; } return x; };
  for (const e of accented) for (const id of [e.from ?? `·${e.id}a`, e.to ?? `·${e.id}b`]) if (!root.has(id)) root.set(id, id);
  for (const e of accented) root.set(find(e.from ?? `·${e.id}a`), find(e.to ?? `·${e.id}b`));
  const paths = new Set(accented.map((e) => find(e.from ?? `·${e.id}a`))).size;
  const focal = nodes.filter((n) => n.emphasis).length + paths;
  if (focal > R.focalMax) add('focalOver', { focal, nodes: nodes.filter((n) => n.emphasis).map((n) => name(n.id)).slice(0, 6) });

  // §7 complexity budget
  const B = BUDGETS[type];
  const shapeCount = type === 'sequence'
    ? nodes.filter((n) => n.kind === 'actor' || n.kind === 'figActor' || n.kind === 'person').length || solids.length
    : solids.filter((n) => !['note', 'text', 'braceL', 'braceR', 'braces', 'figNote', 'figKey'].includes(n.kind)).length;
  const budget = { type, nodes: shapeCount, edges: edges.length, maxNodes: B.nodes, maxEdges: B.edges, over: shapeCount > B.nodes || edges.length > B.edges };
  if (budget.over) add('overBudget', { ...budget });

  // §4 borders, not shadows; radius ≤ 10
  for (const n of nodes.filter((x) => !SEQ_END.has(x.kind))) {
    if (n.shadow) add('shadow', { node: name(n.id) });
    if (RECTISH.has(n.kind) && (n.radius ?? 0) > R.radiusMax) add('radius', { node: name(n.id), radius: r1(n.radius!) });
  }

  // §12 accessible SVG
  if (input.svg !== undefined && !svgIsAccessible(input.svg)) add('a11y', {});

  return { type, counts, instances, budget, labelGap, parallel, focal, advice: adviceOf(counts, instances, budget, focal, nodes) };
}

/** `role="img"`, a first-child `<title>`, a `<desc>`, and `aria-labelledby` naming both. */
export function svgIsAccessible(svg: string): boolean {
  const open = /<svg\b[^>]*>/.exec(svg);
  if (!open || !/\brole="img"/.test(open[0])) return false;
  const ids = /\baria-labelledby="([^"]+)"/.exec(open[0])?.[1].split(/\s+/) ?? [];
  const after = svg.slice(open.index + open[0].length).trimStart();
  const t = /^<title\b[^>]*\bid="([^"]+)"[^>]*>[^<]+<\/title>/.exec(after);
  const d = /<desc\b[^>]*\bid="([^"]+)"[^>]*>[^<]+<\/desc>/.exec(after);
  return !!t && !!d && ids.includes(t[1]) && ids.includes(d[1]);
}

/** Sections a split could follow: top-level frames with their shape counts. */
function sectionsOf(nodes: RuleNode[]): { name: string; n: number }[] {
  const frames = nodes.filter((n) => FRAME.has(n.kind) && !n.parent && n.kind !== 'fragment');
  const top = (id: string | undefined): string | undefined => {
    let c = id ? nodes.find((x) => x.id === id) : undefined;
    let guard = 0;
    while (c?.parent && guard++ < 50) {
      const p = nodes.find((x) => x.id === c!.parent);
      if (!p) break;
      if (FRAME.has(p.kind) && !p.parent) return p.id;
      c = p;
    }
    return undefined;
  };
  return frames.map((f) => ({ name: (f.text ?? f.id).trim() || f.id, n: nodes.filter((x) => !FRAME.has(x.kind) && top(x.id) === f.id).length }))
    .filter((s) => s.n > 0).sort((a, b) => b.n - a.n);
}

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

function adviceOf(
  c: Record<RuleKey, number>, inst: DesignReport['instances'], budget: DesignReport['budget'], focal: number, nodes: RuleNode[],
): string[] {
  const out: string[] = [];
  if (budget.over) {
    const secs = sectionsOf(nodes);
    const how = secs.length >= 2
      ? `e.g. an overview with one shape per section (${secs.slice(0, 4).map((s) => s.name).join(', ')}${secs.length > 4 ? ', …' : ''}) and a detail diagram per section`
      : 'an overview of the main path, and a detail diagram for the busiest branch';
    out.push(`${plural(budget.nodes, 'shape')} and ${plural(budget.edges, 'connector')} — over the ${budget.type} budget of ${budget.maxNodes} / ${budget.maxEdges}: consider splitting into an overview + detail (${how}). Before splitting, try the remove/merge test: can a shape go, or two that always travel together become one?`);
  }
  if (c.labelLong) {
    const ex = inst.labelLong?.[0]?.edge as string | undefined;
    out.push(`${plural(c.labelLong, 'connector label')} longer than 14 characters${ex ? ` (${ex})` : ''}: shorten each to a verb or a noun phrase of ≤ 14 characters and move the detail into the shape.`);
  }
  if (c.focalOver) out.push(`${focal} accented elements: keep the accent for the 1–2 that are focal (the main integration point, the key decision) and draw the rest plain.`);
  if (c.crossingUnhopped) out.push(`${plural(c.crossingUnhopped, 'crossing')} drawn without a hop: turn edge jumps on (set_export_options{edgeJumps:true}) or reroute so the lines do not cross.`);
  if (c.fanTight) {
    const ex = inst.fanTight?.[0];
    out.push(`${plural(c.fanTight, 'pair')} of connectors attach under 12 px apart on one face${ex ? ` (on ${ex.node})` : ''}: spread the ports (auto_layout, or reroute_edges) so each line is traceable to its own point.`);
  }
  if (c.parallelClose) out.push(`${plural(c.parallelClose, 'pair')} of connectors run 3–12 px apart: reroute them apart (≥ 12 px) or let them share one bus trunk.`);
  if (c.portNearCorner) out.push(`${plural(c.portNearCorner, 'connector')} attach within 8 px of a corner: move the port onto the straight part of the face.`);
  if (c.tightElbow) out.push(`${plural(c.tightElbow, 'connector')} with an elbow tighter than r = 6 (a short jog): straighten the jog or give it room.`);
  if (c.diagonal) out.push(`${plural(c.diagonal, 'orthogonal connector')} with a diagonal segment: reroute it.`);
  if (c.shadow) out.push(`${plural(c.shadow, 'shape')} drawn with a shadow: use the Technical style (borders, not shadows).`);
  if (c.radius) out.push(`${plural(c.radius, 'shape')} with a corner radius over 10 px: use the Technical style (radius 4–6).`);
  if (c.a11y) out.push('The SVG is missing its accessible name: export with a title so <title>, <desc> and aria-labelledby are written.');
  return out;
}

// ───────────────────────────────────────────────── from a document
/** HSL saturation and lightness of a hex colour, or null. */
function sl(c: string | undefined): [number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((c ?? '').trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((x) => x + x).join('') : m[1];
  const v = parseInt(h, 16);
  const [r, g, b] = [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((u) => u / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, l];
  const d = max - min;
  return [l > 0.5 ? d / (2 - max - min) : d / (max + min), l];
}

/**
 * A shape drawn with an accent: the `focal` style key or `meta.focal`, or a
 * per-shape override that paints it in a saturated colour or a heavy stroke
 * — what a reader's eye goes to first. Kind colours from the theme (a green
 * end, an amber decision) are the notation, not an accent.
 */
export function nodeEmphasis(n: DNode): boolean {
  if (n.styleKey === 'focal' || n.meta?.focal === true) return true;
  const s = n.style;
  if (!s) return false;
  const loud = (c: string | undefined): boolean => { const v = sl(c); return !!v && v[0] >= 0.45 && v[1] > 0.2 && v[1] < 0.8; };
  return loud(s.fill) || (loud(s.stroke) && (s.strokeWidth ?? 0) >= 2) || (s.strokeWidth ?? 0) >= 3;
}

/** A connector drawn as the headline: the `accent` style key, `meta.headline`, or a heavy stroke. */
export function edgeEmphasis(e: DEdge): boolean {
  return e.styleKey === 'accent' || e.meta?.headline === true || (e.style?.strokeWidth ?? 0) >= 3;
}

/** The rule input for a document whose routes and chips the caller has measured. */
export function ruleInputOf(
  doc: Pick<Doc, 'nodes' | 'edges' | 'theme'>,
  routes: Record<string, Vec[]>,
  chips: Record<string, Rect | undefined> = {},
  hops: Record<string, Vec[]> = {},
): RuleInput {
  const theme = doc.theme;
  const nodes: RuleNode[] = Object.values(doc.nodes ?? {}).filter((n) => !n.hidden).map((n) => {
    const st = { ...(theme?.node?.[n.styleKey ?? n.kind] ?? theme?.node?.[n.kind] ?? {}), ...(n.style ?? {}) };
    return {
      id: n.id, kind: n.kind, x: n.x, y: n.y, w: n.w, h: n.h, text: n.text, parent: n.parent,
      emphasis: nodeEmphasis(n), shadow: !!st.shadow, radius: st.radius,
    };
  });
  const kinds = new Map(nodes.map((n) => [n.id, n.kind]));
  const edges: RuleEdge[] = Object.values(doc.edges ?? {}).filter((e) => !e.hidden).map((e) => ({
    id: e.id, from: e.from.node, to: e.to.node, label: e.label,
    pts: routes[e.id] ?? [], chip: chips[e.id] ?? null, hops: hops[e.id] ?? [],
    orthogonal: e.routing === 'orthogonal' || e.routing === 'smart' || e.routing === 'elbow' || !e.routing,
    seq: SEQ_END.has(kinds.get(e.from.node ?? '') ?? '') || SEQ_END.has(kinds.get(e.to.node ?? '') ?? ''),
    emphasis: edgeEmphasis(e),
    ...(e.bus ? { bus: e.bus } : {}),
  }));
  return { nodes, edges };
}
