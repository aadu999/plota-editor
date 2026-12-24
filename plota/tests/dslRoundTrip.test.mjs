import assert from 'node:assert/strict';
import test from 'node:test';
import { codeToDoc, docToCode, formatCode } from '../src/dsl/index.ts';
import { regenerate } from '../src/dsl/generate.ts';
import { TEMPLATES } from '../src/dsl/templates.ts';

const errs = (r) => r.diagnostics.filter((d) => d.severity === 'error');

/** Everything about a document the source is supposed to determine. */
const shape = (doc) => ({
  title: doc.title,
  mode: doc.meta?.dslMode,
  nodes: Object.values(doc.nodes)
    .filter((n) => n.kind !== 'lifeline')
    .map((n) => [n.id, n.kind, n.text ?? '', n.body ?? '', n.parent ?? '', n.x, n.y, n.w, n.h])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  edges: Object.values(doc.edges)
    .map((e) => [
      e.from.node ?? JSON.stringify(e.from.point), e.to.node ?? JSON.stringify(e.to.point),
      e.label ?? '', e.styleKey ?? '', e.style?.start ?? '', e.style?.end ?? '',
    ])
    .sort((a, b) => a.join().localeCompare(b.join())),
});

// ───────────────────────────────────────────── the property, over every template
test('every bundled template parses with no errors', () => {
  for (const t of TEMPLATES) {
    const r = codeToDoc(t.code);
    assert.deepEqual(errs(r), [], `${t.id}: ${JSON.stringify(errs(r))}`);
    assert.ok(Object.keys(r.doc.nodes).length >= 5, `${t.id} produced ${Object.keys(r.doc.nodes).length} shapes`);
    assert.ok(Object.keys(r.doc.edges).length >= 4, `${t.id} produced ${Object.keys(r.doc.edges).length} connectors`);
    assert.equal(r.doc.meta.dslMode, t.mode, `${t.id} mode`);
  }
});

test('docToCode(codeToDoc(src)) is idempotent for every template', () => {
  for (const t of TEMPLATES) {
    const once = docToCode(codeToDoc(t.code).doc);
    const twice = formatCode(once);
    assert.equal(twice, once, `${t.id} is not stable under a second round trip`);
  }
});

test('the round trip preserves the document, not just the text, for every template', () => {
  for (const t of TEMPLATES) {
    const a = codeToDoc(t.code).doc;
    const b = codeToDoc(docToCode(a)).doc;
    assert.deepEqual(shape(b), shape(a), `${t.id} changed shape across the round trip`);
  }
});

test('no template needs an explicit position pin — the layouts are deterministic', () => {
  for (const t of TEMPLATES) {
    const code = docToCode(codeToDoc(t.code).doc);
    assert.ok(!/\[[^\]]*\bat:\s*-?\d/.test(code), `${t.id} had to pin a position`);
  }
});

test('the regenerated source is close to what the author wrote', () => {
  // the canonical printer is not a formatter for the author's file, but it
  // should not be wildly different either: every declaration and connector
  // line the author wrote should still be there, modulo comments and blanks.
  for (const t of TEMPLATES) {
    const written = t.code.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    const generated = new Set(docToCode(codeToDoc(t.code).doc).split('\n').map((l) => l.trim()));
    // two normalisations are expected and harmless: ERD key markers are
    // upper-cased, and a quoted label that the id already implies is dropped
    const variants = (l) => [
      l,
      l.replace(/^(pk|fk|uq|nn|ix|pfk)\b/i, (m) => m.toUpperCase()),
      l.replace(/\s+"[^"]*"/, ''),
      l.replace(/\s+\[[^\]]*\]$/, ''),
    ];
    const real = written.filter((l) => !variants(l).some((v) => generated.has(v)));
    assert.deepEqual(real, [], `${t.id} lost these lines: ${real.join(' | ')}`);
  }
});

// ───────────────────────────────────────────── canvas → code
test('renaming a shape on the canvas rewrites only that line', () => {
  const src = `# my flow, hand written
title: Hand written
mode: flowchart

start "Kick off" [shape: start]

# the interesting part
work "Do the work"
done "Finished" [shape: end]

start > work
work > done: at last
`;
  const doc = structuredClone(codeToDoc(src).doc);
  doc.nodes.work.text = 'Do the actual work';
  const out = regenerate(doc, src);
  assert.ok(out.includes('# my flow, hand written'), 'the leading comment survived');
  assert.ok(out.includes('# the interesting part'), 'the inner comment survived');
  assert.ok(out.includes('work "Do the actual work"'), 'the rename landed');
  assert.ok(!out.includes('Do the work"'), 'the old label is gone');
  assert.ok(out.includes('work > done: at last'), 'untouched lines are byte-identical');
  assert.equal(out.split('\n').length, src.split('\n').length);
});

test('moving a shape on the canvas pins it, and the pin round-trips', () => {
  const src = 'title: Move me\nmode: flowchart\n\na\nb\n\na > b\n';
  const doc = structuredClone(codeToDoc(src).doc);
  doc.nodes.b.x += 400;
  doc.nodes.b.y += 260;
  const out = regenerate(doc, src);
  assert.match(out, /^b \[at: \d+ \d+\]$/m);
  const back = codeToDoc(out).doc;
  assert.equal(back.nodes.b.x, doc.nodes.b.x);
  assert.equal(back.nodes.b.y, doc.nodes.b.y);
  // and it stays pinned rather than flickering back
  assert.equal(regenerate(back, out), out);
});

test('a shape added on the canvas is appended, and a deleted one disappears', () => {
  const src = 'title: Edit\nmode: flowchart\n\na\nb\n\na > b\n';
  const doc = structuredClone(codeToDoc(src).doc);
  delete doc.nodes.b;
  doc.edges = {};
  doc.order = doc.order.filter((id) => id !== 'b');
  doc.nodes.fresh = {
    id: 'fresh', kind: 'process', x: 80, y: 100, w: 180, h: 84,
    text: 'Fresh step', styleKey: 'process', layer: 'base',
  };
  doc.order.push('fresh');
  const out = regenerate(doc, src);
  assert.ok(!/^b$/m.test(out), 'the deleted shape is gone');
  assert.ok(!/a > b/.test(out), 'its connector went with it');
  assert.match(out, /^fresh "Fresh step"/m);
});

test('a connector added on the canvas appears in the source', () => {
  const src = 'mode: flowchart\n\na\nb\nc\n\na > b\n';
  const doc = structuredClone(codeToDoc(src).doc);
  doc.edges.e_new = {
    id: 'e_new', from: { node: 'b' }, to: { node: 'c' },
    routing: 'orthogonal', label: 'then', styleKey: 'default', layer: 'base',
  };
  const out = regenerate(doc, src);
  assert.match(out, /^b > c: then$/m);
  assert.ok(out.includes('a > b'));
});

test('relabelling a connector edits its line in place', () => {
  const src = 'mode: flowchart\n\na\nb\n\na > b: old label\n';
  const doc = structuredClone(codeToDoc(src).doc);
  Object.values(doc.edges)[0].label = 'new label';
  const out = regenerate(doc, src);
  assert.match(out, /^a > b: new label$/m);
  assert.equal(out.split('\n').length, src.split('\n').length);
});

test('a shape dropped into a container is written inside its block', () => {
  const src = 'mode: cloud\n\ngroup vpc "VPC" {\n  a [icon: docker]\n}\nb [icon: postgres]\n\na > b\n';
  const doc = structuredClone(codeToDoc(src).doc);
  doc.nodes.b.parent = 'vpc';
  const out = regenerate(doc, src);
  const lines = out.split('\n');
  const open = lines.findIndex((l) => l.startsWith('group vpc'));
  const close = lines.findIndex((l, i) => i > open && l.trim() === '}');
  const inside = lines.slice(open + 1, close).map((l) => l.trim());
  assert.ok(inside.some((l) => l.startsWith('b ')), `b is not inside the group: ${out}`);
});

test('regenerating an untouched document changes nothing at all', () => {
  for (const t of TEMPLATES) {
    const doc = codeToDoc(t.code).doc;
    assert.equal(regenerate(doc, t.code), t.code.replace(/\n+$/, '\n'), `${t.id} drifted`);
  }
});

// ───────────────────────────────────────────── canonical printing
test('a document that never came from the DSL can still be printed', () => {
  const doc = {
    id: 'd', version: 1, title: 'Hand built', width: 900, height: 600,
    nodes: {
      n1: { id: 'n1', kind: 'start', x: 0, y: 0, w: 160, h: 60, text: 'Begin here', layer: 'base' },
      n2: { id: 'n2', kind: 'decision', x: 0, y: 120, w: 180, h: 90, text: 'All good?', layer: 'base' },
      n3: { id: 'n3', kind: 'end', x: 0, y: 260, w: 160, h: 60, text: 'Done', layer: 'base' },
    },
    edges: {
      e1: { id: 'e1', from: { node: 'n1' }, to: { node: 'n2' }, routing: 'orthogonal' },
      e2: { id: 'e2', from: { node: 'n2' }, to: { node: 'n3' }, routing: 'orthogonal', label: 'Yes', styleKey: 'pass' },
    },
    order: ['n1', 'n2', 'n3'],
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
    theme: { id: 't', name: 't', canvasBg: '#fff', gridColor: '#eee', node: {}, edge: {}, palette: [] },
  };
  const code = docToCode(doc);
  assert.match(code, /^title: Hand built$/m);
  assert.match(code, /^mode: flowchart$/m);
  assert.match(code, /^n1 "Begin here" \[shape: start/m);
  assert.match(code, /: Yes \[style: pass\]/);
  const back = codeToDoc(code);
  assert.deepEqual(errs(back), []);
  assert.equal(Object.keys(back.doc.nodes).length, 3);
});

test('labels and values that would confuse the parser get quoted', () => {
  const src = 'mode: flowchart\n\na "Weird: label [with] brackets"\nb\n\na > b: "colon: here"\n';
  const doc = codeToDoc(src).doc;
  const out = docToCode(doc);
  const back = codeToDoc(out);
  assert.deepEqual(errs(back), []);
  assert.equal(back.doc.nodes.a.text, 'Weird: label [with] brackets');
  assert.equal(Object.values(back.doc.edges)[0].label, 'colon: here');
});

test('regenerate falls back to the canonical printer when there is no source yet', () => {
  const doc = codeToDoc('mode: flowchart\n\na\nb\n\na > b\n').doc;
  assert.equal(regenerate(doc, '   '), docToCode(doc));
});
