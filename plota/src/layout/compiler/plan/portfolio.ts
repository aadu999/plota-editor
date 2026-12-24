/**
 * The layout portfolio (OPTIMIZER-PORTFOLIO-1): complementary ways to rank a
 * chart, each a whole build of the same import with only the ranking changed,
 * judged on the finished drawing by the review's own measure (the compiler's
 * objective) and the best kept. Measured over the 79 review diagrams
 * (`tools/compiler/experiments.mjs judge`): no one ranking wins everywhere —
 * longest path (today) is best on 49, a width-bounded one on 19, network
 * simplex on the hub-heavy section charts — so each is a candidate, never a
 * default.
 *
 * Builds are expensive, so a candidate is built only when it would draw the
 * chart differently: one probe on today's build (`setRankProbe`) runs each
 * candidate's ranking beside every ranking today's build makes, and a
 * candidate whose ranks equal today's everywhere is the same drawing and is
 * skipped. What remains is bounded by the chart's size (`portfolioBudget`),
 * so the same input always takes the same candidates.
 */
import { setLayeredStrategy, setRankProbe, type LayeredStrategy } from '../../algorithms/layered.ts';
import { minWidthOf, minWidthRanks, networkSimplexRanks } from '../structure/rank.ts';

type RankFn = NonNullable<LayeredStrategy['rank']>;

export interface PortfolioEntry {
  name: string;
  /** a ranking (probed: built only where it ranks differently from today's) */
  rank?: RankFn;
  /** or a whole layered strategy (an ordering): never probed, tried only on a poor drawing (`poorOnly`) */
  strategy?: LayeredStrategy;
  poorOnly?: boolean;
}

/** In the order they are tried; a tie keeps the earlier drawing (today's first). */
export const PORTFOLIO: readonly PortfolioEntry[] = [
  // Coffman–Graham at ⌈1.5 √V⌉ a rank: long thin flows folded into a squarer page
  { name: 'minwidth-1.5', rank: (ids, e, f) => minWidthRanks(ids, e, f, minWidthOf(ids.length, 1.5)) },
  // at ⌈√V⌉: narrower still, fan-outs spread over more ranks
  { name: 'minwidth', rank: (ids, e, f) => minWidthRanks(ids, e, f, minWidthOf(ids.length, 1)) },
  // network simplex: total edge length least, hubs pulled to their partners
  { name: 'simplex', rank: networkSimplexRanks },
  // LAYOUT-WORST-1: model order (Domrös & von Hanxleden): declaration order breaks ordering ties —
  // the one strategy that won on a swimlane chart (x-swimlane-lr-2 12.23 -> 10.16, experiments)
  { name: 'model', strategy: { modelOrder: true }, poorOnly: true },
];

const sameRanks = (a: Map<string, number>, b: Map<string, number>): boolean => {
  if (a.size !== b.size) return false;
  for (const [k, v] of a) if (b.get(k) !== v) return false;
  return true;
};

/**
 * Runs `build` once with today's ranking and a probe installed that keeps every distinct
 * ranking the build makes; returns its result and `differ()`, the portfolio entries whose
 * ranking differs from today's on at least one of them (two entries that rank alike
 * everywhere are one build). The candidates' rankings run only when `differ()` is asked:
 * most charts are kept as they are (`portfolioBudget`) and never pay for them.
 */
export function probedBuild<T>(build: () => T, entries: readonly PortfolioEntry[] = PORTFOLIO): { result: T; differ: () => PortfolioEntry[] } {
  type Probed = { ids: string[]; edges: { from: string; to: string; weight?: number }[]; fixed?: Map<string, number>; ranks: Map<string, number> };
  const probed: Probed[] = [];
  // one import ranks the same graph many times (every candidate arrangement); kept once
  const seen = new Set<string>();
  const prev = setRankProbe((ids, edges, fixed, ranks) => {
    // a ranking of one or two shapes is the same whichever way it is made
    if (ids.length < 3) return;
    const key = `${ids.join(',')}|${edges.map((e) => `${e.from}>${e.to}:${e.weight ?? 1}`).join(',')}|${fixed ? [...fixed].join(',') : ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    probed.push({ ids: [...ids], edges: edges.map((e) => ({ ...e })), fixed: fixed ? new Map(fixed) : undefined, ranks: new Map(ranks) });
  });
  let result: T;
  try { result = build(); } finally { setRankProbe(prev); }
  const differ = (): PortfolioEntry[] => {
    const kept: PortfolioEntry[] = [];
    const sigs = new Set<string>();
    for (const p of entries) {
      if (!p.rank) { kept.push(p); continue; }
      let differs = false;
      const sig: string[] = [];
      for (const g of probed) {
        const r = p.rank(g.ids, g.edges, g.fixed);
        sig.push(g.ids.map((id) => r.get(id)).join(','));
        if (!sameRanks(r, g.ranks)) differs = true;
      }
      const k = sig.join('|');
      if (!differs || sigs.has(k)) continue;
      sigs.add(k);
      kept.push(p);
    }
    return kept;
  };
  return { result, differ };
}

/** `build` with one portfolio entry's ranking installed. */
export function withRanking<T>(p: PortfolioEntry, build: () => T): T {
  const prev = setLayeredStrategy(p.strategy ?? { rank: p.rank });
  try { return build(); } finally { setLayeredStrategy(prev); }
}
