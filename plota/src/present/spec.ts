/**
 * Deck spec validation, driven by the field types in `LAYOUT_CATALOG`.
 *
 * Every slide is walked against its layout's shape: unknown fields (with the
 * closest valid one), wrong types, enum values, nested shapes (nodes, links,
 * zones, steps, rows, chart, people…), list limits and fields the layout does
 * not draw. Nothing is dropped or ignored without a word:
 *
 *   - an error is something that would crash the build or lose content (a
 *     list given as text, a missing required field, a 7th section point);
 *     the build refuses with `DeckSpecError`;
 *   - a warning is something the deck survives (a misspelt field, an
 *     unknown colour role, too many items to read well); it is reported with
 *     the lint issues.
 *
 * Each issue says the problem, where (slide, field path) and the fix, with an
 * example: the CLI prints it, the MCP server returns it as
 * `{slide, path, code, message, fix}`, the editor shows it.
 */
import { CHROME_FIELDS, DECK_SHAPE, LAYOUT_CATALOG, UNIVERSAL, type Shape, type Ty } from './catalog.ts';
import type { LayoutName, LintCode } from './types.ts';
import { CHART_TYPES } from '../chart/types.ts';
import { resolveChartType } from '../chart/data.ts';

export interface SpecIssue {
  /** 1-based slide number; 0 for the deck itself */
  slide: number;
  /** the field, from the slide: `points[6]`, `nodes[2].at`, `chart.type` */
  path: string;
  code: LintCode;
  severity: 'error' | 'warning';
  message: string;
  fix: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const absent = (v: unknown): boolean => v === undefined || v === null || v === '';
const q = (s: string): string => JSON.stringify(s);

const ROLES = ['primary', 'accent', 'ink', 'teal', 'blue', 'violet', 'amber', 'red', 'green', 'mute'];

/** Edit distance, for "did you mean". */
function lev(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

/** Field names agents reach for, and what each layout calls them. */
const SYNONYMS: Record<string, string[]> = {
  bullets: ['points'], bullet_points: ['points'], bulletpoints: ['points'], list: ['points', 'items'], lines: ['points', 'code'],
  items: ['points', 'steps', 'events', 'people', 'nodes', 'kpis', 'charts'], points: ['items', 'notes'],
  cards: ['items'], kpi: ['items', 'kpis'], metrics: ['items', 'kpis'], stats: ['items', 'kpis'], tiles: ['items'],
  heading: ['title'], header: ['title'], headline: ['title'], subheading: ['subtitle'], subhead: ['subtitle'], subtext: ['subtitle', 'support'],
  text: ['statement', 'body', 'quote', 'code', 'label'], body: ['support', 'note', 'caption'], description: ['body', 'support', 'sub'],
  desc: ['body', 'sub'], detail: ['body', 'sub'], details: ['body', 'sub'], content: ['points', 'body', 'statement', 'code'],
  message: ['statement'], sentence: ['statement'],
  edges: ['links'], connections: ['links'], arrows: ['links'], groups: ['zones'], boxes: ['nodes'], components: ['nodes'],
  columns: ['header', 'cols'], headers: ['header'], head: ['header'], cells: ['rows'], data: ['rows', 'chart', 'data'], body_rows: ['rows'],
  members: ['people'], team: ['people'], persons: ['people'], speakers: ['people'], actors: ['participants'], parties: ['participants'],
  milestones: ['events'], dates: ['events'], stages: ['steps'], phases: ['steps', 'phases'], tasks: ['items', 'steps'],
  by: ['author', 'byline'], source: ['author', 'badge'], who: ['author'], attribution: ['author'],
  speaker: ['speaker_notes'], speakernotes: ['speaker_notes'], presenter_notes: ['speaker_notes'], note: ['notes', 'note'],
  button: ['cta'], ask: ['cta'], call_to_action: ['cta'], next_steps: ['items'],
  image_url: ['image'], src: ['image'], url: ['image'], picture: ['image'], photo: ['image'], img: ['image'],
  lang: ['file'], language: ['file'], filename: ['file'], snippet: ['code'], source_code: ['code'],
  summary: ['takeaway'], conclusion: ['takeaway'], so_what: ['takeaway'], footer: ['takeaway', 'meta.footer'],
  label: ['kicker', 'label'], tag: ['badge', 'tag'], pill: ['badge'], eyebrow: ['kicker'], overline: ['kicker'],
  colour: ['color'], theme_color: ['color'], kind: ['kind', 'style'], variant: ['style', 'variant'], type: ['type', 'kind'],
  title: ['meta.title', 'label'], slide: ['slides'], pages: ['slides', 'pages'],
  advantages: ['pros'], disadvantages: ['cons'], recommendation: ['verdict'], decision: ['verdict'],
  number: ['value', 'number'], figure: ['value'], amount: ['value'], stat: ['value'],
  diagram_source: ['mermaid'], mermaid_code: ['mermaid'], graph: ['mermaid', 'diagram'],
  callouts: ['callout'], highlight: ['callout', 'highlight'],
};

const norm = (k: string): string => k.toLowerCase().replace(/([a-z])([A-Z])/g, '$1_$2').replace(/[-\s]+/g, '_');

/** The valid field closest to `key`: a known synonym, a casing variant, or a small misspelling. */
export function closest(key: string, valid: readonly string[]): string | undefined {
  const k = key.toLowerCase();
  for (const s of SYNONYMS[k] ?? SYNONYMS[norm(key)] ?? []) if (valid.includes(s) && s !== key) return s;
  const n = norm(key).replace(/_/g, '');
  const same = valid.find((v) => v.toLowerCase().replace(/_/g, '') === n);
  if (same) return same;
  let best: string | undefined;
  let bd = Infinity;
  for (const v of valid) {
    const d = lev(k, v.toLowerCase());
    if (d < bd) { bd = d; best = v; }
  }
  if (best && bd <= Math.max(1, Math.min(3, Math.floor(key.length / 3)))) return best;
  // a misspelt synonym: "bulets" → bullets → points
  if (key.length >= 5) {
    for (const [w, to] of Object.entries(SYNONYMS)) {
      if (w.length >= 5 && lev(k, w) === 1) { const hit = to.find((x) => valid.includes(x)); if (hit) return hit; }
    }
  }
  return undefined;
}

// ───────────────────────────────────────── examples for the fixes

function example(t: Ty, depth = 0): string {
  switch (t.k) {
    case 'text': return '"…"';
    case 'num': return '1';
    case 'bool': return 'true';
    case 'color': return '"accent"';
    case 'charttype': return '"bar"';
    case 'grid': return '[0, 1, 3, 1]';
    case 'any': return '{…}';
    case 'enum': return q(t.v[0]);
    case 'or': return example(t.of[0], depth);
    case 'list': return t.of.k === 'text' ? '["…", "…"]' : `[${example(t.of, depth + 1)}]`;
    case 'obj': {
      if (depth > 1) return '{…}';
      const keys = Object.keys(t.f);
      const req = keys.filter((x) => x.endsWith('!'));
      const pick = (req.length ? req : keys.slice(0, 2)).slice(0, 3);
      return `{${pick.map((x) => `${q(x.replace(/!$/, ''))}: ${example(t.f[x], depth + 1)}`).join(', ')}}`;
    }
  }
}

function describe(t: Ty): string {
  switch (t.k) {
    case 'text': return 'text';
    case 'num': return 'a number';
    case 'bool': return 'true or false';
    case 'color': return 'a colour role or #hex';
    case 'charttype': return 'a chart type';
    case 'grid': return '[column, row, colSpan?, rowSpan?]';
    case 'any': return 'a value';
    case 'enum': return t.v.map((x) => q(x)).join(' | ');
    case 'or': return t.of.map(describe).join(' or ');
    case 'list': return t.of.k === 'text' ? 'a list of text' : t.of.k === 'obj' ? 'a list of objects' : 'a list';
    case 'obj': return 'an object';
  }
}

const kindOf = (v: unknown): string => (Array.isArray(v) ? 'a list' : v === null ? 'null' : typeof v === 'object' ? 'an object' : typeof v === 'string' ? 'text' : `a ${typeof v}`);

/** `nodes` → `node`, `people` → `person`: "node 2 needs …" */
function singular(list: string): string {
  if (list === 'people') return 'person';
  if (list === 'kpis') return 'KPI';
  if (list.endsWith('ies')) return `${list.slice(0, -3)}y`;
  return list.endsWith('s') ? list.slice(0, -1) : list;
}

// ───────────────────────────────────────── the walk

interface Ctx {
  slide: number;
  /** "slide 3 (bullets)" */
  at: string;
  out: SpecIssue[];
}

function push(c: Ctx, code: LintCode, severity: 'error' | 'warning', path: string, message: string, fix: string): void {
  c.out.push({ slide: c.slide, path, code, severity, message: `${c.at} ${message}`, fix });
}

/** "points[2]" for messages: `node 3` reads better than `nodes[2]` when the item is the subject */
function label(path: string): string {
  const m = /(?:^|\.)([a-z_]+)\[(\d+)\]$/i.exec(path);
  return m ? `${path.slice(0, m.index + (m[0].startsWith('.') ? 1 : 0))}${singular(m[1])} ${Number(m[2]) + 1}`.replace(/^\./, '') : `"${path}"`;
}

/** `"points": ["…"]` for a field, `"points": [ …, "…" ]` for an item of a list */
const fx = (t: Ty, path: string, key: string): string => (/\]$/.test(path) ? `each item of "${key}" is ${describe(t)}: "${key}": [${example(t)}, …]` : `"${key}": ${example(t)}`);

const GRID_FIX = 'give "at": [column, row, colSpan?, rowSpan?] on the 12×6 grid, e.g. [0, 1, 3, 1]';

function checkValue(c: Ctx, v: unknown, t: Ty, path: string, key: string): void {
  if (v === undefined || v === null) return;
  switch (t.k) {
    case 'any': return;
    case 'text':
      if (typeof v === 'string' || typeof v === 'number') return;
      if (typeof v === 'boolean') { push(c, 'TYPE', 'warning', path, `${label(path)} is ${v}, expected text (it is drawn as the word "${v}")`, `write it as text: "${key}": "…"`); return; }
      push(c, 'TYPE', 'error', path, `${label(path)} is ${kindOf(v)}, expected text (it would be drawn as "[object Object]" or crash)`, `${fx(t, path, key)}${Array.isArray(v) && !/\]$/.test(path) ? ' (join several lines with "\\n")' : ''}`);
      return;
    case 'num':
      if (typeof v === 'number' && Number.isFinite(v)) return;
      if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return;
      push(c, 'TYPE', 'error', path, `${label(path)} is ${kindOf(v)} ${JSON.stringify(v).slice(0, 30)}, expected a number`, fx(t, path, key));
      return;
    case 'bool':
      if (typeof v === 'boolean') return;
      push(c, 'TYPE', 'warning', path, `${label(path)} is ${kindOf(v)}, expected true or false`, `"${key}": true`);
      return;
    case 'color': {
      if (typeof v !== 'string') { push(c, 'TYPE', 'warning', path, `${label(path)} is ${kindOf(v)}, expected a colour`, `"${key}": "accent" (a role: ${ROLES.join(', ')}; or "#RRGGBB")`); return; }
      const s = v.trim().toLowerCase();
      if (ROLES.includes(s) || /^#[0-9a-f]{3,8}$/i.test(s) || /^(rgb|hsl)a?\(/.test(s)) return;
      const near = ROLES.find((r) => lev(s, r) <= 2);
      if (near) push(c, 'VALUE', 'warning', path, `${label(path)} "${v}" is not a colour role: did you mean "${near}"?`, `"${key}": "${near}" (roles: ${ROLES.join(', ')}; or "#RRGGBB")`);
      return;
    }
    case 'enum':
      if (typeof v === 'string' && t.v.includes(v)) return;
      {
        const near = typeof v === 'string' ? closest(v, t.v) : undefined;
        push(c, 'VALUE', 'warning', path, `${label(path)} is ${JSON.stringify(v).slice(0, 40)}, not one of ${t.v.join(' | ')}${near ? `: did you mean "${near}"?` : ''} (the default is used)`, `"${key}": "${near ?? t.v[0]}"`);
      }
      return;
    case 'charttype':
      if (typeof v === 'string' && resolveChartType(v)) return;
      {
        const near = typeof v === 'string' ? closest(v, CHART_TYPES) : undefined;
        push(c, 'VALUE', 'warning', path, `${label(path)} ${JSON.stringify(v).slice(0, 40)} is not a chart type${near ? `: did you mean "${near}"?` : ''} (the type is guessed from the data)`, `"type": "${near ?? 'bar'}" (${CHART_TYPES.join(', ')})`);
      }
      return;
    case 'grid':
      if (Array.isArray(v) && v.length >= 2 && v.length <= 4 && v.every((x) => typeof x === 'number' && Number.isFinite(x))) return;
      push(c, 'TYPE', 'error', path, `${label(path.replace(/\.at$/, ''))} needs "at": [column, row, colSpan?, rowSpan?] on the 12×6 grid, e.g. [0, 1, 3, 1] (got ${JSON.stringify(v).slice(0, 30)})`, GRID_FIX);
      return;
    case 'or': {
      const tries = t.of.map((b) => {
        const sub: Ctx = { ...c, out: [] };
        checkValue(sub, v, b, path, key);
        return sub.out;
      });
      const ok = tries.find((x) => !x.length) ?? tries.find((x) => !x.some((i) => i.severity === 'error'));
      if (ok) { c.out.push(...ok); return; }
      push(c, 'TYPE', 'error', path, `${label(path)} is ${kindOf(v)}, expected ${describe(t)}`, fx(t, path, key));
      return;
    }
    case 'list': {
      if (!Array.isArray(v)) {
        push(c, 'TYPE', 'error', path, `${label(path)} is ${kindOf(v)}, expected a list`, fx(t, path, key));
        return;
      }
      const name = path.replace(/^.*\./, '').replace(/\[\d+\]$/, '');
      if (t.max !== undefined && v.length > t.max) {
        push(c, 'DROPPED', 'error', path, `"${path}" has ${v.length} ${name}, at most ${t.max} are drawn: ${v.length - t.max} would be dropped`, `keep ${t.max} ${name} and move the rest to another slide`);
      } else if (t.warn !== undefined && v.length > t.warn) {
        push(c, 'LIMIT', 'warning', path, `"${path}" has ${v.length} ${name}: past ${t.warn} the slide is crowded and the text shrinks`, `keep ${t.warn} or fewer ${name}, or split the slide in two`);
      }
      v.forEach((item, i) => checkValue(c, item, t.of, `${path}[${i}]`, key));
      return;
    }
    case 'obj': {
      if (!isObj(v)) {
        push(c, 'TYPE', 'error', path, `${label(path)} is ${kindOf(v)}${typeof v === 'string' ? ` ("${v.slice(0, 30)}")` : ''}, expected an object`, fx(t, path, key));
        return;
      }
      checkObject(c, v, t.f, path);
    }
  }
}

/** The keys of a shape without the `!` marks. */
const keysOf = (shape: Shape): string[] => Object.keys(shape).map((k) => k.replace(/!$/, ''));

function checkObject(c: Ctx, v: Record<string, unknown>, shape: Shape, path: string, skipUnknown?: (k: string) => boolean): void {
  const valid = keysOf(shape);
  const prefix = path ? `${path}.` : '';
  for (const [k, t] of Object.entries(shape)) {
    const key = k.replace(/!$/, '');
    if (k.endsWith('!') && absent(v[key])) {
      if (t.k === 'grid') push(c, 'SPEC', 'error', `${prefix}${key}`, `${label(path)} needs "at": [column, row, colSpan?, rowSpan?] on the 12×6 grid, e.g. [0, 1, 3, 1]`, GRID_FIX);
      else push(c, 'SPEC', 'error', `${prefix}${key}`, `${label(path)} needs "${key}"`, `add "${key}": ${example(t)}`);
      continue;
    }
    checkValue(c, v[key], t, `${prefix}${key}`, key);
  }
  for (const k of Object.keys(v)) {
    if (valid.includes(k) || skipUnknown?.(k)) continue;
    const near = closest(k, valid);
    push(c, 'FIELD', 'warning', `${prefix}${k}`, `${path ? `${label(path)} ` : ''}has unknown field "${k}" (ignored)${near ? `: did you mean "${near}"?` : ''}`,
      near ? `rename it: "${near}": ${example(shape[near] ?? shape[`${near}!`])}` : `remove it; valid fields: ${valid.join(', ')}`);
  }
}

// ───────────────────────────────────────── slides and decks

/** Everything a layout reads, merged: universal, chrome, its own fields (its own win). */
export function slideShape(layout: LayoutName): Shape {
  const info = LAYOUT_CATALOG[layout];
  const chrome: Shape = {};
  for (const f of CHROME_FIELDS) chrome[f] = f === 'takeaway_color' ? { k: 'color' } : { k: 'text' };
  return { ...UNIVERSAL, ...chrome, ...info.shape };
}

const NOT_DRAWN_FIX: Partial<Record<LayoutName, string>> = {
  statement: 'put the sentence in "statement", a label in "kicker", the detail in "support"; "name" names the page',
  quote: 'put the words in "quote", the person in "author" and "role"',
  cover: 'the cover draws title, subtitle, kicker, byline and image',
  section: 'a section draws number, title, subtitle and points',
  closing: 'the closing draws title, cta, items and byline',
  agenda: 'the agenda draws kicker, title, subtitle and items',
};

/** Check one slide; `n` is 1-based. */
export function checkSlide(s: unknown, n: number): SpecIssue[] {
  const out: SpecIssue[] = [];
  const c: Ctx = { slide: n, at: `slide ${n}`, out };
  if (!isObj(s)) {
    push(c, 'TYPE', 'error', '', `is ${kindOf(s)}, expected an object {layout, …}`, 'write each slide as {"layout": "bullets", "title": "…", "points": ["…"]}');
    return out;
  }
  const layout = s.layout;
  if (typeof layout !== 'string' || !(layout in LAYOUT_CATALOG)) {
    const names = Object.keys(LAYOUT_CATALOG);
    const near = typeof layout === 'string' ? closest(layout, names) : undefined;
    out.push({
      slide: n, path: 'layout', code: 'SPEC', severity: 'error',
      message: `slide ${n}: unknown layout "${String(layout)}"${near ? `: did you mean "${near}"?` : ''} (expected ${names.join(' | ')})`,
      fix: `"layout": "${near ?? 'bullets'}"`,
    });
    return out;
  }
  const L = layout as LayoutName;
  const info = LAYOUT_CATALOG[L];
  c.at = `slide ${n} (${L})`;
  const shape = slideShape(L);
  for (const f of info.required) {
    const list = f.endsWith('[]');
    const key = list ? f.slice(0, -2) : f;
    const v = s[key];
    if (list ? !Array.isArray(v) || !v.length : absent(v)) {
      if (list && v !== undefined && !Array.isArray(v)) continue; // the type check says it better
      push(c, 'SPEC', 'error', key, `needs "${key}"${list ? ' (a non-empty list)' : ''}`, `add "${key}": ${example(shape[key] ?? { k: 'text' })}`);
    }
  }
  const drawn = new Set<string>(info.chrome ?? CHROME_FIELDS);
  checkObject(c, s, shape, '', undefined);
  // chrome a layout does not draw: valid elsewhere, silently lost here
  for (const f of CHROME_FIELDS) {
    if (absent(s[f]) || drawn.has(f) || f in info.shape) continue;
    push(c, 'FIELD', 'warning', f, `does not draw "${f}" (ignored)`, NOT_DRAWN_FIX[L] ?? `remove "${f}"`);
  }
  // notes: a string is speaker notes everywhere; a list is a side panel on three layouts only
  if (Array.isArray(s.notes) && !['code', 'architecture', 'sequence'].includes(L)) {
    push(c, 'TYPE', 'warning', 'notes', 'has "notes" as a list: only code, architecture and sequence draw a notes panel (ignored)', '"notes": "what the presenter says" (a string), or move the points to "points"');
  }
  custom(c, L, s);
  return out;
}

/** The checks a type cannot express. */
function custom(c: Ctx, L: LayoutName, s: Record<string, unknown>): void {
  if (L === 'chart' && !(Array.isArray(s.data) && s.data.length) && !(isObj(s.chart) && (isObj(s.chart.data) || Array.isArray(s.chart.data)))) {
    push(c, 'SPEC', 'error', 'chart', 'needs "chart" ({type, data}) or "data" ([{label, value}])', '"chart": {"type": "bar", "data": {"categories": ["Q1", "Q2"], "series": [{"name": "Revenue", "values": [4, 6]}]}}');
  }
  if (L === 'diagram' && !(typeof s.mermaid === 'string' && s.mermaid.trim()) && !isObj(s.diagram) && s.diagram !== 'current') {
    push(c, 'SPEC', 'error', 'mermaid', 'needs "mermaid" (source text) or "diagram" (a document)', '"mermaid": "flowchart LR\\n  A[Client] --> B[API]"');
  }
  if (L === 'architecture') {
    if (s.edges !== undefined && s.links === undefined) {
      push(c, 'FIELD', 'error', 'edges', 'connections go in "links" ([{from, to, label?}]), not "edges"', 'rename "edges" to "links": [{"from": "api", "to": "db", "label": "SQL"}]');
      const i = c.out.findIndex((x) => x.path === 'edges' && x.code === 'FIELD' && x.severity === 'warning');
      if (i >= 0) c.out.splice(i, 1);
    }
    const ids = new Set((Array.isArray(s.nodes) ? s.nodes : []).filter(isObj).map((x) => x.id).filter((x): x is string => typeof x === 'string'));
    (Array.isArray(s.links) ? s.links : []).forEach((l, j) => {
      if (!isObj(l)) return;
      for (const end of ['from', 'to'] as const) {
        if (absent(l[end])) continue;
        if (typeof l[end] !== 'string' || !ids.has(l[end] as string)) {
          const near = typeof l[end] === 'string' ? closest(l[end] as string, [...ids]) : undefined;
          push(c, 'SPEC', 'error', `links[${j}].${end}`, `link ${j + 1}: "${end}" must name a node id (got ${JSON.stringify(l[end])})${near ? `: did you mean "${near}"?` : ''}`, `node ids: ${[...ids].join(', ') || '(none)'}`);
        }
      }
    });
  }
  if (L === 'table' && Array.isArray(s.header) && Array.isArray(s.rows)) {
    const cols = s.header.length;
    s.rows.forEach((row, i) => {
      // a row is its cells, or {cells, status}
      const r = Array.isArray(row) ? row : isObj(row) && Array.isArray(row.cells) ? row.cells : undefined;
      if (!r) return;
      if (r.length > cols) push(c, 'DROPPED', 'error', `rows[${i}]`, `row ${i + 1} has ${r.length} cells but the header has ${cols}: the extra cells have no column`, `give every row ${cols} cells, or add a header for the extra column`);
      else if (r.length < cols) push(c, 'LIMIT', 'warning', `rows[${i}]`, `row ${i + 1} has ${r.length} cells, the header ${cols}: the last ${cols - r.length} column(s) stay empty`, `give every row ${cols} cells; "" marks an empty cell on purpose`);
    });
    if (Array.isArray(s.widths) && s.widths.length && s.widths.length !== cols) {
      push(c, 'VALUE', 'warning', 'widths', `"widths" has ${s.widths.length} entries for ${cols} columns (ignored: the columns are equal)`, `one relative width per column, e.g. "widths": [${Array.from({ length: cols }, (_, i) => (i ? 1 : 2)).join(', ')}]`);
    }
  }
}

/** Check a whole deck: the deck keys, then every slide. */
export function checkDeck(raw: Record<string, unknown>): SpecIssue[] {
  const out: SpecIssue[] = [];
  const c: Ctx = { slide: 0, at: 'deck', out };
  const valid = keysOf(DECK_SHAPE);
  for (const k of Object.keys(raw)) {
    if (valid.includes(k)) continue;
    const near = closest(k, [...valid, 'meta.title', 'meta.footer']);
    push(c, 'FIELD', 'warning', k, `has unknown field "${k}" (ignored)${near ? `: did you mean "${near}"?` : ''}`,
      near?.startsWith('meta.') ? `"meta": {"${near.slice(5)}": ${JSON.stringify(raw[k]).slice(0, 40)}}` : near ? `rename it to "${near}"` : `valid fields: ${valid.join(', ')}`);
  }
  if (raw.meta !== undefined) checkValue(c, raw.meta, (DECK_SHAPE.meta), 'meta', 'meta');
  if (raw.transition !== undefined) checkValue(c, raw.transition, DECK_SHAPE.transition, 'transition', 'transition');
  (raw.slides as unknown[]).forEach((s, i) => out.push(...checkSlide(s, i + 1)));
  return out;
}

// ───────────────────────────────────────── how full is a slide

export interface SlideFill {
  /** the counted list: "points", "items a side", "lines" */
  label: string;
  used: number;
  full: number;
  /** under ~40% of the full-size capacity and nothing else fills the slide: what to add */
  sparse?: string;
}

const lenAt = (s: Record<string, unknown>, path: string): number => {
  if (path === 'code') return typeof s.code === 'string' ? s.code.replace(/\n+$/, '').split('\n').length : 0;
  const v = path.split('.').reduce<unknown>((o, k) => (isObj(o) ? o[k] : undefined), s);
  return Array.isArray(v) ? v.length : 0;
};

/** The slide's main list against its full-size capacity (`LAYOUT_CATALOG[layout].capacity`). */
export function slideFill(s: unknown): SlideFill | undefined {
  if (!isObj(s) || typeof s.layout !== 'string' || !(s.layout in LAYOUT_CATALOG)) return undefined;
  const cap = LAYOUT_CATALOG[s.layout as LayoutName].capacity;
  if (!cap) return undefined;
  const used = Math.max(...cap.path.split('|').map((p) => lenAt(s, p)));
  const fill: SlideFill = { label: cap.label, used, full: cap.full };
  // a takeaway, a callout or a side panel fills what the list leaves
  const filled = !absent(s.takeaway) || isObj(s.callout) || (Array.isArray(s.notes) && s.notes.length > 0) || (Array.isArray(s.points) && cap.path !== 'points' && s.points.length > 0)
    || (s.layout === 'tradeoff' && !absent(s.verdict)) || (s.layout === 'process' && !absent(s.note));
  if (cap.sparse && used > 0 && used / cap.full < 0.4 && !filled) fill.sparse = cap.sparse;
  return fill;
}

/** "points 4/9", with " · sparse: add …" when the slide looks empty. */
export function fillText(f: SlideFill | undefined): string {
  if (!f || !f.used) return '';
  return ` · ${f.label} ${f.used}/${f.full}${f.sparse ? ` · sparse: ${f.sparse}` : ''}`;
}
