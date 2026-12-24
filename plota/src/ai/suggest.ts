/**
 * Non-generative diagram intelligence.
 *
 * Everything here is a pure read over a `Doc`; the only side effects live
 * inside the `apply()` closure of a returned `Suggestion`, which writes
 * through the editor store. Embeddings are used opportunistically: if the
 * model is not loaded the same code paths run on lexical similarity.
 */
import type { Doc, DNode, DEdge, ID, ShapeKind, Suggestion } from '../engine/types';
import { centerOf } from '../engine/types';
import { useEditor } from '../engine/store';
import { cachedVector, cosine, embed, isReady } from './embeddings';
import { EXEMPLARS, EXEMPLAR_TEXTS, NON_FLOW, ruleShape } from './shapeRules.ts';
import { connectedShapes, detectStructure, isBlockGrid } from '../layout/structured.ts';

// ───────────────────────────────────────────────── tuning constants
export const TUNING = {
  /** cosine above which two labels count as duplicates */
  dupCosine: 0.92,
  /** lexical fallback threshold for duplicates */
  dupLexical: 0.86,
  /** node centres within this many px count as "same row/column" */
  alignTol: 36,
  /** distance at which the proximity bonus has decayed to ~0.37 */
  proximityFalloff: 420,
  /** how many connection suggestions to return */
  topConnections: 5,
  /** layered layout gaps */
  layout: { hGap: 70, vGap: 90, marginX: 80, marginY: 120 },
} as const;


// ───────────────────────────────────────────────── small helpers
const labelOf = (n: DNode | undefined): string =>
  [n?.text ?? '', n?.body ?? ''].join(' ').replace(/\s+/g, ' ').trim();

const short = (s: string, n = 28): string =>
  s.length <= n ? s : s.slice(0, n - 1).trimEnd() + '…';

const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();

const tokens = (s: string): string[] => norm(s).split(' ').filter(Boolean);

/** Dice coefficient over word tokens + character bigrams. 0..1, no model needed. */
export function lexicalSimilarity(a: string, b: string): number {
  const ta = new Set(tokens(a));
  const tb = new Set(tokens(b));
  if (!ta.size || !tb.size) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  const word = (2 * inter) / (ta.size + tb.size);

  const grams = (s: string): Set<string> => {
    const n = norm(s).replace(/ /g, '');
    const out = new Set<string>();
    for (let i = 0; i < n.length - 1; i++) out.add(n.slice(i, i + 2));
    return out;
  };
  const ga = grams(a);
  const gb = grams(b);
  let gi = 0;
  for (const g of ga) if (gb.has(g)) gi++;
  const char = ga.size && gb.size ? (2 * gi) / (ga.size + gb.size) : 0;

  return 0.6 * word + 0.4 * char;
}

/**
 * Semantic similarity of two labels. Uses cached embedding vectors when the
 * model is warm, otherwise lexical similarity (scaled down slightly so a
 * lexical guess never outranks a real embedding match).
 */
export function similarity(a: string, b: string): number {
  const va = cachedVector(a);
  const vb = cachedVector(b);
  if (va && vb) return cosine(va, vb);
  return lexicalSimilarity(a, b) * 0.9;
}

/** True when both labels have live embeddings (so thresholds can be strict). */
function bothEmbedded(a: string, b: string): boolean {
  return !!cachedVector(a) && !!cachedVector(b);
}

/** Pre-compute embeddings for every node label so the sync helpers are smart. */
export async function warmup(doc: Doc, extra: string[] = []): Promise<boolean> {
  const texts = [
    ...Object.values(doc.nodes).map(labelOf).filter(Boolean),
    ...EXEMPLAR_TEXTS,
    ...extra,
  ];
  if (!texts.length) return isReady();
  const res = await embed(texts);
  return res.length > 0;
}

// ───────────────────────────────────────────────── graph view
export interface Graph {
  ids: ID[];
  out: Map<ID, DEdge[]>;
  in: Map<ID, DEdge[]>;
  /** undirected neighbour set */
  adj: Map<ID, Set<ID>>;
  degree: Map<ID, number>;
}

export function graphOf(doc: Doc): Graph {
  const ids = Object.keys(doc.nodes);
  const out = new Map<ID, DEdge[]>();
  const inn = new Map<ID, DEdge[]>();
  const adj = new Map<ID, Set<ID>>();
  const degree = new Map<ID, number>();
  ids.forEach((id) => {
    out.set(id, []);
    inn.set(id, []);
    adj.set(id, new Set());
    degree.set(id, 0);
  });
  for (const e of Object.values(doc.edges)) {
    const a = e.from.node;
    const b = e.to.node;
    if (a && out.has(a)) {
      out.get(a)!.push(e);
      degree.set(a, (degree.get(a) ?? 0) + 1);
    }
    if (b && inn.has(b)) {
      inn.get(b)!.push(e);
      degree.set(b, (degree.get(b) ?? 0) + 1);
    }
    if (a && b && adj.has(a) && adj.has(b)) {
      adj.get(a)!.add(b);
      adj.get(b)!.add(a);
    }
  }
  return { ids, out, in: inn, adj, degree };
}

const connected = (g: Graph, a: ID, b: ID): boolean => !!g.adj.get(a)?.has(b);

// ═════════════════════════════════════════════════ 1. connections
interface Candidate {
  target: ID;
  score: number;
  reasons: string[];
  reverse: boolean;
}

/**
 * Rank likely partners for `nodeId` using topology, geometry, label semantics
 * and flow heuristics. Each suggestion's `apply()` calls `addEdge`.
 */
export function suggestConnections(doc: Doc, nodeId: ID): Suggestion[] {
  const src = doc.nodes[nodeId];
  if (!src) return [];
  const g = graphOf(doc);
  const outs = g.out.get(nodeId) ?? [];
  const ins = g.in.get(nodeId) ?? [];
  const sc = centerOf(src);
  const srcLabel = labelOf(src);

  // ── flow heuristics for the source node
  const needsBranches = src.kind === 'decision' && outs.length < 2;
  const branchLabels = missingBranchLabels(outs);
  const startNeedsOut = (src.kind === 'start') && outs.length === 0;
  const endNeedsIn = (src.kind === 'end' || src.kind === 'stop') && ins.length === 0;
  const terminal = src.kind === 'end' || src.kind === 'stop';

  const cands: Candidate[] = [];

  for (const tid of g.ids) {
    if (tid === nodeId) continue;
    const t = doc.nodes[tid];
    if (!t || t.hidden || t.locked) continue;
    if (connected(g, nodeId, tid)) continue;
    if (t.parent === nodeId || src.parent === tid) continue;

    const reverse = endNeedsIn || (terminal && !endNeedsIn);
    // a start never takes an incoming edge; a terminator never emits one
    if (!reverse && t.kind === 'start') continue;
    if (reverse && (t.kind === 'end' || t.kind === 'stop')) continue;
    const tc = centerOf(t);
    const reasons: string[] = [];
    let score = 0;

    // topology: prefer nodes that are under-connected
    const deg = g.degree.get(tid) ?? 0;
    if (deg === 0) {
      score += 0.18;
      reasons.push('target is unconnected');
    } else if (deg === 1) {
      score += 0.08;
    }

    // geometry: same row / column
    const dx = tc.x - sc.x;
    const dy = tc.y - sc.y;
    if (Math.abs(dy) <= TUNING.alignTol) {
      score += 0.22;
      reasons.push('same row');
    } else if (Math.abs(dx) <= TUNING.alignTol) {
      score += 0.24;
      reasons.push('same column');
    }

    // geometry: proximity
    const dist = Math.hypot(dx, dy);
    const prox = Math.exp(-dist / TUNING.proximityFalloff);
    score += 0.3 * prox;

    // flow direction: diagrams read down and right
    if (!reverse && (dy > 12 || dx > 12)) score += 0.08;
    if (reverse && (dy < -12 || dx < -12)) score += 0.08;
    if (!reverse && dy < -60) score -= 0.06;

    // semantics
    const tLabel = labelOf(t);
    if (srcLabel && tLabel) {
      const sim = similarity(srcLabel, tLabel);
      // near-identical labels are duplicates, not sequels
      const bonus = sim > 0.95 ? -0.15 : 0.3 * sim;
      score += bonus;
      if (sim > 0.5 && sim <= 0.95) {
        reasons.push(bothEmbedded(srcLabel, tLabel) ? 'related wording (semantic)' : 'related wording');
      }
    }

    // shape sanity
    if (NON_FLOW.has(t.kind)) score -= 0.25;
    if (!reverse && terminal) score -= 0.4;

    if (needsBranches && !reverse) {
      score += 0.2;
      reasons.push(`decision has ${outs.length}/2 branches`);
    }
    if (startNeedsOut) {
      score += 0.2;
      reasons.push('start node has no outgoing edge');
    }
    if (endNeedsIn) {
      score += 0.2;
      reasons.push('terminator has no incoming edge');
    }

    if (score <= 0) continue;
    cands.push({ target: tid, score, reasons, reverse });
  }

  cands.sort((a, b) => b.score - a.score);

  return cands.slice(0, TUNING.topConnections).map((c, i) => {
    const t = doc.nodes[c.target];
    const from = c.reverse ? c.target : nodeId;
    const to = c.reverse ? nodeId : c.target;
    const a = short(labelOf(doc.nodes[from]) || from);
    const b = short(labelOf(doc.nodes[to]) || to);
    // best-ranked candidates take the missing branch labels, in order
    const label = needsBranches && !c.reverse ? branchLabels[i] : undefined;
    const styleKey = label ? (/fail|no|reject/i.test(label) ? 'fail' : 'pass') : undefined;
    return {
      id: `connect:${from}->${to}:${i}`,
      kind: 'connect',
      title: label ? `Connect "${a}" —${label}→ "${b}"` : `Connect "${a}" → "${b}"`,
      detail: c.reasons.length ? c.reasons.join(', ') : `${t.kind} nearby`,
      score: round(c.score),
      apply: () => {
        const st = useEditor.getState();
        const id = st.addEdge({ node: from }, { node: to }, label);
        if (styleKey) st.updateEdge(id, { styleKey }, 'Connect');
      },
    } satisfies Suggestion;
  });
}

/** Which branch labels a decision node is still missing. */
function missingBranchLabels(outs: DEdge[]): string[] {
  const have = outs.map((e) => (e.label ?? '').toLowerCase());
  const wants = ['Pass', 'Fail'];
  return wants.filter((w) => !have.some((h) => h.includes(w.toLowerCase())));
}

// ═════════════════════════════════════════════════ 2. shape inference
/**
 * Guess a shape for a label. Keyword rules first (they encode the house
 * conventions); embeddings against exemplar phrases when nothing fires and
 * the model happens to be warm.
 */
export function inferShape(text: string): ShapeKind {
  const t = (text ?? '').trim();
  if (!t) return 'process';

  const best = ruleShape(t);
  if (best && best.conf >= 0.8) return best.kind;

  const v = cachedVector(t);
  if (v) {
    let bk: ShapeKind = best?.kind ?? 'process';
    let bs = best ? best.conf * 0.6 : 0.42;
    for (const [kind, phrases] of Object.entries(EXEMPLARS) as [ShapeKind, string[]][]) {
      for (const p of phrases) {
        const s = cosine(v, cachedVector(p));
        if (s > bs) {
          bs = s;
          bk = kind;
        }
      }
    }
    return bk;
  }

  return best?.kind ?? 'process';
}

/** Same as `inferShape` but will embed the text (and exemplars) first. */
export async function inferShapeAsync(text: string): Promise<ShapeKind> {
  if (isReady()) await embed([text, ...EXEMPLAR_TEXTS]);
  return inferShape(text);
}

// ═════════════════════════════════════════════════ 3. lint
const overlap = (a: DNode, b: DNode): number => {
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (ox <= 0 || oy <= 0) return 0;
  return (ox * oy) / Math.min(a.w * a.h, b.w * b.h);
};

const selectNode = (...ids: ID[]) => () => {
  useEditor.getState().select({ nodes: ids, edges: [] });
};

const selectEdge = (id: ID) => () => {
  useEditor.getState().select({ nodes: [], edges: [id] });
};

/** Structural lint. Returns issues as suggestions, worst first. */
export function findIssues(doc: Doc): Suggestion[] {
  const g = graphOf(doc);
  const out: Suggestion[] = [];
  const nodes = Object.values(doc.nodes).filter((n) => !n.hidden);

  // ── dangling edge endpoints
  for (const e of Object.values(doc.edges)) {
    const bad: string[] = [];
    const check = (end: DEdge['from'], which: string) => {
      if (end.node) {
        if (!doc.nodes[end.node]) bad.push(`${which} points at a missing node`);
      } else if (!end.point) {
        bad.push(`${which} is not attached to anything`);
      }
    };
    check(e.from, 'source');
    check(e.to, 'target');
    if (bad.length) {
      out.push({
        id: `issue:dangling:${e.id}`,
        kind: 'issue',
        title: `Dangling edge${e.label ? ` "${short(e.label)}"` : ''}`,
        detail: bad.join('; ') + ' — applying deletes the edge.',
        score: 0.95,
        apply: () => {
          useEditor.getState().mutate('Delete dangling edge', (d) => {
            delete d.edges[e.id];
          });
        },
      });
    }
  }

  // ── orphan nodes
  // a sequence actor is connected through its lifeline; a block grid's cells need no arrows
  const connected = connectedShapes(doc);
  for (const n of isBlockGrid(doc) ? [] : nodes) {
    if (NON_FLOW.has(n.kind)) continue;
    if ((g.degree.get(n.id) ?? 0) > 0 || connected.has(n.id)) continue;
    if (n.parent) continue;
    out.push({
      id: `issue:orphan:${n.id}`,
      kind: 'issue',
      title: `"${short(labelOf(n) || n.kind)}" has no connections`,
      detail: 'Orphan node — nothing flows in or out.',
      score: 0.8,
      apply: selectNode(n.id),
    });
  }

  // ── decisions with fewer than two outgoing edges
  for (const n of nodes) {
    if (n.kind !== 'decision') continue;
    const outs = g.out.get(n.id) ?? [];
    if (outs.length >= 2) continue;
    out.push({
      id: `issue:branches:${n.id}`,
      kind: 'issue',
      title: `Decision "${short(labelOf(n) || n.id)}" has ${outs.length} branch${outs.length === 1 ? '' : 'es'}`,
      detail: 'A decision needs at least a pass and a fail path.',
      score: 0.9,
      apply: selectNode(n.id),
    });
  }

  // ── unlabelled edges leaving a decision
  for (const n of nodes) {
    if (n.kind !== 'decision') continue;
    for (const e of g.out.get(n.id) ?? []) {
      if ((e.label ?? '').trim()) continue;
      const target = e.to.node ? doc.nodes[e.to.node] : undefined;
      out.push({
        id: `issue:unlabelled:${e.id}`,
        kind: 'issue',
        title: `Unlabelled branch out of "${short(labelOf(n) || n.id)}"`,
        detail: target ? `Goes to "${short(labelOf(target) || target.kind)}" with no condition.` : 'No condition on the branch.',
        score: 0.7,
        apply: selectEdge(e.id),
      });
    }
  }

  // ── unreachable from any start
  const starts = nodes.filter((n) => n.kind === 'start').map((n) => n.id);
  if (starts.length) {
    const seen = new Set<ID>(starts);
    const queue = [...starts];
    while (queue.length) {
      const cur = queue.shift()!;
      for (const e of g.out.get(cur) ?? []) {
        const nx = e.to.node;
        if (nx && !seen.has(nx)) {
          seen.add(nx);
          queue.push(nx);
        }
      }
    }
    for (const n of nodes) {
      if (seen.has(n.id) || NON_FLOW.has(n.kind) || n.kind === 'start') continue;
      if ((g.degree.get(n.id) ?? 0) === 0) continue; // already reported as orphan
      out.push({
        id: `issue:unreachable:${n.id}`,
        kind: 'issue',
        title: `"${short(labelOf(n) || n.kind)}" is unreachable from a start`,
        detail: 'No directed path from any start node reaches it.',
        score: 0.75,
        apply: selectNode(n.id),
      });
    }
  }

  // ── duplicate / near-duplicate labels
  const labelled = nodes.filter((n) => labelOf(n).length >= 3);
  for (let i = 0; i < labelled.length; i++) {
    for (let j = i + 1; j < labelled.length; j++) {
      const a = labelled[i];
      const b = labelled[j];
      const la = labelOf(a);
      const lb = labelOf(b);
      const embedded = bothEmbedded(la, lb);
      const sim = similarity(la, lb);
      const thr = embedded ? TUNING.dupCosine : TUNING.dupLexical;
      if (sim <= thr) continue;
      out.push({
        id: `issue:dup:${a.id}:${b.id}`,
        kind: 'issue',
        title: `Near-duplicate labels: "${short(la)}" / "${short(lb)}"`,
        detail: `${embedded ? 'Cosine' : 'Lexical'} similarity ${sim.toFixed(2)} — merge or differentiate.`,
        score: round(0.5 + 0.3 * sim),
        apply: selectNode(a.id, b.id),
      });
    }
  }

  // ── geometric overlaps
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      if (a.parent === b.id || b.parent === a.id) continue;
      if (NON_FLOW.has(a.kind) || NON_FLOW.has(b.kind)) continue;
      const ov = overlap(a, b);
      if (ov < 0.12) continue;
      out.push({
        id: `issue:overlap:${a.id}:${b.id}`,
        kind: 'issue',
        title: `"${short(labelOf(a) || a.kind)}" overlaps "${short(labelOf(b) || b.kind)}"`,
        detail: `${Math.round(ov * 100)}% of the smaller node is covered.`,
        score: round(0.45 + 0.3 * ov),
        apply: selectNode(a.id, b.id),
      });
    }
  }

  return out.sort((x, y) => y.score - x.score);
}

// ═════════════════════════════════════════════════ 4. search
export interface SearchHit {
  node: DNode;
  score: number;
  /** how the score was produced */
  via: 'embedding' | 'lexical';
}

/**
 * Rank nodes against a free-text query. Uses embeddings when they load,
 * lexical scoring otherwise. Never throws.
 */
export async function semanticSearch(doc: Doc, query: string, limit = 20): Promise<SearchHit[]> {
  const q = query.trim();
  if (!q) return [];
  const nodes = Object.values(doc.nodes).filter((n) => labelOf(n));

  let qv: Float32Array | undefined;
  if (isReady()) {
    await embed(nodes.map(labelOf));
    const [v] = await embed([q], { asQuery: true, noLoad: true });
    if (v && v.length) qv = v;
  }

  const hits = nodes.map((node) => {
    const l = labelOf(node);
    const nv = qv ? cachedVector(l) : undefined;
    if (qv && nv) return { node, score: cosine(qv, nv), via: 'embedding' as const };
    const lex = lexicalSimilarity(q, l);
    const sub = norm(l).includes(norm(q)) ? 0.35 : 0;
    return { node, score: Math.min(1, lex + sub), via: 'lexical' as const };
  });

  return hits
    .filter((h) => h.score > 0.08)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** Synchronous variant that never downloads anything (cache + lexical only). */
export function semanticSearchSync(doc: Doc, query: string, limit = 20): SearchHit[] {
  const q = query.trim();
  if (!q) return [];
  const qv = cachedVector(q);
  return Object.values(doc.nodes)
    .filter((n) => labelOf(n))
    .map((node) => {
      const l = labelOf(node);
      const nv = qv ? cachedVector(l) : undefined;
      if (qv && nv) return { node, score: cosine(qv, nv), via: 'embedding' as const };
      const lex = lexicalSimilarity(q, l);
      const sub = norm(l).includes(norm(q)) ? 0.35 : 0;
      return { node, score: Math.min(1, lex + sub), via: 'lexical' as const };
    })
    .filter((h) => h.score > 0.08)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

// ═════════════════════════════════════════════════ 5. layout
export interface LayoutPlan {
  /** nodeId → tidied position */
  pos: Map<ID, { x: number; y: number }>;
  ranks: ID[][];
  /** mean px each node moves */
  drift: number;
}

/**
 * Layered (Sugiyama-lite) layout:
 *   1. break cycles with a DFS, rank by longest path from the sources,
 *   2. order each rank by the barycentre of its neighbours,
 *   3. space ranks and nodes evenly.
 */
export function planLayout(doc: Doc): LayoutPlan | null {
  // A sequence diagram or a figure is not a graph to rank: its actors would be
  // re-stacked away from their lifelines and messages (`layout/structured.ts`).
  if (detectStructure(doc)) return null;
  const g = graphOf(doc);
  const ids = g.ids.filter((id) => {
    const n = doc.nodes[id];
    return n && !n.hidden && !NON_FLOW.has(n.kind) && !n.parent;
  });
  if (ids.length < 2) return null;
  const inSet = new Set(ids);

  // forward edges only (drop back edges found by DFS to break cycles)
  const succ = new Map<ID, ID[]>();
  const pred = new Map<ID, ID[]>();
  ids.forEach((id) => {
    succ.set(id, []);
    pred.set(id, []);
  });
  const raw: [ID, ID][] = [];
  for (const e of Object.values(doc.edges)) {
    const a = e.from.node;
    const b = e.to.node;
    if (a && b && a !== b && inSet.has(a) && inSet.has(b)) raw.push([a, b]);
  }

  const colour = new Map<ID, 0 | 1 | 2>();
  const back = new Set<string>();
  const adjRaw = new Map<ID, ID[]>();
  ids.forEach((id) => adjRaw.set(id, []));
  raw.forEach(([a, b]) => adjRaw.get(a)!.push(b));

  const dfs = (start: ID): void => {
    const stack: { id: ID; i: number }[] = [{ id: start, i: 0 }];
    colour.set(start, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const kids = adjRaw.get(top.id)!;
      if (top.i >= kids.length) {
        colour.set(top.id, 2);
        stack.pop();
        continue;
      }
      const nx = kids[top.i++];
      const c = colour.get(nx) ?? 0;
      if (c === 1) back.add(top.id + ' ' + nx);
      else if (c === 0) {
        colour.set(nx, 1);
        stack.push({ id: nx, i: 0 });
      }
    }
  };
  ids.forEach((id) => {
    if ((colour.get(id) ?? 0) === 0) dfs(id);
  });

  for (const [a, b] of raw) {
    if (back.has(a + ' ' + b)) continue;
    if (succ.get(a)!.includes(b)) continue;
    succ.get(a)!.push(b);
    pred.get(b)!.push(a);
  }

  // longest-path ranking over the now-acyclic graph
  const indeg = new Map<ID, number>(ids.map((id) => [id, pred.get(id)!.length]));
  const rank = new Map<ID, number>(ids.map((id) => [id, 0]));
  const queue = ids.filter((id) => (indeg.get(id) ?? 0) === 0);
  const order: ID[] = [];
  while (queue.length) {
    const cur = queue.shift()!;
    order.push(cur);
    for (const nx of succ.get(cur)!) {
      rank.set(nx, Math.max(rank.get(nx) ?? 0, (rank.get(cur) ?? 0) + 1));
      indeg.set(nx, (indeg.get(nx) ?? 1) - 1);
      if ((indeg.get(nx) ?? 0) === 0) queue.push(nx);
    }
  }
  // anything left (defensive: shouldn't happen once cycles are cut)
  for (const id of ids) if (!order.includes(id)) rank.set(id, rank.get(id) ?? 0);

  const maxRank = Math.max(...ids.map((id) => rank.get(id) ?? 0));
  const ranks: ID[][] = Array.from({ length: maxRank + 1 }, () => []);
  ids.forEach((id) => ranks[rank.get(id) ?? 0].push(id));

  // seed the within-rank order with the current x position
  ranks.forEach((r) => r.sort((a, b) => centerOf(doc.nodes[a]).x - centerOf(doc.nodes[b]).x));

  // barycentre sweeps to reduce crossings
  const posIn = (r: ID[]) => new Map<ID, number>(r.map((id, i) => [id, i]));
  for (let sweep = 0; sweep < 4; sweep++) {
    const down = sweep % 2 === 0;
    const seq = down ? ranks.map((_, i) => i) : ranks.map((_, i) => ranks.length - 1 - i);
    for (const ri of seq) {
      const neighbourRank = down ? ranks[ri - 1] : ranks[ri + 1];
      if (!neighbourRank) continue;
      const idx = posIn(neighbourRank);
      const bary = new Map<ID, number>();
      ranks[ri].forEach((id, i) => {
        const ns = (down ? pred.get(id)! : succ.get(id)!).filter((n) => idx.has(n));
        bary.set(id, ns.length ? ns.reduce((s, n) => s + (idx.get(n) ?? 0), 0) / ns.length : i);
      });
      ranks[ri] = [...ranks[ri]].sort((a, b) => (bary.get(a) ?? 0) - (bary.get(b) ?? 0));
    }
  }

  // assign coordinates
  const { hGap, vGap, marginX, marginY } = TUNING.layout;
  const widths = ranks.map((r) => r.reduce((s, id) => s + doc.nodes[id].w, 0) + hGap * Math.max(0, r.length - 1));
  const canvasW = Math.max(doc.width || 0, ...widths.map((w) => w + marginX * 2));
  const pos = new Map<ID, { x: number; y: number }>();
  let y = marginY;
  ranks.forEach((r, ri) => {
    const rowH = Math.max(...r.map((id) => doc.nodes[id].h), 0);
    let x = (canvasW - widths[ri]) / 2;
    for (const id of r) {
      const n = doc.nodes[id];
      pos.set(id, { x: Math.round(x), y: Math.round(y + (rowH - n.h) / 2) });
      x += n.w + hGap;
    }
    y += rowH + vGap;
  });

  let drift = 0;
  pos.forEach((p, id) => {
    const n = doc.nodes[id];
    drift += Math.hypot(p.x - n.x, p.y - n.y);
  });
  drift /= pos.size || 1;

  return { pos, ranks, drift };
}

/**
 * A single suggestion that rewrites every position in one history entry.
 * Returns `null` when the diagram is already tidy or too small to matter.
 */
export function suggestLayout(doc: Doc): Suggestion | null {
  const plan = planLayout(doc);
  if (!plan || plan.drift < 8) return null;
  const score = round(Math.min(0.95, 0.35 + plan.drift / 900));
  return {
    id: 'layout:layered',
    kind: 'layout',
    title: `Tidy into ${plan.ranks.length} layer${plan.ranks.length === 1 ? '' : 's'}`,
    detail: `Layered top-down layout; ${plan.pos.size} nodes move ${Math.round(plan.drift)}px on average.`,
    score,
    apply: () => {
      useEditor.getState().mutate('AI tidy layout', (d) => {
        plan.pos.forEach((p, id) => {
          const n = d.nodes[id];
          if (n && !n.locked) {
            n.x = p.x;
            n.y = p.y;
          }
        });
      });
    },
  };
}

// ═════════════════════════════════════════════════ misc
function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Everything the side panel usually wants at once. */
export function analyse(doc: Doc, focusNode?: ID): Suggestion[] {
  const out: Suggestion[] = [];
  if (focusNode) out.push(...suggestConnections(doc, focusNode));
  out.push(...findIssues(doc));
  const l = suggestLayout(doc);
  if (l) out.push(l);
  return out.sort((a, b) => b.score - a.score);
}
