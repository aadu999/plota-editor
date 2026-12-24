/**
 * Selection-scoped label work: make labels consistent, shorten them to fit
 * their shape, normalise capitalisation and terminology.
 *
 * Everything here is deterministic and returns an op plan, so the copilot can
 * preview it and apply it as one undo entry. The two actions that genuinely
 * need language generation (translate, expand into a body description) are
 * declared here but produced in `copilot.ts` via the model, and degrade with
 * an honest message when no model is loaded.
 */
import type { Doc, DNode, ID } from '../engine/types';
import type { Op } from './ops.ts';
import {
  applyCase, caseStyleOf, shortenLabel, stripTrailingPunctuation, textWidth, toSentenceCase, toTitleCase,
} from './text.ts';
import { TERM_CLUSTERS } from './critique.ts';

export type LabelAction =
  | 'consistent'
  | 'title-case'
  | 'sentence-case'
  | 'strip-punctuation'
  | 'shorten'
  | 'shorten-to-fit'
  | 'terminology';

export const LABEL_ACTIONS: { id: LabelAction; title: string; hint: string }[] = [
  { id: 'consistent', title: 'Make labels consistent', hint: 'One capitalisation style, no trailing stops, one word per concept' },
  { id: 'title-case', title: 'Title Case', hint: 'Capitalise every significant word' },
  { id: 'sentence-case', title: 'Sentence case', hint: 'Capitalise the first word only' },
  { id: 'strip-punctuation', title: 'Strip trailing punctuation', hint: 'Drop full stops and semicolons at the end' },
  { id: 'shorten', title: 'Shorten to 5 words', hint: 'Drop articles and filler, keep the head' },
  { id: 'shorten-to-fit', title: 'Shorten to fit the shape', hint: 'Trim only the labels that overflow their box' },
  { id: 'terminology', title: 'Unify terminology', hint: 'Pick one word per concept across the selection' },
];

const targets = (doc: Doc, ids: ID[]): DNode[] =>
  (ids.length ? ids.map((id) => doc.nodes[id]) : Object.values(doc.nodes))
    .filter((n): n is DNode => !!n && !n.locked && !!(n.text ?? '').trim());

const change = (n: DNode, text: string): Op | null =>
  text && text !== n.text ? { op: 'update_node', args: { id: n.id, text } } : null;

/** The dominant capitalisation style in a set of labels. */
export function dominantCase(nodes: DNode[]): 'title' | 'sentence' {
  let title = 0;
  let sentence = 0;
  for (const n of nodes) {
    const s = caseStyleOf(n.text ?? '');
    if (s === 'title') title++;
    else if (s === 'sentence') sentence++;
  }
  return title > sentence ? 'title' : 'sentence';
}

/** Font size a node's label is drawn at, per style then theme then default. */
export function fontSizeOf(doc: Doc, n: DNode): number {
  const base = doc.theme.node[n.styleKey ?? n.kind] ?? doc.theme.node[n.kind] ?? {};
  return n.style?.fontSize ?? base.fontSize ?? 15.5;
}

/** Does the label overflow its shape on one line? */
export function overflows(doc: Doc, n: DNode, lines = 2): boolean {
  const usable = Math.max(20, (n.w - 24) * lines);
  return textWidth(n.text ?? '', fontSizeOf(doc, n)) > usable;
}

/**
 * Build the op plan for a label action over a selection (or the whole document
 * when `ids` is empty). Pure — returns ops, applies nothing.
 */
export function labelOps(doc: Doc, ids: ID[], action: LabelAction): Op[] {
  const nodes = targets(doc, ids);
  if (!nodes.length) return [];
  const ops: Op[] = [];
  const add = (o: Op | null): void => { if (o) ops.push(o); };

  switch (action) {
    case 'title-case':
      for (const n of nodes) add(change(n, toTitleCase(n.text ?? '')));
      return ops;

    case 'sentence-case':
      for (const n of nodes) add(change(n, toSentenceCase(n.text ?? '')));
      return ops;

    case 'strip-punctuation':
      for (const n of nodes) add(change(n, stripTrailingPunctuation(n.text ?? '')));
      return ops;

    case 'shorten':
      for (const n of nodes) add(change(n, shortenLabel(n.text ?? '', 5)));
      return ops;

    case 'shorten-to-fit':
      for (const n of nodes) {
        if (!overflows(doc, n)) continue;
        let text = stripTrailingPunctuation(n.text ?? '');
        for (let words = text.split(/\s+/).length - 1; words >= 2; words--) {
          text = shortenLabel(text, words);
          if (!overflows(doc, { ...n, text })) break;
        }
        add(change(n, text));
      }
      return ops;

    case 'terminology':
      return terminologyOps(nodes);

    case 'consistent': {
      const style = dominantCase(nodes);
      const merged = new Map<ID, string>();
      for (const n of nodes) merged.set(n.id, applyCase(stripTrailingPunctuation(n.text ?? ''), style));
      // terminology on top of the case pass
      const staged: DNode[] = nodes.map((n) => ({ ...n, text: merged.get(n.id) ?? n.text }));
      for (const o of terminologyOps(staged)) {
        if (o.op === 'update_node' && o.args.text !== undefined) merged.set(o.args.id, o.args.text);
      }
      for (const n of nodes) {
        const text = merged.get(n.id) ?? '';
        add(change(n, text));
      }
      return ops;
    }
  }
}

/** Replace minority synonyms with the majority term across a node set. */
export function terminologyOps(nodes: DNode[]): Op[] {
  const ops: Op[] = [];
  const draft = new Map<ID, string>();
  for (const n of nodes) draft.set(n.id, n.text ?? '');

  for (const cluster of TERM_CLUSTERS) {
    const hits = new Map<string, ID[]>();
    for (const n of nodes) {
      const words: string[] = (draft.get(n.id) ?? '').toLowerCase().match(/[a-z-]+/g) ?? [];
      for (const term of cluster) {
        if (!words.includes(term)) continue;
        const list: ID[] = hits.get(term) ?? [];
        list.push(n.id);
        hits.set(term, list);
      }
    }
    if (hits.size < 2) continue;
    const ranked = [...hits.entries()].sort((a, b) => b[1].length - a[1].length);
    const keep = ranked[0][0];
    for (const [term, list] of ranked.slice(1)) {
      for (const id of list) {
        const before = draft.get(id) ?? '';
        const after = before.replace(new RegExp(`\\b${term}\\b`, 'gi'), (m) =>
          m[0] === m[0].toUpperCase() ? keep[0].toUpperCase() + keep.slice(1) : keep);
        if (after !== before) draft.set(id, after);
      }
    }
  }

  for (const n of nodes) {
    const after = draft.get(n.id) ?? '';
    if (after && after !== n.text) ops.push({ op: 'update_node', args: { id: n.id, text: after } });
  }
  return ops;
}

/** Model-only actions, declared so the UI can show them and explain the gate. */
export const MODEL_LABEL_ACTIONS: { id: string; title: string; instruction: string }[] = [
  { id: 'translate', title: 'Translate…', instruction: 'Translate every label into {language}, keeping them short.' },
  { id: 'expand', title: 'Expand into a body description', instruction: 'For each selected node write one short sentence of detail into "body".' },
  { id: 'tense', title: 'Make the mood consistent', instruction: 'Rewrite every label as an imperative verb phrase ("Validate the certificate").' },
];
