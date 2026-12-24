/**
 * Plota presentations: a deck spec (JSON) or an outline becomes a multi-page
 * Plota document of finished 16:9 slides — the layouts in `catalog.ts`, the
 * themes in `themes.ts`, measured text and a lint for overflow, overlap and
 * contrast.
 *
 *   const { file, issues } = buildDeck(spec, { theme: 'studio' });
 */
export { buildDeck, normalizeSpec, resolveTheme, completeTheme, deckToCompactJson, slideSummary, DeckSpecError } from './deck.ts';
export { LAYOUT_CATALOG, layoutRows } from './catalog.ts';
export type { LayoutInfo } from './catalog.ts';
export { outlineToSpec, isOutline } from './outline.ts';
export type { DeckOutline, OutlinePoint } from './outline.ts';
export type { BuildOptions, DeckResult } from './deck.ts';
export { deckToHtml } from './deckHtml.ts';
export { lintPage, contrast, formatIssue, lintSummary } from './lint.ts';
export { LAYOUTS, LAYOUT_NAMES } from './layouts.ts';
export { THEMES, THEME_IDS, DEFAULT_THEME_ID } from './themes.ts';
export { ICON_NAMES } from './page.ts';
export { DECK_TEMPLATES, FEATURED_DECKS, loadDeckTemplate, buildDeckTemplate } from './templates/index.ts';
export type { DeckTemplate } from './templates/index.ts';
export {
  parsePptxTemplate, themeFromPptx, importPptxTemplate, starterDeckSpec, buildStarterDeck,
  themeFileJson, readThemeFile, brandSkillMarkdown, skillFolderName,
} from './pptxTemplate.ts';
export type { PptxTemplateInfo, PptxLayoutInfo, PptxColorScheme, UserDeckTheme } from './pptxTemplate.ts';
export type * from './types.ts';
export { convertPptx, brandFromTemplate } from './pptx/convert.ts';
export type { ConvertOptions, ConvertResult } from './pptx/convert.ts';
export { TEMPLATE_FORMAT, templateOf, isTemplateFile, classifyLayout, chooseLayout, layoutSummary } from './pptx/template.ts';
export type { SlideTemplate, TemplateLayout, TemplatePlaceholder, LoadedTemplate, LayoutKind, TemplateFidelity } from './pptx/template.ts';
export { templateSkillFiles, templateSkillName, layoutMap, exampleSpec } from './pptx/skill.ts';
export { assertPowerPoint } from './pptx/sniff.ts';
export {
  BRAND_FORMAT, brandFromTheme, patchBrand, readBrand, checkBrand, themeWithBrand, brandForLayout, brandChartPalette, deepPatch,
} from './brand.ts';
export type { BrandKit, BrandColors, BrandFonts, BrandLogos, BrandChrome, BrandElements, BrandSpacing, BrandOverride } from './brand.ts';
export { resolveBrand } from './deck.ts';
// data charts: slides draw them, and the MCP bridge takes them from here with the deck engine
export {
  loadCharts, chartDoc, chartNode, normalizeChartSpec, chartFromCsv, suggestChartType, resolveChartType, chartTypeOf,
  CHART_TYPES, CHART_PALETTES, CHART_PRESETS, chartStorySteps,
} from '../chart/index.ts';
export type { ChartSpec, ChartType } from '../chart/index.ts';
// saved presentation templates: one model (templateKit), a directory library for the CLI and the local MCP (templateDir)
export {
  LOOK_FORMAT, TEMPLATE_FILE_SUFFIX, lookOf, templateKind, isPresentationTemplate, settingsOf, templateName, renamedTemplate,
  withSettings, withBrand, brandOf, themeOf, templateFacts, coverPageId, lookTemplate, builtInLook, lookFromDeck, deckLayouts,
  isDeck, buildOnTemplate, sampleSpec, newDeckFromTemplate, deckSpecOf, specFromPages, applyTemplate, templateFileJson, readTemplateFile,
} from './templateKit.ts';
export type { PresentationLook, TemplateSettings, TemplateKind, TemplateFacts, BuildOnTemplateOptions } from './templateKit.ts';
export { templatesDir, listDirTemplates, findDirTemplate, loadDirTemplate, saveDirTemplate, removeDirTemplate } from './templateDir.ts';
export type { DirTemplate, SaveDirOptions } from './templateDir.ts';
