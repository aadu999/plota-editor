/**
 * An imported PowerPoint template as an agent skill: a Claude Code skill
 * folder (SKILL.md with name/description front matter, references/) that
 * reads just as well as plain Markdown for any other agent. It teaches
 * exactly what this template holds — which layouts exist and what each one is
 * used for, what every placeholder takes and how much text fits, the brand's
 * colours and fonts, what the reproduction approximated — and how to build a
 * deck on it in one call, from the CLI or the MCP server, with a worked
 * example that builds lint-clean.
 *
 *   <folder>/SKILL.md
 *   <folder>/references/layouts.md    every layout and placeholder, with capacities
 *   <folder>/references/brand.md      palette, fonts, logos, footer, chart colours
 *   <folder>/references/fidelity.md   the fidelity report and what to do about it
 *   <folder>/example.deck.json        the worked example (builds clean)
 *
 * The template, brand and theme files sit next to SKILL.md (written by the
 * caller): template.diagram.json, brand.json, theme.json.
 */
import type { DeckSpec, SlideSpec } from '../types.ts';
import { LAYOUT_CATALOG } from '../catalog.ts';
import { LAYOUT_NAMES } from '../layouts.ts';
import { SLIDE_H, SLIDE_W } from '../workarounds.ts';
import { type SlideTemplate, type TemplateLayout, type TemplatePlaceholder, chooseLayout } from './template.ts';

export const CLI = 'npx -y @plota/cli';

const slug = (s: string): string => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'brand';
export const templateSkillName = (t: Pick<SlideTemplate, 'name'>): string => `${slug(t.name)}-deck`;

const isTitle = (p: TemplatePlaceholder): boolean => p.type === 'title' || p.type === 'ctrTitle';
const isMeta = (p: TemplatePlaceholder): boolean => ['dt', 'ftr', 'sldNum', 'hdr'].includes(p.type);
const isPic = (p: TemplatePlaceholder): boolean => p.type === 'pic' || p.type === 'clipArt';

/** px per point on Plota's 1280 × 720 slide */
const ptPx = (t: SlideTemplate): number => 12700 * Math.min(SLIDE_W / t.slide.emu[0], SLIDE_H / t.slide.emu[1]);

/** How much text a placeholder takes at its own size: characters per line × lines. */
export function capacity(t: SlideTemplate, p: TemplatePlaceholder): { size: number; chars: number; lines: number } {
  const size = Math.max(1, (p.levels[0]?.run.size ?? 18) * ptPx(t));
  const k = Math.min(SLIDE_W / t.slide.emu[0], SLIDE_H / t.slide.emu[1]);
  const w = Math.max(10, p.box[2] - (p.body.lIns + p.body.rIns) * k);
  const h = Math.max(size, p.box[3] - (p.body.tIns + p.body.bIns) * k);
  return { size: Math.round(size), chars: Math.max(4, Math.floor(w / (size * 0.52))), lines: Math.max(1, Math.floor(h / (size * 1.2))) };
}

const USE: Record<string, string> = {
  cover: 'opening slide: deck title, subtitle, date or author',
  section: 'chapter divider: number and chapter title',
  agenda: 'the structure up front: numbered parts',
  content: 'a title and one body: bullets, and the content area for charts, tables, diagrams, cards',
  two: 'two columns: before/after, pros/cons, two options',
  picture: 'a picture with a title and a caption',
  statement: 'one sentence to remember, or a quote',
  closing: 'the last slide: thank-you, the ask',
  'title-only': 'a title over free space: what the engine draws (process, timeline, KPIs, architecture)',
  blank: 'no placeholders: a full-bleed picture or brand page',
  other: 'not used automatically',
};

function phLine(t: SlideTemplate, p: TemplatePlaceholder): string {
  const what = isTitle(p) ? 'title' : isPic(p) ? 'picture' : isMeta(p) ? ({ dt: 'date', ftr: 'footer', sldNum: 'slide number', hdr: 'header' } as Record<string, string>)[p.type] : /^\s*0?\d{1,2}\s*$/.test(p.prompt) ? 'number' : 'text';
  const c = capacity(t, p);
  const prompt = p.prompt.replace(/\s+/g, ' ').trim().slice(0, 40);
  const fit = isPic(p) || isMeta(p) ? '' : ` · ${c.size}px, about ${c.chars} chars × ${c.lines} line${c.lines === 1 ? '' : 's'}`;
  return `${what} (\`${p.type}${p.idx !== undefined ? `#${p.idx}` : ''}\`${prompt ? `, "${prompt}"` : ''})${fit}`;
}

/** Which template layout each spec layout lands on (or the engine on which chrome). */
export function layoutMap(t: SlideTemplate): { spec: string; used: string; how: 'layout' | 'engine' }[] {
  const probe = (name: string): SlideSpec => ({
    layout: name, title: 'x', items: ['a', 'b', 'c'], number: 1, statement: 'x', quote: 'x', points: ['a'], left: { title: 'a', items: [] }, right: { title: 'b', items: [] },
  } as unknown as SlideSpec);
  return LAYOUT_NAMES.map((name) => {
    const plan = chooseLayout(t, probe(name));
    if (plan.layout) return { spec: name, used: plan.layout.name, how: 'layout' as const };
    return { spec: name, used: plan.chrome ? plan.chrome.name : 'Plota theme', how: 'engine' as const };
  });
}

/** A short, realistic deck that uses the kinds this template has. */
export function exampleSpec(t: SlideTemplate): DeckSpec {
  const has = (k: string): boolean => t.layouts.some((l) => l.kind === k);
  const slides: SlideSpec[] = [];
  slides.push({ layout: 'cover', title: 'Quarterly programme review', subtitle: 'Status, risks and next steps' } as SlideSpec);
  if (has('agenda')) slides.push({ layout: 'agenda', items: ['Where we are', 'What changed', 'Decisions needed'] } as SlideSpec);
  if (has('section')) slides.push({ layout: 'section', number: 1, title: 'Where we are' } as SlideSpec);
  slides.push({ layout: 'bullets', title: 'Delivery is on plan for the June gate', points: ['Design review passed in March', 'Test rig ready two weeks early', 'One supplier still at risk'] } as SlideSpec);
  slides.push({ layout: 'kpis', title: 'Three numbers show the quarter', items: [{ value: '92%', label: 'Milestones on time' }, { value: '4', label: 'Open risks' }, { value: '-12%', label: 'Unit cost' }] } as SlideSpec);
  slides.push({ layout: 'process', title: 'Four gates to certification', steps: [{ title: 'Specify' }, { title: 'Design' }, { title: 'Test' }, { title: 'Certify' }] } as SlideSpec);
  if (has('two')) slides.push({ layout: 'comparison', title: 'The new supplier removes the bottleneck', left: { label: 'Today', title: 'Single source', items: ['Eight-week lead time', 'No second site'] }, right: { label: 'Proposed', title: 'Dual source', items: ['Three-week lead time', 'Two qualified sites'] } } as SlideSpec);
  if (has('statement')) slides.push({ layout: 'statement', statement: 'Qualify the second supplier before June.', support: 'The one decision this review needs.' } as SlideSpec);
  slides.push({ layout: 'closing', title: 'Thank you', cta: 'Approve the second supplier today' } as SlideSpec);
  return { meta: { title: 'Quarterly programme review', footer: `${t.name} | Programme review` }, slides } as DeckSpec;
}

/** The faces the pages really set text in (the theme's when the pages use them). */
function fontsOf(t: SlideTemplate): string[] {
  const used = t.fidelity?.fonts ?? [];
  return used.length ? used.slice(0, 2) : [...new Set([t.fonts.major, t.fonts.minor])];
}

/** A typical title's room: the median over the title placeholders of the layouts in use. */
function titleChars(t: SlideTemplate): number {
  const caps = t.layouts.filter((l) => l.kind !== 'other' && l.kind !== 'blank').flatMap((l) => l.placeholders.filter(isTitle))
    .map((p) => capacity(t, p)).map((c) => c.chars * Math.min(2, c.lines)).sort((a, b) => a - b);
  return caps.length ? Math.max(20, Math.min(90, caps[Math.floor(caps.length / 2)])) : 60;
}

function skillMd(t: SlideTemplate, name: string): string {
  const kinds = [...new Set(t.layouts.map((l) => l.kind))].filter((k) => k !== 'other');
  const map = layoutMap(t);
  const designed = t.layouts.some((l) => l.source === 'slide');
  const f = t.fidelity;
  const row = (m: { spec: string; used: string; how: string }): string => `| \`${m.spec}\` | ${LAYOUT_CATALOG[m.spec as keyof typeof LAYOUT_CATALOG]?.use ?? ''} | ${m.how === 'layout' ? `**${m.used}**` : `engine layout on ${m.used}`} |`;
  return `---
name: ${name}
description: Build ${t.name} presentations on the template's own PowerPoint layouts with Plota — ${t.layouts.length} layouts (${kinds.join(', ')}), brand colours ${[...new Set([t.theme.primary, t.theme.accents.accent])].join(' / ')}, fonts ${fontsOf(t).join(' / ')}. Use whenever a deck, slides, keynote or review is made for ${t.name} or with its template.
---

# ${t.name} decks with Plota

This folder is the ${t.name} PowerPoint template, converted by Plota: \`template.diagram.json\`
(every layout${t.samples.length ? ' and sample slide' : ''} as a Plota page, with the placeholder map), \`brand.json\`
(colours, fonts, logos, footer) and \`theme.json\`. A deck spec (JSON, content only) is built
**on the template's own layouts**: each slide takes the right layout, keeps every brand graphic,
and its text goes into the placeholders in their own fonts and sizes, shrunk to fit.

## Build a deck (one call)

CLI (offline, no install):

\`\`\`bash
${CLI} deck talk.json --template ./template.diagram.json --lint                # check: exit 1 on errors
${CLI} deck talk.json --template ./template.diagram.json -o talk.html          # one offline HTML deck
${CLI} deck talk.json --template ./template.diagram.json -o talk.diagram.json  # editable in Plota
\`\`\`

MCP (Plota server):

\`\`\`json plota:create_presentation
{ "template": "<this folder>/template.diagram.json",
  "spec": ${JSON.stringify(exampleSpec(t))},
  "export": { "path": "talk.html", "format": "html" } }
\`\`\`

The full worked example is \`example.deck.json\` next to this file; it builds with 0 errors.
Read the reply: \`lint.errors\` must be 0, \`templateLayouts\` names the layout each slide used.

## Which layout for which content

Write the spec with the Plota layout that fits the content; the build puts it on this template's
layout (bold) or, for a kind the template has no layout for, draws the Plota layout inside the
template's ${designed ? 'designed slide' : 'title layout'} (brand title, footer, logo and graphics kept).

| Spec layout | Use for | Lands on |
|---|---|---|
${map.map(row).join('\n')}

Rules:
- Open with \`cover\`, then \`agenda\`${kinds.includes('section') ? ', a `section` per chapter' : ''}, content slides, and end with \`closing\`.
- One message per slide; the title states the conclusion ("Unit cost fell 12%"), never a topic.
- Keep within each placeholder's capacity ([layouts](references/layouts.md) lists it): titles about
  ${titleChars(t)} characters, 3-6 bullets of one line.
- Agenda: at most ${Math.max(4, ...t.layouts.filter((l) => l.kind === 'agenda').map((l) => l.placeholders.filter((p) => /^\s*0?\d{1,2}\s*$/.test(p.prompt)).length))} items (\`"Title | one line"\`).
- Charts, tables, diagrams, KPIs, process and timelines go in the content area of the brand page: use
  \`chart\`, \`table\`, \`diagram\`, \`kpis\`, \`process\`, \`timeline\` — never place shapes by coordinates.
- Colours are roles (\`primary\`, \`accent\`, \`ink\`, \`mute\`, \`green\`, \`amber\`, \`red\`): they map to the brand
  palette ([brand](references/brand.md)). Do not use the bundled Plota themes for ${t.name}.

## When the build complains

| Reply / exit | Cause | Fix |
|---|---|---|
| \`OVERFLOW\` error | text longer than the placeholder takes, even shrunk | cut words or split the slide; never shrink type |
| \`SPEC … has no place for the byline\` | the chosen layout has no slot for that field | drop the field or move it to \`subtitle\` |
| \`OFFSLIDE\` / \`OVERLAP\` warning on a template slot | the template's own boxes overlap | fine when the picture looks right; else shorten |
| \`CONTRAST\` warning | the template's own colour pairing | keep it (it is the brand) unless the text is small body copy |
| exit 1 with \`invalid deck spec\` | a missing required field | each problem names the slide and the field |

## What the conversion approximated

${f ? `${f.exactPages} of ${f.pages} pages converted with nothing approximated.${f.fontsToInstall.length ? ` Fonts to install for exact glyphs: ${f.fontsToInstall.slice(0, 6).join(', ')} (line breaks already follow them).` : ''} ` : ''}See [fidelity](references/fidelity.md) for the page-by-page list and what to do about each item.
`;
}

function layoutsMd(t: SlideTemplate): string {
  const sec = (l: TemplateLayout): string => {
    const phs = l.placeholders.filter((p) => !isMeta(p) || p.type === 'ftr');
    return `### ${l.name} — \`${l.kind}\` (page \`${l.pageId}\`${l.source === 'slide' ? ', a designed sample slide' : `, master ${l.master}`})

${USE[l.kind] ?? ''}${l.dark ? ' · dark background' : ''}

${phs.length ? phs.map((p) => `- ${phLine(t, p)}`).join('\n') : '- no placeholders (a brand page: used as is)'}
`;
  };
  const byKind = new Map<string, TemplateLayout[]>();
  for (const l of t.layouts) byKind.set(l.kind, [...(byKind.get(l.kind) ?? []), l]);
  return `# ${t.name}: layouts and placeholders

Every layout the template has, by kind, with what each placeholder takes. Capacities are at the
placeholder's own font size on Plota's 1280 × 720 slide; the build shrinks text up to about half
before it reports OVERFLOW. Pages are in \`template.diagram.json\` (open it in Plota to look).
${t.layouts.some((l) => l.source === 'slide') ? `
Layouts marked *a designed sample slide* come from the template's slides (the design lives there,
not on the masters): their free text boxes are the slots, the biggest text near the top is the title,
a box holding only "01" takes a number.
` : ''}
${[...byKind.entries()].map(([k, ls]) => `## ${k} (${ls.length})\n\n${ls.slice(0, 12).map(sec).join('\n')}${ls.length > 12 ? `\n…and ${ls.length - 12} more of this kind.\n` : ''}`).join('\n')}
`;
}

function brandMd(t: SlideTemplate): string {
  const th = t.theme;
  const b = t.brand;
  const c = t.colors;
  const roles: [string, string, string][] = [
    ['primary', th.primary, 'structure: title bars, default fills'], ['accent', th.accents.accent, 'the one thing to notice'],
    ['ink', th.ink, 'titles'], ['text', th.text, 'body text'], ['mute', th.mute, 'captions, footers'], ['bg', th.bg, 'content background'],
    ['darkBg', th.darkBg, 'dark slides'],
  ];
  return `# ${t.name}: brand

## Palette (colour roles for spec fields)

| Role | Colour | Use |
|---|---|---|
${roles.map(([r, v, u]) => `| \`${r}\` | \`${v}\` | ${u} |`).join('\n')}

Theme scheme: ${['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'].map((k) => `${k} ${c[k] ?? '—'}`).join(' · ')}.
${b ? `Chart series, in order: ${b.colors.chart.join(', ')}.` : ''}

## Type

- Theme fonts: headings **${t.fonts.major}**, body **${t.fonts.minor}**${t.fidelity?.fonts.length ? ` · set on the pages: ${t.fidelity.fonts.slice(0, 6).join(', ')}` : ''}.
- Sizes come from the placeholders; never set font sizes in a spec.
${b ? `
## Chrome

- Logo: ${b.logos.colour ? `on the master, ${b.logos.placement}` : 'none found'}${b.logos.white ? ' (a white version for dark slides)' : ''}.
- Footer: put the deck's footer text in \`meta.footer\`${b.chrome.disclaimer ? `; the disclaimer line "${b.chrome.disclaimer.slice(0, 80)}" is part of the master` : ''}.
- Slide numbers: ${b.chrome.slideNumbers === false ? 'off' : 'on, in the template\'s number placeholder'}.

\`brand.json\` holds every token; \`--brand ./brand.json\` (CLI) or \`create_presentation{brand:{…}}\` (MCP)
patches it (e.g. \`{"chrome":{"footer":{"text":"…"}}}\`).
` : ''}
## Do and don't

- Do keep one accent per slide and the template's own backgrounds; do use status colours only with a word.
- Don't recolour template graphics, change fonts, add logos (the master draws them) or place anything by coordinates.
`;
}

function fidelityMd(t: SlideTemplate): string {
  const f = t.fidelity;
  if (!f) return `# ${t.name}: fidelity\n\nNo report (converted by an older Plota).\n`;
  const byPage = new Map<string, string[]>();
  for (const i of f.issues) byPage.set(i.pageId, [...(byPage.get(i.pageId) ?? []), i.note]);
  return `# ${t.name}: fidelity report

${f.exactPages} of ${f.pages} pages were reproduced with nothing approximated.

| Approximation | Count | What to do |
|---|---|---|
| shapes drawn as their bounding box | ${f.counts.shapesAsBox} | rare preset shapes: redraw in PowerPoint as a standard shape, or accept the box |
| pictures left out (EMF/WMF/TIFF, linked or too large) | ${f.counts.picturesLeftOut} | save the picture as PNG/SVG in PowerPoint (right-click › Change Picture) and re-import |
| SmartArt / OLE / unknown graphics shown as a labelled frame | ${f.counts.framesForGraphics} | convert the SmartArt to shapes in PowerPoint (SmartArt › Convert › To Shapes) and re-import |
| shapes that could not be converted | ${f.counts.unconverted} | look at the page; usually a damaged or exotic element |

Fonts set on the pages: ${f.fonts.slice(0, 10).join(', ') || '—'}.${f.embeddedFonts.length ? ` The file embeds ${f.embeddedFonts.join(', ')}.` : ''}
${f.fontsToInstall.length ? `Install for exact glyphs: **${f.fontsToInstall.join(', ')}**. Without them text is drawn in a similar face; line breaks and sizes already follow the template's fonts, so layouts do not move.` : 'Every font is a common system font.'}
${f.slideLayouts ? `\n${f.slideLayouts} sample slides are used as layouts (the template's design lives on its slides).\n` : ''}
## Page by page

${byPage.size ? [...byPage.entries()].map(([p, ns]) => `- \`${p}\`: ${[...new Set(ns)].join('; ')}`).join('\n') : 'Nothing to report.'}

## Checking it yourself

Open \`template.diagram.json\` in Plota and page through it, or render the pages:
\`${CLI} render template.diagram.json --out-dir pages -f png\`. To measure against PowerPoint/LibreOffice,
the Plota repo has \`tools/pptx-fidelity/run.sh deck.pptx out/\` (per-page scores and side-by-side images).
`;
}

/** The skill files for a converted template (paths relative to the skill folder). */
export function templateSkillFiles(t: SlideTemplate, name = templateSkillName(t)): Record<string, string> {
  return {
    'SKILL.md': skillMd(t, name),
    'references/layouts.md': layoutsMd(t),
    'references/brand.md': brandMd(t),
    'references/fidelity.md': fidelityMd(t),
    'example.deck.json': JSON.stringify(exampleSpec(t), null, 2) + '\n',
  };
}
