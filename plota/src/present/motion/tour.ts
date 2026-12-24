/**
 * A guided tour of one diagram, read from what the diagram says: the way a
 * person walks an audience through it.
 *
 *   1. the whole picture, named by its parts;
 *   2. each region (a container, a swimlane, a deck zone) in the order the
 *      story reaches it, framed and lit, with what it holds and what it talks to;
 *   3. the key path: the flow in a few beats, each beat its connectors' comets,
 *      captioned by the author's story captions or the labels on the way;
 *   4. back to the whole picture.
 *
 * A slide without connectors is read as a slide instead (`slideItems`): one
 * stop per item (a card, a bullet, a table row, a milestone), its box, icon and
 * words together, named by its heading, in reading order, the conclusion last.
 *
 * Whatever is lit, what is drawn on it is lit with it: on a slide a card's
 * words are shapes of their own, and must never stay dimmed on a lit card.
 *
 * The author can take over: `Doc.present.tour.stops` replaces the stops
 * (focus by id or by label), and the story the agent or the editor wrote
 * (connector `style.flowStage`, node `meta.storyCaption` — `animate_flow`'s
 * `story`) orders and captions the path beats.
 *
 * Pure and DOM-free; the interactive page (`io/htmlViewer.ts`) and the HTML
 * deck play the result, the editor's Tour mode runs that page.
 */
import type { DNode, Doc, ID } from '../../engine/types';
import { computeFlowStages, flowEnds, isAnchorNode, shapeLabel } from '../../style/edgeFlow.ts';
import { slideItems } from './build.ts';

export interface TourStep {
  kind: 'overview' | 'region' | 'path' | 'stop';
  title: string;
  caption: string;
  /** what to frame and light; empty: the whole page, nothing dimmed */
  nodes: ID[];
  /** lit too, but not framed: a slide's background (dimming it would show what is behind the slide) */
  keep?: ID[];
  /** connectors lit, and whose comets play, in `stages` order */
  edges: ID[];
  stages: number[];
  /** dwell on Auto, ms */
  ms: number;
}

const CONTAINERS = new Set(['group', 'lane', 'plane', 'fragment', 'frame', 'pool', 'swimlane']);
const NOT_CONTENT = new Set(['lifeline', 'activation', 'junction', 'line']);
const clean = (s: string): string => s.replace(/<[^>]+>/g, ' ').replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim();
const norm = (s: string): string => clean(s).toLowerCase();
const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1).replace(/\s+\S*$/, '')}…` : s);
const listOf = (xs: string[], max = 4): string => {
  const ys = xs.filter(Boolean);
  if (!ys.length) return '';
  const head = ys.slice(0, max);
  const more = ys.length - head.length;
  if (more > 0) return `${head.join(', ')} and ${more} more`;
  return head.length > 1 ? `${head.slice(0, -1).join(', ')} and ${head[head.length - 1]}` : head[0];
};
const paints = (n: DNode): boolean => {
  const s = n.style;
  if (!s) return true;
  return (s.fill !== 'none' && s.fill !== 'transparent') || (s.stroke !== 'none' && s.strokeWidth !== 0);
};
const role = (n: DNode) => (n.meta as { role?: string } | undefined)?.role;
const inside = (c: DNode, n: DNode, slack = 2): boolean => {
  const x = n.x + n.w / 2, y = n.y + n.h / 2;
  return x >= c.x - slack && x <= c.x + c.w + slack && y >= c.y - slack && y <= c.y + c.h + slack && (n.w * n.h < c.w * c.h);
};

function dwell(caption: string, base: number, beats = 0): number {
  return Math.round(Math.min(9000, Math.max(base, 1600 + caption.length * 38) + beats * 650));
}

/** The first sentence of a note body, plain. */
function noteLine(body?: string): string {
  const t = clean((body ?? '').split(/\n/).map((l) => l.replace(/^\s*(?:[-*]|\d+\.)\s+/, '')).join(' '));
  const m = /^(.{12,}?[.!?])\s/.exec(`${t} `);
  return cut(m ? m[1] : t, 170);
}

const chartTitle = (n: DNode): string => {
  const c = (n as unknown as { chart?: { title?: unknown } }).chart;
  return (typeof c?.title === 'string' && clean(c.title)) || 'The chart';
};

/** A page number, an index or initials: a marker, not a heading. */
const isMarker = (s: string): boolean => /^(?:\d{1,2}[.)]?|[A-Z]{1,2})$/.test(s);
/** A figure ("120", "94%", "3.2 d", "+18%"): it needs its label to mean anything. */
const isFigure = (s: string): boolean => s.length <= 10 && /\d/.test(s) && !/[a-z]{3}/i.test(s);

/**
 * What an item says, from how it is set: the largest words are its heading (a
 * figure takes its label with it), the rest is the body, in reading order.
 */
function wordsOf(doc: Doc, ids: Iterable<ID>): { title: string; body: string } {
  const all = [...ids].map((id) => doc.nodes[id]).filter((n): n is DNode => !!n && !n.hidden && !!clean(n.text ?? ''))
    .map((n) => ({ s: clean(n.text ?? ''), size: n.style?.fontSize ?? 14, x: n.x, y: n.y }))
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const said = all.filter((t) => !isMarker(t.s));
  const texts = said.length ? said : all;
  if (!texts.length) return { title: '', body: '' };
  const head = texts.reduce((a, b) => (b.size > a.size + 0.5 ? b : a));
  let rest = texts.filter((t) => t !== head);
  let title = head.s;
  // a figure of one or two digits looks like a marker: it is one only beside a real heading
  const figure = isFigure(title) ? undefined : all.find((t) => isMarker(t.s) && /\d/.test(t.s) && t.size > head.size * 1.4);
  if (figure) title = `${figure.s} · ${title}`;
  else if (isFigure(title) && rest.length) { const next = rest.find((t) => t.y >= head.y) ?? rest[0]; title = `${title} · ${next.s}`; rest = rest.filter((t) => t !== next); }
  return { title: cut(title, 90), body: cut(rest.map((t) => t.s).reduce((a, s) => (!a ? s : /[.!?:]$/.test(a) ? `${a} ${s}` : `${a} · ${s}`), ''), 200) };
}

interface Item { ids: ID[]; x: number; y: number; w: number; h: number; card: boolean; text: boolean }
const across = (a: Item, b: Item) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
const down = (a: Item, b: Item) => Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);

/**
 * Reading order by cutting the page at its gutters: into bands from top to
 * bottom where a clear horizontal gutter exists, else into columns from left to
 * right (a list, then the panel beside it). Cards that alternate above and
 * below a line (a timeline) go along the line.
 */
function readingOrder(items: Item[]): Item[] {
  if (items.length < 2) return items;
  const byX = [...items].sort((a, b) => a.x + a.w / 2 - b.x - b.w / 2);
  const mid = (Math.min(...items.map((i) => i.y)) + Math.max(...items.map((i) => i.y + i.h))) / 2;
  const up = byX.map((i) => i.y + i.h / 2 < mid);
  if (items.length >= 4 && byX.every((i, k) => i.card && Math.abs(i.w - byX[0].w) < byX[0].w * 0.1 && (k === 0 || (up[k] !== up[k - 1] && i.x + i.w / 2 - byX[k - 1].x - byX[k - 1].w / 2 > 40)))) return byX;
  const split = (from: (i: Item) => number, size: (i: Item) => number): Item[][] => {
    const out: Item[][] = [];
    let end = -Infinity;
    for (const i of [...items].sort((a, b) => from(a) - from(b))) {
      if (!out.length || from(i) >= end - 3) out.push([]);
      out[out.length - 1].push(i);
      end = Math.max(end, from(i) + size(i));
    }
    return out;
  };
  const bands = split((i) => i.y, (i) => i.h);
  if (bands.length > 1) return bands.flatMap(readingOrder);
  const columns = split((i) => i.x, (i) => i.w);
  if (columns.length > 1) return columns.flatMap(readingOrder);
  return [...items].sort((a, b) => a.y - b.y || a.x - b.x);
}

/**
 * A slide's items as an audience counts them: the finest pieces (`slideItems`)
 * put back together where they make one point, in reading order.
 */
function slidePoints(doc: Doc, groups: ID[][]): ID[][] {
  const item = (ids: ID[]): Item => {
    const all = ids.map((id) => doc.nodes[id]).filter(Boolean);
    // a rule or an axis that came along with an item does not say where the item is
    const body = all.filter((n) => Math.min(n.w, n.h) > 6);
    const ns = body.length ? body : all;
    const x = Math.min(...ns.map((n) => n.x)), y = Math.min(...ns.map((n) => n.y));
    const solid = ns.filter((n) => n.kind === 'chart' || n.kind === 'image' || (paints(n) && !clean(n.text ?? '')));
    return {
      ids, x, y, w: Math.max(...ns.map((n) => n.x + n.w)) - x, h: Math.max(...ns.map((n) => n.y + n.h)) - y,
      card: solid.some((n) => n.w >= 80 && n.h >= 40), text: ns.every((n) => !paints(n) && !!clean(n.text ?? '')),
    };
  };
  // a rule, an axis or a panel with nothing on it is not a point (and would upset the order)
  let items = groups.filter((g) => g.some((id) => { const n = doc.nodes[id]; return n && (/[\p{L}\p{N}]/u.test(clean(n.text ?? '')) || n.kind === 'chart' || (n.kind === 'image' && n.w >= 80 && n.h >= 40)); })).map(item);
  const merge = (test: (a: Item, b: Item) => boolean) => {
    for (let again = true; again;) {
      again = false;
      outer: for (const a of items) for (const b of items) {
        if (a === b || !test(a, b)) continue;
        items = items.filter((i) => i !== a && i !== b);
        items.push(item([...a.ids, ...b.ids]));
        again = true;
        break outer;
      }
    }
  };
  // words only, but for a rule or an accent bar
  const lines = (i: Item) => !i.card && i.ids.every((id) => { const n = doc.nodes[id]; return paints(n) ? Math.min(n.w, n.h) <= 6 : !!clean(n.text ?? ''); });
  // a numbered dot on a plot and the same number in its legend are one point; the axis names are not points
  const marks = (i: Item) => i.ids.map((id) => clean(doc.nodes[id].text ?? '')).filter(Boolean);
  const lone = (i: Item) => { const m = marks(i); return m.length === 1 && isMarker(m[0]) ? m[0] : ''; };
  const pairs = items.filter(lone).map((dot) => [dot, items.find((i) => i !== dot && !lone(i) && marks(i).includes(lone(dot)))] as const);
  if (pairs.length >= 2 && pairs.every((p) => p[1])) {
    for (const [dot, entry] of pairs) entry!.ids.push(...dot.ids.filter((id) => { const t = clean(doc.nodes[id].text ?? ''); return !t || isMarker(t); }));
    const dots = new Set(pairs.map((p) => p[0]));
    items = items.filter((i) => !dots.has(i) && !lines(i));
    // told in the order of the numbers
    if (items.length === pairs.length) return pairs.map((p) => [lone(p[0]), p[1]!.ids] as const).sort((a, b) => a[0].localeCompare(b[0], undefined, { numeric: true })).map((p) => p[1]);
  }
  // the points written on a card are the card's; cards on a zone stay cards
  merge((a, b) => a.card && !b.card && across(a, b) >= b.w - 4 && down(a, b) >= b.h - 4);
  // a number, its heading and its words on one line; a row of column heads
  const line = (a: Item, b: Item) => !a.card && !b.card && (a.text || b.text) && down(a, b) > Math.min(a.h, b.h) * 0.8
    && Math.abs(a.y + a.h / 2 - b.y - b.h / 2) < Math.max(a.h, b.h) * 0.2;
  merge(line);
  // lines of text set under each other: a figure and its label, a quote and its author
  merge((a, b) => lines(a) && lines(b) && across(a, b) > Math.min(a.w, b.w) * 0.6 && Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h) < 48);
  // a busy slide goes zone by zone
  if (items.length > 9) {
    merge((a, b) => a.card && a.w * a.h > b.w * b.h && across(a, b) >= b.w - 4 && down(a, b) >= b.h - 4);
    merge((a, b) => !a.card && !b.card && down(a, b) > Math.max(a.h, b.h) * 0.8);
  }
  // one idea set as text (a cover, a quote, a statement) is seen whole
  if (items.length < 3 && !items.some((i) => i.card)) return [];
  return readingOrder(items).map((i) => i.ids);
}

/** Lit shapes with everything drawn on them. */
function withContents(doc: Doc, ids: ID[]): ID[] {
  const out = new Set(ids);
  const all = Object.values(doc.nodes);
  const z = new Map((doc.order ?? all.map((n) => n.id)).map((id, i) => [id, i] as const));
  for (const id of ids) {
    const c = doc.nodes[id];
    if (!c || c.kind === 'text' || c.kind === 'image' || c.kind === 'icon' || !paints(c)) continue;
    for (const n of all) if (!n.hidden && !out.has(n.id) && !isAnchorNode(n) && (z.get(n.id) ?? 0) >= (z.get(id) ?? 0) && inside(c, n)) out.add(n.id);
  }
  return [...out];
}

export function buildTour(doc: Doc, o: { name?: string } = {}): TourStep[] {
  const steps = readTour(doc, o);
  const slide = slideItems(doc);
  return steps.map((s) => (s.nodes.length
    ? { ...s, nodes: withContents(doc, s.nodes), ...(slide?.backdrop.length ? { keep: slide.backdrop } : {}) }
    : s));
}

function readTour(doc: Doc, o: { name?: string }): TourStep[] {
  const nodes = Object.values(doc.nodes ?? {}).filter((n) => !n.hidden && !isAnchorNode(n));
  const plan = computeFlowStages(doc);
  const edges = Object.values(doc.edges ?? {}).filter((e) => !e.hidden).map((e) => {
    const f = flowEnds(doc, e);
    return { id: e.id, from: f.from, to: f.to, stage: plan.stages.get(e.id) ?? 0, label: clean(e.label ?? '') };
  }).filter((e) => e.from || e.to);
  // a card whose words are shapes of their own is named by its heading, not by everything written on it
  const label = (id?: ID): string => {
    if (!id) return '';
    if (clean(doc.nodes[id]?.text ?? '')) return cut(shapeLabel(doc, id), 48);
    const c = doc.nodes[id];
    return c && !CONTAINERS.has(c.kind) ? cut(wordsOf(doc, withContents(doc, [id])).title || shapeLabel(doc, id), 48) : cut(shapeLabel(doc, id), 48);
  };
  const custom = doc.present?.tour;
  const base = custom?.ms ?? 2800;
  const title = clean(doc.title ?? '') || o.name || 'Overview';
  const notesOn = (ids: Set<ID>): string => {
    for (const n of doc.notes ?? []) if (n.anchor.id && ids.has(n.anchor.id) && n.body) return noteLine(n.body);
    return '';
  };
  const storyCaption = (id?: ID): string => {
    const c = id ? (doc.nodes[id]?.meta as { storyCaption?: unknown } | undefined)?.storyCaption : undefined;
    return typeof c === 'string' ? clean(c) : '';
  };

  // ── the author's own stops
  if (custom?.stops?.length) {
    const byLabel = new Map<string, ID>();
    for (const n of nodes) { const k = norm(shapeLabel(doc, n.id)); if (k && !byLabel.has(k)) byLabel.set(k, n.id); }
    // on a slide an item goes by its heading: "First idea" is the whole card, not the two words on it
    const byHeading = new Map<string, ID[]>();
    const onSlide = slideItems(doc);
    if (onSlide) for (const ids of slidePoints(doc, onSlide.items.map((g) => g.nodes))) {
      const w = wordsOf(doc, ids);
      for (const k of [w.title, w.title.split(' · ').pop() ?? '']) if (k && !byHeading.has(norm(k))) byHeading.set(norm(k), ids);
    }
    return custom.stops.map((s) => {
      const ids = [...new Set(s.focus.flatMap((f) => (doc.nodes[f] ? [f] : byHeading.get(norm(f)) ?? byLabel.get(norm(f)) ?? [])))];
      const set = new Set(ids);
      const es = edges.filter((e) => e.from && e.to && set.has(e.from) && set.has(e.to)).sort((a, b) => a.stage - b.stage);
      const caption = s.caption ?? (notesOn(set) || (onSlide ? wordsOf(doc, ids).body : listOf(ids.map((id) => label(id)))));
      return {
        kind: ids.length ? 'stop' : 'overview', title: s.title ?? (ids.length ? (onSlide && !es.length && wordsOf(doc, ids).title) || listOf(ids.map((id) => label(id)), 3) : title),
        caption, nodes: ids, edges: es.map((e) => e.id), stages: es.map((e) => e.stage),
        ms: s.ms ?? dwell(caption, base, new Set(es.map((e) => e.stage)).size),
      } satisfies TourStep;
    });
  }

  // ── a slide without a flow: its items
  const slide = edges.length ? null : slideItems(doc);
  if (slide) {
    const said = slidePoints(doc, slide.items.map((g) => g.nodes)).map((ids) => {
      const w = wordsOf(doc, ids);
      // a chart without words of its own is named by its title
      const chart = w.title ? undefined : ids.map((id) => doc.nodes[id]).find((n) => n?.kind === 'chart');
      return { ids, ...w, ...(chart ? { title: chartTitle(chart) } : {}) };
    });
    const items = said.filter((g) => g.title && norm(g.title) !== norm(title));
    const head = wordsOf(doc, slide.chrome.filter((id) => { const n = doc.nodes[id]; return n && n.y < (doc.height || 840) / 2; }));
    const names = items.map((g) => cut(g.title, 48));
    const intro = doc.note ? cut(clean(doc.note), 170) : items.length > 1 ? `${listOf(names, 5)}.` : '';
    const whole: TourStep = { kind: 'overview', title: title || head.title, caption: intro, nodes: [], edges: [], stages: [], ms: dwell(intro, Math.max(2600, base)) };
    if (items.length < 2) return [whole];
    const stops = items.map((g): TourStep => {
      const caption = notesOn(new Set(g.ids)) || g.ids.map(storyCaption).find(Boolean) || g.body;
      return { kind: 'stop', title: g.title, caption, nodes: g.ids, edges: [], stages: [], ms: dwell(caption, base) };
    });
    return [whole, ...stops, { ...whole, caption: '', ms: 2600 }];
  }

  // ── what the diagram is made of
  const ends = new Set<ID>();
  for (const e of edges) { if (e.from) ends.add(e.from); if (e.to) ends.add(e.to); }
  const area = (doc.width || 1400) * (doc.height || 840);
  const parents = new Set(nodes.map((n) => n.parent).filter((p): p is ID => !!p));
  const labelled = (n: DNode) => !!shapeLabel(doc, n.id);
  const candidates = nodes.filter((n) => !NOT_CONTENT.has(n.kind) && role(n) !== 'slide-frame');
  const isContainer = (n: DNode): boolean => {
    if (CONTAINERS.has(n.kind) || parents.has(n.id)) return true;
    if (ends.has(n.id) || !paints(n) || n.w * n.h > area * 0.6) return false;
    // a painted area holding two or more shapes of the story (a deck's zone)
    return candidates.filter((m) => m !== n && ends.has(m.id) && inside(n, m)).length >= 2;
  };
  const containers = candidates.filter(isContainer);
  const cset = new Set(containers.map((c) => c.id));
  // a region's name: its own words, else a small tag sitting on its top edge
  const tags = new Set<ID>();
  const regionName = (c: DNode): string => {
    const own = shapeLabel(doc, c.id);
    if (clean(c.text ?? '')) return cut(clean(c.text ?? ''), 48);
    const tag = candidates
      .filter((t) => !cset.has(t.id) && !ends.has(t.id) && labelled(t) && t.h <= 40 && t.w < c.w
        && t.x >= c.x - 4 && t.x + t.w <= c.x + c.w + 4 && Math.abs(t.y + t.h / 2 - c.y) <= 24)
      .sort((a, b) => a.y - b.y || a.x - b.x)[0];
    if (tag) { tags.add(tag.id); return cut(shapeLabel(doc, tag.id), 48); }
    const holder = candidates
      .filter((t) => !paints(t) && clean(t.text ?? '') && inside(c, t) && t.y < c.y + 40)
      .sort((a, b) => a.y - b.y)[0];
    if (holder) { tags.add(holder.id); return cut(clean(holder.text ?? ''), 48); }
    return own ? cut(own, 48) : '';
  };
  const names = new Map(containers.map((c) => [c.id, regionName(c)] as const));
  // content: the shapes the story is about (every labelled shape when there is no story)
  const content = candidates.filter((n) => !cset.has(n.id) && !tags.has(n.id)
    && (ends.has(n.id) || (!edges.length && labelled(n) && (paints(n) || n.kind === 'text' || n.kind === 'icon' || n.kind === 'image'))));
  // a region holds every shape inside it, nested ones included
  const membersOf = (c: DNode): ID[] => content.filter((n) => n.parent === c.id || inside(c, n)).map((n) => n.id);
  // horizontal or vertical reading
  let dx = 0, dy = 0;
  for (const e of edges) {
    const a = e.from ? doc.nodes[e.from] : undefined, b = e.to ? doc.nodes[e.to] : undefined;
    if (a && b) { dx += Math.abs(b.x - a.x); dy += Math.abs(b.y - a.y); }
  }
  const across = dx >= dy;
  const reading = (a: DNode, b: DNode) => (across ? a.x - b.x || a.y - b.y : a.y - b.y || a.x - b.x);
  const firstStage = (ids: Set<ID>) => {
    let s = Infinity;
    for (const e of edges) if ((e.from && ids.has(e.from)) || (e.to && ids.has(e.to))) s = Math.min(s, e.stage);
    return s;
  };

  const steps: TourStep[] = [];
  // regions worth a stop: holding at least one shape; top level first, nested ones when there are few
  const regions = containers
    .map((c) => ({ c, members: membersOf(c), top: !containers.some((p) => p.id !== c.id && inside(p, c)) }))
    .filter((r) => r.members.length > 0);
  const tops = regions.filter((r) => r.top);
  const chosen = (regions.length <= 7 ? regions : tops).filter((r) => !(r.top && tops.length === 1 && regions.length > 1 && r.members.length === content.length));
  chosen.sort((a, b) => {
    const sa = firstStage(new Set(a.members)), sb = firstStage(new Set(b.members));
    return sa !== sb ? sa - sb : reading(a.c, b.c);
  });

  const regionNames = chosen.filter((r) => r.top).map((r) => names.get(r.c.id) ?? '').filter(Boolean);
  const first = edges.slice().sort((a, b) => a.stage - b.stage)[0];
  const last = edges.slice().sort((a, b) => b.stage - a.stage)[0];
  const overview = doc.note ? cut(clean(doc.note), 170)
    : regionNames.length > 1 ? `${regionNames.length} parts: ${listOf(regionNames, 6)}.`
    : regionNames.length ? `Inside ${regionNames[0]}: ${listOf(content.map((n) => label(n.id)), 5)}.`
    : first && last && first.from && last.to && first.from !== last.to ? `From ${label(first.from)} to ${label(last.to)}, in ${plan.maxStage + 1} steps.`
    : content.length ? `${content.length} parts${edges.length ? `, ${edges.length} connections` : ''}.` : '';
  steps.push({ kind: 'overview', title, caption: overview, nodes: [], edges: [], stages: [], ms: dwell(overview, Math.max(2600, base)) });

  for (const r of chosen) {
    const ids = new Set(r.members);
    const inner = edges.filter((e) => e.from && e.to && ids.has(e.from) && ids.has(e.to)).sort((a, b) => a.stage - b.stage);
    const out = edges.filter((e) => e.from && ids.has(e.from) && e.to && !ids.has(e.to));
    const talks = [...new Set(out.map((e) => label(e.to)).filter(Boolean))];
    const own = notesOn(new Set([r.c.id, ...ids])) || storyCaption(r.c.id);
    const holds = listOf(r.members.map((id) => label(id)));
    const caption = own || `${holds ? `Holds ${holds}` : ''}${talks.length ? `${holds ? '; ' : ''}talks to ${listOf(talks, 3)}` : ''}.`;
    steps.push({
      kind: 'region', title: names.get(r.c.id) || holds || 'Region', caption: caption === '.' ? '' : caption,
      nodes: [r.c.id, ...r.members], edges: inner.map((e) => e.id), stages: inner.map((e) => e.stage),
      ms: dwell(caption, base, new Set(inner.map((e) => e.stage)).size),
    });
  }

  // the key path, in beats of a few steps
  if (edges.length) {
    const stages = [...new Set(edges.map((e) => e.stage))].sort((a, b) => a - b);
    const per = Math.max(1, Math.ceil(stages.length / 6));
    for (let i = 0; i < stages.length; i += per) {
      const win = new Set(stages.slice(i, i + per));
      const es = edges.filter((e) => win.has(e.stage)).sort((a, b) => a.stage - b.stage);
      const ids = [...new Set(es.flatMap((e) => [e.from, e.to]).filter((x): x is ID => !!x))];
      const arrive = es.map((e) => e.to).filter((x): x is ID => !!x);
      const said = arrive.map(storyCaption).find(Boolean) ?? '';
      // one beat per step: "Service → DB, Cache"; beats that follow on read as a chain
      const beats: { src: string[]; dst: string[] }[] = [];
      for (const k of [...win].sort((a, b) => a - b)) {
        const at = es.filter((e) => e.stage === k);
        beats.push({ src: [...new Set(at.map((e) => label(e.from)).filter(Boolean))], dst: [...new Set(at.map((e) => label(e.to)).filter(Boolean))] });
      }
      let chainText = '';
      beats.forEach((b, j) => {
        const prev = beats[j - 1];
        const follows = prev && b.src.every((x) => prev.dst.includes(x));
        const part = `${follows ? '' : listOf(b.src, 2)}${b.src.length || follows ? ' → ' : ''}${listOf(b.dst, 2)}`;
        chainText += j === 0 ? part : follows ? part : `; ${part}`;
      });
      const named = es.map((e) => e.label).filter(Boolean);
      // a card that says what happens there says it here
      const told = arrive.length === 1 ? wordsOf(doc, withContents(doc, arrive)).body : '';
      const caption = said || notesOn(new Set(arrive)) || (named.length ? cut(named.slice(0, 3).join(' · '), 140) : told);
      const from = i + 1, to = Math.min(stages.length, i + per);
      steps.push({
        kind: 'path', title: cut(chainText.trim() || `Step ${from}`, 90),
        caption: caption || (from === to ? `Step ${from} of ${stages.length}` : `Steps ${from}–${to} of ${stages.length}`),
        nodes: ids, edges: es.map((e) => e.id), stages: es.map((e) => e.stage),
        ms: dwell(caption, base, win.size),
      });
    }
  } else if (!chosen.length) {
    // no story and no regions: the shapes in reading order, a few at a time
    const order = content.slice().sort(reading);
    const per = order.length > 12 ? 4 : order.length > 6 ? 2 : 1;
    for (let i = 0; i < order.length; i += per) {
      const ids = order.slice(i, i + per).map((n) => n.id);
      const caption = notesOn(new Set(ids)) || storyCaption(ids[0]);
      steps.push({ kind: 'stop', title: listOf(ids.map((id) => label(id)), 3), caption, nodes: ids, edges: [], stages: [], ms: dwell(caption, base) });
    }
  }
  if (steps.length > 2) {
    const end = doc.note && overview !== cut(clean(doc.note), 170) ? cut(clean(doc.note), 170) : overview;
    steps.push({ kind: 'overview', title: 'The whole picture', caption: end, nodes: [], edges: [], stages: [], ms: dwell(end, 2600) });
  }
  return steps;
}
