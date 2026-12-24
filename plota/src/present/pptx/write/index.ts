/**
 * Plota → PowerPoint: any multi-page document (a deck from `buildDeck`, a
 * deck built on an imported template, or a set of diagram pages) as an
 * editable .pptx that opens in PowerPoint, Keynote, Google Slides and
 * LibreOffice. See `slide.ts` for what maps natively.
 *
 *   const { bytes, report } = await exportPptx(file, { template, rasterize });
 *
 * Template round trip: a deck built on an imported PowerPoint template
 * re-uses the template's own masters, layouts and theme (kept at import,
 * `ooxml.ts`): each slide is placed on the layout it was built from, its
 * text goes into that layout's real placeholders, and the layout draws the
 * brand graphics. Without the kept parts the template's theme colours, fonts
 * and slide size are still used.
 */
import type { DiagramFile, DNode, Doc } from '../../../engine/types';
import { THEMES } from '../../themes.ts';
import { PAGE_BORDER, SLIDE_H, SLIDE_W } from '../../workarounds.ts';
import { pageBox } from '../../../io/exportSvg.ts';
import { templateOf, type LoadedTemplate, type SlideTemplate } from '../template.ts';
import type { DeckTheme } from '../../types.ts';
import { PackageBuilder, type Rasterize, type SlideOut } from './package.ts';
import { slideXml, transitionXml, OFFICE_COLORS, type ThemeColors } from './parts.ts';
import { morphNames } from '../../motion/match.ts';
import { buildPlan } from '../../motion/build.ts';
import { readOoxml, type TemplateOoxml } from './ooxml.ts';
import { emptyStats, type Frame, type PlaceholderOut, SlideWriter, type SlideStats } from './slide.ts';
import { parseColor } from './xml.ts';
import { documentFaces } from './fonts.ts';
import { resolveFileAssets } from '../../../io/assetStore.ts';

export type { Rasterize } from './package.ts';
export type { TemplateOoxml } from './ooxml.ts';
export { captureOoxml, readOoxml } from './ooxml.ts';

export interface PptxOptions {
  /** the presentation title (document properties) */
  title?: string;
  /** an imported template (its file, or loaded): its masters, layouts and theme are re-used */
  template?: LoadedTemplate | DiagramFile | Record<string, unknown>;
  /** SVG → PNG, for the raster fallback of SVG pictures that are not plain vectors */
  rasterize?: Rasterize;
  /** DEFLATE the parts (default true) */
  compress?: boolean;
  /** only these pages (ids), in this order */
  pages?: string[];
  /** fixed timestamp (tests) */
  now?: Date;
  /** a PowerPoint template (.potx): same parts, the template content type */
  potx?: boolean;
}

export interface PptxReport {
  slides: number;
  /** what became native, summed over the slides */
  native: Omit<SlideStats, 'dropped'>;
  /** what could not be exported, per slide */
  dropped: string[];
  /** SVG pictures whose PNG fallback is blank (no rasteriser): they show in PowerPoint 2016+, not in older viewers */
  blankFallbacks: number;
  /** 'template' when the template's own masters and layouts were used, 'theme' when only its colours and fonts, else 'plota' */
  masters: 'template' | 'theme' | 'plota';
  notes: number;
  /** the document's own fonts embedded in the file (family and style) */
  fonts: string[];
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function asFile(input: DiagramFile | Doc): DiagramFile {
  if (isObj(input) && Array.isArray((input as DiagramFile).pages)) return input as DiagramFile;
  const d = input as Doc;
  return { id: d.id ?? 'doc', version: 2, title: d.title ?? 'Diagram', pages: [{ id: d.id ?? 'p1', name: d.title ?? 'Page 1', doc: d }] };
}

const hex = (c: string | undefined, d: string): string => parseColor(c)?.hex ?? d;

function deckColors(t: DeckTheme): ThemeColors {
  const a = t.accents;
  return {
    dk1: hex(t.ink, '000000'), lt1: hex(t.bg, 'FFFFFF'), dk2: hex(t.primary, '44546A'), lt2: hex(t.surface, 'E7E6E6'),
    accent1: hex(a.primary, '4472C4'), accent2: hex(a.accent, 'ED7D31'), accent3: hex(a.teal, 'A5A5A5'),
    accent4: hex(a.amber, 'FFC000'), accent5: hex(a.violet, '5B9BD5'), accent6: hex(a.green, '70AD47'),
    hlink: hex(a.blue, '0563C1'), folHlink: hex(a.violet, '954F72'),
  };
}

function templateColors(t: SlideTemplate): ThemeColors {
  const c = (t.colors ?? {}) as Record<string, string>;
  const out = { ...OFFICE_COLORS };
  for (const k of Object.keys(out) as (keyof ThemeColors)[]) if (c[k]) out[k] = hex(c[k], out[k]);
  return out;
}

/** The slide area of a page: its slide frame, else the deck's standard place, else the content. */
function slideArea(doc: Doc, deck: boolean): { x: number; y: number; w: number; h: number } {
  const frame = doc.order?.map((id) => doc.nodes[id]).find((n): n is DNode => !!n && (n.meta as { role?: string } | undefined)?.role === 'slide-frame');
  if (frame) return { x: frame.x, y: frame.y, w: frame.w, h: frame.h };
  if (deck) return { x: PAGE_BORDER, y: PAGE_BORDER, w: SLIDE_W, h: SLIDE_H };
  const b = pageBox(doc, { padding: 24, includeHeader: false, includeFooter: false });
  return { x: b.x, y: b.y, w: Math.max(1, b.w), h: Math.max(1, b.h) };
}

/** What the deck builder recorded for a page built on a template layout. */
function pageLayout(doc: Doc): string | undefined {
  const m = doc.meta as { pptxLayout?: unknown } | undefined;
  return typeof m?.pptxLayout === 'string' ? m.pptxLayout : undefined;
}

const BULLET = /^\s*([•·▪■●○◦►▸➢✓✔–—\-*>»]|\(?[0-9a-zA-Z]{1,3}[.)])\s*$/;

/**
 * Template round trip for one page: which layout part, which nodes the layout
 * draws itself, and which holders are placeholder text.
 */
function onTemplate(doc: Doc, pageId: string, ox: TemplateOoxml): { layout: string; skip: Set<string>; ph: Map<string, PlaceholderOut>; hide: boolean } {
  const skip = new Set<string>();
  const ph = new Map<string, PlaceholderOut>();
  const lp = pageLayout(doc) ?? pageId;
  const fallback = ox.blank ?? Object.values(ox.layouts)[0] ?? '';
  if (ox.layouts[lp]) {
    // the layout draws its own graphics: drop the copies; placeholder text becomes real placeholders
    const isLayoutPage = lp === pageId;
    const groups = new Map<string, DNode[]>();
    for (const id of doc.order) {
      const n = doc.nodes[id];
      if (!n) continue;
      const m = (n.meta ?? {}) as { ph?: string; phIdx?: string; pptx?: string; role?: string };
      if (isLayoutPage || id.startsWith('t_')) { skip.add(id); continue; }
      if (m.ph && (n.text ?? '').trim()) {
        if (BULLET.test(n.text ?? '') && (n.w < 60)) { skip.add(id); continue; }
        const key = `${m.ph}|${m.phIdx ?? ''}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(n);
      }
    }
    for (const [key, nodes] of groups) {
      const [type, idx] = key.split('|');
      const first = nodes[0];
      ph.set(first.id, { type, ...(idx ? { idx } : {}), name: (first.meta as { pptx?: string }).pptx ?? type, nodes: [...nodes].sort((a, b) => a.y - b.y || a.x - b.x) });
    }
    return { layout: ox.layouts[lp], skip, ph, hide: false };
  }
  if (ox.samples[lp]) return { layout: ox.samples[lp], skip, ph, hide: true };
  return { layout: fallback, skip, ph, hide: true };
}

/** The template a document carries, or the one given. */
function findTemplate(file: DiagramFile, given: PptxOptions['template']): { tpl?: SlideTemplate; ooxml?: TemplateOoxml } {
  let lt: LoadedTemplate | undefined;
  if (given) lt = 'template' in given && 'pages' in given && (given as LoadedTemplate).pages instanceof Map ? given as LoadedTemplate : templateOf(given);
  lt ??= templateOf(file);
  const meta = (file.meta ?? {}) as { pptxTemplate?: { ooxml?: unknown; template?: SlideTemplate } };
  const tpl = lt?.template ?? meta.pptxTemplate?.template;
  const ooxml = readOoxml((lt?.template as { ooxml?: unknown } | undefined)?.ooxml) ?? readOoxml(meta.pptxTemplate?.ooxml);
  return { tpl, ooxml };
}

export async function exportPptx(input: DiagramFile | Doc, o: PptxOptions = {}): Promise<{ bytes: Uint8Array; report: PptxReport }> {
  // a file parsed straight from disk keeps its pictures and fonts in the top-level asset store
  if (isObj(input) && 'assets' in input) resolveFileAssets(input as unknown as Record<string, unknown>);
  const file = asFile(input);
  const pres = (file.meta as { presentation?: { theme?: string; width?: number; height?: number } } | undefined)?.presentation;
  const deck = !!pres;
  const { tpl, ooxml } = findTemplate(file, o.template);
  const pkg = new PackageBuilder({ compress: o.compress, rasterize: o.rasterize });
  let pages = file.pages;
  if (o.pages?.length) pages = o.pages.map((id) => file.pages.find((p) => p.id === id)).filter((p): p is DiagramFile['pages'][number] => !!p);
  if (!pages.length) throw new Error('nothing to export: the document has no pages');

  // slide size: the template's, else 16:9 (13.333 × 7.5 in)
  const sldSz: [number, number] = ooxml?.sldSz ?? (tpl?.slide?.emu as [number, number] | undefined) ?? [12192000, 6858000];
  const slides: SlideOut[] = [];
  const total = emptyStats();
  const dropped: string[] = [];
  let notes = 0;
  // transitions: the page's own, else the deck's; a morph names the shapes it shares with the slide before `!!…`
  const deckT = (file.meta as { presentation?: { transition?: unknown } } | undefined)?.presentation?.transition;
  const tOf = (d: Doc) => d.present?.transition ?? (deckT === 'fade' || deckT === 'push' || deckT === 'morph' || deckT === 'none' ? deckT : undefined);
  const morphs = pages.map((p, i) => i > 0 && tOf(p.doc) === 'morph');
  const names = morphs.some(Boolean) ? morphNames(pages.map((p) => p.doc), morphs) : undefined;
  for (const [i, page] of pages.entries()) {
    const doc = page.doc;
    const area = slideArea(doc, deck || !!tpl);
    let frame: Frame;
    if ((deck || tpl) && (tpl || ooxml)) {
      // the converter's mapping, inverted: uniform scale, the template's slide centred in 1280 × 720
      const k = Math.min(area.w / sldSz[0], area.h / sldSz[1]);
      frame = { x: area.x + (area.w - sldSz[0] * k) / 2, y: area.y + (area.h - sldSz[1] * k) / 2, w: sldSz[0] * k, h: sldSz[1] * k, epx: 1 / k, ox: 0, oy: 0 };
    } else {
      const epx = Math.min(sldSz[0] / area.w, sldSz[1] / area.h);
      frame = { ...area, epx, ox: (sldSz[0] - area.w * epx) / 2, oy: (sldSz[1] - area.h * epx) / 2 };
    }
    const t = ooxml ? onTemplate(doc, page.id, ooxml) : undefined;
    const w = new SlideWriter(pkg, { doc, frame });
    w.write({ doc, frame, ...(t ? { skip: t.skip, placeholders: t.ph } : {}), ...(names ? { names: names[i] } : {}) });
    const bg = w.bg ?? (deck ? undefined : (parseColor(doc.theme?.canvasBg) ? doc.theme.canvasBg : undefined));
    // on a real template layout the layout paints the background, unless the page painted its own
    const ownBg = t && !t.hide ? undefined : bg;
    slides.push({
      xml: slideXml(w.shapes(), { ...(ownBg ? { bg: ownBg } : {}), hideMasterShapes: t?.hide ?? false, name: page.name, timing: w.timing(buildPlan(doc)), transition: transitionXml(i > 0 || tOf(doc) !== 'morph' ? tOf(doc) : 'fade', doc.present?.advance) }),
      rels: w.rels, layout: t?.layout ?? 'ppt/slideLayouts/slideLayout1.xml',
      ...(doc.speakerNotes ? { notes: doc.speakerNotes } : {}),
    });
    if (doc.speakerNotes?.trim()) notes++;
    for (const [k, v] of Object.entries(w.stats)) if (k !== 'dropped') (total as unknown as Record<string, number>)[k] += v as number;
    dropped.push(...w.stats.dropped.map((d) => `slide ${i + 1}: ${d}`));
  }
  const deckTheme = pres?.theme ? THEMES[pres.theme] : undefined;
  const theme = tpl
    ? { name: tpl.name, colors: templateColors(tpl), fonts: tpl.fonts }
    : deckTheme ? { name: deckTheme.label, colors: deckColors(deckTheme), fonts: { major: deckTheme.fontHead, minor: deckTheme.fontBody } } : undefined;
  const fonts = documentFaces(pages.map((p) => p.doc));
  const bytes = await pkg.build({ slides, title: o.title ?? file.title ?? 'Presentation', sldSz, template: ooxml, theme, when: o.now, fonts, ...(o.potx ? { potx: true } : {}) });
  const { dropped: _d, ...native } = total;
  return {
    bytes,
    report: { slides: slides.length, native, dropped, blankFallbacks: pkg.blankFallbacks, masters: ooxml ? 'template' : tpl ? 'theme' : 'plota', notes, fonts: fonts.map((f) => `${f.family}${f.bold ? ' bold' : ''}${f.italic ? ' italic' : ''}`) },
  };
}
