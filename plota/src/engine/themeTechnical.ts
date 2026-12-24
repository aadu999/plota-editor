/**
 * Style presets (M15, principle P13 "visual hierarchy").
 *
 * A *palette* says which colours a document uses; a *style preset* says how
 * heavily it draws with them — stroke weights, type size and weight, corner
 * radius, shadows, frame-title treatment. The two are independent: every
 * palette in `style/themes.ts` can be drawn Classic or Technical.
 *
 * - **Classic** is the look every document had before M15. It is the reference
 *   theme exactly as `engine/theme.ts` writes it; a theme without a `preset`
 *   field is Classic, so every saved document keeps rendering byte for byte as
 *   it did.
 * - **Technical** is the calm look: hairline (1–1.25 px) lines, 13 px medium
 *   type, no shadows, small corner radius, faint frames with small upper-case
 *   letter-spaced titles, and lighter connector labels. It is the default for
 *   new documents, Mermaid imports and code templates (`DEFAULT_THEME`).
 *
 * `technicalise` is a pure function of a Classic-structured theme, so it works
 * on any palette and cannot leave a key out. The figure kit (`fig*` kinds) is
 * left alone: those styles are measured off a printed page and are not
 * "diagram chrome" (see `engine/theme.ts`).
 *
 * This lives under `engine/` (no store, no React) because `engine/store.ts`,
 * the importers and the code builder all need the default without pulling in
 * the style panel.
 */
import type { EdgeStyle, NodeStyle, Theme } from './types';
import { THEME } from './theme';

export type StylePreset = 'technical' | 'classic';

export const TECHNICAL_ID = 'plota-technical';

/** The preset a theme is drawn in. Absent means Classic — every saved document. */
export const presetOf = (t: Theme | undefined): StylePreset =>
  t?.preset === 'technical' ? 'technical' : 'classic';

// ───────────────────────────────────────────────── colour maths (tiny, local)
function rgb(c: string | undefined): [number, number, number] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((c ?? '').trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((x) => x + x).join('') : m[1];
  const v = parseInt(h, 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
const hex = (r: number, g: number, b: number): string =>
  '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('').toUpperCase();

/** `a` moved `t` of the way toward `b`; non-hex colours are returned unchanged. */
export function mix(a: string | undefined, b: string, t: number): string | undefined {
  const x = rgb(a), y = rgb(b);
  if (!x || !y) return a;
  return hex(x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t);
}

function luminance(c: string): number {
  const v = rgb(c);
  if (!v) return 0;
  const [r, g, b] = v.map((u) => {
    const s = u / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string): number {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/**
 * Lighten `c` toward `bg` by up to `t`, but never past the point where it
 * would fall under `min`:1 against `bg`. Used to calm a colour without losing
 * the contrast it is there to provide.
 */
function soften(c: string | undefined, bg: string, t: number, min: number): string | undefined {
  if (!rgb(c) || !rgb(bg)) return c;
  if (contrast(c!, bg) < min) return c;          // already under: leave it
  for (let k = t; k > 0; k -= 0.02) {
    const m = mix(c, bg, k)!;
    if (contrast(m, bg) >= min) return m;
  }
  return c;
}

/**
 * Move `c` toward `toward` until it reaches `min`:1 against `bg` (or arrives);
 * a colour that already reads is returned unchanged.
 */
export function firm(c: string | undefined, toward: string | undefined, bg: string, min: number): string | undefined {
  if (!rgb(c) || !rgb(bg) || !rgb(toward)) return c;
  if (contrast(c!, bg) >= min) return c;
  for (let k = 0.02; k <= 1.0001; k += 0.02) {
    const m = mix(c, toward!, k)!;
    if (contrast(m, bg) >= min) return m;
  }
  return toward;
}

/** Hue/saturation/lightness, just enough to mute a section hue. */
function toHsl(c: string): [number, number, number] | null {
  const v = rgb(c);
  if (!v) return null;
  const [r, g, b] = v.map((u) => u / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function fromHsl(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][Math.floor(h / 60) % 6];
  return hex((r + m) * 255, (g + m) * 255, (b + m) * 255);
}

/**
 * A section hue as Technical draws it: the same hue, saturation capped at
 * 0.34 and lightness held at 0.42 — a tint a reader can still tell apart from
 * its neighbours and from the default grey, never a purple or orange at full
 * strength. Measured on the reference canvas: 3.8–7.2:1, every one over the
 * 3:1 WCAG asks of a graphic.
 */
export function muteHue(c: string): string {
  const h = toHsl(c);
  if (!h) return c;
  return fromHsl(h[0], Math.min(h[1], 0.34), 0.42);
}

// ───────────────────────────────────────────────── section-link hues
/**
 * Hues for connectors that leave one section for another (`colourSectionLinks`
 * in `io/mermaidFlowchart.ts`). The document palette's mid-tones, without its
 * red — red already says "No" / "failed" on a flowchart — and without the
 * near-black and the pale accent, which read as a default line and as nothing.
 */
export const SECTION_HUES_CLASSIC = ['#0F4C81', '#15803D', '#B45309', '#6D28D9', '#0E4C6B', '#4B5C6E'];
export const SECTION_HUES_TECHNICAL = SECTION_HUES_CLASSIC.map(muteHue);

export const sectionHues = (preset: StylePreset): string[] =>
  preset === 'technical' ? SECTION_HUES_TECHNICAL : SECTION_HUES_CLASSIC;

// ───────────────────────────────────────────────── the Technical transform
/** Frame kinds: faint fill, hairline border, small upper-case title. */
const FRAME_KINDS = new Set(['group', 'plane']);

/**
 * The exact numbers, in one place so the docs, the tests and the review sheet
 * can quote them.
 */
export const TECHNICAL = {
  /** shape label size and weight (was 15.5 / 700) */
  fontSize: 13, fontWeight: 500,
  /** secondary line under a label (was 12.6) */
  bodySize: 11.5,
  /** stroke widths scale by this, floored at 1 px: 1.6 → 1, 2 → 1.25 */
  strokeScale: 0.625,
  /** corner radius scales by this, floored at 2 px: 10 → 4, 12 → 5 */
  radiusScale: 0.42,
  /** shape outlines move up to this far toward their fill (≥ 3:1 kept) */
  outlineLift: 0.3,
  /**
   * Frame titles, as written: 12 px semibold with a hair of tracking. Chosen
   * so the title's ink never reaches past the band the router and the label
   * planner keep clear for it — those still measure the band on the reference
   * theme (`routing/labels.ts`, and the router when no theme is passed), and a
   * title wider than that band gets connectors drawn through it. Measured over
   * the 87 frames of the corpus and templates: widest 0.963 × the reference
   * title.
   */
  frame: {
    fontSize: 12, fontWeight: 600, letterSpacing: 0.2,
    /** the palette's own faint frame fill and border are kept; only the
     *  border weight and the corner change */
    strokeWidth: 1, radius: 6,
  },
  /**
   * The small-capitals option (`setFrameCaps`): 11 px upper-case, 0.6 px
   * tracking. Up to 1.22 × as wide as the reference title, so until the
   * routing side reads the document's own theme for title bands it costs two
   * connectors through a title on the corpus (D2 3 → 5); hence an option.
   */
  frameCaps: { fontSize: 11, letterSpacing: 0.6, textCase: 'upper' as const },
  edge: {
    /** label size and weight (was 11.5 / 600) */
    fontSize: 11, fontWeight: 500,
    /** neutral connector strokes are lightened toward the canvas by up to this… */
    neutralLift: 0.22,
    /** …but never under this contrast with the canvas (graphics, WCAG 1.4.11 ≥ 3) */
    minLineContrast: 4,
    /** the `thin` connector, the faintest there is, is moved to at least this */
    minThinContrast: 3,
  },
} as const;

const thin = (w: number | undefined, dflt: number): number => {
  const v = w ?? dflt;
  if (v <= 0) return v;
  return Math.round(Math.min(v, Math.max(1, v * TECHNICAL.strokeScale)) * 100) / 100;
};

function technicalNode(key: string, s: NodeStyle, theme: Theme): NodeStyle {
  if (key.startsWith('fig')) return { ...s };
  const out: NodeStyle = { ...s, shadow: false };
  if (s.strokeWidth !== undefined || (s.stroke && s.stroke !== 'none')) out.strokeWidth = thin(s.strokeWidth, 1.6);
  if (s.radius === undefined || s.radius > 0) {
    out.radius = Math.max(2, Math.round((s.radius ?? 10) * TECHNICAL.radiusScale));
  }
  const fs = s.fontSize;
  if (fs !== undefined && fs >= 15) out.fontSize = TECHNICAL.fontSize;
  if (s.fontWeight !== undefined && s.fontWeight >= 700) {
    out.fontWeight = fs !== undefined && fs >= 15 ? TECHNICAL.fontWeight : 600;
  }
  if (s.bodySize !== undefined && s.bodySize > TECHNICAL.bodySize) out.bodySize = TECHNICAL.bodySize;
  // An outline drawn in a saturated hue is calmed toward its own fill, never
  // under 3:1 against it (WCAG 1.4.11 for a graphic's boundary). A solid shape
  // (outline = fill) keeps its outline: it *is* the shape.
  if (s.stroke && s.stroke !== 'none' && s.stroke !== s.fill && rgb(s.stroke)) {
    const ground = s.fill && rgb(s.fill) ? s.fill : theme.canvasBg;
    out.stroke = soften(s.stroke, ground, TECHNICAL.outlineLift, 3);
  }

  if (FRAME_KINDS.has(key)) {
    const F = TECHNICAL.frame;
    const fill = s.fill;
    out.strokeWidth = F.strokeWidth;
    out.radius = F.radius;
    out.fontSize = F.fontSize;
    out.fontWeight = F.fontWeight;
    out.letterSpacing = F.letterSpacing;
    // A neutral frame titles itself in the palette's neutral ink (the document
    // outline), a coloured plane keeps its own hue; either must read at AA on
    // the frame's own fill.
    const want = key === 'group' ? (theme.node.document?.stroke ?? s.color) : s.color;
    const ground = fill && rgb(fill) ? fill : theme.canvasBg;
    out.color = want && rgb(want) && contrast(want, ground) >= 4.5 ? want : s.color;
  }
  if (key === 'lane') out.fontWeight = 600;
  // icon and image captions are shape labels like any other: 500, not the
  // 600 the generic small-label rule gives them (QUALITY-6)
  if (CAPTION_KINDS.has(key)) out.fontWeight = TECHNICAL.fontWeight;
  return out;
}

/** Kinds whose label is a caption under a glyph. */
const CAPTION_KINDS = new Set(['icon', 'image', 'cloudTile']);

/**
 * Stencils that draw their own rows under a name band (ERD entities, UML
 * classes and interfaces) title it at 600, a step above the 500 of every
 * other Technical label and the rows under it, so the name reads as the
 * heading it is. They have no theme entry of their own otherwise and take
 * `process` (both renderers and the label planner resolve key, kind, then
 * `process`), so the entry is `process` with that one change.
 */
export const STENCIL_TITLE_KINDS = ['erdEntity', 'erdWeakEntity', 'umlClass', 'umlInterface'] as const;
export const STENCIL_TITLE_WEIGHT = 600;

function technicalEdge(key: string, s: EdgeStyle, theme: Theme): EdgeStyle {
  const E = TECHNICAL.edge;
  const out: EdgeStyle = { ...s, strokeWidth: thin(s.strokeWidth, 2) };
  // the neutral connectors are the ones there are dozens of; the semantic ones
  // (pass / fail / retry / message) keep their hue — it is their meaning
  // (`thin` is already a hairline in a pale grey and is left as it is)
  if (key === 'default' || key === 'async' || key === 'return') {
    out.stroke = soften(s.stroke, theme.canvasBg, E.neutralLift, E.minLineContrast);
  }
  // `thin` stays the faintest line, but a line still: its pale grey was 1.75:1
  // on the reference canvas, under the 3:1 a graphic needs (WCAG 1.4.11), and
  // read as a smudge beside its neighbours (VISUAL-1). Moved toward the
  // default connector just far enough to reach it. The vibrant palettes draw
  // `async` in the same pale tint (1.4–2.2:1), so it gets the same floor.
  if (key === 'thin' || key === 'async') {
    out.stroke = firm(s.stroke, theme.edge.default?.stroke, theme.canvasBg, E.minThinContrast);
  }
  if (s.fontSize !== undefined) out.fontSize = s.fontSize > 11.5 ? 11.5 : E.fontSize;
  // every connector caption at 500, `thin` too (it has no size of its own and
  // fell to the historic 600 for small captions)
  out.fontWeight = E.fontWeight;
  if (s.color) out.color = soften(s.color, theme.canvasBg, 0.12, 4.5);
  return out;
}

/** Draw `theme` (any Classic-structured palette) in the Technical style. */
export function technicalise(theme: Theme, id = theme.id, name = theme.name): Theme {
  const node: Record<string, NodeStyle> = {};
  for (const [k, s] of Object.entries(theme.node)) node[k] = technicalNode(k, s, theme);
  for (const k of STENCIL_TITLE_KINDS) {
    if (!node[k] && node.process) node[k] = { ...node.process, fontWeight: STENCIL_TITLE_WEIGHT };
  }
  const edge: Record<string, EdgeStyle> = {};
  for (const [k, s] of Object.entries(theme.edge)) edge[k] = technicalEdge(k, s, theme);
  return { ...theme, id, name, preset: 'technical', node, edge, palette: [...theme.palette] };
}

/** The reference palette in the Technical style. */
export const TECHNICAL_THEME: Theme = technicalise(THEME, TECHNICAL_ID, 'Technical');

/**
 * The theme a brand-new document, a Mermaid import and a code template start
 * on. Documents that arrive with a theme keep theirs.
 */
export const DEFAULT_THEME: Theme = TECHNICAL_THEME;

/**
 * Move a document's section-link connector hues to another preset's, by
 * position in the list. Only a connector `colourSectionLinks` coloured (it
 * carries `meta.sectionHue`) and still in that exact colour moves, so a colour
 * the author chose is never touched.
 */
export function remapSectionHues(
  edges: Record<string, { style?: EdgeStyle; meta?: Record<string, unknown> }>,
  from: StylePreset, to: StylePreset,
): void {
  if (from === to) return;
  const a = sectionHues(from), b = sectionHues(to);
  for (const e of Object.values(edges)) {
    if (e.meta?.sectionHue === undefined) continue;
    const c = e.style?.stroke?.toUpperCase();
    const i = c ? a.indexOf(c) : -1;
    if (i >= 0) e.style = { ...e.style, stroke: b[i] };
  }
}

/** Darken `c` in small steps until it reads at `min`:1 on `bg`. */
function deepen(c: string, bg: string, min: number): string {
  let out = c;
  for (let i = 0; i < 20 && contrast(out, bg) < min; i++) out = mix(out, '#000000', 0.08)!;
  return out;
}

/**
 * The per-container hue a code template gives a frame that states no colour
 * of its own (`dsl/build.ts`). Classic tints the outline and the caption at
 * full strength, exactly as before. Technical keeps the frame faint: the
 * border is the hue washed most of the way into the frame's fill, the caption
 * the muted hue, darkened as far as AA on that fill needs.
 */
export function frameHue(hue: string, theme: Theme): { stroke: string; color: string } {
  if (presetOf(theme) !== 'technical' || !rgb(hue)) return { stroke: hue, color: hue };
  const g = theme.node.group?.fill;
  const fill = g && rgb(g) ? g : theme.canvasBg;
  const h = toHsl(hue)!;
  return {
    stroke: mix(hue, fill, 0.62)!,
    color: deepen(fromHsl(h[0], Math.min(h[1], 0.5), Math.min(h[2], 0.36)), fill, 4.5),
  };
}

/**
 * Redraw the container tints a code template chose (`meta.dslHue`) for
 * another theme's preset. A tint the user has since changed is left alone.
 */
export function remapFrameHues(
  nodes: Record<string, { style?: NodeStyle; meta?: Record<string, unknown> }>,
  from: Theme, to: Theme,
): void {
  for (const n of Object.values(nodes)) {
    const hue = n.meta?.dslHue;
    if (typeof hue !== 'string' || !n.meta?.dslAutoHue || !n.style) continue;
    const was = frameHue(hue, from);
    if (n.style.stroke !== was.stroke || n.style.color !== was.color) continue;
    n.style = { ...n.style, ...frameHue(hue, to) };
  }
}

// ───────────────────────────────────────────────── frame-title capitals
/** True when the theme draws frame titles in small capitals. */
export const frameCapsOf = (t: Theme): boolean => t.node.group?.textCase === 'upper';

/**
 * The theme with frame titles (`group`, `plane`) in small upper-case
 * letter-spaced capitals, or back as written. A Technical theme switches
 * between `TECHNICAL.frame` and `TECHNICAL.frameCaps`; a Classic theme keeps
 * its own size and weight and only gains or loses the case and tracking.
 * Both renderers read these through the shared `labelGeometry`, so the canvas
 * and every export set the title identically.
 */
export function setFrameCaps(theme: Theme, on: boolean): Theme {
  const node = { ...theme.node };
  const tech = presetOf(theme) === 'technical';
  for (const k of FRAME_KINDS) {
    const s = node[k];
    if (!s) continue;
    const next: NodeStyle = { ...s };
    if (on) {
      next.textCase = TECHNICAL.frameCaps.textCase;
      next.letterSpacing = TECHNICAL.frameCaps.letterSpacing;
      next.fontSize = TECHNICAL.frameCaps.fontSize;
    } else {
      delete next.textCase;
      if (tech) {
        next.letterSpacing = TECHNICAL.frame.letterSpacing;
        next.fontSize = TECHNICAL.frame.fontSize;
      } else {
        const ref = THEME.node[k];
        if (ref?.letterSpacing === undefined) delete next.letterSpacing;
        else next.letterSpacing = ref.letterSpacing;
        if (ref?.fontSize !== undefined) next.fontSize = ref.fontSize;
      }
    }
    node[k] = next;
  }
  return { ...theme, node };
}
