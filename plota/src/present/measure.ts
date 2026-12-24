/**
 * Text measurement for slides, on the app's own Inter metrics.
 *
 * Proportional text is wrapped by the same greedy wrapper the renderer uses
 * (`style/richText.wrapRuns` over `style/interMetrics`), so a line break the
 * builder predicts is the line break the canvas and the SVG export draw.
 * Monospaced text (code) is drawn in the theme's mono face, which the Inter
 * tables do not describe, so it is measured at a fixed 0.6 em advance.
 */
import { wrapRuns } from '../style/richText.ts';
import { textWidth } from '../style/interMetrics.ts';

export interface MeasureOpts {
  weight?: number;
  mono?: boolean;
  /** letter-spacing in px */
  ls?: number;
}

/** Advance of a monospaced glyph, in em. */
export const MONO_ADVANCE = 0.6;

/** Width in px of one line of text. */
export function lineWidth(s: string, size: number, o: MeasureOpts = {}): number {
  const ls = o.ls ?? 0;
  if (o.mono) return [...s].length * (size * MONO_ADVANCE + ls);
  return textWidth(s, size, o.weight ?? 400, ls);
}

/** Lines `text` breaks into in a box `width` px wide. `\n` is a hard break. */
export function wrapLines(text: string, width: number, size: number, o: MeasureOpts = {}): string[] {
  const lines: string[] = [];
  for (const para of String(text).split('\n')) {
    if (o.mono) {
      // greedy on spaces, like the proportional wrapper, at the fixed advance; the
      // indentation stays with the first word (the renderer draws it as no-break spaces)
      const lead = /^[ \u00A0]*/.exec(para)?.[0] ?? '';
      const words = para.slice(lead.length).split(' ');
      words[0] = lead + words[0];
      let cur = '';
      let started = false;
      for (const w of words) {
        const cand = started ? `${cur} ${w}` : w;
        if (!started || lineWidth(cand, size, o) <= width) { cur = cand; started = true; }
        else { lines.push(cur); cur = w; }
      }
      lines.push(cur);
      continue;
    }
    const wrapped = wrapRuns([{ text: para }], width, size, o.weight ?? 400, o.ls ?? 0);
    if (!wrapped.length) { lines.push(''); continue; }
    for (const l of wrapped) lines.push(l.map((r) => r.text).join(''));
  }
  return lines;
}

/** Height in px `text` needs at `leading` (a multiple of the font size). */
export function textHeight(text: string, width: number, size: number, leading: number, o: MeasureOpts = {}): number {
  return wrapLines(text, width, size, o).length * size * leading;
}
