/**
 * The layout catalog: what each slide layout is for, the fields it takes and
 * the ones it cannot do without. It is the single answer to "which layout?"
 * for agents (the MCP `list_presentation_layouts` tool, the skill references)
 * and for the outline planner. `shape` types every field a layout reads:
 * `spec.ts` validates slides against it (with `required`), and `capacity`
 * says how full a slide is in the build reply.
 *
 * Every content layout also takes the chrome fields: kicker, title (an action
 * title: a sentence that states the conclusion), subtitle, badge, takeaway,
 * takeaway_color, name, dark, notes (speaker notes, a string).
 */
import type { LayoutName } from './types.ts';

export interface LayoutInfo {
  /** the job the slide does: when to pick it */
  use: string;
  /** its own fields, compact: `name` required, `name?` optional, `[..]` a list */
  fields: string;
  /** what it cannot do without; `[]` marks a non-empty list */
  required: string[];
  /** content limits that keep the text at a readable size */
  limits?: string;
  /** a dark slide by default */
  dark?: boolean;
  /** every field the layout reads, typed: what `spec.ts` validates a slide against */
  shape: Shape;
  /** the chrome fields (kicker, title, subtitle, badge, takeaway, takeaway_color) it draws; default all */
  chrome?: readonly ChromeField[];
  /** the list that fills the slide, its full-size count, and what to add when it is short */
  capacity?: { path: string; full: number; label: string; sparse?: string };
}

// ───────────────────────────────────────── the field types (spec.ts reads them)

/**
 * A field's type. `list.max` is a drawing limit (more is dropped: an error);
 * `list.warn` is where the slide stops reading well (a warning).
 */
export type Ty =
  | { k: 'text' } | { k: 'num' } | { k: 'bool' } | { k: 'any' } | { k: 'color' } | { k: 'charttype' } | { k: 'grid' }
  | { k: 'enum'; v: readonly string[] }
  | { k: 'list'; of: Ty; max?: number; warn?: number }
  | { k: 'obj'; f: Shape }
  | { k: 'or'; of: Ty[] };
/** `name!` is required */
export type Shape = Record<string, Ty>;
export type ChromeField = 'kicker' | 'title' | 'subtitle' | 'badge' | 'takeaway' | 'takeaway_color';

const S: Ty = { k: 'text' };
const N: Ty = { k: 'num' };
const B: Ty = { k: 'bool' };
const ANY: Ty = { k: 'any' };
const C: Ty = { k: 'color' };
const E = (...v: string[]): Ty => ({ k: 'enum', v });
const L = (of: Ty, lim: { max?: number; warn?: number } = {}): Ty => ({ k: 'list', of, ...lim });
const O = (f: Shape): Ty => ({ k: 'obj', f });
const OR = (...of: Ty[]): Ty => ({ k: 'or', of });

export const CHROME_FIELDS: readonly ChromeField[] = ['kicker', 'title', 'subtitle', 'badge', 'takeaway', 'takeaway_color'];
/** what every slide may carry, drawn or not: presenter and editor fields */
export const UNIVERSAL: Shape = {
  'layout!': S, name: S, dark: B, notes: OR(S, L(ANY)), speaker_notes: S, speakerNotes: S,
  transition: E('none', 'fade', 'push', 'morph'), advance: N, flow: OR(B, E('click', 'auto')),
  tour: OR(B, O({ autoplay: B, ms: N, stops: L(O({ 'focus!': L(S), title: S, caption: S, ms: N })) })),
  build: OR(B, E('appear', 'fade', 'fly', 'zoom'), O({ effect: E('appear', 'fade', 'fly', 'zoom'), by: E('item', 'all') })),
};
/** the deck around the slides */
export const DECK_SHAPE: Shape = {
  'slides!': L(ANY), theme: S, meta: O({ id: S, title: S, footer: S }), brand: ANY, theme_overrides: ANY, themeOverrides: ANY,
  transition: E('none', 'fade', 'push', 'morph'),
};
export const CHART_SHAPE: Shape = {
  type: { k: 'charttype' }, 'data!': OR(O({
    categories: L(ANY), series: L(ANY), values: L(ANY), rows: L(ANY), points: L(ANY), tree: L(ANY), links: L(ANY),
    value: N, min: N, max: N, highlight: L(S), labels: L(S), target: N,
  }), L(ANY)),
  preset: E('clean', 'bold', 'editorial', 'minimal'), stacked: OR(B, E('percent')), horizontal: B, legend: OR(B, E('top', 'bottom', 'right')),
  labels: B, annotations: L(ANY), animation: OR(B, ANY), option: ANY, palette: OR(S, L(S)), title: S, subtitle: S, unit: S,
  smooth: B, colors: ANY, font: S, fontScale: N,
};
const NOTE = O({ 'title!': S, body: S, color: C, n: OR(N, S) });
const STEP = O({ 'title!': S, body: S, icon: S, color: C, tag: S });
const SIDE = O({ 'label!': S, 'title!': S, 'items!': L(S, { warn: 10 }), color: C, icon: S });
const STATUS = E('green', 'amber', 'red', 'grey');
const CELL = OR(S, O({ 'text!': S, status: STATUS }));
/** a table row: its cells, or {cells, status} */
const ROW = OR(L(CELL), O({ 'cells!': L(CELL), status: STATUS }));
const KPI = O({ 'value!': S, 'label!': S, note: S, color: C });
const MORPH = { morph_id: S, morphId: S };

export const LAYOUT_CATALOG: Record<LayoutName, LayoutInfo> = {
  cover: { use: 'Open the deck', fields: 'title, subtitle?, kicker?, byline?, image?', required: ['title'], dark: true, shape: { title: S, subtitle: S, kicker: S, byline: S, image: S }, chrome: ['kicker', 'title', 'subtitle'] },
  agenda: { use: 'Show the structure up front', fields: 'items["Title | one line"], pages?[]', required: ['items[]'], limits: '≤ 10 items', shape: { items: L(S, { warn: 14 }), pages: L(ANY) }, chrome: ['kicker', 'title', 'subtitle'],
    capacity: { path: 'items', full: 10, label: 'items' } },
  section: { use: 'Divide chapters', fields: 'number, title, subtitle?, points?[]', required: ['number', 'title'], limits: '≤ 8 points (a 9th is an error)', dark: true, shape: { number: N, title: S, subtitle: S, points: L(S) }, chrome: ['title', 'subtitle'],
    capacity: { path: 'points', full: 6, label: 'points' } },
  statement: { use: 'One message to remember', fields: 'statement, support?', required: ['statement'], limits: 'statement ≤ 120 chars', shape: { statement: S, support: S }, chrome: ['kicker', 'badge'] },
  quote: { use: 'A voice: customer, expert, principle', fields: 'quote, author?, role?', required: ['quote'], limits: '≤ 200 chars', dark: true, shape: { quote: S, author: S, role: S }, chrome: [] },
  metric: { use: 'One number carries the slide', fields: 'value, label, body?, color?, progress?(0-100), points?[]', required: ['value', 'label'], limits: 'value ≤ 6 chars; ≤ 4 points', shape: { value: S, label: S, body: S, color: C, progress: N, points: L(S, { warn: 10 }) },
    capacity: { path: 'points', full: 4, label: 'points' } },
  kpis: { use: 'Two to five headline numbers', fields: 'items[{value,label,note?,color?}], points?[]', required: ['title', 'items[]'], limits: '2-5 items; note ≤ 70 chars', shape: { items: L(KPI, { warn: 8 }), points: L(S) },
    capacity: { path: 'items', full: 5, label: 'items', sparse: 'add tiles or points, or use metric' } },
  bullets: { use: 'A short argument in points, with an optional callout', fields: 'points[], callout?{title,body?,kind:info|success|warning|danger,icon?}', required: ['title', 'points[]'], limits: '3-6 points, ≤ 120 chars each', shape: { points: L(S, { warn: 12 }), callout: O({ 'title!': S, body: S, kind: E('info', 'success', 'warning', 'danger'), icon: S, color: C }) },
    capacity: { path: 'points', full: 6, label: 'points', sparse: 'add points, a callout or a takeaway' } },
  cards: { use: '3-8 parallel ideas, decisions, risks', fields: 'items[{title,body?,icon?,color?,tag?}], cols?, style?:accent|top|soft|outline|solid, numbered?', required: ['title', 'items[]'], limits: '≤ 8 items; body ≤ 160 chars', shape: { items: L(O({ title: S, body: S, icon: S, color: C, tag: S }), { warn: 8 }), cols: N, style: E('accent', 'top', 'soft', 'outline', 'solid'), numbered: B, color: C },
    capacity: { path: 'items', full: 6, label: 'cards', sparse: 'add cards or a takeaway, or use bullets with a callout' } },
  process: { use: 'Ordered stages, left to right', fields: 'steps[{title,body?,icon?,color?}], lane?, note?', required: ['title', 'steps[]'], limits: '3-6 steps; body ≤ 90 chars', shape: { steps: L(STEP, { warn: 6 }), lane: S, note: S, color: C },
    capacity: { path: 'steps', full: 6, label: 'steps', sparse: 'add steps, a note or a takeaway' } },
  steps: { use: 'How-to or method, top to bottom, with detail per step', fields: 'steps[{title,body?,icon?,color?}]', required: ['title', 'steps[]'], limits: '3-6 steps; body ≤ 140 chars', shape: { steps: L(O({ 'title!': S, body: S, icon: S, color: C }), { warn: 10 }), color: C },
    capacity: { path: 'steps', full: 6, label: 'steps', sparse: 'add steps, or use process' } },
  timeline: { use: 'Dated milestones, history', fields: 'events[{date,title,body?,color?}]', required: ['title', 'events[]'], limits: '3-7 events', shape: { events: L(O({ 'date!': S, 'title!': S, body: S, color: C }), { warn: 9 }) },
    capacity: { path: 'events', full: 7, label: 'events', sparse: 'add events or a takeaway' } },
  roadmap: { use: 'Plan by phase and workstream', fields: 'phases[], lanes[], items[{lane,phase,title,status?:done|now|next|later,color?}]', required: ['title', 'phases[]', 'lanes[]', 'items[]'], limits: '≤ 5 phases, ≤ 5 lanes, ≤ 3 items per cell', shape: { phases: L(S, { warn: 9 }), lanes: L(S, { warn: 9 }), items: L(O({ 'lane!': S, 'phase!': S, 'title!': S, status: E('done', 'now', 'next', 'later'), color: C })) } },
  comparison: { use: 'Before → after, current → target', fields: 'left{label,title,items[],color?,icon?}, right{…}, tone?:neutral|good-bad', required: ['title', 'left', 'right'], limits: '≤ 5 items a side', shape: { left: SIDE, right: SIDE, tone: E('neutral', 'good-bad') },
    capacity: { path: 'left.items|right.items', full: 5, label: 'items a side', sparse: 'add items or a takeaway' } },
  tradeoff: { use: 'Weigh one option: pros, cons, verdict', fields: 'pros[], cons[], verdict?, verdict_color?, option?', required: ['title', 'pros[]', 'cons[]'], limits: '≤ 5 a side', shape: { pros: L(S, { warn: 7 }), cons: L(S, { warn: 7 }), verdict: S, verdict_color: C, option: S },
    capacity: { path: 'pros|cons', full: 5, label: 'items a side', sparse: 'add pros and cons, a verdict or a takeaway' } },
  table: { use: 'Exact values across attributes', fields: 'header[], rows[[cell]|{cells,status}], cell: text|{text,status:green|amber|red|grey}, widths?[], size?', required: ['title', 'header[]', 'rows[]'], limits: '≤ 8 rows, ≤ 6 columns (8 with short words)', shape: { header: L(S, { warn: 8 }), rows: L(ROW, { warn: 11 }), widths: L(N), size: N },
    capacity: { path: 'rows', full: 8, label: 'rows', sparse: 'add rows or a takeaway' } },
  chart: { use: 'A real data chart: compare, trend, share, flow, distribution (20 chart types)', fields: 'chart{type:bar|line|area|pie|donut|scatter|radar|funnel|gauge|heatmap|treemap|sankey|sunburst|candlestick|waterfall|combo|lollipop|slope|bullet|kpi, data{categories,series[{name,values}]}|{rows}|{links}|{tree}|{value}, unit?, preset?, stacked?, horizontal?, legend?, labels?, annotations?, animation?} | data[{label,value,display?,highlight?}] (horizontal bars), axis?, color?, insight?{value,label,body?}', required: ['title'], limits: 'one message per chart; ≤ 12 categories, ≤ 4 series; labels wrap, keep them under 30 chars', shape: { chart: O(CHART_SHAPE), data: L(O({ 'label!': S, 'value!': N, display: S, highlight: B }), { warn: 15 }), axis: S, color: C, insight: O({ value: S, label: S, body: S }) } },
  dashboard: { use: 'Two to four charts and a KPI row on one slide', fields: 'charts[{type,data,title?,unit?,…}] (2-4), kpis?[{value,label,color?}] (≤ 4)', required: ['title', 'charts[]'], limits: '2-4 charts; ≤ 4 KPIs; ≤ 8 categories per chart', shape: { charts: L(O({ ...CHART_SHAPE }), { max: 4 }), kpis: L(KPI, { max: 4 }) } },
  matrix: { use: 'Likelihood × impact, prioritisation', fields: 'rows[], cols[], items[{id,row,col,label,color?}], x_label?', required: ['title', 'rows[]', 'cols[]', 'items[]'], limits: '≤ 9 items', shape: { rows: L(S), cols: L(S), items: L(O({ 'id!': OR(S, N), 'row!': S, 'col!': S, 'label!': S, color: C }), { warn: 13 }), x_label: S },
    capacity: { path: 'items', full: 9, label: 'items', sparse: 'add items or a takeaway' } },
  architecture: { use: 'Hand-placed components on a 12×6 grid, numbered notes', fields: 'nodes[{id,at:[c,r,cs,rs],title,sub?,icon?,color?,variant?,marker?}], zones?[{at,label}], links?[{from,to,sides?,label?}], notes?[{title,body}]', required: ['title', 'nodes[]'], limits: '≤ 12 nodes', shape: { nodes: L(O({ 'id!': S, 'at!': { k: 'grid' }, 'title!': S, sub: S, icon: S, color: C, variant: E('light', 'dark', 'soft'), marker: OR(N, S), marker_color: C, h: N, inset: N, ...MORPH })), zones: L(O({ 'at!': { k: 'grid' }, 'label!': S, color: C, dashed: B })), links: L(O({ 'from!': S, 'to!': S, sides: S, label: S, color: C, dashed: B, width: N, both: B })), notes: OR(S, L(NOTE)) },
    capacity: { path: 'nodes', full: 12, label: 'nodes' } },
  diagram: { use: 'A real auto-laid-out diagram (Mermaid or a Plota diagram)', fields: 'mermaid | diagram{nodes,edges}, points?[], restyle?', required: ['title'], limits: '≤ 15 nodes; labels 2-6 words', shape: { mermaid: S, diagram: OR(ANY), points: L(S), restyle: B } },
  sequence: { use: 'Messages between parties over time', fields: 'participants[{name,icon?,color?}], messages[{from,to,label,reply?}], notes?[]', required: ['title', 'participants[]', 'messages[]'], limits: '2-6 participants, ≤ 10 messages', shape: { participants: L(O({ 'name!': S, icon: S, color: C, variant: E('light', 'dark', 'soft'), ...MORPH }), { warn: 6 }), messages: L(O({ 'from!': S, 'to!': S, label: S, reply: B, color: C, mono: B, marker_color: C }), { warn: 12 }), numbered: B, notes: OR(S, L(NOTE)) },
    capacity: { path: 'messages', full: 10, label: 'messages' } },
  code: { use: 'Show the code or config itself', fields: 'code, file?, size?, notes?[]', required: ['title', 'code'], limits: '≤ 18 lines (22 at most), ≤ 130 chars a line', shape: { code: S, file: S, size: N, notes: OR(S, L(S)) },
    capacity: { path: 'code', full: 18, label: 'lines', sparse: 'add notes (a side panel) or a takeaway' } },
  team: { use: 'People: owners, team, contacts', fields: 'people[{name,role?,body?,initials?,color?,image?}]', required: ['title', 'people[]'], limits: '≤ 8 people; body ≤ 90 chars', shape: { people: L(O({ 'name!': S, role: S, body: S, initials: S, color: C, image: S }), { warn: 8 }) },
    capacity: { path: 'people', full: 8, label: 'people' } },
  image: { use: 'A screenshot or photo with a caption', fields: 'image?, caption?, body?, points?[], side?:left|right', required: ['title'], shape: { image: S, caption: S, body: S, points: L(S, { warn: 8 }), side: E('left', 'right') } },
  closing: { use: 'Close: the ask, next steps, contact', fields: 'title, cta?, items?[{title,body?}], byline?', required: ['title'], limits: '≤ 4 items', dark: true, shape: { title: S, cta: S, items: L(O({ 'title!': S, body: S })), byline: S }, chrome: ['title'],
    capacity: { path: 'items', full: 4, label: 'items' } },
};

/** The catalog as compact rows for a tool reply. */
export function layoutRows(): { layout: string; use: string; fields: string; required: string; limits?: string }[] {
  return Object.entries(LAYOUT_CATALOG).map(([layout, i]) => ({
    layout, use: i.use, fields: i.fields, required: i.required.join(', '), ...(i.limits ? { limits: i.limits } : {}),
  }));
}
