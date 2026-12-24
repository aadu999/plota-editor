/**
 * Typed, reversible moves on the solve state (A0 §4.5, PR 6.1).
 *
 * A move is an edit of one `SolveState` with a declared scope: `apply`
 * mutates the state, marks what it invalidates in `s.dirty`, and returns the
 * exact inverse (A0 §3.4: apply ∘ undo = id, bit for bit — tested on random
 * sequences in `tests/compilerMoves.test.mjs`). A generator proposes moves of
 * one kind, deterministically, from the state and an optional focus (the
 * dominant error, Phase 8). An incremental objective re-measures what the
 * dirty set covers and must equal a from-scratch measurement (A0 §3.5, §5.4).
 */
import type { Band, PenaltyVector } from '../objective/penalty.ts';
import type { EdgeIx, MoveKind, NodeIx, SolveState, Undo } from '../state/types.ts';

export type { MoveKind, Undo };

export interface MoveScope {
  nodes: readonly NodeIx[];
  edges: readonly EdgeIx[];
  phase: 'structure' | 'placement' | 'ports' | 'routing' | 'labels';
}

export interface Move {
  readonly kind: MoveKind;
  readonly scope: MoveScope;
  /** deterministic identity, for traces and tie-breaks */
  readonly key: string;
  /** a cheap proxy of the move's worth, for ordering and filtering only (P9: never for deciding) */
  readonly estimate?: number;
  /** mutates `s`, marks `s.dirty`, returns the exact inverse */
  apply(s: SolveState): Undo;
}

/** What a scheduler attacks: the worst band's largest single contributor (Phase 8). */
export interface Focus { band: Band; edges: EdgeIx[]; nodes: NodeIx[] }

export interface MoveGenerator {
  kind: MoveKind;
  propose(s: SolveState, focus: Focus | null): Iterable<Move>;
}

export interface IncrementalObjective {
  /** re-measure what `s.dirty` covers; sets and returns `s.penalty`, clears dirty */
  refresh(s: SolveState): PenaltyVector;
  /** from scratch — the verifier */
  full(s: SolveState): PenaltyVector;
}
