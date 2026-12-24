/**
 * The field names agents write for a slide's main content, read as the ones the layouts use
 * ("bullets" → "points", "kpis" → "items"). Only where the layout's own field is missing and the
 * word can mean nothing else, so a valid spec is never touched; every change is reported.
 * Misspellings stay errors with a "did you mean" (`spec.ts`). Pure: the CLI, the MCP server and
 * the browser use it.
 */
import { LAYOUT_CATALOG } from './catalog.ts';

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);

/** layout → the list it needs → other words for that list */
const LISTS: Readonly<Record<string, readonly [field: string, words: readonly string[]]>> = {
  bullets: ['points', ['bullets', 'items', 'bullet_points', 'bulletPoints', 'list', 'content']],
  kpis: ['items', ['kpis', 'metrics', 'stats', 'cards', 'tiles']],
  cards: ['items', ['cards', 'tiles']],
  agenda: ['items', ['points', 'topics', 'agenda', 'sections']],
  steps: ['steps', ['items', 'points']],
  process: ['steps', ['items', 'stages', 'phases']],
  timeline: ['events', ['items', 'milestones', 'steps']],
  team: ['people', ['members', 'team', 'items']],
};

/** `input` with those words read as the layout's own fields. The input itself is not changed. */
export function readSpecAliases(input: unknown): { spec: unknown; notes: string[] } {
  const slides = Array.isArray(input) ? input : isRec(input) && Array.isArray(input.slides) ? input.slides : undefined;
  if (!slides) return { spec: input, notes: [] };
  const notes: string[] = [];
  const out = slides.map((s: unknown, i): unknown => {
    if (!isRec(s)) return s;
    const o: Rec = { ...s };
    const say = (from: string, to: string) => { const n = `slide ${i + 1}: read "${from}" as "${to}"`; if (!notes.includes(n)) notes.push(n); };
    if (o.layout === undefined && typeof o.type === 'string' && Object.hasOwn(LAYOUT_CATALOG, o.type)) { o.layout = o.type; delete o.type; say('type', 'layout'); }
    const list = typeof o.layout === 'string' && Object.hasOwn(LISTS, o.layout) ? LISTS[o.layout] : undefined;
    if (list && o[list[0]] === undefined) {
      const word = list[1].find((w) => Array.isArray(o[w]));
      if (word) { o[list[0]] = o[word]; delete o[word]; say(word, list[0]); }
    }
    // a KPI's change: the tile's note line
    for (const key of ['items', 'kpis']) {
      if ((o.layout !== 'kpis' && o.layout !== 'dashboard') || !Array.isArray(o[key])) continue;
      o[key] = (o[key] as unknown[]).map((k) => {
        if (!isRec(k) || k.note !== undefined) return k;
        const word = ['delta', 'change', 'trend'].find((w) => typeof k[w] === 'string' || typeof k[w] === 'number');
        if (!word) return k;
        const { [word]: v, ...rest } = k;
        say(word, 'note');
        return { ...rest, note: String(v) };
      });
    }
    return o;
  });
  if (!notes.length) return { spec: input, notes };
  return { spec: Array.isArray(input) ? out : { ...(input as Rec), slides: out }, notes };
}
