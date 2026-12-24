/**
 * How wide a PowerPoint font sets text, relative to the Inter Display
 * advances every Plota renderer wraps with (`style/interMetrics.ts`).
 *
 * PowerPoint breaks a line where the template's own font runs out of room.
 * Plota wraps with Inter's measured advances, whatever face the viewer ends up
 * drawing, so a paragraph in a wide font (Poppins, Verdana) would keep a word
 * PowerPoint pushed to the next line, and one in a narrow font (Calibri,
 * Arial Narrow) would break early. The converter therefore wraps each
 * paragraph at `width / factor` and gives the text holder that width: the
 * renderer's Inter wrap then breaks exactly where the template's font does.
 *
 * Factors are the width of an English sample sentence in the font divided by
 * its width in Inter Display (Arial measures 1.02: Liberation Sans, its metric
 * twin, was measured; the others are measured or taken from the fonts' own
 * average advances). A family not in the table is judged by its name.
 */

import type { SfntMetrics } from './embeddedFont.ts';
import { charAdvance } from '../../style/interMetrics.ts';

const ARIAL = 1.02;

/**
 * Fonts a converted file embeds (`embeddedFont.ts`) are measured, not looked
 * up: lower-case family → face ('regular' | 'bold' | 'italic' | 'boldItalic')
 * → the font's own advances and ascent.
 */
const EMBEDDED = new Map<string, Map<string, SfntMetrics>>();

/** Measure `family` with its own glyph advances from now on (a converted file embeds it). */
export function registerEmbeddedMetrics(family: string, face: string, m: SfntMetrics): void {
  const k = family.trim().toLowerCase();
  if (!EMBEDDED.has(k)) EMBEDDED.set(k, new Map());
  EMBEDDED.get(k)!.set(face, m);
}

function embedded(font: string | undefined, weight = 400): SfntMetrics | undefined {
  const faces = EMBEDDED.get((font ?? '').trim().replace(/^["']|["']$/g, '').toLowerCase());
  if (!faces) return undefined;
  return (weight >= 600 ? faces.get('bold') : faces.get('regular')) ?? faces.get('regular') ?? faces.values().next().value;
}

const SAMPLE = 'The quick brown fox jumps over the lazy dog, 0123456789. Sphinx of black quartz, judge my vow!';

/** Width of `text` in an embedded font relative to Inter Display at the same weight. */
function measuredFactor(m: SfntMetrics, text: string, weight: number): number {
  let a = 0; let b = 0;
  for (const ch of text) {
    const inter = charAdvance(ch, weight);
    const own = m.advance(ch.codePointAt(0) ?? 32);
    a += own ?? inter;
    b += inter;
  }
  return b > 0 ? Math.round((a / b) * 1000) / 1000 : ARIAL;
}

/** lower-case family → width relative to Arial */
const REL: Record<string, number> = {
  arial: 1, helvetica: 1, 'helvetica neue': 1, 'liberation sans': 1, arimo: 1, 'nimbus sans': 1,
  'arial narrow': 0.82, 'liberation sans narrow': 0.82, 'arial black': 1.24, 'arial rounded mt bold': 1.08,
  calibri: 0.9, carlito: 0.9, 'calibri light': 0.89, aptos: 0.98, 'aptos display': 0.96, 'aptos narrow': 0.86,
  'segoe ui': 1.0, 'segoe ui light': 0.97, 'segoe ui semilight': 0.98, 'segoe ui semibold': 1.03, 'segoe ui bold': 1.05,
  'segoe ui black': 1.12,
  tahoma: 0.98, verdana: 1.15, 'trebuchet ms': 0.98, 'century gothic': 1.1, 'gill sans': 0.92, 'gill sans mt': 0.92,
  'franklin gothic book': 0.93, 'franklin gothic medium': 0.96, 'franklin gothic demi': 0.98, corbel: 0.91, candara: 0.93,
  'lucida sans': 1.05, 'lucida sans unicode': 1.05, 'lucida grande': 1.05, futura: 1.0, avenir: 1.02, 'avenir next': 1.03,
  poppins: 1.15, 'poppins medium': 1.17, 'poppins semibold': 1.18, 'poppins light': 1.12, montserrat: 1.13,
  'montserrat medium': 1.14, 'open sans': 1.04, roboto: 0.97, 'roboto condensed': 0.82, lato: 0.99, inter: 0.98,
  'noto sans': 1.03, 'source sans pro': 0.92, 'source sans 3': 0.92, raleway: 1.05, nunito: 1.0, 'nunito sans': 0.99,
  'pt sans': 0.93, ubuntu: 1.0, 'work sans': 1.07, 'dm sans': 1.0, manrope: 1.02, 'ibm plex sans': 1.0, 'fira sans': 0.99,
  oswald: 0.72, 'bebas neue': 0.62, 'barlow': 0.93, 'barlow condensed': 0.76, 'josefin sans': 0.95, quicksand: 1.0,
  'times new roman': 0.92, 'liberation serif': 0.92, times: 0.92, georgia: 1.03, cambria: 0.97, caladea: 0.97,
  garamond: 0.85, 'eb garamond': 0.86, 'book antiqua': 0.95, palatino: 0.95, 'palatino linotype': 0.95, baskerville: 0.95,
  'playfair display': 1.0, merriweather: 1.1, 'noto serif': 1.05, 'courier new': 1.3, courier: 1.3, consolas: 1.17,
  'lucida console': 1.28, menlo: 1.28, monaco: 1.28, 'source code pro': 1.27, 'jetbrains mono': 1.27,
};

/**
 * Geometric faces set their capitals much closer to Inter than their
 * lower case: lower-case family → width of capitals relative to Arial's.
 */
const CAPS: Record<string, number> = { poppins: 0.98, 'poppins medium': 0.99, 'poppins semibold': 1.0, 'poppins light': 0.96, montserrat: 1.04, 'century gothic': 1.0, futura: 0.95, 'avenir': 0.98, 'avenir next': 0.99 };

/**
 * The width factor of a family (relative to Inter Display); with `text`, the
 * capitals in it are weighed at the family's capital width.
 */
export function fontWidthFactor(font: string | undefined, text?: string, weight = 400): number {
  const m = embedded(font, weight);
  if (m) return measuredFactor(m, text && text.trim() ? text : SAMPLE, weight);
  const f = baseFactor(font);
  if (!text) return f;
  const name = (font ?? '').trim().replace(/^["']|["']$/g, '').toLowerCase();
  const caps = CAPS[name] ?? CAPS[Object.keys(CAPS).filter((k) => name.startsWith(k + ' ')).sort((a, b) => b.length - a.length)[0] ?? ''];
  if (caps === undefined) return f;
  const letters = text.replace(/[^A-Za-z]/g, '');
  if (!letters.length) return f;
  const u = letters.replace(/[^A-Z]/g, '').length / letters.length;
  return Math.round((f * (1 - u) + caps * ARIAL * u) * 1000) / 1000;
}

function baseFactor(font: string | undefined): number {
  const name = (font ?? '').trim().replace(/^["']|["']$/g, '').toLowerCase();
  if (!name) return ARIAL;
  const exact = REL[name];
  if (exact !== undefined) return exact * ARIAL;
  // a styled face of a known family ("Poppins ExtraBold", "Segoe UI Historic")
  const base = Object.keys(REL).filter((k) => name.startsWith(k + ' ')).sort((a, b) => b.length - a.length)[0];
  let f = base ? REL[base] : 1;
  if (!base) {
    if (/mono|code|console|courier/.test(name)) f = 1.27;
    else if (/\b(serif|times|garamond|georgia|roman|antiqua|book)\b/.test(name) && !/sans/.test(name)) f = 0.95;
  }
  if (/condensed|narrow|compressed/.test(name)) f *= 0.82;
  else if (/black|heavy|extra ?bold|ultra ?bold/.test(name)) f *= 1.08;
  else if (/semi ?bold|demi/.test(name)) f *= 1.03;
  else if (/\blight|thin\b/.test(name)) f *= 0.97;
  return Math.round(f * ARIAL * 1000) / 1000;
}

/** lower-case family → ascent (em): how far the first baseline sits below the line top at single spacing */
const ASC: Record<string, number> = {
  arial: 0.905, helvetica: 0.905, 'liberation sans': 0.905, 'arial narrow': 0.905, 'arial black': 1.1, calibri: 0.952, carlito: 0.952,
  'calibri light': 0.952, cambria: 0.95, aptos: 0.94, 'segoe ui': 1.079, tahoma: 1.0, verdana: 1.005, 'trebuchet ms': 0.939,
  'century gothic': 1.006, 'gill sans mt': 0.918, 'franklin gothic book': 0.894, poppins: 1.05, montserrat: 0.968,
  'open sans': 1.069, roboto: 0.928, lato: 0.987, inter: 0.969, 'noto sans': 1.069, raleway: 0.94, nunito: 1.011,
  'source sans pro': 0.984, 'times new roman': 0.891, 'liberation serif': 0.891, georgia: 0.917, garamond: 0.832,
  'book antiqua': 0.861, 'courier new': 0.833, consolas: 0.743, oswald: 1.193, 'bebas neue': 0.9, 'playfair display': 1.082,
  merriweather: 0.984, 'dm sans': 0.992, 'work sans': 0.93, 'ibm plex sans': 1.025, ubuntu: 0.932, 'pt sans': 1.018,
};

/** The ascent of a family (em), for placing the first baseline the way PowerPoint does. */
export function fontAscent(font: string | undefined): number {
  const m = embedded(font);
  if (m && m.ascent > 0.5 && m.ascent < 1.6) return Math.round(m.ascent * 1000) / 1000;
  const name = (font ?? '').trim().replace(/^["']|["']$/g, '').toLowerCase();
  if (ASC[name] !== undefined) return ASC[name];
  const base = Object.keys(ASC).filter((k) => name.startsWith(k + ' ')).sort((a, b) => b.length - a.length)[0];
  return base ? ASC[base] : 0.92;
}
