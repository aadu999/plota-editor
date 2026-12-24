/**
 * The layout's work, counted (LAYOUT-SPEED-1): a deterministic estimate, in microseconds, of what
 * the three hot loops have done so far — lattice searches by their cells, stub separation's
 * overlap tests by the routes each reads, label ambiguity tests by the lines each reads. The
 * weights were fitted to CPU time over the review set and the slow fuzz seeds. Budgets read this,
 * never the clock, so the same input always takes the same path.
 */
let units = 0;

/** Add `n` µs of estimated work. */
export const addEffort = (n: number): void => { units += n; };

/** Estimated work done so far, µs (a running total: callers read differences). */
export const effortDone = (): number => units;

/** Weights, µs (fitted): one lattice search, per cell searched, per route an overlap test reads, per line an ambiguity test reads. */
export const EFFORT = { search: 474, cell: 0.173, overlapRoute: 1.64, ambiguityLine: 0.18 } as const;
