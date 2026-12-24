/** Shape registry — one path generator per ShapeKind, plus text insets. */
import type { ShapeKind, Rect } from './types.ts';
import { STENCIL_SHAPES, STENCIL_CATEGORIES } from '../stencils/catalog.ts';
import { FIGKIT_SHAPES, FIGKIT_KINDS } from '../stencils/figkit.ts';
import { nodeAt, nodeInks } from '../stencils/nodeContext.ts';
import { textWidth } from '../style/interMetrics.ts';

export interface ShapeDef {
  label: string;
  group: 'flow' | 'uml' | 'arch' | 'basic' | 'annotate';
  /** SVG path for the outline */
  path(r: Rect, opt?: { radius?: number }): string;
  /** extra decoration drawn on top (cylinder lid, note fold, …) */
  decor?(r: Rect): string;
  /** fraction of width/height reserved so text never touches the outline */
  inset?(r: Rect): { x: number; y: number; w: number; h: number };
  /** default size when dropped from the palette */
  size?: [number, number];
  /** keep width == height while resizing */
  square?: boolean;
}

const rr = (r: Rect, rad: number) => {
  const k = Math.max(0, Math.min(rad, r.w / 2, r.h / 2));
  const { x, y, w, h } = r;
  return `M${x + k},${y} H${x + w - k} A${k},${k} 0 0 1 ${x + w},${y + k} ` +
         `V${y + h - k} A${k},${k} 0 0 1 ${x + w - k},${y + h} ` +
         `H${x + k} A${k},${k} 0 0 1 ${x},${y + h - k} ` +
         `V${y + k} A${k},${k} 0 0 1 ${x + k},${y} Z`;
};

const pad = (r: Rect, px: number, py = px) => ({
  x: r.x + px, y: r.y + py, w: Math.max(0, r.w - 2 * px), h: Math.max(0, r.h - 2 * py),
});

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** width / height of a rect, never zero or negative — every geometry helper
 *  below divides or scales by these. */
const safeW = (r: Rect) => Math.max(1, r.w || 0);
const safeH = (r: Rect) => Math.max(1, r.h || 0);

// ───────────────────────────────────────────── fragment tab geometry
/**
 * The pentagon tab of a UML `fragment`. Its size follows the node so a narrow
 * frame gets a narrow tab (it used to be hard-coded 64×16 and overflowed), and
 * `inset()` reserves exactly the gutter the tab occupies instead of a fixed 30.
 */
export interface FragmentTab {
  /** tab width, always < 45 % of the node and inside the frame */
  w: number;
  /** total tab height, including the sloped nose */
  h: number;
  /** horizontal run of the sloped nose */
  slope: number;
  /** height of the straight part, before the nose starts */
  straight: number;
  /** top gutter the label must clear */
  gutter: number;
}

export function fragmentTab(r: Rect): FragmentTab {
  const w = safeW(r), h = safeH(r);
  // preferred width 45 % of the node, clamped to a readable 52…160, then hard
  // limited to 45 % of the node (and the node itself) for very narrow frames
  const wanted = clamp(w * 0.45, 52, 160);
  const tw = Math.max(16, Math.min(wanted, w * 0.45, w - 4));
  const th = Math.max(8, Math.min(clamp(h * 0.22, 14, 22), h * 0.42));
  const slope = Math.max(2, Math.min(9, tw * 0.22, th * 0.6));
  const straight = Math.max(1, th * 0.62);
  return { w: tw, h: th, slope, straight, gutter: th + Math.min(8, h * 0.09) };
}

/**
 * The tab as drawn for a frame's operator (`ALT`, `LOOP`, …): as wide as the
 * operator word needs, not the 45 % of the frame the old drawing took — a
 * 160 px solid bar behind three letters was the loudest thing on a sequence
 * diagram (P13) — and one type size for every tab on the page, where it used
 * to follow the frame's height (VISUAL-1). Shared by the shape's `decor` and
 * the exporter's `fragmentLabel`, so the two tabs are one tab.
 */
export interface FragmentTag extends FragmentTab {
  tag: string;
  /** the condition after the operator, or the whole text */
  rest: string;
  /** operator type size, and where its text starts */
  fs: number;
  textX: number;
}

export const FRAGMENT_TAG_TRACKING = 0.8;

export function fragmentTag(r: Rect, text: string | undefined): FragmentTag {
  const t = fragmentTab(r);
  const m = /^\s*([A-Za-z]{2,8})\s*[—–-]\s*(.*)$/.exec(text ?? '');
  const tag = (m ? m[1] : 'ALT').toUpperCase();
  const rest = m ? m[2] : (text ?? '');
  const maxW = Math.max(16, Math.min(Math.max(1, r.w) * 0.45, Math.max(1, r.w) - 4));
  let fs = Math.max(6.5, Math.min(9, t.h - 4));
  const ink = (f: number) => textWidth(tag, f, true) + FRAGMENT_TAG_TRACKING * Math.max(0, tag.length - 1);
  const pad = (f: number) => f * 0.75;
  const slope = Math.max(2, Math.min(t.slope, t.h * 0.45));
  let w = pad(fs) + ink(fs) + pad(fs) + slope;
  if (w > maxW) {
    fs = Math.max(5.5, fs * (maxW - slope) / Math.max(1, w - slope));
    w = maxW;
  }
  return { ...t, w, slope: Math.min(slope, w * 0.3), tag, rest, fs, textX: r.x + pad(fs) };
}

/** A person drawn as a card: a box clearly wider than tall (a C4 Person). */
export const personCard = (r: Rect): boolean => safeW(r) > safeH(r) * 1.3;

/** The person mark at a card's left: head and shoulders in an `s`-px square. */
function personMark(r: Rect): { x: number; s: number; cx: number; hr: number; hy: number; base: number } {
  const s = clamp(safeH(r) * 0.45, 16, 30);
  const x = r.x + 12, cy = r.y + safeH(r) / 2;
  return { x, s, cx: x + s / 2, hr: s * 0.2, hy: cy - s * 0.2, base: cy + s * 0.45 };
}

/** Is the fragment drawn at `r` an operand band (`else`/`and`/`option`)? */
export const isOperand = (r: Rect): boolean => nodeAt(r)?.styleKey === 'operand';

/** An operand's label box: just under its divider, at the frame's left. */
export function operandInset(r: Rect): Rect {
  return { x: r.x + 10, y: r.y + 3, w: Math.max(4, safeW(r) - 20), h: Math.max(4, Math.min(safeH(r) - 6, 18)) };
}

// ───────────────────────────────────────────── component stub geometry
/**
 * The two connector stubs of an `component`. They used to be drawn at fixed
 * y offsets (14 / 36) outside the left edge (`r.x - 7`), so they detached on
 * short nodes and fell outside the hit area. Now both are proportional to the
 * height, clamped to stay inside the node, and flush with the left border.
 */
export interface ComponentStubs {
  x: number;
  w: number;
  h: number;
  /** top edge of each stub */
  y1: number;
  y2: number;
}

export function componentStubs(r: Rect): ComponentStubs {
  const w = safeW(r), h = safeH(r);
  const sw = clamp(w * 0.09, 9, 16);
  const sh = Math.max(4, Math.min(clamp(h * 0.15, 7, 12), h * 0.24));
  const gap = Math.max(sh * 0.5, h * 0.14);
  const cy = r.y + h / 2;
  let y1 = cy - gap - sh / 2;
  let y2 = cy + gap - sh / 2;
  const lo = r.y + Math.min(3, h * 0.06);
  const hi = r.y + h - sh - Math.min(3, h * 0.06);
  y1 = clamp(y1, lo, Math.max(lo, hi));
  y2 = clamp(y2, lo, Math.max(lo, hi));
  return { x: r.x, w: Math.min(sw, w * 0.3), h: sh, y1, y2 };
}

// the cylinder is shared by `store` and `database`
const cylBody = (r: Rect): string => {
  const ry = cylRy(r);
  return `M${r.x},${r.y + ry} a${r.w / 2},${ry} 0 0 1 ${r.w},0 ` +
         `v${r.h - 2 * ry} a${r.w / 2},${ry} 0 0 1 ${-r.w},0 Z`;
};
const cylLid = (r: Rect): string => {
  const ry = cylRy(r);
  return `<path d="M${r.x},${r.y + ry} a${r.w / 2},${ry} 0 0 0 ${r.w},0" fill="none"/>`;
};

/** The lid's vertical radius — one definition, used by the body, the lid and
 *  the text inset, so they cannot drift apart. */
const cylRy = (r: Rect): number => Math.min(13, r.h * 0.18);

/**
 * A cylinder's text box.
 *
 * The lid is drawn at the TOP only and reaches `2 * ry` down from the top
 * edge; the bottom curve is half that. Symmetric vertical padding therefore
 * puts the first line of text on the lid — visible on every database node in
 * the reported architecture ("Amazon S3", "DynamoDB", "Aurora PostgreSQL" and
 * "OpenSearch" all had their titles drawn across the cap). Measured on the
 * default 160x96 database: ry = 13, so the lid ends 26px down while the old
 * inset started the text at 24px — and a title with a body line under it,
 * centred, spilled several px further up still.
 *
 * So: clear the whole lid at the top, clear the bottom curve at the bottom,
 * and keep at least a third of the height for text however flat the node is
 * dragged.
 */
const cylInset = (r: Rect): Rect => {
  const ry = cylRy(r);
  const top = 2 * ry + 3;
  const bottom = ry + 3;
  const h = Math.max(r.h / 3, r.h - top - bottom);
  return { x: r.x + 14, y: r.y + top, w: Math.max(0, r.w - 28), h };
};

/**
 * Core shapes. The BPMN / UML / ERD / network stencil libraries live in
 * `src/stencils` and are merged in below, so a stencil is indistinguishable
 * from a built-in shape everywhere downstream (canvas, exporters, inspector).
 */
const CORE_SHAPES = {
  process: {
    label: 'Process', group: 'flow', size: [190, 84],
    path: (r, o) => rr(r, o?.radius ?? 10),
    inset: (r) => pad(r, 14, 10),
  },
  start: {
    label: 'Start', group: 'flow', size: [170, 50],
    path: (r) => rr(r, r.h / 2),
    inset: (r) => pad(r, r.h / 2.6, 8),
  },
  end: {
    label: 'End', group: 'flow', size: [170, 50],
    path: (r) => rr(r, r.h / 2),
    inset: (r) => pad(r, r.h / 2.6, 8),
  },
  stop: {
    label: 'Terminal', group: 'flow', size: [170, 50],
    path: (r) => rr(r, r.h / 2),
    inset: (r) => pad(r, r.h / 2.6, 8),
  },
  decision: {
    label: 'Decision', group: 'flow', size: [180, 100],
    path: (r) => `M${r.x + r.w / 2},${r.y} L${r.x + r.w},${r.y + r.h / 2} ` +
                 `L${r.x + r.w / 2},${r.y + r.h} L${r.x},${r.y + r.h / 2} Z`,
    inset: (r) => pad(r, r.w * 0.21, r.h * 0.22),
  },
  gate: {
    label: 'Gate', group: 'flow', size: [190, 84],
    path: (r) => {
      const c = Math.min(20, r.w * 0.14);
      return `M${r.x + c},${r.y} H${r.x + r.w - c} L${r.x + r.w},${r.y + r.h / 2} ` +
             `L${r.x + r.w - c},${r.y + r.h} H${r.x + c} L${r.x},${r.y + r.h / 2} Z`;
    },
    inset: (r) => pad(r, Math.min(26, r.w * 0.17), 10),
  },
  data: {
    label: 'Data', group: 'flow', size: [190, 76],
    path: (r) => {
      const s = Math.min(20, r.w * 0.12);
      return `M${r.x + s},${r.y} H${r.x + r.w} L${r.x + r.w - s},${r.y + r.h} H${r.x} Z`;
    },
    inset: (r) => pad(r, Math.min(26, r.w * 0.14), 10),
  },
  store: {
    label: 'Store', group: 'flow', size: [170, 92],
    path: cylBody,
    decor: cylLid,
    inset: cylInset,
  },
  database: {
    label: 'Database', group: 'arch', size: [160, 96],
    path: cylBody,
    decor: cylLid,
    inset: cylInset,
  },
  document: {
    label: 'Document', group: 'flow', size: [180, 92],
    path: (r) => {
      const w = r.w, h = r.h, x = r.x, y = r.y, a = h * 0.14;
      return `M${x},${y} H${x + w} V${y + h - a} ` +
             `C${x + w * 0.72},${y + h - a * 2.2} ${x + w * 0.28},${y + h + a * 0.8} ${x},${y + h - a * 0.4} Z`;
    },
    inset: (r) => pad(r, 14, 12),
  },
  note: {
    label: 'Note', group: 'annotate', size: [200, 74],
    path: (r) => {
      const f = 16;
      return `M${r.x},${r.y} H${r.x + r.w - f} L${r.x + r.w},${r.y + f} ` +
             `V${r.y + r.h} H${r.x} Z`;
    },
    decor: (r) => {
      const f = 16;
      return `<path d="M${r.x + r.w - f},${r.y} V${r.y + f} H${r.x + r.w}" fill="none"/>`;
    },
    inset: (r) => pad(r, 13, 10),
  },
  actor: {
    label: 'Actor', group: 'uml', size: [170, 58],
    path: (r) => rr(r, 9),
    inset: (r) => pad(r, 12, 8),
  },
  lifeline: {
    label: 'Lifeline', group: 'uml', size: [2, 400],
    path: (r) => `M${r.x + r.w / 2},${r.y} V${r.y + r.h}`,
    inset: (r) => r,
  },
  activation: {
    label: 'Activation', group: 'uml', size: [14, 90],
    path: (r) => rr(r, 3),
    inset: (r) => r,
  },
  fragment: {
    label: 'Fragment', group: 'uml', size: [420, 140],
    // an operand (`else`/`and`/`option`, styleKey `operand`) is the band of
    // its frame below a divider: drawn as the divider alone, its condition
    // under it — no outline, no tab
    path: (r) => (isOperand(r) ? `M${r.x},${r.y} H${r.x + safeW(r)}` : rr(r, 8)),
    decor: (r) => {
      if (isOperand(r)) return '';
      const t = fragmentTag(r, nodeAt(r)?.text);
      const n = (v: number) => Math.round(v * 100) / 100;
      return `<path d="M${n(r.x)},${n(r.y + 0.5)} h${n(t.w)} v${n(t.straight)} ` +
             `l${n(-t.slope)},${n(t.h - t.straight)} h${n(-(t.w - t.slope))} z" ` +
             `fill="currentColor" opacity="0.9"/>`;
    },
    inset: (r) => {
      if (isOperand(r)) return operandInset(r);
      const g = fragmentTab(r).gutter;
      const px = Math.min(12, Math.max(4, safeW(r) * 0.08));
      const py = Math.min(12, Math.max(3, safeH(r) * 0.1));
      return {
        x: r.x + px, y: r.y + g,
        w: Math.max(4, safeW(r) - 2 * px),
        h: Math.max(4, safeH(r) - g - py),
      };
    },
  },
  lane: {
    label: 'Swimlane', group: 'arch', size: [900, 130],
    path: (r) => rr(r, 6),
    inset: (r) => ({ x: r.x + 160, y: r.y + 8, w: r.w - 172, h: r.h - 16 }),
  },
  plane: {
    label: 'Layer', group: 'arch', size: [900, 120],
    // a section frame takes its theme's corner (Technical 6, Classic 12):
    // design decision 2, 2026-10-08 (85-design-rules.md)
    path: (r, o) => rr(r, o?.radius ?? 12),
    inset: (r) => ({ x: r.x + 14, y: r.y + 30, w: r.w - 28, h: r.h - 42 }),
  },
  group: {
    label: 'Group', group: 'arch', size: [340, 220],
    // a section frame takes its theme's corner (Technical 6, Classic 12):
    // design decision 2, 2026-10-08 (85-design-rules.md)
    path: (r, o) => rr(r, o?.radius ?? 12),
    inset: (r) => ({ x: r.x + 12, y: r.y + 28, w: r.w - 24, h: r.h - 40 }),
  },
  component: {
    label: 'Component', group: 'arch', size: [190, 84],
    path: (r) => rr(r, 6),
    decor: (r) => {
      const s = componentStubs(r);
      const n = (v: number) => Math.round(v * 100) / 100;
      // outlined in the shape's own line over its own fill: two solid grey
      // blocks were the heaviest ink in a C4 or architecture chart, and an
      // arrow arriving on that side ran into them (VISUAL-1)
      const fill = nodeInks(nodeAt(r)).full.fill;
      const paint = fill && fill !== 'none' && !fill.startsWith('url(') ? fill : 'none';
      const stub = (y: number) =>
        `<rect x="${n(s.x)}" y="${n(y)}" width="${n(s.w)}" height="${n(s.h)}" rx="1.5" ` +
        `fill="${paint}" stroke="currentColor" stroke-width="1"/>`;
      return stub(s.y1) + stub(s.y2);
    },
    inset: (r) => {
      const s = componentStubs(r);
      const left = s.x - r.x + s.w + Math.min(9, safeW(r) * 0.06);
      const right = Math.min(16, safeW(r) * 0.09);
      const py = Math.min(10, Math.max(3, safeH(r) * 0.12));
      return {
        x: r.x + left, y: r.y + py,
        w: Math.max(4, safeW(r) - left - right),
        h: Math.max(4, safeH(r) - 2 * py),
      };
    },
  },
  queue: {
    label: 'Queue', group: 'arch', size: [190, 70],
    path: (r) => rr(r, r.h / 2),
    decor: (r) => `<path d="M${r.x + r.w - r.h / 2},${r.y} a${r.h / 2},${r.h / 2} 0 0 1 0,${r.h}" fill="none"/>`,
    inset: (r) => pad(r, r.h / 2.4, 8),
  },
  cloud: {
    label: 'Cloud', group: 'arch', size: [200, 110],
    path: (r) => {
      const { x, y, w, h } = r;
      return `M${x + w * 0.26},${y + h * 0.82} a${w * 0.17},${h * 0.2} 0 0 1 ${-w * 0.03},${-h * 0.4}` +
             ` a${w * 0.2},${h * 0.24} 0 0 1 ${w * 0.28},${-h * 0.24}` +
             ` a${w * 0.2},${h * 0.22} 0 0 1 ${w * 0.34},${h * 0.05}` +
             ` a${w * 0.17},${h * 0.2} 0 0 1 ${w * 0.1},${h * 0.55} Z`;
    },
    // The outline fills x 0.07–1.0, y 0.10–0.82 of the box and is heaviest
    // right of centre; its upper-left lobe reaches in to x 0.25 at the text's
    // top line. A box centred on the box (the old 0.16–0.84) put a wide label
    // across that lobe ('API Gateway' brushed the outline). Measured interior,
    // with ≥ 2 % of the width clear: x 0.27–0.90, y 0.30–0.72. Cloud only.
    inset: (r) => ({ x: r.x + r.w * 0.27, y: r.y + r.h * 0.3, w: Math.max(0, r.w * 0.63), h: Math.max(0, r.h * 0.42) }),
  },
  person: {
    label: 'Person', group: 'arch', size: [120, 120], square: true,
    path: (r) => {
      // a person sized like a box (a C4 Person, 170 × 56) is a card with a
      // person mark: the stick figure stretched into it had a head wider than
      // the box is tall and limbs nowhere near the edges connectors attach to
      // (review D3, C4-PERSON)
      if (personCard(r)) {
        const g = personMark(r);
        return `${rr(r, 10)} M${g.cx + g.hr},${g.hy} a${g.hr},${g.hr} 0 1 0 ${-g.hr * 2},0 a${g.hr},${g.hr} 0 1 0 ${g.hr * 2},0 ` +
               `M${g.x},${g.base} a${g.s / 2},${g.s * 0.42} 0 0 1 ${g.s},0`;
      }
      const cx = r.x + r.w / 2, hr = r.w * 0.17;
      return `M${cx},${r.y + hr * 2} m${-hr},0 a${hr},${hr} 0 1 0 ${hr * 2},0 a${hr},${hr} 0 1 0 ${-hr * 2},0 ` +
             `M${cx},${r.y + hr * 3} V${r.y + r.h * 0.66} ` +
             `M${r.x + r.w * 0.2},${r.y + r.h * 0.46} H${r.x + r.w * 0.8} ` +
             `M${cx},${r.y + r.h * 0.66} L${r.x + r.w * 0.24},${r.y + r.h} ` +
             `M${cx},${r.y + r.h * 0.66} L${r.x + r.w * 0.76},${r.y + r.h}`;
    },
    inset: (r) => {
      if (!personCard(r)) return { x: r.x, y: r.y + r.h, w: r.w, h: 24 };
      const g = personMark(r);
      const x = g.x + g.s + 10;
      return { x, y: r.y + 6, w: Math.max(4, r.x + safeW(r) - 10 - x), h: Math.max(4, safeH(r) - 12) };
    },
  },
  card: {
    label: 'Card', group: 'basic', size: [190, 84],
    path: (r) => rr(r, 12),
    inset: (r) => pad(r, 14, 10),
  },
  rect: {
    label: 'Rectangle', group: 'basic', size: [180, 90],
    path: (r, o) => rr(r, o?.radius ?? 0),
    inset: (r) => pad(r, 12, 8),
  },
  manualFile: {
    label: 'Manual file', group: 'flow', size: [150, 120],
    path: (r) => `M${r.x},${r.y} H${r.x + r.w} L${r.x + r.w / 2},${r.y + r.h} Z`,
    inset: (r) => ({ x: r.x + r.w * 0.2, y: r.y + r.h * 0.08, w: r.w * 0.6, h: r.h * 0.5 }),
  },
  linedDocument: {
    label: 'Lined document', group: 'flow', size: [190, 92],
    path: (r) => {
      const a = r.h * 0.16;
      return `M${r.x},${r.y} H${r.x + r.w} V${r.y + r.h - a} `
           + `q${-r.w / 4},${a * 1.4} ${-r.w / 2},0 q${-r.w / 4},${-a * 1.4} ${-r.w / 2},0 Z`;
    },
    decor: (r) => {
      const b = Math.min(16, r.w * 0.1);
      return `M${r.x + b},${r.y} V${r.y + r.h - r.h * 0.1}`;
    },
    inset: (r) => ({
      x: r.x + Math.min(16, r.w * 0.1) + 10, y: r.y + 10,
      w: Math.max(0, r.w - Math.min(16, r.w * 0.1) - 20), h: Math.max(0, r.h - 26),
    }),
  },
  // ─────────────────────────── classic flowchart symbols
  /**
   * The symbols Mermaid names and this registry had no answer for.
   *
   * Measured before these existed: 30 of Mermaid's 45 `@{ shape: … }` words
   * silently produced a plain process box, and `[/x\]` — a trapezoid in every
   * flowchart convention there is — drew a parallelogram, because `data` was
   * the closest thing on the shelf. A shape earns a kind here only if a reader
   * can tell it apart at a glance; the rest are aliased onto these in
   * `io/mermaidFlowchart.ts` rather than duplicated.
   */
  trapezoid: {
    label: 'Trapezoid', group: 'flow', size: [190, 84],
    path: (r) => {
      const s = Math.min(28, r.w * 0.16);
      return `M${r.x + s},${r.y} H${r.x + r.w - s} L${r.x + r.w},${r.y + r.h} H${r.x} Z`;
    },
    inset: (r) => pad(r, Math.min(34, r.w * 0.2), 10),
  },
  trapezoidAlt: {
    label: 'Manual operation', group: 'flow', size: [190, 84],
    path: (r) => {
      const s = Math.min(28, r.w * 0.16);
      return `M${r.x},${r.y} H${r.x + r.w} L${r.x + r.w - s},${r.y + r.h} H${r.x + s} Z`;
    },
    inset: (r) => pad(r, Math.min(34, r.w * 0.2), 10),
  },
  subroutine: {
    label: 'Subroutine', group: 'flow', size: [200, 84],
    path: (r) => rr(r, 4),
    // Two inset rules are the whole difference between a predefined process and
    // a process. `component` was standing in for this and differed from a plain
    // box only by four pixels of corner radius, which is not a difference.
    decor: (r) => {
      const b = Math.min(14, r.w * 0.09);
      return `M${r.x + b},${r.y} V${r.y + r.h} M${r.x + r.w - b},${r.y} V${r.y + r.h}`;
    },
    inset: (r) => pad(r, Math.min(22, r.w * 0.13), 10),
  },
  delay: {
    label: 'Delay', group: 'flow', size: [190, 84],
    path: (r) => {
      const k = r.h / 2;
      return `M${r.x},${r.y} H${r.x + r.w - k} A${k},${k} 0 0 1 ${r.x + r.w - k},${r.y + r.h} `
           + `H${r.x} Z`;
    },
    inset: (r) => pad(r, 14, 10),
  },
  manualInput: {
    label: 'Manual input', group: 'flow', size: [190, 84],
    path: (r) => {
      const s = Math.min(22, r.h * 0.3);
      return `M${r.x},${r.y + s} L${r.x + r.w},${r.y} V${r.y + r.h} H${r.x} Z`;
    },
    inset: (r) => pad(r, 14, Math.min(26, r.h * 0.22)),
  },
  loopLimit: {
    label: 'Loop limit', group: 'flow', size: [190, 84],
    path: (r) => {
      const c = Math.min(20, r.w * 0.12, r.h * 0.3);
      return `M${r.x + c},${r.y} H${r.x + r.w - c} L${r.x + r.w},${r.y + c} `
           + `V${r.y + r.h} H${r.x} V${r.y + c} Z`;
    },
    inset: (r) => pad(r, 16, Math.min(26, r.h * 0.22)),
  },
  storedData: {
    label: 'Stored data', group: 'flow', size: [190, 84],
    path: (r) => {
      const k = Math.min(22, r.w * 0.12);
      return `M${r.x + k},${r.y} H${r.x + r.w} q${-k},${r.h / 2} 0,${r.h} `
           + `H${r.x + k} q${-k},${-r.h / 2} 0,${-r.h} Z`;
    },
    inset: (r) => pad(r, Math.min(30, r.w * 0.16), 10),
  },
  internalStorage: {
    label: 'Internal storage', group: 'flow', size: [190, 96],
    path: (r) => rr(r, 2),
    decor: (r) => {
      const a = Math.min(24, r.w * 0.14), b = Math.min(20, r.h * 0.22);
      return `M${r.x},${r.y + b} H${r.x + r.w} M${r.x + a},${r.y} V${r.y + r.h}`;
    },
    inset: (r) => ({
      x: r.x + Math.min(24, r.w * 0.14) + 8, y: r.y + Math.min(20, r.h * 0.22) + 6,
      w: Math.max(0, r.w - Math.min(24, r.w * 0.14) - 16),
      h: Math.max(0, r.h - Math.min(20, r.h * 0.22) - 12),
    }),
  },
  display: {
    label: 'Display', group: 'flow', size: [200, 84],
    path: (r) => {
      const k = Math.min(26, r.w * 0.14);
      return `M${r.x},${r.y + r.h / 2} L${r.x + k},${r.y} H${r.x + r.w - k} `
           + `q${k * 1.6},${r.h / 2} 0,${r.h} H${r.x + k} Z`;
    },
    inset: (r) => pad(r, Math.min(32, r.w * 0.17), 10),
  },
  dividedProcess: {
    label: 'Divided process', group: 'flow', size: [190, 96],
    path: (r) => rr(r, 4),
    decor: (r) => {
      const b = Math.min(22, r.h * 0.26);
      return `M${r.x},${r.y + b} H${r.x + r.w}`;
    },
    inset: (r) => ({
      x: r.x + 12, y: r.y + Math.min(22, r.h * 0.26) + 6,
      w: Math.max(0, r.w - 24), h: Math.max(0, r.h - Math.min(22, r.h * 0.26) - 12),
    }),
  },
  linedProcess: {
    label: 'Lined process', group: 'flow', size: [190, 84],
    path: (r) => rr(r, 4),
    decor: (r) => {
      const b = Math.min(16, r.w * 0.1);
      return `M${r.x + b},${r.y} V${r.y + r.h}`;
    },
    inset: (r) => ({
      x: r.x + Math.min(16, r.w * 0.1) + 10, y: r.y + 10,
      w: Math.max(0, r.w - Math.min(16, r.w * 0.1) - 20), h: Math.max(0, r.h - 20),
    }),
  },
  stackedProcess: {
    label: 'Multi-process', group: 'flow', size: [190, 90],
    // The two copies behind are drawn first, in `decor`, so the front face
    // paints over them and the stack reads as depth rather than as three boxes.
    path: (r) => rr({ x: r.x, y: r.y + 10, w: Math.max(0, r.w - 10), h: Math.max(0, r.h - 10) }, 4),
    decor: (r) => {
      const o = 5, w = Math.max(0, r.w - 10), h = Math.max(0, r.h - 10);
      return rr({ x: r.x + o * 2, y: r.y, w, h }, 4) + ' ' + rr({ x: r.x + o, y: r.y + o, w, h }, 4);
    },
    inset: (r) => ({ x: r.x + 12, y: r.y + 20, w: Math.max(0, r.w - 34), h: Math.max(0, r.h - 32) }),
  },
  taggedProcess: {
    label: 'Tagged process', group: 'flow', size: [190, 84],
    path: (r) => rr(r, 4),
    decor: (r) => {
      const t = Math.min(26, r.w * 0.15, r.h * 0.34);
      return `M${r.x + r.w - t},${r.y + r.h} L${r.x + r.w},${r.y + r.h - t} L${r.x + r.w},${r.y + r.h} Z`;
    },
    inset: (r) => pad(r, 14, 10),
  },
  stackedDocument: {
    label: 'Multi-document', group: 'flow', size: [190, 100],
    path: (r) => {
      const w = Math.max(0, r.w - 10), h = Math.max(0, r.h - 10), x = r.x, y = r.y + 10;
      const a = h * 0.16;
      return `M${x},${y} H${x + w} V${y + h - a} `
           + `q${-w / 4},${a * 1.4} ${-w / 2},0 q${-w / 4},${-a * 1.4} ${-w / 2},0 Z`;
    },
    decor: (r) => {
      const w = Math.max(0, r.w - 10), h = Math.max(0, r.h - 10), a = h * 0.16;
      const face = (dx: number, dy: number): string =>
        `M${r.x + dx},${r.y + dy} H${r.x + dx + w} V${r.y + dy + h - a} `
        + `q${-w / 4},${a * 1.4} ${-w / 2},0 q${-w / 4},${-a * 1.4} ${-w / 2},0 Z`;
      return face(10, 0) + ' ' + face(5, 5);
    },
    inset: (r) => ({ x: r.x + 14, y: r.y + 22, w: Math.max(0, r.w - 38), h: Math.max(0, r.h - 44) }),
  },
  taggedDocument: {
    label: 'Tagged document', group: 'flow', size: [190, 92],
    path: (r) => {
      const w = r.w, h = r.h, x = r.x, y = r.y, a = h * 0.16;
      return `M${x},${y} H${x + w} V${y + h - a} `
           + `q${-w / 4},${a * 1.4} ${-w / 2},0 q${-w / 4},${-a * 1.4} ${-w / 2},0 Z`;
    },
    decor: (r) => {
      const t = Math.min(24, r.w * 0.14, r.h * 0.3);
      return `M${r.x + r.w - t},${r.y} L${r.x + r.w},${r.y + t} L${r.x + r.w},${r.y} Z`;
    },
    inset: (r) => pad(r, 14, 12),
  },
  paperTape: {
    label: 'Paper tape', group: 'flow', size: [190, 96],
    path: (r) => {
      const w = r.w, h = r.h, x = r.x, y = r.y, a = h * 0.14;
      return `M${x},${y + a} q${w / 4},${-a * 1.4} ${w / 2},0 q${w / 4},${a * 1.4} ${w / 2},0 `
           + `V${y + h - a} q${-w / 4},${a * 1.4} ${-w / 2},0 q${-w / 4},${-a * 1.4} ${-w / 2},0 Z`;
    },
    inset: (r) => pad(r, 14, r.h * 0.22),
  },
  directAccess: {
    label: 'Direct access', group: 'flow', size: [200, 88],
    path: (r) => {
      const k = Math.min(22, r.w * 0.12);
      return `M${r.x + k},${r.y} H${r.x + r.w - k} a${k},${r.h / 2} 0 0 1 0,${r.h} `
           + `H${r.x + k} a${k},${r.h / 2} 0 0 1 0,${-r.h} Z`;
    },
    decor: (r) => {
      const k = Math.min(22, r.w * 0.12);
      return `M${r.x + r.w - k},${r.y} a${k},${r.h / 2} 0 0 0 0,${r.h}`;
    },
    inset: (r) => pad(r, Math.min(34, r.w * 0.18), 10),
  },
  diskStorage: {
    label: 'Disk storage', group: 'flow', size: [170, 100],
    path: (r) => {
      const k = Math.min(16, r.h * 0.18);
      return `M${r.x},${r.y + k} a${r.w / 2},${k} 0 0 1 ${r.w},0 V${r.y + r.h - k} `
           + `a${r.w / 2},${k} 0 0 1 ${-r.w},0 Z`;
    },
    decor: (r) => {
      const k = Math.min(16, r.h * 0.18);
      return `M${r.x},${r.y + k} a${r.w / 2},${k} 0 0 0 ${r.w},0 `
           + `M${r.x},${r.y + k * 2.6} a${r.w / 2},${k} 0 0 0 ${r.w},0`;
    },
    inset: (r) => pad(r, 14, Math.min(30, r.h * 0.3)),
  },
  collate: {
    label: 'Collate', group: 'flow', size: [130, 120],
    // One ring that narrows to a neck, not a self-crossing bow tie. The bow tie
    // draws the same picture and is not a simple polygon, so every anchor taken
    // from it lands off the outline and every normal points the wrong way. The
    // neck has width rather than being a single point for the same reason an
    // hourglass does: a pinch to zero leaves the east and west faces with no
    // outline to sit on, and their anchors collapse onto the centre.
    path: (r) => {
      const cx = r.x + r.w / 2, cy = r.y + r.h / 2, k = r.w * 0.06;
      return `M${r.x},${r.y} H${r.x + r.w} L${cx + k},${cy} L${r.x + r.w},${r.y + r.h} `
           + `H${r.x} L${cx - k},${cy} Z`;
    },
    inset: (r) => pad(r, r.w * 0.3, r.h * 0.38),
  },
  comLink: {
    label: 'Com link', group: 'flow', size: [90, 130],
    path: (r) => {
      const w = r.w, h = r.h, x = r.x, y = r.y;
      return `M${x + w * 0.62},${y} L${x + w * 0.1},${y + h * 0.56} L${x + w * 0.44},${y + h * 0.56} `
           + `L${x + w * 0.34},${y + h} L${x + w * 0.9},${y + h * 0.42} `
           + `L${x + w * 0.54},${y + h * 0.42} Z`;
    },
    inset: (r) => pad(r, r.w * 0.3, r.h * 0.36),
  },
  summary: {
    label: 'Summary', group: 'flow', size: [110, 110], square: true,
    path: (r) => {
      const rx = r.w / 2, ry = r.h / 2, cx = r.x + rx, cy = r.y + ry;
      return `M${cx - rx},${cy} a${rx},${ry} 0 1 0 ${rx * 2},0 a${rx},${ry} 0 1 0 ${-rx * 2},0 Z`;
    },
    decor: (r) => {
      const k = 0.1464;   // (1 - 1/sqrt2) / 2 — where the diagonal meets the rim
      return `M${r.x + r.w * k},${r.y + r.h * k} L${r.x + r.w * (1 - k)},${r.y + r.h * (1 - k)} `
           + `M${r.x + r.w * (1 - k)},${r.y + r.h * k} L${r.x + r.w * k},${r.y + r.h * (1 - k)}`;
    },
    inset: (r) => pad(r, r.w * 0.3, r.h * 0.3),
  },
  junction: {
    label: 'Junction', group: 'flow', size: [28, 28], square: true,
    path: (r) => {
      const rx = r.w / 2, ry = r.h / 2, cx = r.x + rx, cy = r.y + ry;
      return `M${cx - rx},${cy} a${rx},${ry} 0 1 0 ${rx * 2},0 a${rx},${ry} 0 1 0 ${-rx * 2},0 Z`;
    },
    inset: (r) => pad(r, r.w * 0.5, r.h * 0.5),
  },
  smallCircle: {
    label: 'Start (small)', group: 'flow', size: [34, 34], square: true,
    path: (r) => {
      const rx = r.w / 2, ry = r.h / 2, cx = r.x + rx, cy = r.y + ry;
      return `M${cx - rx},${cy} a${rx},${ry} 0 1 0 ${rx * 2},0 a${rx},${ry} 0 1 0 ${-rx * 2},0 Z`;
    },
    inset: (r) => pad(r, r.w * 0.5, r.h * 0.5),
  },
  doubleCircle: {
    label: 'Stop', group: 'flow', size: [44, 44], square: true,
    path: (r) => {
      const rx = r.w / 2, ry = r.h / 2, cx = r.x + rx, cy = r.y + ry;
      return `M${cx - rx},${cy} a${rx},${ry} 0 1 0 ${rx * 2},0 a${rx},${ry} 0 1 0 ${-rx * 2},0 Z`;
    },
    decor: (r) => {
      const g = Math.max(3, Math.min(6, r.w * 0.14));
      const rx = r.w / 2 - g, ry = r.h / 2 - g, cx = r.x + r.w / 2, cy = r.y + r.h / 2;
      return `M${cx - rx},${cy} a${rx},${ry} 0 1 0 ${rx * 2},0 a${rx},${ry} 0 1 0 ${-rx * 2},0 Z`;
    },
    inset: (r) => pad(r, r.w * 0.5, r.h * 0.5),
  },
  forkBar: {
    label: 'Fork / join', group: 'flow', size: [180, 12],
    path: (r) => rr(r, 2),
    inset: (r) => pad(r, r.w * 0.5, r.h * 0.5),
  },
  braceL: {
    label: 'Comment', group: 'annotate', size: [170, 120],
    path: (r) => {
      const k = Math.min(16, r.w * 0.14), m = r.y + r.h / 2;
      return `M${r.x + r.w},${r.y} q${-k},0 ${-k},${k} V${m - k} q0,${k} ${-k},${k} `
           + `q${k},0 ${k},${k} V${r.y + r.h - k} q0,${k} ${k},${k}`;
    },
    inset: (r) => ({ x: r.x + r.w * 0.22, y: r.y + 10, w: r.w * 0.72, h: Math.max(0, r.h - 20) }),
  },
  braceR: {
    label: 'Comment (right)', group: 'annotate', size: [170, 120],
    path: (r) => {
      const k = Math.min(16, r.w * 0.14), m = r.y + r.h / 2;
      return `M${r.x},${r.y} q${k},0 ${k},${k} V${m - k} q0,${k} ${k},${k} `
           + `q${-k},0 ${-k},${k} V${r.y + r.h - k} q0,${k} ${-k},${k}`;
    },
    inset: (r) => ({ x: r.x + r.w * 0.06, y: r.y + 10, w: r.w * 0.72, h: Math.max(0, r.h - 20) }),
  },
  braces: {
    label: 'Comment (both)', group: 'annotate', size: [200, 120],
    path: (r) => {
      const k = Math.min(16, r.w * 0.1), m = r.y + r.h / 2;
      const left = `M${r.x + k * 2},${r.y} q${-k},0 ${-k},${k} V${m - k} q0,${k} ${-k},${k} `
                 + `q${k},0 ${k},${k} V${r.y + r.h - k} q0,${k} ${k},${k}`;
      const right = `M${r.x + r.w - k * 2},${r.y} q${k},0 ${k},${k} V${m - k} q0,${k} ${k},${k} `
                  + `q${-k},0 ${-k},${k} V${r.y + r.h - k} q0,${k} ${-k},${k}`;
      return `${left} ${right}`;
    },
    inset: (r) => pad(r, r.w * 0.16, 10),
  },
  ellipse: {
    label: 'Ellipse', group: 'basic', size: [170, 100],
    path: (r) => {
      const rx = r.w / 2, ry = r.h / 2, cx = r.x + rx, cy = r.y + ry;
      return `M${cx - rx},${cy} a${rx},${ry} 0 1 0 ${rx * 2},0 a${rx},${ry} 0 1 0 ${-rx * 2},0 Z`;
    },
    inset: (r) => pad(r, r.w * 0.16, r.h * 0.18),
  },
  triangle: {
    label: 'Triangle', group: 'basic', size: [150, 120],
    path: (r) => `M${r.x + r.w / 2},${r.y} L${r.x + r.w},${r.y + r.h} L${r.x},${r.y + r.h} Z`,
    inset: (r) => ({ x: r.x + r.w * 0.2, y: r.y + r.h * 0.42, w: r.w * 0.6, h: r.h * 0.5 }),
  },
  text: {
    label: 'Text', group: 'annotate', size: [180, 40],
    path: () => '',
    inset: (r) => r,
  },
  image: {
    label: 'Image', group: 'annotate', size: [200, 140],
    path: (r) => rr(r, 6),
    inset: (r) => r,
  },
  /** Square glyph with no outline; the caption sits in a band below the box so
   *  the graphic is never crowded and the node's ports stay on the icon edge. */
  icon: {
    label: 'Icon', group: 'annotate', size: [92, 92], square: true,
    path: (r) => rr(r, 8),
    inset: (r) => ({ x: r.x - 26, y: r.y + r.h + 2, w: r.w + 52, h: 26 }),
  },
  /** A data chart (`src/chart`): ECharts draws the whole interior from
   *  `DNode.chart`; the outline is only a hit/selection frame and the node's
   *  text is the chart's title, so no label box is laid out. */
  chart: {
    label: 'Chart', group: 'annotate', size: [480, 300],
    path: (r) => rr(r, 10),
    inset: (r) => ({ x: r.x, y: r.y, w: 0, h: 0 }),
  },
} satisfies Record<string, ShapeDef>;

export const SHAPES: Record<ShapeKind, ShapeDef> = { ...CORE_SHAPES, ...FIGKIT_SHAPES, ...STENCIL_SHAPES };

/** Categorised stencil libraries, re-exported for the Stencils panel. */
export { STENCIL_CATEGORIES };

export const SHAPE_LIST = (Object.keys(SHAPES) as ShapeKind[])
  .filter((k) => !['lifeline', 'activation', 'image', 'icon'].includes(k));

export const SHAPE_GROUPS: Record<string, ShapeKind[]> = {
  Flowchart: ['start', 'process', 'decision', 'gate', 'data', 'store', 'document', 'end', 'stop'],
  UML: ['actor', 'fragment', 'component'],
  Architecture: ['plane', 'lane', 'group', 'cloud', 'database', 'queue', 'person'],
  Basic: ['rect', 'card', 'ellipse', 'triangle', 'text', 'note'],
  Data: ['chart', 'table'],
  'Figure kit': FIGKIT_KINDS,
};

export function shapePath(kind: ShapeKind, r: Rect, radius?: number): string {
  return (SHAPES[kind] ?? SHAPES.process).path(r, { radius });
}
export function shapeInset(kind: ShapeKind, r: Rect) {
  const d = SHAPES[kind] ?? SHAPES.process;
  return d.inset ? d.inset(r) : r;
}
export function defaultSize(kind: ShapeKind): [number, number] {
  return SHAPES[kind]?.size ?? [180, 84];
}
