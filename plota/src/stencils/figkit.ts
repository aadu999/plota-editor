/**
 * The A9 document figure kit — the visual grammar of the 31 Plota figures as
 * first-class diagram primitives.
 *
 * The document artwork was authored as HTML/CSS at a 1050 px page width and
 * rasterised at 3×. Every number in `FIG` and `FIG_ACCENTS` below was read back
 * out of that layout (`getBoundingClientRect` + `getComputedStyle` on the real
 * page), not eyeballed, so a figure rebuilt from these shapes lands on the same
 * pixels as the printed one.
 *
 * ## How the compound shapes stay renderer-identical
 *
 * `ShapeDef.decor(rect)` is the only ornament hook the canvas (`NodeView`) and
 * the SVG exporter (`exportSvg`) both call, and it receives geometry, not the
 * node. Everything here therefore looks its node up through
 * `nodeContext.nodeAt()` — the same index both renderers prime — and then draws
 * with **explicit `fill` / `stroke` / `stroke-width` on every element**. The two
 * renderers wrap the fragment in slightly different groups (`class` + `style`
 * versus presentation attributes), so inheriting anything from the group is the
 * one way these could drift. Nothing here inherits, and
 * `tests/figkit.test.mjs` asserts it.
 *
 * The primary label of every primitive goes through `labelGeometry` in the
 * normal way, so it stays wrappable, auto-fitting, rich-text capable and
 * editable in place. Only the secondary furniture — a plane's right-hand tag, a
 * banner's kicker and pill, a table's cells — is drawn from `decor`.
 */
import type { DNode, Rect } from '../engine/types.ts';
import type { ShapeDef } from '../engine/shapes.ts';
import { nodeAt } from './nodeContext.ts';
import { paintFromMeta, titleBarInks, titleBarStops } from '../branding/titleBar.ts';
import { clamp, esc, n2, parseCorners, rrPath, rrPathCorners, safeH, safeW } from './geom.ts';
import { textWidth, type Weight } from '../style/interMetrics.ts';
import { parseRich, runWidth, wrapRuns } from '../style/richText.ts';
import type { RichRun } from '../style/richText.ts';

// ═══════════════════════════════════════════════════ house metrics
/**
 * The page grid. `PAGE_W` is the authored width of every document figure;
 * `GUTTER` is the left/right margin the banner, the planes, the callouts and
 * the footnote all share.
 */
export const FIG = {
  /** authored page width, px */
  PAGE_W: 1050,
  /** left / right page margin */
  GUTTER: 34,
  /** content width inside the gutters */
  get BODY_W(): number { return FIG.PAGE_W - 2 * FIG.GUTTER; },
  /** first content row sits this far below the banner */
  BODY_TOP: 26,
  /** clear space under the last element */
  PAGE_BOTTOM: 30,

  // banner
  BANNER_PAD_T: 26,
  BANNER_PAD_B: 24,
  BANNER_KICKER_SIZE: 11,
  BANNER_KICKER_LS: 2.2,
  BANNER_TITLE_SIZE: 28,
  BANNER_TITLE_LS: -0.672,
  BANNER_BADGE_H: 26,
  BANNER_BADGE_SIZE: 10,
  BANNER_BADGE_LS: 1.2,
  /** banner height for a one-line title */
  BANNER_H: 105.19,

  // plane / layer
  PLANE_PAD_X: 16,
  PLANE_PAD_T: 15,
  PLANE_PAD_B: 16,
  PLANE_RADIUS: 12,
  PLANE_HEAD_H: 15,
  PLANE_HEAD_GAP: 11,
  PLANE_DOT_R: 4.5,
  PLANE_TITLE_SIZE: 12.5,
  PLANE_TITLE_LS: 0.25,
  PLANE_TAG_SIZE: 10,
  PLANE_TAG_LS: 0.6,
  /** vertical gap between two stacked planes, chevron included */
  PLANE_STACK_GAP: 29.19,
  /** plane height with one row of cards */
  PLANE_H: 128.19,

  // card / chip
  CARD_RADIUS: 9,
  CARD_PAD_X: 12,
  CARD_PAD_Y: 11,
  CARD_TITLE_SIZE: 11.5,
  CARD_BODY_SIZE: 9.8,
  CARD_GAP: 9,
  /** card height with a one-line title and a two-line body */
  CARD_H: 69.19,

  // callout
  CALLOUT_RADIUS: 11,
  CALLOUT_PAD_X: 16,
  CALLOUT_PAD_Y: 13,
  CALLOUT_LABEL_SIZE: 9.5,
  CALLOUT_LABEL_LS: 1.33,
  CALLOUT_BODY_SIZE: 11,
  CALLOUT_BODY_LH: 17.05,
  CALLOUT_GAP: 12,
  CALLOUT_TOP_GAP: 16,

  // chevron
  CHEVRON_H: 15,
  CHEVRON_TOP_GAP: 7,

  // table
  TABLE_RADIUS: 13,
  TABLE_PAD_X: 14,
  TABLE_HEAD_PAD_Y: 12,
  TABLE_CELL_PAD_Y: 11,
  TABLE_HEAD_SIZE: 10.5,
  TABLE_HEAD_LS: 0.84,
  TABLE_CELL_SIZE: 11,
  TABLE_CELL_LH: 16.5,

  // footnote
  NOTE_TOP_GAP: 18,
  NOTE_RULE_GAP: 12,
  NOTE_SIZE: 10.5,
  NOTE_LH: 15.75,

  // section heading
  SECTION_SIZE: 10,
  SECTION_LS: 1.5,
  SECTION_GAP: 9,

  // step cell / joined `.flow` grid
  FLOW_RADIUS: 14,
  /** the document caps a step flow at four columns however many steps there are */
  FLOW_MAX_COLS: 4,
  STEP_PAD_X: 15,
  STEP_PAD_T: 18,
  STEP_PAD_B: 20,
  /** `.cell { min-height }`, border-box */
  STEP_MIN_H: 118,
  /** `.ctop` height for a one-line head — the number badge is the taller item */
  STEP_TOP_H: 19,
  STEP_TOP_GAP: 10,
  STEP_HEAD_SIZE: 13.5,
  STEP_HEAD_LH: 16.2,
  STEP_HEAD_LS: -0.135,
  /** `.ctop { gap }` between the badge and the head */
  STEP_HEAD_GAP: 8,
  STEP_NUM_SIZE: 10.5,
  STEP_NUM_LS: 0.42,
  STEP_NUM_PAD_X: 6,
  STEP_BODY_SIZE: 11,
  STEP_BODY_LH: 17.16,
  /** `.dflag { margin-top }` and its height */
  STEP_FLAG_GAP: 9,
  STEP_FLAG_H: 19,

  // inline tag / decision flag chip
  TAG_SIZE: 9,
  TAG_LS: 0.63,
  TAG_PAD_X: 7,
  TAG_H: 19,
  TAG_RADIUS: 4,

  // phase / case card
  PHASE_RADIUS: 11,
  PHASE_PAD_X: 12,
  PHASE_PAD_T: 13,
  PHASE_PAD_B: 14,
  PHASE_BADGE_H: 18,
  PHASE_BADGE_SIZE: 10,
  PHASE_BADGE_GAP: 7,
  PHASE_TITLE_SIZE: 12,
  PHASE_TITLE_LH: 14.88,
  /** `min-height` on the title block, so every card's rule lines up */
  PHASE_TITLE_MIN: 44,
  PHASE_TITLE_GAP: 6,
  PHASE_LOC_SIZE: 9.4,
  PHASE_LOC_LH: 12.69,
  PHASE_LOC_GAP: 6,
  PHASE_RULE_GAP: 6,
  PHASE_EV_SIZE: 9.6,
  PHASE_EV_LH: 13.92,
  /** the gap the six-across phase grid uses */
  PHASE_GRID_GAP: 10,

  // rounded container panel
  PANEL_RADIUS: 14,
  PANEL_PAD_X: 16,
  PANEL_PAD_Y: 18,

  // state pill + the grey glyph arrow between two of them
  STATE_RADIUS: 10,
  STATE_PAD_X: 14,
  STATE_PAD_Y: 12,
  STATE_NAME_SIZE: 11.8,
  STATE_NAME_LH: 14.16,
  STATE_SUB_SIZE: 9.3,
  STATE_SUB_LH: 12.555,
  STATE_SUB_GAP: 3,
  STATE_MIN_W: 118,
  ARROW_W: 29.7,
  ARROW_SIZE: 17,

  // sequence
  SEQ_RADIUS: 14,
  SEQ_ACTOR_PAD_X: 10,
  SEQ_ACTOR_PAD_Y: 13,
  SEQ_ACTOR_SIZE: 11.5,
  SEQ_ACTOR_LH: 14.375,
  SEQ_ACTOR_SUB: 9.3,
  SEQ_ACTOR_SUB_LH: 11.25,
  SEQ_ACTOR_SUB_GAP: 3,
  SEQ_TOP_PAD: 14,
  SEQ_BOTTOM_PAD: 18,
  SEQ_MSG_H: 52,
  SEQ_TXT_SIZE: 10.3,
  SEQ_TXT_LH: 14.42,
  SEQ_NUM_SIZE: 8.5,

  // legend
  KEY_SWATCH: 12,
  KEY_SWATCH_GAP: 6,
  KEY_GAP: 16,
  KEY_TOP_GAP: 14,

  // lanes
  LANE_HEAD_W: 190,
  LANE_PAD_X: 14,
  LANE_PAD_Y: 16,
  LANE_TITLE_LH: 15,
  LANE_SUB_LH: 12.825,
  LANE_SUB_GAP: 4,
  LANE_CELL_PAD_X: 13,
  LANE_CELL_PAD_Y: 15,
  LANE_CELL_TITLE_LH: 14.375,
  LANE_CELL_GAP: 5,
  LANE_CELL_BODY_LH: 15.45,
  LANE_TITLE_SIZE: 12.5,
  LANE_SUB_SIZE: 9.5,
  LANE_CELL_TITLE: 11.5,
  LANE_CELL_BODY: 10.3,
} as const;

// ═══════════════════════════════════════════════════ palette
export const FIG_INK = {
  navy: '#0B1F3A',
  deep: '#123A63',
  teal: '#0E4C6B',
  cyan: '#5EDCF5',
  blue: '#0F4C81',
  green: '#15803D',
  amber: '#B45309',
  red: '#B91C1C',
  violet: '#6D28D9',
  slate: '#4B5C6E',
  muted: '#64748B',
  line: '#DDE5EE',
  hairline: '#E8EDF3',
  rule: '#E2E8F0',
  page: '#FBFCFE',
  chevron: '#94A3B8',
  bannerBadge: '#BFD9EC',
  laneSub: '#9FC1DC',
  tableInk: '#3F4E60',
  tableRow: '#FAFCFE',
  tableLine: '#EDF1F6',
  /** the evidence / sub-body ink the phase and case cards use */
  evidence: '#5A6A7C',
  /** dashed separator between lane cells, and a phase card's rule */
  dash: '#E2E8F0',
  /** sequence: message caption ink, lifeline, actor-strip divider */
  seqTxt: '#334155',
  lifeline: '#CBD5E1',
  actorRule: 'rgba(255,255,255,.13)',
  /** lane cell tints */
  laneOn: '#F6FAFE',
  laneOff: '#FAFBFC',
} as const;

export type FigAccentKey = 'blue' | 'teal' | 'green' | 'amber' | 'red' | 'violet' | 'slate';

export interface FigAccent {
  /** the strong accent — dot, heading, left edge */
  ink: string;
  /** tinted plane / callout background */
  bg: string;
  /** 1 px border */
  border: string;
  /** body ink inside a callout of this accent */
  body: string;
  /** callout background (a shade lighter than the plane tint for blue) */
  calloutBg: string;
}

/** Exactly the seven accents `kit.py` defines, plus the callout body inks. */
export const FIG_ACCENTS: Record<FigAccentKey, FigAccent> = {
  blue:   { ink: '#0F4C81', bg: '#EAF2F9', border: '#CFE0EF', body: '#0B2E4F', calloutBg: '#EFF6FC' },
  teal:   { ink: '#0E7490', bg: '#E6F6F9', border: '#C7E9EF', body: '#0B3C49', calloutBg: '#E6F6F9' },
  green:  { ink: '#15803D', bg: '#F1FAF3', border: '#CFE9D6', body: '#14532D', calloutBg: '#F1FAF3' },
  amber:  { ink: '#B45309', bg: '#FFFBEB', border: '#F5E1B8', body: '#78350F', calloutBg: '#FFFBEB' },
  red:    { ink: '#B91C1C', bg: '#FEF4F3', border: '#F6D5D1', body: '#7F1D1D', calloutBg: '#FEF4F3' },
  violet: { ink: '#6D28D9', bg: '#F5F1FE', border: '#DFD3F7', body: '#3B1D80', calloutBg: '#F5F1FE' },
  slate:  { ink: '#334155', bg: '#F4F6F9', border: '#DDE5EE', body: '#1F2937', calloutBg: '#F4F6F9' },
};

export const isFigAccent = (s: string): s is FigAccentKey =>
  Object.prototype.hasOwnProperty.call(FIG_ACCENTS, s);

export const figAccent = (key: string | undefined): FigAccent =>
  (key && isFigAccent(key) ? FIG_ACCENTS[key] : FIG_ACCENTS.blue);

/**
 * The inline tag colours from the document's `.tag` classes, plus the two
 * `.dflag` decision-flag tones (a tag with a 1 px outline). `border` is only
 * painted where the document paints one.
 */
export const FIG_TAGS: Record<string, { bg: string; ink: string; border?: string }> = {
  req: { bg: '#DCFCE7', ink: '#14532D' },
  tbd: { bg: '#FEF3C7', ink: '#92400E' },
  out: { bg: '#FEE2E2', ink: '#991B1B' },
  v1:  { bg: '#DBEAFE', ink: '#1E3A8A' },
  new: { bg: '#EDE9FE', ink: '#4C1D95' },
  /** `.dflag` — an open decision on a step cell */
  flag: { bg: '#FEF3C7', ink: '#92400E', border: '#F5D98B' },
  /** `.dflag.crit` — a blocking one */
  crit: { bg: '#FEE2E2', ink: '#991B1B', border: '#F5B5B5' },
};

/** The tag tone a name resolves to, with the document's own fallback. */
export const figTag = (name: string | undefined): { bg: string; ink: string; border?: string } =>
  FIG_TAGS[String(name ?? '').toLowerCase()] ?? FIG_TAGS.tbd;

// ═══════════════════════════════════════════════════ text helpers
const FIG_FONT = "'Inter Display', Inter, -apple-system, system-ui, sans-serif";

/**
 * Advance width of a string, from the same real Inter tables `labelGeometry`
 * wraps with, so a pill sized here and a label wrapped there never disagree.
 * Letter-spacing is charged after every character, which is what CSS does.
 */
export function figTextWidth(s: string, size: number, weight = 400, ls = 0): number {
  return textWidth(String(s ?? ''), size, weight, ls);
}

/** Greedy word wrap on the same advance model. Honours hard newlines. */
export function figWrap(s: string, width: number, size: number, weight = 400, ls = 0): string[] {
  const out: string[] = [];
  for (const para of String(s ?? '').split('\n')) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) { out.push(''); continue; }
    let line = words[0];
    for (let i = 1; i < words.length; i++) {
      const next = `${line} ${words[i]}`;
      if (figTextWidth(next, size, weight, ls) <= width) line = next;
      else { out.push(line); line = words[i]; }
    }
    out.push(line);
  }
  return out;
}

export interface FigTextOpts {
  size: number;
  weight?: number;
  fill?: string;
  anchor?: 'start' | 'middle' | 'end';
  ls?: number;
  /** render upper-case without rewriting the stored string */
  upper?: boolean;
}

/**
 * One `<text>` for a decoration. Every presentation attribute is explicit —
 * the decor group differs between the two renderers, so nothing may inherit.
 */
export function figText(x: number, y: number, s: string, o: FigTextOpts): string {
  const raw = String(s ?? '');
  const t = esc(o.upper ? raw.toUpperCase() : raw);
  if (!t) return '';
  const ls = o.ls ? ` letter-spacing="${n2(o.ls)}"` : '';
  return `<text x="${n2(x)}" y="${n2(y)}" font-family="${FIG_FONT}" ` +
    `font-size="${n2(o.size)}" font-weight="${o.weight ?? 400}" ` +
    `text-anchor="${o.anchor ?? 'start'}" fill="${o.fill ?? FIG_INK.navy}" ` +
    `stroke="none"${ls}>${t}</text>`;
}

/** A filled/stroked rectangle inside a decor group. */
export function figRect(
  r: Rect, o: { fill?: string; stroke?: string; width?: number; radius?: number; opacity?: number } = {},
): string {
  const rad = o.radius ?? 0;
  return `<rect x="${n2(r.x)}" y="${n2(r.y)}" width="${n2(Math.max(0, r.w))}" ` +
    `height="${n2(Math.max(0, r.h))}"${rad ? ` rx="${n2(rad)}" ry="${n2(rad)}"` : ''} ` +
    `fill="${o.fill ?? 'none'}" stroke="${o.stroke ?? 'none'}" ` +
    `stroke-width="${n2(o.width ?? 1)}"${o.opacity !== undefined ? ` opacity="${o.opacity}"` : ''}/>`;
}

export const figLine = (
  x1: number, y1: number, x2: number, y2: number,
  o: { stroke?: string; width?: number; dash?: string } = {},
): string =>
  `<path d="M${n2(x1)},${n2(y1)} L${n2(x2)},${n2(y2)}" fill="none" ` +
  `stroke="${o.stroke ?? FIG_INK.rule}" stroke-width="${n2(o.width ?? 1)}"` +
  `${o.dash ? ` stroke-dasharray="${o.dash}"` : ''}/>`;

/**
 * Wrap rich text (`**bold**`) the way `labelGeometry` wraps a label.
 *
 * Deliberately the *same* `wrapRuns` the shared label path uses, so a body
 * drawn from `decor()` and a title drawn by `labelGeometry` break their lines
 * on the same words and a cell's measured height is the height it draws at.
 */
export function figWrapRich(
  text: string | undefined, width: number, size: number, weight = 400, ls = 0,
): RichRun[][] {
  const runs = parseRich(text);
  if (!runs.length) return [];
  return wrapRuns(runs, Math.max(4, width), size, weight, ls);
}

/** Width of one already-wrapped rich line, trailing space dropped. */
export function figRichWidth(line: RichRun[], size: number, bold: Weight, ls = 0): number {
  let w = 0;
  for (let i = 0; i < line.length; i++) {
    const t = i === line.length - 1 ? line[i].text.replace(/\s+$/, '') : line[i].text;
    if (t) w += runWidth({ ...line[i], text: t }, size, bold, ls);
  }
  return w;
}

export interface FigRichOpts {
  size: number;
  /** the weight a plain run is set in */
  weight?: number;
  fill: string;
  /** ink a `**bold**` run switches to; the document darkens body bold */
  boldFill?: string;
  /** baseline-to-baseline distance */
  lh: number;
  anchor?: 'start' | 'middle' | 'end';
  ls?: number;
}

/**
 * Draw already-wrapped rich lines as `<text>` elements.
 *
 * One element per line, every presentation attribute explicit: the canvas and
 * the exporter wrap a decoration in different groups, so anything inherited is
 * a divergence. `y` is the baseline of the first line.
 */
export function figRichLines(
  x: number, y: number, lines: RichRun[][], o: FigRichOpts,
): string {
  const base = o.weight ?? 400;
  const ls = o.ls ? ` letter-spacing="${n2(o.ls)}"` : '';
  const out: string[] = [];
  lines.forEach((line, i) => {
    const inner = line.map((run) => {
      const t = esc(run.text);
      if (!t) return '';
      const bold = run.bold ? ` font-weight="${Math.max(700, base)}"` : '';
      const fill = run.bold && o.boldFill ? ` fill="${o.boldFill}"` : '';
      const ital = run.italic ? ' font-style="italic"' : '';
      return `<tspan${bold}${fill}${ital}>${t}</tspan>`;
    }).join('');
    if (!inner) return;
    out.push(`<text x="${n2(x)}" y="${n2(y + i * o.lh)}" font-family="${FIG_FONT}" ` +
      `font-size="${n2(o.size)}" font-weight="${base}" ` +
      `text-anchor="${o.anchor ?? 'start'}" fill="${o.fill}" stroke="none"${ls}` +
      ` xml:space="preserve">${inner}</text>`);
  });
  return out.join('');
}

// ═══════════════════════════════════════════════════ inline tag chip
/** Width of an inline `.tag` / `.dflag` chip carrying `text`. */
export const figTagWidth = (text: string, border = false): number =>
  figTextWidth(String(text ?? '').toUpperCase(), FIG.TAG_SIZE, 800, FIG.TAG_LS)
  + 2 * FIG.TAG_PAD_X + (border ? 2 : 0);

/**
 * One inline tag chip — the `.tag` in a table cell, the `.dflag` on a step
 * cell, the badge on a phase card. `y` is the chip's top.
 */
export function figTagChip(
  x: number, y: number, text: string, tone: { bg: string; ink: string; border?: string },
  o: { upper?: boolean; h?: number } = {},
): string {
  const label = o.upper === false ? String(text ?? '') : String(text ?? '').toUpperCase();
  const h = o.h ?? FIG.TAG_H;
  const w = figTextWidth(label, FIG.TAG_SIZE, 800, FIG.TAG_LS) + 2 * FIG.TAG_PAD_X
    + (tone.border ? 2 : 0);
  return figRect({ x, y, w, h }, {
    fill: tone.bg, radius: FIG.TAG_RADIUS,
    ...(tone.border ? { stroke: tone.border, width: 1 } : {}),
  }) + figText(x + w / 2, y + h / 2 + 3.2, label, {
    size: FIG.TAG_SIZE, weight: 800, fill: tone.ink, anchor: 'middle', ls: FIG.TAG_LS,
  });
}

/**
 * A gradient id that is stable for a given rect, so republishing the same
 * document produces byte-identical SVG and two banners never collide.
 */
export function figGradId(tag: string, r: Rect): string {
  const k = [r.x, r.y, r.w, r.h].map((v) => Math.round((Number.isFinite(v) ? v : 0) * 10)).join('_');
  return `fk_${tag}_${k}`.replace(/[^A-Za-z0-9_]/g, 'm');
}

/** A two- or three-stop linear gradient, emitted inline inside the decor group. */
export function figGradient(
  id: string, stops: Array<[number, string]>, x2 = 1, y2 = 0.5,
): string {
  const s = stops
    .map(([off, c]) => `<stop offset="${n2(off * 100)}%" stop-color="${c}"/>`)
    .join('');
  return `<linearGradient id="${id}" x1="0" y1="0" x2="${x2}" y2="${y2}">${s}</linearGradient>`;
}

// ═══════════════════════════════════════════════════ node access
/** The style colour a decoration should use, with the kit's own fallback. */
const inkOf = (n: DNode | undefined, fallback: string): string =>
  (n?.style?.color ?? fallback);
/**
 * The accent a decoration paints with.
 *
 * Several primitives set their label in navy and their *ornament* in the
 * accent — a step cell's number badge, a phase card's badge and location line
 * — so the accent cannot ride on `style.color`. It travels in
 * `meta.figAccent`, with an explicit `style.color` still winning for a node
 * the author has recoloured by hand.
 */
const accentOf = (n: DNode | undefined, fallback: string): string => {
  const key = metaStr(n, 'figAccent');
  if (key && isFigAccent(key)) return FIG_ACCENTS[key].ink;
  return n?.style?.color ?? fallback;
};
const metaStr = (n: DNode | undefined, key: string): string => {
  const v = (n?.meta as Record<string, unknown> | undefined)?.[key];
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
};

// ═══════════════════════════════════════════════════ banner
export interface BannerGeometry {
  kicker: { x: number; y: number };
  title: Rect;
  badge: Rect;
  badgeText: { x: number; y: number };
}

/** Banner sub-geometry. Pure, so the tests can assert it without rendering. */
export function bannerGeometry(r: Rect, badgeText: string): BannerGeometry {
  const w = safeW(r);
  // no badge, no pill: the title may use the room (as `bannerHeight` assumes)
  const bw = badgeText ? figTextWidth(badgeText, FIG.BANNER_BADGE_SIZE, 700, FIG.BANNER_BADGE_LS) + 26 : 0;
  const bx = r.x + w - FIG.GUTTER - bw;
  const by = r.y + safeH(r) - FIG.BANNER_PAD_B - FIG.BANNER_BADGE_H;
  return {
    kicker: { x: r.x + FIG.GUTTER, y: r.y + 37 },
    title: {
      x: r.x + FIG.GUTTER, y: r.y + 47,
      w: Math.max(40, w - 2 * FIG.GUTTER - bw - 30),
      h: Math.max(10, safeH(r) - 47 - FIG.BANNER_PAD_B),
    },
    badge: { x: bx, y: by, w: bw, h: FIG.BANNER_BADGE_H },
    badgeText: { x: bx + bw / 2, y: by + FIG.BANNER_BADGE_H / 2 + 3.5 },
  };
}

const bannerDecor = (r: Rect): string => {
  const n = nodeAt(r);
  const kicker = metaStr(n, 'figKicker');
  // A classification badge is the author's to write; none is drawn by default.
  const badgeText = metaStr(n, 'figBadge');
  const g = bannerGeometry(r, badgeText);
  const gid = figGradId('bn', r);
  const clip = `${gid}_c`;
  const glow = `${gid}_g`;
  const w = safeW(r), h = safeH(r);

  // The bar's colour, when the document has chosen one. `decor` is handed
  // geometry only, so the resolved paint rides on the node's meta — see
  // `branding/titleBar.ts`. No paint means the house navy, drawn from the same
  // literals as before, so an untouched figure is byte-identical.
  const paint = paintFromMeta(n?.meta);
  const inks = paint ? titleBarInks(paint) : null;

  const out: string[] = [];
  out.push(figGradient(gid, paint ? titleBarStops(paint)
    : [[0, FIG_INK.navy], [0.46, FIG_INK.deep], [1, FIG_INK.teal]], 1, 0.5));
  out.push(`<radialGradient id="${glow}" cx="0.5" cy="0.5" r="0.5">` +
    `<stop offset="0%" stop-color="#22D3EE" stop-opacity="0.26"/>` +
    `<stop offset="66%" stop-color="#22D3EE" stop-opacity="0"/></radialGradient>`);
  out.push(`<clipPath id="${clip}"><rect x="${n2(r.x)}" y="${n2(r.y)}" ` +
    `width="${n2(w)}" height="${n2(h)}"/></clipPath>`);
  out.push(`<g clip-path="url(#${clip})">`);
  out.push(figRect(r, { fill: `url(#${gid})` }));
  // the faint 52 px column rule the CSS lays over the gradient
  for (let x = r.x + 52; x < r.x + w; x += 52) {
    out.push(figLine(x, r.y, x, r.y + h, { stroke: '#FFFFFF', width: 1 })
      .replace('/>', ' opacity="0.05"/>'));
  }
  out.push(`<circle cx="${n2(r.x + w - 145)}" cy="${n2(r.y + 85)}" r="235" ` +
    `fill="url(#${glow})" stroke="none"/>`);
  out.push('</g>');

  if (kicker) {
    out.push(figText(g.kicker.x, g.kicker.y, kicker, {
      size: FIG.BANNER_KICKER_SIZE, weight: 700, fill: inks?.kicker ?? FIG_INK.cyan,
      ls: FIG.BANNER_KICKER_LS, upper: true,
    }));
  }
  if (badgeText) {
    out.push(figRect(g.badge, { stroke: inks?.pill ?? 'rgba(191,217,236,.4)', width: 1, radius: 5 }));
    out.push(figText(g.badgeText.x, g.badgeText.y, badgeText, {
      size: FIG.BANNER_BADGE_SIZE, weight: 700, fill: inks?.badge ?? FIG_INK.bannerBadge,
      anchor: 'middle', ls: FIG.BANNER_BADGE_LS,
    }));
  }
  return out.join('');
};

// ═══════════════════════════════════════════════════ plane
export interface PlaneGeometry {
  dot: { cx: number; cy: number; r: number };
  title: Rect;
  tag: { x: number; y: number };
  /** the band a row of cards should be laid into */
  cards: Rect;
}

export function planeGeometry(r: Rect): PlaneGeometry {
  const w = safeW(r), h = safeH(r);
  const left = r.x + FIG.PLANE_PAD_X + 1;
  const top = r.y + FIG.PLANE_PAD_T + 1;
  const gridY = top + FIG.PLANE_HEAD_H + FIG.PLANE_HEAD_GAP;
  return {
    dot: { cx: left + FIG.PLANE_DOT_R, cy: top + 7.5, r: FIG.PLANE_DOT_R },
    title: { x: left + 18, y: r.y + 15, w: Math.max(40, w * 0.55), h: 16 },
    tag: { x: r.x + w - FIG.PLANE_PAD_X - 1, y: r.y + 27.2 },
    cards: {
      x: left, y: gridY,
      w: Math.max(10, w - 2 * (FIG.PLANE_PAD_X + 1)),
      h: Math.max(10, r.y + h - FIG.PLANE_PAD_B - 1 - gridY),
    },
  };
}

/** Left edges and width of `count` evenly spaced cards inside a plane. */
export function planeCardSlots(r: Rect, count: number, gap = FIG.CARD_GAP): Rect[] {
  const g = planeGeometry(r);
  const n = Math.max(1, Math.round(count));
  const cw = (g.cards.w - (n - 1) * gap) / n;
  return Array.from({ length: n }, (_, i) => ({
    x: g.cards.x + i * (cw + gap), y: g.cards.y, w: cw, h: g.cards.h,
  }));
}

const planeDecor = (r: Rect): string => {
  const n = nodeAt(r);
  const g = planeGeometry(r);
  const ink = inkOf(n, FIG_ACCENTS.blue.ink);
  const tag = metaStr(n, 'figTag');
  let out = `<circle cx="${n2(g.dot.cx)}" cy="${n2(g.dot.cy)}" r="${n2(g.dot.r)}" ` +
    `fill="${ink}" stroke="none"/>`;
  if (tag) {
    out += figText(g.tag.x, g.tag.y, tag, {
      size: FIG.PLANE_TAG_SIZE, weight: 600, fill: FIG_INK.muted,
      anchor: 'end', ls: FIG.PLANE_TAG_LS, upper: true,
    });
  }
  return out;
};

// ═══════════════════════════════════════════════════ callout
const calloutDecor = (r: Rect): string => {
  const n = nodeAt(r);
  const ink = inkOf(n, FIG_ACCENTS.blue.ink);
  const rad = FIG.CALLOUT_RADIUS;
  const h = safeH(r);
  // the accent left edge — the CSS gives the left border the accent colour and
  // leaves the other three the tint, so only the straight run is repainted
  return figLine(r.x + 0.5, r.y + rad, r.x + 0.5, r.y + h - rad, { stroke: ink, width: 1 });
};

// ═══════════════════════════════════════════════════ chevron
export function chevronGeometry(r: Rect): { w: number; h: number; cx: number; cy: number } {
  const h = clamp(safeH(r) * 0.5, 4, 9);
  return { w: h * 1.55, h, cx: r.x + safeW(r) / 2, cy: r.y + safeH(r) / 2 };
}

// ═══════════════════════════════════════════════════ step cell
/**
 * The `.cell` of a joined `.flow` grid.
 *
 * The document sets the number badge and the head on **one baseline**
 * (`.ctop { display:flex; align-items:baseline }`), and starts the body back at
 * the cell's left padding. `labelGeometry` has one text box per node, so the
 * head is that box — indented past the badge — and the body is drawn from
 * `decor()` at full width, which is what `bodyInDecor` on the theme style says.
 */
export interface StepCellGeometry {
  /** the number badge, or a zero-width rect when the cell is unnumbered */
  badge: Rect;
  badgeText: { x: number; y: number };
  /** the head's text box — indented past the badge, on the badge's baseline */
  head: Rect;
  /** the body's text box, back at the cell's left padding */
  body: Rect;
  /** the decision flag chip's top-left */
  flag: { x: number; y: number };
  /** kept for the older call site: the head box */
  label: Rect;
}

export interface StepCellContent {
  num?: string;
  head?: string;
  body?: string;
  flag?: string;
  /** the cell has a right-hand separator (every cell but the last) */
  sep?: boolean;
}

/** Text width available inside a cell of width `w`, minus the separator. */
const stepInner = (w: number, sep: boolean): number =>
  Math.max(20, w - 2 * FIG.STEP_PAD_X - (sep ? 1 : 0));

export function stepCellGeometry(r: Rect, c: StepCellContent | string = {}): StepCellGeometry {
  const content: StepCellContent = typeof c === 'string' ? { num: c } : c;
  const num = String(content.num ?? '');
  const sep = content.sep !== false;
  const inner = stepInner(safeW(r), sep);
  const bw = num
    ? figTextWidth(num, FIG.STEP_NUM_SIZE, 800, FIG.STEP_NUM_LS) + 2 * FIG.STEP_NUM_PAD_X
    : 0;
  const top = r.y + FIG.STEP_PAD_T;
  const left = r.x + FIG.STEP_PAD_X;
  const badge: Rect = { x: left, y: top, w: bw, h: FIG.STEP_TOP_H };
  const headX = left + (bw ? bw + FIG.STEP_HEAD_GAP : 0);
  const headW = Math.max(20, inner - (bw ? bw + FIG.STEP_HEAD_GAP : 0));
  const headLines = Math.max(1, figWrapRich(content.head, headW,
    FIG.STEP_HEAD_SIZE, 700, FIG.STEP_HEAD_LS).length);
  const topH = Math.max(FIG.STEP_TOP_H, headLines * FIG.STEP_HEAD_LH);
  const bodyY = top + topH + FIG.STEP_TOP_GAP;
  const bodyLines = figWrapRich(content.body, inner, FIG.STEP_BODY_SIZE, 400).length;
  const head: Rect = { x: headX, y: top, w: headW, h: topH };
  return {
    badge,
    badgeText: { x: badge.x + bw / 2, y: badge.y + 13.4 },
    head,
    label: head,
    body: { x: left, y: bodyY, w: inner, h: Math.max(0, bodyLines * FIG.STEP_BODY_LH) },
    flag: { x: left, y: bodyY + bodyLines * FIG.STEP_BODY_LH + FIG.STEP_FLAG_GAP },
  };
}

/** The border-box height a step cell needs, `min-height` included. */
export function stepCellHeightOf(c: StepCellContent, w: number): number {
  const g = stepCellGeometry({ x: 0, y: 0, w, h: 10 }, c);
  const flagH = c.flag ? FIG.STEP_FLAG_GAP + FIG.STEP_FLAG_H : 0;
  const content = FIG.STEP_PAD_T + g.head.h + FIG.STEP_TOP_GAP + g.body.h + flagH
    + FIG.STEP_PAD_B + 1;
  return Math.max(FIG.STEP_MIN_H, Math.round(content * 100) / 100);
}

/** The tint a `gate` / `term` / `stop` step cell is washed with, top to bottom. */
export const STEP_TONES: Record<string, { tint: string; num: string }> = {
  gate: { tint: '#FFFBEB', num: FIG_INK.amber },
  term: { tint: '#F1FAF3', num: FIG_INK.green },
  stop: { tint: '#FEF4F3', num: FIG_INK.red },
};

const stepContentOf = (n: DNode | undefined, sep: boolean): StepCellContent => ({
  num: metaStr(n, 'figNum'),
  head: n?.text ?? '',
  body: n?.body ?? '',
  flag: metaStr(n, 'figFlag'),
  sep,
});

const stepCellDecor = (r: Rect): string => {
  const n = nodeAt(r);
  const sep = metaStr(n, 'figSep') !== 'off';
  const c = stepContentOf(n, sep);
  const g = stepCellGeometry(r, c);
  const tone = STEP_TONES[metaStr(n, 'figTone')];
  const ink = tone ? tone.num : accentOf(n, FIG_ACCENTS.blue.ink);
  const w = safeW(r), h = safeH(r);
  const corners = parseCorners(metaStr(n, 'figCorners'));
  const out: string[] = [];

  // the `gate` / `term` / `stop` wash, clipped to the cell's own corners
  if (tone) {
    const gid = figGradId('sc', r);
    out.push(figGradient(gid, [[0, tone.tint], [1, '#FFFFFF']], 0, 1));
    out.push(`<path d="${rrPathCorners(r, FIG.FLOW_RADIUS, corners)}" fill="url(#${gid})" ` +
      `stroke="none" stroke-width="0"/>`);
  }
  // the joined grid's 1 px separators — right and bottom, in the hairline ink
  if (sep) out.push(figLine(r.x + w - 0.5, r.y, r.x + w - 0.5, r.y + h, { stroke: FIG_INK.hairline, width: 1 }));
  out.push(figLine(r.x, r.y + h - 0.5, r.x + w, r.y + h - 0.5, { stroke: FIG_INK.hairline, width: 1 }));

  if (c.num) {
    out.push(figRect(g.badge, { fill: ink, radius: 4 }));
    out.push(figText(g.badgeText.x, g.badgeText.y, c.num, {
      size: FIG.STEP_NUM_SIZE, weight: 800, fill: '#FFFFFF', anchor: 'middle', ls: FIG.STEP_NUM_LS,
    }));
  }
  if (c.body) {
    out.push(figRichLines(g.body.x, g.body.y + 11.7,
      figWrapRich(c.body, g.body.w, FIG.STEP_BODY_SIZE, 400), {
        size: FIG.STEP_BODY_SIZE, weight: 400, lh: FIG.STEP_BODY_LH,
        fill: FIG_INK.slate, boldFill: FIG_INK.navy,
      }));
  }
  if (c.flag) {
    // the document's `.dflag` has no text-transform, unlike every other chip
    out.push(figTagChip(g.flag.x, g.flag.y, `⚠ ${c.flag}`,
      figTag(metaStr(n, 'figFlagTone') || 'flag'), { upper: false }));
  }
  return out.join('');
};

// ═══════════════════════════════════════════════════ phase / case card
/**
 * The recurring tinted card of Figure 2 and Figure 29: a number or tag badge,
 * a title block with a minimum height so every card's rule lines up, an
 * optional accent location line, a dashed rule and the evidence copy.
 *
 * Only the title goes through `labelGeometry`; everything under the badge is
 * drawn from `decor()`, because the rule and the location line sit *between*
 * the title and the body and one text box cannot express that.
 */
export interface PhaseCardGeometry {
  badge: { x: number; y: number };
  title: Rect;
  loc: Rect;
  rule: { y: number; x1: number; x2: number };
  evidence: Rect;
  /** the accent bar down the left edge, when the card has one */
  edge: number;
}

export interface PhaseCardContent {
  num?: string;
  title?: string;
  loc?: string;
  body?: string;
  /** title block minimum height — 44 in Figure 2, 32 in Figure 29 */
  minTitle?: number;
  /** width of the left accent bar; 0 for none */
  edge?: number;
  titleSize?: number;
  bodySize?: number;
}

export function phaseCardGeometry(r: Rect, c: PhaseCardContent = {}): PhaseCardGeometry {
  const edge = Math.max(0, c.edge ?? 0);
  const left = r.x + Math.max(edge, 1) + FIG.PHASE_PAD_X;
  const right = r.x + safeW(r) - 1 - FIG.PHASE_PAD_X;
  const inner = Math.max(20, right - left);
  const tSize = c.titleSize ?? FIG.PHASE_TITLE_SIZE;
  const bSize = c.bodySize ?? FIG.PHASE_EV_SIZE;
  const tLH = tSize * (FIG.PHASE_TITLE_LH / FIG.PHASE_TITLE_SIZE);
  const badgeY = r.y + 1 + FIG.PHASE_PAD_T;
  const titleY = badgeY + FIG.PHASE_BADGE_H + FIG.PHASE_BADGE_GAP;
  const titleH = Math.max(c.minTitle ?? FIG.PHASE_TITLE_MIN,
    Math.max(1, figWrapRich(c.title, inner, tSize, 700).length) * tLH);
  const locLines = c.loc ? Math.max(1, figWrap(c.loc, inner, FIG.PHASE_LOC_SIZE, 600).length) : 0;
  const locY = titleY + titleH + FIG.PHASE_TITLE_GAP;
  const locH = locLines * FIG.PHASE_LOC_LH;
  const ruleY = locY + locH + (locLines ? FIG.PHASE_LOC_GAP : 0);
  const evY = ruleY + 1 + FIG.PHASE_RULE_GAP;
  const evLines = figWrapRich(c.body, inner, bSize, 400).length;
  return {
    badge: { x: left, y: badgeY },
    title: { x: left, y: titleY, w: inner, h: titleH },
    loc: { x: left, y: locY, w: inner, h: locH },
    rule: { y: ruleY, x1: left, x2: right },
    evidence: { x: left, y: evY, w: inner, h: evLines * (bSize * (FIG.PHASE_EV_LH / FIG.PHASE_EV_SIZE)) },
    edge,
  };
}

/** The height a phase card needs for its content at width `w`. */
export function phaseCardHeight(c: PhaseCardContent, w: number): number {
  const g = phaseCardGeometry({ x: 0, y: 0, w, h: 10 }, c);
  return Math.round((g.evidence.y + g.evidence.h + FIG.PHASE_PAD_B + 1) * 100) / 100;
}

const phaseContentOf = (n: DNode | undefined, r: Rect): PhaseCardContent => {
  const numMin = Number(metaStr(n, 'figMinTitle'));
  const numEdge = Number(metaStr(n, 'figEdge'));
  void r;
  return {
    num: metaStr(n, 'figNum'),
    title: n?.text ?? '',
    loc: metaStr(n, 'figLoc'),
    body: n?.body ?? '',
    ...(Number.isFinite(numMin) && metaStr(n, 'figMinTitle') ? { minTitle: numMin } : {}),
    ...(Number.isFinite(numEdge) && metaStr(n, 'figEdge') ? { edge: numEdge } : {}),
    titleSize: n?.style?.fontSize ?? FIG.PHASE_TITLE_SIZE,
    bodySize: n?.style?.bodySize ?? FIG.PHASE_EV_SIZE,
  };
};

const phaseCardDecor = (r: Rect): string => {
  const n = nodeAt(r);
  const c = phaseContentOf(n, r);
  const g = phaseCardGeometry(r, c);
  const ink = accentOf(n, FIG_ACCENTS.blue.ink);
  const line = n?.style?.stroke ?? FIG_ACCENTS.blue.border;
  const out: string[] = [];
  if (g.edge > 0) {
    out.push(figRect({ x: r.x, y: r.y + FIG.PHASE_RADIUS / 2, w: g.edge, h: Math.max(1, safeH(r) - FIG.PHASE_RADIUS) },
      { fill: ink }));
  }
  if (c.num) out.push(figTagChip(g.badge.x, g.badge.y, c.num, { bg: ink, ink: '#FFFFFF' }, { h: FIG.PHASE_BADGE_H }));
  if (c.loc) {
    out.push(figRichLines(g.loc.x, g.loc.y + 9.4, figWrapRich(c.loc, g.loc.w, FIG.PHASE_LOC_SIZE, 600).length
      ? figWrapRich(c.loc, g.loc.w, FIG.PHASE_LOC_SIZE, 600) : [], {
      size: FIG.PHASE_LOC_SIZE, weight: 600, lh: FIG.PHASE_LOC_LH, fill: ink,
    }));
  }
  out.push(figLine(g.rule.x1, g.rule.y + 0.5, g.rule.x2, g.rule.y + 0.5,
    { stroke: line, width: 1, dash: '3 3' }));
  if (c.body) {
    const bSize = c.bodySize ?? FIG.PHASE_EV_SIZE;
    const bLH = bSize * (FIG.PHASE_EV_LH / FIG.PHASE_EV_SIZE);
    out.push(figRichLines(g.evidence.x, g.evidence.y + bSize, figWrapRich(c.body, g.evidence.w, bSize, 400), {
      size: bSize, weight: 400, lh: bLH, fill: FIG_INK.evidence, boldFill: FIG_INK.navy,
    }));
  }
  return out.join('');
};

// ═══════════════════════════════════════════════════ glyph arrow
/** `→` / `←` / `↔` / `▼` / `▲`, drawn as geometry so no font is involved. */
export function figArrowPath(r: Rect, dir: string): string {
  const w = safeW(r), h = safeH(r);
  const cx = r.x + w / 2, cy = r.y + h / 2;
  const d = (dir || 'right').toLowerCase();
  const head = (x: number, y: number, sx: number, sy: number): string =>
    polyTri(x, y, sx, sy);
  if (d === 'down' || d === 'up') {
    const s = Math.min(9, h / 2);
    const sign = d === 'down' ? 1 : -1;
    return `M${n2(cx - s * 0.86)},${n2(cy - sign * s / 2)} L${n2(cx + s * 0.86)},${n2(cy - sign * s / 2)} ` +
      `L${n2(cx)},${n2(cy + sign * s)} Z`;
  }
  const half = Math.min(8, w / 2 - 1);
  const bar = `M${n2(cx - half)},${n2(cy)} L${n2(cx + half)},${n2(cy)}`;
  if (d === 'both') return `${bar} ${head(cx + half, cy, 1, 0)} ${head(cx - half, cy, -1, 0)}`;
  if (d === 'left') return `${bar} ${head(cx - half, cy, -1, 0)}`;
  return `${bar} ${head(cx + half, cy, 1, 0)}`;
}

const polyTri = (x: number, y: number, sx: number, sy: number): string => {
  const k = 5;
  if (sy) return `M${n2(x - k)},${n2(y - sy * k)} L${n2(x + k)},${n2(y - sy * k)} L${n2(x)},${n2(y)} Z`;
  return `M${n2(x - sx * k * 1.6)},${n2(y - k)} L${n2(x - sx * k * 1.6)},${n2(y + k)} L${n2(x)},${n2(y)} Z`;
};

// ═══════════════════════════════════════════════════ sequence
const actorDecor = (r: Rect): string => {
  const n = nodeAt(r);
  const gid = figGradId('ac', r);
  const corners = parseCorners(metaStr(n, 'figCorners'));
  const out = [figGradient(gid, [[0, FIG_INK.navy], [1, FIG_INK.deep]], 0.6, 1)];
  out.push(`<path d="${rrPathCorners(r, FIG.SEQ_RADIUS, corners)}" fill="url(#${gid})" ` +
    `stroke="none" stroke-width="0"/>`);
  if (metaStr(n, 'figSep') !== 'off') {
    out.push(figLine(r.x + safeW(r) - 0.5, r.y, r.x + safeW(r) - 0.5, r.y + safeH(r),
      { stroke: FIG_INK.actorRule, width: 1 }));
  }
  return out.join('');
};

/**
 * One sequence message. The node spans the arrow horizontally and one message
 * row vertically; the rule sits on the row's centre line, the caption above it
 * and the sequence number as a small navy chip in front of the first line.
 */
export interface MsgGeometry {
  line: { y: number; x1: number; x2: number };
  /** the caption box — bottom-aligned just above the rule */
  caption: Rect;
  dir: 'right' | 'left';
}

export function msgGeometry(r: Rect, dir?: string, self: boolean | string = false): MsgGeometry {
  const h = safeH(r), w = safeW(r);
  const y = r.y + h / 2;
  if (self) {
    // the loop occupies the node; the caption sits beside it, on the centre
    const mirror = self === 'left';
    const cw = Math.max(40, w * 5);
    return {
      line: { y, x1: r.x, x2: r.x + w },
      caption: {
        x: mirror ? r.x - 10 - cw : r.x + w + 10,
        y: r.y + h / 4, w: cw, h: Math.max(10, h / 2),
      },
      dir: mirror ? 'left' : 'right',
    };
  }
  return {
    line: { y, x1: r.x, x2: r.x + w },
    caption: { x: r.x + 8, y: r.y, w: Math.max(20, w - 16), h: Math.max(10, h / 2 - 4) },
    dir: (dir ?? 'right').toLowerCase() === 'left' ? 'left' : 'right',
  };
}

/** The return loop a self-message draws instead of a straight rule. */
export const msgLoopPath = (r: Rect, mirror = false): string => {
  const w = safeW(r), h = safeH(r);
  const top = r.y + 13, bot = r.y + h - 13, k = 9;
  if (mirror) {
    return `M${n2(r.x + w)},${n2(top)} L${n2(r.x + k)},${n2(top)} ` +
      `A${n2(k)},${n2(k)} 0 0 0 ${n2(r.x)},${n2(top + k)} ` +
      `L${n2(r.x)},${n2(bot - k)} ` +
      `A${n2(k)},${n2(k)} 0 0 0 ${n2(r.x + k)},${n2(bot)} L${n2(r.x + w)},${n2(bot)}`;
  }
  return `M${n2(r.x)},${n2(top)} L${n2(r.x + w - k)},${n2(top)} ` +
    `A${n2(k)},${n2(k)} 0 0 1 ${n2(r.x + w)},${n2(top + k)} ` +
    `L${n2(r.x + w)},${n2(bot - k)} ` +
    `A${n2(k)},${n2(k)} 0 0 1 ${n2(r.x + w - k)},${n2(bot)} L${n2(r.x)},${n2(bot)}`;
};

const msgDecor = (r: Rect): string => {
  const n = nodeAt(r);
  const selfMode = metaStr(n, 'figSelf');
  const self = selfMode === 'right' || selfMode === 'left';
  const g = msgGeometry(r, metaStr(n, 'figDir'), self ? selfMode : false);
  const ink = n?.style?.stroke ?? FIG_ACCENTS.blue.ink;
  const out: string[] = [];
  const mirror = selfMode === 'left';
  // when a connector owns the rule it owns the arrowhead with it
  if (metaStr(n, 'figLine') !== 'edge') {
    const tip = self ? (mirror ? r.x + safeW(r) : r.x) : (g.dir === 'right' ? g.line.x2 : g.line.x1);
    const ay = self ? r.y + safeH(r) - 13 : g.line.y;
    const back = self ? (mirror ? tip - 9 : tip + 9) : (g.dir === 'right' ? tip - 9 : tip + 9);
    out.push(`<path d="M${n2(back)},${n2(ay - 5)} L${n2(tip)},${n2(ay)} ` +
      `L${n2(back)},${n2(ay + 5)} Z" fill="${ink}" stroke="none" stroke-width="0"/>`);
  }
  const num = metaStr(n, 'figNum');
  if (num) {
    // the badge leads the caption's first line; the caption is centred, so the
    // line's own left edge is where it goes
    const lines = figWrapRich(n?.text ?? '', g.caption.w, FIG.SEQ_TXT_SIZE, 400);
    const first = lines.length ? figRichWidth(lines[0], FIG.SEQ_TXT_SIZE, false) : 0;
    const bw = figTextWidth(num, FIG.SEQ_NUM_SIZE, 800) + 8;
    const bottom = g.caption.y + g.caption.h;
    const nLines = Math.max(1, lines.length);
    const firstY = self
      ? g.caption.y + (g.caption.h - nLines * FIG.SEQ_TXT_LH) / 2
      : bottom - nLines * FIG.SEQ_TXT_LH;
    const left = self
      ? (mirror ? g.caption.x + g.caption.w - first : g.caption.x)
      : g.caption.x + g.caption.w / 2 - first / 2;
    out.push(figRect({ x: left - bw - 5, y: firstY + 1.5, w: bw, h: 12 },
      { fill: ink, radius: 3 }));
    out.push(figText(left - bw / 2 - 5, firstY + 10.4, num, {
      size: FIG.SEQ_NUM_SIZE, weight: 800, fill: '#FFFFFF', anchor: 'middle',
    }));
  }
  return out.join('');
};

// ═══════════════════════════════════════════════════ footnote

const noteDecor = (r: Rect): string =>
  figLine(r.x, r.y + 0.5, r.x + safeW(r), r.y + 0.5, { stroke: FIG_INK.rule, width: 1 });

// ═══════════════════════════════════════════════════ lanes
const laneHeadDecor = (r: Rect): string => {
  const n = nodeAt(r);
  const gid = figGradId('lh', r);
  const corners = parseCorners(metaStr(n, 'figCorners'));
  const rule = metaStr(n, 'figRule') === 'bottom'
    ? figLine(r.x, r.y + safeH(r) - 0.5, r.x + safeW(r), r.y + safeH(r) - 0.5,
      { stroke: FIG_INK.hairline, width: 1 })
    : '';
  return figGradient(gid, [[0, FIG_INK.navy], [1, FIG_INK.deep]], 0.6, 1) +
    `<path d="${rrPathCorners(r, FIG.PANEL_RADIUS, corners)}" fill="url(#${gid})" ` +
    `stroke="none" stroke-width="0"/>` + rule;
};

/** `.node.on` / `.node.off` / `.node.em` — the three lane-cell washes. */
export const LANE_TONES: Record<string, string> = {
  on: FIG_INK.laneOn,
  off: FIG_INK.laneOff,
  em: '#FFFBEB',
};

const laneCellDecor = (r: Rect): string => {
  const n = nodeAt(r);
  const out: string[] = [];
  if (metaStr(n, 'figSep') !== 'off') {
    out.push(figLine(r.x + safeW(r) - 0.5, r.y, r.x + safeW(r) - 0.5, r.y + safeH(r),
      { stroke: FIG_INK.dash, width: 1, dash: '3 3' }));
  }
  if (metaStr(n, 'figRule') === 'bottom') {
    out.push(figLine(r.x, r.y + safeH(r) - 0.5, r.x + safeW(r), r.y + safeH(r) - 0.5,
      { stroke: FIG_INK.hairline, width: 1 }));
  }
  return out.join('');
};

// ═══════════════════════════════════════════════════ table
export interface FigTableModel {
  cols: number;
  /** column widths as fractions of the node width, summing to 1 */
  colW: number[];
  header: string[];
  rows: string[][];
  /** style the first body column as a bold key column */
  keyColumn: boolean;
}

export function defaultFigTable(): FigTableModel {
  return {
    cols: 3, colW: [1 / 3, 1 / 3, 1 / 3],
    header: ['Column 1', 'Column 2', 'Column 3'],
    rows: [['', '', ''], ['', '', '']],
    keyColumn: true,
  };
}

const normFractions = (raw: unknown, cols: number): number[] => {
  const src = Array.isArray(raw) ? raw.map((v) => (Number(v) > 0 ? Number(v) : 0)) : [];
  const out = Array.from({ length: cols }, (_, i) => src[i] ?? 0);
  const sum = out.reduce((a, b) => a + b, 0);
  if (sum <= 0) return Array.from({ length: cols }, () => 1 / cols);
  return out.map((v) => (v > 0 ? v : 0.02) / sum);
};

/** Read (and repair) the table model on a node. Never throws. */
export function readFigTable(node: Pick<DNode, 'meta'> | null | undefined): FigTableModel {
  const raw = (node?.meta as Record<string, unknown> | undefined)?.figTable as
    Partial<FigTableModel> | undefined;
  if (!raw || typeof raw !== 'object') return defaultFigTable();
  const header = Array.isArray(raw.header) ? raw.header.map((v) => String(v ?? '')) : [];
  const rowsIn = Array.isArray(raw.rows) ? raw.rows : [];
  const cols = clamp(
    Math.round(Number(raw.cols) || 0) || Math.max(1, header.length, ...rowsIn.map((r) => (Array.isArray(r) ? r.length : 1))),
    1, 16,
  );
  return {
    cols,
    colW: normFractions(raw.colW, cols),
    header: Array.from({ length: cols }, (_, i) => header[i] ?? ''),
    rows: rowsIn.map((row) => Array.from({ length: cols },
      (_, i) => String((Array.isArray(row) ? row[i] : '') ?? ''))),
    keyColumn: raw.keyColumn !== false,
  };
}

/**
 * A table cell that is a coloured tag rather than prose.
 *
 * Figures 26 and 31 put `.tag` chips in a cell — `REQUIRED — MECHANISM TBD`,
 * `D-01` — so a cell whose text is `[tone] LABEL` is drawn as a chip in that
 * tone instead of typeset. The tone names are the keys of `FIG_TAGS`.
 */
export interface CellTag { tone: string; text: string }

const CELL_TAG_RE = /^\s*\[([a-z0-9]+)\]\s*([\s\S]*)$/i;

export function readCellTag(cell: string): CellTag | null {
  const m = CELL_TAG_RE.exec(String(cell ?? ''));
  if (!m) return null;
  const tone = m[1].toLowerCase();
  if (!Object.prototype.hasOwnProperty.call(FIG_TAGS, tone)) return null;
  return { tone, text: m[2].trim() };
}

/** The plain text of a cell, chip markup stripped — what a text check sees. */
export const cellPlainText = (cell: string): string =>
  readCellTag(cell)?.text ?? String(cell ?? '');

export interface FigTableGeometry {
  /** left edge of every column, plus the right edge of the last */
  xs: number[];
  /** header band height */
  headH: number;
  /** top y of every body row, plus the bottom of the last */
  ys: number[];
  /** wrapped lines per cell, row-major */
  lines: string[][][];
  headLines: string[][];
  /** the height the table wants for this content */
  height: number;
}

/**
 * Lay a table out. Row heights follow the wrapped content, exactly like the
 * `<table>` the document was printed from, so a long cell grows its row instead
 * of overflowing.
 */
export function figTableGeometry(r: Rect, m: FigTableModel): FigTableGeometry {
  const w = safeW(r);
  const xs: number[] = [r.x];
  let acc = 0;
  for (let c = 0; c < m.cols; c++) { acc += m.colW[c] ?? 1 / m.cols; xs.push(r.x + w * Math.min(1, acc)); }
  xs[xs.length - 1] = r.x + w;

  const inner = (c: number): number => Math.max(12, xs[c + 1] - xs[c] - 2 * FIG.TABLE_PAD_X);
  const headLines = m.header.map((t, c) =>
    figWrap(t.toUpperCase(), inner(c), FIG.TABLE_HEAD_SIZE, 700, FIG.TABLE_HEAD_LS));
  const headRows = Math.max(1, ...headLines.map((l) => l.length));
  const headH = 2 * FIG.TABLE_HEAD_PAD_Y + headRows * 14.2;

  const lines = m.rows.map((row) => row.map((t, c) => {
    const tag = readCellTag(t);
    if (tag) return [tag.text];
    return figWrap(t, inner(c), FIG.TABLE_CELL_SIZE, m.keyColumn && c === 0 ? 700 : 400);
  }));
  const ys: number[] = [r.y + headH];
  for (let i = 0; i < lines.length; i++) {
    const rows = Math.max(1, ...lines[i].map((l, c) =>
      (readCellTag(m.rows[i]?.[c] ?? '') ? 1 : l.length)));
    ys.push(ys[ys.length - 1] + 2 * FIG.TABLE_CELL_PAD_Y + rows * FIG.TABLE_CELL_LH);
  }
  return { xs, headH, ys, lines, headLines, height: ys[ys.length - 1] - r.y };
}

/** The height a `figTable` node needs for its content at width `w`. */
export const figTableHeight = (w: number, m: FigTableModel): number =>
  figTableGeometry({ x: 0, y: 0, w, h: 10 }, m).height;

const tableDecorFig = (r: Rect): string => {
  const node = nodeAt(r);
  const m = readFigTable(node);
  const g = figTableGeometry(r, m);
  const w = safeW(r);
  const gid = figGradId('tb', r);
  const clip = `${gid}_c`;
  const out: string[] = [];

  out.push(figGradient(gid, [[0, FIG_INK.navy], [1, FIG_INK.deep]], 0.6, 1));
  out.push(`<clipPath id="${clip}"><rect x="${n2(r.x)}" y="${n2(r.y)}" width="${n2(w)}" ` +
    `height="${n2(safeH(r))}" rx="${n2(FIG.TABLE_RADIUS)}" ry="${n2(FIG.TABLE_RADIUS)}"/></clipPath>`);
  out.push(`<g clip-path="url(#${clip})">`);

  // header band
  out.push(figRect({ x: r.x, y: r.y, w, h: g.headH }, { fill: `url(#${gid})` }));
  // zebra rows — `tr:nth-child(even)` counts the header, so body row 0 is tinted
  for (let i = 0; i < g.ys.length - 1; i++) {
    if (i % 2 === 0) {
      out.push(figRect({ x: r.x, y: g.ys[i], w, h: g.ys[i + 1] - g.ys[i] },
        { fill: FIG_INK.tableRow }));
    }
    if (i > 0) out.push(figLine(r.x, g.ys[i], r.x + w, g.ys[i], { stroke: FIG_INK.tableLine, width: 1 }));
  }
  out.push('</g>');

  // header text
  g.headLines.forEach((lines, c) => {
    lines.forEach((ln, i) => {
      out.push(figText(g.xs[c] + FIG.TABLE_PAD_X, r.y + FIG.TABLE_HEAD_PAD_Y + 10.4 + i * 14.2, ln, {
        size: FIG.TABLE_HEAD_SIZE, weight: 700, fill: '#FFFFFF', ls: FIG.TABLE_HEAD_LS,
      }));
    });
  });

  // cells — a `[tone] LABEL` cell is a chip, everything else is rich text
  m.rows.forEach((row, ri) => {
    row.forEach((raw, c) => {
      const x = g.xs[c] + FIG.TABLE_PAD_X;
      const y = g.ys[ri] + FIG.TABLE_CELL_PAD_Y;
      const tag = readCellTag(raw);
      if (tag) {
        out.push(figTagChip(x, y - 1, tag.text, figTag(tag.tone)));
        return;
      }
      const key = m.keyColumn && c === 0;
      const width = Math.max(12, g.xs[c + 1] - g.xs[c] - 2 * FIG.TABLE_PAD_X);
      out.push(figRichLines(x, y + 11.6,
        figWrapRich(raw, width, FIG.TABLE_CELL_SIZE, key ? 700 : 400), {
          size: FIG.TABLE_CELL_SIZE, weight: key ? 700 : 400, lh: FIG.TABLE_CELL_LH,
          fill: key ? FIG_INK.navy : FIG_INK.tableInk, boldFill: FIG_INK.navy,
        }));
    });
  });
  return out.join('');
};

// ═══════════════════════════════════════════════════ the shape defs
const pad = (r: Rect, px: number, py: number): Rect => ({
  x: r.x + px, y: r.y + py,
  w: Math.max(4, safeW(r) - 2 * px), h: Math.max(4, safeH(r) - 2 * py),
});

/**
 * The kit's shape registry. These are merged into `SHAPES` as core kinds (not
 * stencils) because several of them — the chevron above all — are deliberately
 * small glyphs inside a wide node, which the stencil contract forbids.
 */
export const FIGKIT_SHAPES = {
  figBanner: {
    label: 'Figure banner', group: 'arch', size: [FIG.PAGE_W, 105],
    path: (r) => rrPath(r, 0),
    decor: bannerDecor,
    inset: (r) => bannerGeometry(r, metaStr(nodeAt(r), 'figBadge')).title,
  },
  figPlane: {
    label: 'Plane', group: 'arch', size: [FIG.BODY_W, 128],
    path: (r, o) => rrPath(r, o?.radius ?? FIG.PLANE_RADIUS),
    decor: planeDecor,
    inset: (r) => planeGeometry(r).title,
  },
  figCard: {
    label: 'Figure card', group: 'basic', size: [230, 69],
    path: (r, o) => rrPath(r, o?.radius ?? FIG.CARD_RADIUS),
    inset: (r) => pad(r, FIG.CARD_PAD_X + 1, FIG.CARD_PAD_Y + 1),
  },
  figCallout: {
    label: 'Callout', group: 'annotate', size: [485, 99],
    path: (r, o) => rrPath(r, o?.radius ?? FIG.CALLOUT_RADIUS),
    decor: calloutDecor,
    inset: (r) => pad(r, FIG.CALLOUT_PAD_X + 1, FIG.CALLOUT_PAD_Y + 1),
  },
  figChevron: {
    label: 'Section chevron', group: 'annotate', size: [FIG.BODY_W, 15],
    path: (r) => {
      const g = chevronGeometry(r);
      return `M${n2(g.cx - g.w / 2)},${n2(g.cy - g.h / 2)} L${n2(g.cx + g.w / 2)},${n2(g.cy - g.h / 2)} ` +
        `L${n2(g.cx)},${n2(g.cy + g.h / 2)} Z`;
    },
    inset: (r) => ({ x: r.x, y: r.y + safeH(r), w: safeW(r), h: 0 }),
  },
  figChip: {
    label: 'Status chip', group: 'annotate', size: [116, 19],
    path: (r, o) => rrPath(r, o?.radius ?? safeH(r) / 2),
    inset: (r) => pad(r, 7, 2),
  },
  figStepCell: {
    label: 'Step cell', group: 'flow', size: [245, 137],
    // a cell at the corner of a joined grid carries the container's rounding,
    // because an SVG has no `overflow:hidden` to clip it with
    path: (r) => rrPathCorners(r, FIG.FLOW_RADIUS, parseCorners(metaStr(nodeAt(r), 'figCorners'))),
    decor: stepCellDecor,
    inset: (r) => stepCellGeometry(r, stepContentOf(nodeAt(r), metaStr(nodeAt(r), 'figSep') !== 'off')).head,
  },
  figPhaseCard: {
    label: 'Phase card', group: 'basic', size: [155, 170],
    path: (r, o) => rrPath(r, o?.radius ?? FIG.PHASE_RADIUS),
    decor: phaseCardDecor,
    inset: (r) => phaseCardGeometry(r, phaseContentOf(nodeAt(r), r)).title,
  },
  figFlow: {
    label: 'Figure panel', group: 'arch', size: [FIG.BODY_W, 200],
    path: (r, o) => rrPath(r, o?.radius ?? FIG.PANEL_RADIUS),
    // the panel is pure container: its own caption sits above it
    inset: (r) => ({ x: r.x, y: r.y - 24, w: safeW(r), h: 20 }),
  },
  figArrow: {
    label: 'Flow arrow', group: 'annotate', size: [FIG.ARROW_W, 30],
    path: (r) => figArrowPath(r, metaStr(nodeAt(r), 'figDir')),
    inset: (r) => ({ x: r.x, y: r.y + safeH(r), w: safeW(r), h: 0 }),
  },
  figActor: {
    label: 'Sequence actor', group: 'arch', size: [196, 55],
    path: (r) => rrPathCorners(r, FIG.SEQ_RADIUS, parseCorners(metaStr(nodeAt(r), 'figCorners'))),
    decor: actorDecor,
    inset: (r) => pad(r, FIG.SEQ_ACTOR_PAD_X, FIG.SEQ_ACTOR_PAD_Y),
  },
  figLifeline: {
    label: 'Lifeline', group: 'flow', size: [196, 200],
    // the dash pattern and ink are the theme's, so the line stays restyleable
    path: (r) => `M${n2(r.x + safeW(r) / 2)},${n2(r.y)} L${n2(r.x + safeW(r) / 2)},${n2(r.y + safeH(r))}`,
    inset: (r) => ({ x: r.x, y: r.y - 20, w: safeW(r), h: 16 }),
  },
  figMsg: {
    label: 'Sequence message', group: 'flow', size: [196, 52],
    // the rule is the outline — restyleable like any other stroke; `decor`
    // adds the arrowhead and the sequence-number chip
    path: (r) => {
      const n = nodeAt(r);
      // `line: edge` — a real `DEdge` bound to the two lifelines draws the rule
      // and the arrowhead; the node is then only the caption and its number.
      if (metaStr(n, 'figLine') === 'edge') return '';
      const mode = metaStr(n, 'figSelf');
      if (mode === 'right' || mode === 'left') return msgLoopPath(r, mode === 'left');
      return `M${n2(r.x)},${n2(r.y + safeH(r) / 2)} L${n2(r.x + safeW(r))},${n2(r.y + safeH(r) / 2)}`;
    },
    decor: msgDecor,
    inset: (r) => {
      const mode = metaStr(nodeAt(r), 'figSelf');
      return msgGeometry(r, metaStr(nodeAt(r), 'figDir'),
        mode === 'right' || mode === 'left' ? mode : false).caption;
    },
  },
  figTable: {
    label: 'Figure table', group: 'basic', size: [FIG.BODY_W, 220],
    path: (r, o) => rrPath(r, o?.radius ?? FIG.TABLE_RADIUS),
    decor: tableDecorFig,
    // the grid owns the interior, so the node's own caption sits above it
    inset: (r) => ({ x: r.x, y: r.y - 24, w: safeW(r), h: 20 }),
  },
  figNote: {
    label: 'Footer note', group: 'annotate', size: [FIG.BODY_W, 30],
    path: (r) => rrPath(r, 0),
    decor: noteDecor,
    inset: (r) => ({
      x: r.x, y: r.y + FIG.NOTE_RULE_GAP,
      w: safeW(r), h: Math.max(6, safeH(r) - FIG.NOTE_RULE_GAP),
    }),
  },
  figKey: {
    label: 'Legend item', group: 'annotate', size: [180, 16],
    path: (r) => rrPath({ x: r.x, y: r.y + safeH(r) / 2 - 6, w: 12, h: 12 }, 3),
    inset: (r) => ({ x: r.x + 18, y: r.y, w: Math.max(10, safeW(r) - 18), h: safeH(r) }),
  },
  figLaneHead: {
    label: 'Lane header', group: 'arch', size: [FIG.LANE_HEAD_W, 86],
    path: (r, o) => rrPath(r, o?.radius ?? 0),
    decor: laneHeadDecor,
    inset: (r) => pad(r, 14, 16),
  },
  figLaneCell: {
    label: 'Lane cell', group: 'arch', size: [198, 86],
    path: (r, o) => rrPath(r, o?.radius ?? 0),
    decor: laneCellDecor,
    inset: (r) => pad(r, 13, 15),
  },
} satisfies Record<string, ShapeDef>;

export type FigKitKind = keyof typeof FIGKIT_SHAPES;
export const FIGKIT_KINDS = Object.keys(FIGKIT_SHAPES) as FigKitKind[];
