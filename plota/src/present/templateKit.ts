/**
 * Presentation templates as one kind of thing, wherever they are kept (the
 * browser library `templateLibrary.ts`, a directory `templateDir.ts` for the
 * CLI and the local MCP, a file on disk).
 *
 * A presentation template is a Plota document of one of two kinds:
 *
 *   - pptx  an imported PowerPoint: every layout and sample slide reproduced
 *           as pages, the placeholder map in `meta.presentationTemplate`
 *           (`pptx/template.ts`), the original masters kept for the
 *           PowerPoint export;
 *   - look  the look of a deck (or of a bundled theme): a deck theme, a brand
 *           kit and the slide layouts it offers, in `meta.presentationLook`,
 *           with sample slides drawn in it as pages. A look may name the
 *           PowerPoint template it was built on (`baseTemplate`).
 *
 * Both kinds carry `meta.templateSettings` (description, tags, enabled
 * layouts, the theme engine-drawn slides use). Everything here is pure and
 * runs in the browser, the CLI, the MCP server and `node --test`.
 */
import type { DiagramFile, DNode } from '../engine/types';
import type { DeckSpec, DeckTheme, LayoutName, SlideSpec } from './types.ts';
import type { BrandKit } from './brand.ts';
import { THEMES, THEME_IDS } from './themes.ts';
import { buildDeck, type BuildOptions, type DeckResult } from './deck.ts';
import { starterDeckSpec } from './pptxTemplate.ts';
import { templateOf, type SlideTemplate } from './pptx/template.ts';
import { LAYOUT_NAMES } from './layouts.ts';
import { currentDeckSpec } from './slideLayout.ts';
import { resolveFileAssets, stringifyWithAssets } from '../io/assetStore.ts';

export const LOOK_FORMAT = 'plota-presentation-look';
/** the file name a saved template is written under (CLI, MCP, downloads) */
export const TEMPLATE_FILE_SUFFIX = '.template.diagram.json';

export interface PresentationLook {
  format: typeof LOOK_FORMAT;
  version: 1;
  name: string;
  theme: DeckTheme;
  brand?: BrandKit;
  /** the slide layouts the look offers (its sample deck shows these) */
  layouts?: LayoutName[];
  /** the saved PowerPoint template the deck was built on (its name) */
  baseTemplate?: string;
}

export interface TemplateSettings {
  description?: string;
  tags?: string[];
  /** pptx: the template layout pages offered to decks (unset: all) */
  enabledLayouts?: string[];
  /** the bundled theme slides with no template layout are drawn in (unset: the template's own) */
  engineTheme?: string;
}

export type TemplateKind = 'pptx' | 'look';

export interface TemplateFacts {
  kind: TemplateKind;
  name: string;
  /** layouts a deck can use */
  layouts: number;
  pages: number;
  aspect: string;
  /** the original PowerPoint masters are kept (a faithful .pptx/.potx export) */
  ooxml: boolean;
  colors: { primary: string; accent: string; bg: string; ink: string; dark: string };
  fonts: { head: string; body: string };
  logo?: string;
  settings: TemplateSettings;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The look inside a document, or undefined. */
export function lookOf(file: unknown): PresentationLook | undefined {
  if (!isObj(file) || !isObj(file.meta)) return undefined;
  const l = file.meta.presentationLook;
  if (!isObj(l) || l.format !== LOOK_FORMAT || !isObj(l.theme)) return undefined;
  return l as unknown as PresentationLook;
}

export const templateKind = (file: unknown): TemplateKind | undefined =>
  templateOf(file) ? 'pptx' : lookOf(file) ? 'look' : undefined;

export const isPresentationTemplate = (file: unknown): boolean => templateKind(file) !== undefined;

export function settingsOf(file: unknown): TemplateSettings {
  const s = isObj(file) && isObj(file.meta) ? file.meta.templateSettings : undefined;
  if (!isObj(s)) return {};
  const out: TemplateSettings = {};
  if (typeof s.description === 'string') out.description = s.description;
  if (Array.isArray(s.tags)) out.tags = s.tags.filter((t): t is string => typeof t === 'string');
  if (Array.isArray(s.enabledLayouts)) out.enabledLayouts = s.enabledLayouts.filter((t): t is string => typeof t === 'string');
  if (typeof s.engineTheme === 'string' && THEMES[s.engineTheme]) out.engineTheme = s.engineTheme;
  return out;
}

/** The template's name: its PowerPoint name or its look's, else the document title. */
export function templateName(file: DiagramFile): string {
  return templateOf(file)?.template.name ?? lookOf(file)?.name ?? file.title ?? 'Template';
}

/** A copy of the template with a new name (in the document and in its template record). */
export function renamedTemplate(file: DiagramFile, name: string): DiagramFile {
  const n = name.trim() || templateName(file);
  const meta = { ...(file.meta ?? {}) } as Record<string, unknown>;
  if (isObj(meta.presentationTemplate)) meta.presentationTemplate = { ...meta.presentationTemplate, name: n };
  if (isObj(meta.presentationLook)) meta.presentationLook = { ...meta.presentationLook, name: n };
  return { ...file, title: n, meta };
}

/** A copy of the template with its settings patched (`undefined` values remove a key). */
export function withSettings(file: DiagramFile, patch: TemplateSettings): DiagramFile {
  const cur = settingsOf(file) as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || (Array.isArray(v) && k === 'tags' && !v.length)) delete cur[k];
    else cur[k] = v;
  }
  return { ...file, meta: { ...(file.meta ?? {}), templateSettings: cur } };
}

/** A copy with the brand kit replaced (decks built on the template use it). */
export function withBrand(file: DiagramFile, brand: BrandKit): DiagramFile {
  const meta = { ...(file.meta ?? {}) } as Record<string, unknown>;
  if (isObj(meta.presentationTemplate)) meta.presentationTemplate = { ...meta.presentationTemplate, brand };
  if (isObj(meta.presentationLook)) meta.presentationLook = { ...meta.presentationLook, brand };
  return { ...file, meta };
}

/** The brand kit a template gives its decks. */
export function brandOf(file: unknown): BrandKit | undefined {
  return templateOf(file)?.template.brand ?? lookOf(file)?.brand;
}

/** The deck theme a template draws in. */
export function themeOf(file: unknown): DeckTheme | undefined {
  return templateOf(file)?.template.theme ?? lookOf(file)?.theme;
}

/** What a library card shows: kind, size, swatches and fonts. */
export function templateFacts(file: DiagramFile): TemplateFacts | undefined {
  const lt = templateOf(file);
  const look = lt ? undefined : lookOf(file);
  if (!lt && !look) return undefined;
  const theme = (lt?.template.theme ?? look!.theme) as DeckTheme;
  const brand = lt?.template.brand ?? look?.brand;
  const settings = settingsOf(file);
  const enabled = settings.enabledLayouts;
  const layouts = lt
    ? lt.template.layouts.filter((l) => !enabled?.length || enabled.includes(l.pageId)).length
    : (look!.layouts?.length ?? LAYOUT_NAMES.length);
  return {
    kind: lt ? 'pptx' : 'look',
    name: templateName(file),
    layouts,
    pages: file.pages.length,
    aspect: lt?.template.slide.aspect ?? '16:9',
    ooxml: !!lt?.template.ooxml,
    colors: {
      primary: brand?.colors.primary ?? theme.primary,
      accent: brand?.colors.secondary ?? theme.accents?.accent ?? theme.primary,
      bg: brand?.colors.bg ?? theme.bg,
      ink: brand?.colors.heading ?? theme.ink,
      dark: brand?.colors.dark?.bg ?? theme.darkBg,
    },
    fonts: { head: brand?.fonts.heading ?? theme.fontHead, body: brand?.fonts.body ?? theme.fontBody },
    ...(brand?.logos.colour?.src ? { logo: brand.logos.colour.src } : theme.logo ? { logo: theme.logo } : {}),
    settings,
  };
}

/** The page a card shows: the cover sample, else the first page. */
export function coverPageId(file: DiagramFile): string | undefined {
  const lt = templateOf(file);
  if (lt) {
    const t = lt.template;
    const cover = t.layouts.find((l) => l.kind === 'cover');
    const sample = t.samples[0]?.pageId;
    return sample ?? cover?.pageId ?? file.pages[0]?.id;
  }
  return file.pages[0]?.id;
}

// ───────────────────────────────────────────── looks

const DEFAULT_LOOK_LAYOUTS: LayoutName[] = ['cover', 'agenda', 'section', 'cards', 'architecture', 'closing'];

/** The sample deck a look template shows (the starter deck, its layouts limited to the look's). */
function lookSampleSpec(name: string, layouts: LayoutName[] | undefined): DeckSpec {
  const spec = starterDeckSpec(name);
  if (!layouts?.length) return spec;
  const keep = spec.slides.filter((s) => layouts.includes(s.layout));
  return { ...spec, slides: keep.length ? keep : spec.slides.slice(0, 1) };
}

/**
 * A look template: a theme, a brand kit and the layouts it offers, with its
 * sample slides drawn as the document's pages.
 */
export function lookTemplate(o: { name: string; theme: DeckTheme; brand?: BrandKit; layouts?: LayoutName[]; baseTemplate?: string; id?: string; base?: DiagramFile }): DiagramFile {
  const name = o.name.trim() || o.theme.label || 'Template';
  const layouts = o.layouts?.filter((l) => (LAYOUT_NAMES as readonly string[]).includes(l));
  const spec = lookSampleSpec(name, layouts?.length ? layouts : undefined);
  const built = buildDeck(spec, o.base ? { template: o.base, ...(o.brand ? { brand: o.brand } : {}) } : { theme: o.theme, ...(o.brand ? { brand: o.brand } : {}) });
  const look: PresentationLook = {
    format: LOOK_FORMAT, version: 1, name, theme: o.theme,
    ...(o.brand ? { brand: o.brand } : {}),
    layouts: layouts?.length ? layouts : DEFAULT_LOOK_LAYOUTS,
    ...(o.baseTemplate ? { baseTemplate: o.baseTemplate } : {}),
  };
  const { deckSpec: _spec, ...meta } = (built.file.meta ?? {}) as Record<string, unknown>;
  return { ...built.file, id: o.id ?? `look_${slug(name)}`, title: name, meta: { ...meta, presentationLook: look } };
}

/** A bundled theme as a look template (to duplicate and change). */
export function builtInLook(themeId: string): DiagramFile {
  const theme = THEMES[themeId];
  if (!theme) throw new Error(`unknown theme "${themeId}" (expected ${THEME_IDS.join(' | ')})`);
  return lookTemplate({ name: theme.label.split('—').pop()?.trim() || theme.id, theme });
}

/** The layouts a deck's pages were built with (from its stored spec), in first-use order. */
export function deckLayouts(deck: DiagramFile): LayoutName[] {
  const spec = deckSpecOf(deck);
  const out: LayoutName[] = [];
  for (const s of spec?.slides ?? []) if (!out.includes(s.layout)) out.push(s.layout);
  return out;
}

/**
 * "Save this deck's look as a template": the deck's theme, brand kit and
 * layouts. `theme` resolves a theme id the bundled themes do not know (a
 * theme imported from PowerPoint).
 */
export function lookFromDeck(deck: DiagramFile, o: { name: string; layouts?: LayoutName[]; theme?: DeckTheme; base?: DiagramFile }): DiagramFile {
  const meta = (deck.meta ?? {}) as { presentation?: { theme?: string; template?: string }; brand?: BrandKit };
  const theme = o.theme ?? (meta.presentation?.theme ? THEMES[meta.presentation.theme] : undefined) ?? THEMES.aero;
  const layouts = o.layouts?.length ? o.layouts : deckLayouts(deck);
  return lookTemplate({
    name: o.name, theme, ...(meta.brand ? { brand: meta.brand } : {}),
    ...(layouts.length ? { layouts } : {}),
    ...(meta.presentation?.template ? { baseTemplate: meta.presentation.template } : {}),
    ...(o.base ? { base: o.base } : {}),
  });
}

/** True for a document built by the deck engine (a presentation). */
export const isDeck = (file: unknown): boolean =>
  isObj(file) && isObj(file.meta) && isObj(file.meta.presentation)
  && !isObj(file.meta.presentationTemplate) && !isObj(file.meta.presentationLook);

// ───────────────────────────────────────────── building on a template

/** The template with its settings applied: only the enabled layouts are offered. */
function effectiveTemplate(file: DiagramFile): DiagramFile {
  const lt = templateOf(file);
  const enabled = settingsOf(file).enabledLayouts;
  if (!lt || !enabled?.length) return file;
  const keep = lt.template.layouts.filter((l) => enabled.includes(l.pageId));
  if (!keep.length) return file;
  const t: SlideTemplate = { ...lt.template, layouts: keep };
  return { ...file, meta: { ...(file.meta ?? {}), presentationTemplate: t } };
}

export interface BuildOnTemplateOptions extends Pick<BuildOptions, 'loadImage'> {
  brand?: BrandKit | Record<string, unknown>;
  /** a look's base template (its PowerPoint layouts), when the caller has it */
  base?: DiagramFile;
}

/**
 * Build a deck spec (or outline) on a saved template of either kind. A pptx
 * template lays slides into its own layouts; a look draws them in its theme
 * and brand kit (on its base template's layouts when it has one).
 */
export function buildOnTemplate(file: DiagramFile, spec: unknown, o: BuildOnTemplateOptions = {}): DeckResult {
  const settings = settingsOf(file);
  const lt = templateOf(file);
  const look = lt ? undefined : lookOf(file);
  if (!lt && !look) throw new Error(`"${file.title}" is not a presentation template`);
  const extra: BuildOptions = {
    ...(o.loadImage ? { loadImage: o.loadImage } : {}),
    ...(o.brand ? { brand: o.brand } : {}),
  };
  let res: DeckResult;
  if (lt) {
    res = buildDeck(spec, { ...extra, template: effectiveTemplate(file), ...(settings.engineTheme ? { theme: settings.engineTheme } : {}) });
  } else if (o.base && templateOf(o.base)) {
    res = buildDeck(spec, { ...extra, template: effectiveTemplate(o.base), brand: o.brand ?? look!.brand ?? undefined });
  } else {
    const theme = settings.engineTheme ? THEMES[settings.engineTheme] : look!.theme;
    res = buildDeck(spec, { ...extra, theme, ...(o.brand ? {} : look!.brand ? { brand: look!.brand } : {}) });
  }
  const meta = res.file.meta as Record<string, unknown>;
  const pres = isObj(meta.presentation) ? meta.presentation : {};
  meta.presentation = { ...pres, template: templateName(file) };
  return res;
}

/** The sample deck a template opens as ("New deck from template"). */
export function sampleSpec(file: DiagramFile): DeckSpec {
  const look = lookOf(file);
  return look ? lookSampleSpec(look.name, look.layouts) : starterDeckSpec(templateName(file));
}

export const newDeckFromTemplate = (file: DiagramFile, o: BuildOnTemplateOptions = {}): DeckResult => buildOnTemplate(file, sampleSpec(file), o);

// ───────────────────────────────────────────── re-applying a template to a deck

/** The spec a deck was built from (kept by `buildDeck` in `meta.deckSpec`). */
export function deckSpecOf(deck: DiagramFile): DeckSpec | undefined {
  const s = isObj(deck.meta) ? deck.meta.deckSpec : undefined;
  return isObj(s) && Array.isArray(s.slides) && s.slides.length ? s as unknown as DeckSpec : undefined;
}

const textOf = (n: DNode): string => (typeof n.text === 'string' ? n.text.replace(/\s+/g, ' ').trim() : '');
const sizeOf = (n: DNode): number => Number((n.style as { fontSize?: number } | undefined)?.fontSize) || 14;

/**
 * A deck spec read back from the slides themselves, for a deck that keeps no
 * spec (hand-made pages, an older file): the largest text is the title, the
 * other lines are points.
 */
export function specFromPages(deck: DiagramFile): DeckSpec {
  const slides: SlideSpec[] = deck.pages.map((p, i) => {
    const texts = (p.doc.order ?? Object.keys(p.doc.nodes)).map((id) => p.doc.nodes[id]).filter((n): n is DNode => !!n && textOf(n).length > 0);
    const byBig = [...texts].sort((a, b) => sizeOf(b) - sizeOf(a) || a.y - b.y);
    const title = (byBig[0] ? textOf(byBig[0]) : p.name.replace(/^\d+\s*·\s*/, '')).slice(0, 110) || `Slide ${i + 1}`;
    const rest = texts.filter((n) => n !== byBig[0]).sort((a, b) => a.y - b.y || a.x - b.x).map(textOf)
      .filter((t) => t.length > 2 && !/^\d+$/.test(t) && t !== title).slice(0, 6).map((t) => t.slice(0, 118));
    if (i === 0) return { layout: 'cover', title, ...(rest[0] ? { subtitle: rest[0] } : {}) } as SlideSpec;
    if (!rest.length) return { layout: 'statement', statement: title.slice(0, 118) } as SlideSpec;
    return { layout: 'bullets', title, points: rest } as SlideSpec;
  });
  return { meta: { title: deck.title }, slides };
}

/**
 * Rebuild a deck on another template: its slides (from its stored spec, else
 * read from the pages) laid out on the template's layouts, brand and theme.
 */
export function applyTemplate(deck: DiagramFile, file: DiagramFile, o: BuildOnTemplateOptions = {}): DeckResult & { fromSpec: boolean } {
  const stored = deckSpecOf(deck);
  // the slides as the deck now shows them: in page order, a slide added or re-laid out since included
  const spec = stored ? currentDeckSpec(deck) : specFromPages(deck);
  const clean: DeckSpec = { ...spec, slides: spec.slides, meta: { ...(spec.meta ?? {}), title: deck.title || spec.meta?.title } };
  delete (clean as { theme?: string }).theme;
  delete (clean as { brand?: unknown }).brand;
  const res = buildOnTemplate(file, clean, o);
  res.file.id = deck.id;
  return { ...res, fromSpec: !!stored };
}

// ───────────────────────────────────────────── files

export const slug = (s: string): string =>
  s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'template';

/**
 * A template as one JSON file: pages without their (reference) theme, every
 * picture and font once in the file's asset store. `plota deck --template`,
 * `create_presentation {template}` and the app all read it.
 */
export function templateFileJson(file: DiagramFile): string {
  const pages = file.pages.map((p) => {
    const { theme: _theme, ...doc } = p.doc;
    return { ...p, doc };
  });
  return stringifyWithAssets({ ...file, pages } as unknown as Record<string, unknown>);
}

/** Read a template file (any `.diagram.json` that holds a presentation template). */
export function readTemplateFile(text: string): DiagramFile {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) { throw new Error(`not valid JSON: ${(e as Error).message}`); }
  if (isObj(raw) && 'assets' in raw) resolveFileAssets(raw);
  if (!isPresentationTemplate(raw)) throw new Error('not a Plota presentation template (import a .pptx/.potx, or save a deck as a template first)');
  const f = raw as DiagramFile;
  if (!Array.isArray(f.pages) || !f.pages.length) throw new Error('the template has no pages');
  // pages written without their theme draw on the reference theme
  return f;
}
