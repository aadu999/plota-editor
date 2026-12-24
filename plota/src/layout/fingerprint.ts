/**
 * Stable identity for a document and for a layout.
 *
 * Identical input did not produce identical output. Three places minted a
 * document id with `Math.random()` — `mermaid.ts:332`, `mermaidFlowchart.ts`
 * and `importedToDoc`'s default argument — so pasting the same chart twice gave
 * two documents that differed in a field nothing could see and everything
 * downstream keyed on. Any cache, snapshot test, CI diff or collaborative merge
 * built on that is unsound.
 *
 * `contentId` replaces the randomness: the same source yields the same id on
 * every run and every machine. That is an *identity*, not a security token —
 * FNV-1a is chosen because it is short, dependency-free and adequate for
 * distinguishing documents, not because it resists anything.
 *
 * `fingerprint` is the layer above: everything that has to be equal for two
 * layout runs to be allowed to produce the same geometry. It is not used yet —
 * WP-13 (layout cache) is what consumes it — but it lives here with `contentId`
 * because the two answer the same question at different scales, and because
 * getting the *inputs* right is the part that is easy to get wrong later.
 *
 * See `docs/internal/architecture/10-foundations.md`, WP-02.
 */
import type { LayoutGraph, LayoutOptions } from './types.ts';

/**
 * FNV-1a, 32-bit, as an 8-character hex string.
 *
 * Written out rather than pulled in: the repo has no hash dependency, and a
 * non-cryptographic hash for local identity is nine lines.
 */
export function hash32(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    // the FNV prime, 16777619, by shifts — `h * prime` overflows the 32-bit
    // range that `|0` would then truncate inconsistently across engines
    h = (h + ((h << 1) + (h << 4) + (h << 7) + (h << 8) + (h << 24))) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/**
 * A stable id derived from content.
 *
 * `occurrence` disambiguates two structurally identical things in one document
 * — two `subgraph` blocks with the same title and the same children is not
 * exotic, and without it they would collide onto one id and the second would
 * overwrite the first. Callers that know they are unique may omit it.
 */
export function contentId(prefix: string, content: string, occurrence = 0): string {
  const h = hash32(occurrence ? `${content}\u0000${occurrence}` : content);
  return `${prefix}_${h}`;
}

/**
 * Everything that must match for two layout runs to be interchangeable.
 *
 * Split into parts rather than one hash so a cache can invalidate narrowly: a
 * spacing change moves `policy` and leaves `graph` and `semantic` alone, so the
 * structural analysis stays valid.
 */
export interface LayoutFingerprint {
  /** topology and the node sizes that topology has to be arranged around */
  graph: string;
  /** kinds, style keys, classes — what the shapes mean */
  semantic: string;
  /** spacing, direction, constraints, preferences — what we asked for */
  policy: string;
  /** bumped by hand when an algorithm's output changes */
  algorithmVersion: string;
  seed: number;
  /**
   * Text metrics.
   *
   * This is the input that looks optional and is not. Node sizes come from
   * `engine/autosize.ts` via text measurement, so a different font, a different
   * browser's metrics, or a webfont that had not loaded when the measurement
   * ran all produce different boxes from the same source — and therefore a
   * different correct drawing. A cache that omits this serves geometry computed
   * for boxes of another size.
   */
  metrics: string;
}

/**
 * The version to bump when a layout algorithm's output changes.
 *
 * Any cached geometry keyed on a fingerprint becomes wrong the moment an
 * algorithm changes and the key does not. There is no way to detect that
 * automatically, so it is a manual discipline with a single obvious home.
 */
export const ALGORITHM_VERSION = '76'; // 76: per-import work budget (LAYOUT-SPEED-1) — charts past it stop refining; 61: NOTES-BADGES-2 (58) + OPTIMIZER-PORTFOLIO-1 (59–60) merged; 62: portfolio candidates' optimiser greedy; 63: cloud DSL offered to Tidy; 64: fans as buses; 65: poor drawings get the whole portfolio; 66: small grid sections seated against their feeder; 67: seating judged on the user's document in Tidy, route memo keyed in document order; 68: each fan judged alone; 69: sections closed up, loop-backs re-faced, blocked fan spurs go round; 70: spurs round any shape in the way, loop-backs on every drawing (screened); 71: crossed connectors re-faced on poor drawings; 72: both ends may move; 73: shapes counted without sections (lr-3 in); 74: router never rides its own end's outline; 75: finishing passes on charts over 50 shapes

const round = (n: number): number => Math.round(n * 100) / 100;

export function fingerprint(
  g: LayoutGraph,
  o: LayoutOptions = {},
  metricsKey = 'default',
): LayoutFingerprint {
  // Sorted, so that two graphs differing only in declaration order hash alike.
  // A layout does not depend on the order nodes were mentioned in.
  const nodes = [...g.nodes]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const edges = [...g.edges]
    .map((e) => `${e.from}>${e.to}`)
    .sort();

  return {
    graph: hash32([
      nodes.map((n) => `${n.id}:${round(n.w)}x${round(n.h)}:${n.parent ?? ''}`).join('|'),
      edges.join('|'),
    ].join('\n')),
    semantic: hash32(
      nodes.map((n) => `${n.id}:${n.container ? 'c' : 'n'}`).join('|'),
    ),
    policy: hash32(JSON.stringify({
      algorithm: o.algorithm ?? 'auto',
      direction: o.direction ?? null,
      spacing: o.spacing ?? null,
      constraints: o.constraints ?? [],
      preferences: o.preferences ?? [],
      preserveIntent: !!o.preserveIntent,
      respectLocks: !!o.respectLocks,
      containerAware: !!o.containerAware,
    })),
    algorithmVersion: ALGORITHM_VERSION,
    seed: o.seed ?? 0,
    metrics: hash32(metricsKey),
  };
}

/** One string, for use as a cache key. */
export const fingerprintKey = (f: LayoutFingerprint): string =>
  [f.graph, f.semantic, f.policy, f.algorithmVersion, f.seed, f.metrics].join('-');
