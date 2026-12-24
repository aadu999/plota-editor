/** CSV / JSON parsing and the data → diagram layouts. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCsv, parseCsvRows, toCsv, sniffDelimiter, recordsFromJson } from '../src/data/csv.ts';
import { buildImport, defaultSpec, docToCsv, resolveKind } from '../src/data/importModel.ts';
import { readData, coerce, guessType, formatValue, setProp, deleteProp, setBadge, badgeText, renameProp } from '../src/data/props.ts';

test('CSV: quoted commas, quotes, newlines and CRLF', () => {
  const text = 'name,note,qty\r\n"Smith, John","he said ""hi""",3\r\n"multi\nline",plain,0\r\n';
  const t = parseCsv(text);
  assert.deepEqual(t.header, ['name', 'note', 'qty']);
  assert.equal(t.rows.length, 2);
  assert.equal(t.rows[0][0], 'Smith, John');
  assert.equal(t.rows[0][1], 'he said "hi"');
  assert.equal(t.rows[1][0], 'multi\nline');
  assert.equal(t.records[0].qty, '3');
});

test('CSV: BOM, blank lines, ragged rows, duplicate headers and delimiters', () => {
  const t = parseCsv('﻿a,a,b\n1,2\n\n3,4,5\n');
  assert.deepEqual(t.header, ['a', 'a (2)', 'b']);
  assert.equal(t.rows.length, 2);
  assert.equal(t.records[0].b, '');
  assert.equal(t.records[1]['a (2)'], '4');
  assert.equal(sniffDelimiter('a;b;c\n1;2;3'), ';');
  assert.equal(parseCsv('a;b\n1;2').header.length, 2);
  assert.equal(sniffDelimiter('just one column\nand another'), ',');
  assert.deepEqual(parseCsvRows('x'), [['x']]);
});

test('CSV round trip re-quotes what needs quoting', () => {
  const out = toCsv([['a', 'b'], ['x,y', 'say "hi"']]);
  assert.equal(out, 'a,b\r\n"x,y","say ""hi"""');
  const back = parseCsv(out);
  assert.deepEqual(back.rows[0], ['x,y', 'say "hi"']);
});

test('JSON records: arrays, wrappers and scalars', () => {
  const r = recordsFromJson('[{"a":1,"b":"x"},{"a":2}]');
  assert.ok(r.ok);
  assert.deepEqual(r.header, ['a', 'b']);
  assert.equal(r.records[1].b, '');
  assert.ok(recordsFromJson('{"rows":[{"a":1}]}').ok);
  assert.equal(recordsFromJson('nonsense').ok, false);
  assert.equal(recordsFromJson('{"a":1}').ok, false);
});

test('typed shape data: coercion, badges and rename', () => {
  assert.equal(coerce('number', '1,200').value, 1200);
  assert.equal(coerce('number', 'oops').value, 0);
  assert.equal(coerce('boolean', 'YES').value, true);
  assert.equal(coerce('date', '2026-03-04T10:00:00Z').value, '2026-03-04');
  assert.equal(guessType('42'), 'number');
  assert.equal(guessType('2026-01-01'), 'date');
  assert.equal(guessType('https://x.test/a'), 'url');
  assert.equal(guessType('true'), 'boolean');
  assert.equal(guessType('hello'), 'string');

  let d = setProp({ props: {} }, 'Owner', 'string', 'Ops');
  d = setProp(d, 'Cost', 'number', '2500');
  d = setBadge(d, 'Cost');
  assert.equal(badgeText(d), '2500');
  assert.equal(formatValue(d.props.Owner), 'Ops');
  d = renameProp(d, 'Cost', 'Budget');
  assert.equal(d.badge, 'Budget');
  d = deleteProp(d, 'Budget');
  assert.equal(d.badge, undefined);
  assert.equal(badgeText(d), '');
  // a long value is trimmed so the badge chip stays a chip
  assert.equal(badgeText(setBadge(setProp({ props: {} }, 'k', 'string', 'abcdefghij'), 'k')), 'abcdef');
  // tolerant of hand-written metadata
  assert.equal(readData({ meta: { data: { props: { a: 3 } } } }).props.a.value, 3);
  assert.deepEqual(readData(undefined).props, {});
});

const rows = [
  { id: 'a', name: 'Root', parent: '', kind: 'process', colour: '#ff0000', owner: 'Ops' },
  { id: 'b', name: 'Child 1', parent: 'a', kind: 'bpmnTask', colour: '', owner: 'Net' },
  { id: 'c', name: 'Child 2', parent: 'a', kind: 'nonsense', colour: 'accent', owner: '' },
  { id: 'd', name: 'Grandchild', parent: 'b', kind: '', colour: '', owner: 'Ops' },
];

test('grid layout maps columns onto nodes and keeps the rest as shape data', () => {
  const spec = { ...defaultSpec(), mapping: { id: 'id', text: 'name', kind: 'kind', style: 'colour', parent: 'parent' }, gridCols: 2 };
  const r = buildImport(rows, spec);
  assert.equal(r.nodes.length, 4);
  assert.equal(r.nodes[0].text, 'Root');
  assert.equal(r.nodes[1].kind, 'bpmnTask');
  assert.equal(r.nodes[2].kind, 'process', 'unknown kinds fall back');
  assert.ok(r.warnings.some((w) => w.includes('nonsense')));
  assert.equal(r.nodes[0].style.fill, '#ff0000', 'a colour column sets the fill');
  assert.equal(r.nodes[2].styleKey, 'accent', 'a non-colour style column is a style key');
  assert.equal(readData(r.nodes[0]).props.owner.value, 'Ops');
  assert.equal(readData(r.nodes[2]).props.owner, undefined, 'empty cells are skipped');
  // two columns: 0,1 on the first row, 2,3 on the second
  assert.equal(r.nodes[0].y, r.nodes[1].y);
  assert.ok(r.nodes[2].y > r.nodes[0].y);
  assert.ok(r.nodes[1].x > r.nodes[0].x);
  assert.equal(r.edges.length, 0, 'a grid does not invent connectors');
});

test('one node per row stacks vertically', () => {
  const r = buildImport(rows, { ...defaultSpec(), layout: 'rows', mapping: { text: 'name' } });
  assert.equal(new Set(r.nodes.map((n) => n.x)).size, 1);
  assert.equal(r.nodes.length, 4);
  assert.ok(r.nodes[3].y > r.nodes[0].y);
});

test('tree layout from a parent-id column', () => {
  const spec = { ...defaultSpec(), layout: 'tree', mapping: { id: 'id', text: 'name', parent: 'parent' } };
  const r = buildImport(rows, spec);
  const by = Object.fromEntries(r.nodes.map((n) => [n.text, n]));
  assert.ok(by['Child 1'].y > by.Root.y, 'children sit below their parent');
  assert.equal(by['Child 1'].y, by['Child 2'].y, 'siblings share a row');
  assert.ok(by.Grandchild.y > by['Child 1'].y);
  // a parent is centred over its subtree
  assert.ok(by.Root.x > Math.min(by['Child 1'].x, by['Child 2'].x) - 1);
  assert.ok(by.Root.x < Math.max(by['Child 1'].x, by['Child 2'].x) + 1);
  assert.equal(r.edges.length, 3, 'the tree also produces connectors');
  assert.ok(r.edges.every((e) => e.from.node && e.to.node));

  // dangling parents and cycles degrade to roots with a warning
  const odd = buildImport([
    { id: 'x', name: 'X', parent: 'ghost' },
    { id: 'y', name: 'Y', parent: 'z' },
    { id: 'z', name: 'Z', parent: 'y' },
  ], spec);
  assert.ok(odd.warnings.some((w) => w.includes('ghost')));
  assert.ok(odd.warnings.some((w) => w.includes('cycle')));
  assert.equal(odd.nodes.length, 3);

  // no parent column → grid, with a warning
  const flat = buildImport(rows, { ...spec, mapping: { text: 'name' } });
  assert.ok(flat.warnings.some((w) => w.includes('parent column')));
});

test('edge lists create endpoints once and connect them', () => {
  const list = [
    { from: 'web', to: 'api', label: 'https' },
    { from: 'api', to: 'db', label: 'sql' },
    { from: 'API', to: 'cache', label: '' },
    { from: '', to: 'orphan', label: '' },
  ];
  const r = buildImport(list, { ...defaultSpec(), mode: 'edges', edge: { from: 'from', to: 'to', label: 'label' } });
  assert.equal(r.nodes.length, 4, 'web, api, db, cache — matched case-insensitively');
  assert.equal(r.edges.length, 3);
  assert.equal(r.edges[0].label, 'https');
  assert.equal(r.edges[2].label, undefined);
  assert.ok(r.warnings.some((w) => w.includes('empty endpoint')));
  assert.deepEqual(buildImport([], defaultSpec()).nodes, []);
  assert.ok(buildImport(list, { ...defaultSpec(), mode: 'edges', edge: {} }).warnings[0].includes('from and a to'));
});

test('resolveKind accepts ids and labels', () => {
  assert.equal(resolveKind('bpmnTask', 'process'), 'bpmnTask');
  assert.equal(resolveKind('Exclusive gateway (×)', 'process'), 'bpmnGatewayExclusive');
  assert.equal(resolveKind('  DECISION ', 'process'), 'decision');
  assert.equal(resolveKind(undefined, 'rect'), 'rect');
});

test('docToCsv round-trips node data back out', () => {
  const built = buildImport(rows, { ...defaultSpec(), mapping: { id: 'id', text: 'name' } });
  const doc = { nodes: Object.fromEntries(built.nodes.map((n) => [n.id, n])), order: built.nodes.map((n) => n.id) };
  const csv = docToCsv(doc);
  const back = parseCsv(csv);
  assert.deepEqual(back.header.slice(0, 9), ['id', 'kind', 'text', 'body', 'x', 'y', 'w', 'h', 'parent']);
  assert.ok(back.header.includes('owner'));
  assert.equal(back.rows.length, 4);
  assert.equal(back.records[0].text, 'Root');
  assert.equal(back.records[0].owner, 'Ops');
  assert.equal(back.records[2].owner, '');
});
