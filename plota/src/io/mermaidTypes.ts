/**
 * The Mermaid diagram types beyond `flowchart` and `sequenceDiagram`.
 *
 * Measured before this module existed (`tests/mermaidCorpus.mjs`, 14 Mermaid
 * snippets taken from Mermaid's own docs): 2 produced a Doc, and both were
 * wrong — `classDiagram` fell through to the flowchart reader and gave 6 shapes
 * with 0 connectors, `quadrantChart` gave 9 shapes and 2 connectors made out of
 * its axis lines. Everything else answered `unsupported diagram type`.
 *
 * Every reader here builds a `FlowGraphIR` and hands it to `docOfFlowIR`, so
 * container nesting, the scored placement search and edge-port selection are
 * the ones the flowchart reader already ships — this file only does syntax.
 * That is why a composite `state … { … }` nests exactly like a `subgraph`.
 *
 * What is *not* here, and why: `gantt`, `pie`, `quadrantChart`, `gitGraph`,
 * `xychart` and `block-beta` are charts and grids, not shape-and-connector
 * drawings. Mapping them onto nodes and edges would produce something that
 * parses and measures well but is not the diagram the user pasted, so they are
 * refused *by name* instead (see `MERMAID_TYPE_RE` and `mermaidToDoc`).
 * Mermaid 11 spells several of them without `-beta` (`xychart`, `sankey`,
 * `packet`) and adds `kanban`, `radar-beta` and `treemap-beta`: unnamed here,
 * `xychart` was drawn as five shapes out of its `y-axis 0 --> 100` line and the
 * rest answered "not Mermaid" (CONFORMANCE-1). A bare word must stand alone on
 * its line, so a header-less `kanban --> done` is still read as a flowchart.
 */
import type { Doc, EdgeStyle, NodeStyle, ShapeKind } from '../engine/types.ts';
import { erdEntitySize, erdEntityStyle, formatAttribute } from '../stencils/erd.ts';
import { docOfFlowIR } from './mermaidFlowchart.ts';
import type { FlowEdge, FlowGraphIR, FlowGroup, FlowNode } from './mermaidFlowchart.ts';
import { cleanLabel } from './mermaidFlowchart.ts';
import { estimateTextWidth } from './text.ts';

export interface TypedOk { ok: true; doc: Doc; warnings: string[] }
export interface TypedErr { ok: false; error: string }
export type TypedResult = TypedOk | TypedErr;

/** Every diagram word Mermaid opens a block with, supported or not. */
export const MERMAID_TYPE_RE =
  /^(flowchart|graph|sequenceDiagram|mindmap|classDiagram-v2|classDiagram|stateDiagram-v2|stateDiagram|erDiagram|journey|timeline|gantt|pie|quadrantChart|gitGraph|C4Context|C4Container|C4Component|C4Dynamic|C4Deployment|requirementDiagram|block-beta|xychart-beta|sankey-beta|packet-beta|architecture-beta|zenuml|info|radar-beta|treemap-beta|xychart(?=\s*(?:horizontal|vertical)?\s*$)|(?:sankey|packet|kanban|treemap)(?=\s*$))\b/i;

/** Named in the refusal message, so "unsupported" is actionable. */
export const SUPPORTED_TYPES = [
  'flowchart/graph', 'sequenceDiagram', 'mindmap', 'classDiagram',
  'stateDiagram-v2', 'erDiagram', 'journey', 'timeline', 'C4Context',
  'C4Container', 'C4Component', 'C4Dynamic', 'C4Deployment',
  'requirementDiagram', 'architecture-beta', 'block-beta', 'gitGraph',
  'and indented-Markdown (markmap) outlines',
];

// ═════════════════════════════════════════════════ shared helpers

const emptyIR = (): FlowGraphIR => ({
  nodes: new Map(), groups: new Map(), edges: [],
  classDefs: new Map(), inlineStyles: new Map(), warnings: [],
});

const ROW = 18;

/** A title band over `rows` body lines, wide enough for the widest of them. */
function boxFor(title: string, rows: string[], min = 168, max = 420): { w: number; h: number } {
  const tw = estimateTextWidth(title, 13.5, 650);
  const bw = rows.reduce((a, r) => Math.max(a, estimateTextWidth(r, 11.5, 450)), 0);
  return {
    w: Math.round(Math.max(min, Math.min(max, Math.max(tw, bw) + 34))),
    h: Math.round(Math.max(56, 34 + rows.length * ROW)),
  };
}

interface AddOpts {
  kind?: ShapeKind;
  body?: string;
  size?: { w: number; h: number };
  style?: NodeStyle;
  styleKey?: string;
  parent?: string | null;
}

/** Declare-or-update, so a node mentioned by an edge before its block works. */
function touch(ir: FlowGraphIR, id: string, label: string, opts: AddOpts = {}): FlowNode {
  const cur = ir.nodes.get(id);
  if (cur) {
    if (label && !cur.shaped) { cur.label = label; cur.shaped = true; }
    if (opts.kind) cur.kind = opts.kind;
    if (opts.body !== undefined) cur.body = opts.body;
    if (opts.size) cur.size = opts.size;
    if (opts.style) cur.style = { ...(cur.style ?? {}), ...opts.style };
    if (opts.styleKey) cur.styleKey = opts.styleKey;
    if (opts.parent !== undefined) cur.parent = opts.parent;
    return cur;
  }
  const n: FlowNode = {
    // `label` is used verbatim, including empty: a stateDiagram `[*]` terminal
    // is a filled pip with no text, and falling back to the id printed
    // `st_term0` inside it
    id, kind: opts.kind ?? 'process', label,
    parent: opts.parent ?? null, classes: [], shaped: !!label,
    ...(opts.body !== undefined ? { body: opts.body } : {}),
    ...(opts.size ? { size: opts.size } : {}),
    ...(opts.style ? { style: opts.style } : {}),
    ...(opts.styleKey ? { styleKey: opts.styleKey } : {}),
  };
  ir.nodes.set(id, n);
  return n;
}

const link = (ir: FlowGraphIR, from: string, to: string, label?: string, style?: EdgeStyle, dashed = false): void => {
  ir.edges.push({
    from, to, ...(label ? { label } : {}), ...(dashed ? { dashed: true } : {}),
    ...(style ? { edgeStyle: style } : {}),
  } as FlowEdge);
};

const group = (ir: FlowGraphIR, id: string, title: string, parent: string | null): FlowGroup => {
  const g: FlowGroup = { id, title, parent, direction: null };
  ir.groups.set(id, g);
  return g;
};

/** Strip a trailing `{` and tell the caller a block opened on this line. */
const opensBlock = (s: string): boolean => /\{\s*$/.test(s);

// ═════════════════════════════════════════════════ classDiagram

/**
 * Left-hand markers belong to the *left* class, so `Animal <|-- Duck` is an
 * edge Duck → Animal with the hollow triangle at Animal. Getting this backwards
 * is the classic class-diagram import bug: every inheritance arrow points the
 * wrong way and the layout ranks the subclasses above their base.
 */
const CLASS_OPS: Record<string, { swap: boolean; head: EdgeStyle['end']; dashed: boolean }> = {
  '<|--': { swap: true, head: 'generalization', dashed: false },
  '--|>': { swap: false, head: 'generalization', dashed: false },
  '<|..': { swap: true, head: 'generalization', dashed: true },
  '..|>': { swap: false, head: 'generalization', dashed: true },
  '*--': { swap: true, head: 'composition', dashed: false },
  '--*': { swap: false, head: 'composition', dashed: false },
  'o--': { swap: true, head: 'aggregation', dashed: false },
  '--o': { swap: false, head: 'aggregation', dashed: false },
  '<--': { swap: true, head: 'arrow', dashed: false },
  '-->': { swap: false, head: 'arrow', dashed: false },
  '<..': { swap: true, head: 'arrow', dashed: true },
  '..>': { swap: false, head: 'arrow', dashed: true },
  '--': { swap: false, head: 'none', dashed: false },
  '..': { swap: false, head: 'none', dashed: true },
};

const CLASS_REL = new RegExp(
  '^([A-Za-z_][\\w~.]*)\\s*(?:"([^"]*)"\\s*)?'
  + '(<\\|--|--\\|>|<\\|\\.\\.|\\.\\.\\|>|\\*--|--\\*|o--|--o|<--|-->|<\\.\\.|\\.\\.>|--|\\.\\.)'
  + '\\s*(?:"([^"]*)"\\s*)?([A-Za-z_][\\w~.]*)\\s*(?::\\s*(.*))?$',
);

function parseClassDiagram(lines: string[]): TypedResult {
  const ir = emptyIR();
  const members = new Map<string, string[]>();
  const stereo = new Map<string, string>();
  const push = (id: string, m: string): void => {
    const list = members.get(id) ?? [];
    list.push(m);
    members.set(id, list);
  };

  let open: string | null = null;
  let notes = 0;
  for (const raw of lines) {
    const s = raw.replace(/%%.*$/, '').trim();
    if (!s) continue;
    if (open) {
      if (s === '}') { open = null; continue; }
      const st = /^<<(.+)>>$/.exec(s);
      if (st) { stereo.set(open, st[1].trim()); continue; }
      push(open, s.replace(/\s*:\s*$/, ''));
      continue;
    }
    // `note for X "…"` beside its class, tied by a dotted line; `note "…"` on
    // its own (both were skipped without a word)
    const nm = /^note\s+(?:for\s+([A-Za-z_][\w~.]*)\s+)?"((?:[^"\\]|\\.)*)"\s*$/i.exec(s);
    if (nm) {
      const text = nm[2].replace(/\\n/g, '\n').split('\n').map((r) => cleanLabel(r)).join('\n');
      const rows = text.split('\n');
      const id = `cls_note${notes++}`;
      touch(ir, id, text, {
        kind: 'note',
        size: { w: Math.round(Math.max(120, Math.min(260, ...rows.map((r) => estimateTextWidth(r, 12.4, 400) + 30)))), h: Math.max(44, 22 + rows.length * 17) },
      });
      if (nm[1]) { touch(ir, nm[1], nm[1]); link(ir, id, nm[1], undefined, { start: 'none', end: 'none', strokeStyle: 'dotted' }, true); }
      continue;
    }
    if (/^(direction|title|click|style|cssClass|link|callback)\b/i.test(s)) continue;
    if (/^namespace\b/i.test(s)) continue;
    if (s === '}') continue;

    let m = /^class\s+([A-Za-z_][\w~.]*)\s*(?:\[[^\]]*\])?\s*(?:~[^~]*~)?\s*(\{)?\s*$/.exec(s);
    if (m) {
      touch(ir, m[1], m[1]);
      if (m[2] || opensBlock(s)) open = m[1];
      continue;
    }
    m = /^class\s+([A-Za-z_][\w~.]*)\s*\{(.*)\}$/.exec(s);
    if (m) { touch(ir, m[1], m[1]); if (m[2].trim()) push(m[1], m[2].trim()); continue; }

    const rel = CLASS_REL.exec(s);
    if (rel && CLASS_OPS[rel[3]]) {
      const [, a, ca, op, cb, b, text] = rel;
      const spec = CLASS_OPS[op];
      const label = [ca, cleanLabel(text ?? ''), cb].filter(Boolean).join(' ').trim();
      touch(ir, a, a);
      touch(ir, b, b);
      link(ir, spec.swap ? b : a, spec.swap ? a : b, label || undefined, { end: spec.head }, spec.dashed);
      continue;
    }

    // `Animal : +int age` — a member declared outside a block
    m = /^([A-Za-z_][\w~.]*)\s*:\s*(.+)$/.exec(s);
    if (m) {
      const st = /^<<(.+)>>$/.exec(m[2].trim());
      touch(ir, m[1], m[1]);
      if (st) stereo.set(m[1], st[1].trim()); else push(m[1], m[2].trim());
      continue;
    }
    ir.warnings.push(`could not read "${s}"`);
  }

  if (!ir.nodes.size) return { ok: false, error: 'no classes found in the classDiagram' };

  for (const n of ir.nodes.values()) {
    if (n.kind === 'note') continue;
    const list = (members.get(n.id) ?? []).map((l) => cleanLabel(l));
    // UML orders attributes above operations; `umlClass` draws the divider on
    // the `--` line (see stencils/uml.ts `compartments`)
    const ops = list.filter((l) => l.includes('('));
    const attrs = list.filter((l) => !l.includes('('));
    const rows = ops.length && attrs.length ? [...attrs, '--', ...ops] : [...attrs, ...ops];
    n.body = rows.join('\n');
    n.kind = /interface/i.test(stereo.get(n.id) ?? '') ? 'umlInterface' : 'umlClass';
    n.styleKey = n.kind;
    n.size = boxFor(n.id, rows.filter((r) => r !== '--'));
    n.style = { align: 'left', valign: 'top', bodyColor: 'none' };
    if (stereo.has(n.id)) n.label = n.id;
  }
  return {
    ok: true,
    warnings: ir.warnings,
    doc: docOfFlowIR(ir, { dir: 'TD', title: 'Imported class diagram', kind: 'classDiagram' }),
  };
}

// ═════════════════════════════════════════════════ stateDiagram-v2

function parseStateDiagram(lines: string[]): TypedResult {
  const ir = emptyIR();
  const stack: string[] = [];
  const alias = new Map<string, string>();
  let terminals = 0;

  const scope = (): string | null => (stack.length ? stack[stack.length - 1] : null);

  /** `[*]` is a different node each time: a start pip, then an end pip. */
  const ref = (raw: string, asSource: boolean): string => {
    const t = raw.trim();
    if (t === '[*]') {
      const id = `st_term${terminals++}`;
      touch(ir, id, '', {
        kind: asSource ? 'start' : 'stop', size: { w: 26, h: 26 },
        parent: scope(), style: { fill: '#0B1F3A' },
      });
      return id;
    }
    const id = t.replace(/^"|"$/g, '');
    // a composite state is a frame: named in a transition after its block it
    // stays one (a `touch` here made it a state box laid over its own
    // children — COMPOSITE-STATE)
    if (ir.groups.has(id)) return id;
    touch(ir, id, alias.get(id) ?? id, { parent: ir.nodes.get(id)?.parent ?? scope() });
    return id;
  };

  // `note left of X : text`, or `note right of X` … `end note`: a note beside
  // its state, tied to it by a dotted line (they used to be skipped)
  let notes = 0;
  let openNote: { of: string; lines: string[] } | null = null;
  const addNote = (of: string, text: string): void => {
    const target = ref(of, false);
    const owner = ir.groups.get(target)?.parent ?? ir.nodes.get(target)?.parent ?? scope();
    const rows = text.split('\n');
    const id = `st_note${notes++}`;
    touch(ir, id, text, {
      kind: 'note', parent: owner,
      size: { w: Math.round(Math.max(120, Math.min(260, ...rows.map((r) => estimateTextWidth(r, 12.4, 400) + 30)))), h: Math.max(44, 22 + rows.length * 17) },
    });
    link(ir, id, target, undefined, { start: 'none', end: 'none', strokeStyle: 'dotted' }, true);
  };

  for (const raw of lines) {
    const s = raw.replace(/%%.*$/, '').trim();
    if (openNote) {
      if (/^end\s+note$/i.test(s)) { addNote(openNote.of, openNote.lines.join('\n')); openNote = null; }
      else if (s) openNote.lines.push(cleanLabel(s));
      continue;
    }
    if (!s) continue;
    const nm = /^note\s+(?:left|right)\s+of\s+("[^"]+"|[^\s:]+)\s*(?::\s*(.*))?$/i.exec(s);
    if (nm) {
      if (nm[2] !== undefined) addNote(nm[1], cleanLabel(nm[2]));
      else openNote = { of: nm[1], lines: [] };
      continue;
    }
    if (/^(direction|title|classDef|class|style)\b/i.test(s)) continue;
    if (s === '}' || /^--$/.test(s)) { if (s === '}') stack.pop(); continue; }

    // `state "long description" as id`
    let m = /^state\s+"([^"]*)"\s+as\s+([A-Za-z_][\w.-]*)\s*$/.exec(s);
    if (m) { alias.set(m[2], cleanLabel(m[1])); touch(ir, m[2], cleanLabel(m[1]), { parent: scope() }); continue; }

    // `state id <<choice>>`
    m = /^state\s+([A-Za-z_][\w.-]*)\s*<<(fork|join|choice)>>\s*$/i.exec(s);
    if (m) {
      const k: ShapeKind = m[2].toLowerCase() === 'choice' ? 'decision' : 'rect';
      touch(ir, m[1], m[2].toLowerCase() === 'choice' ? '' : '', {
        kind: k, parent: scope(),
        size: k === 'decision' ? { w: 54, h: 54 } : { w: 120, h: 12 },
        style: k === 'rect' ? { fill: '#0B1F3A' } : undefined,
      });
      continue;
    }

    // composite state — a container, handled exactly like a `subgraph`
    m = /^state\s+(?:"([^"]*)"\s+as\s+)?([A-Za-z_][\w.-]*)\s*\{\s*$/.exec(s);
    if (m) {
      const id = m[2];
      group(ir, id, cleanLabel(m[1] ?? alias.get(id) ?? id), scope());
      ir.nodes.delete(id);
      stack.push(id);
      continue;
    }

    const t = /^(.+?)\s*-->\s*([^:]+?)\s*(?::\s*(.*))?$/.exec(s);
    if (t) {
      const from = ref(t[1], true);
      const to = ref(t[2], false);
      link(ir, from, to, cleanLabel(t[3] ?? '') || undefined, { end: 'arrow' });
      continue;
    }
    m = /^state\s+([A-Za-z_][\w.-]*)\s*$/.exec(s);
    if (m) { touch(ir, m[1], alias.get(m[1]) ?? m[1], { parent: scope() }); continue; }
    ir.warnings.push(`could not read "${s}"`);
  }

  if (!ir.nodes.size) return { ok: false, error: 'no states found in the stateDiagram' };
  for (const n of ir.nodes.values()) {
    if (n.kind === 'process' && !n.size) n.size = boxFor(n.label, [], 132, 260);
  }
  return {
    ok: true,
    warnings: ir.warnings,
    doc: docOfFlowIR(ir, { dir: 'TD', title: 'Imported state diagram', kind: 'stateDiagram' }),
  };
}

// ═════════════════════════════════════════════════ erDiagram

/**
 * Crow's-foot ends, in the app's own `ArrowHead` vocabulary — the very markers
 * `stencils/erdRelations.ts` offers in the inspector, so an imported ERD is
 * indistinguishable from one drawn here and can be edited with the same menu.
 */
const CROW: Record<string, EdgeStyle['start']> = {
  '||': 'crowOne', '|o': 'crowZeroOne', 'o|': 'crowZeroOne',
  '}|': 'crowOneMany', '|{': 'crowOneMany',
  '}o': 'crowZeroMany', 'o{': 'crowZeroMany',
};

const ER_REL = /^(\S+)\s+([|}o][|o{}])(--|\.\.)([|}o][|o{}])\s+(\S+)\s*:\s*(.*)$/;

function parseErDiagram(lines: string[]): TypedResult {
  const ir = emptyIR();
  const attrs = new Map<string, string[]>();
  let open: string | null = null;

  for (const raw of lines) {
    const s = raw.replace(/%%.*$/, '').trim();
    if (!s) continue;
    if (open) {
      if (s === '}') { open = null; continue; }
      // mermaid writes `type name [PK] ["comment"]`; the app writes `PK name: type`
      const m = /^([\w[\]<>(),]+)\s+([\w-]+)(?:\s+(PK|FK|UK))?(?:\s+"([^"]*)")?\s*,?\s*$/.exec(s);
      const list = attrs.get(open) ?? [];
      list.push(m
        ? formatAttribute({ marker: (m[3] === 'UK' ? 'UQ' : m[3] ?? null) as never, name: m[2], type: m[1] })
        : s);
      attrs.set(open, list);
      continue;
    }
    if (/^(title|direction)\b/i.test(s)) continue;

    const rel = ER_REL.exec(s);
    if (rel) {
      const [, a, l, mid, r, b, label] = rel;
      touch(ir, a, a);
      touch(ir, b, b);
      link(ir, a, b, cleanLabel(label) || undefined,
        { start: CROW[l] ?? 'crowOne', end: CROW[r] ?? 'crowMany' }, mid === '..');
      continue;
    }
    const blk = /^(\S+)\s*\{\s*$/.exec(s);
    if (blk) { touch(ir, blk[1], blk[1]); open = blk[1]; attrs.set(blk[1], attrs.get(blk[1]) ?? []); continue; }
    const bare = /^([A-Za-z_][\w-]*)\s*$/.exec(s);
    if (bare) { touch(ir, bare[1], bare[1]); continue; }
    ir.warnings.push(`could not read "${s}"`);
  }

  if (!ir.nodes.size) return { ok: false, error: 'no entities found in the erDiagram' };
  for (const n of ir.nodes.values()) {
    const body = (attrs.get(n.id) ?? []).join('\n');
    n.body = body;
    n.kind = 'erdEntity';
    n.styleKey = 'erdEntity';
    n.style = erdEntityStyle(undefined);
    const [w, h] = erdEntitySize({ text: n.label, body });
    n.size = { w, h };
  }
  return {
    ok: true,
    warnings: ir.warnings,
    doc: docOfFlowIR(ir, { dir: 'TD', title: 'Imported ER diagram', kind: 'erDiagram' }),
  };
}

// ═════════════════════════════════════════════════ journey

function parseJourney(lines: string[]): TypedResult {
  const ir = emptyIR();
  let section: string | null = null;
  let n = 0;
  let prev: string | null = null;
  let title = 'Imported user journey';

  for (const raw of lines) {
    const s = raw.replace(/%%.*$/, '').trim();
    if (!s) continue;
    let m = /^title\s+(.+)$/i.exec(s);
    if (m) { title = cleanLabel(m[1]); continue; }
    m = /^section\s+(.+)$/i.exec(s);
    if (m) { section = `sec${ir.groups.size}`; group(ir, section, cleanLabel(m[1]), null); continue; }

    // `Make tea: 5: Me, Cat` — task, satisfaction 0..5, then the actors
    m = /^(.+?)\s*:\s*(\d+)\s*(?::\s*(.*))?$/.exec(s);
    if (!m) { ir.warnings.push(`could not read "${s}"`); continue; }
    const id = `task${n++}`;
    const actors = cleanLabel(m[3] ?? '');
    const score = Number(m[2]);
    const body = [actors, `${score}/5`].filter(Boolean).join('  ·  ');
    touch(ir, id, cleanLabel(m[1]), {
      kind: 'card', body, parent: section,
      size: boxFor(cleanLabel(m[1]), [body], 150, 260),
      // 1 is a bad step and 5 a good one; the fill carries that at a glance
      style: { fill: score >= 4 ? '#E8F5EC' : score >= 3 ? '#FFF7E0' : '#FDECEC', align: 'left' },
    });
    if (prev) link(ir, prev, id, undefined, { end: 'arrow' });
    prev = id;
  }
  if (!ir.nodes.size) return { ok: false, error: 'no tasks found in the journey' };
  return { ok: true, warnings: ir.warnings, doc: docOfFlowIR(ir, { dir: 'LR', title, kind: 'journey' }) };
}

// ═════════════════════════════════════════════════ timeline

function parseTimeline(lines: string[]): TypedResult {
  const ir = emptyIR();
  let title = 'Imported timeline';
  let section: string | null = null;
  let period: string | null = null;
  let prevPeriod: string | null = null;
  let n = 0;

  const addEvents = (into: string, texts: string[]): void => {
    for (const t of texts) {
      const label = cleanLabel(t);
      if (!label) continue;
      const id = `ev${n++}`;
      touch(ir, id, label, {
        kind: 'card', parent: into, size: boxFor(label, [], 140, 250),
      });
    }
  };

  for (const raw of lines) {
    const s = raw.replace(/%%.*$/, '').trim();
    if (!s) continue;
    let m = /^title\s+(.+)$/i.exec(s);
    if (m) { title = cleanLabel(m[1]); continue; }
    m = /^section\s+(.+)$/i.exec(s);
    if (m) { section = `tsec${ir.groups.size}`; group(ir, section, cleanLabel(m[1]), null); period = null; continue; }

    const parts = s.split(':');
    if (parts.length >= 2) {
      period = `per${ir.groups.size}`;
      group(ir, period, cleanLabel(parts[0]), section);
      addEvents(period, parts.slice(1));
      // periods are chained so the reading order is the timeline's order, not
      // whatever the packer happened to produce
      if (prevPeriod) link(ir, prevPeriod, period, undefined, { end: 'none' });
      prevPeriod = period;
      continue;
    }
    // a continuation line: another event in the period above
    if (period) { addEvents(period, [s]); continue; }
    ir.warnings.push(`could not read "${s}"`);
  }
  if (!ir.groups.size) return { ok: false, error: 'no periods found in the timeline' };
  return { ok: true, warnings: ir.warnings, doc: docOfFlowIR(ir, { dir: 'LR', title, kind: 'timeline' }) };
}

// ═════════════════════════════════════════════════ C4

const C4_KIND: { re: RegExp; kind: ShapeKind }[] = [
  // `SystemDb_Ext`, `ContainerQueue_Ext`: external is still a database / queue
  { re: /Db(_Ext)?$/, kind: 'store' },
  { re: /Queue(_Ext)?$/, kind: 'queue' },
  { re: /^Person/, kind: 'person' },
  { re: /^(System|Container|Component|Node)/, kind: 'component' },
];

/** `Person(id, "label", "desc")` — commas inside the quotes must survive. */
function c4Args(body: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quote = false;
  for (const c of body) {
    if (c === '"') { quote = !quote; continue; }
    if (c === ',' && !quote) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}

function parseC4(lines: string[]): TypedResult {
  const ir = emptyIR();
  const stack: string[] = [];
  let title = 'Imported C4 diagram';

  for (const raw of lines) {
    const s = raw.replace(/%%.*$/, '').trim();
    if (!s) continue;
    if (s === '}') { stack.pop(); continue; }
    const t = /^title\s+(.+)$/i.exec(s);
    if (t) { title = cleanLabel(t[1]); continue; }
    if (/^(UpdateElementStyle|UpdateRelStyle|UpdateLayoutConfig|SHOW_LEGEND)\b/i.test(s)) continue;

    const call = /^([A-Za-z_][\w]*)\s*\(([\s\S]*?)\)\s*\{?\s*$/.exec(s);
    if (!call) { ir.warnings.push(`could not read "${s}"`); continue; }
    const [, fn, body] = call;
    const args = c4Args(body);

    if (/Boundary$/i.test(fn)) {
      const id = args[0] || `bnd${ir.groups.size}`;
      group(ir, id, args[1] || id, stack.length ? stack[stack.length - 1] : null);
      if (opensBlock(s)) stack.push(id);
      continue;
    }
    if (/^(Bi)?Rel/i.test(fn)) {
      const label = [args[2], args[3]].filter(Boolean).map((x) => cleanLabel(x)).join(' · ');
      link(ir, args[0], args[1], label || undefined,
        /^BiRel/i.test(fn) ? { start: 'arrow', end: 'arrow' } : { end: 'arrow' });
      continue;
    }
    const kind = C4_KIND.find((k) => k.re.test(fn))?.kind ?? 'component';
    const label = cleanLabel(args[1] ?? args[0]);
    const desc = cleanLabel(args[2] ?? '');
    // a cylinder's caps and a queue's ends take room a box does not: sized like
    // a box, a ContainerDb's caption shrank to ~6 px (C4-PERSON)
    const box = boxFor(label, desc ? [desc] : [], 170, 300);
    touch(ir, args[0], label, {
      kind, body: desc || undefined, parent: stack.length ? stack[stack.length - 1] : null,
      size: kind === 'store' ? { w: box.w, h: box.h + 40 } : kind === 'queue' ? { w: box.w + 40, h: box.h } : box,
      style: { valign: 'top' },
    });
  }
  if (!ir.nodes.size) return { ok: false, error: 'no elements found in the C4 diagram' };
  return { ok: true, warnings: ir.warnings, doc: docOfFlowIR(ir, { dir: 'TD', title, kind: 'c4' }) };
}

// ═════════════════════════════════════════════════ requirementDiagram

const REQ_TYPES =
  /^(requirement|functionalRequirement|interfaceRequirement|performanceRequirement|physicalRequirement|designConstraint|element)\b/;

function parseRequirement(lines: string[]): TypedResult {
  const ir = emptyIR();
  const fields = new Map<string, string[]>();
  let open: string | null = null;

  for (const raw of lines) {
    const s = raw.replace(/%%.*$/, '').trim();
    if (!s) continue;
    if (open) {
      if (s === '}') { open = null; continue; }
      const list = fields.get(open) ?? [];
      list.push(cleanLabel(s.replace(/\s*:\s*/, ': ')));
      fields.set(open, list);
      continue;
    }
    const decl = REQ_TYPES.exec(s);
    if (decl) {
      const m = /^\w+\s+([\w.-]+)\s*\{?\s*$/.exec(s);
      if (m) {
        const isElement = decl[1] === 'element';
        touch(ir, m[1], m[1], { kind: isElement ? 'note' : 'component' });
        fields.set(m[1], [decl[1] === 'requirement' ? '' : decl[1]].filter(Boolean));
        if (opensBlock(s)) open = m[1];
        continue;
      }
    }
    // `a - satisfies -> b` and `a <- satisfies - b`
    const rel = /^([\w.-]+)\s*(<-|-)\s*([\w]+)\s*(->|-)\s*([\w.-]+)\s*$/.exec(s);
    if (rel) {
      const back = rel[2] === '<-';
      touch(ir, rel[1], rel[1]);
      touch(ir, rel[5], rel[5]);
      link(ir, back ? rel[5] : rel[1], back ? rel[1] : rel[5], rel[3], { end: 'arrow' }, true);
      continue;
    }
    ir.warnings.push(`could not read "${s}"`);
  }
  if (!ir.nodes.size) return { ok: false, error: 'no requirements found in the requirementDiagram' };
  for (const n of ir.nodes.values()) {
    const rows = fields.get(n.id) ?? [];
    n.body = rows.join('\n');
    n.size = boxFor(n.label, rows, 180, 340);
    n.style = { align: 'left', valign: 'top' };
  }
  return {
    ok: true, warnings: ir.warnings,
    doc: docOfFlowIR(ir, { dir: 'TD', title: 'Imported requirement diagram', kind: 'requirement' }),
  };
}

// ═════════════════════════════════════════════════ architecture-beta

function parseArchitectureBeta(lines: string[]): TypedResult {
  const ir = emptyIR();
  let title = 'Imported architecture diagram';
  const iconKind = (icon: string): ShapeKind => {
    const k = icon.toLowerCase();
    if (k.includes('database') || k.includes('disk') || k.includes('storage')) return 'store';
    if (k.includes('cloud') || k.includes('internet')) return 'cloud';
    if (k.includes('user') || k.includes('actor') || k.includes('person')) return 'person';
    return 'component';
  };
  for (const raw of lines) {
    const s = raw.replace(/%%.*$/, '').trim();
    if (!s) continue;
    const tm = /^title\s+(.+)$/i.exec(s);
    if (tm) { title = cleanLabel(tm[1]); continue; }
    const gm = /^group\s+([\w.-]+)(?:\(([^)]*)\))?(?:\[([^\]]*)\])?(?:\s+in\s+([\w.-]+))?\s*$/i.exec(s);
    if (gm) {
      group(ir, gm[1], cleanLabel(gm[3] || gm[1]), gm[4] ?? null);
      continue;
    }
    const sm = /^service\s+([\w.-]+)(?:\(([^)]*)\))?(?:\[([^\]]*)\])?(?:\s+in\s+([\w.-]+))?\s*$/i.exec(s);
    if (sm) {
      touch(ir, sm[1], cleanLabel(sm[3] || sm[1]), {
        kind: iconKind(sm[2] ?? ''),
        parent: sm[4] ?? null,
      });
      continue;
    }
    const jm = /^(?:junction|edge)\s+([\w.-]+)(?:\s+in\s+([\w.-]+))?\s*$/i.exec(s);
    if (jm) {
      touch(ir, jm[1], jm[1], { kind: 'ellipse', parent: jm[2] ?? null });
      continue;
    }
    const em = /^([\w.-]+)(?:\{group\})?(?::[LRTB])?\s*(<)?--(?:\s*"([^"]*)"\s*--)?(>)?\s*(?:[LRTB]:)?([\w.-]+)(?:\{group\})?(?:\s*:\s*(.+))?$/i.exec(s);
    if (em) {
      const from = em[1], to = em[5], lbl = cleanLabel(em[3] || em[6] || '');
      if (!ir.groups.has(from) && !ir.nodes.has(from)) touch(ir, from, from, { kind: 'component' });
      if (!ir.groups.has(to) && !ir.nodes.has(to)) touch(ir, to, to, { kind: 'component' });
      link(ir, from, to, lbl || undefined, {
        start: em[2] ? 'arrow' : 'none',
        end: em[4] ? 'arrow' : 'none',
      });
      continue;
    }
    ir.warnings.push(`could not read "${s}"`);
  }
  if (!ir.nodes.size) return { ok: false, error: 'no services found in the architecture-beta diagram' };
  return { ok: true, warnings: ir.warnings, doc: docOfFlowIR(ir, { dir: 'LR', title, kind: 'c4' }) };
}

// ═════════════════════════════════════════════════ block-beta

function parseBlockBeta(lines: string[]): TypedResult {
  const ir = emptyIR();
  const stack: string[] = [];
  let autoGroup = 0;

  const parseToken = (tok: string, parent: string | null): string | null => {
    const t = tok.trim();
    if (!t || /^space(?::\d+)?$/i.test(t)) return null;
    const m = /^([\w.-]+)(.*?)(?::\d+)?$/.exec(t);
    if (!m) return null;
    const id = m[1];
    // Mermaid's block shapes, most specific first: a cylinder `[("…")]` or a
    // stadium `(["…"])` read by the plain `[…]`/`(…)` patterns lost its label
    // (`db[("Database")]` arrived as "db") — CONFORMANCE-1
    const SHAPES: [RegExp, ShapeKind][] = [
      [/^\[\("?([^"]*?)"?\)\]$/, 'store'],
      [/^\(\["?([^"]*?)"?\]\)$/, 'start'],
      [/^\(\("?([^"]*?)"?\)\)$/, 'ellipse'],
      [/^\[\["?([^"]*?)"?\]\]$/, 'process'],
      [/^\[[/\\]"?([^"]*?)"?[/\\]\]$/, 'data'],
      [/^\{+"?([^"]*?)"?\}+$/, 'decision'],
      [/^>"?([^"]*?)"?\]$/, 'process'],
      [/^\["?([^"]*?)"?\]$/, 'process'],
      [/^\("?([^"]*?)"?\)$/, 'process'],
    ];
    const body = m[2].trim();
    const hit = body ? SHAPES.map(([re, k]) => [re.exec(body), k] as const).find(([x]) => x) : undefined;
    if (body && !hit) return null;
    const rawLbl = hit?.[0]?.[1];
    const kind: ShapeKind = hit?.[1] ?? 'process';
    touch(ir, id, rawLbl !== undefined ? cleanLabel(rawLbl) : id, { kind, parent });
    return id;
  };

  for (const raw of lines) {
    const s = raw.replace(/%%.*$/, '').trim();
    if (!s) continue;
    if (/^columns\s+\d+\s*$/i.test(s)) continue;
    if (/^(?:classDef|class|style)\b/i.test(s)) continue;
    if (/^end\s*$/i.test(s)) { stack.pop(); continue; }
    const bm = /^block(?::([\w.-]+))?(?:\s*\["?([^"\]]*)"?\])?\s*$/i.exec(s);
    if (bm) {
      const gid = bm[1] || `block_${++autoGroup}`;
      group(ir, gid, cleanLabel(bm[2] || bm[1] || gid), stack[stack.length - 1] ?? null);
      stack.push(gid);
      continue;
    }
    const em = /^([\w.-]+)\s*(?:--\s*"([^"]*)"\s*-->|-->|---)\s*([\w.-]+)\s*$/.exec(s);
    if (em) {
      const parent = stack[stack.length - 1] ?? null;
      if (!ir.nodes.has(em[1]) && !ir.groups.has(em[1])) touch(ir, em[1], em[1], { parent });
      if (!ir.nodes.has(em[3]) && !ir.groups.has(em[3])) touch(ir, em[3], em[3], { parent });
      link(ir, em[1], em[3], em[2] ? cleanLabel(em[2]) : undefined, { end: s.includes('>') ? 'arrow' : 'none' });
      continue;
    }
    const tokens = s.match(/[\w.-]+(?:>[^\]]*\]|\[\["[^"]*"\]\]|\["[^"]*"\]|\(\("[^"]*"\)\)|\("[^"]*"\)|\{+"[^"]*"\}+|\[[^\]]*\]|\([^)]*\)|\{[^}]*\})?(?::\d+)?/g) ?? [];
    for (const tok of tokens) parseToken(tok, stack[stack.length - 1] ?? null);
  }
  if (!ir.nodes.size) return { ok: false, error: 'no blocks found in the block-beta diagram' };
  return { ok: true, warnings: ir.warnings, doc: docOfFlowIR(ir, { dir: 'LR', title: 'Imported block diagram', kind: 'block' }) };
}

// ═════════════════════════════════════════════════ gitGraph

function parseGitGraph(lines: string[]): TypedResult {
  const ir = emptyIR();
  let title = 'Imported git graph';
  let current = 'main';
  let seq = 0;
  const heads = new Map<string, string>();
  const ensureBranch = (name: string): string => {
    const gid = `branch_${name}`;
    if (!ir.groups.has(gid)) group(ir, gid, name, null);
    return gid;
  };
  ensureBranch(current);

  for (const raw of lines) {
    const s = raw.replace(/%%.*$/, '').trim();
    if (!s || /^options\b/i.test(s)) continue;
    const tm = /^title\s+(.+)$/i.exec(s);
    if (tm) { title = cleanLabel(tm[1]); continue; }
    const bm = /^branch\s+([\w./-]+)(?:\s+order:\s*\d+)?\s*$/i.exec(s);
    if (bm) {
      const b = bm[1];
      ensureBranch(b);
      const head = heads.get(current);
      if (head && !heads.has(b)) heads.set(b, head);
      continue;
    }
    const cm = /^(?:checkout|switch)\s+([\w./-]+)\s*$/i.exec(s);
    if (cm) {
      current = cm[1];
      ensureBranch(current);
      continue;
    }
    if (/^commit\b/i.test(s)) {
      const idM = /\bid:\s*"([^"]+)"/i.exec(s);
      const tagM = /\btag:\s*"([^"]+)"/i.exec(s);
      const n = ++seq;
      const cid = idM ? idM[1].replace(/\W+/g, '_') : `c${n}`;
      const label = idM ? (tagM ? `${idM[1]} [${tagM[1]}]` : idM[1]) : (tagM ? `c${n} [${tagM[1]}]` : `c${n}`);
      const gid = ensureBranch(current);
      touch(ir, cid, label, { kind: 'process', parent: gid });
      const prev = heads.get(current);
      if (prev) link(ir, prev, cid, undefined, { end: 'arrow' });
      heads.set(current, cid);
      continue;
    }
    const mm = /^merge\s+([\w./-]+)(.*)$/i.exec(s);
    if (mm) {
      const other = mm[1], rest = mm[2] ?? '';
      const idM = /\bid:\s*"([^"]+)"/i.exec(rest);
      const tagM = /\btag:\s*"([^"]+)"/i.exec(rest);
      const n = ++seq;
      const cid = idM ? idM[1].replace(/\W+/g, '_') : `m${n}`;
      const label = idM ? idM[1] : (tagM ? `merge ${other} [${tagM[1]}]` : `merge ${other}`);
      const gid = ensureBranch(current);
      touch(ir, cid, label, { kind: 'process', parent: gid });
      const prev = heads.get(current);
      if (prev) link(ir, prev, cid, undefined, { end: 'arrow' });
      const fromOther = heads.get(other);
      if (fromOther && fromOther !== prev) link(ir, fromOther, cid, 'merge', { end: 'arrow' }, true);
      heads.set(current, cid);
      continue;
    }
    ir.warnings.push(`could not read "${s}"`);
  }
  if (!ir.nodes.size) return { ok: false, error: 'no commits found in the gitGraph' };
  // `kind: 'gitGraph'` is what tells Tidy and the MCP its columns are its history (`detectStructure`)
  const doc = docOfFlowIR(ir, { dir: 'LR', title, kind: 'gitGraph' });
  return { ok: true, warnings: ir.warnings, doc: inCommitColumns(doc, [...ir.nodes.keys()], [...ir.groups.keys()]) };
}

/**
 * A git graph reads left to right in time: every commit has its own column,
 * in the order the source made it, whatever branch it is on. Laid out as a
 * flowchart, each branch lane was ranked on its own, so `feat-a` on `develop`
 * stood in the same column as `readme` on `main` before it, and a merge in
 * the column of the commit it merged (CONFORMANCE-1). The lanes keep the
 * flowchart's frames and paddings; the commits are put in time order on them.
 */
function inCommitColumns(doc: Doc, commits: string[], lanes: string[]): Doc {
  const kids = commits.map((id) => doc.nodes[id]).filter(Boolean);
  const frames = lanes.map((id) => doc.nodes[id]).filter(Boolean);
  if (!kids.length || !frames.length) return doc;
  const sample = kids.find((n) => n.parent && doc.nodes[n.parent]) ?? kids[0];
  const lane0 = sample.parent ? doc.nodes[sample.parent] : undefined;
  const side = lane0 ? sample.x - lane0.x : 26;
  const top = lane0 ? sample.y - lane0.y : 54;
  const bottom = lane0 ? lane0.y + lane0.h - (sample.y + sample.h) : 26;
  const step = Math.max(...kids.map((n) => n.w)) + 84;
  const rowH = Math.max(...kids.map((n) => n.h));
  const x0 = Math.min(...frames.map((f) => f.x));
  const y0 = Math.min(...frames.map((f) => f.y));
  const laneH = top + rowH + bottom;
  frames.forEach((f, li) => {
    f.meta = { ...(f.meta ?? {}), gitLane: true };
    const mine = kids.map((n, i) => ({ n, i })).filter(({ n }) => n.parent === f.id);
    f.y = y0 + li * (laneH + 84);
    f.h = laneH;
    const first = mine.length ? mine[0].i : 0, last = mine.length ? mine[mine.length - 1].i : 0;
    f.x = x0 + first * step;
    f.w = (last - first) * step + step - 84 + 2 * side;
    for (const { n, i } of mine) {
      n.x = x0 + side + i * step + Math.round((step - 84 - n.w) / 2);
      n.y = f.y + top + Math.round((rowH - n.h) / 2);
    }
  });
  for (const e of Object.values(doc.edges)) {
    e.from = { node: e.from.node };
    e.to = { node: e.to.node };
    delete e.waypoints;
  }
  doc.width = Math.max(doc.width, ...frames.map((f) => f.x + f.w + 48));
  doc.height = Math.max(doc.height, ...frames.map((f) => f.y + f.h + 48));
  return doc;
}

// ═════════════════════════════════════════════════ dispatch

/** `null` when the header is not one of the types this module reads. */
export function mermaidTypeToDoc(head: string, body: string[]): TypedResult | null {
  if (/^classDiagram(-v2)?\b/i.test(head)) return parseClassDiagram(body);
  if (/^stateDiagram(-v2)?\b/i.test(head)) return parseStateDiagram(body);
  if (/^erDiagram\b/i.test(head)) return parseErDiagram(body);
  if (/^journey\b/i.test(head)) return parseJourney(body);
  if (/^timeline\b/i.test(head)) return parseTimeline(body);
  if (/^C4(Context|Container|Component|Dynamic|Deployment)\b/i.test(head)) return parseC4(body);
  if (/^requirementDiagram\b/i.test(head)) return parseRequirement(body);
  if (/^architecture-beta\b/i.test(head)) return parseArchitectureBeta(body);
  if (/^block-beta\b/i.test(head)) return parseBlockBeta(body);
  if (/^gitGraph\b/i.test(head)) return parseGitGraph(body);
  return null;
}
