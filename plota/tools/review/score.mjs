// Composite readability penalty (M14). Lower is better; 0 is a drawing with nothing measured
// against it.
//
//   node tools/review/score.mjs <outdir> [--json]     per diagram, per class and overall,
//                                                     from <outdir>/report.json (analyse.mjs)
//
// Inputs per diagram: the audit detectors' report (`tools/audit/detectors.mjs`, measured on
// the exported SVG) and the routed metrics (`src/layout/routedMetrics.ts`: measureRouted,
// measureRoutedGeometry). Pure and deterministic: no clock, no randomness, terms summed in
// the fixed order of TERMS, values rounded to 0.01 at the end.
//
//   penalty = 10 × Σ connector terms / max(connectors, 6)   — points per 10 connectors
//           +      Σ page terms                             — flat, lighter
//
// Connector terms are what make a connector hard to follow or a label hard to read. They are
// normalised by connector count so a 90-connector org chart and an 8-connector state machine
// are judged on the same scale: one crossing in ten connectors costs 4 points; the floor of 6
// keeps one defect on a tiny chart from dominating every table. Page terms (fill, aspect,
// holes, sparse frames) describe the whole sheet, so they are not divided; they are weighted
// lightly because a roomy page is still readable, a struck label is not.
//
// The editorial design terms (DESIGN_TERMS, DESIGN_PAGE_TERMS; 2026-10-08) are added to the
// same two sums. They read the detectors' `design` report and are not part of the layout
// compiler's mirror of TERMS / PAGE_TERMS.

/**
 * Weights, in points per instance, ordered worst first. `why` is how badly the defect reads —
 * the justification the review sheet prints beside each weight.
 *   tier A (5–8): text or a shape is struck, or it is unclear which shape a line serves
 *   tier B (2.5–5): it is unclear which line goes where
 *   tier C (0.3–2): untidy — readable, but it looks careless
 * `n(d, r)` counts instances from the detector report `d` and the routed metrics `r`; where a
 * detector and a routed metric see the same thing, the larger count is taken, never the sum.
 * `sev(item)` (optional) scales one instance by its measured size, clamped to 0.5–2.
 * `cap` (optional) limits instances to cap × connectors (pairwise detectors grow as n²).
 */
const cnt = (d, k) => d.defects?.[k]?.length ?? 0;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const byLen = (key, unit) => (it) => clamp((it[key] ?? unit) / unit, 0.5, 2);

export const TERMS = [
  // ── tier A: struck text and shapes
  { key: 'D9_through_shape', label: 'connector through a shape', w: 8, why: 'a line through a box reads as a connection to it', n: (d) => cnt(d, 'D9_through_shape') },
  { key: 'D2_title_crossed', label: 'connector through a frame title', w: 6, why: 'strikes the text that names the section', n: (d) => cnt(d, 'D2_title_crossed') },
  { key: 'label_crossed', label: 'connector through a label', w: 6, why: 'the label is struck and reads as belonging to the line on top', n: (d, r) => Math.max(cnt(d, 'D5b_chip_touches_edge'), r?.labelEdgeHits ?? 0) },
  { key: 'label_on_label', label: 'label on a label', w: 6, why: 'two labels over each other are both unreadable', n: (d, r) => Math.max(cnt(d, 'D5f_chip_on_chip'), r?.labelLabelHits ?? 0) },
  { key: 'label_on_shape', label: 'label on a shape', w: 5, why: 'covers the shape\'s own text', n: (d, r) => Math.max((d.defects?.D5d_chip_on_shape ?? []).filter((x) => !x.own).length, r?.labelNodeHits ?? 0) },
  { key: 'D5e_chip_on_title', label: 'label on a frame title', w: 5, why: 'covers the section name', n: (d) => cnt(d, 'D5e_chip_on_title') },
  { key: 'D9b_through_own_shape', label: 'connector through its own end shape', w: 5, why: 'strikes the shape\'s text to reach the far face', n: (d) => cnt(d, 'D9b_through_own_shape') },
  { key: 'D18_text_overflows_shape', label: 'text spills over its shape', w: 4, why: 'the shape no longer holds its words', n: (d) => cnt(d, 'D18_text_overflows_shape') },
  // ── tier B: which line goes where
  { key: 'overlap', label: 'two connectors on one track', w: 5, why: 'the reader cannot tell which line goes where (P2)', n: (d, r) => r?.overlaps ?? 0 },
  { key: 'crossings', label: 'connector crossing', w: 4, why: 'every crossing is a place the eye can take the wrong branch (P4)', n: (d) => d.crossings?.pairs ?? 0 },
  { key: 'D10_shared_track', label: 'different meanings share a track', w: 4, why: 'Yes and No on one line: the branch is lost', n: (d) => cnt(d, 'D10_shared_track') },
  { key: 'D1_doubled', label: 'doubled line (3–9 px apart)', w: 4, why: 'two lines read as one thick one', n: (d) => cnt(d, 'D1_doubled'), sev: byLen('ov', 150) },
  { key: 'D5c_chip_ambiguous', label: 'label nearer another connector', w: 4, why: 'the label reads as the wrong line\'s', n: (d) => cnt(d, 'D5c_chip_ambiguous') },
  { key: 'D3_end_gap', label: 'connector stops short of its shape', w: 3, why: 'it is not clear what the line connects to', n: (d) => cnt(d, 'D3_end_gap') },
  { key: 'D6_through_foreign_frame', label: 'connector through a foreign frame', w: 2.5, why: 'suggests the line belongs to that section', n: (d) => cnt(d, 'D6_through_foreign_frame'), sev: byLen('len', 200) },
  { key: 'D8b_heads_same_point', label: 'two arrowheads on one point', w: 2, why: 'arrivals merge without a drawn bus', n: (d) => cnt(d, 'D8b_heads_same_point') },
  { key: 'D5_chip_far', label: 'label far from its line', w: 2, why: 'the label floats (L4)', n: (d) => cnt(d, 'D5_chip_far') },
  { key: 'D16_detour', label: 'long detour', w: 2, why: 'the eye has to travel round the drawing', n: (d) => cnt(d, 'D16_detour') },
  // ── tier C: untidy
  { key: 'D12_against_flow', label: 'connector against the flow', w: 1.5, why: 'breaks reading order', n: (d) => cnt(d, 'D12_against_flow') },
  { key: 'D2b_in_title_band', label: 'connector in a title band', w: 1, why: 'crowds the section name', n: (d) => cnt(d, 'D2b_in_title_band'), sev: byLen('ov', 150) },
  { key: 'D6b_rides_frame_border', label: 'connector rides a frame border', w: 1, why: 'reads as part of the frame', n: (d) => cnt(d, 'D6b_rides_frame_border'), sev: byLen('ov', 150) },
  { key: 'D4_jog', label: 'jog < 12 px', w: 1, why: 'a wobble where a straight line was meant', n: (d) => cnt(d, 'D4_jog') },
  { key: 'D4b_head_after_bend', label: 'arrowhead right after a bend', w: 1, why: 'the head points the wrong way at a glance', n: (d) => cnt(d, 'D4b_head_after_bend') },
  { key: 'D8a_head_on_corner', label: 'arrowhead on a rounded corner', w: 1, why: 'looks misplaced', n: (d) => cnt(d, 'D8a_head_on_corner') },
  { key: 'D11_decision_off_vertex', label: 'decision end off its vertex', w: 1, why: 'branches leave a slanted facet', n: (d) => cnt(d, 'D11_decision_off_vertex') },
  { key: 'D15_lifeline_detached', label: 'lifeline detached from header', w: 1, why: 'a gap under the participant', n: (d) => cnt(d, 'D15_lifeline_detached') },
  { key: 'D8c_heads_crowded', label: 'arrowheads crowded', w: 0.5, why: 'heads 6–14 px apart', n: (d) => cnt(d, 'D8c_heads_crowded') },
  { key: 'lifted', label: 'label lifted off its line', w: 0.5, why: 'the line was too crowded for its label', n: (d, r) => r?.lifted ?? 0 },
  { key: 'D13_frame_misaligned', label: 'frames nearly aligned', w: 0.5, why: 'a near miss reads as a mistake', n: (d) => cnt(d, 'D13_frame_misaligned'), cap: 0.5 },
  { key: 'D13b_shape_misaligned', label: 'shapes nearly aligned', w: 0.3, why: 'a near miss reads as a mistake', n: (d) => cnt(d, 'D13b_shape_misaligned'), cap: 0.5 },
  { key: 'crowd', label: 'crowded channel', w: 0.5, why: 'more than 4 parallel runs in one channel (P8)', n: (d, r) => Math.max(0, (r?.crowd ?? 0) - 4) },
  { key: 'bends', label: 'extra bends', w: 0.25, why: 'bends beyond 2 per connector on average (P5)', n: (d, r) => Math.max(0, Math.round((r?.bends ?? 0) - 2 * (d.edges ?? 0))) },
];

/** Page terms: flat points, lighter. */
export const PAGE_TERMS = [
  { key: 'D7_page_empty', label: 'page under 70 % filled', why: 'roomy, not broken', pts: (d) => (d.defects?.D7_page_empty ?? []).reduce((s, x) => s + clamp((70 - (x.pageFill ?? 70)) / 100 * 2, 0, 1.4), 0) },
  { key: 'D7c_aspect', label: 'aspect outside 0.62–2.6', why: 'the sheet needs scrolling one way', pts: (d) => (d.defects?.D7c_aspect ?? []).reduce((s, x) => s + clamp((x.sev ?? 0) * 0.06, 0, 1.5), 0) },
  { key: 'D7d_empty_hole', label: 'large empty hole', why: 'sections far apart', pts: (d) => (d.defects?.D7d_empty_hole ?? []).reduce((s, x) => s + clamp(((x.pctOfContent ?? 12) - 12) / 40, 0, 1), 0) },
  { key: 'D7e_frame_slack', label: 'frame with slack', why: 'a frame much bigger than its contents', pts: (d) => Math.min(1, 0.15 * cnt(d, 'D7e_frame_slack')) },
  { key: 'D7b_sparse_frame', label: 'sparse frame', why: 'mostly the threshold (80 · D7c)', pts: (d) => Math.min(0.5, 0.05 * cnt(d, 'D7b_sparse_frame')) },
  { key: 'D12b_frame_against_flow', label: 'section out of reading order', why: 'sections read backwards', pts: (d) => 0.5 * cnt(d, 'D12b_frame_against_flow') },
  // OPTIMIZER-PORTFOLIO-1: a declared left-to-right chart drawn mostly top to bottom (or back to
  // front) has no connector "against the flow" in D12's sense when its flow is cyclic; this reads
  // the whole forward flow's share along the declared axis — 2 points at a share of 0 or below
  // FANOUT-ROUTING-1: a connector that runs past both its ends and comes back (a zig-zag) — 0.3 each, up to 3
  // (LAYOUT-WORST-1: at 1.5 the cap hid a drawing that took two detours out of seven)
  { key: 'D16b_backtrack', label: 'connector runs past its end and back', why: 'a zig-zag reads as a detour with no reason', pts: (d) => Math.min(3, 0.3 * cnt(d, 'D16b_backtrack')) },
  // LAYOUT-LOOPS-1: connectors long for the drawing's shapes — the mean routed length in median
  // shapes (w + h), a point per shape past 1.5, up to 2: the eye's travel (rewards a drawing closed up)
  { key: 'D16c_long_connectors', label: 'connectors long for the shapes', why: 'the eye travels far between connected shapes', pts: (d) => (d.defects?.D16c_long_connectors ?? []).reduce((s, x) => s + clamp(1 * ((x.sev ?? 0) - 1.5), 0, 2), 0) },
  // LAYOUT-LARGE-1: a run along a shape's outline (on it or within 6 px, once per connector) reads as the shape's own edge — 3 points
  // each, up to 9, as a line through a shape nearly (a review blind spot: x-etl-td-2's Support tickets drawn along CRM export's top scored better)
  { key: 'D9c_rides_shape_outline', label: 'connector rides a shape\'s outline', why: 'the line reads as the box\'s edge', pts: (d) => Math.min(9, 3 * cnt(d, 'D9c_rides_shape_outline')) },
  { key: 'D12c_off_axis', label: 'flow off the declared axis', why: 'the drawing reads in another direction than the chart says', pts: (d) => (d.defects?.D12c_off_axis ?? []).reduce((s, x) => s + clamp(2 * (x.sev ?? 0) / 0.35, 0, 2), 0) },
  { key: 'D14_size_inconsistent', label: 'shape sizes inconsistent', why: 'irregular boxes look unplanned', pts: (d) => 0.3 * cnt(d, 'D14_size_inconsistent') },
  // notes and badges (NOTES-BADGES-2, `src/notes/defects.ts`): flat, since a note is not a connector
  { key: 'N1_note_overlap', label: 'note on a shape or label', why: 'the note covers what it explains', pts: (d) => Math.min(6, 1.5 * cnt(d, 'N1_note_overlap')) },
  { key: 'N2_note_orphaned', label: 'note with no anchor', why: 'a note about nothing on the page', pts: (d) => Math.min(4, cnt(d, 'N2_note_orphaned')) },
];

/**
 * Editorial design terms (`src/layout/designRules.ts`, the MIT `diagram-design` rules; approved
 * by the product owner 2026-10-08, `docs/internal/architecture/85-design-rules.md`). They read
 * the detectors' separate `design` report, measured on the exported SVG, and are kept apart from
 * TERMS / PAGE_TERMS because those two are the layout compiler's objective too (`objective/
 * penalty.ts` mirrors them term for term): the review scores these, and since 2026-10-21 so
 * does the compiler's objective (`penalty.ts` `DESIGN_TERMS`). Connector terms, tier C, in points per instance per 10 connectors:
 */
const dc = (d, k) => d.design?.counts?.[k] ?? 0;
export const DESIGN_TERMS = [
  { key: 'crossingUnhopped', label: 'crossing without a hop', w: 1, why: 'a crossing is already scored; the missing hop makes it read as a junction', n: (d) => dc(d, 'crossingUnhopped') },
  { key: 'fanTight', label: 'attach points under 12 px apart', w: 0.5, why: 'connectors on one face crowd at either end (8 px on a small face)', n: (d) => dc(d, 'fanTight') },
  { key: 'parallelBand', label: 'parallel runs 9–12 px apart', w: 0.5, why: 'two lines read as one channel (3–9 px is already a doubled line)', n: (d) => d.design?.parallel?.band ?? 0 },
  { key: 'portNearCorner', label: 'port within 8 px of a corner', w: 0.5, why: 'the line seems to leave the corner, not the face', n: (d) => dc(d, 'portNearCorner') },
  { key: 'tightElbow', label: 'elbow tighter than r = 6', w: 0.25, why: 'a pinched bend (a short jog is already scored)', n: (d) => dc(d, 'tightElbow') },
];
/** Page design terms: flat points. Over-budget, label gap, shadow, radius and a11y stay at 0 (advice). */
export const DESIGN_PAGE_TERMS = [
  { key: 'labelLong', label: 'connector label over 14 characters', why: 'wording, not geometry', pts: (d) => Math.min(1, 0.1 * dc(d, 'labelLong')) },
  { key: 'focalOver', label: 'more than 2 accented elements', why: 'the accent no longer points at one thing', pts: (d) => (dc(d, 'focalOver') ? 0.3 : 0) },
];

const r2 = (v) => Math.round(v * 100) / 100;

/**
 * Score one diagram. `d` is one entry of the detectors' output (analyseDiagram), `routed` the
 * routed metrics (or null). Returns the penalty and every non-zero part, worst first.
 */
export function scoreDiagram(d, routed = null) {
  const E = d.edges ?? 0, denom = Math.max(E, 6);
  const parts = [];
  let conn = 0, page = 0;
  for (const t of TERMS) {
    let n = t.n(d, routed);
    if (t.cap != null) n = Math.min(n, Math.ceil(t.cap * Math.max(E, 1)));
    if (!n) continue;
    // severity: scale the counted instances by their mean measured size (detector items only)
    let f = 1;
    const items = d.defects?.[t.key];
    if (t.sev && items?.length) f = items.slice(0, n).reduce((s, it) => s + t.sev(it), 0) / Math.min(n, items.length);
    const raw = n * t.w * f;
    conn += raw;
    parts.push({ key: t.key, label: t.label, n, w: t.w, pts: r2(10 * raw / denom) });
  }
  for (const t of DESIGN_TERMS) {
    const n = t.n(d);
    if (!n) continue;
    conn += n * t.w;
    parts.push({ key: t.key, label: t.label, n, w: t.w, pts: r2(10 * n * t.w / denom) });
  }
  for (const t of PAGE_TERMS) {
    const p = t.pts(d);
    if (!p) continue;
    page += p;
    parts.push({ key: t.key, label: t.label, n: cnt(d, t.key) || 1, w: null, pts: r2(p) });
  }
  for (const t of DESIGN_PAGE_TERMS) {
    const p = t.pts(d);
    if (!p) continue;
    page += p;
    parts.push({ key: t.key, label: t.label, n: dc(d, t.key) || 1, w: null, pts: r2(p) });
  }
  parts.sort((a, b) => b.pts - a.pts || (a.key < b.key ? -1 : 1));
  return { penalty: r2(10 * conn / denom + page), connector: r2(10 * conn / denom), page: r2(page), connectors: E, parts };
}

/**
 * One sentence per top part, with the first measured instance, for the sheet and the CLI.
 * `names` (node id → its text) turns the detectors' `a→b "label"` ids into what the reader sees.
 */
export function describe(d, part, names = {}) {
  const it = part.key === 'crossings' ? d.crossings?.at?.[0] : d.defects?.[part.key]?.[0] ?? d.design?.instances?.[part.key]?.[0];
  if (!it) return `${part.n}× ${part.label}`;
  const nm = (id) => (names[id] ?? id);
  const edge = (s) => {
    const m = /^(.*?)→(.*?)( ".*")?$/.exec(s ?? '');
    return m ? `${nm(m[1])} → ${nm(m[2])}${m[3] ?? ''}` : s;
  };
  const what = it.edge ? edge(it.edge) : it.a && it.b ? (/→/.test(it.a) ? `${edge(it.a)} / ${edge(it.b)}` : `${nm(it.a)} / ${nm(it.b)}`) : it.frame ?? (it.node ? nm(it.node) : '');
  const where = it.frame && it.edge ? ` (${it.frame})` : it.node && it.edge ? ` (at ${nm(it.node)})` : '';
  return `${part.n}× ${part.label}${what ? ` — e.g. ${what}${where}` : ''}`;
}

/** Aggregate scores by class: n, mean, median, worst. Fixed order of first appearance. */
export function byClass(rows, key = (r) => r.cls) {
  const g = new Map();
  for (const r of rows) { const k = key(r); if (!g.has(k)) g.set(k, []); g.get(k).push(r); }
  return [...g].map(([cls, rs]) => {
    const v = rs.map((r) => r.score.penalty).sort((a, b) => a - b);
    const worst = rs.reduce((w, r) => (r.score.penalty > w.score.penalty ? r : w));
    return { cls, n: rs.length, mean: r2(v.reduce((s, x) => s + x, 0) / v.length), median: r2(v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2), worst: worst.id, worstPenalty: worst.score.penalty };
  });
}

// ───────────────────────────── CLI
if (import.meta.url === `file://${process.argv[1]}`) {
  const { readFileSync } = await import('node:fs');
  const dir = process.argv[2];
  const rows = JSON.parse(readFileSync(`${dir}/report.json`, 'utf8')).filter((r) => r.score);
  if (process.argv.includes('--json')) { console.log(JSON.stringify({ rows: rows.map((r) => ({ id: r.id, cls: r.cls, score: r.score })), classes: byClass(rows) }, null, 1)); process.exit(0); }
  const pad = (s, n) => String(s).padEnd(n), lp = (s, n) => String(s).padStart(n);
  console.log(pad('diagram', 26) + pad('class', 15) + lp('E', 4) + lp('penalty', 9) + lp('conn', 7) + lp('page', 6) + '  top defects');
  for (const r of [...rows].sort((a, b) => b.score.penalty - a.score.penalty)) {
    console.log(pad(r.id, 26) + pad(r.cls, 15) + lp(r.score.connectors, 4) + lp(r.score.penalty.toFixed(2), 9) + lp(r.score.connector.toFixed(1), 7) + lp(r.score.page.toFixed(1), 6) + '  ' + r.score.parts.slice(0, 3).map((p) => `${p.label} ${p.n} (${p.pts})`).join('; '));
  }
  console.log('\n' + pad('class', 15) + lp('n', 4) + lp('mean', 8) + lp('median', 8) + '  worst');
  for (const c of byClass(rows)) console.log(pad(c.cls, 15) + lp(c.n, 4) + lp(c.mean.toFixed(2), 8) + lp(c.median.toFixed(2), 8) + `  ${c.worst} (${c.worstPenalty})`);
  const all = byClass(rows, () => 'overall')[0];
  console.log(pad('overall', 15) + lp(all.n, 4) + lp(all.mean.toFixed(2), 8) + lp(all.median.toFixed(2), 8) + `  ${all.worst} (${all.worstPenalty})`);
}
