/**
 * The live legend — deriving what a diagram *means* from what is on it.
 *
 * A legend is not something you draw, it is something that follows from the
 * drawing: every distinct shape colour and every distinct connector style in
 * use is one entry. This module is the derivation, and nothing else — pure
 * functions over a `Doc`, so `tests/legend.test.mjs` can hammer the rules
 * without a canvas.
 *
 * ## The rules
 *
 * 1. Every **visible** node contributes one entry, keyed by its *appearance*:
 *    the style key it draws with (`styleKey ?? kind`) plus the fill, stroke
 *    and stroke pattern it actually resolves to. Two nodes of the same style
 *    key recoloured differently are two entries — which is the point of a
 *    legend — while twenty identical boxes are one.
 * 2. Every **visible** connector contributes one entry the same way: its style
 *    key plus resolved stroke colour, width and dash pattern.
 * 3. Nodes that carry no style meaning are skipped: plain text, images, icons,
 *    the banner, the sequence-diagram furniture — and, crucially, the legend's
 *    own nodes and the managed branding logo, or the legend would describe
 *    itself and never settle.
 * 4. Order is first appearance: nodes in paint order, then edges in document
 *    order. Stable, so the legend does not reshuffle as the user draws.
 * 5. The user's own edits — a renamed caption, a hidden entry, a reordering —
 *    live in `doc.meta.legendPanel` keyed by the entry key, and are applied on
 *    top by `visibleEntries`. Renaming an entry never changes the drawing.
 */
import type { Doc, DEdge, DNode, EdgeStyle, NodeStyle } from '../engine/types.ts';
import { SHAPES } from '../engine/shapes.ts';
import { THEME } from '../engine/theme.ts';
import { BRAND_ROLE } from '../branding/model.ts';

/** Marker every node the legend generates carries. */
export const LEGEND_ROLE = 'legendRole';
export const LEGEND_BOX_ID = 'legend__box';
export const LEGEND_ENTRY_PREFIX = 'legend__e_';

/** Kinds that carry no style meaning worth a legend row. */
const SKIP_KINDS = new Set([
  'text', 'image', 'icon', 'figBanner', 'lifeline', 'activation', 'figLifeline',
]);

export interface LegendEntry {
  /** stable identity: what the user's rename/hide/order is keyed by */
  key: string;
  kind: 'node' | 'edge';
  /** the style key it came from, for the default caption */
  styleKey: string;
  /** swatch paint */
  fill: string;
  stroke: string;
  strokeWidth: number;
  dash: 'solid' | 'dashed' | 'dotted';
  /** caption when the user has not renamed it */
  label: string;
  /** how many nodes/edges in the document look like this */
  count: number;
}

export interface LegendConfig {
  enabled: boolean;
  title: string;
  /** where the panel sits when it has to be created */
  x: number;
  y: number;
  /** user captions, keyed by entry key */
  labels: Record<string, string>;
  /** entry keys the user switched off */
  hidden: Record<string, true>;
  /** explicit order; keys not listed keep their derived position, after these */
  order: string[];
}

export const DEFAULT_LEGEND: LegendConfig = {
  enabled: false, title: 'Legend', x: 34, y: 640, labels: {}, hidden: {}, order: [],
};

const isObj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

export function legendConfig(doc: Doc): LegendConfig {
  const raw = (doc.meta as { legendPanel?: unknown } | undefined)?.legendPanel;
  if (!isObj(raw)) return { ...DEFAULT_LEGEND };
  const labels: Record<string, string> = {};
  if (isObj(raw.labels)) {
    for (const [k, v] of Object.entries(raw.labels)) if (typeof v === 'string') labels[k] = v;
  }
  const hidden: Record<string, true> = {};
  if (isObj(raw.hidden)) {
    for (const [k, v] of Object.entries(raw.hidden)) if (v === true) hidden[k] = true;
  }
  return {
    enabled: raw.enabled === true,
    title: typeof raw.title === 'string' ? raw.title : DEFAULT_LEGEND.title,
    x: Number.isFinite(Number(raw.x)) ? Number(raw.x) : DEFAULT_LEGEND.x,
    y: Number.isFinite(Number(raw.y)) ? Number(raw.y) : DEFAULT_LEGEND.y,
    labels, hidden,
    order: Array.isArray(raw.order) ? raw.order.filter((k): k is string => typeof k === 'string') : [],
  };
}

/** True for anything the legend generated, or branding owns. */
export function isGenerated(n: DNode | undefined): boolean {
  const m = n?.meta as Record<string, unknown> | undefined;
  return !!m && (m[LEGEND_ROLE] !== undefined || m[BRAND_ROLE] !== undefined);
}

const hiddenLayers = (doc: Doc): Set<string> =>
  new Set((doc.layers ?? []).filter((l) => !l.visible).map((l) => l.id));

function nodeAppearance(doc: Doc, n: DNode): NodeStyle {
  const key = n.styleKey ?? n.kind;
  const theme = doc.theme ?? THEME;
  return { ...(theme.node[key] ?? THEME.node[key] ?? THEME.node.process), ...(n.style ?? {}) };
}

function edgeAppearance(doc: Doc, e: DEdge): EdgeStyle {
  const key = e.styleKey ?? 'default';
  const theme = doc.theme ?? THEME;
  return {
    ...(THEME.edge.default),
    ...(theme.edge[key] ?? THEME.edge[key] ?? {}),
    ...(e.style ?? {}),
  };
}

const named = (doc: Doc, key: string): string | undefined => {
  const raw = (doc.meta as { namedStyles?: unknown } | undefined)?.namedStyles;
  if (!Array.isArray(raw)) return undefined;
  for (const s of raw) {
    if (isObj(s) && s.key === key && typeof s.name === 'string') return s.name;
  }
  return undefined;
};

const titleCase = (s: string): string =>
  s.replace(/[._-]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/^\w/, (c) => c.toUpperCase());

/**
 * Every entry the document implies, in first-appearance order.
 * User captions are *not* applied here — see `visibleEntries`.
 */
export function deriveLegendEntries(doc: Doc): LegendEntry[] {
  const out: LegendEntry[] = [];
  const index = new Map<string, LegendEntry>();
  const hiddenLayer = hiddenLayers(doc);
  const shown = (o: { hidden?: boolean; layer?: string }): boolean =>
    !o.hidden && !(o.layer && hiddenLayer.has(o.layer));

  const order = doc.order?.length ? doc.order : Object.keys(doc.nodes ?? {});
  for (const id of order) {
    const n = doc.nodes?.[id];
    if (!n || !shown(n) || isGenerated(n) || SKIP_KINDS.has(n.kind)) continue;
    const styleKey = n.styleKey ?? n.kind;
    const s = nodeAppearance(doc, n);
    const fill = s.fill ?? 'none';
    const stroke = s.stroke ?? 'none';
    const dash = s.strokeStyle ?? 'solid';
    const key = `n:${styleKey}|${fill}|${stroke}|${dash}`;
    const hit = index.get(key);
    if (hit) { hit.count++; continue; }
    const entry: LegendEntry = {
      key, kind: 'node', styleKey, fill, stroke,
      strokeWidth: s.strokeWidth ?? 1.6, dash,
      label: named(doc, styleKey) ?? SHAPES[n.kind]?.label ?? titleCase(styleKey),
      count: 1,
    };
    index.set(key, entry);
    out.push(entry);
  }

  for (const e of Object.values(doc.edges ?? {})) {
    if (!shown(e)) continue;
    const styleKey = e.styleKey ?? 'default';
    const s = edgeAppearance(doc, e);
    const stroke = s.stroke ?? '#456079';
    const dash = s.strokeStyle ?? 'solid';
    const width = s.strokeWidth ?? 2;
    const key = `e:${styleKey}|${stroke}|${dash}|${width}`;
    const hit = index.get(key);
    if (hit) { hit.count++; continue; }
    const entry: LegendEntry = {
      key, kind: 'edge', styleKey, fill: 'none', stroke, strokeWidth: width, dash,
      label: named(doc, styleKey) ?? `${titleCase(styleKey)} connector`,
      count: 1,
    };
    index.set(key, entry);
    out.push(entry);
  }

  return out;
}

/**
 * The derived entries with the user's captions, hiding and ordering applied —
 * exactly the rows the legend draws.
 */
export function visibleEntries(doc: Doc, cfg = legendConfig(doc)): LegendEntry[] {
  const all = deriveLegendEntries(doc)
    .filter((e) => !cfg.hidden[e.key])
    .map((e) => ({ ...e, label: cfg.labels[e.key] ?? e.label }));
  if (!cfg.order.length) return all;
  const rank = new Map(cfg.order.map((k, i) => [k, i]));
  return all
    .map((e, i) => ({ e, r: rank.has(e.key) ? rank.get(e.key)! : cfg.order.length + i }))
    .sort((a, b) => a.r - b.r)
    .map((p) => p.e);
}
