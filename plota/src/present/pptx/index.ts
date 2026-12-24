/**
 * PowerPoint templates reproduced in Plota: `convertPptx` turns a .pptx /
 * .potx into a template document (one page per layout and per sample slide,
 * plus the placeholder map); `buildDeck(spec, { template })` builds decks on
 * those layouts.
 */
export { convertPptx } from './convert.ts';
export type { ConvertOptions, ConvertResult } from './convert.ts';
export {
  TEMPLATE_FORMAT, templateOf, isTemplateFile, classifyLayout, chooseLayout, buildTemplateSlide, layoutSummary,
} from './template.ts';
export type { SlideTemplate, TemplateLayout, TemplatePlaceholder, TemplateSample, LoadedTemplate, LayoutKind } from './template.ts';
export { templateSkillFiles, templateSkillName, layoutMap, exampleSpec, capacity } from './skill.ts';
export type { TemplateFidelity } from './template.ts';
export { assertPowerPoint } from './sniff.ts';
