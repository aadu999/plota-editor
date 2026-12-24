/**
 * Mind maps — Mermaid's `mindmap` and the indented Markdown a markmap editor
 * produces — sharing one tree model and one Doc builder.
 *
 * Both were reported as "paste does nothing": before this module the sniffer
 * classified neither as a diagram (`markdown` was not a kind at all) and
 * `mermaidToDoc` answered `unsupported diagram type: "mindmap"` for the one it
 * did see. Measured on the corpus in `tests/mermaidCorpus.mjs`: 0 of 5 mind-map
 * snippets parsed before, 5 of 5 after.
 *
 * Layout is *not* written here. The tree is handed to `docOfFlowIR`, which
 * already scores several `runLayout` calls and keeps the best — the same search
 * that took the 13-subgraph flowchart from 70.8 to 79.6. A mind map only
 * changes the pool: `tree` and `radial` are in it (a mind map has one centre
 * and radiating branches), and the search runs even with no containers, which
 * a flowchart skips. Measured on Mermaid's own `mindmap` example the winner
 * scores 91.8, against 88.8 for the pool's own first entry (`tree`/right) and
 * 88.4 for a single `layered`/down run; on the markmap editor's default
 * document, 90.2 against 88.7 and 89.2.
 */
import type { ShapeKind } from '../engine/types.ts';
import type { Direction } from '../layout/types.ts';
import { docOfFlowIR } from './mermaidFlowchart.ts';
import type { FlowEdge, FlowGraphIR, FlowNode } from './mermaidFlowchart.ts';
import type { Doc } from '../engine/types.ts';
import { outlineBody } from './sniffDiagram.ts';

const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^(\s*)(?:[-*+]|\d+[.)])\s+(.+)$/;

// ═════════════════════════════════════════════════ tree model

export interface MindNode {
  id: string;
  label: string;
  kind: ShapeKind;
  /** the mermaid shape word, kept because two of them share a `ShapeKind` */
  shape: string;
  depth: number;
  parent: string | null;
  classes: string[];
  /** `::icon(fa fa-book)` payload, or a markmap link target */
  note?: string;
}

export interface MindTree {
  nodes: MindNode[];
  warnings: string[];
}

/** Tabs are one indent step, not one column — a mixed file must still nest. */
const column = (line: string): number => {
  let n = 0;
  for (const c of line) {
    if (c === ' ') n++;
    else if (c === '\t') n += 4;
    else break;
  }
  return n;
};

const slug = (s: string, i: number): string =>
  `mm${i}_${(s.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'n').slice(0, 24)}`;

/**
 * Builder shared by both dialects: hand it lines with an indent *rank* and it
 * maintains the parent stack. Rank is a column count for Mermaid and a
 * synthetic depth for Markdown, where a `##` heading outranks a nested bullet.
 */
class TreeBuilder {
  readonly nodes: MindNode[] = [];
  readonly warnings: string[] = [];
  private stack: { rank: number; id: string }[] = [];

  private readonly used = new Set<string>();

  /**
   * `id` is the identifier the source declared (`root((mindmap))`). It is made
   * unique *here*, before any child is pushed, because the parent stack stores
   * ids: renaming a node afterwards would silently re-parent its children onto
   * the earlier node that kept the name.
   */
  add(rank: number, label: string, kind: ShapeKind, shape: string, note?: string, id?: string): MindNode | null {
    if (!label.trim()) return null;
    while (this.stack.length && this.stack[this.stack.length - 1].rank >= rank) this.stack.pop();
    const parent = this.stack.length ? this.stack[this.stack.length - 1].id : null;
    let key = id ?? slug(label, this.nodes.length);
    for (let i = 2; this.used.has(key); i++) key = `${id ?? slug(label, this.nodes.length)}_${i}`;
    this.used.add(key);
    const node: MindNode = {
      id: key,
      label: label.trim(),
      kind,
      shape,
      depth: this.stack.length,
      parent,
      classes: [],
      ...(note ? { note } : {}),
    };
    this.nodes.push(node);
    this.stack.push({ rank, id: node.id });
    return node;
  }

  get last(): MindNode | undefined { return this.nodes[this.nodes.length - 1]; }
}

// ═════════════════════════════════════════════════ mermaid `mindmap`

/**
 * Node shapes, longest opener first — `))` must beat `)` and `((` must beat `(`
 * or `id5))Bang((` reads as a cloud holding `)Bang(`.
 *
 * `bang` has no shape of its own in the app, so it borrows the circle and keeps
 * its name in `meta.mermaidShape`; that is lossless for a round trip and reads
 * correctly on canvas, which is the trade the rest of the importers make too.
 */
const MM_SHAPES: { open: string; close: string; kind: ShapeKind; shape: string }[] = [
  { open: '))', close: '((', kind: 'ellipse', shape: 'bang' },
  { open: '((', close: '))', kind: 'ellipse', shape: 'circle' },
  { open: '{{', close: '}}', kind: 'gate', shape: 'hexagon' },
  { open: '[', close: ']', kind: 'process', shape: 'square' },
  { open: '(', close: ')', kind: 'process', shape: 'rounded' },
  { open: ')', close: '(', kind: 'cloud', shape: 'cloud' },
];

const ID_HEAD = /^[A-Za-z0-9_.-]+/;

export interface MindLine { id?: string; label: string; kind: ShapeKind; shape: string }

/**
 * One `mindmap` content line.
 *
 * A bare line is the default shape and *all* of it is the label — this is the
 * one place a flowchart's `parseNodeRef` cannot be reused, because it would
 * read `I am the default shape` as a node `I` labelled `am the default shape`.
 */
export function parseMindmapLine(raw: string): MindLine | null {
  const body = raw.trim();
  if (!body) return null;
  const idm = ID_HEAD.exec(body);
  if (idm) {
    const rest = body.slice(idm[0].length).trim();
    for (const sh of MM_SHAPES) {
      if (!rest.startsWith(sh.open) || !rest.endsWith(sh.close)) continue;
      if (rest.length < sh.open.length + sh.close.length) continue;
      const inner = rest.slice(sh.open.length, rest.length - sh.close.length);
      return { id: idm[0], label: cleanMindLabel(inner), kind: sh.kind, shape: sh.shape };
    }
    // `id` alone on the line is both the identifier and the text
    if (!rest) return { id: idm[0], label: cleanMindLabel(idm[0]), kind: 'process', shape: 'default' };
  }
  // no id, but the line may still be a bare shape: `(just a rounded node)`
  for (const sh of MM_SHAPES) {
    if (body.startsWith(sh.open) && body.endsWith(sh.close)
      && body.length >= sh.open.length + sh.close.length) {
      return { label: cleanMindLabel(body.slice(sh.open.length, body.length - sh.close.length)), kind: sh.kind, shape: sh.shape };
    }
  }
  return { label: cleanMindLabel(body), kind: 'process', shape: 'default' };
}

/** Quotes, markdown emphasis and `<br/>` off; every consumer wraps on width. */
export function cleanMindLabel(raw: string): string {
  let s = raw.trim();
  const q = /^"`?([\s\S]*?)`?"$/.exec(s);
  if (q) s = q[1];
  return s
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\[([^\]]+)\]\((?:[^)]*)\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__|~~|==)(.+?)\1/g, '$2')
    .replace(/(^|[\s(])\*([^*]+)\*/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}

/** `mindmap` body lines → tree. The header line must already be gone. */
export function parseMermaidMindmap(lines: string[]): MindTree {
  const t = new TreeBuilder();
  for (const raw of lines) {
    const line = raw.replace(/%%.*$/, '');
    if (!line.trim()) continue;
    const body = line.trim();

    // decoration lines attach to the node above them rather than nesting
    const icon = /^::icon\(\s*(.*?)\s*\)$/.exec(body);
    if (icon) { if (t.last) t.last.note = icon[1]; continue; }
    const cls = /^:::\s*(.+)$/.exec(body);
    if (cls) { if (t.last) t.last.classes.push(...cls[1].trim().split(/\s+/)); continue; }

    const parsed = parseMindmapLine(body);
    if (!parsed) continue;
    t.add(column(line), parsed.label, parsed.kind, parsed.shape, undefined, parsed.id);
  }
  if (!t.nodes.length) t.warnings.push('the mindmap block held no nodes');
  return { nodes: t.nodes, warnings: t.warnings };
}

// ═════════════════════════════════════════════════ markmap / indented markdown

/**
 * Indented Markdown → tree.
 *
 * Headings and list items share one rank axis: a heading of level L ranks at
 * `L * 100`, a list item under it at `heading * 100 + indent + 1`, so `##` can
 * never end up nested inside a bullet of the `#` above it.
 */
export function parseMarkdownMindmap(text: string): MindTree {
  const t = new TreeBuilder();
  let heading = 0;
  for (const raw of outlineBody(text)) {
    if (!raw.trim()) continue;
    const h = HEADING.exec(raw.trim());
    if (h) {
      heading = h[1].length;
      t.add(heading * 100, cleanMindLabel(h[2]), heading === 1 ? 'ellipse' : 'process',
        heading === 1 ? 'circle' : 'square', linkOf(h[2]));
      continue;
    }
    const b = BULLET.exec(raw);
    if (!b) continue;   // prose between sections is context, not a branch
    const indent = Math.floor(b[1].replace(/\t/g, '  ').length / 2);
    t.add(heading * 100 + indent + 1, cleanMindLabel(b[2]), 'process', 'square', linkOf(b[2]));
  }
  if (!t.nodes.length) t.warnings.push('no headings or list items found');
  return { nodes: t.nodes, warnings: t.warnings };
}

/** The first `[text](url)` target, kept so a markmap link survives the import. */
const linkOf = (s: string): string | undefined => /\[[^\]]+\]\(([^)\s]+)/.exec(s)?.[1];

// ═════════════════════════════════════════════════ tree → Doc

const MIND_CANDIDATES: { dir: Direction; algorithm: 'tree' | 'radial' | 'layered' | 'force' }[] = [
  { dir: 'right', algorithm: 'tree' },
  { dir: 'down', algorithm: 'tree' },
  { dir: 'left', algorithm: 'tree' },
  { dir: 'up', algorithm: 'tree' },
  { dir: 'right', algorithm: 'radial' },
  { dir: 'right', algorithm: 'layered' },
  { dir: 'down', algorithm: 'layered' },
];

/**
 * Tree → Doc, through the flowchart builder's placement search.
 *
 * Depth drives size: the centre is the biggest box and leaves the smallest, so
 * a reader can see the hierarchy without following a single connector. Edges
 * carry no arrowhead — a mind map's links are containment, not flow.
 */
export function docOfMindTree(tree: MindTree, title: string, kind: string): Doc {
  const nodes = new Map<string, FlowNode>();
  const edges: FlowEdge[] = [];
  const byId = new Map(tree.nodes.map((m) => [m.id, m]));
  for (const m of tree.nodes) {
    const font = m.depth === 0 ? 16 : m.depth === 1 ? 14 : 13;
    const w = Math.round(Math.max(96, Math.min(260, m.label.length * font * 0.58 + 36)));
    const h = m.depth === 0 ? 72 : m.depth === 1 ? 58 : 48;
    const node: FlowNode = {
      id: m.id,
      kind: m.kind,
      label: m.label,
      parent: null,
      classes: m.classes,
      shaped: true,
      size: { w, h },
      style: { fontSize: font, fontWeight: m.depth === 0 ? 700 : m.depth === 1 ? 600 : 500 },
    };
    nodes.set(m.id, node);
    if (m.parent && byId.has(m.parent)) {
      edges.push({
        from: m.parent, to: m.id, headless: true, endHead: 'none',
        styleKey: 'default', edgeStyle: { end: 'none' },
      });
    }
  }
  const ir: FlowGraphIR = {
    nodes, groups: new Map(), edges,
    classDefs: new Map(), inlineStyles: new Map(), warnings: tree.warnings,
  };
  const doc = docOfFlowIR(ir, {
    dir: 'LR', title, kind, routing: 'curved',
    candidates: MIND_CANDIDATES, searchAlways: true,
    // the placement search over tree / radial / layered is judged on its own
    // score; balanced coordinates (M21) were measured on flowcharts only
    coordinates: 'relaxed',
  });
  for (const m of tree.nodes) {
    const n = doc.nodes[m.id];
    if (!n) continue;
    n.meta = { mermaidShape: m.shape, depth: m.depth, ...(m.note ? { note: m.note } : {}) };
  }
  return doc;
}
