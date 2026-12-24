/**
 * Template mode: decks built on the layouts of an imported PowerPoint.
 *
 * An imported template is a Plota document whose pages reproduce the
 * template's layouts (and its sample slides), with a placeholder map in
 * `file.meta.presentationTemplate`. To build a slide, the best layout for the
 * slide's kind is chosen (cover → title layout, section → section header,
 * bullets → title and content, comparison → two contents, image → picture
 * with caption, closing → end slide, …), its page is cloned with every brand
 * graphic, and the spec's text is laid into the placeholders with the
 * placeholder's own styles, shrunk until it fits. A slide kind the template
 * has no layout for is drawn by the engine layout, in the template's theme,
 * on the template's title-only layout (its title, footer and graphics).
 */
import type { DEdge, DiagramFile, DNode, Doc } from '../../engine/types';
import type { DeckTheme, LintIssue, SlideSpec } from '../types.ts';
import { Page, type PageContext } from '../page.ts';
import { Kit } from '../kit.ts';
import { drawSlide, LAYOUTS } from '../layouts.ts';
import { lintPage } from '../lint.ts';
import { PAGE_BORDER as M, SLIDE_H, SLIDE_W } from '../workarounds.ts';
import { type BodyStyle, type ParaStyle, type Para, layoutParagraphs } from './text.ts';
import { Writer } from './draw.ts';
import { resolveFileAssets } from '../../io/assetStore.ts';

export const TEMPLATE_FORMAT = 'plota-slide-template';

export interface TemplatePlaceholder {
  type: string;
  idx?: string;
  name: string;
  /** slide px [x, y, w, h] (unrotated) */
  box: [number, number, number, number];
  rotation?: number;
  /** the placeholder's own drawn shape (a filled box, a picture frame) */
  shapeIds: string[];
  /** its prompt text holders */
  textIds: string[];
  prompt: string;
  isPrompt?: boolean;
  /** a picture a sample slide put in this placeholder: used when a deck gives none */
  sample?: { pageId: string; nodeIds: string[] };
  body: BodyStyle;
  /** levels 1-5, fully resolved */
  levels: ParaStyle[];
}

export type LayoutKind = 'cover' | 'section' | 'agenda' | 'content' | 'two' | 'picture' | 'title-only' | 'statement' | 'closing' | 'blank' | 'other';

export interface TemplateLayout {
  pageId: string;
  name: string;
  master: number;
  type?: string;
  placeholders: TemplatePlaceholder[];
  dark: boolean;
  /** the slide colour behind the text (for the contrast check) */
  bg?: string;
  kind: LayoutKind;
  /** 'slide': a sample slide used as a layout (its free text boxes are the slots) */
  source?: 'slide';
  /** how many brand graphics (pictures, shapes) the page draws besides its placeholders */
  graphics?: number;
  /** a slide-derived layout used as the chrome of an engine slide: the content nodes to leave out */
  chromeDrop?: string[];
}

export interface TemplateSample { pageId: string; name: string; layoutPageId: string }

export interface SlideTemplate {
  format: typeof TEMPLATE_FORMAT;
  version: 1;
  id: string;
  name: string;
  source: 'pptx';
  createdAt: number;
  slide: { width: number; height: number; aspect: string; emu: [number, number] };
  theme: DeckTheme;
  colors: Record<string, string>;
  fonts: { major: string; minor: string };
  layouts: TemplateLayout[];
  samples: TemplateSample[];
  notes: string[];
  /** what the reproduction approximated, page by page, and the fonts it needs */
  fidelity?: TemplateFidelity;
  /** the brand kit the import derived (editable; decks built on the template use it) */
  brand?: import('../brand.ts').BrandKit;
  /** the template's own masters, layouts and theme, re-used by the PowerPoint export */
  ooxml?: import('./write/ooxml.ts').TemplateOoxml;
}

export interface TemplateFidelity {
  pages: number;
  /** pages converted with nothing approximated */
  exactPages: number;
  counts: { shapesAsBox: number; picturesLeftOut: number; framesForGraphics: number; unconverted: number };
  issues: { pageId: string; note: string }[];
  /** font families the pages set text in, most used first */
  fonts: string[];
  /** fonts the file embeds (PowerPoint shows them; Plota falls back unless they are installed) */
  embeddedFonts: string[];
  /** fonts the viewer probably lacks: text falls back to a similar face, line breaks are kept */
  fontsToInstall: string[];
  /** sample slides used as layouts (a template designed on its slides) */
  slideLayouts: number;
}

/** A template ready to build with: its description and its layout pages. */
export interface LoadedTemplate { template: SlideTemplate; pages: Map<string, Doc> }

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The template inside a Plota document, or undefined when it is not a template. */
export function templateOf(file: unknown): LoadedTemplate | undefined {
  if (!isObj(file)) return undefined;
  // a template file read straight from disk (CLI, MCP) may hold its pictures and fonts in the file's asset store
  if ('assets' in file) resolveFileAssets(file);
  const meta = file.meta;
  const t = isObj(meta) ? meta.presentationTemplate : undefined;
  if (!isObj(t) || t.format !== TEMPLATE_FORMAT || !Array.isArray(t.layouts) || !Array.isArray(file.pages)) return undefined;
  const pages = new Map<string, Doc>();
  for (const p of file.pages as { id?: string; doc?: Doc }[]) if (p?.id && p.doc) pages.set(p.id, p.doc);
  return { template: t as unknown as SlideTemplate, pages };
}

export const isTemplateFile = (file: unknown): file is DiagramFile => !!templateOf(file);

// ───────────────────────────────────────────── classification

const area = (p: TemplatePlaceholder): number => p.box[2] * p.box[3];
const isTitle = (p: TemplatePlaceholder): boolean => p.type === 'title' || p.type === 'ctrTitle';
const isMeta = (p: TemplatePlaceholder): boolean => p.type === 'dt' || p.type === 'ftr' || p.type === 'sldNum' || p.type === 'hdr';
const isPic = (p: TemplatePlaceholder): boolean => p.type === 'pic' || p.type === 'clipArt';
const isText = (p: TemplatePlaceholder): boolean => !isTitle(p) && !isMeta(p) && !isPic(p) && !['chart', 'tbl', 'dgm', 'media', 'sldImg'].includes(p.type);
const SLIDE_AREA = SLIDE_W * SLIDE_H;
const sizeOf = (p: TemplatePlaceholder): number => p.levels[0]?.run.size ?? 18;

export function classifyLayout(l: Pick<TemplateLayout, 'name' | 'type' | 'placeholders'>): LayoutKind {
  const n = l.name.toLowerCase();
  const phs = l.placeholders;
  const title = phs.find(isTitle);
  const texts = phs.filter(isText);
  const big = texts.filter((p) => area(p) > SLIDE_AREA * 0.06);
  const pics = phs.filter(isPic);
  if (/agenda|sommaire|\bcontents\b|table of contents|\btoc\b/.test(n)) return 'agenda';
  if (/\bend\b|closing|thank|merci|^fin\b|contact|back ?cover/.test(n) || (/(^|_)end/.test(n))) return 'closing';
  if (l.type === 'title' || phs.some((p) => p.type === 'ctrTitle') || /cover|title slide|couverture|titre\b/.test(n)) return 'cover';
  if (l.type === 'secHead' || /section|chapter|chapitre|divider|header|intercalaire/.test(n)) return 'section';
  if (!phs.length) return 'blank';
  if (title && pics.length) return 'picture';
  if (title && big.length >= 2) return 'two';
  if (title && big.length === 1) return 'content';
  if (!title && texts.length && Math.max(...texts.map(sizeOf)) >= 24) return 'statement';
  if (title) return 'title-only';
  return 'other';
}

const digitsOnly = (p: TemplatePlaceholder): boolean => /^\s*0?\d{1,2}\s*$/.test(p.prompt);
const ROLES = new Set(['shape', 'image', 'graphic', 'line', 'background']);

/** How many brand graphics a page draws besides its placeholders (the slide frame aside). */
export function graphicsOf(doc: Doc): number {
  let n = 0;
  for (const id of doc.order) {
    const m = doc.nodes[id]?.meta as { role?: string; ph?: string } | undefined;
    if (m && !m.ph && ROLES.has(m.role ?? '')) n++;
  }
  const frame = doc.nodes[doc.order[0]];
  const fill = (frame?.style?.fill ?? '#FFFFFF').toUpperCase();
  return n + (fill !== '#FFFFFF' && fill !== 'NONE' ? 1 : 0);
}

const lum = (hex: string | undefined): number => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex ?? '');
  if (!m) return 1;
  const v = parseInt(m[1], 16);
  return (0.2126 * ((v >> 16) & 255) + 0.7152 * ((v >> 8) & 255) + 0.0722 * (v & 255)) / 255;
};

/**
 * A sample slide as a layout. Templates made in Canva, Google Slides or
 * downloaded from the web keep their design on the slides — free text boxes
 * over pictures and shapes — and leave the layouts blank. Such a slide becomes
 * a layout of its own: the biggest text near the top is its title, a box
 * holding only "01" is a number slot, the other boxes are text slots, and the
 * slide is classified (cover, section, agenda, statement, content, closing)
 * from what it holds. Returns undefined for a slide whose text is all in
 * placeholders (its layout already says everything).
 */
export function slideLayout(a: {
  pageId: string; doc: Doc; phs: TemplatePlaceholder[]; free: TemplatePlaceholder[]; bg: string; index: number; total: number; master: number; ptPx: number;
}): TemplateLayout | undefined {
  if (!a.free.length) return undefined;
  const slots: TemplatePlaceholder[] = [
    ...a.phs.filter((p) => !isMeta(p) && !isPic(p) && p.textIds.length && p.prompt.trim()).map((p) => ({ ...p, shapeIds: [] })),
    ...a.free.map((p) => ({ ...p })),
  ];
  if (!slots.length) return undefined;
  const px = (p: TemplatePlaceholder): number => sizeOf(p) * a.ptPx;
  let title = slots.find(isTitle);
  if (!title) {
    const cands = slots.filter((p) => !digitsOnly(p) && p.prompt.replace(/\s/g, '').length >= 3);
    title = cands.sort((p, q) => px(q) * (q.box[1] < SLIDE_H * 0.55 ? 1 : 0.7) - px(p) * (p.box[1] < SLIDE_H * 0.55 ? 1 : 0.7))[0];
    if (title) title.type = 'title';
  }
  if (!title) return undefined;
  const others = slots.filter((p) => p !== title);
  for (const o of others) if (o.type === 'text') o.type = 'body';
  const nums = others.filter(digitsOnly);
  const T = title.prompt.replace(/\s+/g, ' ').trim();
  const tpx = px(title);
  const cy = title.box[1] + title.box[3] / 2;
  const top = title.box[1] < SLIDE_H * 0.25;
  const big = others.filter((p) => !digitsOnly(p)).sort((p, q) => area(q) - area(p))[0];
  let kind: LayoutKind = 'other';
  if (/\b(thank(s| you)|questions\??|merci|danke|gracias|grazie|q ?& ?a|contact us|get in touch|the end)\b/i.test(T)) kind = 'closing';
  else if (nums.length >= 3) kind = 'agenda';
  else if (a.index === 0 && tpx >= 36) kind = 'cover';
  else if (/\b(agenda|contents|overview|sommaire|outline)\b/i.test(T) && others.length >= 2) kind = 'agenda';
  else if (nums.length >= 1 && nums.length <= 2 && slots.length <= 4) kind = 'section';
  else if (tpx >= 34 && slots.length <= 3 && T.length >= 18 && cy > SLIDE_H * 0.25 && cy < SLIDE_H * 0.75) kind = 'statement';
  else if (top && big && area(big) >= SLIDE_AREA * 0.25 && others.length <= 2 && px(big) >= 16) kind = 'content';
  else if (top) kind = 'title-only';
  const layout: TemplateLayout = {
    pageId: a.pageId, name: `Slide ${a.index + 1} · ${T.slice(0, 40)}`, master: a.master, placeholders: slots,
    dark: lum(a.bg) < 0.2, bg: a.bg, kind, source: 'slide', graphics: graphicsOf(a.doc),
  };
  // as the chrome of an engine slide: keep the backdrop, the edge decoration and the title
  if (top) {
    const keep = new Set(title.textIds);
    const drop: string[] = [];
    for (const id of a.doc.order.slice(1)) {
      const n = a.doc.nodes[id];
      if (!n || keep.has(id)) continue;
      const x = n.x - M; const y = n.y - M;
      // edge decoration: touches an edge and stays near it (a table row spanning the slide does not)
      const mx = x + n.w / 2; const my = y + n.h / 2;
      const side = n.w < SLIDE_W * 0.2; const band = n.h < SLIDE_H * 0.2;
      const edge = (x <= 2 && mx < SLIDE_W * 0.25 && side) || (y <= 2 && my < SLIDE_H * 0.25 && band)
        || (x + n.w >= SLIDE_W - 2 && mx > SLIDE_W * 0.75 && side) || (y + n.h >= SLIDE_H - 2 && my > SLIDE_H * 0.75 && band);
      const backdrop = n.w * n.h >= SLIDE_AREA * 0.85;
      const role = (n.meta as { role?: string } | undefined)?.role;
      // edge decoration is small; a photo or panel the size of a column is content
      if (backdrop || (edge && n.w * n.h < SLIDE_AREA * 0.1 && role !== 'text' && role !== 'placeholder')) continue;
      drop.push(id);
    }
    layout.chromeDrop = drop;
  }
  return layout;
}

// ───────────────────────────────────────────── choosing a layout

type Want = LayoutKind[];

const WANTS: Partial<Record<SlideSpec['layout'], Want>> = {
  cover: ['cover'],
  section: ['section'],
  agenda: ['agenda', 'content'],
  bullets: ['content'],
  comparison: ['two'],
  tradeoff: ['two'],
  image: ['picture'],
  statement: ['statement'],
  quote: ['statement'],
  closing: ['closing'],
};

/**
 * Candidates of a kind in the order they should be tried: the master's own
 * layouts first, unless every one of them is plain (no brand graphics) and a
 * designed sample slide of the same kind exists — then the slides first.
 */
function candidates(t: SlideTemplate, kind: LayoutKind): TemplateLayout[] {
  const list = t.layouts.filter((l) => l.kind === kind);
  const real = list.filter((l) => l.source !== 'slide');
  const slides = list.filter((l) => l.source === 'slide');
  const plain = real.every((l) => (l.graphics ?? 1) === 0);
  // a template whose design lives on its slides: its blank master layouts are never used for a
  // kind it has (the engine draws on a designed slide instead)
  const designedSlides = t.layouts.some((l) => l.source === 'slide') && t.layouts.filter((l) => l.source !== 'slide').every((l) => (l.graphics ?? 1) === 0);
  if (designedSlides) return slides;
  return slides.length && (!real.length || plain) ? [...slides, ...real] : [...real, ...slides];
}

function pick(t: SlideTemplate, kinds: Want, s: SlideSpec): TemplateLayout | undefined {
  for (const kind of kinds) {
    let list = candidates(t, kind);
    if (!list.length) continue;
    if (kind === 'cover') {
      const img = (s as { image?: string }).image;
      const withPic = list.find((l) => l.placeholders.some(isPic));
      if (img && withPic) return withPic;
      return list.find((l) => !l.placeholders.some(isPic)) ?? list[0];
    }
    if (kind === 'agenda') {
      // a designed agenda takes as many items as it has numbered slots
      const n = ((s as { items?: unknown[] }).items ?? []).length;
      list = list.filter((l) => l.source !== 'slide' || l.placeholders.filter(digitsOnly).length >= n);
      if (!list.length) continue;
      return list[0];
    }
    if (kind === 'closing') {
      const cl = s as { items?: unknown[]; cta?: string };
      // the brand's end slide carries no text: use it only when nothing would be lost
      const fits = list.find((l) => l.placeholders.some(isText) || l.placeholders.some(isTitle));
      if ((cl.items?.length || cl.cta) && !fits) return undefined;
      return fits ?? list[0];
    }
    if (kind === 'picture') {
      const side = (s as { side?: string }).side;
      if (side) {
        const want = list.find((l) => {
          const pic = l.placeholders.find(isPic);
          const txt = l.placeholders.find(isText);
          return pic && txt && ((side === 'left') === (pic.box[0] < txt.box[0]));
        });
        if (want) return want;
      }
    }
    if (kind === 'content') {
      // the plain title + one body layout, the biggest body first (keeping the source order)
      const rank = new Map(list.map((l, i) => [l, i]));
      const group = (l: TemplateLayout): number => (list[0].source === l.source ? 0 : 1);
      return [...list].sort((a, b) => group(a) - group(b) || extras(a) - extras(b) || bodyArea(b) - bodyArea(a) || rank.get(a)! - rank.get(b)!)[0];
    }
    return list[0];
  }
  return undefined;
}

const extras = (l: TemplateLayout): number => l.placeholders.filter(isText).length;
const bodyArea = (l: TemplateLayout): number => Math.max(0, ...l.placeholders.filter(isText).map(area));

/** The layout the engine draws on when the template has none for a slide kind. */
function chromeLayout(t: SlideTemplate): TemplateLayout | undefined {
  const real = t.layouts.filter((l) => l.source !== 'slide');
  const designed = real.some((l) => (l.graphics ?? 1) > 0);
  const fromReal = real.find((l) => l.kind === 'title-only')
    ?? [...real.filter((l) => l.kind === 'content')].sort((a, b) => extras(a) - extras(b))[0]
    ?? real.find((l) => l.placeholders.some(isTitle));
  if (fromReal && (designed || !t.layouts.some((l) => l.chromeDrop))) return fromReal;
  // a template whose design lives on its slides: the cleanest slide with a title at the top
  // (light, some decoration left once the content is gone, the least content to take away)
  const all = t.layouts.filter((l) => l.source === 'slide' && l.chromeDrop && (l.graphics ?? 0) > l.chromeDrop.length && !['cover', 'section', 'statement', 'closing'].includes(l.kind));
  const slides = all.filter((l) => !l.dark);
  const best = [...(slides.length ? slides : all)].sort((a, b) => a.chromeDrop!.length - b.chromeDrop!.length)[0];
  return best ?? fromReal;
}

/** The plan for one slide: which layout, or the engine on a chrome layout. */
export function chooseLayout(t: SlideTemplate, s: SlideSpec): { layout?: TemplateLayout; chrome?: TemplateLayout } {
  const wants = WANTS[s.layout];
  const direct = wants ? pick(t, wants, s) : undefined;
  if (direct) return { layout: direct };
  return { chrome: chromeLayout(t) };
}

// ───────────────────────────────────────────── cloning and filling

interface Para0 { text: string; level: number; bold?: boolean }

/** Copy a layout page onto a fresh Page (replacing its frame). */
function cloneLayout(pg: Page, doc: Doc, at = 0): Map<string, string> {
  const ids = new Map<string, string>();
  const frameId = pg.order[0];
  const fresh: string[] = [];
  for (const id of doc.order) {
    const n = doc.nodes[id];
    if (!n) continue;
    const nid = `t_${id}`;
    ids.set(id, nid);
    const c = structuredClone(n) as DNode;
    c.id = nid;
    if (c.parent) c.parent = `t_${c.parent}`;
    pg.nodes[nid] = c;
    fresh.push(nid);
  }
  for (const e of Object.values(doc.edges ?? {})) {
    const c = structuredClone(e) as DEdge;
    c.id = `t_${e.id}`;
    if (c.from.node) c.from = { ...c.from, node: `t_${c.from.node}` };
    if (c.to.node) c.to = { ...c.to, node: `t_${c.to.node}` };
    pg.edges[c.id] = c;
  }
  const assets = (doc.meta as { assets?: Record<string, Page['assets'][string]> } | undefined)?.assets;
  if (assets) Object.assign(pg.assets, assets);
  if (at === 0 && frameId && pg.nodes[frameId]?.meta?.role === 'slide-frame') {
    delete pg.nodes[frameId];
    pg.order.splice(0, 1, ...fresh);
  } else {
    pg.order.splice(at, 0, ...fresh);
  }
  return ids;
}

/** Copy some nodes of another page (and the assets they use) onto the end of a Page. */
function cloneNodes(pg: Page, doc: Doc, nodeIds: string[]): void {
  const assets = (doc.meta as { assets?: Record<string, Page['assets'][string]> } | undefined)?.assets ?? {};
  for (const id of nodeIds) {
    const n = doc.nodes[id];
    if (!n) continue;
    const c = structuredClone(n) as DNode;
    c.id = `s_${id}`;
    delete c.parent;
    pg.nodes[c.id] = c;
    pg.order.push(c.id);
    const aid = c.image?.assetId;
    if (aid && assets[aid]) pg.assets[aid] = assets[aid];
  }
}

function removeIds(pg: Page, ids: string[]): void {
  const set = new Set(ids);
  for (const id of ids) delete pg.nodes[id];
  for (let i = pg.order.length - 1; i >= 0; i--) if (set.has(pg.order[i])) pg.order.splice(i, 1);
}

/** Remove the graphics of a numbered group: what sits inside the group's boxes or the card around its number. */
function removeGroup(pg: Page, group: TemplatePlaceholder[]): void {
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const p of group) {
    x0 = Math.min(x0, p.box[0]); y0 = Math.min(y0, p.box[1]); x1 = Math.max(x1, p.box[0] + p.box[2]); y1 = Math.max(y1, p.box[1] + p.box[3]);
  }
  if (!Number.isFinite(x0)) return;
  const num = group[0];
  const cx = num.box[0] + num.box[2] / 2; const cy = num.box[1] + num.box[3] / 2;
  const nodes = pg.order.map((id) => pg.nodes[id]).filter((n) => n && (n.meta as { role?: string } | undefined)?.role !== 'slide-frame');
  const box = (n: DNode): [number, number, number, number] => [n.x - M, n.y - M, n.x - M + n.w, n.y - M + n.h];
  // the card: the smallest graphic around the number
  const card = nodes.filter((n) => {
    const [a, b, c, d] = box(n);
    return a <= cx && c >= cx && b <= cy && d >= cy && n.w * n.h < SLIDE_AREA * 0.3 && !(n.meta as { ph?: string } | undefined)?.ph;
  }).sort((a, b) => a.w * a.h - b.w * b.h)[0];
  if (card) { const [a, b, c, d] = box(card); x0 = Math.min(x0, a); y0 = Math.min(y0, b); x1 = Math.max(x1, c); y1 = Math.max(y1, d); }
  const pad = 8;
  const drop = nodes.filter((n) => {
    const [a, b, c, d] = box(n);
    return a >= x0 - pad && b >= y0 - pad && c <= x1 + pad && d <= y1 + pad;
  }).map((n) => n.id);
  removeIds(pg, drop);
}

/** Lay paragraphs into a placeholder, shrinking until they fit. Returns false when nothing was drawn. */
function fillText(pg: Page, ph: TemplatePlaceholder, paras: Para0[], k: number, ctx: PageContext, on?: string, minScale = 0.45): boolean {
  const items = paras.filter((p) => p.text.trim());
  if (!items.length) return false;
  const build = (): Para[] => items.map((p) => {
    const st = ph.levels[Math.min(ph.levels.length, Math.max(1, p.level)) - 1] ?? ph.levels[0];
    const run = { ...st.run, ...(p.bold ? { bold: true } : {}) };
    return { level: p.level, style: st, runs: [{ text: p.text, style: run }], endSize: run.size };
  });
  const [x, y, w, h] = ph.box;
  const box = { x, y, w, h };
  // the box may grow downwards when the template lets the shape grow, else the text shrinks
  const body: BodyStyle = { ...ph.body, autofit: ph.body.autofit === 'norm' ? 'none' : ph.body.autofit, fontScale: 1, lnSpcReduction: 0 };
  let scale = ph.body.autofit === 'norm' ? Math.min(1, ph.body.fontScale || 1) : 1;
  let out = layoutParagraphs(build(), body, box, { k, scale });
  const room = Math.max(8, out.inner.h);
  while (out.need > room + 0.5 && scale > minScale) {
    scale = Math.max(minScale, scale - 0.04);
    out = layoutParagraphs(build(), body, box, { k, scale });
  }
  if (out.need > room + 0.5 && ph.body.autofit === 'shape') {
    /* a growing shape: PowerPoint would make it taller */
  } else if (out.need > room + 0.5) {
    ctx.issues.push({ page: ctx.pageNo, code: 'OVERFLOW', severity: 'error', message: `text does not fit the "${ph.name}" placeholder`, text: items[0].text.slice(0, 60) });
  }
  const w2 = new Writer(pg);
  for (const hd of out.holders) {
    // keep the lint's view of each holder honest: it is measured at its own size
    w2.holder(hd, { name: ph.name, ph: ph.type, ...(ph.idx !== undefined ? { phIdx: ph.idx } : {}) }, {
      ...(ph.rotation ? { rotation: ph.rotation, pivot: [x + w / 2, y + h / 2] as [number, number] } : {}),
      ...(on ? { on } : {}), ...(isMeta(ph) ? { lint: false } : {}),
    });
  }
  return true;
}

function fillPicture(pg: Page, ph: TemplatePlaceholder, ref: string, ctx: PageContext): boolean {
  const [x, y, w, h] = ph.box;
  const id = pg.image(ref, x, y, w, h, 'cover');
  if (!id) return false;
  const n = pg.nodes[id];
  n.meta = { ...(n.meta ?? {}), ph: ph.type, ...(ph.idx !== undefined ? { phIdx: ph.idx } : {}) };
  void ctx;
  return true;
}

const byY = (a: TemplatePlaceholder, b: TemplatePlaceholder): number => a.box[1] - b.box[1] || a.box[0] - b.box[0];
const byX = (a: TemplatePlaceholder, b: TemplatePlaceholder): number => a.box[0] - b.box[0] || a.box[1] - b.box[1];
const lines = (s: string | undefined, level = 1): Para0[] => (s ? s.split('\n').map((text) => ({ text, level })) : []);
const pad2 = (n: unknown): string => String(Math.trunc(Number(n) || 0)).padStart(2, '0');

type S = Record<string, unknown> & SlideSpec;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v : typeof v === 'number' ? String(v) : undefined);

/** Which text goes where, for a slide on a chosen layout. */
function assign(l: TemplateLayout, s: S, footer: string | undefined, pageNo: number, slideNumbers = true): { text: Map<TemplatePlaceholder, Para0[]>; pics: Map<TemplatePlaceholder, string>; lost: string[]; unused: TemplatePlaceholder[][] } {
  const text = new Map<TemplatePlaceholder, Para0[]>();
  /** numbered groups (agenda entries) the deck leaves empty: their boxes and graphics go */
  const unused: TemplatePlaceholder[][] = [];
  const pics = new Map<TemplatePlaceholder, string>();
  const lost: string[] = [];
  const phs = l.placeholders;
  const free = phs.filter(isText).sort(byY);
  const take = (pred?: (p: TemplatePlaceholder) => boolean): TemplatePlaceholder | undefined => {
    const i = pred ? free.findIndex(pred) : 0;
    if (i < 0 || !free.length) return undefined;
    return free.splice(i, 1)[0];
  };
  const biggestFont = (): TemplatePlaceholder | undefined => {
    if (!free.length) return undefined;
    const best = [...free].sort((a, b) => sizeOf(b) - sizeOf(a) || area(b) - area(a))[0];
    return take((p) => p === best);
  };
  const largest = (): TemplatePlaceholder | undefined => {
    if (!free.length) return undefined;
    const best = [...free].sort((a, b) => area(b) - area(a))[0];
    return take((p) => p === best);
  };
  const put = (ph: TemplatePlaceholder | undefined, paras: Para0[], what: string): void => {
    if (!paras.some((p) => p.text.trim())) return;
    if (!ph) { lost.push(what); return; }
    text.set(ph, [...(text.get(ph) ?? []), ...paras]);
  };
  const title = phs.find(isTitle);
  const t = str(s.title);
  const dt = phs.find((p) => p.type === 'dt');
  let dtUsed = false;

  switch (s.layout) {
    case 'cover': {
      const tph = title ?? biggestFont();
      put(tph, lines(t), 'title');
      const sub = phs.find((p) => p.type === 'subTitle');
      if (sub) free.splice(free.indexOf(sub), 1);
      const subtitle = str(s.subtitle);
      const byline = str(s.byline);
      const kicker = str(s.kicker);
      // the box just under the title takes the subtitle, the next one the byline, one above it the kicker
      const below = (): TemplatePlaceholder | undefined => {
        if (!tph) return take();
        const yb = tph.box[1] + tph.box[3] / 2;
        const list = free.filter((p) => p.box[1] + p.box[3] / 2 > yb).sort(byY);
        return list.length ? take((p) => p === list[0]) : undefined;
      };
      const above = (): TemplatePlaceholder | undefined => {
        if (!tph) return take();
        const list = free.filter((p) => p.box[1] + p.box[3] / 2 < tph.box[1]).sort((a, b) => b.box[1] - a.box[1]);
        return list.length ? take((p) => p === list[0]) : undefined;
      };
      const subPh = sub ?? below() ?? take() ?? (dt && !dtUsed ? (dtUsed = true, dt) : undefined);
      put(subPh, lines(subtitle), 'subtitle');
      const byPh = below() ?? take() ?? (dt && !dtUsed ? (dtUsed = true, dt) : undefined);
      put(byPh, lines(byline), 'byline');
      if (kicker) put(above() ?? take(), lines(kicker), 'kicker');
      const img = str(s.image);
      const pic = phs.find(isPic);
      if (img && pic) pics.set(pic, img);
      break;
    }
    case 'section': {
      const tph = title ?? biggestFont();
      put(tph, lines(t), 'title');
      // a slot holding only "01" takes the chapter number; otherwise the label goes in the next box
      const numPh = free.find(digitsOnly);
      if (numPh && s.number !== undefined) {
        free.splice(free.indexOf(numPh), 1);
        put(numPh, [{ text: pad2(s.number), level: 1 }], 'number');
      }
      const label = str(s.kicker) ?? (s.number !== undefined && !numPh ? `Chapter ${s.number}` : undefined);
      const other = label ? take() : undefined;
      put(other, lines(label), 'number');
      const rest = [...lines(str(s.subtitle)), ...((s.points as string[] | undefined) ?? []).map((text) => ({ text, level: 2 }))];
      if (rest.length) put(take(), rest, 'subtitle');
      break;
    }
    case 'statement': case 'quote': {
      const main = s.layout === 'quote' ? str(s.quote) : str(s.statement);
      const support = s.layout === 'quote' ? [str(s.author), str(s.role)].filter(Boolean).join(' · ') : str(s.support);
      // the top text box is the headline, the next one the support line
      put(title ?? take(), lines(main), s.layout);
      put(take(), lines(support || (title ? undefined : str(s.title))), 'support');
      break;
    }
    case 'agenda': {
      if (title) put(title, lines(t ?? 'Agenda'), 'title');
      const items = ((s.items as string[]) ?? []).map((x) => String(x));
      const nums = free.filter(digitsOnly).sort((a, b) => Number(a.prompt) - Number(b.prompt) || byY(a, b));
      const rest = free.filter((p) => !nums.includes(p));
      if (nums.length >= items.length && nums.length && rest.length) {
        // each number owns the text boxes nearer to it than to any other number: its title, then its line
        const centre = (p: TemplatePlaceholder): [number, number] => [p.box[0] + p.box[2] / 2, p.box[1] + p.box[3] / 2];
        const dist = (a: TemplatePlaceholder, b: TemplatePlaceholder): number => { const [ax, ay] = centre(a); const [bx, by] = centre(b); return Math.hypot(ax - bx, (ay - by) * 1.5); };
        const groups = new Map<TemplatePlaceholder, TemplatePlaceholder[]>(nums.map((n) => [n, []]));
        for (const r of rest) {
          const n = [...nums].sort((a, b) => dist(a, r) - dist(b, r))[0];
          groups.get(n)!.push(r);
        }
        nums.forEach((n, i) => {
          const own = groups.get(n)!.sort((a, b) => dist(a, n) - dist(b, n));
          if (i >= items.length) { unused.push([n, ...own]); return; }
          const [head, desc] = items[i].split('|').map((x) => x.trim());
          if (own[0]) put(own[0], [{ text: head, level: 1 }], 'item');
          if (desc && own[1]) put(own[1], [{ text: desc, level: 1 }], 'item');
          else if (desc && own[0]) text.get(own[0])![0].text = `${head} — ${desc}`;
          put(n, [{ text: pad2(i + 1), level: 1 }], 'number');
        });
        for (const p of [...nums, ...rest]) { const i = free.indexOf(p); if (i >= 0) free.splice(i, 1); }
      } else {
        put(largest(), items.map((it) => ({ text: it.split('|')[0].trim(), level: 1 })), 'items');
      }
      break;
    }
    case 'bullets': {
      put(title, lines(t), 'title');
      const body = largest();
      put(body, ((s.points as string[]) ?? []).map((text) => ({ text, level: text.startsWith('  ') || text.startsWith('- ') ? 2 : 1 })).map((p) => ({ ...p, text: p.text.replace(/^\s*-?\s*/, '') })), 'points');
      const sub = str(s.subtitle);
      if (sub) put(take(), lines(sub), 'subtitle');
      const cal = s.callout as { title?: string; body?: string } | undefined;
      const extra = [...(cal ? [...lines(cal.title, 1), ...lines(cal.body, 2)] : []), ...lines(str(s.takeaway))];
      if (extra.length) put(take(), extra, 'callout');
      break;
    }
    case 'comparison': case 'tradeoff': {
      put(title, lines(t), 'title');
      const two = [largest(), largest()].filter((p): p is TemplatePlaceholder => !!p).sort(byX);
      if (s.layout === 'comparison') {
        const L = s.left as { label?: string; title: string; items: string[] };
        const R = s.right as { label?: string; title: string; items: string[] };
        const side = (x: typeof L): Para0[] => [{ text: x.label ? `${x.label} — ${x.title}` : x.title, level: 1 }, ...(x.items ?? []).map((text) => ({ text, level: 2 }))];
        put(two[0], side(L), 'left');
        put(two[1], side(R), 'right');
      } else {
        put(two[0], [{ text: 'Pros', level: 1 }, ...((s.pros as string[]) ?? []).map((text) => ({ text, level: 2 }))], 'pros');
        put(two[1], [{ text: 'Cons', level: 1 }, ...((s.cons as string[]) ?? []).map((text) => ({ text, level: 2 }))], 'cons');
      }
      const extra = [...lines(str(s.verdict)), ...lines(str(s.takeaway))];
      if (extra.length) put(take(), extra, 'verdict');
      break;
    }
    case 'image': {
      put(title, lines(t), 'title');
      const pic = phs.find(isPic);
      const img = str(s.image);
      if (pic && img) pics.set(pic, img);
      const paras = [...lines(str(s.caption), 1), ...lines(str(s.body), 2), ...((s.points as string[] | undefined) ?? []).map((text) => ({ text, level: 2 }))];
      put(largest(), paras, 'caption');
      const sub = str(s.subtitle) ?? str(s.takeaway);
      if (sub) put(take(), lines(sub), 'subtitle');
      break;
    }
    case 'closing': {
      put(title ?? biggestFont(), lines(t), 'title');
      const items = ((s.items as { title: string; body?: string }[]) ?? []).flatMap((it) => [{ text: it.title, level: 1 }, ...lines(it.body, 2)]);
      put(largest(), [...lines(str(s.cta)), ...items], 'items');
      put(take(), lines(str(s.byline)), 'byline');
      break;
    }
    default: break;
  }
  const ftr = phs.find((p) => p.type === 'ftr');
  if (ftr && footer) text.set(ftr, [{ text: footer, level: 1 }]);
  const num = phs.find((p) => p.type === 'sldNum');
  if (num && slideNumbers) text.set(num, [{ text: String(pageNo), level: 1 }]);
  return { text, pics, lost, unused };
}

/** One slide on a template layout. */
function slideOnLayout(lt: LoadedTemplate, l: TemplateLayout, s: SlideSpec, ctx: PageContext, name: string): Page {
  const doc = lt.pages.get(l.pageId);
  const pg = new Page(ctx, name, false);
  if (!doc) throw new Error(`template page ${l.pageId} is missing`);
  const ids = cloneLayout(pg, doc);
  const emuK = Math.min(SLIDE_W / lt.template.slide.emu[0], SLIDE_H / lt.template.slide.emu[1]);
  const { text, pics, lost, unused } = assign(l, s as S, ctx.footer, ctx.pageNo, ctx.theme.brand?.chrome.slideNumbers !== false);
  // where each picture placeholder sits in the stacking order (the node before it)
  const before = new Map<TemplatePlaceholder, string | undefined>();
  for (const ph of l.placeholders.filter(isPic)) {
    const first = ph.shapeIds.map((id) => ids.get(id)).find((id): id is string => !!id && pg.order.includes(id));
    const at = first ? pg.order.indexOf(first) : -1;
    before.set(ph, at > 0 ? pg.order[at - 1] : undefined);
  }
  // drop every prompt and every placeholder that stays empty
  for (const ph of l.placeholders) {
    const filled = text.has(ph) || pics.has(ph);
    const drop = [...ph.textIds, ...(filled && !isPic(ph) ? [] : ph.shapeIds)].map((id) => ids.get(id)).filter((x): x is string => !!x);
    removeIds(pg, drop);
  }
  const restack = (ph: TemplatePlaceholder, added: string[]): void => {
    if (!added.length) return;
    const prev = before.get(ph);
    for (const id of added) pg.order.splice(pg.order.indexOf(id), 1);
    const at = prev && pg.order.includes(prev) ? pg.order.indexOf(prev) + 1 : 1;
    pg.order.splice(at, 0, ...added);
  };
  // an agenda entry the deck does not use goes with its card, rule or frame
  for (const group of unused) removeGroup(pg, group);
  for (const [ph, ref] of pics) {
    const n0 = pg.order.length;
    fillPicture(pg, ph, ref, ctx);
    restack(ph, pg.order.slice(n0));
  }
  // an empty picture placeholder keeps the picture a sample slide gave it
  for (const ph of l.placeholders.filter(isPic)) {
    if (pics.has(ph) || !ph.sample) continue;
    const doc = lt.pages.get(ph.sample.pageId);
    if (!doc) continue;
    const n0 = pg.order.length;
    cloneNodes(pg, doc, ph.sample.nodeIds);
    restack(ph, pg.order.slice(n0));
  }
  for (const [ph, paras] of text) fillText(pg, ph, paras, emuK, ctx, l.bg);
  for (const what of lost) {
    ctx.issues.push({ page: ctx.pageNo, code: 'SPEC', severity: 'warning', message: `layout "${l.name}" has no place for the ${what}` });
  }
  return pg;
}

/** The engine's Kit with the template's title layout as the slide chrome. */
class TemplateKit extends Kit {
  private readonly lt: LoadedTemplate;
  private readonly layout: TemplateLayout;
  done = false;
  contentFrom = 0;
  private textFrom = 0;
  private chromeTextFrom = 0;
  /** lint records of the takeaway bar (pinned to the content area's foot with its nodes) */
  private readonly barTexts = new Set<number>();

  constructor(p: Page, lt: LoadedTemplate, layout: TemplateLayout, name: string) {
    super(p);
    this.lt = lt;
    this.layout = layout;
    void name;
  }

  override chrome(kicker?: string, title?: string, subtitle?: string, badge?: string, badgeColor = 'accent'): void {
    if (this.done) return;
    this.done = true;
    const { p, lt, layout } = this;
    const doc = lt.pages.get(layout.pageId);
    if (!doc) { super.chrome(kicker, title, subtitle, badge, badgeColor); return; }
    const at = p.order.findIndex((id) => p.nodes[id]?.meta?.role === 'slide-frame');
    this.chromeTextFrom = p.texts.length;
    const ids = cloneLayout(p, doc, at === 0 ? 0 : Math.max(0, at + 1));
    if (at > 0) removeIds(p, [p.order[at]]);
    // a designed slide lends its backdrop and edge decoration, not its content
    if (layout.chromeDrop?.length) removeIds(p, layout.chromeDrop.map((id) => ids.get(id)).filter((x): x is string => !!x));
    const emuK = Math.min(SLIDE_W / lt.template.slide.emu[0], SLIDE_H / lt.template.slide.emu[1]);
    const phs = layout.placeholders;
    const tph = phs.find(isTitle);
    const others = phs.filter(isText).sort((a, b) => area(a) - area(b));
    const subPh = others.find((ph) => tph && ph.box[1] >= tph.box[1] - 4 && ph.box[1] < tph.box[1] + tph.box[3] + 60 && area(ph) < SLIDE_AREA * 0.06);
    const fill = new Map<TemplatePlaceholder, Para0[]>();
    // one paragraph: the title wraps in its wide box instead of shrinking to fit forced breaks
    if (tph && title) fill.set(tph, lines(title.replace(/\s*\n\s*/g, ' ')));
    if (subPh && (subtitle || kicker)) fill.set(subPh, lines(subtitle ?? kicker));
    const ftr = phs.find((x) => x.type === 'ftr');
    if (ftr && p.ctx.footer) fill.set(ftr, lines(p.ctx.footer));
    const num = phs.find((x) => x.type === 'sldNum');
    if (num && this.t.brand?.chrome.slideNumbers !== false) fill.set(num, [{ text: String(p.ctx.pageNo), level: 1 }]);
    for (const ph of phs) {
      const drop = [...ph.textIds, ...(fill.has(ph) && !isPic(ph) ? [] : ph.shapeIds)].map((id) => ids.get(id)).filter((x): x is string => !!x);
      removeIds(p, drop);
    }
    for (const [ph, paras] of fill) fillText(p, ph, paras, emuK, p.ctx);
    if (subtitle && !subPh && tph) {
      // under the title as set (a long title may take more lines than its box) and under the
      // rule or mark the layout draws beneath it
      let y = Math.max(tph.box[1] + tph.box[3], this.headBottom(tph)) + 4;
      for (const id of p.order) {
        const n = p.nodes[id];
        if (!n || n.text || n.meta?.role === 'slide-frame' || n.h > 16 || n.w > SLIDE_W * 0.6) continue;
        const ny = n.y - M;
        if (ny + n.h > y - 4 && ny < y + 18 && n.x - M < tph.box[0] + tph.box[2] * 0.6) y = Math.max(y, ny + n.h + 6);
      }
      p.text(tph.box[0] + 7, y, tph.box[2] - 14, 22, subtitle, { size: 14, color: this.t.mute, leading: 1.3, fit: 11 });
    }
    if (badge) this.pill(SLIDE_W - 64 - 140, 38, badge, badgeColor);
    this.contentFrom = p.order.length;
    this.textFrom = p.texts.length;
  }

  /** The lowest point of the slide title as set (its text may run past its placeholder). */
  private headBottom(tph?: TemplatePlaceholder): number {
    let b = 0;
    for (const tx of this.p.texts.slice(this.chromeTextFrom)) {
      if (tph && (tx.y > tph.box[1] + tph.box[3] || tx.y + 2 < tph.box[1])) continue;
      if (tx.y < SLIDE_H * 0.4) b = Math.max(b, tx.y + Math.min(tx.h, tx.need));
    }
    return b;
  }

  /** The takeaway bar, its lint records noted so `fitContent` can pin them with the bar. */
  override takeaway(s: string, color = 'primary', y = 616, icon = 'bolt'): void {
    const t0 = this.p.texts.length;
    super.takeaway(s, color, y, icon);
    for (let i = t0; i < this.p.texts.length; i++) this.barTexts.add(i);
  }

  /** The layout's content area: under the title (and subtitle), above the footer, across the body. */
  contentArea(): { x: number; y: number; w: number; h: number } {
    const { p, layout } = this;
    const tph = layout.placeholders.find(isTitle);
    const body = layout.placeholders.filter(isText).sort((a, b) => area(b) - area(a))[0];
    const foot = layout.placeholders.filter((x) => isMeta(x)).map((x) => x.box[1]);
    let top = Math.max(tph ? tph.box[1] + tph.box[3] + 8 : 110, 110);
    // everything the chrome set near the top (a title that wrapped, the subtitle) stays above
    for (const tx of p.texts.slice(this.chromeTextFrom, this.textFrom)) {
      if (tx.y < SLIDE_H * 0.4) top = Math.max(top, tx.y + Math.min(tx.h, tx.need) + 14);
    }
    const bottom = Math.min(SLIDE_H - 30, ...(foot.length ? foot.map((y) => y - 6) : [SLIDE_H - 50]));
    // down the slide the content takes the free band between the title and the footer, which
    // may be taller than the layout's own text box
    return body ? { x: body.box[0], y: top, w: body.box[2], h: Math.max(Math.min(bottom, body.box[1] + body.box[3]), bottom) - top }
      : { x: 40, y: top, w: SLIDE_W - 80, h: bottom - top };
  }

  /**
   * The largest rectangle of the content area that no decorative graphic of
   * the template (a corner shape, stripes, a photo the chrome keeps) covers,
   * or undefined when nothing decorative reaches into the area. Panels that
   * span most of the area are a ground the content sits on, not an obstacle.
   */
  obstacles(a: { x: number; y: number; w: number; h: number }): [number, number, number, number][] {
    const { p } = this;
    const m = 14;
    const obs: [number, number, number, number][] = [];
    for (const id of p.order.slice(0, this.contentFrom)) {
      const n = p.nodes[id];
      if (!n || n.text || n.kind === 'junction') continue;
      const role = (n.meta as { role?: string } | undefined)?.role;
      if (role === 'slide-frame' || role === 'slide-scrim' || role === 'text' || role === 'placeholder') continue;
      if (n.style?.fill === 'none' && (n.style?.stroke === 'none' || !n.style?.stroke) && n.kind !== 'image') continue;
      const x = n.x - M; const y = n.y - M;
      if (n.w * n.h >= a.w * a.h * 0.5 || n.w * n.h >= SLIDE_AREA * 0.5) continue;
      const box: [number, number, number, number] = [x - m, y - m, x + n.w + m, y + n.h + m];
      if (box[2] <= a.x || box[0] >= a.x + a.w || box[3] <= a.y || box[1] >= a.y + a.h) continue;
      obs.push(box);
    }
    return obs;
  }

  /** The largest free rectangle of `a` that none of `obs` covers (wide ones preferred), or undefined. */
  freeRect(a: { x: number; y: number; w: number; h: number }, obs = this.obstacles(a)): { x: number; y: number; w: number; h: number } | undefined {
    if (!obs.length) return undefined;
    const xs = [...new Set([a.x, a.x + a.w, ...obs.flatMap((o) => [o[0], o[2]])].map((v) => Math.min(a.x + a.w, Math.max(a.x, v))))].sort((u, v) => u - v);
    const ys = [...new Set([a.y, a.y + a.h, ...obs.flatMap((o) => [o[1], o[3]])].map((v) => Math.min(a.y + a.h, Math.max(a.y, v))))].sort((u, v) => u - v);
    let best: { x: number; y: number; w: number; h: number } | undefined;
    let score = 0;
    for (let i = 0; i < xs.length; i++) for (let j = i + 1; j < xs.length; j++) {
      const x0 = xs[i]; const x1 = xs[j];
      for (let u = 0; u < ys.length; u++) for (let v = u + 1; v < ys.length; v++) {
        const y0 = ys[u]; const y1 = ys[v];
        // wide rectangles win: slides read across, and the content is laid out for 16:9
        const sc = (x1 - x0) * (y1 - y0) * Math.min(1, (x1 - x0) / (1.6 * (y1 - y0)));
        if (sc <= score) continue;
        if (obs.some((o) => o[0] < x1 && o[2] > x0 && o[1] < y1 && o[3] > y0)) continue;
        score = sc; best = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      }
    }
    return best && best.h >= 100 && best.w >= 300 && best.w * best.h >= a.w * a.h * 0.4 ? best : undefined;
  }

  /**
   * Fit what the engine drew after the chrome into the layout's content area:
   * shrunk when it does not fit, centred across the slide and down the area,
   * with the takeaway bar (if any) at the foot of the area. Returns the scale.
   */
  fitContent(): number {
    const { p } = this;
    const ids = p.order.slice(this.contentFrom).filter((id) => p.nodes[id]);
    if (!ids.length) return 1;
    const full = this.contentArea();
    if (full.h < 100) return 1;
    const bar = new Set(this.takeawayIds);
    const box = (list: string[]): [number, number, number, number] => {
      let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
      for (const id of list) {
        const n = p.nodes[id];
        x0 = Math.min(x0, n.x - M); y0 = Math.min(y0, n.y - M); x1 = Math.max(x1, n.x - M + n.w); y1 = Math.max(y1, n.y - M + n.h);
      }
      return [x0, y0, x1, y1];
    };
    const main = ids.filter((id) => !bar.has(id));
    const tk = ids.filter((id) => bar.has(id));
    const all = box(ids);
    const [, my0, , my1] = main.length ? box(main) : all;
    const [, ty0, , ty1] = tk.length ? box(tk) : [0, 0, 0, 0];
    const barH = tk.length ? ty1 - ty0 : 0;
    const plan = (area0: { x: number; y: number; w: number; h: number }, free?: { w: number; x: number }) => {
      const left = Math.min(area0.x, 64);
      const fit = (gap: number): number => Math.min(1, (area0.h - (tk.length ? barH + gap : 0)) / Math.max(1, my1 - my0), (free ? free.w : SLIDE_W - 2 * left) / Math.max(1, all[2] - all[0]));
      // the bar keeps 18 px from the content, or 8 px when that saves shrinking it
      const gap = fit(18) < 1 ? 8 : 18;
      const bandH = area0.h - (tk.length ? barH + gap : 0);
      const kx = fit(gap);
      const dx = free ? free.x + (free.w - (all[2] - all[0]) * kx) / 2 - all[0] * kx : (SLIDE_W - (all[2] - all[0]) * kx) / 2 - all[0] * kx;
      // the content a little above the middle of what is left over
      const dyMain = area0.y + Math.max(0, bandH - (my1 - my0) * kx) * 0.4 - my0 * kx;
      const dyBar = area0.y + area0.h - barH * kx - ty0 * kx;
      return { kx, dx, dyMain, dyBar };
    };
    let pl = plan(full);
    // clear of the template's decoration: when the content would sit on a corner graphic, it moves
    // into the largest free rectangle of the area instead
    const obs = this.obstacles(full);
    if (obs.length) {
      const hit = (q: typeof pl): boolean => {
        const r0 = [all[0] * q.kx + q.dx, Math.min(my0 * q.kx + q.dyMain, tk.length ? ty0 * q.kx + q.dyBar : Infinity), all[2] * q.kx + q.dx, Math.max(my1 * q.kx + q.dyMain, tk.length ? ty1 * q.kx + q.dyBar : -Infinity)];
        return obs.some((o) => o[0] + 10 < r0[2] && o[2] - 10 > r0[0] && o[1] + 10 < r0[3] && o[3] - 10 > r0[1]);
      };
      if (hit(pl)) {
        const free = this.freeRect(full, obs);
        if (free) pl = plan(free, free);
      }
    }
    const { kx, dx, dyMain, dyBar } = pl;
    const r = (v: number): number => Math.round(v * 10) / 10;
    const set = new Set(main);
    for (const id of ids) {
      const n = p.nodes[id];
      const dy = bar.has(id) ? dyBar : dyMain;
      n.x = r((n.x - M) * kx + dx + M);
      n.y = r((n.y - M) * kx + dy + M);
      n.w = r(n.w * kx);
      n.h = r(n.h * kx);
      if (kx < 1 && n.style?.fontSize) n.style = { ...n.style, fontSize: r(n.style.fontSize * kx) };
      // a chart's labels shrink with it, like every other text on the slide
      if (n.chart && kx < 1) n.chart = { ...n.chart, fontScale: Math.round((n.chart.fontScale ?? 1) * kx * 100) / 100 };
    }
    for (const e of Object.values(p.edges)) {
      if (!set.has(e.from.node ?? '') && !set.has(e.to.node ?? '')) continue;
      if (e.waypoints) e.waypoints = e.waypoints.map((w) => ({ ...w, x: r((w.x - M) * kx + dx + M), y: r((w.y - M) * kx + dyMain + M) }));
    }
    p.texts.forEach((t, i) => {
      if (i < this.textFrom) return;
      const dy = this.barTexts.has(i) ? dyBar : dyMain;
      t.x = t.x * kx + dx; t.y = t.y * kx + dy; t.w *= kx; t.h *= kx; t.need *= kx; t.size *= kx;
    });
    return kx;
  }
}

/** Font size of the template's body text in slide pixels: the layout's body, else its content layouts'. */
function bodyPx(lt: LoadedTemplate, layout: TemplateLayout): number {
  const emuK = Math.min(SLIDE_W / lt.template.slide.emu[0], SLIDE_H / lt.template.slide.emu[1]);
  const big = (ph: TemplatePlaceholder): boolean => isText(ph) && area(ph) > SLIDE_AREA * 0.12 && !!ph.levels[0];
  const own = layout.placeholders.filter(big).sort((a, b) => area(b) - area(a))[0];
  let pt = own ? sizeOf(own) : undefined;
  if (pt === undefined) {
    const sizes = lt.template.layouts.filter((l) => l.kind === 'content' || l.kind === 'two')
      .flatMap((l) => l.placeholders.filter(big).map(sizeOf)).sort((a, b) => a - b);
    pt = sizes.length ? sizes[Math.floor(sizes.length / 2)] : 18;
  }
  return pt * 12700 * emuK;
}

/**
 * The type scale engine content gets on a template: its labels (14 px on the
 * engine's own themes) set at about 0.8 × the template's body size, between
 * 1 (never smaller than the engine) and 1.5.
 */
export function templateTypeScale(lt: LoadedTemplate, layout: TemplateLayout): number {
  return Math.max(1, Math.min(1.5, Math.round((bodyPx(lt, layout) * 0.8 / 14) * 10) / 10));
}

/**
 * Build one slide in template mode. Returns the page (lint it as usual) and
 * which template layout it used.
 */
export function buildTemplateSlide(lt: LoadedTemplate, s: SlideSpec, ctx: PageContext, name: string): { page: Page; used: string } {
  const plan = chooseLayout(lt.template, s);
  const items = (s as { items?: unknown[] }).items;
  // a brand end slide with one short line of body text has no room for next steps: they go on cards
  const roomy = (l: TemplateLayout): boolean => l.placeholders.filter((ph) => isText(ph) && !isTitle(ph) && !isMeta(ph)).some((ph) => area(ph) >= SLIDE_AREA * 0.12);
  if (plan.layout && !(s.layout === 'closing' && items?.length && !roomy(plan.layout))) return { page: slideOnLayout(lt, plan.layout, s, ctx, name), used: plan.layout.name };
  if (s.layout === 'closing') {
    // the brand's end slide has no room for the ask: next steps as cards on the brand's own
    // content page, a bare thank-you as a statement
    const cl = s as SlideSpec & { items?: { title: string; body?: string }[]; cta?: string; byline?: string };
    const alt = (cl.items?.length
      ? { ...cl, layout: 'cards', items: cl.items.map((it) => ({ title: it.title, ...(it.body ? { body: it.body } : {}) })), subtitle: cl.cta ?? cl.subtitle }
      : { ...cl, layout: 'statement', statement: cl.title ?? 'Thank you', support: cl.cta ?? cl.byline }) as unknown as SlideSpec;
    return buildTemplateSlide(lt, alt, ctx, name);
  }
  const dark = s.dark ?? LAYOUTS[s.layout][1];
  const pg = new Page(ctx, name, dark);
  if (!plan.chrome) {
    drawSlide(new Kit(pg), s);
    return { page: pg, used: 'engine' };
  }
  const chrome = plan.chrome;
  const draw = (ts: number): { pg: Page; kit: TemplateKit; kx: number; issues: LintIssue[] } => {
    const n0 = ctx.issues.length;
    const page = ts === 1 ? pg : new Page(ctx, name, dark);
    const kit = new TemplateKit(page, lt, chrome, name);
    kit.ts = ts;
    drawSlide(kit, s);
    const kx = kit.done ? kit.fitContent() : 1;
    return { pg: page, kit, kx, issues: ctx.issues.splice(n0) };
  };
  const base = draw(1);
  if (!base.kit.done) {
    // layouts without chrome (cover, section, quote, closing): keep the engine's own look
    ctx.issues.push(...base.issues);
    return { page: pg, used: 'engine' };
  }
  // the largest type scale (up to the template's) that lints no worse than the engine's own size
  // and fits the content area without shrinking
  let best = base;
  const max = templateTypeScale(lt, chrome);
  if (max > 1) {
    const tally = (a: typeof base): Map<string, number> => {
      const m = new Map<string, number>([['spec', a.issues.length]]);
      for (const i of lintPage(a.pg, 0)) m.set(i.code, (m.get(i.code) ?? 0) + 1);
      return m;
    };
    const ref = tally(base);
    for (let ts = max; ts > 1.001; ts = Math.round((ts - 0.1) * 10) / 10) {
      const a = draw(ts);
      const got = tally(a);
      if (a.kx < base.kx - 0.03) continue;
      if ([...got].every(([code, n]) => n <= (ref.get(code) ?? 0))) { best = a; break; }
    }
  }
  ctx.issues.push(...best.issues);
  return { page: best.pg, used: `${chrome.name} (engine ${s.layout})` };
}

/** A one-line summary of the template's layouts, for tool replies. */
export function layoutSummary(t: SlideTemplate): { page: string; name: string; kind: LayoutKind; placeholders: string[] }[] {
  return t.layouts.map((l) => ({
    page: l.pageId, name: l.name, kind: l.kind,
    placeholders: l.placeholders.map((p) => `${p.type}${p.idx !== undefined ? `#${p.idx}` : ''}${p.prompt ? ` "${p.prompt.replace(/\s+/g, ' ').slice(0, 28)}"` : ''}`),
  }));
}

export type { LintIssue };
