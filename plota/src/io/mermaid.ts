/**
 * Mermaid bridge — both directions.
 *
 *  `docToMermaid`  Doc → `flowchart TD` (or `sequenceDiagram` when the document
 *                  is built from actors and lifelines).
 *  `mermaidToDoc`  the common subset of `flowchart`/`graph` and
 *                  `sequenceDiagram` → Doc, laid out on a layered grid.
 *
 * The parser fails soft: it returns `{ ok: false, error }` instead of throwing.
 */
import type {
  DEdge, DiagramFile, DNode, Doc, ID, ShapeKind, Vec,
} from '../engine/types.ts';
import { THEME } from '../engine/theme.ts';
import { DEFAULT_THEME } from '../engine/themeTechnical.ts';
import { contentId } from '../layout/fingerprint.ts';
import { estimateTextWidth } from './text.ts';
import { docOfFlowIR, parseFlowchartIR } from './mermaidFlowchart.ts';
import type { BranchVariant } from './mermaidFlowchart.ts';
import { graphFeatures, lastPlan, planRepresentation, VIEWS_AUTO } from '../layout/compiler/plan/index.ts';
import { compileViews, decomposeBySections } from '../layout/compiler/views/index.ts';
import { docOfMindTree, parseMermaidMindmap } from './mindmap.ts';
import { MERMAID_TYPE_RE, mermaidTypeToDoc, SUPPORTED_TYPES } from './mermaidTypes.ts';
import { applyCommentNotes, notesToMermaid, readCommentNotes, registerShapeNotes } from './mermaidNotes.ts';

export interface ParseOk { ok: true; doc: Doc; warnings: string[] }
export interface ParseErr { ok: false; error: string }
export type ParseResult = ParseOk | ParseErr;

// ═════════════════════════════════════════════════ Doc → Mermaid
const isSequenceDoc = (doc: Doc): boolean =>
  Object.values(doc.nodes ?? {}).some((n) => n.kind === 'actor' || n.kind === 'lifeline');

const mmid = (id: string, seen: Map<string, string>): string => {
  const hit = seen.get(id);
  if (hit) return hit;
  let base = id.replace(/[^A-Za-z0-9_]/g, '_').replace(/^_+/, '') || 'n';
  if (/^\d/.test(base)) base = 'n' + base;
  let out = base, i = 2;
  while ([...seen.values()].includes(out)) out = `${base}${i++}`;
  seen.set(id, out);
  return out;
};

/** Mermaid chokes on unescaped quotes, pipes and newlines inside labels. */
const mmtext = (s: string): string =>
  s.replace(/\s+/g, ' ').replace(/"/g, '#quot;').replace(/\|/g, '#124;').trim();

function shapeWrap(kind: ShapeKind, label: string): string {
  const t = `"${mmtext(label)}"`;
  switch (kind) {
    case 'decision': return `{${t}}`;
    case 'start': case 'end': case 'stop': return `([${t}])`;
    case 'store': case 'database': return `[(${t})]`;
    case 'data': return `[/${t}/]`;
    case 'gate': return `{{${t}}}`;
    case 'ellipse': return `((${t}))`;
    case 'note': return `>${t}]`;
    case 'group': case 'plane': case 'lane': case 'card': case 'component':
      return `[[${t}]]`;
    // ── stencil libraries (additive, owned by src/stencils) ──────────
    case 'bpmnStart': case 'bpmnEnd': case 'bpmnIntermediate': case 'umlUseCase':
      return `((${t}))`;
    case 'bpmnGatewayExclusive': case 'bpmnGatewayParallel':
    case 'bpmnGatewayInclusive': case 'bpmnGatewayEvent': case 'erdRelationship':
      return `{${t}}`;
    case 'bpmnDataStore': case 'netStorage':
      return `[(${t})]`;
    case 'bpmnDataObject': case 'umlNote': case 'bpmnAnnotation':
      return `>${t}]`;
    case 'umlClass': case 'umlInterface': case 'umlPackage': case 'umlComponent':
    case 'erdEntity': case 'erdWeakEntity': case 'bpmnSubprocess': case 'netCluster':
      return `[[${t}]]`;
    case 'netCloud':
      return `((${t}))`;
    default: return `[${t}]`;
  }
}

function linkFor(e: DEdge, doc: Doc): string {
  const st = { ...THEME.edge.default, ...(doc.theme?.edge?.[e.styleKey ?? 'default'] ?? {}), ...(e.style ?? {}) };
  const dashed = st.strokeStyle === 'dashed' || st.strokeStyle === 'dotted';
  const start = st.start ?? 'none';
  const end = st.end ?? 'arrow';
  const bothArrows = start !== 'none' && end !== 'none';
  if (bothArrows) return dashed ? '<-.->' : (st.strokeWidth ?? 2) >= 3 ? '<==>' : '<-->';
  if (end === 'circle') return dashed ? '-.-o' : '--o';
  if (end === 'bar') return dashed ? '-.-x' : '--x';
  const headless = end === 'none';
  if (dashed) return headless ? '-.-' : '-.->';
  if ((st.strokeWidth ?? 2) >= 3) return '==>';
  return headless ? '---' : '-->';
}

function flowchartOf(doc: Doc): string {
  const seen = new Map<string, string>();
  const rawDir = typeof doc.meta?.direction === 'string' ? doc.meta.direction.toUpperCase() : '';
  const dir = rawDir === 'LR' || rawDir === 'RL' || rawDir === 'BT' || rawDir === 'TB' || rawDir === 'TD' ? rawDir : 'TD';
  const out: string[] = [`flowchart ${dir}`];
  const order = doc.order?.length ? doc.order : Object.keys(doc.nodes ?? {});
  const visibleIds = order.filter((id) => {
    const n = doc.nodes?.[id];
    return !!n && !n.hidden && n.kind !== 'lifeline' && n.kind !== 'activation';
  });
  const childrenOf = new Map<string, string[]>();
  const containerIds = new Set<string>();
  for (const id of visibleIds) {
    const n = doc.nodes[id];
    if (n.parent && doc.nodes[n.parent] && !doc.nodes[n.parent].hidden) {
      containerIds.add(n.parent);
      const list = childrenOf.get(n.parent) ?? [];
      list.push(id);
      childrenOf.set(n.parent, list);
    }
  }
  const emitted = new Set<string>();
  const emitNodeOrGroup = (id: string, indent: string): void => {
    if (emitted.has(id)) return;
    emitted.add(id);
    const n = doc.nodes[id];
    if (!n) return;
    const kids = childrenOf.get(id);
    const label = [n.text, n.body].filter(Boolean).join(' — ') || n.id;
    if (kids && kids.length > 0) {
      out.push(`${indent}subgraph ${mmid(n.id, seen)}["${mmtext(label).replace(/"/g, "'")}"]`);
      for (const kid of kids) emitNodeOrGroup(kid, indent + '  ');
      out.push(`${indent}end`);
      return;
    }
    out.push(`${indent}${mmid(n.id, seen)}${shapeWrap(n.kind, label)}`);
  };
  for (const id of visibleIds) {
    const n = doc.nodes[id];
    if (n.parent && containerIds.has(n.parent)) continue;
    emitNodeOrGroup(id, '  ');
  }
  for (const e of Object.values(doc.edges ?? {})) {
    if (e.hidden || !e.from.node || !e.to.node) continue;
    if (!doc.nodes[e.from.node] || !doc.nodes[e.to.node]) continue;
    const a = mmid(e.from.node, seen);
    const b = mmid(e.to.node, seen);
    const link = linkFor(e, doc);
    out.push(e.label ? `  ${a} ${link}|${mmtext(e.label)}| ${b}` : `  ${a} ${link} ${b}`);
  }
  out.push(...notesToMermaid(doc, (id) => mmid(id, seen)));
  if (doc.note) out.push(`  %% ${mmtext(doc.note)}`);
  return out.join('\n');
}

function sequenceOf(doc: Doc): string {
  const nodes = Object.values(doc.nodes ?? {});
  const actors = nodes.filter((n) => n.kind === 'actor').sort((a, b) => a.x - b.x);
  const alias = new Map<ID, string>();
  const out: string[] = ['sequenceDiagram'];
  const seen = new Map<string, string>();
  actors.forEach((a) => {
    const id = mmid(a.id, seen);
    alias.set(a.id, id);
    out.push(`  participant ${id} as ${mmtext(a.text ?? a.id)}`);
  });

  /** an edge end anchored on a lifeline/activation belongs to its actor */
  const actorOf = (id?: ID): string | undefined => {
    if (!id) return undefined;
    let n = doc.nodes[id];
    for (let guard = 0; n && guard < 4; guard++) {
      if (n.kind === 'actor') return alias.get(n.id);
      n = n.parent ? doc.nodes[n.parent] : (undefined as unknown as DNode);
    }
    return undefined;
  };

  const msgs = Object.values(doc.edges ?? {})
    .filter((e) => !e.hidden)
    .map((e) => {
      const y = e.waypoints?.[0]?.y ?? 0;
      return { e, y, a: actorOf(e.from.node), b: actorOf(e.to.node) };
    })
    .filter((m) => m.a && m.b)
    .sort((p, q) => p.y - q.y);

  const isOperand = (n: DNode) => n.kind === 'fragment' && n.styleKey === 'operand';
  const bare = (t: string) => /^[A-Za-z]{2,8}$/.test(t.trim());
  const frags = nodes
    .filter((n) => n.kind === 'fragment' && !isOperand(n))
    .map((n) => {
      const t = n.text ?? '';
      const m = /^\s*([A-Za-z]{2,8})\s*[—–-]\s*(.*)$/.exec(t);
      const tag = (m ? m[1] : bare(t) ? t.trim() : 'alt').toLowerCase();
      return { id: n.id, y0: n.y, y1: n.y + n.h, tag, label: m ? m[2] : bare(t) ? '' : t };
    })
    .sort((a, b) => a.y0 - b.y0 || b.y1 - a.y1);

  // every row in drawing order: messages, notes, and the frames' dividers
  type Item = { y: number; line: string; divides?: ID };
  const items: Item[] = msgs.map((m) => {
    const st = { ...THEME.edge.default, ...(doc.theme?.edge?.[m.e.styleKey ?? 'default'] ?? {}) };
    const arrow = st.strokeStyle === 'dashed' || st.strokeStyle === 'dotted' ? '-->>' : '->>';
    return { y: m.y, line: `  ${m.a}${arrow}${m.b}: ${mmtext(m.e.label ?? '')}` };
  });
  // a note covers the lifelines its box spans; beside one, it is left or right of it
  const lanes = actors.map((a) => {
    const life = nodes.find((n) => n.kind === 'lifeline' && n.parent === a.id);
    return { id: alias.get(a.id)!, x: life ? life.x + life.w / 2 : a.x + a.w / 2 };
  });
  for (const n of nodes.filter((x) => x.kind === 'note' && x.text)) {
    const over = lanes.filter((l) => l.x > n.x && l.x < n.x + n.w);
    const text = mmtext(String(n.text).split('\n').join('<br/>'));
    let where: string | undefined;
    if (over.length) where = `over ${over[0].id}${over.length > 1 ? `,${over[over.length - 1].id}` : ''}`;
    else {
      const right = lanes.find((l) => l.x >= n.x + n.w);
      const left = [...lanes].reverse().find((l) => l.x <= n.x);
      if (right) where = `left of ${right.id}`;
      else if (left) where = `right of ${left.id}`;
    }
    if (where) items.push({ y: n.y, line: `  Note ${where}: ${text}` });
  }
  for (const n of nodes.filter(isOperand)) {
    const label = (n.text ?? '').replace(/^\s*\[(.*)\]\s*$/, '$1');
    items.push({ y: n.y, line: label ? ` ${mmtext(label)}` : '', divides: n.parent });
  }
  items.sort((p, q) => p.y - q.y);

  const openFrags: { id: ID; y1: number; tag: string }[] = [];
  const usedFrags = new Set<unknown>();
  for (const it of items) {
    while (openFrags.length && openFrags[openFrags.length - 1].y1 < it.y) {
      openFrags.pop();
      out.push('  end');
    }
    for (const f of frags) {
      if (f.y0 <= it.y && it.y <= f.y1 && !usedFrags.has(f)) {
        usedFrags.add(f);
        const kw = ['alt', 'opt', 'loop', 'par', 'critical', 'break', 'rect'].includes(f.tag) ? f.tag : 'opt';
        out.push(`  ${kw}${f.label ? ` ${mmtext(f.label)}` : ''}`);
        openFrags.push({ id: f.id, y1: f.y1, tag: kw });
      }
    }
    if (it.divides !== undefined) {
      const f = openFrags.find((o) => o.id === it.divides);
      if (!f) continue;
      const word = f.tag === 'par' ? 'and' : f.tag === 'critical' ? 'option' : 'else';
      out.push(`  ${word}${it.line}`);
      continue;
    }
    out.push(it.line);
  }
  while (openFrags.length) { openFrags.pop(); out.push('  end'); }
  return out.join('\n');
}

/** Doc → Mermaid source. */
export function docToMermaid(doc: Doc): string {
  return isSequenceDoc(doc) ? sequenceOf(doc) : flowchartOf(doc);
}

// ═════════════════════════════════════════════════ Mermaid → Doc
const PAGE_W = 1200;
const GUTTER = 34;

// ───────────────────────────────────────────── sequence parsing
interface SeqMsg { from: number; to: number; label: string; dashed: boolean }
interface SeqFrag { tag: string; label: string; start: number; end: number; operands: { label: string; at: number }[] }
/**
 * One row of the drawing, top to bottom: a message, a note, an `else`/`and`
 * divider, or a spacer that keeps nested frames' tabs and bottoms apart.
 * Fragments and activations point at rows (they used to point at messages, and
 * a `Note` line had no row to point at, so it was skipped).
 */
type SeqRow =
  | { t: 'msg'; m: SeqMsg }
  | { t: 'note'; a: number; b: number; side: 'over' | 'left' | 'right'; text: string }
  | { t: 'else' }
  | { t: 'gap'; h: number };

/** blocks Mermaid draws as a frame, and the word that divides each one */
const FRAME_RE = /^(alt|opt|loop|par|par_over|critical|break|rect)\b\s*(.*)$/i;
const DIVIDER_RE = /^(else|and|option)\b\s*(.*)$/i;

function parseSequence(lines: string[]): ParseResult {
  const names: string[] = [];
  const labels = new Map<string, string>();
  const idx = (name: string): number => {
    const key = name.trim();
    let i = names.indexOf(key);
    if (i < 0) { names.push(key); i = names.length - 1; }
    return i;
  };

  const rows: SeqRow[] = [];
  const frags: SeqFrag[] = [];
  /** the open blocks: a frame, or a `box` (participants grouped; not drawn) */
  const open: (SeqFrag | 'box')[] = [];
  const acts: { lane: number; start: number; end: number }[] = [];
  const openA = new Map<number, number[]>();
  const warnings: string[] = [];
  let title: string | undefined;
  let lastOpenAt = -1, lastCloseAt = -1;

  // the arrow is found by scanning for a complete dash-run, so a participant
  // called `S` in `S-->>A: msg` is not mistaken for `S-`
  const ARROW_RE = /(<<-{1,2}>>|-{1,2}>>|-{1,2}>|-{1,2}\)|-{1,2}x)(?![>)x]|-[>)x-])/;
  const activate = (lane: number, at: number) => openA.set(lane, [...(openA.get(lane) ?? []), at]);
  const deactivate = (lane: number, at: number) => {
    const st = openA.get(lane);
    const start = st?.pop();
    if (start !== undefined) acts.push({ lane, start, end: Math.max(start, at) });
  };
  const readMsg = (line: string): boolean => {
    const am = ARROW_RE.exec(line);
    if (!am) return false;
    const left = line.slice(0, am.index).trim();
    const after = line.slice(am.index + am[1].length);
    const colon = after.indexOf(':');
    if (!left || colon < 0) return false;
    let right = after.slice(0, colon).trim();
    if (!right || /[:]/.test(left)) return false;
    // `A->>+B` activates B from this message, `B-->>-A` ends B's activation on it
    const mark = /^[+-]/.exec(right)?.[0];
    if (mark) right = right.slice(1).trim();
    if (!right) return false;
    const m: SeqMsg = {
      from: idx(left), to: idx(right),
      label: after.slice(colon + 1).trim(),
      dashed: am[1].includes('--'),
    };
    rows.push({ t: 'msg', m });
    const at = rows.length - 1;
    if (mark === '+') activate(m.to, at);
    if (mark === '-') deactivate(m.from, at);
    return true;
  };

  for (const line of lines) {
    const s = line.trim();
    if (!s || s.startsWith('%%')) continue;
    let m: RegExpExecArray | null;

    if ((m = /^(?:create\s+)?(participant|actor)\s+(.+)$/i.exec(s))) {
      const body = m[2].trim();
      const as = /^(\S+)\s+as\s+(.+)$/i.exec(body);
      const id = as ? as[1] : body;
      labels.set(id, as ? as[2].trim() : body);
      idx(id);
      if (/^create\b/i.test(s)) warnings.push(`drawn from the top (participants are not created mid-diagram): ${s}`);
      continue;
    }
    if ((m = /^box\b\s*(.*)$/i.exec(s))) {
      open.push('box');
      warnings.push(`participant box not drawn (its participants are): ${s}`);
      continue;
    }
    if ((m = FRAME_RE.exec(s))) {
      // a block opened right after another one gets its own header row, so
      // the two tabs do not sit on top of each other
      if (lastOpenAt === rows.length) rows.push({ t: 'gap', h: 28 });
      // and one opened right where another closed starts clear of its bottom
      else if (lastCloseAt === rows.length) rows.push({ t: 'gap', h: 12 });
      const tag = m[1].toLowerCase() === 'par_over' ? 'PAR' : m[1].toUpperCase();
      const f: SeqFrag = { tag, label: m[2].trim(), start: rows.length, end: rows.length, operands: [] };
      frags.push(f); open.push(f);
      lastOpenAt = rows.length;
      continue;
    }
    if ((m = DIVIDER_RE.exec(s))) {
      const f = [...open].reverse().find((o): o is SeqFrag => o !== 'box');
      if (!f) { warnings.push(`skipped (no block to divide): ${s}`); continue; }
      rows.push({ t: 'else' });
      f.operands.push({ label: m[2].trim(), at: rows.length - 1 });
      continue;
    }
    if (/^end\b/i.test(s)) {
      const f = open.pop();
      if (f && f !== 'box') {
        // two blocks closing on the same row: the outer one ends a little lower
        if (lastCloseAt === rows.length) rows.push({ t: 'gap', h: 12 });
        f.end = rows.length - 1;
        lastCloseAt = rows.length;
      }
      continue;
    }
    if ((m = /^activate\s+(.+)$/i.exec(s))) { activate(idx(m[1]), rows.length); continue; }
    if ((m = /^deactivate\s+(.+)$/i.exec(s))) { deactivate(idx(m[1]), rows.length - 1); continue; }
    if ((m = /^note\s+(over|left\s+of|right\s+of)\s+([^:]+):\s*(.*)$/i.exec(s))) {
      const who = m[2].split(',').map((p) => p.trim()).filter(Boolean).map(idx);
      if (!who.length) { warnings.push(`skipped: ${s}`); continue; }
      const side = /^left/i.test(m[1]) ? 'left' : /^right/i.test(m[1]) ? 'right' : 'over';
      rows.push({ t: 'note', a: Math.min(...who), b: Math.max(...who), side, text: m[3].trim() });
      continue;
    }
    if (/^autonumber\b/i.test(s)) continue; // every message is numbered (meta.seq)
    if ((m = /^title\s*:?\s*(.+)$/i.exec(s))) { title = m[1].trim(); continue; }
    if (/^(acc(Title|Descr))\b/i.test(s)) continue;
    if (/^destroy\s+/i.test(s)) { warnings.push(`participant kept to the end (destroy is not drawn): ${s}`); continue; }
    if (/^(links?|properties|details)\s+/i.test(s)) { warnings.push(`participant menu not drawn: ${s}`); continue; }

    if (readMsg(s)) continue;
    warnings.push(`skipped: ${s}`);
  }
  const lastRow = rows.length - 1;
  for (const [lane, st] of openA) for (const start of st) acts.push({ lane, start, end: Math.max(start, lastRow) });
  for (const f of open) if (f !== 'box') f.end = lastRow;
  if (!names.length) return { ok: false, error: 'no participants found in the sequence diagram' };

  // ── layout, mirroring the A9 sequence figures
  // the lifeline starts 10 px under its actor (it was 22: the review's D15
  // "lifeline detached from its head", on every imported sequence)
  const ACTOR_Y = 40, ACTOR_H = 56, LIFE_TOP = ACTOR_Y + ACTOR_H + 10, FIRST = 190, STEP = 58, ACT_W = 12;
  const NOTE_FS = 12.4, NOTE_LH = 16, ELSE_H = 26;
  const lane = (PAGE_W - 2 * GUTTER) / names.length;
  const cx = (i: number) => GUTTER + lane * (i + 0.5);
  const LEFT = GUTTER + 12, RIGHT = PAGE_W - GUTTER - 12;

  // notes: their box first (the row's height follows it)
  const noteBox = (r: Extract<SeqRow, { t: 'note' }>): { x: number; w: number; lines: string[] } => {
    const text = r.text.split(/<br\s*\/?>/i).map((t) => t.trim()).filter(Boolean);
    const want = Math.max(90, ...text.map((t) => estimateTextWidth(t, NOTE_FS, 400) + 26));
    let x: number, w: number;
    if (r.side === 'over') {
      const l = cx(r.a) - 44, rr = cx(r.b) + 44;
      w = Math.max(rr - l, Math.min(want, r.a === r.b ? Math.max(lane - 16, 160) : want));
      x = (l + rr) / 2 - w / 2;
    } else {
      w = Math.min(want, Math.max(lane - 24, 120));
      x = r.side === 'left' ? cx(r.a) - 12 - w : cx(r.b) + 12;
    }
    x = Math.max(LEFT, Math.min(x, RIGHT - w));
    w = Math.min(w, RIGHT - x);
    const lines = text.flatMap((t) => wrapWords(t, w - 20, NOTE_FS));
    return { x, w, lines };
  };
  const boxes = new Map<number, ReturnType<typeof noteBox>>();
  const tops: number[] = [], heights: number[] = [];
  let cursor = FIRST - STEP / 2;
  rows.forEach((r, i) => {
    let h: number;
    if (r.t === 'msg') h = STEP;
    else if (r.t === 'else') h = ELSE_H;
    else if (r.t === 'gap') h = r.h;
    else {
      const b = noteBox(r);
      boxes.set(i, b);
      h = Math.max(36, b.lines.length * NOTE_LH + 18) + 22;
    }
    tops.push(cursor); heights.push(h);
    cursor += h;
  });
  /** a message row's line; any other row's middle */
  const my = (i: number) => (rows[i]?.t === 'msg' ? tops[i] + STEP / 2 : (tops[i] ?? cursor) + (heights[i] ?? 0) / 2);
  const bottom = Math.max(cursor - STEP / 2, FIRST) + 60;

  const nodes: Record<ID, DNode> = {};
  const order: ID[] = [];
  const add = (n: DNode) => { nodes[n.id] = n; order.push(n.id); };

  names.forEach((name, i) => {
    const w = Math.min(lane - 8, Math.max(120, estimateTextWidth(labels.get(name) ?? name, 13.5, 700) + 28));
    add({
      id: `n_actor${i}`, kind: 'actor', x: cx(i) - w / 2, y: ACTOR_Y, w, h: ACTOR_H,
      text: labels.get(name) ?? name, styleKey: 'actor', layer: 'base', meta: { lane: i, mermaidId: name },
    });
    add({
      id: `n_life${i}`, kind: 'lifeline', x: cx(i) - 1, y: LIFE_TOP, w: 2, h: bottom - LIFE_TOP,
      styleKey: 'lifeline', parent: `n_actor${i}`, layer: 'base', meta: { lane: i },
    });
  });

  for (const a of acts) {
    if (!rows.length) break;
    const s0 = Math.min(a.start, lastRow), s1 = Math.min(Math.max(a.end, a.start), lastRow);
    const y0 = rows[s0].t === 'msg' ? my(s0) - 14 : tops[s0] + 4;
    const y1 = rows[s1].t === 'msg' ? my(s1) + 14 : tops[s1] + heights[s1] - 4;
    add({
      id: `n_act${a.lane}_${a.start}`, kind: 'activation',
      x: cx(a.lane) - ACT_W / 2, y: y0, w: ACT_W, h: Math.max(24, y1 - y0),
      styleKey: 'activation', parent: `n_life${a.lane}`, layer: 'base',
    });
  }

  frags.forEach((f, i) => {
    if (f.end < f.start) return;
    // a message row's frame starts 34 px above its line and ends 22 below it,
    // as before; every other row by its band
    const y0 = tops[f.start] - 5;
    const y1 = tops[f.end] + heights[f.end] - 7;
    const id = `n_frag${i}`;
    const frame: DNode = {
      id, kind: 'fragment', x: GUTTER + 6, y: y0,
      w: PAGE_W - 2 * GUTTER - 12, h: Math.max(60, y1 - y0),
      text: f.label ? `${f.tag} — ${f.label}` : f.tag, styleKey: 'fragment', layer: 'base',
    };
    add(frame);
    // each `else`/`and`/`option`: a dashed divider across the frame, its
    // condition under it — the operand runs to the next divider or the frame's end
    f.operands.forEach((o, j) => {
      const y = tops[o.at] + 4;
      const next = f.operands[j + 1];
      const end = next ? tops[next.at] + 4 : frame.y + frame.h;
      add({
        id: `${id}_op${j}`, kind: 'fragment', x: frame.x, y, w: frame.w, h: Math.max(8, end - y),
        text: o.label ? `[${o.label}]` : '', styleKey: 'operand', parent: id, layer: 'base',
      });
    });
  });

  rows.forEach((r, i) => {
    if (r.t !== 'note') return;
    const b = boxes.get(i)!;
    const h = heights[i] - 22;
    add({
      id: `n_note${i}`, kind: 'note', x: b.x, y: tops[i] + 8, w: b.w, h,
      text: r.text.split(/<br\s*\/?>/i).map((t) => t.trim()).filter(Boolean).join('\n'), styleKey: 'note', layer: 'base',
    });
  });

  const edges: Record<ID, DEdge> = {};
  let k = 0;
  rows.forEach((r, i) => {
    if (r.t !== 'msg') return;
    const m = r.m;
    const y = my(i);
    const dir = m.to >= m.from ? 1 : -1;
    const from: Vec = { x: cx(m.from) + dir * (ACT_W / 2 + 2), y };
    const to: Vec = { x: cx(m.to) - dir * (ACT_W / 2 + 2), y };
    const id = `e_seq${k}`;
    k++;
    edges[id] = {
      id,
      from: { node: `n_life${m.from}`, port: dir > 0 ? 'e' : 'w' },
      to: { node: `n_life${m.to}`, port: dir > 0 ? 'w' : 'e' },
      routing: 'straight',
      waypoints: [from, to],
      // the exporter and the canvas number every message from `meta.seq` (a
      // badge at its start): `autonumber` adding "1. " to the label drew each
      // number twice
      label: m.label,
      styleKey: m.dashed ? 'return' : 'message',
      layer: 'base',
      meta: { seq: k },
    };
  });

  return {
    ok: true,
    warnings,
    doc: {
      // see the note in `mermaidFlowchart.ts` — content, not randomness
      id: contentId('mmd', `sequence|${order.join(',')}`),
      version: 1,
      title: title ?? 'Imported sequence',
      width: PAGE_W,
      height: bottom + 40,
      nodes, edges, order,
      layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
      theme: DEFAULT_THEME,
      meta: { source: 'mermaid', kind: 'sequence' },
    },
  };
}

/** Greedy word wrap to a width (a note's lines). */
function wrapWords(text: string, width: number, fs: number): string[] {
  const out: string[] = [];
  let line = '';
  for (const w of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${w}` : w;
    if (line && estimateTextWidth(next, fs, 400) > width) { out.push(line); line = w; } else line = next;
  }
  if (line) out.push(line);
  return out.length ? out : [''];
}

/**
 * A `flowchart`/`graph` block, through the nesting-aware reader.
 *
 * `mermaidFlowchart.ts` had been written but never wired in — nothing imported
 * it, so every paste and file import still went through a flat line scanner
 * that `continue`d on `subgraph`/`end`/`direction`/`classDef`. On the reported
 * 13-subgraph `flowchart LR` that measured 0 groups, 62 crossings, 70 shapes
 * struck through and score 56.4; the reader below takes the same source to 13
 * groups and score 78.9 (`tests/mermaidSubgraph.test.mjs` asserts both).
 */
function flowchartOfSource(body: string[], dir: string, warn: string[], opts: ReadOptions = {}): ParseResult {
  const ir = parseFlowchartIR(body);
  if (!ir.nodes.size) return { ok: false, error: 'no nodes found in the flowchart' };
  return { ok: true, doc: docOfFlowIR(ir, { dir, compactSections: opts.compactSections, seat: opts.seat, macro: opts.macro, coordinates: opts.coordinates, branching: opts.branching, compose: opts.compose, construct: opts.construct, portfolio: opts.portfolio, fanBus: opts.fanBus, arrange: opts.arrange, unloop: opts.unloop, compactLegend: opts.compactLegend }), warnings: [...warn, ...ir.warnings] };
}

/** A statement line that can only be part of a flowchart, header or not. */
const FLOW_LINE = /(^|\s)(-{2,}[>ox]|-\.-*[>ox]?|={2,}[>ox]|<-{2,}|-{3,}|={3,})(\s|$)|^[^\S\r\n\u2028\u2029]*subgraph\b/m;

/** A markdown table row — never a flowchart statement. */
const MD_TABLE_ROW = /^\s*\|.*\|\s*$/m;

/** Mermaid source → Doc. Never throws. */
/**
 * Mermaid's YAML front matter, removed before anything tries to read the body.
 *
 * A `---` fenced block at the very top carries `title:` and `config:`; Mermaid
 * itself strips it. We did not, and the cost was measured on a real document:
 * the head line became `---`, so `flowchart LR` never matched the header test
 * and the whole chart fell through to the header-less guess — which read the
 * front matter as graph content. Three junk nodes (`:`, `: boardroom`, `LR`),
 * two "could not read ---" warnings, the declared direction lost, and the title
 * thrown away.
 *
 * Only `title` is used. Everything else, including any vendor block such as
 * another tool's theme, is discarded rather than guessed at — a wrong theme is
 * worse than none. An unterminated fence is left alone, because the document is
 * then not front matter at all and eating the rest of it would be destructive.
 */
export function stripFrontMatter(lines: string[]): { body: string[]; title?: string; lineHops?: 'arc' | 'gap' | false } {
  let i = 0;
  while (i < lines.length && !lines[i].trim()) i++;
  if (i >= lines.length || lines[i].trim() !== '---') return { body: lines };
  const close = lines.findIndex((l, k) => k > i && l.trim() === '---');
  if (close < 0) return { body: lines };

  let title: string | undefined;
  let lineHops: 'arc' | 'gap' | false | undefined;
  for (const l of lines.slice(i + 1, close)) {
    // top level only: an indented `title:` belongs to a nested block
    const m = /^title\s*:\s*(.+)$/.exec(l);
    if (m && !/^\s/.test(l)) title = m[1].trim().replace(/^["']|["']$/g, '') || undefined;
    const lh = /^\s*lineHops\s*:\s*(.+)$/.exec(l);
    if (lh) {
      const v = lh[1].trim().replace(/^["']|["']$/g, '').toLowerCase();
      if (v === 'arc' || v === 'gap') lineHops = v;
      else if (v === 'false' || v === 'none') lineHops = false;
    }
  }
  return { body: lines.slice(close + 1), title, ...(lineHops !== undefined ? { lineHops } : {}) };
}

/** Apply a front-matter title to a successful parse. */
/** Note shapes (sequence, class, state) registered as notes (`io/mermaidNotes.ts`). */
const withShapeNotes = <R extends { ok: boolean }>(r: R): R =>
  (r.ok ? { ...r, doc: registerShapeNotes((r as unknown as ParseOk).doc) } : r);

/** A flowchart's `%% note …` comments as notes on its shapes (`io/mermaidNotes.ts`). */
function withCommentNotes(r: ParseResult, lines: readonly string[]): ParseResult {
  if (!r.ok) return r;
  const found = readCommentNotes(lines);
  if (!found.length) return r;
  const warnings = [...r.warnings];
  const doc = applyCommentNotes(r.doc, found, (w) => { if (!warnings.includes(w)) warnings.push(w); });
  return { ...r, doc, warnings };
}

const titled = (r: ParseResult, title?: string): ParseResult =>
  (r.ok && title) ? { ...r, doc: { ...r.doc, title } } : r;

/** Reader options. */
export interface ReadOptions {
  /** wrap a long framed flowchart into lines (M13, opt-in — `packLines`) */
  compactSections?: boolean;
  /** the finishing pass — seating by outside partners and alignment (M16); `false` skips it */
  seat?: boolean;
  /** the macro arrangement of sections (M20); `false` skips it */
  macro?: boolean;
  /** coordinates along the rank (M21): unset, both are built and the routed documents decide */
  coordinates?: 'balanced' | 'relaxed';
  /** decision-aware layering (M22): unset, judged on the routed documents; `false` off; an object forces it */
  branching?: false | BranchVariant;
  /** lay a flowchart out in this direction whatever it declares (paste and
   *  import lay out horizontally; the toolbar's Vertical flips it back) */
  direction?: 'LR' | 'TD';
  /** the composition optimizer (A0 PR 6.8); `false` skips it and keeps today's finishing */
  compose?: boolean;
  /** the constructor (A0 PR 7.2): unset, the compiler's and the legacy one judged; or one forced */
  construct?: 'legacy' | 'compiler';
  /** the layout portfolio (OPTIMIZER-PORTFOLIO-1): other rankings built and judged beside today's; `false` off */
  portfolio?: boolean;
  /** fans drawn as buses (FANOUT-ROUTING-1); `false` off */
  fanBus?: boolean;
  /** sections closed up along the flow (LAYOUT-LOOPS-1); `false` off */
  arrange?: boolean;
  /** loop-backs re-faced (LAYOUT-LOOPS-1); `false` off */
  unloop?: boolean;
  /** abbreviate verbose labels into mnemonic codes and emit a companion legend table */
  compactLegend?: 'auto' | boolean;
  /**
   * Views (A0 PR 9.2), read by `mermaidToFile` only: unset or 'single', one drawing on one page
   * (as `mermaidToDoc`); 'overview-detail', a flowchart of two or more top-level sections as an
   * overview page (sections as blocks, connectors between them aggregated) and one linked page
   * per section; 'auto', the planner decides by the views capability (`plan/profile.ts`).
   */
  views?: 'single' | 'overview-detail' | 'auto';
}

/** `mermaidToFile`'s answer: a document of pages, and per page how its view was drawn. */
export type FileParseResult =
  | { ok: true; file: DiagramFile; warnings: string[]; views: { id: string; kind: 'overview' | 'detail' | 'single'; dir: string; plan: string | null; ms: number }[]; why: string[] }
  | ParseErr;

/**
 * Mermaid source → a document of pages (A0 PR 9.2). One page holding `mermaidToDoc`'s drawing,
 * unless `opts.views` asks for (or, 'auto', the planner chooses) an overview and detail pages for a
 * sectioned flowchart. `clock` times each view, for tools.
 */
export function mermaidToFile(src: string, opts: ReadOptions = {}, clock: () => number = () => 0): FileParseResult {
  const one = (): FileParseResult => {
    const t0 = clock();
    const r = mermaidToDoc(src, opts);
    if (!r.ok) return r;
    const page = { id: r.doc.id, name: r.doc.title || 'Page 1', doc: r.doc };
    return { ok: true, file: { id: `file_${r.doc.id}`, version: 2, title: r.doc.title, pages: [page], activePageId: page.id }, warnings: r.warnings, views: [{ id: 'single', kind: 'single', dir: '', plan: lastPlan()?.name ?? null, ms: clock() - t0 }], why: [] };
  };
  if (!opts.views || opts.views === 'single' || typeof src !== 'string') return one();
  const { body: rawLines, title: fmTitle } = stripFrontMatter(src.split(/\r?\n/));
  const raw = joinQuotedLines(rawLines);
  const headAt = raw.findIndex((l) => l.trim().length && !/^\s*%%/.test(l));
  const fm = headAt < 0 ? null : /^(flowchart|graph)\s*([A-Za-z]{2})?/i.exec(raw[headAt].trim());
  if (!fm) return one();
  const ir = parseFlowchartIR(raw.slice(headAt + 1));
  if (!ir.nodes.size) return one();
  const dir = opts.direction ?? (fm[2] ?? 'TD').toUpperCase();
  const rep = planRepresentation(graphFeatures(ir), opts.views);
  if (rep.representation === 'single') { const r = one(); return r.ok ? { ...r, why: rep.why } : r; }
  const set = decomposeBySections(ir, dir, fmTitle ?? 'Overview');
  if (!set) return one();
  const build = { compactSections: opts.compactSections, seat: opts.seat, macro: opts.macro, coordinates: opts.coordinates, branching: opts.branching, compose: opts.compose, construct: opts.construct, portfolio: opts.portfolio, fanBus: opts.fanBus, arrange: opts.arrange, unloop: opts.unloop, compactLegend: opts.compactLegend };
  const { file, pages } = compileViews(set, build, fmTitle ?? 'Overview', clock);
  return { ok: true, file, warnings: [...ir.warnings], views: pages.map((p) => ({ id: p.view.id, kind: p.view.kind, dir: p.view.dir, plan: p.plan, ms: p.ms })), why: rep.why };
}

/**
 * A quoted label may run over several source lines, as Mermaid allows:
 * `A["Oven<br/>\n    Coffee maker"]`. Read line by line, every continuation
 * became a node of its own (a 100-node chart read as 423 shapes, laid out in
 * 144 s). Lines are joined while a double quote is open, with one space —
 * such labels mark their breaks with `<br/>`. A quote that never closes
 * leaves the source as it was.
 */
export function joinQuotedLines(lines: string[]): string[] {
  const out: string[] = [];
  let open: string | null = null;
  let held: string[] = [];
  const quotes = (l: string): number => (l.match(/"/g) ?? []).length;
  for (const line of lines) {
    if (open === null) {
      if (!/^\s*%%/.test(line) && quotes(line) % 2 === 1) { open = line; held = [line]; }
      else out.push(line);
      continue;
    }
    held.push(line);
    open += ' ' + line.trim();
    if (quotes(line) % 2 === 1) { out.push(open); open = null; held = []; }
  }
  if (open !== null) out.push(...held);
  return out;
}

export function mermaidToDoc(src: string, opts: ReadOptions = {}): ParseResult {
  try {
    if (typeof src !== 'string' || !src.trim()) return { ok: false, error: 'empty source' };
    // the flowchart reader strips its own `%%` comments quote-aware, so raw
    // lines go to it; only the sequence reader gets the pre-stripped copy
    const { body: rawLines, title: fmTitle, lineHops } = stripFrontMatter(src.split(/\r?\n/));
    const raw = joinQuotedLines(rawLines);
    const lines = raw
      .map((l) => l.replace(/%%.*$/, '').trimEnd())
      .filter((l) => l.trim().length);
    if (!lines.length) return { ok: false, error: 'nothing but comments' };

    const headAt = raw.findIndex((l) => l.trim().length && !/^\s*%%/.test(l));
    const head = headAt < 0 ? '' : raw[headAt].trim();
    if (/^sequenceDiagram\b/i.test(head)) return withShapeNotes(parseSequence(lines.slice(1)));

    const fm = /^(flowchart|graph)(?:-[A-Za-z0-9_-]+)?\s*([A-Za-z]{2})?/i.exec(head);
    if (fm) {
      const parsed = withCommentNotes(titled(flowchartOfSource(raw.slice(headAt + 1), opts.direction ?? (fm[2] ?? 'TD').toUpperCase(), [], opts), fmTitle), raw.slice(headAt + 1));
      if (parsed.ok && lineHops !== undefined) {
        parsed.doc.exportOptions = {
          includeHeader: true,
          includeFooter: true,
          includeReference: false,
          ...(parsed.doc.exportOptions ?? {}),
          edgeJumps: lineHops !== false,
        };
      }
      // Leave clean top-gutter clearance below the banner so top return-edges route over instead of threading inside.
      if (parsed.ok && parsed.doc.banner) {
        const ns = Object.values(parsed.doc.nodes);
        if (ns.length) {
          const minY = Math.min(...ns.map((n) => n.y));
          const targetTop = 148;
          if (minY < targetTop) {
            const dy = targetTop - minY;
            for (const n of ns) n.y += dy;
            for (const e of Object.values(parsed.doc.edges)) {
              if (e.waypoints) e.waypoints = e.waypoints.map((p) => ({ x: p.x, y: p.y + dy }));
            }
            parsed.doc.height += dy;
          }
        }
      }
      return parsed;
    }

    if (/^mindmap\b/i.test(head)) {
      const tree = parseMermaidMindmap(raw.slice(headAt + 1));
      if (!tree.nodes.length) return { ok: false, error: 'the mindmap block held no nodes' };
      return { ok: true, doc: docOfMindTree(tree, 'Imported mind map', 'mindmap'), warnings: tree.warnings };
    }

    // the readers that share one model: class / state / ER / journey / pie / timeline
    const typed = mermaidTypeToDoc(head, raw.slice(headAt + 1));
    if (typed) return /^(classDiagram|stateDiagram)/i.test(head) ? withShapeNotes(typed) : typed;

    // A diagram type we recognise but cannot draw must say so by *name*, and
    // must say it **before** the header-less guesses below. Left to them, the
    // measured `quadrantChart` from Mermaid's docs came back "parsed" as 9
    // shapes and 2 connectors built out of its `x-axis Low --> High` lines.
    const named = MERMAID_TYPE_RE.exec(head);
    if (named) {
      return {
        ok: false,
        error: `Mermaid "${named[1]}" diagrams are not supported yet — `
          + `${SUPPORTED_TYPES.join(', ')} are`,
      };
    }

    // no header: guess from the body
    if (lines.some((l) => /(-{1,2}>>|--?\))/.test(l) && /:/.test(l))) return withShapeNotes(parseSequence(lines));
    // a markdown table's `| --- |` rule satisfies FLOW_LINE's `-{3,}`; without
    // this guard a pasted table answered "no nodes found in the flowchart"
    if (FLOW_LINE.test(src) && !MD_TABLE_ROW.test(src)) return withCommentNotes(flowchartOfSource(raw, opts.direction ?? 'TD', [], opts), raw);
    // no Mermaid keyword and no connector syntax: this is not a diagram at
    // all, and saying so is more useful than naming the first 40 characters
    // (not \s*: it runs over line ends, so many blank lines would cost their square)
    if (/^[^\S\r\n\u2028\u2029]*(#{1,6}\s|[-*+]\s|\|)/m.test(src)) {
      return {
        ok: false,
        error: 'this is Markdown, but not an outline a mind map can be built from — '
          + 'a mind map needs at least three headings or list items on two levels',
      };
    }
    return { ok: false, error: `not Mermaid: no diagram keyword and no connector syntax in "${head.slice(0, 40)}"` };
  } catch (err) {
    return { ok: false, error: `could not parse mermaid: ${(err as Error).message}` };
  }
}

export default docToMermaid;

/** Why a Mermaid chart would be offered as an overview and detail pages (the planner's `auto` rule, `VIEWS_AUTO`). */
export interface ViewsSuggestion {
  sections: number; shapes: number; connectors: number;
  limit: { shapes: number; connectors: number };
  /** one plain sentence: counts against the limit */
  why: string;
}

/**
 * The offer: does the planner, under `auto`, split this flowchart (two or more top-level sections and
 * past `VIEWS_AUTO`)? Parses only; nothing is drawn. Null for anything else.
 */
export function viewsSuggestion(src: string): ViewsSuggestion | null {
  if (typeof src !== 'string') return null;
  try {
    const { body } = stripFrontMatter(src.split(/\r?\n/));
    const raw = joinQuotedLines(body);
    const headAt = raw.findIndex((l) => l.trim().length && !/^\s*%%/.test(l));
    if (headAt < 0 || !/^(flowchart|graph)\b/i.test(raw[headAt].trim())) return null;
    const ir = parseFlowchartIR(raw.slice(headAt + 1));
    if (!ir.nodes.size) return null;
    const f = graphFeatures(ir);
    if (planRepresentation(f, 'auto').representation !== 'overview-detail') return null;
    const limit = { shapes: VIEWS_AUTO.shapes, connectors: VIEWS_AUTO.connectors };
    return {
      sections: f.sections, shapes: f.shapes, connectors: f.connectors, limit,
      why: `${f.sections} sections, ${f.shapes} shapes and ${f.connectors} connectors — past ${limit.shapes} shapes or ${limit.connectors} connectors a single drawing gets hard to read`,
    };
  } catch { return null; }
}
