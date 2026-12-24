/**
 * The colour of the title bar — the one paint, shared by every renderer.
 *
 * The dark blue gradient bar at the top of a diagram is drawn in **three**
 * places, and until now each of them hard-coded the same three navy hex codes:
 *
 *  - `canvas/Canvas.tsx` — the `dgBanner` gradient behind the page chrome
 *  - `io/exportSvg.ts`   — the `gBanner` gradient and the `.banner-*` classes
 *  - `stencils/figkit.ts` — `bannerDecor`, for a real `figBanner` node
 *
 * A colour control that touched one of those and not the others would break
 * the project's canvas/export parity invariant on its first click, so the
 * paint lives here, as data, and all three read it from this module.
 *
 * **Ink is derived, never picked.** The user chooses the bar; the title,
 * kicker and badge colours come out of `colour/guardrails` (`inkFor`), which
 * only returns a candidate that clears WCAG AA over the *whole* gradient and
 * stays on the right side of the dark-canvas thresholds. The house cyan and
 * the house badge grey are offered first, so a bar left at (or near) its
 * default keeps exactly the ink it has today and only a bar that would make
 * them unreadable gets different ink.
 *
 * Pure: no store, no DOM, no React — `tests/titleBarColour.test.mjs` exercises
 * every rule here directly.
 */
import type { Gradient, TitleBarPaint } from '../engine/types.ts';
import { AA, AA_LARGE, isHex } from '../colour/space.ts';
import { inkFor, readableOn } from '../colour/guardrails.ts';

export type { TitleBarPaint };

/**
 * Today's bar, to the exact hex codes the three renderers hard-code.
 *
 * Nothing writes this into a document: a document with no `titleBar` keeps the
 * literal, untouched default branch in every renderer. It exists so the UI can
 * show what "default" is and so a reset is exact.
 */
export const HOUSE_TITLE_BAR: TitleBarPaint = { from: '#0B1F3A', mid: '#123A63', to: '#0E4C6B' };

/** The house ink, in the order the renderers use it. */
export const HOUSE_TITLE_INK = '#FFFFFF';
export const HOUSE_KICKER_INK = '#5EDCF5';
export const HOUSE_BADGE_INK = '#BFD9EC';

/** Where the middle stop sits — the angle and offsets are house geometry. */
export const TITLE_BAR_MID_OFFSET = 0.46;

const hex = (v: unknown, fallback: string): string =>
  (typeof v === 'string' && isHex(v) ? v.toUpperCase() : fallback);

/** Coerce anything (a parsed file, a localStorage blob) into a paint, or null. */
export function normalizePaint(raw: unknown): TitleBarPaint | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!isHex(typeof r.from === 'string' ? r.from : undefined)) return null;
  if (!isHex(typeof r.to === 'string' ? r.to : undefined)) return null;
  const out: TitleBarPaint = { from: hex(r.from, HOUSE_TITLE_BAR.from), to: hex(r.to, HOUSE_TITLE_BAR.to) };
  if (isHex(typeof r.mid === 'string' ? r.mid : undefined)) out.mid = hex(r.mid, '');
  if (isHex(typeof r.ink === 'string' ? r.ink : undefined)) out.ink = hex(r.ink, '');
  return out;
}

/** Same paint? Used for change detection and for the branding stamp. */
export const paintKey = (p: TitleBarPaint | null | undefined): string =>
  p ? `${p.from}|${p.mid ?? ''}|${p.to}|${p.ink ?? ''}` : '';

export const samePaint = (a: TitleBarPaint | null | undefined, b: TitleBarPaint | null | undefined): boolean =>
  paintKey(a) === paintKey(b);

/** The three stops, in the order every renderer emits them. */
export function titleBarStops(p: TitleBarPaint): Array<[number, string]> {
  const mid = p.mid ?? p.from;
  return [[0, p.from], [TITLE_BAR_MID_OFFSET, mid], [1, p.to]];
}

/** The same thing as a `Gradient`, which is what the guardrails measure over. */
export function titleBarGradient(p: TitleBarPaint): Gradient {
  return {
    type: 'linear',
    // 0° is left → right; the bar's real gradient also drifts 0.5 down, which
    // changes no colour that appears in it, only where each appears
    angle: 0,
    stops: titleBarStops(p).map(([offset, color]) => ({ offset, color })),
  };
}

export interface TitleBarInks {
  /** the diagram title */
  title: string;
  /** the small uppercase kicker */
  kicker: string;
  /** the confidentiality pill's text */
  badge: string;
  /** the confidentiality pill's outline — the badge ink, held back */
  pill: string;
}

/** `#RRGGBB` → `rgba(r,g,b,a)`, for the pill outline the renderers already use. */
function fade(colour: string, alpha: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(colour.trim());
  if (!m) return colour;
  const v = parseInt(m[1], 16);
  return `rgba(${(v >> 16) & 255},${(v >> 8) & 255},${v & 255},${alpha})`;
}

/**
 * The ink a bar implies.
 *
 * Each of the three inks is chosen by `inkFor` over the whole gradient, with
 * the house colour as the first candidate, so:
 *   • the default bar keeps `#FFFFFF` / `#5EDCF5` / `#BFD9EC` exactly;
 *   • a bar the house cyan would be illegible on gets the title ink instead of
 *     an unreadable accent — never a colour that fails AA when one passes.
 */
export function titleBarInks(p: TitleBarPaint): TitleBarInks {
  const g = titleBarGradient(p);
  // The title is set at 27–28 px bold, which is WCAG "large text": its bar is
  // 3:1, not 4.5:1. The kicker (11–13 px) and the pill (10–11 px) are small
  // text and are held to full AA. Judging all three at 4.5:1 would reject
  // white on bars a reader has no trouble with at all.
  const title = p.ink && isHex(p.ink) && readableOn(p.ink, g, AA_LARGE)
    ? p.ink
    : inkFor(g, { want: p.ink, paper: HOUSE_TITLE_INK, ink: '#0B1F3A', min: AA_LARGE });
  const kicker = inkFor(g, { want: HOUSE_KICKER_INK, ink: title, paper: title, min: AA });
  const badge = inkFor(g, { want: HOUSE_BADGE_INK, ink: title, paper: title, min: AA });
  return { title, kicker, badge, pill: fade(badge, 0.4) };
}

// ─────────────────────────────────────── carrying a paint on a banner node
/**
 * A `figBanner` node is drawn by `ShapeDef.decor`, which is handed geometry
 * and nothing else — it can reach its node (`nodeContext`) but never the
 * document. The resolved paint therefore rides on the node's `meta`, written
 * there by `branding/apply.ts` exactly the way `figKicker` and `figBadge`
 * already are. These four keys are that channel.
 */
export const BAR_META = {
  from: 'figBarFrom',
  mid: 'figBarMid',
  to: 'figBarTo',
  ink: 'figBarInk',
} as const;

/** Read a paint back off a node's meta. Null when the node carries none. */
export function paintFromMeta(meta: Record<string, unknown> | undefined): TitleBarPaint | null {
  if (!meta) return null;
  return normalizePaint({
    from: meta[BAR_META.from], to: meta[BAR_META.to],
    mid: meta[BAR_META.mid], ink: meta[BAR_META.ink],
  });
}

/** The meta a paint writes. `null` clears every key, restoring the house bar. */
export function paintToMeta(p: TitleBarPaint | null): Record<string, string | undefined> {
  if (!p) return { [BAR_META.from]: undefined, [BAR_META.mid]: undefined, [BAR_META.to]: undefined, [BAR_META.ink]: undefined };
  return {
    [BAR_META.from]: p.from,
    [BAR_META.mid]: p.mid,
    [BAR_META.to]: p.to,
    [BAR_META.ink]: p.ink,
  };
}
