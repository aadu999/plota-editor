/**
 * `mode: figure` — the A9 document dialect of the DSL.
 *
 * The 31 Plota figures are page layouts, not free-form graphs: a banner, then a
 * column of full-width blocks (planes, callout rows, tables, section labels),
 * then a footnote. So this mode has no auto-router and no force layout. It
 * stacks blocks down the page using the document's own spacing rules and gives
 * every block the width of the text column, which is exactly how the printed
 * artwork was produced.
 *
 * Everything here is pure: source in, geometry out. `tests/figureDsl.test.mjs`
 * pins the numbers against the measurements in `scratch/figdiff/README.md`.
 */
import type { DNode, NodeStyle, ShapeKind } from '../engine/types';
import {
  FIG, FIG_ACCENTS, FIG_INK, FIG_TAGS, LANE_TONES, figAccent, figTableHeight,
  figTextWidth, figWrap, figWrapRich, phaseCardHeight, readFigTable, stepCellHeightOf,
} from '../stencils/figkit.ts';

// ───────────────────────────────────────────── vocabulary
/**
 * Figure words. A line may start with one of these instead of carrying a
 * `[shape: …]`, so a rebuilt figure reads like the document it reproduces:
 *
 *     plane edge "EDGE  /  Plota" [accent: blue, tag: On-site device] {
 *       card sensors "Sensors & Interfaces" [body: sensor inputs, telemetry …]
 *     }
 *     chevron
 *     callouts {
 *       callout terms "Terminology correction" [accent: blue, body: …]
 *     }
 */
export const FIGURE_WORDS: Record<string, ShapeKind> = {
  banner: 'figBanner',
  plane: 'figPlane',
  section: 'figPlane',
  card: 'figCard',
  chip: 'figChip',
  tag: 'figChip',
  callout: 'figCallout',
  chevron: 'figChevron',
  step: 'figStepCell',
  cell: 'figStepCell',
  table: 'figTable',
  note: 'figNote',
  key: 'figKey',
  lane: 'figLaneHead',
  lanecell: 'figLaneCell',
  phase: 'figPhaseCard',
  case: 'figPhaseCard',
  arrow: 'figArrow',
  /**
   * A *real connector*. Written where the document draws an arrow — between
   * two state pills, or as the `▼` between two stacked planes — it reserves
   * exactly the slot the glyph shape used to occupy and is then replaced by a
   * `DEdge` bound to the shapes on either side of it. See
   * `materialiseFigureEdges` in `figureBuild.ts`.
   */
  connector: 'figArrow',
  link: 'figArrow',
  actor: 'figActor',
  lifeline: 'figLifeline',
  msg: 'figMsg',
  message: 'figMsg',
  state: 'card',
  panel: 'card',
  heading: 'text',
  label: 'text',
};

/** Words that open a `{ … }` block. */
export type FigContainer = 'plane' | 'row' | 'lane' | 'flow' | 'panel' | 'lanes' | 'sequence';

export const FIGURE_CONTAINERS: Record<string, FigContainer> = {
  plane: 'plane',
  row: 'row',
  grid: 'row',
  cards: 'row',
  callouts: 'row',
  chips: 'row',
  states: 'row',
  steps: 'row',
  keys: 'row',
  phases: 'row',
  cases: 'row',
  lane: 'lane',
  /** the joined `.flow` grid: numbered cells sharing 1 px borders in a panel */
  flow: 'flow',
  /** a rounded white panel with the document's 18/16 padding */
  panel: 'panel',
  /** a rounded panel holding a stack of `lane { … }` rows */
  lanes: 'lanes',
  /** actor strip + numbered messages, in a rounded panel */
  sequence: 'sequence',
};

/** Row containers that pack their children left at their natural width. */
export const FIGURE_PACK_ROWS = new Set(['keys', 'chips']);

/** Row containers with a default column count and gap of their own. */
export const FIGURE_ROW_DEFAULTS: Record<string, { cols?: number; gap?: number }> = {
  phases: { cols: 6, gap: FIG.PHASE_GRID_GAP },
  cases: { cols: 4, gap: FIG.CALLOUT_GAP },
  keys: { gap: FIG.KEY_GAP },
};

/** Words that may stand alone on a line with no identifier. */
export const FIGURE_BARE = new Set(['chevron', 'note', 'banner', 'connector', 'link']);

/** Figure words that stand for a connector slot rather than a shape. */
export const FIGURE_LINK_WORDS = new Set(['connector', 'link']);

/** A connector slot written with one of these directions runs down the page. */
export const FIGURE_LINK_DOWN = new Set(['down', 'up']);

/** Style key a figure word maps to when the kind alone does not say enough. */
export const FIGURE_STYLE_KEY: Record<string, string> = {
  state: 'figState',
  panel: 'figPanel',
  heading: 'figSection',
  label: 'figSection',
  case: 'figCaseCard',
};

export const isFigureWord = (w: string): boolean =>
  Object.prototype.hasOwnProperty.call(FIGURE_WORDS, w.toLowerCase());

export const isFigureContainer = (w: string): boolean =>
  Object.prototype.hasOwnProperty.call(FIGURE_CONTAINERS, w.toLowerCase());

// ───────────────────────────────────────────── per-kind styling
/**
 * The style a figure primitive carries. Colour comes from the accent word, so
 * `[accent: amber]` recolours a plane, its cards' borders and a callout's whole
 * palette in one place — and the result is a plain `NodeStyle`, editable in the
 * inspector afterwards like anything else.
 */
export function figureNodeStyle(
  kind: ShapeKind, accentKey: string | undefined, opts: { tone?: string } = {},
): NodeStyle | undefined {
  const a = figAccent(accentKey);
  switch (kind) {
    case 'figPlane':
      return { fill: a.bg, stroke: a.border, color: a.ink };
    case 'figCard':
      return { stroke: a.border };
    case 'figCallout':
      return { fill: a.calloutBg, stroke: a.border, color: a.ink, bodyColor: a.body };
    case 'figChip': {
      const t = opts.tone && FIG_TAGS[opts.tone];
      if (t) return { fill: t.bg, color: t.ink };
      return { fill: a.bg, color: a.ink };
    }
    // the badge takes the accent; the head and the title stay navy, exactly as
    // `.chead` and the phase card's title do in the document. The accent
    // travels in `meta.figAccent`, which is what the decoration reads.
    case 'figStepCell':
      return undefined;
    case 'figPhaseCard':
      return { fill: a.bg, stroke: a.border };
    case 'figLaneCell': {
      const t = opts.tone && LANE_TONES[opts.tone];
      return t ? { fill: t } : undefined;
    }
    case 'figMsg':
      return accentKey ? { stroke: a.ink, color: a.ink } : undefined;
    case 'figKey':
      return { fill: a.ink };
    case 'card':
      return accentKey ? { stroke: a.ink, fill: a.bg } : undefined;
    default:
      return undefined;
  }
}

// ───────────────────────────────────────────── content heights
/**
 * The title wraps around the confidentiality badge, so the space it may use is
 * the page minus the gutters minus the badge's ACTUAL width. A flat 220 px
 * reserve over-charged a short badge and made a title that fits on one line
 * measure as two — the renderer then drew one line into a banner sized for
 * two, leaving a band of empty navy.
 */
export const bannerHeight = (title: string, w = FIG.PAGE_W, badge = ''): number => {
  const badgeW = badge
    ? figTextWidth(badge, FIG.BANNER_BADGE_SIZE, 700, FIG.BANNER_BADGE_LS) + 24 + 2
    : 0;
  const avail = w - 2 * FIG.GUTTER - badgeW - 30;
  const lines = figWrap(title, avail, FIG.BANNER_TITLE_SIZE, 700, FIG.BANNER_TITLE_LS);
  return FIG.BANNER_PAD_T + 14 + 9 + Math.max(1, lines.length) * 32.19 + FIG.BANNER_PAD_B;
};

export const cardHeight = (title: string, body: string | undefined, w: number): number => {
  const inner = Math.max(20, w - 2 * (FIG.CARD_PAD_X + 1));
  const t = figWrap(title, inner, FIG.CARD_TITLE_SIZE, 700).length;
  const b = body ? figWrap(body, inner, FIG.CARD_BODY_SIZE, 400).length : 0;
  return 24 + t * 14.375 + (b ? 3 + b * 13.916 : 0);
};

export const calloutHeight = (label: string, body: string | undefined, w: number): number => {
  const inner = Math.max(20, w - 2 * (FIG.CALLOUT_PAD_X + 1));
  const l = figWrap(label.toUpperCase(), inner, FIG.CALLOUT_LABEL_SIZE, 800, FIG.CALLOUT_LABEL_LS).length;
  const b = body ? figWrap(body.replace(/\*\*/g, ''), inner, FIG.CALLOUT_BODY_SIZE, 400).length : 0;
  return 28 + Math.max(1, l) * 14.725 + (b ? 5 + b * FIG.CALLOUT_BODY_LH : 0);
};

export const noteHeight = (note: string, w = FIG.BODY_W): number =>
  FIG.NOTE_RULE_GAP + 1 + Math.max(1, figWrap(note.replace(/\*\*/g, ''), w, FIG.NOTE_SIZE, 400).length) * FIG.NOTE_LH;

export const stepCellHeight = (title: string, body: string | undefined, w: number, numbered: boolean): number => {
  const inner = Math.max(20, w - 30);
  const t = figWrap(title, inner, 13.5, 700).length;
  const b = body ? figWrap(body, inner, 11, 400).length : 0;
  return 37 + (numbered ? 26 : 0) + t * 16.5 + (b ? 5 + b * 17.2 : 0);
};

export const chipWidth = (text: string): number =>
  Math.round(figTextWidth(text, 9, 800, 0.63) + 15);

// ───────────────────────────────────────────── page stacking
/** Vertical gap the document puts *before* a block of this kind. */
export function figGapBefore(prev: ShapeKind | null, next: ShapeKind, prevWasSection: boolean): number {
  if (prev === null || prev === 'figBanner') return 0;
  if (prevWasSection) return FIG.SECTION_GAP;                 // 9
  if (next === 'figChevron') return 7;                        // layer mb 11 − conn mt 4
  if (prev === 'figChevron') return FIG.CHEVRON_TOP_GAP;      // 7
  if (next === 'figNote') return FIG.NOTE_TOP_GAP;            // 18
  if (prev === 'figPlane' && next === 'figPlane') return 11;  // .layer margin-bottom
  return FIG.CALLOUT_TOP_GAP;                                 // 16
}

export interface FigBlock {
  /** the container or leaf node */
  node: DNode;
  /** children laid out inside / beside it */
  children: DNode[];
  /** nested container blocks — a `lanes { lane { … } … }` stack */
  blocks?: FigBlock[];
  /** how this block lays its children out */
  kind: FigContainer | 'leaf';
  /** grid columns for a row / plane / flow */
  cols?: number;
  /** explicit column width fractions */
  colW?: number[];
  /** gap between the children, overriding the family default */
  gap?: number;
  /** pack the children left at their natural width instead of spreading them */
  pack?: boolean;
  /** vertical space before this block, overriding `figGapBefore` */
  gapBefore?: number;
  /** lane header column width */
  headW?: number;
  /** sequence message row height */
  msgH?: number;
}

/**
 * Lay the page out. Returns the page height; every node is positioned in place.
 *
 * Blocks flow top to bottom in the text column. A `plane` block puts its cards
 * in one evenly spaced row inside the plane's card band; a `row` block spreads
 * them across the column; `flow`, `panel`, `lanes` and `sequence` are the
 * document's four rounded-panel compositions.
 */
export function layoutFigure(blocks: FigBlock[], pageW = FIG.PAGE_W): number {
  const gutter = FIG.GUTTER;
  const bodyW = pageW - 2 * gutter;
  let y = 0;
  let prev: ShapeKind | null = null;
  let prevSection = false;

  for (const b of blocks) {
    const n = b.node;
    if (n.kind === 'figBanner') {
      n.x = 0; n.y = 0; n.w = pageW;
      n.h = bannerHeight(n.text ?? '', pageW, String(n.meta?.figBadge ?? ''));
      y = n.h + FIG.BODY_TOP;
      prev = n.kind; prevSection = false;
      continue;
    }
    y += b.gapBefore ?? figGapBefore(prev, n.kind, prevSection);
    n.x = gutter; n.y = y; n.w = bodyW;

    if (b.kind === 'plane') layoutPlane(b, gutter, bodyW, y);
    else if (b.kind === 'row') layoutRow(b, gutter, bodyW, y);
    else if (b.kind === 'lane') layoutLane(b, gutter, bodyW, y, b.headW ?? FIG.LANE_HEAD_W);
    else if (b.kind === 'flow') layoutFlow(b, gutter, bodyW, y);
    else if (b.kind === 'panel') layoutPanel(b, gutter, bodyW, y);
    else if (b.kind === 'lanes') layoutLanes(b, gutter, bodyW, y);
    else if (b.kind === 'sequence') layoutSequence(b, gutter, bodyW, y);
    else {
      n.h = blockHeight(n, bodyW);
      if (n.kind === 'figChip') { n.w = chipWidth(n.text ?? ''); n.h = 19; }
      if (n.kind === 'figKey') { n.w = keyWidth(n.text ?? ''); n.h = FIG.KEY_SWATCH; }
      if (n.kind === 'figArrow') { n.w = FIG.ARROW_W; n.h = 30; }
    }
    y = n.y + n.h;
    prev = n.kind;
    prevSection = n.styleKey === 'figSection';
  }
  return Math.round((y + FIG.PAGE_BOTTOM) * 100) / 100;
}

function layoutPlane(b: FigBlock, gutter: number, bodyW: number, y: number): void {
  const n = b.node;
  const slots = rowSlots(gutter + FIG.PLANE_PAD_X + 1, bodyW - 2 * (FIG.PLANE_PAD_X + 1),
    b.children.length, b.gap ?? FIG.CARD_GAP, b.colW);
  const ch = Math.max(24, ...b.children.map((c, i) => cardHeight(c.text ?? '', c.body, slots[i].w)));
  n.h = 59 + ch;
  const top = y + FIG.PLANE_PAD_T + 1 + FIG.PLANE_HEAD_H + FIG.PLANE_HEAD_GAP;
  b.children.forEach((c, i) => {
    c.x = slots[i].x; c.y = top; c.w = slots[i].w; c.h = ch; c.parent = n.id;
  });
}

function layoutRow(b: FigBlock, gutter: number, bodyW: number, y: number): void {
  const n = b.node;
  const gap = b.gap ?? FIG.CALLOUT_GAP;
  if (b.pack) {
    // `.key` and inline chip rows: natural widths, packed left, wrapping
    let x = gutter, ry = y, lineH = 0;
    for (const c of b.children) {
      const w = c.kind === 'figKey' ? keyWidth(c.text ?? '')
        : c.kind === 'figChip' ? chipWidth(c.text ?? '')
          : Math.min(bodyW, blockWidth(c));
      if (x > gutter && x + w > gutter + bodyW) { x = gutter; ry += lineH + gap; lineH = 0; }
      c.x = x; c.y = ry; c.w = w; c.h = blockHeight(c, w); c.parent = n.id;
      lineH = Math.max(lineH, c.h);
      x += w + gap;
    }
    n.h = Math.max(1, ry + lineH - y);
    return;
  }
  const cols = b.cols ?? Math.max(1, b.children.length);
  const rows: DNode[][] = [];
  for (let i = 0; i < b.children.length; i += cols) rows.push(b.children.slice(i, i + cols));
  let ry = y;
  for (const row of rows) {
    const slots = rowSlots(gutter, bodyW, cols, gap, b.colW);
    const hh = Math.max(24, ...row.map((c, i) => blockHeight(c, slots[i].w)));
    row.forEach((c, i) => {
      c.x = slots[i].x; c.y = ry; c.w = slots[i].w; c.h = hh; c.parent = n.id;
    });
    ry += hh + gap;
  }
  n.h = Math.max(1, ry - gap - y);
  n.hidden = false;
}

/** One lane row: the navy header at the left, the cells filling the rest. */
function layoutLane(
  b: FigBlock, x0: number, totalW: number, y: number, headW: number, rule = false,
): number {
  const n = b.node;
  const cellW = (totalW - headW) / Math.max(1, b.children.length);
  const hh = Math.max(
    laneHeadHeight(n.text ?? '', n.body, headW),
    ...b.children.map((c) => laneCellHeight(c.text ?? '', c.body, cellW)),
  );
  n.x = x0; n.y = y; n.w = headW; n.h = hh;
  b.children.forEach((c, i) => {
    c.x = x0 + headW + i * cellW; c.y = y; c.w = cellW; c.h = hh; c.parent = n.id;
    setMeta(c, 'figSep', i === b.children.length - 1 ? 'off' : 'on');
    if (rule) setMeta(c, 'figRule', 'bottom');
  });
  if (rule) setMeta(n, 'figRule', 'bottom');
  return hh;
}

/**
 * The joined `.flow` grid — numbered cells sharing 1 px borders inside a
 * rounded white panel. The document caps it at four columns however many steps
 * there are, and the four cells at the panel's corners carry its rounding.
 */
function layoutFlow(b: FigBlock, gutter: number, bodyW: number, y: number): void {
  const n = b.node;
  const cells = b.children;
  const cols = Math.max(1, Math.min(b.cols ?? cells.length, FIG.FLOW_MAX_COLS));
  const inner = bodyW - 2;
  const cw = inner / cols;
  const rows: DNode[][] = [];
  for (let i = 0; i < cells.length; i += cols) rows.push(cells.slice(i, i + cols));
  let ry = y + 1;
  rows.forEach((row, ri) => {
    const hh = Math.max(FIG.STEP_MIN_H, ...row.map((c) => stepCellHeightOf(stepContent(c), cw)));
    row.forEach((c, ci) => {
      c.x = gutter + 1 + ci * cw; c.y = ry; c.w = cw; c.h = hh; c.parent = n.id;
      setMeta(c, 'figSep', ci === cols - 1 ? 'off' : 'on');
      const corner = [
        ri === 0 && ci === 0 ? 'tl' : '',
        ri === 0 && ci === cols - 1 ? 'tr' : '',
        ri === rows.length - 1 && ci === 0 ? 'bl' : '',
        ri === rows.length - 1 && ci === row.length - 1 ? 'br' : '',
      ].filter(Boolean).join(',');
      if (corner) setMeta(c, 'figCorners', corner);
    });
    ry += hh;
  });
  n.h = Math.max(FIG.STEP_MIN_H, ry - y + 1);
}

/** A rounded panel with the document's 18/16 padding around one row. */
function layoutPanel(b: FigBlock, gutter: number, bodyW: number, y: number): void {
  const n = b.node;
  const padX = FIG.PANEL_PAD_X + 1;
  const padY = FIG.PANEL_PAD_Y + 1;
  const inner = bodyW - 2 * padX;
  // flexible children share what the fixed-width ones (the glyph arrows) leave
  const fixed = b.children.filter((c) => c.kind === 'figArrow');
  const flex = b.children.filter((c) => c.kind !== 'figArrow');
  const gap = b.gap ?? 0;
  const fixedW = fixed.length * FIG.ARROW_W;
  const flexW = flex.length
    ? (inner - fixedW - gap * Math.max(0, b.children.length - 1)) / flex.length : 0;
  const heights = b.children.map((c) => (c.kind === 'figArrow' ? 0 : blockHeight(c, flexW)));
  const hh = Math.max(24, ...heights);
  let x = gutter + padX;
  b.children.forEach((c, i) => {
    const w = c.kind === 'figArrow' ? FIG.ARROW_W : flexW;
    c.x = x; c.y = y + padY; c.w = w; c.h = hh; c.parent = n.id;
    void i;
    x += w + gap;
  });
  n.h = hh + 2 * padY;
}

/** A rounded panel holding a stack of lane rows. */
function layoutLanes(b: FigBlock, gutter: number, bodyW: number, y: number): void {
  const n = b.node;
  const lanes = b.blocks ?? [];
  const headW = b.headW ?? FIG.LANE_HEAD_W;
  let ly = y + 1;
  lanes.forEach((lane, i) => {
    const last = i === lanes.length - 1;
    const h = layoutLane(lane, gutter + 1, bodyW - 2, ly, headW, !last);
    const corner = (which: string): void => setMeta(lane.node, 'figCorners', which);
    if (i === 0) corner('tl');
    if (last) setMeta(lane.node, 'figCorners', i === 0 ? 'tl,bl' : 'bl');
    const cells = lane.children;
    if (cells.length) {
      const tail = cells[cells.length - 1];
      const c: string[] = [];
      if (i === 0) c.push('tr');
      if (last) c.push('br');
      if (c.length) setMeta(tail, 'figCorners', c.join(','));
    }
    lane.node.parent = n.id;
    ly += h + (last ? 0 : 1);
  });
  n.h = Math.max(20, ly - y + 1);
}

/** The document's `sequence()`: a navy actor strip over numbered messages. */
function layoutSequence(b: FigBlock, gutter: number, bodyW: number, y: number): void {
  const n = b.node;
  const actors = b.children.filter((c) => c.kind === 'figActor');
  const msgs = b.children.filter((c) => c.kind === 'figMsg');
  const lifelines = b.children.filter((c) => c.kind === 'figLifeline');
  const cols = Math.max(1, actors.length);
  const inner = bodyW - 2;
  const cw = inner / cols;
  const x0 = gutter + 1;
  const actorH = Math.max(54.98, ...actors.map((a) => actorHeight(a.text ?? '', a.body, cw)));
  actors.forEach((a, i) => {
    a.x = x0 + i * cw; a.y = y + 1; a.w = cw; a.h = actorH; a.parent = n.id;
    setMeta(a, 'figSep', i === cols - 1 ? 'off' : 'on');
    if (i === 0) setMeta(a, 'figCorners', 'tl');
    if (i === cols - 1) setMeta(a, 'figCorners', i === 0 ? 'tl,tr' : 'tr');
  });
  const msgH = b.msgH ?? FIG.SEQ_MSG_H;
  const top = y + 1 + actorH + FIG.SEQ_TOP_PAD;
  const bottom = top + msgs.length * msgH;
  lifelines.forEach((l, i) => {
    l.x = x0 + i * cw; l.y = y + 1 + actorH; l.w = cw; l.h = Math.max(10, bottom - (y + 1 + actorH));
    l.parent = n.id;
  });
  msgs.forEach((m, i) => {
    const from = metaNum(m, 'figFrom', 0);
    const to = metaNum(m, 'figTo', Math.min(1, cols - 1));
    const lo = Math.min(from, to), hi = Math.max(from, to);
    const self = from === to;
    m.x = x0 + (lo + 0.5) * cw;
    m.w = Math.max(24, self ? cw * 0.3 : (hi - lo) * cw);
    m.y = top + i * msgH; m.h = msgH;
    m.parent = n.id;
    setMeta(m, 'figDir', to >= from ? 'right' : 'left');
    if (!metaStr(m, 'figNum')) setMeta(m, 'figNum', String(i + 1));
    if (self) {
      // a self-message is a return loop with its caption beside it, not a
      // zero-width arrow — the document's `seq2()` does the same, and it
      // mirrors the loop for an actor in the right-hand half of the strip so
      // the caption never runs off the panel
      const mirror = from >= cols / 2;
      setMeta(m, 'figSelf', mirror ? 'left' : 'right');
      if (mirror) m.x = x0 + (from + 0.5) * cw - m.w;
      m.style = { ...(m.style ?? {}), align: mirror ? 'right' : 'left', valign: 'middle' };
    }
  });
  n.h = 1 + actorH + FIG.SEQ_TOP_PAD + msgs.length * msgH + FIG.SEQ_BOTTOM_PAD + 1;
}

// ───────────────────────────────────────────── metadata helpers
const setMeta = (n: DNode, key: string, value: string): void => {
  n.meta = { ...(n.meta ?? {}), [key]: value };
};
const metaStr = (n: DNode, key: string): string => {
  const v = (n.meta as Record<string, unknown> | undefined)?.[key];
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
};
const metaNum = (n: DNode, key: string, fallback: number): number => {
  const v = Number(metaStr(n, key));
  return Number.isFinite(v) ? v : fallback;
};

const stepContent = (c: DNode): {
  num: string; head: string; body: string; flag: string;
} => ({
  num: metaStr(c, 'figNum'), head: c.text ?? '', body: c.body ?? '', flag: metaStr(c, 'figFlag'),
});

/** Evenly spaced columns, or explicit fractions when the author gave them. */
export function rowSlots(
  x0: number, total: number, count: number, gap: number, fracs?: number[],
): Array<{ x: number; w: number }> {
  const n = Math.max(1, count);
  const inner = total - (n - 1) * gap;
  if (fracs && fracs.length === n) {
    const sum = fracs.reduce((a, b) => a + b, 0) || 1;
    let x = x0;
    return fracs.map((f) => {
      const w = (inner * f) / sum;
      const slot = { x, w };
      x += w + gap;
      return slot;
    });
  }
  const w = inner / n;
  return Array.from({ length: n }, (_, i) => ({ x: x0 + i * (w + gap), w }));
}

/** Width of a legend item: the 12 px swatch, its 6 px gap and the caption. */
export const keyWidth = (text: string): number =>
  FIG.KEY_SWATCH + FIG.KEY_SWATCH_GAP + Math.ceil(figTextWidth(text, 10, 500));

/** Natural width of a block that sizes to its content. */
export function blockWidth(n: DNode): number {
  switch (n.kind) {
    case 'figChip': return chipWidth(n.text ?? '');
    case 'figKey': return keyWidth(n.text ?? '');
    case 'figArrow': return FIG.ARROW_W;
    default: return n.w > 0 ? n.w : 160;
  }
}

export const laneHeadHeight = (title: string, sub: string | undefined, w: number): number => {
  const inner = Math.max(20, w - 2 * FIG.LANE_PAD_X);
  const t = Math.max(1, figWrap(title, inner, FIG.LANE_TITLE_SIZE, 700).length);
  const b = sub ? figWrap(sub, inner, FIG.LANE_SUB_SIZE, 400).length : 0;
  return 2 * FIG.LANE_PAD_Y + t * FIG.LANE_TITLE_LH
    + (b ? FIG.LANE_SUB_GAP + b * FIG.LANE_SUB_LH : 0);
};

export const laneCellHeight = (title: string, body: string | undefined, w: number): number => {
  const inner = Math.max(20, w - 2 * FIG.LANE_CELL_PAD_X);
  const t = Math.max(1, figWrapRich(title, inner, FIG.LANE_CELL_TITLE, 700).length);
  const b = body ? figWrapRich(body, inner, FIG.LANE_CELL_BODY, 400).length : 0;
  return 2 * FIG.LANE_CELL_PAD_Y + t * FIG.LANE_CELL_TITLE_LH
    + (b ? FIG.LANE_CELL_GAP + b * FIG.LANE_CELL_BODY_LH : 0);
};

export const actorHeight = (title: string, sub: string | undefined, w: number): number => {
  const inner = Math.max(20, w - 2 * FIG.SEQ_ACTOR_PAD_X);
  const t = Math.max(1, figWrap(title, inner, FIG.SEQ_ACTOR_SIZE, 700).length);
  const b = sub ? figWrap(sub, inner, FIG.SEQ_ACTOR_SUB, 400).length : 0;
  return 2 * FIG.SEQ_ACTOR_PAD_Y + t * FIG.SEQ_ACTOR_LH
    + (b ? FIG.SEQ_ACTOR_SUB_GAP + b * FIG.SEQ_ACTOR_SUB_LH : 0);
};

export const stateHeight = (name: string, sub: string | undefined, w: number): number => {
  const inner = Math.max(20, w - 2 * FIG.STATE_PAD_X - 3);
  const t = Math.max(1, figWrap(name, inner, FIG.STATE_NAME_SIZE, 700).length);
  const b = sub ? figWrap(sub, inner, FIG.STATE_SUB_SIZE, 400).length : 0;
  return 2 * FIG.STATE_PAD_Y + 3 + t * FIG.STATE_NAME_LH
    + (b ? FIG.STATE_SUB_GAP + b * FIG.STATE_SUB_LH : 0);
};

/** Natural height of a leaf block at a given width. */
export function blockHeight(n: DNode, w: number): number {
  switch (n.kind) {
    case 'figChevron': return FIG.CHEVRON_H;
    case 'figNote': return noteHeight(n.text ?? '', w);
    case 'figCallout': return calloutHeight(n.text ?? '', n.body, w);
    case 'figCard': return cardHeight(n.text ?? '', n.body, w);
    case 'figChip': return 19;
    case 'figKey': return FIG.KEY_SWATCH;
    case 'figArrow': return 30;
    case 'figActor': return actorHeight(n.text ?? '', n.body, w);
    case 'figLaneHead': return laneHeadHeight(n.text ?? '', n.body, w);
    case 'figLaneCell': return laneCellHeight(n.text ?? '', n.body, w);
    case 'figMsg': return FIG.SEQ_MSG_H;
    case 'figPhaseCard':
      return phaseCardHeight({
        num: metaStr(n, 'figNum'), title: n.text ?? '', loc: metaStr(n, 'figLoc'), body: n.body,
        ...(metaStr(n, 'figMinTitle') ? { minTitle: Number(metaStr(n, 'figMinTitle')) } : {}),
        ...(metaStr(n, 'figEdge') ? { edge: Number(metaStr(n, 'figEdge')) } : {}),
        ...(n.style?.fontSize ? { titleSize: n.style.fontSize } : {}),
        ...(n.style?.bodySize ? { bodySize: n.style.bodySize } : {}),
      }, w);
    case 'figStepCell': return stepCellHeightOf(stepContent(n), w);
    case 'figTable': return figTableHeight(w, readFigTable(n));
    case 'text':
      return n.styleKey === 'figSection'
        ? 14
        : Math.max(14, figWrap(n.text ?? '', w, 14, 500).length * 18);
    case 'card':
      return n.styleKey === 'figState'
        ? stateHeight(n.text ?? '', n.body, w)
        : 84;
    default: return n.h > 0 ? n.h : 60;
  }
}

/** The kit's own palette, re-exported so the DSL layer has one import. */
export { FIG, FIG_ACCENTS, FIG_INK };
