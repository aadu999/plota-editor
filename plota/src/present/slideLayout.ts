/**
 * One slide of an open deck, re-laid out or added: "Add slide" with a chosen
 * layout, and "Change layout" on the slide in view.
 *
 * A deck keeps its source (`meta.deckSpec`) and every page the index of the
 * slide it was drawn from (`doc.meta.slideIndex`, written by `buildDeck`). A
 * new or re-laid-out slide is built alone, in the deck's theme, brand kit and
 * template, numbered where it sits, and the source is kept in step so
 * "Apply template" later rebuilds what the deck now shows, in its order.
 *
 * Changing the layout carries the slide's words over: the title, kicker,
 * subtitle, takeaway and speaker notes, and its list (points, cards, steps,
 * events, people, rows…) mapped onto the new layout's list. What the new
 * layout needs and the old slide did not have comes from the layout's
 * sample, so the slide is always valid and shows what to replace.
 */
import type { DiagramFile, Doc } from '../engine/types';
import type { DeckSpec, LayoutName, SlideSpec } from './types.ts';
import { LAYOUT_CATALOG } from './catalog.ts';
import { LAYOUT_NAMES } from './layouts.ts';
import { checkSlide } from './spec.ts';
import { buildDeck, type BuildOptions } from './deck.ts';
import { deckSpecOf, specFromPages } from './templateKit.ts';
import SHOWCASE from './showcase.json' with { type: 'json' };
import { layoutSample } from './layoutSamples.ts';

type Rec = Record<string, unknown>;
const isObj = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');

/** Every layout, in the order the picker shows them, with what it is for. */
export const LAYOUT_ORDER: readonly LayoutName[] = [
  'cover', 'section', 'agenda', 'statement', 'bullets', 'cards', 'kpis', 'metric', 'process', 'steps', 'timeline',
  'roadmap', 'comparison', 'tradeoff', 'table', 'chart', 'dashboard', 'matrix', 'architecture', 'diagram', 'sequence',
  'code', 'team', 'image', 'quote', 'closing',
].filter((l) => (LAYOUT_NAMES as readonly string[]).includes(l)) as LayoutName[];

/** A friendly name for a layout ("kpis" → "KPIs"). */
export function layoutLabel(l: string): string {
  const special: Record<string, string> = { kpis: 'KPIs', tradeoff: 'Pros & cons', bullets: 'Bullet points', closing: 'Closing', cover: 'Title' };
  return special[l] ?? l.charAt(0).toUpperCase() + l.slice(1);
}

export const layoutUse = (l: LayoutName): string => LAYOUT_CATALOG[l]?.use ?? '';

const SAMPLES: Map<string, SlideSpec> = new Map(
  ((SHOWCASE as { slides: SlideSpec[] }).slides).map((s) => [s.layout, s] as const),
);

/** The layout's sample slide (a fresh copy): the content a new slide starts with. */
export function sampleSlide(layout: LayoutName): SlideSpec {
  const neutral = layoutSample(layout);
  if (neutral) return neutral;
  const s = SAMPLES.get(layout);
  if (!s) throw new Error(`unknown layout "${layout}"`);
  return structuredClone(s);
}

// ───────────────────────────────────────────── carrying content over

interface Line { title: string; body?: string; date?: string; value?: string }

/** The slide's list, whatever its layout, as title/body lines. */
export function linesOf(s0: SlideSpec): Line[] {
  const s = s0 as unknown as Rec;
  const out: Line[] = [];
  const push = (title: string, body?: string, extra: Partial<Line> = {}): void => {
    const t = title.trim();
    if (t) out.push({ title: t, ...(body?.trim() ? { body: body.trim() } : {}), ...extra });
  };
  const fromString = (v: string): void => {
    const [a, ...b] = v.split(' | ');
    push(a, b.join(' | '));
  };
  const fromList = (list: unknown, titleKey = 'title', bodyKey = 'body'): void => {
    if (!Array.isArray(list)) return;
    for (const it of list) {
      if (typeof it === 'string') fromString(it);
      else if (isObj(it)) {
        const extra: Partial<Line> = {};
        if (str(it.date)) extra.date = str(it.date);
        if (str(it.value)) extra.value = str(it.value);
        push(str(it[titleKey]) || str(it.label) || str(it.name) || str(it.value), str(it[bodyKey]) || str(it.note) || str(it.role) || str(it.sub), extra);
      }
    }
  };
  switch (s0.layout) {
    case 'comparison':
      for (const side of [s.left, s.right]) if (isObj(side)) fromList(side.items);
      break;
    case 'tradeoff':
      fromList(s.pros); fromList(s.cons);
      break;
    case 'table':
      if (Array.isArray(s.rows)) {
        for (const r of s.rows) {
          const cells = (Array.isArray(r) ? r : isObj(r) && Array.isArray(r.cells) ? r.cells : []).map((c) => (isObj(c) ? str(c.text) : str(c)));
          if (cells.length) push(cells[0], cells.slice(1).filter(Boolean).join(' · '));
        }
      }
      break;
    case 'team': fromList(s.people, 'name', 'role'); break;
    case 'timeline': fromList(s.events); break;
    case 'process': case 'steps': fromList(s.steps); break;
    case 'sequence':
      if (Array.isArray(s.messages)) for (const m of s.messages) if (isObj(m)) push(str(m.label) || `${str(m.from)} → ${str(m.to)}`);
      break;
    case 'architecture': fromList(s.nodes, 'title', 'sub'); break;
    case 'matrix': fromList(s.items, 'label'); break;
    case 'roadmap': fromList(s.items); break;
    case 'kpis': fromList(s.items, 'label', 'note'); break;
    case 'code':
      if (Array.isArray(s.notes)) fromList(s.notes);
      break;
    default:
      fromList(s.items);
      fromList(s.points);
      fromList(s.steps);
  }
  if (!out.length && Array.isArray(s.points)) fromList(s.points);
  return out;
}

const CHROME = ['kicker', 'title', 'subtitle', 'badge', 'takeaway', 'takeaway_color', 'notes', 'name', 'transition', 'advance', 'build', 'tour', 'flow'] as const;

const FIT_CODES = new Set(['OVERFLOW', 'OVERLAP', 'WORDBREAK', 'OFFSLIDE', 'LINKBOX', 'LINKTEXT']);

/** How many fit problems the slide has when drawn (overflow, overlap, broken words, off the slide, connectors through boxes). */
function layoutProblems(s: SlideSpec): number {
  try {
    return buildDeck({ slides: [s] }).issues.filter((i) => FIT_CODES.has(i.code)).length;
  } catch { return 99; }
}

const point = (l: Line): string => (l.body ? `${l.title} — ${l.body}` : l.title);
const clip = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);

/** Put the lines into the layout's own list, within its limits. False when the layout has no list to fill. */
function fillList(s: Rec, layout: LayoutName, lines: Line[]): boolean {
  const take = (n: number): Line[] => lines.slice(0, n);
  switch (layout) {
    case 'bullets': s.points = take(6).map((l) => clip(point(l), 120)); return true;
    case 'section': s.points = take(6).map((l) => clip(l.title, 60)); return true;
    case 'metric': s.points = take(4).map((l) => clip(point(l), 90)); return true;
    case 'image': s.points = take(5).map((l) => clip(point(l), 80)); return true;
    case 'agenda': s.items = take(8).map((l) => (l.body ? `${clip(l.title, 40)} | ${clip(l.body, 70)}` : clip(l.title, 60))); delete s.pages; return true;
    case 'cards': s.items = take(6).map((l, i) => ({ ...(isObj((s.items as Rec[] | undefined)?.[i]) ? { icon: (s.items as Rec[])[i].icon } : {}), title: clip(l.title, 48), ...(l.body ? { body: clip(l.body, 160) } : {}) })); return true;
    case 'process': s.steps = take(5).map((l) => ({ title: clip(l.title, 28), ...(l.body ? { body: clip(l.body, 90) } : {}) })); return true;
    case 'steps': s.steps = take(6).map((l) => ({ title: clip(l.title, 60), ...(l.body ? { body: clip(l.body, 140) } : {}) })); return true;
    case 'closing': s.items = take(4).map((l) => ({ title: clip(l.title, 40), ...(l.body ? { body: clip(l.body, 90) } : {}) })); return true;
    case 'timeline': s.events = take(7).map((l, i) => ({ date: l.date || `Step ${i + 1}`, title: clip(l.title, 40), ...(l.body ? { body: clip(l.body, 90) } : {}) })); return true;
    case 'team':
      if (lines.some((l) => l.title.length > 32)) return false;
      s.people = take(8).map((l) => ({ name: clip(l.title, 40), ...(l.body ? { role: clip(l.body, 60) } : {}) })); return true;
    case 'kpis': {
      const withValue = lines.filter((l) => l.value);
      if (withValue.length < 2) return false;
      s.items = withValue.slice(0, 5).map((l) => ({ value: clip(l.value!, 8), label: clip(l.value === l.title ? (l.body ?? '') : l.title, 40) || 'Measure' }));
      return true;
    }
    case 'tradeoff': {
      const half = Math.ceil(Math.min(lines.length, 10) / 2);
      s.pros = lines.slice(0, half).slice(0, 5).map((l) => clip(point(l), 90));
      s.cons = lines.slice(half, 10).slice(0, 5).map((l) => clip(point(l), 90));
      if (!(s.cons as unknown[]).length) s.cons = ['What it costs or risks'];
      return true;
    }
    case 'comparison': {
      const half = Math.ceil(Math.min(lines.length, 10) / 2);
      const left = isObj(s.left) ? s.left : { label: 'Before', title: 'Today' };
      const right = isObj(s.right) ? s.right : { label: 'After', title: 'Target' };
      s.left = { ...left, items: lines.slice(0, half).slice(0, 5).map((l) => clip(point(l), 80)) };
      s.right = { ...right, items: lines.slice(half, 10).slice(0, 5).map((l) => clip(point(l), 80)) };
      if (!((s.right as Rec).items as unknown[]).length) (s.right as Rec).items = ['What changes'];
      return true;
    }
    case 'table':
      s.header = ['Item', 'Detail'];
      s.rows = take(8).map((l) => [clip(l.title, 40), clip(l.body ?? '', 90)]);
      delete s.widths;
      return true;
    case 'statement':
      s.statement = clip(lines[0].body ? `${lines[0].title}: ${lines[0].body}` : lines[0].title, 118);
      if (lines[1]) s.support = clip(point(lines[1]), 160);
      return true;
    case 'quote':
      s.quote = clip(lines[0].body ?? lines[0].title, 200);
      return true;
    default:
      return false;
  }
}

/**
 * The slide re-laid out as `layout`: its words carried over where the new
 * layout has a place for them, the rest from the layout's sample.
 */
export function convertSlide(from: SlideSpec, layout: LayoutName): SlideSpec {
  if (from.layout === layout) return structuredClone(from);
  const src = from as unknown as Rec;
  const out = sampleSlide(layout) as unknown as Rec;
  const chrome = LAYOUT_CATALOG[layout]?.chrome;
  for (const k of CHROME) {
    if (!(k in src)) continue;
    // `notes` is speaker notes only as a string: architecture, sequence and code draw a list of notes
    if (k === 'notes' && typeof src.notes !== 'string') continue;
    const has = (f: string): boolean => !chrome || (chrome as readonly string[]).includes(f);
    const drawn = k === 'notes' || k === 'name' || ['transition', 'advance', 'build', 'tour', 'flow'].includes(k)
      || (k === 'takeaway_color' ? has('takeaway') : has(k));
    if (drawn) out[k] = structuredClone(src[k]);
    else delete out[k];
  }
  // a title-only source (statement, quote) still gives the slide its words; a cover's line breaks stay on covers
  const raw = str(src.title) || str(src.statement) || str(src.quote);
  const big = layout === 'cover' || layout === 'closing' || layout === 'section';
  const title = big ? raw : raw.replace(/\s*\n\s*/g, ' ');
  if (title && (big || !chrome || (chrome as readonly string[]).includes('title'))) out.title = clip(title, 110);
  if (layout === 'statement' && title && !str(src.statement)) out.statement = clip(title, 118);
  if (layout === 'quote' && str(src.quote)) out.quote = str(src.quote);
  const lines = linesOf(from);
  if (lines.length) {
    const base = structuredClone(out);
    let best: { s: Rec; bad: number } | undefined;
    // the most lines that fit: fewer when the layout's boxes overflow, break words or overlap
    for (let n = Math.min(lines.length, 10); n >= Math.min(2, lines.length); n--) {
      const cand = structuredClone(base);
      if (!fillList(cand, layout, lines.slice(0, n))) break;
      cand.layout = layout;
      if (checkSlide(cand, 1).some((i) => i.severity === 'error')) continue;
      const bad = layoutProblems(cand as unknown as SlideSpec);
      if (!best || bad < best.bad) best = { s: cand, bad };
      if (!bad) break;
    }
    if (best && best.bad <= layoutProblems({ ...base, layout } as unknown as SlideSpec)) {
      for (const k of Object.keys(out)) delete out[k];
      Object.assign(out, best.s);
    }
  }
  out.layout = layout;
  if (checkSlide(out, 1).some((i) => i.severity === 'error')) {
    // the carried chrome broke it (a list where a string goes…): the sample, with the title alone
    const safe = sampleSlide(layout) as unknown as Rec;
    if (title && 'title' in safe) safe.title = clip(title, 110);
    return safe as unknown as SlideSpec;
  }
  return out as unknown as SlideSpec;
}

// ───────────────────────────────────────────── the deck's source, page by page

const slideIndexOf = (d: Doc): number | undefined => {
  const v = (d.meta as Rec | undefined)?.slideIndex;
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : undefined;
};

/**
 * The deck's slides in page order: each page's own source slide when it has
 * one (by `slideIndex`, or by position in an older deck whose source has one
 * slide per page), else read from the page itself.
 */
export function deckSlides(deck: DiagramFile): { slides: (SlideSpec | undefined)[]; spec: DeckSpec | undefined } {
  const spec = deckSpecOf(deck);
  const src = spec?.slides ?? [];
  const byPosition = !deck.pages.some((p) => slideIndexOf(p.doc) !== undefined) && src.length === deck.pages.length;
  const seen = new Set<number>();
  const slides = deck.pages.map((p, i) => {
    const k = byPosition ? i : slideIndexOf(p.doc);
    if (k === undefined || !src[k] || seen.has(k)) return undefined;
    seen.add(k);
    return src[k];
  });
  return { slides, spec };
}

/** The source slide the page in view was built from, if the deck has one for it. */
export function slideOfPage(deck: DiagramFile, pageId: string): SlideSpec | undefined {
  const i = deck.pages.findIndex((p) => p.id === pageId);
  return i < 0 ? undefined : deckSlides(deck).slides[i];
}

/** The deck's source as it now stands, in page order (pages without one read back from what they show). */
export function currentDeckSpec(deck: DiagramFile): DeckSpec {
  const { slides, spec } = deckSlides(deck);
  const read = slides.some((s) => !s) ? specFromPages(deck).slides : [];
  return { ...(spec ?? { meta: { title: deck.title } }), slides: slides.map((s, i) => s ?? read[i]) };
}

// ───────────────────────────────────────────── building one slide

export interface SlideBuildOptions extends Pick<BuildOptions, 'theme' | 'template' | 'loadImage'> {
  brand?: BuildOptions['brand'];
}

/** The build options a deck was made with, from its own metadata (bundled theme, brand kit). */
export function deckBuildOptions(deck: DiagramFile): SlideBuildOptions {
  const meta = (deck.meta ?? {}) as { presentation?: { theme?: string }; brand?: Rec };
  return {
    ...(meta.presentation?.theme ? { theme: meta.presentation.theme } : {}),
    ...(meta.brand ? { brand: meta.brand } : {}),
  };
}

/** One slide built as page `pageNo` of the deck, in the deck's look. */
export function buildSlidePage(deck: DiagramFile, slide: SlideSpec, pageNo: number, o: SlideBuildOptions = deckBuildOptions(deck)): { doc: Doc; name: string; issues: number } {
  const spec = deckSpecOf(deck);
  const { theme: _t, brand: _b, ...rest } = (spec ?? {}) as DeckSpec & Rec;
  const one = { ...rest, meta: { ...(spec?.meta ?? {}), title: deck.title }, slides: [slide] };
  const res = buildDeck(one, { ...o, firstPage: pageNo });
  const page = res.file.pages[0];
  return { doc: page.doc, name: page.name, issues: res.issues.filter((i) => i.severity === 'error').length };
}

/**
 * The deck with its page `pageId` replaced by `slide` (or, with `insert`, a
 * new page holding it after `pageId`), and its source kept in step.
 *
 * The new slide is added to the end of `meta.deckSpec.slides` and the page
 * points at it; no other page's index moves. So undoing the page's edit
 * (which brings back its old `slideIndex`) brings back its old slide too, and
 * `currentDeckSpec` reads the slides in page order whenever they are needed.
 */
export function withSlide(deck: DiagramFile, pageId: string, slide: SlideSpec, o: SlideBuildOptions & { insert?: boolean } = {}): { file: DiagramFile; pageId: string } {
  const at = deck.pages.findIndex((p) => p.id === pageId);
  if (at < 0) throw new Error('that page is not in the deck');
  const { insert, ...build } = o;
  const opts = Object.keys(build).length ? build : deckBuildOptions(deck);
  const pos = insert ? at + 1 : at;
  const spec = deckSpecOf(deck);
  const src = spec?.slides ?? [];
  // an older deck ties pages to slides by position: write that down first, so it survives the new page
  const legacy = !deck.pages.some((p) => slideIndexOf(p.doc) !== undefined) && src.length === deck.pages.length;
  const slides = [...src, slide];
  const built = buildSlidePage(deck, slide, pos + 1, opts);
  const old = deck.pages[at];
  const stamp = (d: Doc, slideIndex: number): Doc => ({ ...d, meta: { ...(d.meta ?? {}), slideIndex } });
  const pages = legacy ? deck.pages.map((p, i) => ({ ...p, doc: stamp(p.doc, i) })) : [...deck.pages];
  const entry = {
    id: insert ? built.doc.id : old.id,
    name: built.name,
    doc: stamp(insert ? built.doc : { ...built.doc, id: old.doc.id }, slides.length - 1),
  };
  if (insert) pages.splice(pos, 0, entry); else pages[pos] = entry;
  return {
    file: { ...deck, pages, meta: { ...(deck.meta ?? {}), deckSpec: { ...(spec ?? { meta: { title: deck.title } }), slides } } },
    pageId: entry.id,
  };
}
