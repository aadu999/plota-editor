/**
 * Outline mode: title + audience + goal + a list of points becomes a deck
 * spec, the layout of every slide picked from the shape of its point.
 *
 *   { title, audience?, goal?, points: [...], next_steps?, cta? }
 *
 * A point is a string or an object:
 *   - "# Chapter"                      → section divider (numbered)
 *   - "> Quote — Author"               → quote
 *   - "42% fewer incidents after X"    → metric (a number leads the sentence)
 *   - "Title: a -> b -> c"             → process (three or more arrows' parts)
 *   - "Title: a; b; c"                 → bullets, or cards when items read "Head - body"
 *   - any other sentence               → statement
 *   - {title, points|bullets, callout?} → bullets; {kpis} → kpis; {value,label} → metric;
 *     {steps} → steps or process; {events} → timeline; {phases,lanes,items} → roadmap;
 *     {data} → chart; {pros,cons} → tradeoff; {before,after} → comparison;
 *     {people} → team; {mermaid|diagram} → diagram; {header,rows} → table;
 *     {code} → code; {image} → image; {quote} → quote; {items} → cards;
 *     {layout, …} is taken as a finished slide.
 * Every point may carry `notes` (speaker notes). The deck opens with a cover
 * (goal as subtitle, audience as kicker), lists the chapters on an agenda when
 * there are two or more, and closes on the next steps.
 */
import type { DeckSpec, LayoutName, SlideSpec } from './types.ts';
import { closest, slideShape, type SpecIssue } from './spec.ts';
import { LAYOUT_CATALOG } from './catalog.ts';

export type OutlinePoint = string | Record<string, unknown>;

export interface DeckOutline {
  title: string;
  subtitle?: string;
  /** who the deck is for: shown on the cover, steers nothing else */
  audience?: string;
  /** what the audience should think or do afterwards: the cover subtitle and the closing */
  goal?: string;
  theme?: string;
  footer?: string;
  byline?: string;
  points: OutlinePoint[];
  /** "Title | detail" strings or {title, body}: the closing slide's items (≤ 4) */
  next_steps?: (string | { title: string; body?: string })[];
  /** the ask, a short imperative: a button on the closing slide */
  cta?: string;
  /** closing slide title (default "Next steps", or the goal) */
  closing?: string;
  /** false: no agenda slide */
  agenda?: boolean;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** An outline (not a slide list): an object with `points` and no `slides`. */
export function isOutline(v: unknown): v is DeckOutline {
  return isObj(v) && Array.isArray(v.points) && !('slides' in v);
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const list = (v: unknown): string[] | undefined =>
  (Array.isArray(v) && v.length ? v.map((x) => (typeof x === 'string' ? x : isObj(x) ? String(x.title ?? x.text ?? '') : String(x))).filter(Boolean) : undefined);

/** "Head - body", "Head — body", "Head | body", "Head: body" → [head, body]. */
function headBody(s: string): [string, string | undefined] {
  const m = /^(.{2,48}?)\s*(?:\s[-–—]\s|\s?\|\s|:\s)(.+)$/.exec(s);
  return m ? [m[1].trim(), m[2].trim()] : [s, undefined];
}

const NUMBER_LED = /^((?:~|≈|\+|-)?[$€£]?\d[\d.,]*(?:\s?(?:%|x|×|k|K|M|B|bn|ms|s|h|d|days|hrs|pts|pp)|\s(?:percent|thousand|million|billion|trillion))?\+?)\s+(.{3,})$/;
/** A figure worth a slide of its own: it has a unit, a currency, a sign or thousands. A bare count or a year ("3 teams…", "2024 was…") opens a sentence. */
const MEASURED = /[^\d\s]/;
/** "1. ", "2) ": the line's place in a list, not a figure. */
const LIST_NUMBER = /^\d{1,2}[.)]\s+(?=\S)/;
const ICONS = ['bolt', 'shield', 'chart', 'users', 'cogs', 'rocket', 'target', 'lightbulb'];

function fromString(raw: string, chapter: () => number): SlideSpec {
  const s = raw.trim().replace(LIST_NUMBER, '');
  let m = /^#{1,3}\s*(.+)$/.exec(s);
  if (m) return { layout: 'section', number: chapter(), title: m[1] };
  m = /^>\s*(.+?)(?:\s+[—–-]{1,2}\s+([^—–-]+))?$/.exec(s);
  if (m) return { layout: 'quote', quote: m[1].replace(/^["“]|["”]$/g, ''), ...(m[2] ? { author: m[2].trim() } : {}) };
  const colon = /^([^:]{3,90}):\s+(.+)$/.exec(s);
  const head = colon?.[1];
  const tail = colon?.[2] ?? s;
  const arrows = tail.split(/\s*(?:->|→|=>)\s*/).filter(Boolean);
  if (arrows.length >= 3 && arrows.length <= 6) {
    return { layout: 'process', title: head ?? s, steps: arrows.map((a, i) => ({ title: headBody(a)[0], body: headBody(a)[1], color: i === arrows.length - 1 ? 'accent' : 'primary' })) } as SlideSpec;
  }
  const parts = colon ? tail.split(/\s*;\s*/).filter(Boolean) : [];
  if (head && parts.length >= 2) {
    const pairs = parts.map(headBody);
    if (pairs.every(([, b]) => b) && parts.length <= 8) {
      return { layout: 'cards', title: head, items: pairs.map(([t, b], i) => ({ title: t, body: b, icon: ICONS[i % ICONS.length], color: i === 0 ? 'accent' : 'primary' })) };
    }
    return { layout: 'bullets', title: head, points: parts };
  }
  m = NUMBER_LED.exec(s);
  if (m && MEASURED.test(m[1]) && s.length <= 110) {
    const label = m[2].replace(/^[a-z]/, (c) => c.toUpperCase());
    return { layout: 'metric', title: s, value: m[1], label, name: s };
  }
  if (s.length > 160) {
    const sentences = s.split(/(?<=[.!?])\s+/).filter(Boolean);
    if (sentences.length >= 2) return { layout: 'bullets', title: sentences[0].replace(/[.!?]$/, ''), points: sentences.slice(1) };
  }
  return { layout: 'statement', statement: s };
}

/** Point keys the planner reads to pick a layout and turns into other fields. */
const PLANNER_KEYS = ['title', 'text', 'section', 'chapter', 'kpis', 'pros', 'cons', 'before', 'after', 'before_title', 'after_title', 'bullets', 'notes', 'speaker_notes', 'speakerNotes', 'layout'];

/**
 * A point object as a slide: the planner picks the layout from its shape,
 * then every other field the layout takes comes along (`color`, `style`,
 * `cols`, `takeaway`…), so nothing the point says is lost on the way.
 */
function fromObject(o: Record<string, unknown>, chapter: () => number): SlideSpec {
  const s = planObject(o, chapter) as SlideSpec & Record<string, unknown>;
  if (typeof o.layout === 'string') return s;
  if (s.layout in LAYOUT_CATALOG) {
    const shape = slideShape(s.layout as LayoutName);
    for (const [k, v] of Object.entries(o)) {
      if (v === undefined || PLANNER_KEYS.includes(k) || s[k] !== undefined) continue;
      if (k in shape || `${k}!` in shape) s[k] = v;
    }
  }
  return s;
}

/** The fields of a point object that neither the planner nor its layout reads. */
function unusedKeys(o: Record<string, unknown>, s: SlideSpec): string[] {
  if (!(s.layout in LAYOUT_CATALOG)) return [];
  const shape = slideShape(s.layout as LayoutName);
  return Object.keys(o).filter((k) => !PLANNER_KEYS.includes(k) && !(k in shape) && !(`${k}!` in shape) && !['value', 'label', 'body', 'support', 'callout', 'steps', 'events', 'phases', 'lanes', 'items', 'charts', 'chart', 'data', 'people', 'header', 'rows', 'code', 'file', 'image', 'caption', 'quote', 'author', 'role', 'mermaid', 'diagram', 'points', 'insight', 'axis', 'verdict', 'option', 'progress'].includes(k));
}

function planObject(o: Record<string, unknown>, chapter: () => number): SlideSpec {
  const title = str(o.title) ?? str(o.text) ?? '';
  const chrome: Record<string, unknown> = {};
  for (const k of ['kicker', 'subtitle', 'badge', 'takeaway', 'takeaway_color', 'dark', 'name']) if (o[k] !== undefined) chrome[k] = o[k];
  const base = { ...chrome, title };
  if (typeof o.layout === 'string') return { ...o, title: o.title ?? title } as unknown as SlideSpec;
  if (o.section || o.chapter) return { layout: 'section', number: chapter(), title: title || String(o.section ?? o.chapter), points: list(o.points) };
  if (str(o.mermaid) || isObj(o.diagram)) return { ...base, layout: 'diagram', mermaid: str(o.mermaid), diagram: o.diagram as Record<string, unknown> | undefined, points: list(o.points) };
  if (Array.isArray(o.kpis)) return { ...base, layout: 'kpis', items: o.kpis as never, points: list(o.points) };
  if (str(o.value) && str(o.label)) return { ...base, layout: 'metric', value: String(o.value), label: String(o.label), body: str(o.body), progress: o.progress as number | undefined, points: list(o.points) };
  if (Array.isArray(o.steps)) {
    const steps = (o.steps as unknown[]).map((x) => (typeof x === 'string' ? { title: headBody(x)[0], body: headBody(x)[1] } : x as { title: string; body?: string }));
    const long = steps.some((x) => (x.body ?? '').length > 70) || steps.length > 6;
    return long ? { ...base, layout: 'steps', steps } : { ...base, layout: 'process', steps };
  }
  if (Array.isArray(o.events)) return { ...base, layout: 'timeline', events: o.events as never };
  if (Array.isArray(o.phases) && Array.isArray(o.lanes)) return { ...base, layout: 'roadmap', phases: o.phases as string[], lanes: o.lanes as string[], items: (o.items ?? []) as never };
  if (Array.isArray(o.charts)) return { ...base, layout: 'dashboard', charts: o.charts as never, kpis: Array.isArray(o.kpis) ? o.kpis as never : undefined };
  if (o.chart && typeof o.chart === 'object') return { ...base, layout: 'chart', chart: o.chart as never, insight: o.insight as never };
  if (Array.isArray(o.data)) {
    const data = (o.data as { label: string; value: number; highlight?: boolean }[]).slice();
    if (!data.some((d) => d.highlight) && data.length) {
      const top = data.reduce((a, d) => (d.value > a.value ? d : a), data[0]);
      top.highlight = true;
    }
    return { ...base, layout: 'chart', data, axis: str(o.axis), insight: o.insight as never };
  }
  if (Array.isArray(o.pros) || Array.isArray(o.cons)) return { ...base, layout: 'tradeoff', pros: list(o.pros) ?? [], cons: list(o.cons) ?? [], verdict: str(o.verdict), option: str(o.option) };
  if (Array.isArray(o.before) && Array.isArray(o.after)) {
    return {
      ...base, layout: 'comparison',
      left: { label: 'Before', title: str(o.before_title) ?? 'Today', items: list(o.before) ?? [] },
      right: { label: 'After', title: str(o.after_title) ?? 'Target', items: list(o.after) ?? [] },
    };
  }
  if (Array.isArray(o.people)) return { ...base, layout: 'team', people: o.people as never };
  if (Array.isArray(o.header) && Array.isArray(o.rows)) return { ...base, layout: 'table', header: o.header as string[], rows: o.rows as string[][] };
  if (str(o.code)) return { ...base, layout: 'code', code: String(o.code), file: str(o.file) };
  if (str(o.image)) return { ...base, layout: 'image', image: String(o.image), caption: str(o.caption), body: str(o.body), points: list(o.points) };
  if (str(o.quote)) return { layout: 'quote', quote: String(o.quote), author: str(o.author), role: str(o.role) };
  if (Array.isArray(o.items)) {
    const items = (o.items as unknown[]).map((x, i) => (typeof x === 'string'
      ? { title: headBody(x)[0], body: headBody(x)[1], icon: ICONS[i % ICONS.length] }
      : x)) as never;
    return { ...base, layout: 'cards', items };
  }
  const pts = list(o.points) ?? list(o.bullets);
  if (pts) {
    const callout = isObj(o.callout) ? o.callout : str(o.callout) ? { title: String(o.callout) } : undefined;
    return { ...base, layout: 'bullets', points: pts, ...(callout ? { callout: callout as never } : {}) };
  }
  const text = str(o.text) ?? title;
  return { ...chrome, layout: 'statement', statement: text, support: str(o.body) ?? str(o.support) };
}

/** The outline's own fields. */
export const OUTLINE_FIELDS = ['title', 'subtitle', 'audience', 'goal', 'theme', 'footer', 'byline', 'points', 'next_steps', 'cta', 'closing', 'agenda'] as const;

/**
 * The spec an outline becomes, and what in it went unused: unknown outline
 * fields and point fields no layout reads (with the closest valid one).
 */
export function checkOutline(o: DeckOutline): { spec: DeckSpec; issues: SpecIssue[] } {
  const spec = planOutline(o);
  const issues: SpecIssue[] = [];
  const raw = o as unknown as Record<string, unknown>;
  for (const k of Object.keys(raw)) {
    if ((OUTLINE_FIELDS as readonly string[]).includes(k)) continue;
    const near = closest(k, OUTLINE_FIELDS);
    issues.push({
      slide: 0, path: k, code: 'FIELD', severity: 'warning',
      message: `outline has unknown field "${k}" (ignored)${near ? `: did you mean "${near}"?` : ''}`,
      fix: near ? `rename it to "${near}"` : `outline fields: ${OUTLINE_FIELDS.join(', ')}`,
    });
  }
  spec.slides.forEach((s, i) => {
    const r = s as SlideSpec & { _point?: number };
    if (r._point === undefined) return;
    const p = r._point;
    const pt = o.points[p];
    delete r._point;
    if (!isObj(pt) || typeof pt.layout === 'string') return;
    for (const k of unusedKeys(pt, s)) {
      const near = closest(k, [...Object.keys(slideShape(s.layout as LayoutName)).map((x) => x.replace(/!$/, '')), ...PLANNER_KEYS]);
      issues.push({
        slide: i + 1, path: `points[${p}].${k}`, code: 'FIELD', severity: 'warning',
        message: `slide ${i + 1} (${s.layout}, outline point ${p + 1}) has unknown field "${k}" (ignored)${near ? `: did you mean "${near}"?` : ''}`,
        fix: near ? `rename it to "${near}"` : `a ${s.layout} point takes: ${Object.keys(slideShape(s.layout as LayoutName)).map((x) => x.replace(/!$/, '')).filter((x) => !['layout', 'name', 'dark', 'transition', 'advance', 'flow', 'tour', 'speakerNotes'].includes(x)).join(', ')}`,
      });
    }
  });
  return { spec, issues };
}

/** Turn an outline into a deck spec; the layout of each slide follows the shape of its point. */
export function outlineToSpec(o: DeckOutline): DeckSpec {
  const spec = planOutline(o);
  for (const s of spec.slides) delete (s as { _point?: number })._point;
  return spec;
}

function planOutline(o: DeckOutline): DeckSpec {
  let n = 0;
  const chapter = (): number => ++n;
  const body: SlideSpec[] = o.points.map((pt, i) => {
    const slide = typeof pt === 'string' ? fromString(pt, chapter) : isObj(pt) ? fromObject(pt, chapter) : fromString(String(pt), chapter);
    const notes = isObj(pt) ? str(pt.notes) ?? str(pt.speaker_notes) : undefined;
    if (notes) slide.speaker_notes = notes;
    // which point a slide came from, for checkOutline (removed before the spec leaves)
    (slide as { _point?: number })._point = i;
    return slide;
  });
  const slides: SlideSpec[] = [];
  slides.push({
    layout: 'cover', title: o.title, subtitle: o.subtitle ?? o.goal,
    ...(o.audience ? { kicker: `For ${o.audience}` } : {}),
    ...(o.byline ? { byline: o.byline } : {}),
    ...(o.audience || o.goal ? { speaker_notes: [o.audience && `Audience: ${o.audience}.`, o.goal && `Goal: ${o.goal}.`].filter(Boolean).join(' ') } : {}),
  });
  // a bare "# Chapter" drew a dark slide with one line on it: preview the chapter
  // instead, the titles of its slides (up to 4) as the section's points
  body.forEach((s, i) => {
    const sec = s as { layout: string; points?: string[]; subtitle?: string };
    if (sec.layout !== 'section' || sec.points?.length || sec.subtitle) return;
    const titles: string[] = [];
    for (let j = i + 1; j < body.length && body[j].layout !== 'section' && titles.length < 4; j++) {
      const t = body[j] as { title?: unknown; name?: unknown; statement?: unknown };
      const head = str(t.title) ?? str(t.name) ?? str(t.statement);
      if (head) titles.push(head.length > 90 ? `${head.slice(0, 89).replace(/\s+\S*$/, '')}…` : head);
    }
    if (titles.length >= 2) sec.points = titles;
  });
  const chapters = body.filter((s) => s.layout === 'section');
  if (o.agenda !== false && chapters.length >= 2 && chapters.length <= 10) {
    slides.push({ layout: 'agenda', title: 'Agenda', items: chapters.map((c) => String(c.title)) });
  }
  slides.push(...body);
  // every next step is kept: past 4 the closing reports an OVERFLOW, it never drops one silently
  const next = (o.next_steps ?? []).map((x) => (typeof x === 'string' ? { title: headBody(x)[0], body: headBody(x)[1] } : x));
  slides.push({
    layout: 'closing', title: o.closing ?? (next.length || !o.goal ? 'Next steps' : o.goal),
    ...(next.length ? { items: next } : {}), ...(o.cta ? { cta: o.cta } : {}),
  });
  return {
    ...(o.theme ? { theme: o.theme } : {}),
    meta: { title: o.title, footer: o.footer ?? o.title },
    slides,
  };
}
