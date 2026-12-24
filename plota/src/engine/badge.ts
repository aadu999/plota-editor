import type { BadgePosition, DNode } from './types.ts';

export interface ResolvedBadge {
  text: string;
  kind: 'circle' | 'pill';
  cx: number;
  cy: number;
  r: number;
  x: number;
  y: number;
  w: number;
  h: number;
  fontSize: number;
  fontWeight: number;
  fill: string;
  textColor: string;
}

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const FUNC = /^(?:rgba?|hsla?)\(\s*[-+0-9.%\s,/]+\)$/i;
const NAMED = /^[a-z]{3,24}$/i;

/**
 * A badge colour as it may be written into a style attribute: hex, rgb()/
 * hsl() with plain numbers, or a colour keyword. Anything else (a `;`, a
 * `url(...)`, an expression) falls back, so a document or an agent cannot
 * inject CSS through a badge.
 */
export function safeBadgeColor(v: unknown, fallback: string): string {
  if (typeof v !== 'string') return fallback;
  const c = v.trim();
  return HEX.test(c) || FUNC.test(c) || NAMED.test(c) ? c : fallback;
}

/**
 * Compute deterministic badge geometry and colors for both live Canvas rendering
 * (`NodeView.tsx`) and static SVG export (`exportSvg.ts`).
 */
export function resolveBadgeLayout(n: DNode, defaultRight = false): ResolvedBadge | null {
  if (!n.badge || !n.badge.trim()) return null;
  const text = n.badge.trim();
  const bs = n.badgeStyle;
  const shapePref = bs?.shape ?? 'auto';
  const isCircle = shapePref === 'circle' || (shapePref === 'auto' && text.length <= 2);
  const pos: BadgePosition = bs?.position ?? (defaultRight ? 'top-right' : 'top-left');
  const scale = Math.max(0.7, Math.min(1.6, bs?.scale ?? 1));
  const fill = safeBadgeColor(bs?.color, '#0F4C81');
  const textColor = safeBadgeColor(bs?.textColor, '#ffffff');

  const isRight = pos === 'top-right' || pos === 'bottom-right';
  const isBottom = pos === 'bottom-left' || pos === 'bottom-right';

  if (isCircle) {
    const r = 11 * scale;
    const inset = 15 * scale;
    const cx = isRight ? n.x + n.w - inset : n.x + inset;
    const cy = isBottom ? n.y + n.h - inset : n.y + inset;
    return {
      text,
      kind: 'circle',
      cx,
      cy,
      r,
      x: cx - r,
      y: cy - r,
      w: r * 2,
      h: r * 2,
      fontSize: 11 * scale,
      fontWeight: 800,
      fill,
      textColor,
    };
  }

  const h = 18 * scale;
  const w = Math.max(28 * scale, (text.length * 6.5 + 14) * scale);
  const pad = 6 * scale;
  const x = isRight ? n.x + n.w - pad - w : n.x + pad;
  const y = isBottom ? n.y + n.h - pad - h : n.y + pad;
  return {
    text,
    kind: 'pill',
    cx: x + w / 2,
    cy: y + h / 2,
    r: h / 2,
    x,
    y,
    w,
    h,
    fontSize: 10 * scale,
    fontWeight: 600,
    fill,
    textColor,
  };
}
