/**
 * Editorial design guidance for the copilot — deterministic, no model.
 *
 * The principles are those of the open-source `diagram-design` skill
 * (Cathryn Lavery, MIT, 2025): choose what the reader must understand (a
 * semantic pattern) before the visual type (SKILL.md §3); keep to a
 * complexity budget and split into an overview + detail past it (§7); "the
 * highest-quality move is usually deletion" — the remove/merge test (§1, §9);
 * connector labels of 14 characters or fewer (§6.2); the accent on 1–2 focal
 * elements (§5). They are restated here as Plota rules over a `Doc`; the word
 * lists, scoring and thresholds beyond the published budget values are ours.
 *
 * Used by the prompts (`DESIGN_PROMPT_RULES`), the rule-based critique
 * (`critique.ts`) and the generation notes (`modes.ts`). Pure.
 */
import type { DEdge, DNode, Doc, ID } from '../engine/types';
import { BUDGETS, DESIGN_RULES, diagramTypeOf, nodeEmphasis, type DiagramType } from '../layout/designRules.ts';

/** The rules every generating prompt carries, in the prompts' own register. */
export const DESIGN_PROMPT_RULES = `Design rules (an editorial diagram is done when nothing can be removed):
- Choose the diagram type from what the reader must understand: decisions and branches → flowchart; time-ordered messages between actors → sequence; states and the events between them → state machine; entities, fields and keys → ERD; hand-offs between teams → swimlane; who owns what → org chart; components and the calls between them → architecture.
- Keep to about 9 shapes and 12 connectors. If the subject needs more, draw an overview (one shape per section) and name the section that deserves its own detail diagram.
- Before adding a shape, ask whether it can be removed, or merged with one it always travels with. Every connector must carry information the layout does not already show.
- Connector labels are 14 characters or fewer: a verb, a protocol or a condition ("approve", "HTTPS", "on timeout").
- Emphasise at most two shapes — the one the reader should notice first. Do not colour shapes to say "important".`;

// ───────────────────────────────────────────────── type selection
interface TypeRule { type: DiagramType; pattern: string; words: RegExp; why: string }

/**
 * What the reader must understand → the semantic pattern → the visual type
 * (SKILL.md §3 and `references/semantic-patterns.md`, restated for the types
 * Plota draws). Scored by matches; ties go to the earlier row.
 */
const TYPE_RULES: TypeRule[] = [
  { type: 'sequence', pattern: 'time-ordered messages', why: 'messages between actors in time order', words: /\b(sequence|handshake|request\/response|round[- ]trip|messages?|lifelines?|oauth|token refresh|calls? back|responds?|replies)\b/gi },
  { type: 'state', pattern: 'lifecycle phase map', why: 'one subject moving through states', words: /\b(state machine|states?|status(es)?|lifecycle|transitions?|pending|cancel(l?ed)?|terminal)\b/gi },
  { type: 'er', pattern: 'entities and keys', why: 'entities, fields and relationships', words: /\b(entit(y|ies)|schema|tables?|columns?|foreign keys?|primary keys?|erd|data model|has many|belongs to)\b/gi },
  { type: 'swimlane', pattern: 'cross-functional hand-offs', why: 'hand-offs between owners', words: /\b(swim ?lanes?|hand-?offs?|cross-functional|departments?|raci)\b/gi },
  { type: 'org', pattern: 'ownership', why: 'who owns or reports to whom', words: /\b(org chart|reports? to|ownership|owns?|owners?|escalat(e|ion)|managers?|direct reports)\b/gi },
  { type: 'deployment', pattern: 'placement', why: 'what runs where, behind which boundary', words: /\b(deploy(ment|ed)?|hosts?|vms?|pods?|replicas?|nodes? pool|regions?|availability zones?|subnets?)\b/gi },
  { type: 'dependency', pattern: 'what depends on what', why: 'shared dependencies and cycles', words: /\b(depends on|dependenc(y|ies)|imports?|packages?|modules?|libraries)\b/gi },
  { type: 'architecture', pattern: 'components and connections', why: 'components and the calls between them', words: /\b(architecture|services?|api|gateway|aws|gcp|azure|kubernetes|databases?|queues?|caches?|lambda|s3|frontend|backend|microservices?)\b/gi },
  { type: 'flowchart', pattern: 'decision logic', why: 'steps and the decisions between them', words: /\b(if|decides?|decision|approv(e|al)|reject(ed)?|whether|otherwise|branch(es)?|else|process|steps?|workflow)\b/gi },
];

/** The visual type a request reads as, with the pattern and the reason. */
export function chooseVisualType(text: string): { type: DiagramType; pattern: string; why: string; score: number } {
  let best = { type: 'flowchart' as DiagramType, pattern: 'decision logic', why: 'steps and the decisions between them', score: 0 };
  for (const r of TYPE_RULES) {
    const n = (text.match(r.words) ?? []).length;
    if (n > best.score) best = { type: r.type, pattern: r.pattern, why: r.why, score: n };
  }
  return best;
}

// ───────────────────────────────────────────────── budget and split
const FRAME = new Set(['group', 'lane', 'plane', 'fragment', 'bpmnPool', 'bpmnLane']);
const NON_SHAPE = new Set(['note', 'text', 'lifeline', 'activation', 'braceL', 'braceR', 'braces']);
const visible = (doc: Doc): DNode[] => Object.values(doc.nodes).filter((n) => !n.hidden);
const shapesOf = (doc: Doc): DNode[] => visible(doc).filter((n) => !FRAME.has(n.kind) && !NON_SHAPE.has(n.kind));
const label = (n: DNode | undefined): string => (n?.text ?? '').replace(/\s+/g, ' ').trim() || (n?.id ?? '');

export interface BudgetAdvice {
  type: DiagramType;
  shapes: number; connectors: number; maxShapes: number; maxConnectors: number;
  over: boolean;
  /** the overview: one shape per section, when there are sections */
  overview: string[];
  /** the section that most deserves its own detail diagram */
  detail?: { section: string; shapes: number };
  message: string;
}

/** The section (top-level frame) a shape belongs to. */
function sectionOf(doc: Doc, id: ID): DNode | undefined {
  let c = doc.nodes[id];
  let guard = 0;
  while (c?.parent && guard++ < 50) {
    const p = doc.nodes[c.parent];
    if (!p) return undefined;
    if (FRAME.has(p.kind) && !p.parent) return p;
    c = p;
  }
  return undefined;
}

/** The complexity budget (SKILL.md §7, layout-budget.md) and, past it, the overview + detail split. */
export function budgetAdvice(doc: Doc): BudgetAdvice {
  const type = diagramTypeOf(visible(doc));
  const B = BUDGETS[type];
  const shapes = type === 'sequence'
    ? visible(doc).filter((n) => n.kind === 'actor' || n.kind === 'person').length || shapesOf(doc).length
    : shapesOf(doc).length;
  const connectors = Object.values(doc.edges).filter((e) => !e.hidden).length;
  const over = shapes > B.nodes || connectors > B.edges;
  const count = new Map<string, { node: DNode; n: number }>();
  for (const s of shapesOf(doc)) {
    const sec = sectionOf(doc, s.id);
    if (!sec) continue;
    const c = count.get(sec.id) ?? { node: sec, n: 0 };
    c.n++; count.set(sec.id, c);
  }
  const secs = [...count.values()].sort((a, b) => b.n - a.n);
  const overview = secs.map((s) => label(s.node));
  const detail = secs.length ? { section: label(secs[0].node), shapes: secs[0].n } : undefined;
  let message = `${shapes} shapes and ${connectors} connectors, within the ${type} budget of ${B.nodes} / ${B.edges}.`;
  if (over) {
    message = `${shapes} shapes and ${connectors} connectors — over the ${type} budget of ${B.nodes} / ${B.edges}${B.note ? ` (${B.note})` : ''}. `
      + (secs.length >= 2
        ? `Split it: an overview with one shape per section (${overview.slice(0, 5).join(', ')}${overview.length > 5 ? ', …' : ''}), and a detail diagram for "${detail!.section}" (${detail!.shapes} shapes).`
        : 'Split it: an overview of the main path, and a detail diagram for the busiest branch.')
      + ' First try the remove/merge test: can a shape go, or two that always travel together become one?';
  }
  return { type, shapes, connectors, maxShapes: B.nodes, maxConnectors: B.edges, over, overview, detail, message };
}

// ───────────────────────────────────────────────── the remove/merge test
const STEP = new Set(['process', 'rect', 'card', 'component', 'subroutine', 'bpmnTask']);

/**
 * Pairs of steps that always travel together (SKILL.md §1: "two nodes that
 * always travel together are one node"): A's only way out is an unlabelled
 * connector to B, and B's only way in is that connector, in the same
 * section, both plain steps. Merge candidates, for a person to decide.
 */
export function mergeCandidates(doc: Doc): { a: ID; b: ID; edge: ID }[] {
  const outs = new Map<ID, DEdge[]>(), ins = new Map<ID, DEdge[]>();
  for (const e of Object.values(doc.edges)) {
    if (e.hidden || !e.from.node || !e.to.node) continue;
    (outs.get(e.from.node) ?? outs.set(e.from.node, []).get(e.from.node)!).push(e);
    (ins.get(e.to.node) ?? ins.set(e.to.node, []).get(e.to.node)!).push(e);
  }
  const res: { a: ID; b: ID; edge: ID }[] = [];
  for (const [a, list] of outs) {
    if (list.length !== 1) continue;
    const e = list[0], b = e.to.node!;
    const A = doc.nodes[a], Bn = doc.nodes[b];
    if (!A || !Bn || a === b || (e.label ?? '').trim()) continue;
    if (!STEP.has(A.kind) || !STEP.has(Bn.kind) || A.parent !== Bn.parent) continue;
    if ((ins.get(b) ?? []).length !== 1 || (outs.get(b) ?? []).length > 1) continue;
    // a step fed by several and passing straight on is a merge point, not a pair
    if ((ins.get(a) ?? []).length > 1) continue;
    res.push({ a, b, edge: e.id });
  }
  return res;
}

/** Connectors drawn twice between the same two shapes in the same direction with the same label. */
export function duplicateConnectors(doc: Doc): ID[][] {
  const seen = new Map<string, ID[]>();
  for (const e of Object.values(doc.edges)) {
    if (e.hidden || !e.from.node || !e.to.node) continue;
    const k = `${e.from.node}>${e.to.node}>${(e.label ?? '').trim().toLowerCase()}`;
    (seen.get(k) ?? seen.set(k, []).get(k)!).push(e.id);
  }
  return [...seen.values()].filter((v) => v.length > 1);
}

// ───────────────────────────────────────────────── labels and focus
const FILLER = /^(the|a|an|to|then|and|of|for|via|with|is|are|be|it|its|that|this|on|in|into|from)$/i;

/**
 * A connector label cut to 14 characters (SKILL.md §6.2) without losing its
 * head word: fillers go first, then trailing words; a single long word is
 * kept whole (cutting it mid-word helps nobody — the reader is told instead).
 */
export function shortConnectorLabel(text: string, max: number = DESIGN_RULES.labelMax): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if ([...t].length <= max) return t;
  let words = t.split(' ');
  const kept = words.filter((w, i) => i === 0 || !FILLER.test(w));
  if (kept.length) words = kept;
  while (words.length > 1 && words.join(' ').length > max) words.pop();
  return words.join(' ');
}

/**
 * The 1–2 shapes most worth the accent (SKILL.md §5): the busiest hub (most
 * connectors, three at least) and the decision with the most outcomes.
 * Terminators and frames are notation, never focal.
 */
export function focalCandidates(doc: Doc, k = 2): ID[] {
  const deg = new Map<ID, number>(), out = new Map<ID, number>();
  for (const e of Object.values(doc.edges)) {
    if (e.hidden) continue;
    if (e.from.node) { deg.set(e.from.node, (deg.get(e.from.node) ?? 0) + 1); out.set(e.from.node, (out.get(e.from.node) ?? 0) + 1); }
    if (e.to.node) deg.set(e.to.node, (deg.get(e.to.node) ?? 0) + 1);
  }
  const pool = shapesOf(doc).filter((n) => !['start', 'end', 'stop', 'note', 'junction', 'smallCircle', 'doubleCircle'].includes(n.kind));
  const hub = pool.filter((n) => n.kind !== 'decision').sort((a, b) => (deg.get(b.id) ?? 0) - (deg.get(a.id) ?? 0) || a.id.localeCompare(b.id))[0];
  const picks: ID[] = hub && (deg.get(hub.id) ?? 0) >= 3 ? [hub.id] : [];
  const decision = pool.filter((n) => n.kind === 'decision' && !picks.includes(n.id))
    .sort((a, b) => (out.get(b.id) ?? 0) - (out.get(a.id) ?? 0) || a.id.localeCompare(b.id))[0];
  if (decision) picks.push(decision.id);
  return picks.slice(0, Math.max(0, Math.min(k, DESIGN_RULES.focalMax)));
}

/** Shapes drawn with an accent — the focal rule's count. */
export const emphasised = (doc: Doc): DNode[] => visible(doc).filter(nodeEmphasis);

/** One-line budget note for a freshly generated diagram, or null when it is within budget. */
export function generationBudgetNote(shapes: number, connectors: number, type: DiagramType = 'diagram'): string | null {
  const B = BUDGETS[type];
  if (shapes <= B.nodes && connectors <= B.edges) return null;
  return `${shapes} shapes and ${connectors} connectors is past the ${B.nodes} / ${B.edges} budget for one diagram — consider an overview plus a detail diagram for the busiest part.`;
}
