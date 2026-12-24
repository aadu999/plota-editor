/**
 * The shadow judge's hook (A0 PR 2): `docOfFlowIR` reports each choice it
 * makes among routed candidate documents — which candidates, which one it
 * took — to a sink, if one is installed. Nothing is computed and nothing
 * changes when none is (the default, and always in the product): each call
 * site passes a closure that is only run when a sink is present, and the
 * closure only reads documents and judgements the import had already made.
 *
 * `tools/compiler/shadow.mjs` installs a sink, judges every candidate with
 * `comparePenalty` beside the import's own rule, and reports where the two
 * would choose differently — and by which band. Record, never act.
 */
import type { Doc } from '../../../engine/types.ts';
import type { FlowGraphIR } from '../../../io/mermaidFlowchart.ts';

/** Where in the import a choice is made. */
export type ShadowSite =
  | 'variant'      // a decision-aware variant against the leader (M22/M23)
  | 'relaxed'      // the leaders against the relaxed build (M21)
  | 'sectioned'    // a large sectioned chart: balanced vs relaxed, arranged (M21)
  | 'lineBreak'    // compact sections: the unbroken arrangement vs its line breaks (M13)
  | 'polish'       // seating and alignment candidates (M16)
  | 'reorder'      // sections' ranks ordered by their outside partners (M17)
  | 'widen'        // gutters widened by their traffic (M17)
  | 'finishOrder'  // seated-first vs reordered-first finishing (M17)
  | 'macro'        // the macro arrangement vs the arrangement it would replace (M20)
  | 'swap';        // a relaxed document with balanced interiors (M21)

/** What the import's own judge saw of a candidate (its units, for the report). */
export type ShadowSeen = Record<string, number | boolean>;

export interface ShadowCandidate { label: string; doc: Doc; seen?: ShadowSeen }

export interface ShadowDecision {
  site: ShadowSite;
  /** the build this choice belongs to: coordinates and decision variant */
  build: string;
  candidates: ShadowCandidate[];
  /** index of the candidate the import took */
  chosen: number;
}

export interface ShadowSession { ir: FlowGraphIR; dir?: string }

export type ShadowSink = (d: ShadowDecision, session: ShadowSession) => void;

let sink: ShadowSink | null = null;
let session: ShadowSession | null = null;

/** Install (or remove, with null) the sink. Tools and tests only. */
export function setShadowSink(s: ShadowSink | null): void { sink = s; }

export const shadowActive = (): boolean => sink !== null;

/** `docOfFlowIR` opens a session per chart so a decision knows its graph and direction. */
export function shadowSession(s: ShadowSession | null): void { if (sink) session = s; }

/** Report one choice; `make` runs only when a sink is installed. */
export function recordShadow(make: () => ShadowDecision): void {
  if (!sink || !session) return;
  sink(make(), session);
}
