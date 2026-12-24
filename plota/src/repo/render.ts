/**
 * Draw a `RepoDiagram` locally (the CLI; no MCP server): the same arguments
 * the MCP tool takes, built into a document with the app's own builders.
 *
 *   create_architecture_spec → the diagram DSL in cloud mode (frames, service
 *       tiles with the real vendor marks), then the app's Tidy laid out each
 *       way and the best by the compiler's objective (what the MCP's quality
 *       gate does), seated under the title banner;
 *   build_erd → the DSL's ERD mode;
 *   render_diagram → the Mermaid compiler, as `plota render`.
 *
 * Notes become document notes (numbered markers plus the notes panel).
 */
import type { DNote, Doc } from '../engine/types.ts';
import { codeToDoc } from '../dsl/index.ts';
import { compile } from '../layout/compiler/index.ts';
import { evaluateDoc } from '../layout/compiler/objective/evaluate.ts';
import { comparePenalty } from '../layout/compiler/objective/penalty.ts';
import { applyTidyPlan, planPipelineTidy } from '../layout/tidyPipeline.ts';
import { applyLayoutTo, layoutDoc } from '../layout/graph.ts';
import { placeArrival } from '../io/pageFit.ts';
import { routedExtent } from '../layout/routedMetrics.ts';
import { BANNER_H } from '../branding/model.ts';
import { ensureNotesRoom } from '../notes/room.ts';
import { cleanNote, noteKindOf } from '../notes/model.ts';
import type { ArchSpec, ErdSpec, NoteItem, RepoDiagram } from './generate.ts';

const q = (s: string): string => `"${s.replace(/\\/g, '/').replace(/"/g, "'")}"`;
const dslId = (s: string, used: Map<string, string>): string => {
  if (used.has(s)) return used.get(s)!;
  let id = s.replace(/[^A-Za-z0-9_]/g, '_').replace(/^(\d)/, 'n_$1') || 'n';
  const taken = new Set(used.values());
  for (let i = 2; taken.has(id); i++) id = `${id.replace(/_\d+$/, '')}_${i}`;
  used.set(s, id);
  return id;
};

/** An architecture spec as DSL source (cloud mode). Returns the id map too. */
export function archToDsl(spec: ArchSpec): { dsl: string; ids: Map<string, string> } {
  const ids = new Map<string, string>();
  const out: string[] = [`title: ${spec.title.replace(/\n/g, ' ')}`, 'mode: cloud', 'layout: tidy', ''];
  const kids = new Map<string | undefined, string[]>();
  const containers = spec.containers ?? [];
  const cIds = new Set(containers.map((c) => c.id));
  const line = (n: ArchSpec['nodes'][number]): string => {
    const attrs: string[] = [];
    if (n.icon) attrs.push(`icon: ${n.icon}`);
    else attrs.push(`shape: ${n.kind === 'person' ? 'user' : n.kind ?? 'service'}`);
    if (n.body) attrs.push(`body: ${q(n.body)}`);
    return `${dslId(n.id, ids)} ${q(n.text)} [${attrs.join(', ')}]`;
  };
  for (const c of containers) { const p = c.parent && cIds.has(c.parent) ? c.parent : undefined; kids.set(p, [...(kids.get(p) ?? []), `c:${c.id}`]); }
  for (const n of spec.nodes) { const p = n.parent && cIds.has(n.parent) ? n.parent : undefined; kids.set(p, [...(kids.get(p) ?? []), `n:${n.id}`]); }
  const emit = (parent: string | undefined, indent: string): void => {
    for (const k of kids.get(parent) ?? []) {
      const id = k.slice(2);
      if (k.startsWith('n:')) { out.push(indent + line(spec.nodes.find((n) => n.id === id)!)); continue; }
      const c = containers.find((x) => x.id === id)!;
      out.push(`${indent}group ${dslId(c.id, ids)} ${q(c.text)} {`);
      emit(c.id, `${indent}  `);
      out.push(`${indent}}`);
    }
  };
  emit(undefined, '');
  out.push('');
  const known = new Set(spec.nodes.map((n) => n.id));
  for (const e of spec.edges) {
    if (!known.has(e.from) || !known.has(e.to)) continue;
    const attrs = e.stroke === 'dashed' || e.stroke === 'dotted' ? ' [dashed]' : '';
    out.push(`${dslId(e.from, ids)} > ${dslId(e.to, ids)}${e.label ? `: ${e.label.replace(/[[\]]/g, '')}` : ''}${attrs}`);
  }
  return { dsl: `${out.join('\n')}\n`, ids };
}

/** An architecture spec as a Mermaid flowchart (what `plota bootstrap` prints). */
export function archToMermaid(spec: ArchSpec): string {
  const id = (s: string): string => s.replace(/[^A-Za-z0-9_]/g, '_').replace(/^(\d)/, 'n$1');
  const lab = (s: string): string => s.replace(/"/g, "'");
  const out = ['---', `title: ${spec.title}`, '---', 'flowchart LR'];
  const containers = spec.containers ?? [];
  const shape = (n: ArchSpec['nodes'][number]): string => {
    const k = n.kind ?? (n.icon === 'users' ? 'person' : /database|postgres|mongodb|redis|cache|bucket|storage/.test(n.icon ?? '') ? 'database' : n.icon === 'queue' || n.icon === 'kafka' ? 'queue' : n.icon === 'globe' ? 'cloud' : '');
    const t = lab(n.text);
    return k === 'person' ? `${id(n.id)}(["${t}"])` : k === 'database' || k === 'store' ? `${id(n.id)}[("${t}")]` : k === 'queue' ? `${id(n.id)}[/"${t}"/]` : k === 'cloud' ? `${id(n.id)}{{"${t}"}}` : `${id(n.id)}["${t}"]`;
  };
  const emit = (parent: string | undefined, indent: string): void => {
    for (const c of containers.filter((x) => x.parent === parent)) {
      out.push(`${indent}subgraph ${id(c.id)}["${lab(c.text)}"]`);
      emit(c.id, `${indent}  `);
      out.push(`${indent}end`);
    }
    for (const n of spec.nodes.filter((x) => (x.parent ?? undefined) === parent)) out.push(indent + shape(n));
  };
  emit(undefined, '  ');
  for (const e of spec.edges) out.push(`  ${id(e.from)} ${e.stroke === 'dashed' || e.stroke === 'dotted' ? '-.->' : '-->'}${e.label ? `|${lab(e.label)}|` : ''} ${id(e.to)}`);
  return `${out.join('\n')}\n`;
}

const ERD_MARK = /^(PK|FK|PFK|UQ|NN|IX)\s+/i;

/** A build_erd spec as DSL source (ERD mode). */
export function erdToDsl(spec: ErdSpec): string {
  const ids = new Map<string, string>();
  const out: string[] = [`title: ${spec.title}`, 'mode: erd', ''];
  for (const e of spec.entities) {
    out.push(`${dslId(e.name, ids)} ${q(e.name)} {`);
    for (const a of e.attributes) {
      const m = ERD_MARK.exec(a);
      const rest = (m ? a.slice(m[0].length) : a).replace(/[{}]/g, '');
      const [name, ...type] = rest.split(':');
      const field = name.trim().replace(/[^\w.…-]+/g, '_') || 'field';
      out.push(`  ${m ? `${m[1].toLowerCase()} ` : ''}${field}${type.length ? `: ${type.join(':').trim().replace(/\s+/g, '_')}` : ''}`);
    }
    out.push('}');
  }
  out.push('');
  const names = new Set(spec.entities.map((e) => e.name));
  for (const r of spec.relationships) {
    if (!names.has(r.from) || !names.has(r.to)) continue;
    // `>`: many here, one there; build_erd's "1-n" is one here, many there
    const op = r.cardinality === 'n-m' || r.cardinality === 'n-n' ? '<>' : r.cardinality === '1-1' || r.cardinality === '0-1' ? '-' : r.cardinality === 'n-1' ? '>' : '<';
    out.push(`${dslId(r.from, ids)} ${op} ${dslId(r.to, ids)}${r.label ? `: ${r.label}` : ''}`);
  }
  return `${out.join('\n')}\n`;
}

function addNotes(doc: Doc, spec: ArchSpec, ids: Map<string, string>): void {
  const notes: DNote[] = [...(doc.notes ?? [])];
  const push = (anchor: DNote['anchor'], n: NoteItem): void => {
    const note = cleanNote({ id: `note_${notes.length + 1}`, anchor, kind: noteKindOf(n.kind ?? 'info'), ...(n.title ? { title: n.title } : {}), ...(n.body ? { body: n.body } : {}), ...(n.badge ? { badge: n.badge } : {}) }, `note_${notes.length + 1}`);
    if (note) notes.push(note);
  };
  for (const n of spec.nodes) {
    const id = ids.get(n.id);
    if (!id || !doc.nodes[id]) continue;
    for (const x of n.notes ?? []) push({ type: 'node', id }, x);
  }
  for (const x of spec.notes ?? []) {
    if (x.on === 'page') push({ type: 'page' }, x);
    else { const id = ids.get(x.on); if (id && doc.nodes[id]) push({ type: 'node', id }, x); }
  }
  if (notes.length) doc.notes = notes;
}

/** Tidy each way, keep the best by the compiler's objective (never worse than as built). */
export function bestArrangement(doc: Doc): { doc: Doc; chosen: string } {
  let best = { name: 'as built', doc, p: evaluateDoc(doc).penalty };
  const plans: (undefined | { dir: string; source: 'declared' })[] = [undefined, { dir: 'LR', source: 'declared' }, { dir: 'TD', source: 'declared' }];
  for (const force of plans) {
    try {
      const planned = planPipelineTidy(doc, force, { anyAxis: true });
      if ('skip' in planned) continue;
      const trial = structuredClone(doc);
      for (const e of Object.values(trial.edges)) delete e.waypoints;
      applyTidyPlan(trial, planned.plan);
      const p = evaluateDoc(trial).penalty;
      if (comparePenalty(p, best.p) < 0) best = { name: force ? `tidy ${force.dir}` : `tidy (${planned.plan.dir})`, doc: trial, p };
    } catch { /* not a candidate */ }
  }
  try {
    const trial = structuredClone(doc);
    for (const e of Object.values(trial.edges)) delete e.waypoints;
    const r = layoutDoc(trial, { algorithm: 'layered', preserveIntent: false, respectLocks: true, containerAware: true, spacing: { nodeGap: 60, rankGap: 90 }, structured: 'rebuild' });
    if (!r.refusal && r.strategy !== 'unchanged') {
      applyLayoutTo(trial, r);
      const p = evaluateDoc(trial).penalty;
      if (comparePenalty(p, best.p) < 0) best = { name: 'layered', doc: trial, p };
    }
  } catch { /* not a candidate */ }
  return { doc: best.doc, chosen: best.name };
}

function seat(doc: Doc): void {
  // the title banner is part of the page (the DSL's own default leaves it out of exports)
  if (doc.banner) doc.exportOptions = { ...(doc.exportOptions ?? {}), includeHeader: true } as Doc['exportOptions'];
  const all = { nodes: Object.keys(doc.nodes), edges: Object.keys(doc.edges) };
  if (all.nodes.length) placeArrival(doc, all, doc.banner ? BANNER_H : 0, { extent: routedExtent });
  ensureNotesRoom(doc);
}

/**
 * The same page with its frames arranged differently: as given; loose
 * services beside a nested frame grouped into their own frame (the layered
 * layout keeps sibling frames apart better than a frame beside loose tiles);
 * the outermost region frame left out. The best measured one is kept.
 */
export function archVariants(spec: ArchSpec): ArchSpec[] {
  const out: ArchSpec[] = [spec];
  const containers = spec.containers ?? [];
  const mixed = containers.filter((c) => containers.some((k) => k.parent === c.id) && spec.nodes.some((n) => n.parent === c.id));
  if (mixed.length) {
    const extra = mixed.map((c) => ({ id: `${c.id}__svc`, text: 'Managed services', parent: c.id }));
    out.push({ ...spec, containers: [...containers, ...extra], nodes: spec.nodes.map((n) => (mixed.some((c) => c.id === n.parent) ? { ...n, parent: `${n.parent}__svc` } : n)) });
  }
  const roots = containers.filter((c) => !c.parent && containers.some((k) => k.parent === c.id));
  if (roots.length) {
    const drop = new Set(roots.map((r) => r.id));
    out.push({ ...spec, containers: containers.filter((c) => !drop.has(c.id)).map((c) => (c.parent && drop.has(c.parent) ? { ...c, parent: undefined } : c)), nodes: spec.nodes.map((n) => (n.parent && drop.has(n.parent) ? { ...n, parent: undefined } : n)) });
  }
  // last resort: no frames at all (the boundary is then said in the page note)
  if (containers.length) out.push({ ...spec, containers: [], nodes: spec.nodes.map((n) => ({ ...n, parent: undefined })) });
  return out;
}

export interface Rendered { doc: Doc; layout: string; source: string; sourceKind: 'dsl' | 'mermaid' }

/** Build one diagram into a laid-out document. Throws on unreadable input. */
export function renderRepoDiagram(d: RepoDiagram): Rendered {
  if (d.tool === 'render_diagram') {
    const res = compile({ format: 'mermaid', source: d.args.text });
    if (!res.ok || !res.doc) throw new Error(`${d.id}: ${res.diagnostics.map((x) => x.message).join('; ')}`);
    const doc = res.doc;
    doc.id = `repo_${d.id}`;
    if (d.args.title) doc.title = d.args.title;
    doc.banner = true;
    seat(doc);
    return { doc, layout: 'compiler', source: d.args.text, sourceKind: 'mermaid' };
  }
  const isErd = d.tool === 'build_erd';
  const arch = d.tool === 'create_architecture_spec' ? d.args : undefined;
  const specs: (ArchSpec | undefined)[] = arch ? archVariants(arch) : [undefined];
  let best: (Rendered & { p: ReturnType<typeof evaluateDoc>['penalty'] }) | undefined;
  for (const spec of specs) {
    const built = isErd ? { dsl: erdToDsl(d.args as ErdSpec), ids: new Map<string, string>() } : archToDsl(spec!);
    const r = codeToDoc(built.dsl);
    const errors = r.diagnostics.filter((x) => x.severity === 'error');
    if (errors.length) throw new Error(`${d.id}: ${errors.map((x) => `line ${x.line}: ${x.message}`).join('; ')}`);
    let doc = r.doc;
    doc.id = `repo_${d.id}`;
    doc.title = d.title;
    doc.banner = true;
    if (arch?.kicker) doc.kicker = arch.kicker;
    if (spec) addNotes(doc, spec, built.ids);
    const arranged = Object.keys(doc.edges).length ? bestArrangement(doc) : { doc, chosen: 'as built' };
    doc = arranged.doc;
    seat(doc);
    const p = evaluateDoc(doc).penalty;
    if (!best || comparePenalty(p, best.p) < 0) best = { doc, layout: `${arranged.chosen}${spec !== specs[0] ? ' (frames regrouped)' : ''}`, source: built.dsl, sourceKind: 'dsl', p };
  }
  return { doc: best!.doc, layout: best!.layout, source: best!.source, sourceKind: 'dsl' };
}

/** The compiler's verdict on a finished drawing: score (lower is better) and the measured defects. */
export function lintDoc(doc: Doc): { score: number; feasible: boolean; crossings: number; defects: Record<string, number> } {
  const ev = evaluateDoc(doc);
  const f = ev.penalty.feasibility as unknown as Record<string, number>;
  const rev = (ev.measures.review ?? {}) as Record<string, unknown>;
  const defects: Record<string, number> = {};
  for (const [k, v] of Object.entries(rev)) if (typeof v === 'number' && v > 0) defects[k] = v;
  return { score: ev.penalty.score, feasible: Object.values(f).every((v) => !v), crossings: Number(ev.measures.crossings) || 0, defects };
}
