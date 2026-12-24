/**
 * What a shape *means*, as far as colour is concerned.
 *
 * "Colour by role" is only worth having if the roles are read off the diagram
 * rather than asked for, so this file is the heuristic layer: shape kind
 * first, because a diamond is a decision in every notation this app draws, and
 * the label second, because a rounded rectangle saying "Reject application" is
 * an error path whatever its kind says.
 *
 * Kept separate from the assignment engine and free of any store import so the
 * classification itself can be tested against fixture nodes.
 */
import type { DNode } from '../engine/types';

export type Role =
  | 'start' | 'end' | 'decision' | 'process' | 'data' | 'container'
  | 'note' | 'error' | 'warning' | 'success' | 'external' | 'actor';

export const ROLE_ORDER: Role[] = [
  'start', 'process', 'decision', 'data', 'actor', 'external',
  'success', 'warning', 'error', 'end', 'container', 'note',
];

export const ROLE_LABEL: Record<Role, string> = {
  start: 'Start', end: 'End', decision: 'Decision', process: 'Process',
  data: 'Data', container: 'Container', note: 'Note', error: 'Error path',
  warning: 'Warning', success: 'Success', external: 'External system', actor: 'Actor',
};

const KIND_ROLE: Record<string, Role> = {
  start: 'start', bpmnStart: 'start',
  end: 'end', stop: 'end', bpmnEnd: 'end',
  decision: 'decision', gate: 'decision',
  bpmnGatewayExclusive: 'decision', bpmnGatewayParallel: 'decision',
  bpmnGatewayInclusive: 'decision', bpmnGatewayEvent: 'decision',
  data: 'data', store: 'data', database: 'data', queue: 'data', table: 'data',
  erdEntity: 'data', erdWeakEntity: 'data', netStorage: 'data',
  bpmnDataObject: 'data', bpmnDataStore: 'data',
  group: 'container', lane: 'container', plane: 'container', fragment: 'container',
  figPlane: 'container', figFlow: 'container', bpmnPool: 'container', bpmnLane: 'container',
  umlPackage: 'container', netCluster: 'container', netRack: 'container',
  note: 'note', text: 'note', figNote: 'note', umlNote: 'note', bpmnAnnotation: 'note',
  figKey: 'note',
  actor: 'actor', person: 'actor', umlActor: 'actor', figActor: 'actor', lifeline: 'actor',
  cloud: 'external', netCloud: 'external', umlInterface: 'external',
};

/**
 * Label vocabularies. Ordered by how strongly the word commits: a box that
 * says "failed" is an error even if it also says "retry", so `error` is tested
 * before `warning`.
 */
const ERROR_RE = /\b(error|errors|fail|failed|failure|reject|rejected|invalid|abort|aborted|denied|deny|exception|timeout|timed out|blocked|breach|fatal|crash|refuse[d]?|cancel+ed)\b/i;
const WARNING_RE = /\b(warn|warning|retry|retries|pending|on hold|hold|review|escalate|escalation|manual check|degraded|deferred|at risk|overdue)\b/i;
const SUCCESS_RE = /\b(success|successful|approved|approve|complete|completed|done|passed|pass|accepted|accept|verified|ok|healthy|live)\b/i;
const START_RE = /\b(start|begin|entry|receive[d]?|trigger|kick[- ]?off|intake|submit+ed|inbound)\b/i;
const END_RE = /\b(end|finish|close[d]?|exit|archive[d]?|terminate[d]?|stop)\b/i;

const textOf = (n: Pick<DNode, 'text' | 'body'>): string => `${n.text ?? ''} ${n.body ?? ''}`.trim();

/**
 * Classify one node.
 *
 * Containers and notes win outright — a lane called "Failures" is still a
 * lane, and painting it danger red would drown everything inside it. Then the
 * label's semantics, then the kind, then plain process.
 */
export function roleOf(n: Pick<DNode, 'kind' | 'text' | 'body' | 'flag'>): Role {
  const byKind = KIND_ROLE[n.kind];
  if (byKind === 'container' || byKind === 'note') return byKind;

  if (n.flag?.critical) return 'error';
  const t = textOf(n);
  if (t) {
    if (ERROR_RE.test(t)) return 'error';
    if (WARNING_RE.test(t)) return 'warning';
    if (SUCCESS_RE.test(t)) return 'success';
    if (!byKind && START_RE.test(t)) return 'start';
    if (!byKind && END_RE.test(t)) return 'end';
  }
  if (n.flag) return 'warning';
  return byKind ?? 'process';
}

/** How many of a document's nodes carry each role — used to sanity-check a plan. */
export function roleCensus(nodes: Array<Pick<DNode, 'kind' | 'text' | 'body' | 'flag'>>): Map<Role, number> {
  const out = new Map<Role, number>();
  for (const n of nodes) {
    const r = roleOf(n);
    out.set(r, (out.get(r) ?? 0) + 1);
  }
  return out;
}
