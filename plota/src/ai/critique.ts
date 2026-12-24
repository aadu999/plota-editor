/**
 * "Improve this diagram" — a rule-based design and layout critique.
 *
 * Every check in this file is deterministic and needs no model: overlaps,
 * inconsistent sizing, near-miss alignment, crossing connectors, unlabelled
 * decision branches, terminology drift, contrast, and shapes whose kind
 * contradicts their wording. Each finding carries a *validated op plan*, so the
 * UI can apply exactly one finding, preview it, and undo it in one step.
 *
 * Four checks are editorial rather than geometric (rules 13–16, after the
 * open-source `diagram-design` skill via `designGuide.ts`): the complexity
 * budget with an overview + detail split, the remove/merge test, connector
 * labels over 14 characters, and more than two accented shapes. They carry no
 * ops: each is a human decision.
 *
 * The linguistic judgements a model is genuinely better at (is this label
 * vague? is this the same concept under two names?) live in `copilot.ts`, and
 * arrive as extra findings of the same shape.
 */
import type { Doc, DEdge, DNode, ID, ShapeKind, Vec } from '../engine/types';
import { centerOf } from '../engine/types.ts';
import type { Op } from './ops.ts';
import {
  caseStyleOf, applyCase, contrastRatio, labelOf, lexicalSimilarity, readableTextColor,
  shorten, stripTrailingPunctuation,
} from './text.ts';
import { isQuestionLike, NON_FLOW, ruleShape, TERMINAL } from './shapeRules.ts';
import { budgetAdvice, emphasised, focalCandidates, mergeCandidates, shortConnectorLabel } from './designGuide.ts';
import { DESIGN_RULES } from '../layout/designRules.ts';
import { connectedShapes, isBlockGrid } from '../layout/structured.ts';
import { frameCovers } from '../layout/frameCover.ts';

export type Severity = 'high' | 'medium' | 'low';

export interface Finding {
  id: string;
  /** stable rule id — also the MCP-facing name of the check */
  rule: string;
  severity: Severity;
  title: string;
  detail: string;
  /** nodes/edges the finding is about, for select-and-centre */
  nodes: ID[];
  edges: ID[];
  /** the fix; empty when the finding needs a human decision */
  ops: Op[];
  /** what the fix will do, in one line */
  fix?: string;
  /** true when a model produced this finding */
  fromModel?: boolean;
}

export interface CritiqueOptions {
  /** px tolerance for "these were meant to line up" */
  alignTol?: number;
  /** cosine/lexical similarity above which two labels are near-duplicates */
  dupThreshold?: number;
  /** optional semantic similarity (embeddings); falls back to lexical */
  similarity?: (a: string, b: string) => number;
  /** skip these rule ids */
  disable?: string[];
}

const DEFAULTS = { alignTol: 24, dupThreshold: 0.86 };

/** Shapes sized to the members they list: never "a different size" from their siblings. */
const CONTENT_SIZED: ReadonlySet<string> = new Set(['umlClass', 'umlInterface', 'erdEntity', 'erdWeakEntity']);
/**
 * Diagram types whose steps are a chain or a tree by design: a journey's and a
 * timeline's cards, and a mind map's branch with one leaf, are never "two
 * steps to merge".
 */
const CHAINED_KINDS: ReadonlySet<unknown> = new Set(['journey', 'timeline', 'mindmap']);

// ───────────────────────────────────────────────── helpers
const visible = (doc: Doc): DNode[] => Object.values(doc.nodes).filter((n) => !n.hidden);
const flowNodes = (doc: Doc): DNode[] => visible(doc).filter((n) => !NON_FLOW.has(n.kind));

const overlapRatio = (a: DNode, b: DNode): number => {
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (ox <= 0 || oy <= 0) return 0;
  return (ox * oy) / Math.min(a.w * a.h, b.w * b.h);
};

const outEdges = (doc: Doc, id: ID): DEdge[] => Object.values(doc.edges).filter((e) => e.from.node === id);

/** Resolved fill/text colour for a node (theme + per-node override). */
function colorsOf(doc: Doc, n: DNode): { fill?: string; color?: string } {
  const base = doc.theme.node[n.styleKey ?? n.kind] ?? doc.theme.node[n.kind] ?? {};
  return {
    fill: n.style?.fill ?? base.fill,
    color: n.style?.color ?? base.color,
  };
}

function segIntersect(p1: Vec, p2: Vec, p3: Vec, p4: Vec): boolean {
  const d = (a: Vec, b: Vec, c: Vec): number => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  const d1 = d(p3, p4, p1);
  const d2 = d(p3, p4, p2);
  const d3 = d(p1, p2, p3);
  const d4 = d(p1, p2, p4);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** Domain synonym clusters — the first entry is the preferred term. */
export const TERM_CLUSTERS: string[][] = [
  ['validate', 'verify', 'check'],
  ['approve', 'authorise', 'authorize', 'sign-off', 'signoff'],
  ['delete', 'remove', 'purge'],
  ['create', 'generate', 'produce'],
  ['send', 'transmit', 'dispatch'],
  ['store', 'save', 'persist'],
  ['customer', 'client', 'user'],
  ['device', 'unit', 'asset'],
  ['request', 'ticket', 'case'],
  ['reject', 'decline', 'refuse'],
];

// ───────────────────────────────────────────────── the analyser
/**
 * Inspect a document and return concrete, individually applicable findings,
 * worst first. Pure: no store writes, no model, no throwing.
 */
export function critiqueDoc(doc: Doc, opts: CritiqueOptions = {}): Finding[] {
  const alignTol = opts.alignTol ?? DEFAULTS.alignTol;
  const dupThreshold = opts.dupThreshold ?? DEFAULTS.dupThreshold;
  const sim = opts.similarity ?? lexicalSimilarity;
  const off = new Set(opts.disable ?? []);
  const out: Finding[] = [];
  const push = (f: Finding): void => { if (!off.has(f.rule)) out.push(f); };
  const nodes = flowNodes(doc);
  const docKind = (doc.meta as Record<string, unknown> | undefined)?.kind;

  // ── 1. dangling connectors ────────────────────────────────────
  for (const e of Object.values(doc.edges)) {
    const bad: string[] = [];
    if (e.from.node && !doc.nodes[e.from.node]) bad.push('its source node is gone');
    else if (!e.from.node && !e.from.point) bad.push('its source is not attached');
    if (e.to.node && !doc.nodes[e.to.node]) bad.push('its target node is gone');
    else if (!e.to.node && !e.to.point) bad.push('its target is not attached');
    if (!bad.length) continue;
    push({
      id: `dangling:${e.id}`, rule: 'dangling-edge', severity: 'high',
      title: `Dangling connector${e.label ? ` “${shorten(e.label)}”` : ''}`,
      detail: bad.join(' and ') + '.',
      nodes: [], edges: [e.id],
      ops: [{ op: 'delete_edges', args: { ids: [e.id] } }],
      fix: 'Delete the connector',
    });
  }

  // ── 2. overlapping shapes ─────────────────────────────────────
  for (let i = 0; i < nodes.length; i++) {
    for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i];
      const b = nodes[j];
      if (a.parent === b.id || b.parent === a.id) continue;
      const ov = overlapRatio(a, b);
      if (ov < 0.06) continue;
      // move the later-painted one clear along the axis of least travel
      const dx = (a.x + a.w) - b.x;
      const dy = (a.y + a.h) - b.y;
      const gap = 28;
      const patch = Math.abs(dx) < Math.abs(dy)
        ? { x: Math.round(a.x + a.w + gap) }
        : { y: Math.round(a.y + a.h + gap) };
      push({
        id: `overlap:${a.id}:${b.id}`, rule: 'overlap', severity: ov > 0.4 ? 'high' : 'medium',
        title: `“${shorten(labelOf(a) || a.kind)}” overlaps “${shorten(labelOf(b) || b.kind)}”`,
        detail: `${Math.round(ov * 100)}% of the smaller shape is covered.`,
        nodes: [a.id, b.id], edges: [],
        ops: [{ op: 'update_node', args: { id: b.id, ...patch } }],
        fix: `Move “${shorten(labelOf(b) || b.kind, 20)}” clear`,
      });
    }
  }

  // ── 2b. a frame drawn over a shape that is not in it ─────────
  // (`layout/frameCover.ts`): the reader sees the shape inside a boundary the
  // document says it is outside of. Never a matter of taste: high severity.
  for (const c of frameCovers(doc)) {
    const f = doc.nodes[c.frame], n = doc.nodes[c.node];
    const gap = 28;
    // clear of the frame along the side of least travel
    const moves: { d: number; patch: { x?: number; y?: number } }[] = [
      { d: Math.abs(f.x + f.w + gap - n.x), patch: { x: Math.round(f.x + f.w + gap) } },
      { d: Math.abs(n.x + n.w - (f.x - gap)), patch: { x: Math.round(f.x - gap - n.w) } },
      { d: Math.abs(f.y + f.h + gap - n.y), patch: { y: Math.round(f.y + f.h + gap) } },
      { d: Math.abs(n.y + n.h - (f.y - gap)), patch: { y: Math.round(f.y - gap - n.h) } },
    ];
    const best = moves.reduce((a, b) => (b.d < a.d ? b : a));
    push({
      id: `frame-cover:${f.id}:${n.id}`, rule: 'frame-covers-non-member', severity: 'high',
      title: `Frame “${shorten(labelOf(f) || f.kind)}” is drawn over “${shorten(labelOf(n) || n.kind)}”, which is not in it`,
      detail: 'A shape lying on a frame reads as one of its members. Move it clear of the frame, or make it a member.',
      nodes: [f.id, n.id], edges: [],
      ops: [{ op: 'update_node', args: { id: n.id, ...best.patch } }],
      fix: `Move “${shorten(labelOf(n) || n.kind, 20)}” out of the frame`,
    });
  }

  // ── 3. inconsistent sizing within a shape kind ────────────────
  // A class box and an ER entity are as tall and wide as their members, and a
  // mind map's branches as wide as their words: their sizes differ by design,
  // and "Resize to the modal size" would cut members off.
  const byKind = new Map<ShapeKind, DNode[]>();
  for (const n of docKind === 'mindmap' ? [] : nodes) {
    if (n.kind === 'text' || n.kind === 'image' || n.kind === 'icon' || CONTENT_SIZED.has(n.kind)) continue;
    (byKind.get(n.kind) ?? byKind.set(n.kind, []).get(n.kind)!).push(n);
  }
  for (const [kind, group] of byKind) {
    if (group.length < 3) continue;
    const modal = <K extends 'w' | 'h'>(k: K): number => {
      const counts = new Map<number, number>();
      for (const n of group) counts.set(n[k], (counts.get(n[k]) ?? 0) + 1);
      let best = group[0][k];
      let bestN = 0;
      for (const [v, c] of counts) if (c > bestN || (c === bestN && v > best)) { best = v; bestN = c; }
      return best;
    };
    const mw = modal('w');
    const mh = modal('h');
    const odd = group.filter((n) => Math.abs(n.w - mw) > Math.max(8, mw * 0.12) || Math.abs(n.h - mh) > Math.max(6, mh * 0.15));
    if (!odd.length || odd.length === group.length) continue;
    push({
      id: `sizes:${kind}`, rule: 'inconsistent-size', severity: 'low',
      title: `${odd.length} ${kind} shape${odd.length === 1 ? '' : 's'} ${odd.length === 1 ? 'is' : 'are'} a different size`,
      detail: `Most ${kind} shapes are ${mw}×${mh}; these are not.`,
      nodes: odd.map((n) => n.id), edges: [],
      ops: odd.map((n) => ({ op: 'update_node' as const, args: { id: n.id, w: mw, h: mh } })),
      fix: `Resize to ${mw}×${mh}`,
    });
  }

  // ── 4. near-miss alignment ────────────────────────────────────
  const alignFindings = (axis: 'row' | 'col'): void => {
    const key = (n: DNode): number => (axis === 'row' ? centerOf(n).y : centerOf(n).x);
    const sorted = [...nodes].sort((a, b) => key(a) - key(b));
    let band: DNode[] = [];
    const flush = (): void => {
      if (band.length >= 2) {
        const vals = band.map(key);
        const spread = Math.max(...vals) - Math.min(...vals);
        if (spread > 1 && spread <= alignTol) {
          const ids = band.map((n) => n.id);
          push({
            id: `align:${axis}:${ids.join(',')}`, rule: 'near-miss-alignment', severity: 'low',
            title: `${band.length} shapes are ${Math.round(spread)}px off a shared ${axis === 'row' ? 'row' : 'column'}`,
            detail: `They look aligned but are not: ${band.map((n) => `“${shorten(labelOf(n) || n.kind, 18)}”`).join(', ')}.`,
            nodes: ids, edges: [],
            ops: [{ op: 'align_nodes', args: { ids, mode: axis === 'row' ? 'centerV' : 'centerH' } }],
            fix: axis === 'row' ? 'Align their centres to one row' : 'Align their centres to one column',
          });
        }
      }
      band = [];
    };
    for (const n of sorted) {
      if (!band.length || key(n) - key(band[0]) <= alignTol) band.push(n);
      else { flush(); band = [n]; }
    }
    flush();
  };
  alignFindings('row');
  alignFindings('col');

  // ── 5. crossing connectors ────────────────────────────────────
  const segs = Object.values(doc.edges)
    .filter((e) => e.from.node && e.to.node && doc.nodes[e.from.node] && doc.nodes[e.to.node])
    .map((e) => ({ e, a: centerOf(doc.nodes[e.from.node!]), b: centerOf(doc.nodes[e.to.node!]) }));
  const crossing: [ID, ID][] = [];
  for (let i = 0; i < segs.length; i++) {
    for (let j = i + 1; j < segs.length; j++) {
      const s = segs[i];
      const t = segs[j];
      const shares = new Set([s.e.from.node, s.e.to.node, t.e.from.node, t.e.to.node]).size < 4;
      if (shares) continue;
      if (segIntersect(s.a, s.b, t.a, t.b)) crossing.push([s.e.id, t.e.id]);
    }
  }
  if (crossing.length) {
    push({
      id: 'crossings', rule: 'crossing-connectors', severity: crossing.length > 3 ? 'medium' : 'low',
      title: `${crossing.length} connector crossing${crossing.length === 1 ? '' : 's'}`,
      detail: 'Connectors cross where the shapes could simply be re-ordered. A layered tidy usually removes most of them.',
      nodes: [], edges: [...new Set(crossing.flat())],
      ops: [{ op: 'auto_layout', args: {} }],
      fix: 'Tidy into layers',
    });
  }

  // ── 6. decisions: missing and unlabelled branches ─────────────
  for (const n of nodes) {
    if (n.kind !== 'decision' && n.kind !== 'bpmnGatewayExclusive') continue;
    const outs = outEdges(doc, n.id);
    const labels = outs.map((e) => (e.label ?? '').trim().toLowerCase());
    if (outs.length < 2) {
      const missing = labels.some((l) => /^n|^no|fail/.test(l)) ? 'Yes' : 'No';
      let bid = `branch_${n.id}`;
      let suffix = 2;
      while (doc.nodes[bid]) { bid = `branch_${n.id}_${suffix++}`; }
      push({
        id: `branches:${n.id}`, rule: 'missing-branch', severity: 'high',
        title: `Decision “${shorten(labelOf(n) || n.id)}” has ${outs.length} branch${outs.length === 1 ? '' : 'es'}`,
        detail: `A decision needs at least two outcomes; the “${missing}” path is missing.`,
        nodes: [n.id], edges: outs.map((e) => e.id),
        ops: [
          { op: 'add_node', args: { id: bid, kind: missing === 'No' ? 'stop' : 'process', text: missing === 'No' ? 'Stop' : 'Continue', x: Math.round(n.x + n.w + 90), y: n.y } },
          { op: 'connect', args: { from: n.id, to: bid, label: missing, styleKey: missing === 'No' ? 'fail' : 'pass' } },
        ],
        fix: `Add the “${missing}” branch`,
      });
      continue;
    }
    outs.forEach((e, i) => {
      if ((e.label ?? '').trim()) return;
      const taken = new Set(labels.filter(Boolean));
      const want = taken.has('yes') ? 'No' : i === 0 ? 'Yes' : 'No';
      const target = e.to.node ? doc.nodes[e.to.node] : undefined;
      push({
        id: `unlabelled:${e.id}`, rule: 'unlabelled-branch', severity: 'medium',
        title: `Unlabelled branch out of “${shorten(labelOf(n) || n.id)}”`,
        detail: target ? `It goes to “${shorten(labelOf(target) || target.kind)}” with no condition on it.` : 'No condition on the branch.',
        nodes: [n.id], edges: [e.id],
        ops: [{ op: 'update_edge', args: { id: e.id, label: want, styleKey: want === 'No' ? 'fail' : 'pass' } }],
        fix: `Label it “${want}”`,
      });
    });
  }

  // ── 7. shape kind contradicts the text ────────────────────────
  for (const n of nodes) {
    const text = (n.text ?? '').trim();
    if (!text) continue;
    if (n.kind !== 'decision' && isQuestionLike(text) && !NON_FLOW.has(n.kind) && !TERMINAL.has(n.kind)) {
      push({
        id: `kind:${n.id}`, rule: 'shape-contradicts-text', severity: 'medium',
        title: `“${shorten(text)}” is phrased as a question but drawn as a ${n.kind}`,
        detail: 'A step that asks something should be a decision diamond.',
        nodes: [n.id], edges: [],
        ops: [{ op: 'morph_node', args: { id: n.id, kind: 'decision' } }],
        fix: 'Make it a decision',
      });
      continue;
    }
    if (n.kind === 'decision' && !isQuestionLike(text) && outEdges(doc, n.id).length < 2) {
      push({
        id: `kind:${n.id}`, rule: 'shape-contradicts-text', severity: 'low',
        title: `Decision “${shorten(text)}” does not ask anything`,
        detail: 'It reads as an action, not a question, and has fewer than two outcomes.',
        nodes: [n.id], edges: [],
        ops: [{ op: 'morph_node', args: { id: n.id, kind: 'process' } }],
        fix: 'Make it a process step',
      });
      continue;
    }
    const rule = ruleShape(text);
    if (rule && rule.conf >= 0.85 && rule.kind !== n.kind && n.kind === 'process') {
      push({
        id: `kind:${n.id}`, rule: 'shape-contradicts-text', severity: 'low',
        title: `“${shorten(text)}” reads like a ${rule.kind}, not a process`,
        detail: `The wording matches the house convention for a ${rule.kind} shape.`,
        nodes: [n.id], edges: [],
        ops: [{ op: 'morph_node', args: { id: n.id, kind: rule.kind } }],
        fix: `Make it a ${rule.kind}`,
      });
    }
  }

  // ── 8. label hygiene: trailing punctuation + case drift ───────
  const labelled = nodes.filter((n) => (n.text ?? '').trim().length >= 3);
  const trailing = labelled.filter((n) => /[.;,]\s*$/.test(n.text ?? ''));
  if (trailing.length) {
    push({
      id: 'punctuation', rule: 'label-punctuation', severity: 'low',
      title: `${trailing.length} label${trailing.length === 1 ? '' : 's'} end${trailing.length === 1 ? 's' : ''} in punctuation`,
      detail: 'Diagram labels are not sentences; the trailing stop is noise.',
      nodes: trailing.map((n) => n.id), edges: [],
      ops: trailing.map((n) => ({ op: 'update_node' as const, args: { id: n.id, text: stripTrailingPunctuation(n.text ?? '') } })),
      fix: 'Strip the trailing punctuation',
    });
  }
  // a service tile carries a product's name, whose capitals are not a style ("Aurora Postgres")
  const cased = labelled.filter((n) => n.kind !== 'cloudTile');
  if (cased.length >= 4) {
    const styles = new Map<string, DNode[]>();
    for (const n of cased) {
      const s = caseStyleOf(n.text ?? '');
      if (s === 'mixed') continue;
      (styles.get(s) ?? styles.set(s, []).get(s)!).push(n);
    }
    if (styles.size > 1) {
      const ranked = [...styles.entries()].sort((a, b) => b[1].length - a[1].length);
      const [winner, majority] = ranked[0];
      const odd = ranked.slice(1).flatMap(([, ns]) => ns);
      if (majority.length >= 2 && odd.length && odd.length <= majority.length) {
        push({
          id: 'case', rule: 'inconsistent-case', severity: 'low',
          title: `Mixed capitalisation across ${cased.length} labels`,
          detail: `${majority.length} labels are ${winner} case, ${odd.length} ${odd.length === 1 ? 'is' : 'are'} not.`,
          nodes: odd.map((n) => n.id), edges: [],
          ops: odd.map((n) => ({ op: 'update_node' as const, args: { id: n.id, text: applyCase(n.text ?? '', winner as 'title' | 'sentence') } })),
          fix: `Make every label ${winner} case`,
        });
      }
    }
  }

  // ── 9. terminology drift ──────────────────────────────────────
  for (const cluster of TERM_CLUSTERS) {
    const hits = new Map<string, DNode[]>();
    for (const n of labelled) {
      const words: string[] = (n.text ?? '').toLowerCase().match(/[a-z-]+/g) ?? [];
      for (const term of cluster) {
        if (!words.includes(term)) continue;
        const list: DNode[] = hits.get(term) ?? [];
        list.push(n);
        hits.set(term, list);
      }
    }
    if (hits.size < 2) continue;
    const ranked = [...hits.entries()].sort((a, b) => b[1].length - a[1].length);
    const [keep, keepers] = ranked[0];
    const losers = ranked.slice(1);
    const ops: Op[] = [];
    const ids: ID[] = [];
    for (const [term, ns] of losers) {
      for (const n of ns) {
        const re = new RegExp(`\\b${term}\\b`, 'gi');
        const text = (n.text ?? '').replace(re, (m) => (m[0] === m[0].toUpperCase() ? keep[0].toUpperCase() + keep.slice(1) : keep));
        if (text === n.text) continue;
        ops.push({ op: 'update_node', args: { id: n.id, text } });
        ids.push(n.id);
      }
    }
    if (!ops.length) continue;
    push({
      id: `terms:${keep}`, rule: 'inconsistent-terminology', severity: 'medium',
      title: `“${keep}” and “${losers.map(([t]) => t).join('”, “')}” are used for the same thing`,
      detail: `${keepers.length} label${keepers.length === 1 ? '' : 's'} say “${keep}”; ${ids.length} use another word.`,
      nodes: ids, edges: [],
      ops,
      fix: `Use “${keep}” everywhere`,
    });
  }

  // ── 10. near-duplicate labels ─────────────────────────────────
  for (let i = 0; i < labelled.length; i++) {
    for (let j = i + 1; j < labelled.length; j++) {
      const a = labelled[i];
      const b = labelled[j];
      const s = sim(labelOf(a), labelOf(b));
      if (s <= dupThreshold) continue;
      push({
        id: `dup:${a.id}:${b.id}`, rule: 'duplicate-label', severity: s > 0.98 ? 'medium' : 'low',
        title: `Near-duplicate labels: “${shorten(labelOf(a))}” / “${shorten(labelOf(b))}”`,
        detail: `Similarity ${s.toFixed(2)} — merge them or make the difference explicit.`,
        nodes: [a.id, b.id], edges: [],
        ops: [],       // merging is a human decision; `mergeDuplicateOps` builds the plan on request
        fix: undefined,
      });
    }
  }

  // ── 11. contrast ──────────────────────────────────────────────
  for (const n of visible(doc)) {
    if (!(n.text ?? '').trim()) continue;
    const { fill, color } = colorsOf(doc, n);
    const ratio = contrastRatio(color, fill);
    if (ratio === null || ratio >= 4.5) continue;
    const better = readableTextColor(fill);
    push({
      id: `contrast:${n.id}`, rule: 'low-contrast', severity: ratio < 3 ? 'medium' : 'low',
      title: `“${shorten(labelOf(n) || n.kind)}” has ${ratio.toFixed(1)}:1 text contrast`,
      detail: `WCAG AA wants 4.5:1 for body text. ${color ?? 'the text colour'} on ${fill ?? 'the fill'} is below that.`,
      nodes: [n.id], edges: [],
      ops: [{ op: 'update_node', args: { id: n.id, style: { color: better } } }],
      fix: `Set the label colour to ${better}`,
    });
  }

  // ── 12. orphans and unreachable steps (advisory) ──────────────
  // a sequence actor is connected through its lifeline; a block grid's cells need no arrows
  const connected = connectedShapes(doc);
  for (const n of isBlockGrid(doc) ? [] : nodes) {
    if (connected.has(n.id) || n.parent) continue;
    push({
      id: `orphan:${n.id}`, rule: 'orphan', severity: 'medium',
      title: `“${shorten(labelOf(n) || n.kind)}” is not connected to anything`,
      detail: 'Nothing flows in or out of it. Connect it, or delete it if it is a leftover.',
      nodes: [n.id], edges: [],
      ops: [],
      fix: undefined,
    });
  }

  // ── 13–16. editorial design rules (the MIT `diagram-design` skill, via
  // `designGuide.ts`): advisory, no ops — each is a human decision.
  const budget = budgetAdvice(doc);
  if (budget.over) {
    push({
      id: 'budget', rule: 'complexity-budget', severity: budget.shapes > 2 * budget.maxShapes ? 'medium' : 'low',
      title: `${budget.shapes} shapes, ${budget.connectors} connectors — past the ${budget.type} budget of ${budget.maxShapes} / ${budget.maxConnectors}`,
      detail: budget.message,
      nodes: [], edges: [], ops: [], fix: undefined,
    });
  }
  const pairs = CHAINED_KINDS.has(docKind) ? [] : mergeCandidates(doc);
  if (pairs.length && budget.shapes > 4) {
    const [p] = pairs;
    push({
      id: `merge:${pairs.map((x) => `${x.a}+${x.b}`).join(',')}`, rule: 'merge-candidate', severity: 'low',
      title: `${pairs.length} pair${pairs.length === 1 ? '' : 's'} of steps always travel together, e.g. “${shorten(labelOf(doc.nodes[p.a]))}” → “${shorten(labelOf(doc.nodes[p.b]))}”`,
      detail: 'Each pair is one unlabelled connector from a step with no other way out into a step with no other way in. Two shapes that always travel together are usually one idea: merge them, or label the connector with what changes between them.',
      nodes: pairs.flatMap((x) => [x.a, x.b]), edges: pairs.map((x) => x.edge), ops: [], fix: undefined,
    });
  }
  const longLabels = Object.values(doc.edges).filter((e) => [...(e.label ?? '').replace(/\s+/g, ' ').trim()].length > DESIGN_RULES.labelMax);
  if (longLabels.length) {
    const ex = longLabels[0].label!.replace(/\s+/g, ' ').trim();
    push({
      id: 'long-labels', rule: 'long-connector-label', severity: 'low',
      title: `${longLabels.length} connector label${longLabels.length === 1 ? '' : 's'} over ${DESIGN_RULES.labelMax} characters`,
      detail: `A connector label is a verb, a protocol or a condition; the detail belongs in the shape. E.g. “${shorten(ex)}” → “${shortConnectorLabel(ex)}”.`,
      nodes: [], edges: longLabels.map((e) => e.id), ops: [], fix: undefined,
    });
  }
  const loud = emphasised(doc);
  if (loud.length > DESIGN_RULES.focalMax) {
    const pick = focalCandidates(doc);
    push({
      id: 'focal', rule: 'focal-overuse', severity: 'low',
      title: `${loud.length} shapes are accented — the accent works on 1–2`,
      detail: `An accent on every important shape erases the signal. Keep it on the one or two the reader should notice first${pick.length ? ` (e.g. ${pick.map((id) => `“${shorten(labelOf(doc.nodes[id]))}”`).join(' and ')})` : ''} and draw the rest plain.`,
      nodes: loud.map((n) => n.id), edges: [], ops: [], fix: undefined,
    });
  }

  runCloudArchitectureChecks(doc, push);

  const rank: Record<Severity, number> = { high: 0, medium: 1, low: 2 };
  return out.sort((a, b) => rank[a.severity] - rank[b.severity] || a.rule.localeCompare(b.rule));
}

// ───────────────────────────────────────────────── semantic cloud architecture checks (ArkDraw-inspired)
const ARCH_PUBLIC_RE = /\b(user|users|client|clients|browser|internet|public|mobile\s*app|customer|end\s*user)\b/i;
const ARCH_DATA_RE = /\b(rds|postgres|postgresql|mysql|mariadb|aurora|sql\s*db|azure\s*sql|cloud\s*sql|alloydb|dynamo|dynamodb|cosmos|firestore|mongo|mongodb|redis|elasticache|memorystore|database|secrets?\s*manager|key\s*vault|kms|vault)\b/i;
const ARCH_EDGE_RE = /\b(waf|shield|cloud\s*armor|cloudfront|front\s*door|cdn|alb|nlb|elb|load\s*balanc|api\s*gateway|apigee|apim|application\s*gateway|ingress|nginx|gateway|firewall)\b/i;
const ARCH_COMPUTE_RE = /\b(ec2|lambda|ecs|eks|fargate|app\s*service|cloud\s*run|aks|gke|vm|compute|container|server|backend|api)\b/i;
const ARCH_REGION_RE = /\b(region|us-east|us-west|eu-west|eu-central|ap-south|ap-northeast|sa-east|east\s*us|west\s*us|europe)\b/i;
const ARCH_CROSS_REGION_OK_RE = /replic|geo|failover|fail-over|sync|backup|restore|dr\b|disaster|route|routing|traffic|dns|image|pull/i;

function regionAncestorOf(doc: Doc, nodeId: ID): DNode | undefined {
  let cur = doc.nodes[nodeId];
  const seen = new Set<ID>();
  while (cur?.parent && !seen.has(cur.parent)) {
    seen.add(cur.parent);
    const parent = doc.nodes[cur.parent];
    if (!parent) break;
    if (ARCH_REGION_RE.test(labelOf(parent))) return parent;
    cur = parent;
  }
  return undefined;
}

function runCloudArchitectureChecks(doc: Doc, push: (f: Finding) => void): void {
  const allNodes = visible(doc);
  const cloudCount = allNodes.filter((n) => n.kind === 'cloudTile' || Boolean(n.image?.src)).length;
  const hasEdgeGateway = allNodes.some((n) => ARCH_EDGE_RE.test(labelOf(n)));

  const directDbEdges: DEdge[] = [];
  const unguardedIngressEdges: DEdge[] = [];
  const crossRegionEdges: DEdge[] = [];
  const directNodes = new Set<ID>();
  const ingressNodes = new Set<ID>();

  for (const e of Object.values(doc.edges)) {
    if (!e.from.node || !e.to.node) continue;
    const src = doc.nodes[e.from.node];
    const dst = doc.nodes[e.to.node];
    if (!src || !dst) continue;
    const srcLabel = labelOf(src);
    const dstLabel = labelOf(dst);

    if (ARCH_PUBLIC_RE.test(srcLabel) && ARCH_DATA_RE.test(dstLabel)) {
      directDbEdges.push(e);
      directNodes.add(src.id);
      directNodes.add(dst.id);
    } else if (cloudCount >= 4 && !hasEdgeGateway && ARCH_PUBLIC_RE.test(srcLabel) && ARCH_COMPUTE_RE.test(dstLabel)) {
      unguardedIngressEdges.push(e);
      ingressNodes.add(src.id);
      ingressNodes.add(dst.id);
    }

    const rFrom = regionAncestorOf(doc, src.id);
    const rTo = regionAncestorOf(doc, dst.id);
    if (rFrom && rTo && rFrom.id !== rTo.id && !ARCH_CROSS_REGION_OK_RE.test(e.label ?? '')) {
      crossRegionEdges.push(e);
    }
  }

  if (directDbEdges.length) {
    push({
      id: 'arch-public-db', rule: 'arch-public-db', severity: 'high',
      title: 'Public client connects directly to a data store or vault',
      detail: 'Internet/client traffic should terminate at an API gateway, load balancer, or compute tier — never directly at a database, cache, or secret vault.',
      nodes: [...directNodes],
      edges: directDbEdges.map((e) => e.id),
      ops: [], fix: undefined,
    });
  }
  if (unguardedIngressEdges.length) {
    push({
      id: 'arch-missing-edge-waf', rule: 'arch-missing-edge-waf', severity: 'medium',
      title: 'Public traffic hits compute without an edge gateway or WAF',
      detail: 'Consider placing a load balancer, API Gateway, CDN, or WAF in front of public-facing compute services.',
      nodes: [...ingressNodes],
      edges: unguardedIngressEdges.map((e) => e.id),
      ops: [], fix: undefined,
    });
  }
  if (crossRegionEdges.length) {
    push({
      id: 'arch-cross-region-sync', rule: 'arch-cross-region-sync', severity: 'low',
      title: `${crossRegionEdges.length} cross-region link${crossRegionEdges.length === 1 ? '' : 's'} without replication/failover label`,
      detail: 'Links between regions should represent async replication, failover, backup, or DNS routing rather than synchronous request dependencies.',
      nodes: [], edges: crossRegionEdges.map((e) => e.id),
      ops: [], fix: undefined,
    });
  }
}

/**
 * The plan that merges `loser` into `keeper`: every connector is re-pointed,
 * then the duplicate goes. Offered for `duplicate-label` findings on request.
 */
export function mergeDuplicateOps(doc: Doc, keeper: ID, loser: ID): Op[] {
  if (!doc.nodes[keeper] || !doc.nodes[loser] || keeper === loser) return [];
  const ops: Op[] = [];
  for (const e of Object.values(doc.edges)) {
    if (e.from.node === loser && e.to.node === keeper) continue;
    if (e.to.node === loser && e.from.node === keeper) continue;
    if (e.from.node === loser) ops.push({ op: 'update_edge', args: { id: e.id, from: keeper } });
    if (e.to.node === loser) ops.push({ op: 'update_edge', args: { id: e.id, to: keeper } });
  }
  ops.push({ op: 'delete_nodes', args: { ids: [loser] } });
  return ops;
}

/** Every op from every finding that has one, in severity order. */
export const allFixOps = (findings: Finding[]): Op[] => findings.flatMap((f) => f.ops);

/** Group findings by rule for a compact summary line. */
export function critiqueSummary(findings: Finding[]): string {
  if (!findings.length) return 'No layout or wording problems found.';
  const high = findings.filter((f) => f.severity === 'high').length;
  const fixable = findings.filter((f) => f.ops.length).length;
  return `${findings.length} finding${findings.length === 1 ? '' : 's'}`
    + (high ? `, ${high} serious` : '')
    + `, ${fixable} fixable with one click.`;
}
