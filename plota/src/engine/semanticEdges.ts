/**
 * Connectors styled by what they mean — an option of the Technical preset.
 *
 * The editorial rule (the MIT `diagram-design` skill, Cathryn Lavery 2025,
 * SKILL.md §6 "Arrows" and `references/primitives-core.md`): connectors are
 * muted by default; the accent goes on the headline path; a link colour marks
 * HTTP / API calls and external systems; a dashed line marks what is optional,
 * passive, a return or asynchronous. Plota already has the dashed keys
 * (`retry`, `return`, `async` in `engine/theme.ts`); this module decides which
 * connector means what and adds the two it lacked (`link`, `accent`) plus a
 * `focal` shape style for the 1–2 focal shapes (§5 focal rule).
 *
 * **Opt-in and reversible.** Nothing changes until `applySemanticEdges(doc,
 * true)` is called; each restyled connector remembers the key it had
 * (`meta.semanticEdge.was`), and `applySemanticEdges(doc, false)` puts it
 * back. A connector whose author chose a style key (pass, fail, message …) is
 * never touched. The meaning comes from the label (`labelRole`, the layout
 * compiler's own vocabulary, read here and not changed), from the graph (a
 * depth-first back edge is a return), and from word lists that are ours.
 *
 * Style keys, not per-edge colours: a key is one CSS class in the export, so
 * the file stays restylable, and the router already keeps two connectors of
 * different keys off one trunk (`routing/bus.ts`, D10) — a dashed return never
 * shares a solid line's track.
 */
import type { DEdge, DNode, Doc, EdgeStyle, NodeStyle, Theme } from './types';
import { labelRole } from '../layout/compiler/ir/edgeRoles.ts';

export type EdgeMeaning = 'headline' | 'link' | 'async' | 'return' | 'retry';

/** The theme style key each meaning is drawn with. */
export const MEANING_KEY: Record<EdgeMeaning, string> = {
  headline: 'accent', link: 'link', async: 'async', return: 'return', retry: 'retry',
};

/** Our own values: a link blue apart from the `message` navy, an accent apart from amber and red. */
export const LINK_COLOUR = '#2563EB';
export const ACCENT_COLOUR = '#D9480F';
export const ACCENT_TINT = '#FDF1EA';
/** the focal rule: the accent on 1–2 elements */
export const FOCAL_MAX = 2;

const ASYNC = /\b(async(hronous(ly)?)?|replicat(e|es|ed|ion)|events?|publish(es|ed)?|pub\/sub|emits?|emitted|notif(y|ies|ied|ication)|subscribes?|subscribed|enqueue[sd]?|queued?|fire[- ]and[- ]forget|background|callbacks?|webhooks?)\b/i;
const LINK = /\b(https?|apis?|rest|grpc|graphql|soap|websockets?|endpoint|sdk)\b/i;
const HTTP_VERB = /\b(GET|POST|PUT|PATCH|DELETE)\b/;
const EXTERNAL_TEXT = /\b(external|third[- ]party|3rd[- ]party|partner|vendor)\b/i;
const EXTERNAL_KIND = new Set(['cloud', 'netCloud']);
const QUEUE_KIND = new Set(['queue']);

/** Style keys an author chose; a connector on one of these is theirs, not ours to restyle. */
const ours = (e: DEdge): boolean => !e.styleKey || e.styleKey === 'default';

const external = (n: DNode | undefined): boolean =>
  !!n && (n.meta?.external === true || EXTERNAL_KIND.has(n.kind) || EXTERNAL_TEXT.test(n.text ?? ''));

/**
 * Connectors that close a cycle: the back edges of a depth-first walk that
 * starts at the shapes nothing flows into, in document order (Tarjan 1972;
 * the same reversal set `layout/compiler/ir/roles.ts` calls returns).
 */
export function backEdgesOf(doc: Pick<Doc, 'nodes' | 'edges'>): Set<string> {
  const out = new Map<string, DEdge[]>();
  const indeg = new Map<string, number>();
  for (const e of Object.values(doc.edges)) {
    if (!e.from.node || !e.to.node || e.hidden) continue;
    (out.get(e.from.node) ?? out.set(e.from.node, []).get(e.from.node)!).push(e);
    indeg.set(e.to.node, (indeg.get(e.to.node) ?? 0) + 1);
  }
  const ids = Object.keys(doc.nodes);
  const starts = [...ids.filter((id) => !indeg.get(id)), ...ids];
  const state = new Map<string, 1 | 2>();
  const back = new Set<string>();
  for (const s of starts) {
    if (state.has(s)) continue;
    // iterative DFS: a frame is a node and the index of its next out-edge
    const stack: [string, number][] = [[s, 0]];
    state.set(s, 1);
    while (stack.length) {
      const top = stack[stack.length - 1];
      const list = out.get(top[0]) ?? [];
      if (top[1] >= list.length) { state.set(top[0], 2); stack.pop(); continue; }
      const e = list[top[1]++];
      const t = e.to.node!;
      const st = state.get(t);
      if (st === 1) back.add(e.id);
      else if (!st) { state.set(t, 1); stack.push([t, 0]); }
    }
  }
  return back;
}

/** What one connector means, or null for an ordinary one. */
export function edgeMeaning(doc: Pick<Doc, 'nodes' | 'edges'>, e: DEdge, back: Set<string> = backEdgesOf(doc)): EdgeMeaning | null {
  if (e.meta?.headline === true) return 'headline';
  const label = (e.label ?? '').trim();
  if (labelRole(label, e.styleKey ?? null) === 'retry') return 'retry';
  if (back.has(e.id)) return 'return';
  const to = e.to.node ? doc.nodes[e.to.node] : undefined;
  const from = e.from.node ? doc.nodes[e.from.node] : undefined;
  if (ASYNC.test(label) || QUEUE_KIND.has(to?.kind ?? '')) return 'async';
  if (LINK.test(label) || HTTP_VERB.test(label) || external(to) || external(from)) return 'link';
  return null;
}

/** The `link` and `accent` connector styles and the `focal` shape style, drawn from `theme`'s own. */
export function semanticStyles(theme: Theme): { edge: Record<'link' | 'accent', EdgeStyle>; node: { focal: NodeStyle } } {
  const def = theme.edge.default ?? {};
  const w = def.strokeWidth ?? 2;
  const proc = theme.node.process ?? {};
  return {
    edge: {
      link: { ...def, stroke: LINK_COLOUR, color: LINK_COLOUR },
      accent: { ...def, stroke: ACCENT_COLOUR, color: ACCENT_COLOUR, strokeWidth: Math.round(w * 1.4 * 100) / 100 },
    },
    node: {
      focal: { ...proc, fill: ACCENT_TINT, stroke: ACCENT_COLOUR, strokeWidth: Math.round((proc.strokeWidth ?? 1.6) * 1.25 * 100) / 100 },
    },
  };
}

/** True when the document draws its connectors by meaning. */
export const semanticEdgesOn = (theme: Theme | undefined): boolean => !!theme?.edge?.link && !!theme?.edge?.accent;

interface Mark { key: EdgeMeaning; was: string | null }

/** Put back the key a connector had before it was styled by meaning, and drop the mark. */
function restore(e: DEdge, mark: Mark): void {
  if (e.styleKey === MEANING_KEY[mark.key]) {
    if (mark.was) e.styleKey = mark.was; else delete e.styleKey;
  }
  const { semanticEdge: _drop, ...rest } = e.meta ?? {};
  void _drop;
  if (Object.keys(rest).length) e.meta = rest; else delete e.meta;
}

/**
 * Turn connector-by-meaning styling on or off, in place. Returns how many
 * connectors changed. On: the theme gains `link`, `accent` and `focal`, and
 * every connector still on the default key takes its meaning's key. Off:
 * every connector this put on a key it still has goes back to what it had,
 * and the keys nothing uses any more leave the theme.
 */
export function applySemanticEdges(doc: Doc, on: boolean): number {
  let changed = 0;
  if (on) {
    const add = semanticStyles(doc.theme);
    doc.theme.edge.link ??= add.edge.link;
    doc.theme.edge.accent ??= add.edge.accent;
    doc.theme.node.focal ??= add.node.focal;
    const back = backEdgesOf(doc);
    for (const e of Object.values(doc.edges)) {
      if (e.hidden) continue;
      const prev = e.meta?.semanticEdge as Mark | undefined;
      // a connector this styled before is re-read from the key it had
      const mine = !!prev && e.styleKey === MEANING_KEY[prev.key];
      if (!mine && !ours(e)) continue;
      const base = mine ? prev!.was : e.styleKey ?? null;
      const m = edgeMeaning(doc, { ...e, styleKey: base ?? undefined }, back);
      if (!m) {
        if (mine) { restore(e, prev!); changed++; }
        continue;
      }
      if (mine && prev!.key === m) continue;
      const mark: Mark = { key: m, was: base };
      e.meta = { ...(e.meta ?? {}), semanticEdge: mark };
      e.styleKey = MEANING_KEY[m];
      changed++;
    }
    return changed;
  }
  for (const e of Object.values(doc.edges)) {
    const mark = e.meta?.semanticEdge as Mark | undefined;
    if (!mark) continue;
    if (e.styleKey === MEANING_KEY[mark.key]) changed++;
    restore(e, mark);
  }
  const used = new Set(Object.values(doc.edges).map((e) => e.styleKey));
  for (const k of ['link', 'accent']) if (!used.has(k)) delete doc.theme.edge[k];
  if (!Object.values(doc.nodes).some((n) => n.styleKey === 'focal')) delete doc.theme.node.focal;
  return changed;
}

/**
 * Make `ids` the document's focal shapes (the `focal` style key), at most
 * `FOCAL_MAX` of them: the first two named are kept, the rest reported. Any
 * shape that was focal and is not named goes back to its kind's style.
 */
export function setFocal(doc: Doc, ids: string[]): { focal: string[]; dropped: string[] } {
  const want = ids.filter((id, i) => doc.nodes[id] && ids.indexOf(id) === i);
  const focal = want.slice(0, FOCAL_MAX), dropped = want.slice(FOCAL_MAX);
  doc.theme.node.focal ??= semanticStyles(doc.theme).node.focal;
  for (const n of Object.values(doc.nodes)) {
    if (n.styleKey === 'focal' && !focal.includes(n.id)) delete n.styleKey;
  }
  for (const id of focal) doc.nodes[id].styleKey = 'focal';
  return { focal, dropped };
}

/** Mark connectors as the headline path (drawn in the accent once styling by meaning is on). */
export function setHeadline(doc: Doc, ids: string[]): string[] {
  const done: string[] = [];
  for (const e of Object.values(doc.edges)) {
    const want = ids.includes(e.id);
    if (want) { e.meta = { ...(e.meta ?? {}), headline: true }; done.push(e.id); }
    else if (e.meta?.headline) {
      const { headline: _h, ...rest } = e.meta;
      void _h;
      if (Object.keys(rest).length) e.meta = rest; else delete e.meta;
    }
  }
  return done;
}
