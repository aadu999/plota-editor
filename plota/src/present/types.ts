/**
 * Deck spec: the JSON a person or an agent writes to get a presentation.
 *
 * A deck is `{ theme, meta, slides: [...] }`; every slide names one of the
 * layouts and carries only content, never coordinates. An outline
 * (`{ title, audience, goal, points }`, see `outline.ts`) is turned into one. Field names
 * follow the original spec format (snake_case where it had it), so existing
 * specs keep working.
 */
import type { ChartSpec } from '../chart/types.ts';

/** A colour role (`primary`, `accent`, `teal`, `blue`, `violet`, `amber`, `red`, `green`, `ink`, `mute`) or a literal `#hex`. */
export type ColorName = string;

export interface DeckMeta {
  id?: string;
  title?: string;
  /** printed in capitals at the bottom of every content slide */
  footer?: string;
}

/** Fields every content layout accepts. */
export interface Chrome {
  /** section label above the title */
  kicker?: string;
  /** action title: a full sentence that states the conclusion */
  title?: string;
  subtitle?: string;
  /** pill at the top right, e.g. "Observed in source" */
  badge?: string;
  /** one-sentence bar at the bottom of the slide */
  takeaway?: string;
  takeaway_color?: ColorName;
  /** page name in Plota (defaults to the title) */
  name?: string;
  /** force a dark or a light slide */
  dark?: boolean;
  /** what the presenter says (presentation mode only, never drawn); `notes` as a string means the same */
  speaker_notes?: string;
  /** how the slide arrives: none | fade | push | morph (shapes it shares with the slide before move into place) */
  transition?: SlideTransitionName;
  /** seconds before auto-play moves on (kiosk, .pptx advance) */
  advance?: number;
  /** animate the connectors' flow: "click" (→ plays each step before the next slide), "auto" or true (loops) */
  flow?: boolean | 'click' | 'auto';
  /** a guided tour of the slide's diagram (T): true, or {autoplay, ms, stops:[{focus, title, caption}]} */
  /** click builds: the content arrives group by group (bullets, cards, rows; a chart series by series): true, "appear" | "fade" | "fly" | "zoom", or {effect, by:"item"|"all"} */
  build?: boolean | BuildEffectName | { effect?: BuildEffectName; by?: 'item' | 'all' };
  tour?: boolean | { autoplay?: boolean; ms?: number; stops?: { focus: string[]; title?: string; caption?: string; ms?: number }[] };
}

export type SlideTransitionName = 'none' | 'fade' | 'push' | 'morph';
export type BuildEffectName = 'appear' | 'fade' | 'fly' | 'zoom';

export interface CoverSlide extends Chrome { layout: 'cover'; byline?: string; image?: string }
export interface SectionSlide extends Chrome { layout: 'section'; number: number; points?: string[] }
export interface AgendaSlide extends Chrome { layout: 'agenda'; items: string[]; pages?: (number | string | null)[] }
export interface StatementSlide extends Chrome { layout: 'statement'; statement: string; support?: string }
export interface KpiItem { value: string; label: string; note?: string; color?: ColorName }
export interface KpisSlide extends Chrome { layout: 'kpis'; items: KpiItem[]; points?: string[] }
export interface CardItem { title?: string; body?: string; icon?: string; color?: ColorName; tag?: string }
export type CardStyle = 'accent' | 'top' | 'soft' | 'outline' | 'solid';
export interface CardsSlide extends Chrome {
  layout: 'cards'; items: CardItem[]; cols?: number; style?: CardStyle; numbered?: boolean; color?: ColorName;
}
export interface ProcessSlide extends Chrome {
  layout: 'process'; steps: (CardItem & { title: string })[]; lane?: string; note?: string; color?: ColorName;
}
/** `[col, row, colspan, rowspan]` on the 12 × 6 diagram grid */
export type GridAt = [number, number, number, number];
export interface ArchZone { at: GridAt; label: string; color?: ColorName; dashed?: boolean }
export interface ArchNode {
  /** pairs this box with the box of the same morph_id on the next slide (default: the same title) */
  morph_id?: string; morphId?: string;
  id: string; at: GridAt; title: string; sub?: string; icon?: string; color?: ColorName;
  variant?: 'light' | 'dark' | 'soft'; marker?: number | string; marker_color?: ColorName; h?: number; inset?: number;
}
export interface ArchLink {
  from: string; to: string;
  /** (side of from)(side of to), e.g. "ew", "sn", "es" */
  sides?: string; label?: string; color?: ColorName; dashed?: boolean; width?: number; both?: boolean;
}
export interface NoteItem { title: string; body?: string; color?: ColorName; n?: number | string }
export interface ArchitectureSlide extends Chrome {
  layout: 'architecture'; zones?: ArchZone[]; nodes: ArchNode[]; links?: ArchLink[]; notes?: NoteItem[];
}
export interface Participant { morph_id?: string; morphId?: string; name: string; icon?: string; color?: ColorName; variant?: 'light' | 'dark' | 'soft' }
export interface Message {
  from: string; to: string; label: string; reply?: boolean; color?: ColorName; mono?: boolean; marker_color?: ColorName;
}
export interface SequenceSlide extends Chrome {
  layout: 'sequence'; participants: Participant[]; messages: Message[]; numbered?: boolean; notes?: NoteItem[];
}
export type TableStatus = 'green' | 'amber' | 'red' | 'grey';
export type TableRowCell = string | number | { text: string | number; status?: TableStatus };
export interface TableSlide extends Chrome {
  layout: 'table'; header: string[];
  /** a row is a list of cells or `{cells, status}`; a cell is text or `{text, status}` (green | amber | red | grey) */
  rows: (TableRowCell[] | { cells: TableRowCell[]; status?: TableStatus })[];
  widths?: number[]; size?: number;
}
export interface TimelineEvent { date: string; title: string; body?: string; color?: ColorName }
export interface TimelineSlide extends Chrome { layout: 'timeline'; events: TimelineEvent[] }
export interface ComparisonSide { label: string; title: string; items: string[]; color?: ColorName; icon?: string }
export interface ComparisonSlide extends Chrome {
  layout: 'comparison'; left: ComparisonSide; right: ComparisonSide;
  /** neutral by default; "good-bad" paints the left side red with crosses and the right green with ticks */
  tone?: 'neutral' | 'good-bad';
}
export interface ChartDatum { label: string; value: number; display?: string; highlight?: boolean }
/** A data chart on a slide: a `ChartSpec` (`src/chart/types.ts`) — type, data, title, unit, palette, toggles. */
export type SlideChart = Partial<ChartSpec> & { data: ChartSpec['data'] };
export interface ChartSlide extends Chrome {
  layout: 'chart';
  /** a real chart: {type, data, unit?, stacked?, horizontal?, …} */
  chart?: SlideChart;
  /** the original shape: horizontal bars, one highlighted (still accepted) */
  data?: ChartDatum[]; axis?: string; color?: ColorName;
  insight?: { value: string; label: string; body?: string };
}
/** Two to four charts with an optional KPI row: a one-slide dashboard. */
export interface DashboardSlide extends Chrome {
  layout: 'dashboard';
  charts: (SlideChart & { title?: string })[];
  kpis?: KpiItem[];
}
export interface MatrixItem { id: string; row: string; col: string; label: string; color?: ColorName }
export interface MatrixSlide extends Chrome {
  layout: 'matrix'; rows: string[]; cols: string[]; x_label?: string; items: MatrixItem[];
}
export interface CodeSlide extends Chrome { layout: 'code'; code: string; file?: string; size?: number; notes?: string[] }
export interface QuoteSlide extends Chrome { layout: 'quote'; quote: string; author?: string; role?: string }
export interface ClosingSlide extends Chrome {
  layout: 'closing'; items?: { title: string; body?: string }[]; byline?: string;
  /** call to action: a filled button-like pill under the title */
  cta?: string;
}
/** One number that carries the slide. */
export interface MetricSlide extends Chrome {
  layout: 'metric'; value: string; label: string; body?: string; color?: ColorName;
  /** 0..100: a progress bar under the number */
  progress?: number;
  /** supporting facts on the right */
  points?: string[];
}
export interface BulletsSlide extends Chrome {
  layout: 'bullets'; points: string[];
  /** a highlighted box on the right */
  callout?: { title: string; body?: string; kind?: 'info' | 'success' | 'warning' | 'danger'; icon?: string };
}
export interface StepItem { title: string; body?: string; icon?: string; color?: ColorName }
/** Numbered steps down the slide, icon on the left, detail on the right. */
export interface StepsSlide extends Chrome { layout: 'steps'; steps: StepItem[]; color?: ColorName }
export interface RoadmapItem { lane: string; phase: string; title: string; color?: ColorName; status?: 'done' | 'now' | 'next' | 'later' }
/** Phases across, lanes down; each item sits in its (lane, phase) cell. */
export interface RoadmapSlide extends Chrome { layout: 'roadmap'; phases: string[]; lanes: string[]; items: RoadmapItem[] }
/** Options weighed: pros and cons and a verdict. */
export interface TradeoffSlide extends Chrome {
  layout: 'tradeoff'; option?: string; pros: string[]; cons: string[]; verdict?: string; verdict_color?: ColorName;
}
export interface Person { name: string; role?: string; body?: string; initials?: string; color?: ColorName; image?: string }
export interface TeamSlide extends Chrome { layout: 'team'; people: Person[] }
/** A picture (or a placeholder frame) with a caption panel. */
export interface ImageSlide extends Chrome {
  layout: 'image'; image?: string; caption?: string; body?: string; points?: string[]; side?: 'left' | 'right';
}
/** A real Plota diagram on the slide: Mermaid source, or a diagram document ({nodes, edges}). */
export interface DiagramSlide extends Chrome {
  layout: 'diagram'; mermaid?: string; diagram?: Record<string, unknown>;
  /** notes panel on the right */
  points?: string[];
  /** paint the diagram in the deck theme (default true) */
  restyle?: boolean;
}

export type SlideSpec =
  | CoverSlide | SectionSlide | AgendaSlide | StatementSlide | KpisSlide | CardsSlide | ProcessSlide
  | ArchitectureSlide | SequenceSlide | TableSlide | TimelineSlide | ComparisonSlide | ChartSlide
  | MatrixSlide | CodeSlide | QuoteSlide | ClosingSlide
  | MetricSlide | BulletsSlide | StepsSlide | RoadmapSlide | TradeoffSlide | TeamSlide | ImageSlide | DiagramSlide
  | DashboardSlide;

export type LayoutName = SlideSpec['layout'];

export interface DeckSpec {
  /** brand kit tokens over the theme (a whole kit or a patch, see brand.ts) */
  brand?: Record<string, unknown>;
  /** a theme id from `THEME_IDS` (default `aero`) */
  theme?: string;
  /** token overrides on the chosen theme (camelCase or the original snake_case keys) */
  theme_overrides?: Record<string, unknown>;
  themeOverrides?: Record<string, unknown>;
  meta?: DeckMeta;
  /** the transition of every slide that names none (default: a fade in the presenter, none in .pptx) */
  transition?: SlideTransitionName;
  slides: SlideSpec[];
}

// ───────────────────────────────────────────────────────── theme

export type AccentRole = 'primary' | 'ink' | 'accent' | 'teal' | 'blue' | 'violet' | 'amber' | 'red' | 'green' | 'mute';

export interface DeckTheme {
  id: string;
  label: string;
  bg: string; frame: string; surface: string;
  ink: string; text: string; mute: string; line: string;
  primary: string; onAccent: string;
  radius: number;
  fontHead: string; fontBody: string; fontMono: string;
  accents: Record<AccentRole, string>;
  tints: Record<AccentRole, string>;
  darkBg: string; darkSurface: string; darkLine: string;
  darkInk: string; darkText: string; darkMute: string;
  darkAccent: string;
  codeBg: string; codeText: string; codeMute: string;
  chartNeutral: string;
  /** five steps, low → high, for the matrix layout */
  heat: string[];
  /** lighter accents for coloured text on a dark content background */
  textAccents?: Record<AccentRole, string>;
  /** brand logo (data URI), drawn in the footer of content slides — themes imported from PowerPoint */
  logo?: string;
  /** full-bleed picture behind light slides (data URI) */
  bgImage?: string;
  /** full-bleed picture behind dark slides (cover, section, quote, closing), under a scrim */
  darkBgImage?: string;
  // ── per-layout tweaks (all optional; the defaults are the original look)
  /** the decoration on cover, section and closing slides */
  motif?: 'rings' | 'grid' | 'bars' | 'arc' | 'none';
  /** the coloured rule across the top of content slides (default true) */
  topRule?: boolean;
  /** weight of slide titles (default 900) */
  titleWeight?: number;
  /** default card style for the cards layout */
  cardStyle?: CardStyle;
  /** shadows on cards, tiles and nodes (default true) */
  shadow?: boolean;
  /** the brand kit this theme was made from: chrome, tables, badges, dividers and logos read its tokens */
  brand?: import('./brand.ts').BrandKit;
}

// ───────────────────────────────────────────────────────── lint

export type LintCode = 'OVERFLOW' | 'OFFSLIDE' | 'OVERLAP' | 'TINY' | 'CONTRAST' | 'ICON' | 'SPEC'
  // spec validation (spec.ts): an unknown or undrawn field, a wrong type, an unknown value, too many items, items dropped
  | 'FIELD' | 'TYPE' | 'VALUE' | 'LIMIT' | 'DROPPED'
  // what geometry cannot show (lint.ts): a word wider than its box
  | 'WORDBREAK'
  // connectors (lint.ts): one drawn through a box, or through a label
  | 'LINKBOX' | 'LINKTEXT';

export interface LintIssue {
  /** 1-based slide number */
  page: number;
  code: LintCode;
  /** errors fail the build (`plota deck` exits 1); warnings are design advice */
  severity: 'error' | 'warning';
  message: string;
  /** the first characters of the text concerned */
  text?: string;
  /** the field concerned, from the slide: `points[6]`, `nodes[2].at` */
  path?: string;
  /** what to change, with an example */
  fix?: string;
}
