/**
 * The one way an import door reports that it broke.
 *
 * A paste used to fail in silence: `useDiagramPaste` fires its handler with
 * `void`, so an exception anywhere in reading or laying out the pasted chart
 * rejected a promise nobody held — no toast, no console line, and the canvas
 * simply did not change. Found while landing the frame fold, when one bad
 * reference in the layout made every paste do nothing. Any future bug in the
 * importer would have had exactly that symptom, which is the worst one to
 * debug from a user report.
 *
 * Every door that brings content in (`tests/importFailures.test.mjs` lists
 * them) routes an unexpected error through here, so the user is told and the
 * console has the stack.
 */
import { useUI } from './uiState';

export function reportFailure(what: string, err: unknown): void {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(`[plota] ${what} failed`, err);
  useUI.getState().notify(`${what} failed: ${msg}`);
}
