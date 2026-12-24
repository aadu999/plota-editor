/**
 * Seeded input generators for the layout fuzzer (LAYOUT-ROBUST-1).
 *
 * Every generator is a pure function of its seed (the archetypes' LCG, no
 * `Math.random`, no clock), so a failing case is reproduced by its seed alone.
 * A case is `{ id, family, format, src, n }`: `format` is `'mermaid'` (text the
 * reader takes) or `'json'` (a Plota document as an object, laid out by Tidy).
 */
import { rng } from '../../tests/corpus/archetypes.mjs';

// ───────────────────────────── labels
const WORDS = ['Order', 'Payment', 'Gateway', 'Validate input', 'Retry', 'Auth service', 'Queue', 'Ledger', 'Notify', 'Archive', 'Ship', 'Review change', 'Deploy', 'Cache', 'Index'];
const UNICODE = ['注文を確認', '数据管道', '결제 승인', 'Überprüfung ß', 'Ωμέγα', 'Ñandú', 'naïve café'];
const RTL = ['طلب الدفع', 'אישור הזמנה', 'مرحبا بالعالم', 'שלום עולם 42'];
const EMOJI = ['🚀 Launch', '✅ Done', '🔥🔥🔥', '👩‍💻 Dev', '🇯🇵 Region', 'A🎉B'];
const NASTY = ['a & b', '<script>', 'x > y', 'say "hi"', "it's", 'tab\there', '#35;', '1 < 2 && 3 > 2', '\\back\\slash', 'ctl\u0001char', 'lone \uD800 surrogate', 'zero​width', 'nbsp x'];

/** A label of the requested flavour. */
export function label(R, flavour = 'plain') {
  switch (flavour) {
    case 'empty': return '';
    case 'space': return ' ';
    case 'huge': return Array.from({ length: R.int(40, 120) }, () => R.pick(WORDS)).join(' ');
    case 'longword': return 'X'.repeat(R.int(80, 400));
    case 'unicode': return R.pick(UNICODE);
    case 'rtl': return R.pick(RTL);
    case 'emoji': return R.pick(EMOJI);
    case 'nasty': return R.pick(NASTY);
    case 'multiline': return `${R.pick(WORDS)}<br/>${R.pick(WORDS)}<br>${R.pick(WORDS)}`;
    default: return R.pick(WORDS) + (R.chance(0.3) ? ' ' + R.int(1, 99) : '');
  }
}
const FLAVOURS = ['plain', 'plain', 'plain', 'plain', 'empty', 'space', 'huge', 'longword', 'unicode', 'rtl', 'emoji', 'nasty', 'multiline'];

// ───────────────────────────── abstract graphs
/**
 * A graph: `nodes` (ids), `edges` ([from, to, label?]), `groups` ({ id, parent?, members }).
 * Shapes: dag, cyclic, tree, clique, chain, fan, fanin, selfloops, multi, nested, empty-groups, mixed.
 */
export function graph(R, shape, n) {
  const ids = Array.from({ length: n }, (_, i) => `n${i}`);
  const edges = [];
  const groups = [];
  const add = (a, b) => edges.push([ids[a], ids[b]]);
  switch (shape) {
    case 'dag': {
      const p = Math.min(0.5, 2.2 / Math.max(1, n));
      for (let i = 0; i < n; i++) {
        if (i > 0) add(R.int(Math.max(0, i - 6), i - 1), i);
        for (let j = i + 1; j < n; j++) if (R.chance(p)) add(i, j);
      }
      break;
    }
    case 'cyclic': {
      for (let i = 0; i < n; i++) {
        add(i, (i + 1) % n);
        if (R.chance(0.35)) add(i, R.int(0, n - 1));
      }
      break;
    }
    case 'tree': for (let i = 1; i < n; i++) add(R.int(Math.max(0, Math.floor((i - 1) / 3) - 1), i - 1), i); break;
    case 'clique': for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) add(i, j); break;
    case 'chain': for (let i = 0; i + 1 < n; i++) add(i, i + 1); break;
    case 'fan': for (let i = 1; i < n; i++) add(0, i); break;
    case 'fanin': for (let i = 1; i < n; i++) add(i, 0); break;
    case 'selfloops': for (let i = 0; i < n; i++) { add(i, i); if (i) add(i - 1, i); } break;
    case 'multi': for (let i = 0; i + 1 < n; i++) { const k = R.int(1, 4); for (let j = 0; j < k; j++) add(i, i + 1); if (R.chance(0.3)) add(i + 1, i); } break;
    case 'isolated': break;
    case 'nested': {
      // a chain of groups each inside the previous, members spread over the depth
      const depth = Math.max(1, Math.min(12, R.int(2, 12)));
      for (let d = 0; d < depth; d++) groups.push({ id: `g${d}`, parent: d ? `g${d - 1}` : undefined, members: [] });
      ids.forEach((id, i) => groups[i % depth].members.push(id));
      for (let i = 0; i + 1 < n; i++) add(i, i + 1);
      if (n > 2) add(n - 1, 0);
      break;
    }
    default: { // mixed: a DAG with sections, a few back edges, some empty sections
      for (let i = 1; i < n; i++) add(R.int(Math.max(0, i - 5), i - 1), i);
      for (let k = 0; k < Math.ceil(n / 8); k++) add(R.int(0, n - 1), R.int(0, n - 1));
      const G = Math.max(1, Math.round(n / R.int(4, 9)));
      for (let g = 0; g < G; g++) groups.push({ id: `s${g}`, parent: g && R.chance(0.25) ? `s${R.int(0, g - 1)}` : undefined, members: [] });
      for (const id of ids) if (R.chance(0.8)) R.pick(groups).members.push(id);
      break;
    }
  }
  if (shape !== 'nested' && shape !== 'mixed' && R.chance(0.3) && n > 3) {
    const G = R.int(1, Math.min(6, Math.ceil(n / 3)));
    for (let g = 0; g < G; g++) groups.push({ id: `s${g}`, parent: g && R.chance(0.3) ? `s${R.int(0, g - 1)}` : undefined, members: [] });
    for (const id of ids) if (R.chance(0.6)) R.pick(groups).members.push(id);
  }
  if (R.chance(0.2)) groups.push({ id: `empty${groups.length}`, members: [] });
  return { nodes: ids, edges, groups };
}

const SHAPES = ['dag', 'cyclic', 'tree', 'clique', 'chain', 'fan', 'fanin', 'selfloops', 'multi', 'isolated', 'nested', 'mixed'];
const BRACKETS = [['[', ']'], ['(', ')'], ['{', '}'], ['[(', ')]'], ['((', '))'], ['{{', '}}'], ['>', ']'], ['[/', '/]'], ['([', '])'], ['[[', ']]']];
const ARROWS = ['-->', '---', '-.->', '==>', '--o', '--x', '<-->', '~~~'];

/** Mermaid-safe quoted label: `"` is the one character `["…"]` cannot hold. */
const q = (s) => `"${String(s).replace(/"/g, '#quot;')}"`;

/** An abstract graph as a Mermaid flowchart. */
export function toMermaid(R, g, opts = {}) {
  const dir = opts.dir ?? R.pick(['LR', 'TD', 'TB', 'RL', 'BT']);
  const flav = opts.flavour;
  const lines = [`flowchart ${dir}`];
  const memberOf = new Map();
  for (const gr of g.groups) for (const m of gr.members) memberOf.set(m, gr.id);
  const children = (pid) => g.groups.filter((x) => x.parent === pid);
  const nodeLine = (id) => {
    const [o, c] = R.pick(BRACKETS);
    return `${id}${o}${q(label(R, flav ?? R.pick(FLAVOURS)))}${c}`;
  };
  const emitGroup = (gr, ind) => {
    lines.push(`${ind}subgraph ${gr.id}[${q(label(R, R.chance(0.8) ? 'plain' : R.pick(FLAVOURS)))}]`);
    if (R.chance(0.2)) lines.push(`${ind}  direction ${R.pick(['LR', 'TB'])}`);
    for (const m of gr.members) lines.push(`${ind}  ${nodeLine(m)}`);
    for (const c of children(gr.id)) emitGroup(c, ind + '  ');
    lines.push(`${ind}end`);
  };
  for (const id of g.nodes) if (!memberOf.has(id)) lines.push(`  ${nodeLine(id)}`);
  for (const gr of g.groups.filter((x) => !x.parent || !g.groups.some((y) => y.id === x.parent))) emitGroup(gr, '  ');
  for (const [a, b] of g.edges) {
    const arrow = opts.arrows === false ? '-->' : R.chance(0.8) ? '-->' : R.pick(ARROWS);
    const lab = R.chance(0.25) ? `|${q(label(R, R.chance(0.8) ? 'plain' : R.pick(FLAVOURS)))}|` : '';
    lines.push(`  ${a} ${arrow}${lab} ${b}`);
  }
  if (R.chance(0.15)) lines.push('  classDef hot fill:#f96,stroke:#333', `  class ${g.nodes.slice(0, 3).join(',') || 'zz'} hot`);
  if (R.chance(0.1)) lines.push(`  linkStyle ${R.int(0, g.edges.length + 5)} stroke:#f00`);
  if (R.chance(0.1)) lines.push(`  style ${g.nodes[0] ?? 'q'} fill:#eee`);
  return lines.join('\n');
}

// ───────────────────────────── other Mermaid types
const NAMES = ['Alice', 'Bob', 'Carol', 'Dave', 'API', 'DB', 'Cache', 'Worker'];
export function otherMermaid(R, type, n) {
  const pick = () => R.pick(NAMES);
  const lab = () => label(R, R.chance(0.75) ? 'plain' : R.pick(['unicode', 'rtl', 'emoji', 'nasty', 'huge']));
  const k = Math.max(1, n);
  switch (type) {
    case 'sequence': {
      const L = ['sequenceDiagram', '  autonumber'];
      for (let i = 0; i < k; i++) {
        const r = R.next();
        if (r < 0.1) L.push(`  Note over ${pick()},${pick()}: ${lab()}`);
        else if (r < 0.15) L.push(`  loop ${lab()}`, `    ${pick()}->>${pick()}: ${lab()}`, '  end');
        else if (r < 0.2) L.push(`  alt ${lab()}`, `    ${pick()}->>${pick()}: ok`, '  else no', `    ${pick()}-->>${pick()}: no`, '  end');
        else if (r < 0.23) L.push(`  activate ${pick()}`);
        else L.push(`  ${pick()}${R.pick(['->>', '-->>', '-x', '-)', '->'])}${R.pick(['', '+', '-'])}${pick()}: ${lab()}`);
      }
      return L.join('\n');
    }
    case 'state': {
      const L = ['stateDiagram-v2', '  [*] --> S0'];
      for (let i = 0; i < k; i++) L.push(`  S${R.int(0, k)} --> S${R.int(0, k)}${R.chance(0.6) ? ' : ' + lab() : ''}`);
      if (R.chance(0.5)) L.push('  state Comp {', '    [*] --> In1', '    In1 --> In2', '    In2 --> [*]', '  }', '  S0 --> Comp');
      if (R.chance(0.3)) L.push('  state fork_state <<fork>>', '  S1 --> fork_state', '  fork_state --> S2', '  fork_state --> S3');
      L.push(`  S${R.int(0, k)} --> [*]`);
      return L.join('\n');
    }
    case 'class': {
      const L = ['classDiagram'];
      for (let i = 0; i < k; i++) {
        if (R.chance(0.4)) L.push(`  class C${i} {`, `    +String ${R.pick(['name', 'id', 'value'])}`, `    +run(${R.chance(0.5) ? 'int x' : ''}) bool`, '  }');
        L.push(`  C${R.int(0, k)} ${R.pick(['<|--', '*--', 'o--', '-->', '..>', '..|>', '--'])} C${R.int(0, k)}${R.chance(0.4) ? ' : ' + lab() : ''}`);
      }
      return L.join('\n');
    }
    case 'er': {
      const L = ['erDiagram'];
      for (let i = 0; i < k; i++) {
        L.push(`  E${R.int(0, k)} ${R.pick(['||--o{', '}|..|{', '|o--||', '}o--o{'])} E${R.int(0, k)} : "${R.pick(['has', 'owns', 'places'])}"`);
        if (R.chance(0.3)) L.push(`  E${i} {`, '    string name', '    int id PK', '  }');
      }
      return L.join('\n');
    }
    case 'mindmap': {
      const L = ['mindmap', '  root((Centre))'];
      let depth = 1;
      for (let i = 0; i < k; i++) {
        depth = Math.max(1, Math.min(8, depth + R.int(-2, 1)));
        const t = lab().replace(/[()[\]{}]/g, '');
        const [o, c] = R.pick([['', ''], ['[', ']'], ['(', ')'], ['((', '))'], ['{{', '}}']]);
        L.push(`${'  '.repeat(depth + 1)}${o ? `m${i}${o}${t || 'x'}${c}` : t || 'x'}`);
      }
      return L.join('\n');
    }
    case 'timeline': {
      const L = ['timeline', `  title ${lab()}`];
      for (let i = 0; i < k; i++) L.push(`  ${2000 + i} : ${lab()}${R.chance(0.4) ? ' : ' + lab() : ''}`);
      return L.join('\n');
    }
    case 'journey': {
      const L = ['journey', '  title My day'];
      for (let i = 0; i < k; i++) { if (i % 3 === 0) L.push(`  section ${lab()}`); L.push(`    ${lab().replace(/:/g, '')}: ${R.int(1, 5)}: ${pick()}`); }
      return L.join('\n');
    }
    case 'gitgraph': {
      const L = ['gitGraph', '  commit'];
      const br = ['main'];
      for (let i = 0; i < k; i++) {
        const r = R.next();
        if (r < 0.2) { const b = `b${i}`; br.push(b); L.push(`  branch ${b}`); }
        else if (r < 0.35) L.push(`  checkout ${R.pick(br)}`);
        else if (r < 0.45 && br.length > 1) L.push(`  merge ${R.pick(br)}`);
        else L.push(`  commit${R.chance(0.3) ? ` id: "${i}"` : ''}`);
      }
      return L.join('\n');
    }
    case 'c4': {
      const L = ['C4Context', `  title ${lab()}`];
      for (let i = 0; i < k; i++) L.push(`  ${R.pick(['Person', 'System', 'System_Ext', 'SystemDb'])}(e${i}, "${lab().replace(/"/g, '')}", "desc")`);
      if (R.chance(0.5)) L.push('  Boundary(b1, "Boundary") {', `    System(in1, "Inside")`, '  }');
      for (let i = 0; i < k; i++) L.push(`  Rel(e${R.int(0, k)}, e${R.int(0, k)}, "${R.pick(['uses', 'calls'])}")`);
      return L.join('\n');
    }
    case 'architecture': {
      const L = ['architecture-beta', '  group api(cloud)[API]'];
      for (let i = 0; i < k; i++) L.push(`  service s${i}(${R.pick(['server', 'database', 'disk', 'internet'])})[S ${i}]${R.chance(0.5) ? ' in api' : ''}`);
      for (let i = 1; i < k; i++) L.push(`  s${R.int(0, i - 1)}:${R.pick(['L', 'R', 'T', 'B'])} --> ${R.pick(['L', 'R', 'T', 'B'])}:s${i}`);
      return L.join('\n');
    }
    case 'block': {
      const L = ['block-beta', `  columns ${R.int(1, 5)}`];
      for (let i = 0; i < k; i++) L.push(`  b${i}["${lab().replace(/"/g, '')}"]${R.chance(0.2) ? ':' + R.int(1, 3) : ''}`);
      for (let i = 1; i < Math.min(k, 6); i++) L.push(`  b${i - 1} --> b${i}`);
      return L.join('\n');
    }
    case 'requirement': {
      const L = ['requirementDiagram'];
      for (let i = 0; i < k; i++) L.push(`  requirement r${i} {`, `    id: ${i}`, `    text: ${lab().replace(/[{}]/g, '')}`, '    risk: high', '    verifymethod: test', '  }');
      L.push('  element e1 {', '    type: simulation', '  }');
      for (let i = 1; i < k; i++) L.push(`  r${i - 1} - ${R.pick(['contains', 'copies', 'derives', 'satisfies', 'verifies', 'refines', 'traces'])} -> r${i}`);
      return L.join('\n');
    }
    default: return 'flowchart LR\n A --> B';
  }
}
export const OTHER_TYPES = ['sequence', 'state', 'class', 'er', 'mindmap', 'timeline', 'journey', 'gitgraph', 'c4', 'architecture', 'block', 'requirement'];

/** Malformed: truncate, delete or duplicate characters, unbalance brackets, inject garbage. */
export function mangle(R, src) {
  const k = R.int(1, 6);
  let s = src;
  for (let i = 0; i < k; i++) {
    const at = R.int(0, Math.max(0, s.length - 1));
    switch (R.int(0, 7)) {
      case 0: s = s.slice(0, at); break;
      case 1: s = s.slice(0, at) + s.slice(at + R.int(1, 8)); break;
      case 2: s = s.slice(0, at) + R.pick(['[', ']', '(', ')', '{', '}', '|', '"', '-->', '\n', 'end\n', 'subgraph X\n', '%%{init: {"flowchart": {"curve": "x"}}}%%\n', ';;', ':::', '@{ shape: rect }', '\u0000']) + s.slice(at); break;
      case 3: s = s.slice(at) + s.slice(0, at); break;
      case 4: s = s.replace(/\n/g, R.chance(0.5) ? '\r\n' : '\r'); break;
      case 5: s = s + '\n' + s.split('\n').slice(1).join('\n'); break;
      case 6: s = s.slice(0, at) + '\n'.repeat(R.int(1, 3)) + '  '.repeat(R.int(0, 30)) + s.slice(at); break;
      default: s = s.split('').map((c) => (R.chance(0.02) ? '' : c)).join('');
    }
  }
  return s;
}

// ───────────────────────────── Plota documents (Tidy)
const KINDS = ['process', 'decision', 'start', 'end', 'store', 'data', 'note', 'ellipse', 'gate', 'card'];
/**
 * A Plota document as an object: nodes with odd sizes (zero, huge, negative, NaN), duplicate ids,
 * edges to missing nodes, parents that are missing or cyclic, empty groups. `normalizeDoc` takes it.
 */
export function plotaDoc(R, g) {
  const nodes = [];
  const kids = new Set(g.groups.flatMap((x) => x.members));
  const parentOf = new Map();
  for (const gr of g.groups) for (const m of gr.members) parentOf.set(m, gr.id);
  const size = () => {
    const r = R.next();
    if (r < 0.06) return [0, 0];
    if (r < 0.09) return [R.int(2000, 6000), R.int(1, 30)];
    if (r < 0.11) return [-50, 40];
    if (r < 0.12) return [null, 'x'];
    if (r < 0.14) return [1, 1];
    return [R.int(60, 260), R.int(36, 120)];
  };
  for (const id of g.nodes) {
    const [w, h] = size();
    nodes.push({ id, kind: R.pick(KINDS), x: R.chance(0.05) ? 1e9 : R.int(-500, 1500), y: R.chance(0.03) ? -1e9 : R.int(-500, 1500), w, h, text: label(R, R.pick(FLAVOURS)), ...(parentOf.has(id) ? { parent: parentOf.get(id) } : {}) });
  }
  for (const gr of g.groups) nodes.push({ id: gr.id, kind: R.pick(['group', 'group', 'lane', 'plane']), x: R.int(0, 800), y: R.int(0, 800), w: R.int(0, 400), h: R.int(0, 300), text: label(R), ...(gr.parent ? { parent: gr.parent } : {}) });
  // hostile structure
  if (nodes.length && R.chance(0.3)) nodes.push({ ...nodes[R.int(0, nodes.length - 1)], x: 5, y: 5 }); // duplicate id
  if (g.groups.length >= 2 && R.chance(0.3)) { // a parent cycle between two groups
    const a = nodes.find((x) => x.id === g.groups[0].id), b = nodes.find((x) => x.id === g.groups[1].id);
    a.parent = b.id; b.parent = a.id;
  }
  if (nodes.length && R.chance(0.15)) { const x = R.pick(nodes); x.parent = x.id; } // own parent
  if (nodes.length && R.chance(0.2)) R.pick(nodes).parent = 'missing-parent';
  if (nodes.length && R.chance(0.15)) { const leaf = nodes.find((x) => !kids.has(x.id) && !g.groups.some((y) => y.id === x.id)); const other = R.pick(nodes); if (leaf && other !== leaf) other.parent = leaf.id; } // child of a leaf
  const edges = g.edges.map(([a, b], i) => ({ id: `e${i}`, from: { node: a }, to: { node: b }, routing: R.pick(['orthogonal', 'orthogonal', 'smart', 'straight', 'curved', 'elbow']), ...(R.chance(0.2) ? { label: label(R, R.pick(FLAVOURS)) } : {}) }));
  if (R.chance(0.4)) edges.push({ id: `e-miss`, from: { node: g.nodes[0] ?? 'nobody' }, to: { node: 'ghost' }, routing: 'orthogonal' });
  if (R.chance(0.2)) edges.push({ id: `e-free`, from: { point: { x: 10, y: 10 } }, to: { node: g.nodes[0] ?? 'ghost' }, routing: 'orthogonal' });
  if (R.chance(0.2) && edges.length) edges.push({ ...edges[0] }); // duplicate edge id
  if (R.chance(0.15) && g.groups.length && g.nodes.length) edges.push({ id: 'e-grp', from: { node: g.groups[0].id }, to: { node: g.nodes[g.nodes.length - 1] }, routing: 'orthogonal' });
  return { id: 'fuzz-doc', version: 1, title: 'fuzz', width: 800, height: 600, nodes: R.chance(0.5) ? nodes : Object.fromEntries(nodes.map((x) => [x.id, x])), edges: R.chance(0.5) ? edges : Object.fromEntries(edges.map((e) => [e.id, e])) };
}

// ───────────────────────────── the case for a seed
/** Node count for a seed: mostly small; `maxN` caps it (the quick suite keeps it low). */
function sizeFor(R, maxN) {
  const r = R.next();
  const n = r < 0.15 ? R.int(0, 3) : r < 0.7 ? R.int(4, 24) : r < 0.9 ? R.int(25, 80) : R.int(81, 400);
  return Math.min(maxN, n);
}

/**
 * The case for one seed. Families: `flow` (a random graph as a flowchart), `other` (another
 * Mermaid type), `malformed` (either, mangled), `doc` (a Plota document laid out by Tidy).
 */
export function caseFor(seed, { maxN = 400 } = {}) {
  const R = rng((seed * 2654435761) >>> 0);
  const r = R.next();
  const family = r < 0.5 ? 'flow' : r < 0.68 ? 'other' : r < 0.82 ? 'malformed' : 'doc';
  if (family === 'other') {
    const type = R.pick(OTHER_TYPES);
    const n = Math.min(maxN, R.int(0, 30));
    return { id: `s${seed}`, seed, family, type, format: 'mermaid', src: otherMermaid(R, type, n), n };
  }
  const shape = R.pick(SHAPES);
  let n = sizeFor(R, maxN);
  if (shape === 'clique') n = Math.min(n, 14);
  const g = graph(R, shape, n);
  if (family === 'doc') return { id: `s${seed}`, seed, family, shape, format: 'json', src: plotaDoc(R, g), n };
  let src = toMermaid(R, g);
  if (family === 'malformed') src = mangle(R, R.chance(0.7) ? src : otherMermaid(R, R.pick(OTHER_TYPES), R.int(1, 12)));
  return { id: `s${seed}`, seed, family, shape, format: 'mermaid', src, n };
}

/** A chain-and-branches flowchart of exactly `n` shapes, for the scale curve. */
export function scaleChart(n, seed = 1, { groups = true } = {}) {
  const R = rng(seed);
  const g = graph(R, groups ? 'mixed' : 'dag', n);
  return toMermaid(R, g, { dir: 'LR', flavour: 'plain', arrows: false });
}
