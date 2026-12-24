/**
 * Graph features measured on a parsed flowchart before any layout (A0 Phase
 * 9, PR 9.1). Linear in the chart (one Tarjan pass for the cycles, one
 * topological pass for the longest path); no text measurement, so the
 * planner costs nothing next to one routing.
 *
 * The counts the import's bounds read are defined exactly as the import
 * read them before the planner (`shapes` = `ir.nodes.size`; `connectors`
 * = the connectors the document draws; `sections` = top-level subgraphs;
 * `topFrames` / `topItems` as the arrangement passes count them).
 */
import type { FlowGraphIR } from '../../../io/mermaidFlowchart.ts';
import { stronglyConnected } from '../ir/analyze.ts';
import type { GraphFeatures } from './types.ts';

export interface MeasuredFeatures extends GraphFeatures {
  /** top-level items that are frames, as the arrangement passes count them (a shape sharing a frame's id counts too) */
  topFrames: number;
}

const ratio = (a: number, b: number): number => (b ? Math.round((a / b) * 1000) / 1000 : 0);

export function graphFeatures(ir: FlowGraphIR): MeasuredFeatures {
  const groups = ir.groups;
  const parentOf = (p: string | null): string | null => (p && groups.has(p) ? p : null);
  // top-level items exactly as the arrangement passes list them (`childrenOf.get(null)`)
  const top: string[] = [];
  for (const g of groups.values()) if (!parentOf(g.parent)) top.push(g.id);
  for (const n of ir.nodes.values()) if (!parentOf(n.parent)) top.push(n.id);
  const topFrames = top.filter((id) => groups.has(id)).length;
  const sections = [...groups.values()].filter((g) => !g.parent || !groups.has(g.parent)).length;
  let depth = 0;
  for (const g of groups.values()) {
    let d = 1;
    const seen = new Set<string>([g.id]);
    for (let p = parentOf(g.parent); p && !seen.has(p); p = parentOf(groups.get(p)!.parent)) { d++; seen.add(p); }
    depth = Math.max(depth, d);
  }
  // the top-level section (or loose shape) an id belongs to
  const topOf = (id: string): string => {
    const seen = new Set<string>();
    let cur = id;
    for (;;) {
      const p = groups.has(cur) ? parentOf(groups.get(cur)!.parent) : parentOf(ir.nodes.get(cur)?.parent ?? null);
      if (!p || seen.has(p)) return cur;
      seen.add(p); cur = p;
    }
  };
  const exists = (id: string): boolean => ir.nodes.has(id) || groups.has(id);
  const drawn = ir.edges.filter((e) => exists(e.from) && exists(e.to));
  // shapes: nodes that are not frames (a subgraph id used as a shape is drawn as the frame)
  const ids = [...ir.nodes.keys()].filter((id) => !groups.has(id));
  const index = new Map(ids.map((id, i) => [id, i]));
  const succ: number[][] = ids.map(() => []);
  const fan = new Map<string, number>();
  const dirPairs = new Set<string>();
  const topGroupOf = (id: string): string | null => {
    const t = topOf(id);
    return groups.has(t) && !parentOf(groups.get(t)!.parent) ? t : null;
  };
  let labelled = 0, crossSection = 0;
  for (const e of drawn) {
    if (e.label && e.label.trim()) labelled++;
    fan.set(e.from, (fan.get(e.from) ?? 0) + 1);
    if (topOf(e.from) !== topOf(e.to)) crossSection++;
    const ga = topGroupOf(e.from), gb = topGroupOf(e.to);
    if (ga && gb && ga !== gb) {
      dirPairs.add(`${ga}\0${gb}`);
      if (e.bidirectional) dirPairs.add(`${gb}\0${ga}`);
    }
    const a = index.get(e.from), b = index.get(e.to);
    if (a !== undefined && b !== undefined && a !== b) succ[a].push(b);
  }
  const bidiFrames = new Set<string>();
  for (const k of dirPairs) {
    const [a, b] = k.split('\0');
    if (dirPairs.has(`${b}\0${a}`)) { bidiFrames.add(a); bidiFrames.add(b); }
  }
  const sccs = stronglyConnected(ids.length, succ);
  const comp = new Array<number>(ids.length);
  sccs.forEach((c, k) => { for (const v of c) comp[v] = k; });
  let cyclic = 0;
  for (const c of sccs) if (c.length > 1) cyclic += c.length;
  // longest path in shapes through the condensation; Tarjan emits components in reverse
  // topological order, so a component's successors are all finished before it
  const longest = new Array<number>(sccs.length).fill(0);
  for (let k = 0; k < sccs.length; k++) {
    let best = 0;
    for (const v of sccs[k]) for (const w of succ[v]) if (comp[w] !== k) best = Math.max(best, longest[comp[w]]);
    longest[k] = best + sccs[k].length;
  }
  let framed = 0, decisions = 0;
  for (const id of ids) {
    const n = ir.nodes.get(id)!;
    if (parentOf(n.parent)) framed++;
    if (n.kind === 'decision') decisions++;
  }
  const shapes = ir.nodes.size;
  return {
    shapes,
    connectors: drawn.length,
    containers: groups.size,
    sections,
    topFrames,
    topItems: top.length,
    depth,
    density: ratio(drawn.length, shapes),
    cyclic,
    cycleDensity: ratio(cyclic, ids.length),
    maxFanOut: Math.max(0, ...fan.values()),
    longestPath: Math.max(0, ...longest),
    labelled,
    labelDensity: ratio(labelled, drawn.length),
    framed,
    frameDensity: ratio(framed, ids.length),
    decisions,
    crossSection,
    bidirectionalSubgraphs: bidiFrames.size,
  };
}
