/**
 * Pure, model-free knowledge about diagram vocabulary: which words imply which
 * shape, which shapes are containers rather than flow steps, and the exemplar
 * phrases the embedding path compares against.
 *
 * Extracted from `suggest.ts` so the outline parser, the critique analyser and
 * the copilot can all share one rule table without dragging in the editor
 * store. Nothing here imports React, zustand or a model.
 */
import type { ShapeKind } from '../engine/types';

export interface ShapeRule {
  kind: ShapeKind;
  re: RegExp;
  /** confidence 0..1 — ≥0.8 short-circuits the embedding path */
  conf: number;
}

export const RULES: ShapeRule[] = [
  { kind: 'decision', re: /\?\s*$/, conf: 0.95 },
  { kind: 'note', re: /^\s*note\b|\bnote:|\bfootnote\b|\bcaveat\b/i, conf: 0.9 },
  { kind: 'start', re: /\b(start|begin|begins|trigger|triggered|requested|request received|kick[- ]?off|initiate|entry|intake)\b/i, conf: 0.85 },
  { kind: 'stop', re: /\b(hold|on hold|fail|failed|failure|terminal|retired|abort|aborted|reject|rejected|quarantine|blocked|scrap)\b/i, conf: 0.85 },
  { kind: 'end', re: /\b(end|ends|done|complete|completed|closed|released|shipped|success|approved)\b/i, conf: 0.8 },
  { kind: 'gate', re: /\b(gate|gating|verify|verification|check|checked|reconcile|reconciliation|validate|validation|review|approval|inspect)\b/i, conf: 0.8 },
  { kind: 'store', re: /\b(store|storage|registry|log|logs|logged|archive|archived|database|db|repository|repo|ledger|vault|inventory|records?)\b/i, conf: 0.8 },
  { kind: 'document', re: /\b(document|report|certificate|form|manifest|policy|spec|specification|dossier)\b/i, conf: 0.7 },
  { kind: 'data', re: /\b(data|payload|input|output|dataset|telemetry|message|packet|feed)\b/i, conf: 0.65 },
  // "which" is not here: mid-sentence it is a relative pronoun ("API Gateway,
  // which invokes Lambda"), and reading it as a choice turned a description
  // into a decision diamond. A label that *starts* with it is a question and
  // `isQuestionLike` already says so.
  { kind: 'decision', re: /\b(if|whether|decide|decision|choose)\b/i, conf: 0.7 },
];

/** Exemplar phrases used when the embedder is warm. */
export const EXEMPLARS: Partial<Record<ShapeKind, string[]>> = {
  start: ['process start', 'request received', 'begin onboarding', 'trigger event'],
  end: ['process complete', 'device released to production', 'workflow finished'],
  stop: ['placed on hold', 'unit retired and scrapped', 'verification failed, terminal state'],
  decision: ['is the certificate valid?', 'does the device pass verification?', 'decide which branch to take'],
  gate: ['quality gate review', 'verify signature before release', 'reconcile serial numbers'],
  store: ['device registry database', 'append entry to audit log', 'archive records in storage'],
  document: ['issue a compliance certificate', 'generate the test report'],
  data: ['telemetry payload', 'input dataset from sensors'],
  note: ['note: retained for seven years', 'annotation for the reader'],
  process: ['provision device credentials', 'run the firmware build', 'ship the unit to the customer'],
};

export const EXEMPLAR_TEXTS: string[] = Object.values(EXEMPLARS).flat();

/** Shapes that are containers/annotations rather than flow steps. */
export const NON_FLOW: ReadonlySet<ShapeKind> = new Set<ShapeKind>([
  'lane', 'plane', 'group', 'fragment', 'lifeline', 'activation', 'image', 'text', 'note',
]);

/** Terminators — nothing should flow out of these. */
export const TERMINAL: ReadonlySet<ShapeKind> = new Set<ShapeKind>(['end', 'stop']);

/** The best keyword rule for a label, or null when nothing fires. */
export function ruleShape(text: string): { kind: ShapeKind; conf: number } | null {
  const t = (text ?? '').trim();
  if (!t) return null;
  let best: ShapeRule | null = null;
  for (const r of RULES) if (r.re.test(t) && (!best || r.conf > best.conf)) best = r;
  return best ? { kind: best.kind, conf: best.conf } : null;
}

/** Model-free shape guess. `inferShape` in suggest.ts adds the embedding path. */
export function ruleInferShape(text: string): ShapeKind {
  return ruleShape(text)?.kind ?? 'process';
}

// Deliberately narrow: "Do the thing" and "Have the report signed" are
// imperatives, so the auxiliaries that can start an imperative are left out —
// a genuine question in that form still ends in "?" and is caught above.
const QUESTION_STARTS =
  /^(is|are|was|were|whether|which|what|when|why|how|if)\b/i;

/**
 * Does this label read as a question / condition? Used both by the outline
 * parser and by the "this rectangle is phrased as a question" critique rule.
 */
export function isQuestionLike(text: string): boolean {
  const t = (text ?? '').trim();
  if (!t) return false;
  if (/\?\s*$/.test(t)) return true;
  if (QUESTION_STARTS.test(t)) return true;
  return /\b(valid|verified|ok|approved|available|present|match(es|ed)?|exceeded|expired)\?*$/i.test(t)
    && t.split(/\s+/).length <= 6;
}

/** Imperative-verb-first? ("Provision device") — the house style for a process step. */
export function isImperative(text: string): boolean {
  const first = (text ?? '').trim().split(/\s+/)[0] ?? '';
  if (!first) return false;
  if (/(ing|ed|s)$/i.test(first) && !/^(process|address|access|press|pass)$/i.test(first)) return false;
  return /^[a-z]+$/i.test(first);
}
