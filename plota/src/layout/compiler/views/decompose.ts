/**
 * Decomposition by sections (A0 Phase 9, PR 9.2): the chart's top-level
 * sections are its clusters (the author drew them; Eades & Feng's clustered
 * graph with the author's clustering). The overview draws each section as
 * one block — a sub-process symbol, its title and its size — beside the
 * loose top-level shapes, and the connectors between them aggregated: one
 * connector per ordered pair, labelled with the original label when it
 * stands for one connector and with the count when it stands for several
 * (TopoLayout's and ASK-GraphView's summary edges). Each detail view draws
 * one section's insides — its nested sections kept as frames, its own
 * `direction` as the view's — and one boundary stub per outside section (or
 * loose shape) and direction: connectors that arrive from it start at an
 * "in" stub, connectors that leave to it end at an "out" stub, so the
 * layered constructors put arrivals on the source side and departures on
 * the sink side. A stub links to the view that draws its shapes.
 *
 * Deterministic: views, nodes and edges in source order.
 */
import { sizeOf, type FlowEdge, type FlowGraphIR, type FlowGroup, type FlowNode } from '../../../io/mermaidFlowchart.ts';
import type { GraphView, ViewLink, ViewSet } from './types.ts';

/** The shape kind of a section block and of a boundary stub: the flowchart's predefined process (a process drawn elsewhere). */
export const BLOCK_KIND = 'subroutine';

const shapeLine = (n: number): string => `${n} ${n === 1 ? 'shape' : 'shapes'}`;
const linksLabel = (n: number): string => `${n} links`;

interface Units {
  /** the top-level section (or loose shape) an id belongs to */
  topOf: (id: string) => string;
  sections: FlowGroup[];
  isSection: (id: string) => boolean;
  /** a unit's title as a reader knows it */
  title: (unit: string) => string;
}

function unitsOf(ir: FlowGraphIR): Units {
  const groups = ir.groups;
  const parentOf = (p: string | null | undefined): string | null => (p && groups.has(p) ? p : null);
  const memo = new Map<string, string>();
  const topOf = (id: string): string => {
    const hit = memo.get(id);
    if (hit) return hit;
    const seen = new Set<string>([id]);
    let cur = id;
    for (;;) {
      const p = groups.has(cur) ? parentOf(groups.get(cur)!.parent) : parentOf(ir.nodes.get(cur)?.parent);
      if (!p || seen.has(p)) break;
      seen.add(p); cur = p;
    }
    memo.set(id, cur);
    return cur;
  };
  const sections = [...groups.values()].filter((g) => !parentOf(g.parent));
  const top = new Set(sections.map((g) => g.id));
  return {
    topOf, sections,
    isSection: (id) => top.has(id),
    title: (u) => (groups.get(u)?.title || ir.nodes.get(u)?.label || u).replace(/\s+/g, ' ').trim(),
  };
}

/** How a chart is decomposed (measured: A0 PR 9.3). */
export interface DecomposeOptions {
  /** one boundary stub per outside section (or loose shape) and direction, or per outside shape */
  stubs: 'section' | 'shape';
  /** overview connectors: as the source drew them (one) and their count (several), or plain with the count alone */
  overview: 'source' | 'counts';
  /** a stub sized with the view's shapes, or by its own label */
  stubSize: 'family' | 'own';
  /**
   * Overview pairs linked both ways: two connectors, one with a head at each
   * end, or both drawings judged on the routed page (measured: A0 §10,
   * Phase 9 follow-ups — merged alone is better on 14 of 29 overviews and
   * worse on 3).
   */
  mutual: 'separate' | 'merged' | 'judged';
}
export const DECOMPOSE: DecomposeOptions = { stubs: 'shape', overview: 'counts', stubSize: 'family', mutual: 'judged' };
let current: DecomposeOptions = DECOMPOSE;
/** Install other decomposition options (tools measure with it; the product never sets it); returns the previous ones. */
export function setDecompose(o: DecomposeOptions): DecomposeOptions { const was = current; current = o; return was; }

/** A section's short name on a stub: its number when it is numbered (`§8`), else its title cut to 28 characters. */
const shortTitle = (t: string): string => { const m = /^(\d+)[.)]\s/.exec(t); return m ? `§${m[1]}` : t.length > 28 ? t.slice(0, 27) + '…' : t; };
const firstLine = (s: string): string => s.split('\n')[0].trim();
/** An overview connector with its count alone: plain, and `×n` when it stands for several. */
const countOnly = (e: FlowEdge): FlowEdge => {
  const n = /^(\d+) links$/.exec(e.label ?? '');
  return { from: e.from, to: e.to, ...(n ? { label: `×${n[1]}` } : {}) };
};

/** A fresh id: `base`, or `base_2`, `base_3`… — never one the view already uses. */
function freshId(base: string, taken: Set<string>): string {
  let id = base, k = 2;
  while (taken.has(id)) id = `${base}_${k++}`;
  taken.add(id);
  return id;
}

/** Edges merged per ordered pair: one stands for itself, several for their count. */
function mergeEdges(list: { from: string; to: string; e: FlowEdge }[]): FlowEdge[] {
  const by = new Map<string, { from: string; to: string; es: FlowEdge[] }>();
  for (const x of list) {
    const k = `${x.from}\u0000${x.to}`;
    const m = by.get(k);
    if (m) m.es.push(x.e); else by.set(k, { from: x.from, to: x.to, es: [x.e] });
  }
  const out: FlowEdge[] = [];
  for (const { from, to, es } of by.values()) {
    if (es.length === 1) { out.push({ ...es[0], from, to }); continue; }
    const labels = [...new Set(es.map((e) => e.label?.trim()).filter((l): l is string => !!l))];
    out.push({ from, to, label: labels.length === 1 && es.every((e) => e.label?.trim() === labels[0]) ? labels[0] : linksLabel(es.length) });
  }
  return out;
}

/** How many source connectors an aggregated one stands for. */
const countOf = (e: FlowEdge): number => Number(/^(?:(\d+) links|×(\d+))$/.exec(e.label ?? '')?.slice(1).find(Boolean) ?? 1);

/**
 * Pairs linked both ways drawn as one connector with a head at each end, in
 * the place of the first one in source order; labelled with the count both
 * stand for when that is more than two, unlabelled otherwise.
 */
function mergeMutual(edges: FlowEdge[]): FlowEdge[] {
  const at = new Map<string, number>();
  edges.forEach((e, i) => at.set(`${e.from}\u0000${e.to}`, i));
  const out: FlowEdge[] = [];
  const gone = new Set<number>();
  edges.forEach((e, i) => {
    if (gone.has(i)) return;
    const j = e.from === e.to ? undefined : at.get(`${e.to}\u0000${e.from}`);
    if (j === undefined) { out.push(e); return; }
    gone.add(j);
    const n = countOf(e) + countOf(edges[j]);
    out.push({ from: e.from, to: e.to, bidirectional: true, ...(n > 2 ? { label: `×${n}` } : {}) });
  });
  return out;
}

/** The overview: sections as blocks, loose top-level shapes as they are, connectors between them aggregated. */
function overviewOf(ir: FlowGraphIR, u: Units, dir: string, title: string, opts: DecomposeOptions): GraphView {
  const nodes = new Map<string, FlowNode>();
  const links = new Map<string, ViewLink>();
  const size = new Map<string, number>();
  for (const n of ir.nodes.values()) {
    if (ir.groups.has(n.id)) continue;
    const t = u.topOf(n.id);
    size.set(t, (size.get(t) ?? 0) + 1);
  }
  for (const g of u.sections) {
    nodes.set(g.id, { id: g.id, kind: BLOCK_KIND, label: `${u.title(g.id)}\n${shapeLine(size.get(g.id) ?? 0)}`, parent: null, classes: [], shaped: true });
    links.set(g.id, { view: `detail:${g.id}`, nodes: [], kind: 'drill' });
  }
  for (const n of ir.nodes.values()) {
    if (ir.groups.has(n.id) || u.topOf(n.id) !== n.id) continue;
    nodes.set(n.id, { ...n, parent: null });
  }
  const list: { from: string; to: string; e: FlowEdge }[] = [];
  for (const e of ir.edges) {
    if (!(ir.nodes.has(e.from) || ir.groups.has(e.from)) || !(ir.nodes.has(e.to) || ir.groups.has(e.to))) continue;
    const a = u.topOf(e.from), b = u.topOf(e.to);
    if (a === b && u.isSection(a)) continue;
    list.push({ from: a, to: b, e });
  }
  const edges = opts.overview === 'counts' ? mergeEdges(list).map(countOnly) : mergeEdges(list);
  const merged = mergeMutual(edges);
  const graph: FlowGraphIR = { nodes, groups: new Map(), edges, classDefs: ir.classDefs, inlineStyles: ir.inlineStyles, warnings: [] };
  return {
    id: 'overview', kind: 'overview', title, section: null, dir,
    graph: { ...graph, edges: opts.mutual === 'merged' ? merged : edges },
    ...(opts.mutual === 'judged' && merged.length < edges.length ? { alt: { ...graph, nodes: new Map([...nodes].map(([k, n]) => [k, { ...n }])), edges: merged } } : {}),
    links, stubs: new Set(),
  };
}

/** One section's detail: its insides, and a stub per outside unit and direction. */
function detailOf(ir: FlowGraphIR, u: Units, s: FlowGroup, dir: string, opts: DecomposeOptions): GraphView {
  const inS = (id: string): boolean => u.topOf(id) === s.id && id !== s.id;
  const lift = (p: string | null): string | null => (p === s.id ? null : p);
  const groups = new Map<string, FlowGroup>();
  for (const g of ir.groups.values()) if (inS(g.id)) groups.set(g.id, { ...g, parent: lift(g.parent) });
  const inner: FlowNode[] = [];
  for (const n of ir.nodes.values()) if (!ir.groups.has(n.id) && inS(n.id)) inner.push({ ...n, parent: lift(n.parent) });
  const taken = new Set<string>([...ir.nodes.keys(), ...ir.groups.keys()]);
  // a stub per outside unit (section or loose shape), or per outside shape, and direction
  const stubIn = new Map<string, { unit: string; id: string }>(), stubOut = new Map<string, { unit: string; id: string }>();
  const targets = new Map<string, Set<string>>();
  const list: { from: string; to: string; e: FlowEdge }[] = [];
  const stub = (side: 'in' | 'out', unit: string, far: string): string => {
    const m = side === 'in' ? stubIn : stubOut;
    const key = opts.stubs === 'shape' ? far : unit;
    let id = m.get(key)?.id;
    if (!id) { id = freshId(`${side === 'in' ? 'from' : 'to'}_${key}`, taken); m.set(key, { unit, id }); targets.set(id, new Set()); }
    targets.get(id)!.add(far);
    return id;
  };
  for (const e of ir.edges) {
    const a = inS(e.from), b = inS(e.to);
    if (a && b) { list.push({ from: e.from, to: e.to, e }); continue; }
    const known = (id: string): boolean => ir.nodes.has(id) || ir.groups.has(id);
    if (!known(e.from) || !known(e.to)) continue;
    if (a && e.to !== s.id) list.push({ from: e.from, to: stub('out', u.topOf(e.to), e.to), e });
    else if (b && e.from !== s.id) list.push({ from: stub('in', u.topOf(e.from), e.from), to: e.to, e });
  }
  const nodes = new Map<string, FlowNode>();
  const links = new Map<string, ViewLink>();
  const stubs = new Set<string>();
  const addStub = ({ unit, id }: { unit: string; id: string }): void => {
    const far = [...targets.get(id)!][0];
    const label = opts.stubs === 'shape' && far !== unit ? `${firstLine(ir.nodes.get(far)?.label ?? far)}\n${shortTitle(u.title(unit))}` : u.title(unit);
    const n: FlowNode = { id, kind: BLOCK_KIND, label, parent: null, classes: [], shaped: true };
    // a stub sized by its own label, not with the view's shapes (`regularSizes` skips a sized node)
    if (opts.stubSize === 'own') n.size = sizeOf(n);
    nodes.set(id, n);
    links.set(id, { view: u.isSection(unit) ? `detail:${unit}` : 'overview', nodes: [...targets.get(id)!].filter((t) => t !== unit || !u.isSection(unit)), kind: 'continue' });
    stubs.add(id);
  };
  // arrivals first and departures last: the source order the layered constructors break ties by
  for (const x of stubIn.values()) addStub(x);
  for (const n of inner) nodes.set(n.id, n);
  for (const x of stubOut.values()) addStub(x);
  return {
    id: `detail:${s.id}`, kind: 'detail', title: u.title(s.id), section: s.id, dir: s.direction ?? dir,
    graph: { nodes, groups, edges: mergeEdges(list), classDefs: ir.classDefs, inlineStyles: ir.inlineStyles, warnings: [] },
    links, stubs,
  };
}

/** The chart as an overview and one detail view per top-level section; null when it has fewer than two sections. */
export function decomposeBySections(ir: FlowGraphIR, dir: string, title = 'Overview', opts: DecomposeOptions = current): ViewSet | null {
  const u = unitsOf(ir);
  if (u.sections.length < 2) return null;
  const views = [overviewOf(ir, u, dir, title, opts), ...u.sections.map((s) => detailOf(ir, u, s, dir, opts))];
  return {
    by: 'sections',
    views,
    source: { shapes: ir.nodes.size, connectors: ir.edges.length, sections: u.sections.length },
  };
}
