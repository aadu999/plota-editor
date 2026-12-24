/**
 * Deck spec → multi-page Plota document.
 *
 * Each slide becomes one page: a 1280 × 720 slide on a 1400 × 840 page. The
 * result is a real `DiagramFile` the editor opens as it is, plus the lint
 * issues for every slide.
 */
import type { DiagramFile, Doc } from '../engine/types';
import { cleanPresent } from '../io/serialize.ts';
import { normalizeBuild } from './motion/build.ts';
import { chartTable } from '../chart/data.ts';
import type { DeckSpec, DeckTheme, LintIssue, SlideSpec } from './types.ts';
import { DEFAULT_THEME_ID, THEMES, THEME_IDS } from './themes.ts';
import { Page } from './page.ts';
import { Kit } from './kit.ts';
import { LAYOUTS, drawSlide } from './layouts.ts';
import { lintPage } from './lint.ts';
import { isOutline, checkOutline } from './outline.ts';
import { checkDeck, fillText, slideFill, type SpecIssue } from './spec.ts';
import { type LoadedTemplate, buildTemplateSlide, templateOf } from './pptx/template.ts';
import { type BrandKit, brandForLayout, brandFromTheme, patchBrand, themeWithBrand } from './brand.ts';

export class DeckSpecError extends Error {
  /** one line per problem: what, where, and the fix */
  readonly problems: string[];
  /** the same, structured: {slide, path, code, message, fix} */
  readonly issues: SpecIssue[];
  constructor(problems: (string | SpecIssue)[]) {
    const issues = problems.map((p): SpecIssue => (typeof p === 'string' ? { slide: 0, path: '', code: 'SPEC', severity: 'error', message: p, fix: '' } : p));
    const lines = issues.map((i) => (i.fix ? `${i.message}. Fix: ${i.fix}` : i.message));
    super(`invalid deck spec: ${lines.slice(0, 5).join('; ')}${lines.length > 5 ? ` (+${lines.length - 5} more)` : ''}`);
    this.problems = lines;
    this.issues = issues;
  }
}

export interface BuildOptions {
  /** overrides `spec.theme`: a bundled theme id, or a whole theme (one imported from PowerPoint) */
  theme?: string | DeckTheme;
  /** resolves a slide's `image` (a path, a URL) to a data URI; without it only data URIs are used */
  loadImage?: (ref: string) => string | undefined;
  /**
   * Build on an imported PowerPoint template: a template document (from
   * `convertPptx` / `plota template import`) or one already loaded. Slides
   * take the template's layouts; the theme defaults to the template's.
   */
  template?: LoadedTemplate | DiagramFile | Record<string, unknown>;
  /** a brand kit, or a patch over the theme's (or the template's) kit */
  brand?: BrandKit | Record<string, unknown>;
  /** number the slides from `firstPage` (default 1): one slide built to sit inside an existing deck */
  firstPage?: number;
}

/** The brand kit a build uses: the template's or the theme's, then the options' and the spec's patches. */
export function resolveBrand(theme: DeckTheme, spec: DeckSpec, o: Pick<BuildOptions, 'brand'>, base?: BrandKit): BrandKit | undefined {
  const patches = [o.brand, spec.brand].filter((x): x is Record<string, unknown> => !!x && typeof x === 'object');
  if (!patches.length && !base) return theme.brand;
  let kit = base ?? theme.brand ?? brandFromTheme(theme);
  for (const p of patches) {
    try { kit = patchBrand(kit, p); } catch (e) { throw new DeckSpecError([(e as Error).message]); }
  }
  return kit;
}

export interface DeckResult {
  file: DiagramFile;
  issues: LintIssue[];
  theme: string;
  stats: { pages: number; nodes: number; edges: number };
  /** one line per slide: "01 cover · Title" */
  slides: string[];
  /** template mode: the template layout each slide was built on */
  layouts?: string[];
}


const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Accept a deck spec, its JSON text, a bare array of slides, or an outline
 * (`{title, audience?, goal?, points}`, see `outline.ts`), and check every
 * slide against its layout (`spec.ts`): errors throw `DeckSpecError`,
 * warnings come back with the spec.
 */
export function checkSpec(input: unknown): { spec: DeckSpec; warnings: SpecIssue[] } {
  let raw = input;
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw); } catch (e) { throw new DeckSpecError([`not valid JSON: ${(e as Error).message}`]); }
  }
  if (Array.isArray(raw)) raw = { slides: raw };
  const found: SpecIssue[] = [];
  if (isOutline(raw)) {
    if (!raw.points.length) throw new DeckSpecError(['"points" must be a non-empty list']);
    const o = checkOutline(raw);
    found.push(...o.issues);
    raw = o.spec;
  }
  if (!isObj(raw)) throw new DeckSpecError(['a deck spec is an object with "slides", or an array of slides']);
  const slides = raw.slides;
  if (!Array.isArray(slides) || !slides.length) throw new DeckSpecError(['"slides" must be a non-empty array']);
  found.push(...checkDeck(raw));
  const errors = found.filter((i) => i.severity === 'error');
  if (errors.length) throw new DeckSpecError(errors);
  return { spec: raw as unknown as DeckSpec, warnings: found };
}

/** `checkSpec` without the warnings. */
export function normalizeSpec(input: unknown): DeckSpec {
  return checkSpec(input).spec;
}

/** A spec warning as a lint issue on its slide (page 0: the deck). */
export const specLint = (i: SpecIssue): LintIssue => ({
  page: i.slide, code: i.code, severity: i.severity, message: i.message, ...(i.path ? { path: i.path } : {}), ...(i.fix ? { fix: i.fix } : {}),
});

const camel = (k: string): string => k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());

/**
 * A theme object from outside (a user theme, a theme.json): every token the
 * builder reads is filled in from the default theme, so a partial theme still
 * draws, and the colour maps are merged key by key.
 */
export function completeTheme(input: Partial<DeckTheme> & Record<string, unknown>): DeckTheme {
  const base = THEMES[DEFAULT_THEME_ID];
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(input)) if (v !== undefined && v !== null) out[camel(k)] = v;
  out.accents = { ...base.accents, ...(input.accents ?? {}) };
  out.tints = { ...base.tints, ...(input.tints ?? {}) };
  if (!Array.isArray(out.heat) || (out.heat as unknown[]).length !== 5) out.heat = base.heat;
  if (typeof out.id !== 'string' || !out.id) out.id = 'custom';
  if (typeof out.label !== 'string') out.label = String(out.id);
  return out as unknown as DeckTheme;
}

export function resolveTheme(spec: DeckSpec, override?: string | DeckTheme): DeckTheme {
  const over = { ...(spec.theme_overrides ?? {}), ...(spec.themeOverrides ?? {}) };
  if (override && typeof override === 'object') return completeTheme({ ...override, ...over });
  const id = (override ?? spec.theme ?? DEFAULT_THEME_ID).toLowerCase();
  const base = THEMES[id];
  if (!base) throw new DeckSpecError([`unknown theme "${id}" (expected ${THEME_IDS.join(' | ')})`]);
  if (!Object.keys(over).length) return base;
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) out[camel(k)] = v;
  return out as unknown as DeckTheme;
}

const TRANSITIONS = new Set(['none', 'fade', 'push', 'morph']);

/** A slide's `transition`, `advance`, `flow` and `tour` onto its page (`Doc.present`, `Doc.flow`). */
function slidePresent(doc: Doc, s: SlideSpec): void {
  const r = s as SlideSpec & Record<string, unknown>;
  const present: NonNullable<Doc['present']> = {};
  if (TRANSITIONS.has(r.transition as string)) present.transition = r.transition as NonNullable<Doc['present']>['transition'];
  if (typeof r.advance === 'number' && r.advance > 0) present.advance = r.advance;
  if (r.flow === true || r.flow === 'auto' || r.flow === 'click') {
    doc.flow = 'comet';
    doc.flowMode = 'sequential';
    present.flow = r.flow === 'click' ? 'click' : 'auto';
  }
  const build = normalizeBuild(r.build);
  if (build) {
    present.build = build;
    // a chart builds series by series through its story (one series per →), unless it tells its own
    if (build.by !== 'all') {
      for (const n of Object.values(doc.nodes)) {
        const c = n.chart;
        if (n.kind !== 'chart' || !c || c.animation === false) continue;
        const a = typeof c.animation === 'object' ? c.animation : {};
        if (a.story) continue;
        let series = 0;
        try { series = chartTable(c.data).series.length; } catch { /* not a table chart */ }
        if (series >= 2) n.chart = { ...c, animation: { ...a, story: 'series' } };
      }
    }
  }
  if (r.tour === true) present.tour = {};
  else if (isObj(r.tour)) {
    const clean = cleanPresent({ tour: r.tour });
    if (clean?.tour) present.tour = clean.tour;
  }
  if (Object.keys(present).length) doc.present = present;
}

const pageName = (s: SlideSpec): string => s.name || s.title || s.layout;

/** Speaker notes from `speaker_notes`, `speakerNotes` or a string `notes`; the slide without a string `notes`. */
function splitNotes(s: SlideSpec): [SlideSpec, string | undefined] {
  const r = s as SlideSpec & { notes?: unknown; speakerNotes?: unknown };
  const notes = typeof r.notes === 'string' ? r.notes : undefined;
  const said = [r.speaker_notes, r.speakerNotes, notes].find((v): v is string => typeof v === 'string' && v.trim() !== '');
  if (notes === undefined) return [s, said];
  const { notes: _drop, ...rest } = r;
  return [rest as SlideSpec, said];
}

/**
 * One line per slide, for a tool reply or a CLI report: number, layout,
 * title, how full the slide is against its layout's full-size capacity, and
 * a hint when it looks sparse: "04 bullets · Why now · points 3/9 · sparse: add …".
 */
export function slideSummary(spec: DeckSpec): string[] {
  return spec.slides.map((s, i) => {
    const t = String(s.title ?? (s as { statement?: string }).statement ?? (s as { quote?: string }).quote ?? '').replace(/\s+/g, ' ');
    return `${String(i + 1).padStart(2, '0')} ${s.layout}${t ? ` · ${t.length > 56 ? `${t.slice(0, 55)}…` : t}` : ''}${fillText(slideFill(s))}`;
  });
}

function loadedTemplate(t: BuildOptions['template']): LoadedTemplate | undefined {
  if (!t) return undefined;
  if ('template' in t && 'pages' in t && t.pages instanceof Map) return t as LoadedTemplate;
  const lt = templateOf(t);
  if (!lt) throw new DeckSpecError(['the template is not a Plota slide template (expected a file from "plota template import")']);
  return lt;
}

export function buildDeck(input: unknown, o: BuildOptions = {}): DeckResult {
  const { spec, warnings } = checkSpec(input);
  const lt = loadedTemplate(o.template);
  const theme = lt && !o.theme ? resolveTheme(spec, lt.template.theme) : resolveTheme(spec, o.theme);
  const brand = resolveBrand(theme, spec, o, lt?.template.brand);
  const branded = brand ? themeWithBrand(theme, brand) : theme;
  const meta = spec.meta ?? {};
  const footer = meta.footer ?? (brand?.chrome.footer.show === false ? undefined : brand?.chrome.footer.text);
  const pages: DiagramFile['pages'] = [];
  const issues: LintIssue[] = warnings.map(specLint);
  const used: string[] = [];
  let nodes = 0;
  let edges = 0;
  // the template's embedded fonts (a converted file's `meta.fonts`) travel with every slide built on it
  const templateFonts = lt ? [...lt.pages.values()].map((d) => d.meta?.fonts).find((f) => Array.isArray(f) && f.length) : undefined;
  spec.slides.forEach((s0, i) => {
    const no = i + (o.firstPage ?? 1);
    const [s, said] = splitNotes(s0);
    const slideTheme = brand?.layouts?.[s.layout] ? themeWithBrand(theme, brandForLayout(brand, s.layout)) : branded;
    const ctx = { theme: slideTheme, footer, pageNo: no, loadImage: o.loadImage, issues };
    let pg: Page;
    let layoutPage: string | undefined;
    if (lt) {
      const r = buildTemplateSlide(lt, s, ctx, pageName(s));
      pg = r.page;
      used.push(r.used);
      // the layout the slide was built on, for the PowerPoint export (its own layout and placeholders)
      const cands = lt.template.layouts.filter((l) => r.used === l.name || r.used.startsWith(`${l.name} (engine`));
      layoutPage = (cands.find((l) => (lt.pages.get(l.pageId)?.order ?? []).some((id) => pg.nodes[`t_${id}`])) ?? cands[0])?.pageId;
    } else {
      pg = new Page(ctx, pageName(s), s.dark ?? LAYOUTS[s.layout][1]);
      drawSlide(new Kit(pg), s);
    }
    if (said) pg.speakerNotes = said;
    issues.push(...lintPage(pg, no));
    const doc = pg.doc(no);
    slidePresent(doc, s);
    if (templateFonts) doc.meta = { ...(doc.meta ?? {}), fonts: templateFonts };
    if (layoutPage) doc.meta = { ...(doc.meta ?? {}), pptxLayout: layoutPage };
    // which entry of `meta.deckSpec.slides` this page was built from: survives reordering, so a slide can be re-laid out alone
    doc.meta = { ...(doc.meta ?? {}), slideIndex: i };
    nodes += Object.keys(doc.nodes).length;
    edges += Object.keys(doc.edges).length;
    pages.push({ id: doc.id, name: `${String(no).padStart(2, '0')} · ${pageName(s).slice(0, 60)}`, doc });
  });
  issues.sort((a, b) => a.page - b.page);
  const file: DiagramFile = {
    id: meta.id ?? 'deck', version: 2, title: meta.title ?? 'Deck', pages, activePageId: pages[0].id,
    meta: {
      presentation: {
        theme: theme.id, slides: pages.length, width: 1280, height: 720, ...(lt ? { template: lt.template.name } : {}),
        ...(TRANSITIONS.has(spec.transition as string) ? { transition: spec.transition } : {}),
      },
      ...(brand ? { brand } : {}),
      // the source, so the deck can be rebuilt on another template (templateKit.applyTemplate)
      deckSpec: spec,
      // what the PowerPoint export needs to re-use the template's masters and layouts
      ...(lt ? {
        pptxTemplate: {
          template: { name: lt.template.name, colors: lt.template.colors, fonts: lt.template.fonts, slide: lt.template.slide },
          ...(lt.template.ooxml ? { ooxml: lt.template.ooxml } : {}),
        },
      } : {}),
    },
  };
  return {
    file, issues, theme: theme.id, stats: { pages: pages.length, nodes, edges }, slides: slideSummary(spec),
    ...(lt ? { layouts: used } : {}),
  };
}

/**
 * The file as compact JSON for storage: pages carry no theme, because every
 * slide is drawn on the reference theme the loader fills in
 * (`io/serialize.jsonToDiagramFile`), so 26 KB per page is saved.
 */
export function deckToCompactJson(file: DiagramFile): string {
  return JSON.stringify({
    ...file,
    pages: file.pages.map((p) => {
      const { theme: _theme, ...doc } = p.doc;
      return { ...p, doc };
    }),
  });
}
