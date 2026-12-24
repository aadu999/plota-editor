/**
 * Semantic tooling built on the embedding vectors: find-by-meaning, smart
 * connect, duplicate detection and semantic grouping.
 *
 * Every function takes a `vectors` lookup so it is pure and testable: the app
 * passes `cachedVector` from `embeddings.ts`, the tests pass a hand-built map.
 * When a vector is missing the code falls back to lexical similarity, so all
 * four features work with no model at all — just less sharply.
 */
import type { Doc, DNode, ID } from '../engine/types';
import { centerOf } from '../engine/types.ts';
import type { Op } from './ops.ts';
import { labelOf, lexicalSimilarity, norm, shorten, tokens } from './text.ts';
import { NON_FLOW, TERMINAL } from './shapeRules.ts';

export type VectorLookup = (text: string) => ArrayLike<number> | undefined;

export interface SemanticOptions {
  vectors?: VectorLookup;
  /** how much a lexical guess is discounted against a real embedding */
  lexicalDiscount?: number;
}

/** Cosine over any array-likes; 0 when either is missing or degenerate. */
export function cos(a: ArrayLike<number> | undefined, b: ArrayLike<number> | undefined): number {
  if (!a || !b || a.length !== b.length || !a.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  if (!na || !nb) return 0;
  return dot / Math.sqrt(na * nb);
}

export interface Scored { score: number; via: 'embedding' | 'lexical' }

/** Similarity of two strings, embedding-first with a lexical fallback. */
export function relate(a: string, b: string, opts: SemanticOptions = {}): Scored {
  const va = opts.vectors?.(a);
  const vb = opts.vectors?.(b);
  if (va && vb) return { score: cos(va, vb), via: 'embedding' };
  return { score: lexicalSimilarity(a, b) * (opts.lexicalDiscount ?? 0.9), via: 'lexical' };
}

// ═════════════════════════════════════════════════ 1. find by meaning
export interface MeaningHit {
  node: DNode;
  score: number;
  via: 'embedding' | 'lexical';
}

/**
 * Rank a document's nodes against a free-text query. Synchronous and safe to
 * call on every keystroke: it only reads vectors that are already cached.
 */
export function findByMeaning(doc: Doc, query: string, opts: SemanticOptions & { limit?: number; min?: number } = {}): MeaningHit[] {
  const q = (query ?? '').trim();
  if (!q) return [];
  const qv = opts.vectors?.(q);
  const min = opts.min ?? 0.08;
  return Object.values(doc.nodes)
    .filter((n) => labelOf(n))
    .map((node) => {
      const l = labelOf(node);
      const nv = opts.vectors?.(l);
      if (qv && nv) return { node, score: cos(qv, nv), via: 'embedding' as const };
      const lex = lexicalSimilarity(q, l);
      const sub = norm(l).includes(norm(q)) ? 0.35 : 0;
      return { node, score: Math.min(1, lex + sub), via: 'lexical' as const };
    })
    .filter((h) => h.score > min)
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.limit ?? 20);
}

// ═════════════════════════════════════════════════ 2. smart connect
export interface ConnectCandidate {
  from: ID;
  to: ID;
  score: number;
  reasons: string[];
  label?: string;
  styleKey?: string;
  ops: Op[];
}

const PROXIMITY_FALLOFF = 420;

/**
 * Rank likely partners for `nodeId` by embedding similarity *and* geometry.
 * Weighting: semantics 0.4, proximity 0.3, alignment 0.2, flow shape 0.1.
 */
export function smartConnect(doc: Doc, nodeId: ID, opts: SemanticOptions & { limit?: number; alignTol?: number } = {}): ConnectCandidate[] {
  const src = doc.nodes[nodeId];
  if (!src) return [];
  const alignTol = opts.alignTol ?? 36;
  const sc = centerOf(src);
  const srcLabel = labelOf(src);
  const linked = new Set<ID>();
  const outCount = new Map<ID, number>();
  const degree = new Map<ID, number>();
  for (const e of Object.values(doc.edges)) {
    const a = e.from.node;
    const b = e.to.node;
    if (a) { degree.set(a, (degree.get(a) ?? 0) + 1); outCount.set(a, (outCount.get(a) ?? 0) + 1); }
    if (b) degree.set(b, (degree.get(b) ?? 0) + 1);
    if (a === nodeId && b) linked.add(b);
    if (b === nodeId && a) linked.add(a);
  }

  const srcTerminal = TERMINAL.has(src.kind);
  const needsBranch = src.kind === 'decision' && (outCount.get(nodeId) ?? 0) < 2;
  const cands: ConnectCandidate[] = [];

  for (const t of Object.values(doc.nodes)) {
    if (t.id === nodeId || t.hidden || t.locked) continue;
    if (linked.has(t.id)) continue;
    if (t.parent === nodeId || src.parent === t.id) continue;
    const reverse = srcTerminal;
    if (!reverse && t.kind === 'start') continue;
    if (reverse && TERMINAL.has(t.kind)) continue;

    const tc = centerOf(t);
    const dx = tc.x - sc.x;
    const dy = tc.y - sc.y;
    const reasons: string[] = [];
    let score = 0;

    const rel = relate(srcLabel, labelOf(t), opts);
    if (srcLabel && labelOf(t)) {
      score += 0.4 * (rel.score > 0.95 ? -0.4 : rel.score);
      if (rel.score > 0.45 && rel.score <= 0.95) {
        reasons.push(rel.via === 'embedding' ? `related meaning (${rel.score.toFixed(2)} cosine)` : 'related wording');
      }
    }

    const dist = Math.hypot(dx, dy);
    score += 0.3 * Math.exp(-dist / PROXIMITY_FALLOFF);

    if (Math.abs(dx) <= alignTol) { score += 0.2; reasons.push('same column'); }
    else if (Math.abs(dy) <= alignTol) { score += 0.16; reasons.push('same row'); }

    if (!reverse && (dy > 12 || dx > 12)) score += 0.06;
    if ((degree.get(t.id) ?? 0) === 0) { score += 0.12; reasons.push('nothing connects to it yet'); }
    if (NON_FLOW.has(t.kind)) score -= 0.25;

    let label: string | undefined;
    let styleKey: string | undefined;
    if (needsBranch && !reverse) {
      // an existing branch — labelled "Yes" or not labelled at all — means the
      // one we are proposing is the negative path
      const used = Object.values(doc.edges).filter((e) => e.from.node === nodeId).map((e) => (e.label ?? '').toLowerCase());
      label = used.length && !used.some((l) => l.startsWith('n') || l.includes('fail')) ? 'No' : 'Yes';
      styleKey = label === 'No' ? 'fail' : 'pass';
      score += 0.15;
      reasons.push('the decision is missing a branch');
    }

    if (score <= 0.08) continue;
    const from = reverse ? t.id : nodeId;
    const to = reverse ? nodeId : t.id;
    cands.push({
      from, to, score: Math.round(score * 1000) / 1000, reasons, label, styleKey,
      ops: [{ op: 'connect', args: { from, to, ...(label ? { label } : {}), ...(styleKey ? { styleKey } : {}) } }],
    });
  }

  return cands.sort((a, b) => b.score - a.score).slice(0, opts.limit ?? 5);
}

// ═════════════════════════════════════════════════ 3. duplicates
export interface DuplicatePair {
  a: ID;
  b: ID;
  score: number;
  via: 'embedding' | 'lexical';
}

/** Every pair of nodes whose labels mean (nearly) the same thing. */
export function duplicatePairs(doc: Doc, opts: SemanticOptions & { threshold?: number } = {}): DuplicatePair[] {
  const nodes = Object.values(doc.nodes).filter((n) => labelOf(n).length >= 3 && !n.hidden);
  const out: DuplicatePair[] = [];
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const rel = relate(labelOf(nodes[i]), labelOf(nodes[j]), opts);
      const thr = opts.threshold ?? (rel.via === 'embedding' ? 0.92 : 0.86);
      if (rel.score <= thr) continue;
      out.push({ a: nodes[i].id, b: nodes[j].id, score: Math.round(rel.score * 1000) / 1000, via: rel.via });
    }
  }
  return out.sort((x, y) => y.score - x.score);
}

// ═════════════════════════════════════════════════ 4. semantic grouping
export interface GroupProposal {
  ids: ID[];
  title: string;
  /** mean pairwise similarity inside the cluster */
  cohesion: number;
  ops: Op[];
}

/**
 * Greedy agglomerative clustering over label meaning, with a geometry bonus so
 * a cluster is only proposed when its members are also near each other. Every
 * proposal becomes a `group_nodes` op.
 */
export function semanticGroups(
  doc: Doc,
  opts: SemanticOptions & { threshold?: number; minSize?: number; maxDistance?: number } = {},
): GroupProposal[] {
  const threshold = opts.threshold ?? 0.55;
  const minSize = opts.minSize ?? 2;
  const maxDistance = opts.maxDistance ?? 700;
  const nodes = Object.values(doc.nodes).filter(
    (n) => !n.hidden && !n.parent && !NON_FLOW.has(n.kind) && labelOf(n).length >= 3,
  );
  if (nodes.length < minSize) return [];

  const clusters: DNode[][] = nodes.map((n) => [n]);
  const pairScore = (a: DNode[], b: DNode[]): number => {
    let total = 0;
    let count = 0;
    for (const x of a) {
      for (const y of b) {
        const rel = relate(labelOf(x), labelOf(y), opts);
        const d = Math.hypot(centerOf(x).x - centerOf(y).x, centerOf(x).y - centerOf(y).y);
        if (d > maxDistance) return -1;
        total += rel.score;
        count++;
      }
    }
    return count ? total / count : 0;
  };

  for (;;) {
    let best = -1;
    let bi = -1;
    let bj = -1;
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const s = pairScore(clusters[i], clusters[j]);
        if (s > best) { best = s; bi = i; bj = j; }
      }
    }
    if (best < threshold || bi < 0) break;
    clusters[bi] = [...clusters[bi], ...clusters[bj]];
    clusters.splice(bj, 1);
  }

  return clusters
    .filter((c) => c.length >= minSize)
    .map((c) => {
      const ids = c.map((n) => n.id);
      const title = clusterTitle(c);
      return {
        ids,
        title,
        cohesion: Math.round(pairScore(c.slice(0, 1), c.slice(1)) * 1000) / 1000,
        ops: [{ op: 'group_nodes' as const, args: { ids, kind: 'group' as const, text: title, padding: 26 } }],
      };
    })
    .sort((a, b) => b.ids.length - a.ids.length);
}

/** The words the cluster shares, else the first label. */
function clusterTitle(cluster: DNode[]): string {
  const counts = new Map<string, number>();
  const stop = new Set(['the', 'a', 'an', 'and', 'or', 'to', 'of', 'in', 'for', 'is', 'are', 'on', 'with']);
  for (const n of cluster) {
    for (const t of new Set(tokens(labelOf(n)))) {
      if (stop.has(t) || t.length < 3) continue;
      counts.set(t, (counts.get(t) ?? 0) + 1);
    }
  }
  const shared = [...counts.entries()]
    .filter(([, c]) => c >= Math.max(2, Math.ceil(cluster.length * 0.6)))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2)
    .map(([w]) => w);
  if (shared.length) return shared.map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
  return shorten(labelOf(cluster[0]) || 'Group', 20);
}
