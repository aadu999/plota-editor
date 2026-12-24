/**
 * The layout compiler's objective (A0 §5, PR 2; PR 5.0): feasibility first,
 * lexicographic; then one weighted sum with the review's own weights and
 * normalisation (`score`); then tie-breaks — one total order, used for every
 * comparison of two drawings. The banded order of PR 2 (struck, tracing, tidy,
 * page, each before the next) is kept as `compareBanded` for experiments: on
 * Experiment A it traded one label on a label for three crossings and two
 * shared tracks (`x-state-lr-3`, review 8.82 → 23.13), so an objective the
 * gate (a weighted sum) can disagree with is not the one that acts.
 *
 * Every term, weight and threshold here is ours: since PR 6.a the score is
 * the review's whole table (`tools/review/score.mjs`, whose `why` column
 * justifies each weight; `REVIEW_TERMS`, `REVIEW_PAGE_TERMS`), over the
 * review's own detectors measured headless (`review.ts`), grouped into bands
 * by the review's tiers; the tie-break order follows the principles
 * (`70-clean-diagram-principles.md`: P5 continuity before P6 length before P7
 * compactness).
 *
 * Pure: vectors in, an ordering out. Measuring a drawing is `evaluate.ts`.
 */
import type { ReviewItem, ReviewReport } from './review.ts';

/** Hard constraints (P1, the topology invariant). Any non-zero loses to all-zero. */
export interface FeasibilityVector {
  /** semantic-graph edges with no connector of that id in the drawing */
  lostEdges: number;
  /** connectors whose route has fewer than two points */
  routingFailures: number;
  /** pairs of sibling shapes whose boxes overlap (P1) */
  nodeOverlaps: number;
  /** shapes not inside their container's box (P1) */
  containment: number;
  /** (connector, shape) pairs where the route passes through a shape that is not an end (D9, review weight 8) */
  throughShapes: number;
}

/** The order in which feasibility terms are compared: information lost first. */
export const FEASIBILITY_ORDER: readonly (keyof FeasibilityVector)[] = [
  'lostEdges', 'routingFailures', 'nodeOverlaps', 'containment', 'throughShapes',
];

/** Bands, each compared before the next; raw points (not divided by connectors). */
export interface BandVector {
  /** A — text or a shape struck (score.mjs tier A) */
  struck: number;
  /** B — which line goes where (tier B) */
  tracing: number;
  /** C — readable but careless (tier C) */
  tidy: number;
  /** D — the sheet: the review's page terms (fill, aspect, holes, frames, section order, sizes; P7) */
  page: number;
}
export const BAND_ORDER: readonly (keyof BandVector)[] = ['struck', 'tracing', 'tidy', 'page'];

/** Tie-breaks, in order, after every band ties. */
export interface TieBreak {
  /** interior corners over all routes (P5) */
  bends: number;
  /** routed length, px, rounded (P6) */
  length: number;
  /** M23's form term (`layout/form.ts`), rounded to 0.01 (P7) */
  form: number;
  /** content box area, px², rounded */
  area: number;
  /** geometry key: makes the order total and deterministic */
  key: string;
}
export const TIE_ORDER: readonly (keyof TieBreak)[] = ['bends', 'length', 'form', 'area', 'key'];

export interface PenaltyVector {
  feasibility: FeasibilityVector;
  bands: BandVector;
  /**
   * The review's penalty of the drawing (`tools/review/score.mjs`): 10 × the
   * connector terms (bands A–C; hops are not a review term) / max(connectors,
   * 6), plus the page terms; rounded to 0.01. Compared right after
   * feasibility (§5.2).
   */
  score: number;
  tie: TieBreak;
  /** connectors drawn — for per-10-connector reporting and `score` only */
  connectors: number;
}

export type Band = keyof FeasibilityVector | keyof BandVector | 'score' | keyof TieBreak;


/**
 * Weights, points per instance (score.mjs), for the measures `evaluate.ts`
 * takes from the routed document itself. Since PR 6.a the score is the
 * review's whole table (`REVIEW_TERMS`), and these name the same weights for
 * the measures that also feed the import's judges and the incremental indices.
 */
export const WEIGHTS = {
  // band A — struck
  titles: 6,          // D2: connector through a frame title — "strikes the text that names the section"
  labelEdgeHits: 6,   // connector through a label — "the label is struck"
  labelLabelHits: 6,  // label on a label — "both unreadable"
  labelNodeHits: 5,   // label on a shape — "covers the shape's own text"
  // band B — tracing
  overlaps: 5,        // two connectors on one track (P2)
  crossings: 4,       // every crossing is a place the eye can take the wrong branch (P4)
  hops: 4,            // a crossing at a shared shape is drawn with a hop like any other (M23); not a review term
  meaningsShared: 4,  // D10: Yes and No on one line
  doubled: 4,         // D1: two lines read as one thick one
  foreign: 2.5,       // D6: suggests the line belongs to that section
  // band C — tidy
  against: 1.5,       // D12: a connector against the declared flow — breaks reading order (PR 5.4)
  rides: 1,           // D6b: reads as part of the frame
  lifted: 0.5,        // the line was too crowded for its label
  bendsExcess: 0.25,  // bends beyond 2 per connector (P5)
  crowdExcess: 0.5,   // more than 4 parallel runs in one channel (P8)
} as const;

/** score.mjs thresholds: below them the term is not a defect. */
export const BENDS_PER_CONNECTOR = 2;
export const CROWD_FREE = 4;

/** The routed measures the review reads beside its detectors (`measureRouted`, `measureRoutedGeometry`). */
export interface RoutedCounts {
  labelEdgeHits: number; labelLabelHits: number; labelNodeHits: number;
  overlaps: number; lifted: number; crowd: number; bends: number;
}

const cnt = (d: ReviewReport, k: string): number => d.defects[k]?.length ?? 0;
const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const byLen = (key: 'ov' | 'len', unit: number) => (it: ReviewItem): number => clamp((it[key] ?? unit) / unit, 0.5, 2);

/**
 * The review's connector terms (`tools/review/score.mjs` `TERMS`, same keys,
 * weights, severities and caps, in its order), each in the band of its tier:
 * A `struck`, B `tracing`, C `tidy`. `n` counts instances from the
 * detectors' report and the routed counts, taking the larger where both see
 * the same thing, as the review does. `tests/compilerReview.test.mjs` holds
 * this table equal to the review's.
 */
export interface ReviewTerm {
  key: string; w: number; band: 'struck' | 'tracing' | 'tidy';
  n: (d: ReviewReport, r: RoutedCounts) => number;
  sev?: (it: ReviewItem) => number;
  cap?: number;
}
export const REVIEW_TERMS: readonly ReviewTerm[] = [
  { key: 'D9_through_shape', w: 8, band: 'struck', n: (d) => cnt(d, 'D9_through_shape') },
  { key: 'D2_title_crossed', w: 6, band: 'struck', n: (d) => cnt(d, 'D2_title_crossed') },
  { key: 'label_crossed', w: 6, band: 'struck', n: (d, r) => Math.max(cnt(d, 'D5b_chip_touches_edge'), r.labelEdgeHits) },
  { key: 'label_on_label', w: 6, band: 'struck', n: (d, r) => Math.max(cnt(d, 'D5f_chip_on_chip'), r.labelLabelHits) },
  { key: 'label_on_shape', w: 5, band: 'struck', n: (d, r) => Math.max((d.defects.D5d_chip_on_shape ?? []).filter((x) => !x.own).length, r.labelNodeHits) },
  { key: 'D5e_chip_on_title', w: 5, band: 'struck', n: (d) => cnt(d, 'D5e_chip_on_title') },
  { key: 'D9b_through_own_shape', w: 5, band: 'struck', n: (d) => cnt(d, 'D9b_through_own_shape') },
  { key: 'D18_text_overflows_shape', w: 4, band: 'struck', n: (d) => cnt(d, 'D18_text_overflows_shape') },
  { key: 'overlap', w: 5, band: 'tracing', n: (_d, r) => r.overlaps },
  { key: 'crossings', w: 4, band: 'tracing', n: (d) => d.crossings },
  { key: 'D10_shared_track', w: 4, band: 'tracing', n: (d) => cnt(d, 'D10_shared_track') },
  { key: 'D1_doubled', w: 4, band: 'tracing', n: (d) => cnt(d, 'D1_doubled'), sev: byLen('ov', 150) },
  { key: 'D5c_chip_ambiguous', w: 4, band: 'tracing', n: (d) => cnt(d, 'D5c_chip_ambiguous') },
  { key: 'D3_end_gap', w: 3, band: 'tracing', n: (d) => cnt(d, 'D3_end_gap') },
  { key: 'D6_through_foreign_frame', w: 2.5, band: 'tracing', n: (d) => cnt(d, 'D6_through_foreign_frame'), sev: byLen('len', 200) },
  { key: 'D8b_heads_same_point', w: 2, band: 'tracing', n: (d) => cnt(d, 'D8b_heads_same_point') },
  { key: 'D5_chip_far', w: 2, band: 'tracing', n: (d) => cnt(d, 'D5_chip_far') },
  { key: 'D16_detour', w: 2, band: 'tracing', n: (d) => cnt(d, 'D16_detour') },
  { key: 'D12_against_flow', w: 1.5, band: 'tidy', n: (d) => cnt(d, 'D12_against_flow') },
  { key: 'D2b_in_title_band', w: 1, band: 'tidy', n: (d) => cnt(d, 'D2b_in_title_band'), sev: byLen('ov', 150) },
  { key: 'D6b_rides_frame_border', w: 1, band: 'tidy', n: (d) => cnt(d, 'D6b_rides_frame_border'), sev: byLen('ov', 150) },
  { key: 'D4_jog', w: 1, band: 'tidy', n: (d) => cnt(d, 'D4_jog') },
  { key: 'D4b_head_after_bend', w: 1, band: 'tidy', n: (d) => cnt(d, 'D4b_head_after_bend') },
  { key: 'D8a_head_on_corner', w: 1, band: 'tidy', n: (d) => cnt(d, 'D8a_head_on_corner') },
  { key: 'D11_decision_off_vertex', w: 1, band: 'tidy', n: (d) => cnt(d, 'D11_decision_off_vertex') },
  { key: 'D15_lifeline_detached', w: 1, band: 'tidy', n: (d) => cnt(d, 'D15_lifeline_detached') },
  { key: 'D8c_heads_crowded', w: 0.5, band: 'tidy', n: (d) => cnt(d, 'D8c_heads_crowded') },
  { key: 'lifted', w: 0.5, band: 'tidy', n: (_d, r) => r.lifted },
  { key: 'D13_frame_misaligned', w: 0.5, band: 'tidy', n: (d) => cnt(d, 'D13_frame_misaligned'), cap: 0.5 },
  { key: 'D13b_shape_misaligned', w: 0.3, band: 'tidy', n: (d) => cnt(d, 'D13b_shape_misaligned'), cap: 0.5 },
  { key: 'crowd', w: 0.5, band: 'tidy', n: (_d, r) => Math.max(0, r.crowd - CROWD_FREE) },
  { key: 'bends', w: 0.25, band: 'tidy', n: (d, r) => Math.max(0, Math.round(r.bends - BENDS_PER_CONNECTOR * d.edges)) },
];

/**
 * The review's editorial design terms (`score.mjs` `DESIGN_TERMS`, D1,
 * 2026-10-08), now in the objective too: with them out, every judged choice
 * was blind to 0.5–1.8 points on auth, fanout, gen-arch-a and the state
 * charts. Counted by `designRules` on the review's own geometry
 * (`review.ts` `designOf`; equal to the audit's counts on 79 / 79 diagrams).
 * Tier C, band `tidy`, no severity.
 */
const dsg = (d: ReviewReport, k: string): number => (d.design?.counts as Record<string, number> | undefined)?.[k] ?? 0;
export const DESIGN_TERMS: readonly ReviewTerm[] = [
  { key: 'crossingUnhopped', w: 1, band: 'tidy', n: (d) => dsg(d, 'crossingUnhopped') },
  { key: 'fanTight', w: 0.5, band: 'tidy', n: (d) => dsg(d, 'fanTight') },
  { key: 'parallelBand', w: 0.5, band: 'tidy', n: (d) => d.design?.parallel?.band ?? 0 },
  { key: 'portNearCorner', w: 0.5, band: 'tidy', n: (d) => dsg(d, 'portNearCorner') },
  { key: 'tightElbow', w: 0.25, band: 'tidy', n: (d) => dsg(d, 'tightElbow') },
];
/** `score.mjs` `DESIGN_PAGE_TERMS`: flat points. */
export const DESIGN_PAGE_TERMS: readonly { key: string; pts: (d: ReviewReport) => number }[] = [
  { key: 'labelLong', pts: (d) => Math.min(1, 0.1 * dsg(d, 'labelLong')) },
  { key: 'focalOver', pts: (d) => (dsg(d, 'focalOver') ? 0.3 : 0) },
];

/**
 * D12c (`review.ts`): the forward flow's share along the declared axis below which the drawing
 * reads off it. The review scores it (`score.mjs` `PAGE_TERMS`); the objective does not sum it
 * (`REVIEW_ONLY_PAGE_TERMS`): inside a build it would overrule structures that run across the
 * axis on purpose — decision rows (`request`'s grid), folds, frame packing — measured: five
 * layout tests moved. The layout portfolio reads it as a guard instead (`flowShare`).
 */
export const AXIS_SHARE = 0.35;
export const REVIEW_ONLY_PAGE_TERMS: readonly string[] = ['D12c_off_axis', 'D16b_backtrack', 'D16c_long_connectors', 'D9c_rides_shape_outline'];
/**
 * D16b (`review.ts`): a connector running past both its ends along an axis by more than this and
 * coming back — the zig-zag out of a hub's side, beyond its target and back (FANOUT-ROUTING-1).
 * Review-only, as D12c: around an obstacle a route has to, and the judges inside a build would
 * trade other things for it.
 */
export const BACKTRACK = 24;
/**
 * D16c (`review.ts`, LAYOUT-LOOPS-1): the mean routed connector length, in median shapes (w + h),
 * past which the eye's travel costs — a point per shape-size of mean length past it, up to
 * `LONG_CAP`. Scale-free, so a drawing closed up is read as shorter and an enlarged one is not.
 * Review-only, as D16b: the build's judges would trade structure for length.
 */
export const LONG_SLACK = 1.5;
export const LONG_WEIGHT = 1;
export const LONG_CAP = 2;

/**
 * The review-only page terms' points (`score.mjs` `PAGE_TERMS`: D12c, D16b) of a report — what the
 * review adds to `PenaltyVector.score`. A finishing move judged on the review's whole score reads
 * them with it (`seatGrids`); the build's own judges do not (see `REVIEW_ONLY_PAGE_TERMS`).
 */
export function reviewOnlyPoints(d: ReviewReport | null | undefined): number {
  if (!d) return 0;
  const axis = (d.defects.D12c_off_axis ?? []).reduce((s, x) => s + clamp(2 * (x.sev ?? 0) / AXIS_SHARE, 0, 2), 0);
  const back = Math.min(3, 0.3 * cnt(d, 'D16b_backtrack'));
  const long = (d.defects.D16c_long_connectors ?? []).reduce((s, x) => s + clamp(LONG_WEIGHT * ((x.sev ?? 0) - LONG_SLACK), 0, LONG_CAP), 0);
  // D9c (LAYOUT-LARGE-1): a connector along a shape's outline, 3 points each up to 9
  const rides = Math.min(9, 3 * cnt(d, 'D9c_rides_shape_outline'));
  return axis + back + long + rides;
}
/** The review's page terms (`score.mjs` `PAGE_TERMS`): flat points, not divided by connectors. */
export const REVIEW_PAGE_TERMS: readonly { key: string; pts: (d: ReviewReport) => number }[] = [
  { key: 'D7_page_empty', pts: (d) => (d.defects.D7_page_empty ?? []).reduce((s, x) => s + clamp((70 - (x.pageFill ?? 70)) / 100 * 2, 0, 1.4), 0) },
  { key: 'D7c_aspect', pts: (d) => (d.defects.D7c_aspect ?? []).reduce((s, x) => s + clamp((x.sev ?? 0) * 0.06, 0, 1.5), 0) },
  { key: 'D7d_empty_hole', pts: (d) => (d.defects.D7d_empty_hole ?? []).reduce((s, x) => s + clamp(((x.pctOfContent ?? 12) - 12) / 40, 0, 1), 0) },
  { key: 'D7e_frame_slack', pts: (d) => Math.min(1, 0.15 * cnt(d, 'D7e_frame_slack')) },
  { key: 'D7b_sparse_frame', pts: (d) => Math.min(0.5, 0.05 * cnt(d, 'D7b_sparse_frame')) },
  { key: 'D12b_frame_against_flow', pts: (d) => 0.5 * cnt(d, 'D12b_frame_against_flow') },
  { key: 'D14_size_inconsistent', pts: (d) => 0.3 * cnt(d, 'D14_size_inconsistent') },
  { key: 'N1_note_overlap', pts: (d) => Math.min(6, 1.5 * cnt(d, 'N1_note_overlap')) },
  { key: 'N2_note_orphaned', pts: (d) => Math.min(4, cnt(d, 'N2_note_orphaned')) },
];

/** Raw measurements a penalty is built from (see `evaluate.ts` for each definition). */
export interface Measures {
  connectors: number;
  feasibility: FeasibilityVector;
  titles: number; labelEdgeHits: number; labelLabelHits: number; labelNodeHits: number;
  overlaps: number; crossings: number; hops: number; meaningsShared: number; doubled: number; foreign: number;
  rides: number; lifted: number; bends: number; crowd: number;
  /** D12: connectors on no cycle whose end lies more than 20 px back along the declared direction */
  against: number;
  length: number; area: number; aspect: number; form: number;
  /** declared direction is left-to-right (or right-to-left) */
  across: boolean;
  key: string;
  /**
   * The review's detectors over the drawing (`review.ts`, PR 6.a): when
   * present the score is the review's whole table; when absent (a vector
   * built by hand) the report is read off the measures above.
   */
  review?: ReviewReport | null;
}

const r2 = (v: number): number => Math.round(v * 100) / 100;

/**
 * The aspect term: outside 0.62–2.6 (the review's D7c band), growing with
 * the log distance from 1.6, capped at 1.5 — plus, for `across`, one point
 * for a left-to-right chart drawn portrait (P10, the import judge's term; not
 * in the review, so not in the score since PR 6.a).
 */
export function pageTerm(aspect: number, across: boolean): number {
  const off = aspect > 2.6 || aspect < 0.62 ? Math.min(1.5, Math.abs(Math.log(aspect / 1.6)) * 0.6) : 0;
  return r2(off + (across && aspect < 1 ? 1 : 0));
}

/** A report read off the measures alone (a vector built by hand, or no drawing to read). */
function reportOfMeasures(m: Measures): ReviewReport {
  const items = (n: number, it: ReviewItem = {}): ReviewItem[] => Array.from({ length: n }, () => ({ ...it }));
  const defects: Record<string, ReviewItem[]> = {
    D2_title_crossed: items(m.titles), D10_shared_track: items(m.meaningsShared), D1_doubled: items(m.doubled),
    D6_through_foreign_frame: items(m.foreign), D12_against_flow: items(m.against), D6b_rides_frame_border: items(m.rides),
  };
  if (m.aspect > 2.6 || m.aspect < 0.62) defects.D7c_aspect = [{ sev: Math.abs(Math.log(m.aspect / 1.6)) * 10 }];
  return { edges: m.connectors, crossings: m.crossings, defects };
}

/**
 * The review's penalty (score.mjs `scoreDiagram`): every connector term,
 * scaled by its mean severity, in the table's order, × 10 / max(E, 6), plus
 * the page terms, rounded to 0.01 — and the same points grouped into bands.
 */
export function reviewScore(d: ReviewReport, r: RoutedCounts): { score: number; bands: BandVector; parts: Record<string, number> } {
  const E = d.edges, denom = Math.max(E, 6);
  const bands: BandVector = { struck: 0, tracing: 0, tidy: 0, page: 0 };
  const parts: Record<string, number> = {};
  let conn = 0, page = 0;
  for (const t of REVIEW_TERMS) {
    let n = t.n(d, r);
    if (t.cap != null) n = Math.min(n, Math.ceil(t.cap * Math.max(E, 1)));
    if (!n) continue;
    let f = 1;
    const it = d.defects[t.key];
    if (t.sev && it?.length) f = it.slice(0, n).reduce((s, x) => s + t.sev!(x), 0) / Math.min(n, it.length);
    const raw = n * t.w * f;
    conn += raw;
    bands[t.band] += raw;
    parts[t.key] = r2(10 * raw / denom);
  }
  for (const t of DESIGN_TERMS) {
    const n = t.n(d, r);
    if (!n) continue;
    const raw = n * t.w;
    conn += raw;
    bands[t.band] += raw;
    parts[t.key] = r2(10 * raw / denom);
  }
  for (const t of [...REVIEW_PAGE_TERMS, ...DESIGN_PAGE_TERMS]) {
    const p = t.pts(d);
    if (!p) continue;
    page += p;
    parts[t.key] = r2(p);
  }
  bands.page = r2(page);
  return { score: r2(10 * conn / denom + page), bands, parts };
}

export function penaltyOf(m: Measures): PenaltyVector {
  const report = m.review ?? reportOfMeasures(m);
  const { score, bands } = reviewScore(report, m);
  return {
    feasibility: { ...m.feasibility },
    bands,
    score,
    tie: { bends: m.bends, length: Math.round(m.length), form: r2(m.form), area: Math.round(m.area), key: m.key },
    connectors: report.edges,
  };
}


const cmpNum = (a: number, b: number): number => (a < b ? -1 : a > b ? 1 : 0);

/** Feasibility: all-zero beats anything else; otherwise lexicographic in `FEASIBILITY_ORDER`. */
export const feasible = (f: FeasibilityVector): boolean => FEASIBILITY_ORDER.every((k) => f[k] === 0);

/**
 * The first component, in the total order, where `a` and `b` differ (null:
 * identical penalties): a feasibility term, `score`, or a tie-break. Equal
 * scores with different bands are a tie of the sum and go on to the tie-breaks.
 */
export function decidingBand(a: PenaltyVector, b: PenaltyVector): Band | null {
  for (const k of FEASIBILITY_ORDER) if (a.feasibility[k] !== b.feasibility[k]) return k;
  if (a.score !== b.score) return 'score';
  for (const k of TIE_ORDER) if (a.tie[k] !== b.tie[k]) return k;
  return null;
}

/** As `decidingBand`, for the banded order of PR 2 (`compareBanded`). */
export function decidingBandBanded(a: PenaltyVector, b: PenaltyVector): Band | null {
  for (const k of FEASIBILITY_ORDER) if (a.feasibility[k] !== b.feasibility[k]) return k;
  for (const k of BAND_ORDER) if (a.bands[k] !== b.bands[k]) return k;
  for (const k of TIE_ORDER) if (a.tie[k] !== b.tie[k]) return k;
  return null;
}

function compareAt(k: Band | null, a: PenaltyVector, b: PenaltyVector): number {
  if (k === null) return 0;
  if (k === 'score') return cmpNum(a.score, b.score);
  if (k in a.feasibility) return cmpNum(a.feasibility[k as keyof FeasibilityVector], b.feasibility[k as keyof FeasibilityVector]);
  if (k in a.bands) return cmpNum(a.bands[k as keyof BandVector], b.bands[k as keyof BandVector]);
  if (k === 'key') return a.tie.key < b.tie.key ? -1 : 1;
  return cmpNum(a.tie[k as Exclude<keyof TieBreak, 'key'>], b.tie[k as Exclude<keyof TieBreak, 'key'>]);
}

/**
 * The total order: negative when `a` is the better drawing. Feasibility
 * (lexicographic), then the review's weighted sum (`score`), then bends,
 * length, form, area, key. Antisymmetric and transitive by construction (a
 * lexicographic order of total orders); `0` only for identical penalties.
 */
export function comparePenalty(a: PenaltyVector, b: PenaltyVector): number {
  return compareAt(decidingBand(a, b), a, b);
}

/**
 * PR 2's order, kept for experiments: feasibility, then bands A–D each before
 * the next, then the same tie-breaks. Not the objective (A0 §12 Q1).
 */
export function compareBanded(a: PenaltyVector, b: PenaltyVector): number {
  return compareAt(decidingBandBanded(a, b), a, b);
}

/** Bands per 10 connectors, as the review prints them (reporting only). */
export function perTenConnectors(p: PenaltyVector): BandVector {
  const d = Math.max(p.connectors, 6) / 10;
  return { struck: r2(p.bands.struck / d), tracing: r2(p.bands.tracing / d), tidy: r2(p.bands.tidy / d), page: p.bands.page };
}
