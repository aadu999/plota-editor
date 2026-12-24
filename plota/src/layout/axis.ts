/**
 * The reading axis a document declares, and how to read it back.
 *
 * Every Mermaid import writes one — `meta.direction`, one of `TB`/`TD`/`BT`/
 * `LR`/`RL` — and until now nothing ever read it. `grep -rn "meta.direction"`
 * found exactly one hit, the write. The cost was reported as "the diagram
 * layout must be set to left to right by default as we are pasting": a pasted
 * `flowchart LR` arrives correctly laid out left-to-right, and then the first
 * thing that re-runs the layout turns it top-to-bottom, because Auto layout's
 * own default is `'down'` and it had no way to know any better.
 *
 * This lives in its own `.ts` module rather than beside its only caller in
 * `feature.tsx` because it is pure and therefore worth testing, and a test can
 * never import a `.tsx`.
 */
import type { Direction } from './types.ts';

/** Mermaid's direction words, in our vocabulary. */
export const AXIS_OF: Readonly<Record<string, Direction>> = Object.freeze({
  LR: 'right', RL: 'left', TB: 'down', TD: 'down', BT: 'up',
});

/**
 * The axis this document asked for, or `undefined` when it never said.
 *
 * `undefined` is a real answer and not a failure: a document drawn by hand has
 * no declared axis, and the engine should go on inferring one from the drawing
 * rather than being told a default that nobody chose.
 */
export function docAxis(doc: { meta?: Record<string, unknown> } | undefined): Direction | undefined {
  const raw = doc?.meta?.direction;
  return typeof raw === 'string' ? AXIS_OF[raw.trim().toUpperCase()] : undefined;
}

/**
 * Let arriving content declare the sheet's axis, but only if the sheet is
 * silent.
 *
 * A pasted `flowchart LR` is already laid out left-to-right, so this changes
 * nothing on screen; it matters the moment Auto layout, Tidy or the AI
 * `auto_layout` op re-runs the layout and needs to know what the author asked
 * for.
 *
 * "Only if silent" is the whole rule. Pasting an `LR` fragment into a page
 * already laid out top-to-bottom must not re-point the entire page at the
 * fragment's axis — the page was there first. For the common case, a paste onto
 * an empty canvas, the paste is the first to speak and wins.
 *
 * Returns whether it took effect, which is the part worth asserting.
 */
export function adoptDeclaredAxis(
  target: { meta?: Record<string, unknown> },
  arriving: { direction?: string } | undefined,
): boolean {
  const axis = arriving?.direction;
  if (!axis || typeof target.meta?.direction === 'string') return false;
  target.meta = { ...(target.meta ?? {}), direction: axis };
  return true;
}
