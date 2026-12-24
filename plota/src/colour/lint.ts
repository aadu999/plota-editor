/**
 * Colour consistency linting.
 *
 * The most common thing wrong with a real diagram's colour is not that it is
 * ugly — it is that it is *nearly* consistent. Six boxes that are six slightly
 * different blues, because they were pasted in from three different decks over
 * two years. Nobody sees it while editing and everybody sees it in the export.
 *
 * Four checks, each of which can be measured rather than argued about:
 *
 *   • **near-duplicate fills** — colours within ΔE 6 of one another, which is
 *     "the same colour, slightly off" and never a deliberate choice;
 *   • **unreadable labels** — ink under WCAG AA on its own fill, measured
 *     against the gradient's whole ramp and through any opacity;
 *   • **dark-canvas breakage** — pairs that will inverse inconsistently the
 *     moment the canvas is dimmed;
 *   • **colour-blind collisions** — two fills that carry different meanings in
 *     the diagram and are indistinguishable to a dichromat.
 *
 * Each finding carries the nodes it is about and, where there is an obvious
 * one, a fix — so the lint is actionable rather than a scold.
 */
import type { Doc, DNode, NodeStyle } from '../engine/types';
import { deltaE, worstDeltaE, contrast, AA, isHex, simulateCvd, CVD_KINDS, type Cvd } from './space';
import { effectiveFill } from './gradient';
import { darkSafe, inkFor, NEAR_DUPLICATE_DE, MIN_CATEGORICAL_DE } from './guardrails';
import { themeColours } from './ramps';

export type FindingKind = 'near-duplicate' | 'contrast' | 'dark-canvas' | 'cvd-collision';

export interface Finding {
  kind: FindingKind;
  message: string;
  nodeIds: string[];
  /** the colours the finding is about, for the swatch row in the UI */
  colours: string[];
  /** measured value the message quotes (ΔE or contrast ratio) */
  measured: number;
  /** style patches that resolve it, when there is an unambiguous fix */
  fix?: Array<{ id: string; style: NodeStyle }>;
}

const nodesOf = (doc: Doc): DNode[] =>
  (doc.order?.length ? doc.order : Object.keys(doc.nodes ?? {}))
    .map((id) => doc.nodes?.[id]).filter((n): n is DNode => !!n);

/** The fill a node actually paints, resolved through theme, gradient and opacity. */
export function resolvedFill(doc: Doc, n: DNode): string | undefined {
  const base = doc.theme?.node?.[n.styleKey ?? n.kind] ?? doc.theme?.node?.process ?? {};
  const merged: NodeStyle = { ...base, ...(n.style ?? {}) };
  return effectiveFill(merged, doc.theme?.canvasBg ?? '#FFFFFF');
}

/** The ink a node actually paints its label with. */
export function resolvedInk(doc: Doc, n: DNode): string | undefined {
  const base = doc.theme?.node?.[n.styleKey ?? n.kind] ?? doc.theme?.node?.process ?? {};
  const c = n.style?.color ?? base.color;
  return c && isHex(c) ? c : undefined;
}

// ───────────────────────────────────────────── near-duplicates
/**
 * Group the document's fills into "the same colour" clusters.
 *
 * Single-linkage on ΔE, which is the right shape for this problem: a chain of
 * blues each 4 apart really is one blue that has drifted, and treating it as
 * three separate clusters would report the symptom three times and the cause
 * never.
 */
export function fillClusters(doc: Doc, threshold = NEAR_DUPLICATE_DE): Array<{ colours: string[]; nodeIds: string[] }> {
  const byColour = new Map<string, string[]>();
  for (const n of nodesOf(doc)) {
    const f = resolvedFill(doc, n);
    if (!f) continue;
    (byColour.get(f) ?? byColour.set(f, []).get(f) as string[]).push(n.id);
  }
  const colours = [...byColour.keys()];
  const parent = colours.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < colours.length; i++) {
    for (let j = i + 1; j < colours.length; j++) {
      if (deltaE(colours[i], colours[j]) < threshold) parent[find(i)] = find(j);
    }
  }
  const groups = new Map<number, { colours: string[]; nodeIds: string[] }>();
  colours.forEach((c, i) => {
    const r = find(i);
    const g = groups.get(r) ?? { colours: [], nodeIds: [] };
    g.colours.push(c);
    g.nodeIds.push(...(byColour.get(c) ?? []));
    groups.set(r, g);
  });
  return [...groups.values()];
}

// ───────────────────────────────────────────── the lint
export interface LintOptions {
  /** ignore clusters this small (a pair of near-identical shapes is usually deliberate) */
  minCluster?: number;
  cvdFloor?: number;
}

export function lintDocument(doc: Doc, opts: LintOptions = {}): Finding[] {
  const out: Finding[] = [];
  const tc = themeColours(doc.theme);
  const nodes = nodesOf(doc);
  const minCluster = opts.minCluster ?? 3;

  // 1. near-duplicate fills
  for (const cluster of fillClusters(doc)) {
    if (cluster.colours.length < 2 || cluster.nodeIds.length < minCluster) continue;
    // the canonical colour is the one the most nodes already use
    const usage = new Map<string, number>();
    for (const n of nodes) {
      const f = resolvedFill(doc, n);
      if (f && cluster.colours.includes(f)) usage.set(f, (usage.get(f) ?? 0) + 1);
    }
    const canonical = [...usage.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
    if (!canonical) continue;
    let worst = 0;
    for (const a of cluster.colours) for (const b of cluster.colours) worst = Math.max(worst, deltaE(a, b));
    out.push({
      kind: 'near-duplicate',
      measured: worst,
      colours: cluster.colours,
      nodeIds: cluster.nodeIds,
      message: `${cluster.nodeIds.length} shapes use ${cluster.colours.length} nearly-identical colours ` +
        `(worst difference ΔE ${worst.toFixed(1)}). Unify on ${canonical}?`,
      fix: nodes.filter((n) => cluster.nodeIds.includes(n.id) && resolvedFill(doc, n) !== canonical)
        .map((n) => ({
          id: n.id,
          style: {
            ...(n.style ?? {}),
            fill: canonical,
            fillGradient: undefined,
            fillFlat: undefined,
            color: inkFor(canonical, { want: resolvedInk(doc, n), ink: tc.ink, paper: tc.inkOnDark }),
          },
        })),
    });
  }

  // 2. contrast and 3. dark-canvas
  for (const n of nodes) {
    const fill = resolvedFill(doc, n);
    const ink = resolvedInk(doc, n);
    if (!fill || !ink || !(n.text || n.body)) continue;
    const ratio = contrast(ink, fill);
    if (ratio < AA) {
      const better = inkFor(fill, { ink: tc.ink, paper: tc.inkOnDark });
      out.push({
        kind: 'contrast', measured: ratio, colours: [ink, fill], nodeIds: [n.id],
        message: `“${(n.text ?? n.id).slice(0, 40)}” label contrast is ${ratio.toFixed(2)}:1, under AA (4.5:1).`,
        fix: [{ id: n.id, style: { ...(n.style ?? {}), color: better, bodyColor: better } }],
      });
    } else if (!darkSafe(ink, fill)) {
      const better = inkFor(fill, { ink: tc.ink, paper: tc.inkOnDark });
      out.push({
        kind: 'dark-canvas', measured: ratio, colours: [ink, fill], nodeIds: [n.id],
        message: `“${(n.text ?? n.id).slice(0, 40)}” reads now but breaks on the dark canvas.`,
        fix: better === ink ? undefined
          : [{ id: n.id, style: { ...(n.style ?? {}), color: better, bodyColor: better } }],
      });
    }
  }

  // 4. colour-blind collisions between colours that carry different meanings
  const distinct = new Map<string, string[]>();
  for (const n of nodes) {
    const f = resolvedFill(doc, n);
    if (!f) continue;
    (distinct.get(f) ?? distinct.set(f, []).get(f) as string[]).push(n.id);
  }
  const keys = [...distinct.keys()];
  const floor = opts.cvdFloor ?? MIN_CATEGORICAL_DE;
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      const a = keys[i], b = keys[j];
      const normal = deltaE(a, b);
      const worst = worstDeltaE(a, b);
      // only interesting when the colours ARE different to normal vision and
      // collapse under CVD — two colours that were always the same are the
      // near-duplicate finding above, not this one
      if (normal < MIN_CATEGORICAL_DE || worst >= floor) continue;
      const which = CVD_KINDS.filter((k) => deltaE(simulateCvd(a, k), simulateCvd(b, k)) < floor);
      out.push({
        kind: 'cvd-collision', measured: worst, colours: [a, b],
        nodeIds: [...(distinct.get(a) ?? []), ...(distinct.get(b) ?? [])],
        message: `${a} and ${b} are ΔE ${normal.toFixed(0)} apart, but only ΔE ${worst.toFixed(1)} under ` +
          `${which.map(shortCvd).join('/') || 'colour-blind simulation'}.`,
      });
    }
  }

  return out;
}

const shortCvd = (k: Cvd): string => k.replace('anopia', 'an');

/** One-line summary for a status bar or a command result. */
export function lintSummary(findings: Finding[]): string {
  if (!findings.length) return 'Colour check: nothing to fix.';
  const by = new Map<FindingKind, number>();
  for (const f of findings) by.set(f.kind, (by.get(f.kind) ?? 0) + 1);
  const bits = [...by.entries()].map(([k, c]) => `${c} ${LABEL[k]}${c === 1 ? '' : 's'}`);
  return `Colour check: ${bits.join(', ')}.`;
}

const LABEL: Record<FindingKind, string> = {
  'near-duplicate': 'near-duplicate group',
  contrast: 'contrast failure',
  'dark-canvas': 'dark-canvas problem',
  'cvd-collision': 'colour-blind collision',
};
