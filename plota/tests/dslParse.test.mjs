import assert from 'node:assert/strict';
import test from 'node:test';
import { lex, canonOp } from '../src/dsl/lex.ts';
import { parse, parseField } from '../src/dsl/parse.ts';
import { highlight } from '../src/dsl/highlight.ts';

const errs = (p) => p.diagnostics.filter((d) => d.severity === 'error');
const warns = (p) => p.diagnostics.filter((d) => d.severity === 'warning');
const nodes = (p) => p.body.filter((s) => s.type === 'node');
const edges = (p) => p.body.filter((s) => s.type === 'edge');
const groups = (p) => p.body.filter((s) => s.type === 'group');

// ───────────────────────────────────────────── lexer
test('the lexer keeps every character accounted for', () => {
  const src = 'a > b: hello  # trailing\ngroup g "Name" [icon: aws-s3] {\n  x\n}\n';
  const toks = lex(src);
  let rebuilt = '';
  let cursor = 0;
  for (const t of toks) {
    if (t.kind === 'eof') break;
    rebuilt += src.slice(cursor, t.start) + t.raw;
    cursor = t.end;
  }
  rebuilt += src.slice(cursor);
  assert.equal(rebuilt, src);
});

test('the lexer prefers the longest operator', () => {
  assert.deepEqual(lex('a <-> b').filter((t) => t.kind === 'op').map((t) => t.raw), ['<->']);
  assert.deepEqual(lex('a --> b').filter((t) => t.kind === 'op').map((t) => t.raw), ['-->']);
  assert.deepEqual(lex('a -- b').filter((t) => t.kind === 'op').map((t) => t.raw), ['--']);
  assert.deepEqual(lex('a - b').filter((t) => t.kind === 'op').map((t) => t.raw), ['-']);
});

test('operators canonicalise, and the double-dash forms ask for a dashed line', () => {
  assert.deepEqual(canonOp('->'), { op: '>', dashed: false });
  assert.deepEqual(canonOp('-->'), { op: '>', dashed: true });
  assert.deepEqual(canonOp('<--'), { op: '<', dashed: true });
  assert.deepEqual(canonOp('<>'), { op: '<>', dashed: false });
  assert.equal(canonOp('~>'), undefined);
});

test('an unterminated string is a token, not a crash', () => {
  const toks = lex('a "never closed\nb');
  assert.ok(toks.some((t) => t.kind === 'unknown'));
  assert.ok(toks.some((t) => t.kind === 'newline'));
});

test('both comment styles run to the end of the line', () => {
  const toks = lex('# whole line\na > b // trailing\n');
  const comments = toks.filter((t) => t.kind === 'comment').map((t) => t.raw);
  assert.deepEqual(comments, ['# whole line', '// trailing']);
});

// ───────────────────────────────────────────── declarations
test('a bare identifier is a shape whose label is derived from its id', () => {
  const p = parse('order_intake\n');
  assert.equal(errs(p).length, 0);
  assert.equal(nodes(p).length, 1);
  assert.equal(nodes(p)[0].id, 'order_intake');
  assert.equal(nodes(p)[0].label, undefined);
});

test('a quoted label may follow the id, or stand alone', () => {
  const p = parse('api "API service"\n"Load balancer"\n');
  assert.deepEqual(nodes(p).map((n) => [n.id, n.label]), [
    ['api', 'API service'],
    ['Load_balancer', 'Load balancer'],
  ]);
});

test('attribute values are read as raw text, so hyphens and hashes need no quoting', () => {
  const p = parse('web [icon: aws-cloudfront, color: #1F6FB2, shape: card, dashed]\n');
  assert.equal(errs(p).length, 0);
  const attrs = Object.fromEntries(nodes(p)[0].attrs.map((a) => [a.key, a.value]));
  assert.deepEqual(attrs, { icon: 'aws-cloudfront', color: '#1F6FB2', shape: 'card', dashed: 'true' });
});

test('a record block reads its fields, marker first or marker last', () => {
  const p = parse('users {\n  pk id: uuid\n  email text unique\n  FK org_id: uuid\n}\n');
  assert.equal(errs(p).length, 0);
  const f = nodes(p)[0].fields;
  assert.deepEqual(f.map((x) => [x.marker, x.name, x.type]), [
    ['PK', 'id', 'uuid'],
    ['UQ', 'email', 'text'],
    ['FK', 'org_id', 'uuid'],
  ]);
  assert.equal(nodes(p)[0].endLine, 5);
});

test('field lines survive punctuation the parser does not otherwise use', () => {
  assert.deepEqual(
    ['marker', 'name', 'type'].map((k) => parseField('country char(2) not null', 3)[k]),
    [null, 'country', 'char(2) not null'],
  );
  assert.equal(parseField('   ', 1), null);
});

// ───────────────────────────────────────────── containers
test('groups nest and record their closing line', () => {
  const p = parse('group vpc "Production" {\n  a\n  group inner {\n    b\n  }\n}\n');
  assert.equal(errs(p).length, 0);
  const g = groups(p)[0];
  assert.equal(g.id, 'vpc');
  assert.equal(g.label, 'Production');
  assert.equal(g.endLine, 6);
  const inner = g.children.find((s) => s.type === 'group');
  assert.equal(inner.id, 'inner');
  assert.equal(inner.children.filter((s) => s.type === 'node')[0].id, 'b');
});

test('an unclosed group is reported but its children are still read', () => {
  const p = parse('group vpc {\n  a\n  b\n');
  assert.ok(errs(p).some((e) => /never closed/.test(e.message)));
  assert.equal(groups(p)[0].children.filter((s) => s.type === 'node').length, 2);
});

test('a stray closing brace is an error on its own line only', () => {
  const p = parse('a\n}\nb\n');
  assert.equal(errs(p).length, 1);
  assert.equal(errs(p)[0].line, 2);
  assert.deepEqual(nodes(p).map((n) => n.id), ['a', 'b']);
});

// ───────────────────────────────────────────── connectors
test('a chain produces one operator per hop', () => {
  const p = parse('a > b > c > d\n');
  const e = edges(p)[0];
  assert.deepEqual(e.ends.map((x) => x.id), ['a', 'b', 'c', 'd']);
  assert.deepEqual(e.ops, ['>', '>', '>']);
});

test('a connector may carry a label, attributes, or both', () => {
  const p = parse('a > b: retry after 30s [style: retry]\nc > d [style: thin]\ne > f: plain\n');
  assert.equal(errs(p).length, 0);
  const [one, two, three] = edges(p);
  assert.equal(one.label, 'retry after 30s');
  assert.equal(one.attrs.find((a) => a.key === 'style').value, 'retry');
  assert.equal(two.label, undefined);
  assert.equal(two.attrs.find((a) => a.key === 'style').value, 'thin');
  assert.equal(three.label, 'plain');
});

test('ERD endpoints may name a column', () => {
  const p = parse('mode: erd\norders.user_id > users.id\n');
  const e = edges(p)[0];
  assert.deepEqual(e.ends.map((x) => [x.id, x.field]), [['orders', 'user_id'], ['users', 'id']]);
});

test('a dashed arrow records the dash as an attribute', () => {
  const p = parse('a --> b\n');
  assert.equal(edges(p)[0].ops[0], '>');
  assert.equal(edges(p)[0].attrs.find((a) => a.key === 'dashed').value, 'true');
});

// ───────────────────────────────────────────── directives & modes
test('directives are recognised and unknown ones are left alone', () => {
  const p = parse('title: My diagram\nmode: cloud\ndirection: right\n');
  assert.equal(p.title, 'My diagram');
  assert.equal(p.mode, 'cloud');
  assert.equal(p.directives.find((d) => d.key === 'direction').value, 'right');
});

test('an unknown mode is a warning, not an error, and flowchart is assumed', () => {
  const p = parse('mode: sankey\na > b\n');
  assert.equal(errs(p).length, 0);
  assert.ok(warns(p).some((w) => /unknown mode/.test(w.message)));
  assert.equal(p.mode, 'flowchart');
});

test('the mode is inferred when the document does not declare one', () => {
  assert.equal(parse('a {\n  pk id: uuid\n}\nb {\n  pk id: uuid\n}\n').mode, 'erd');
  assert.equal(parse('orders.user_id > users.id\n').mode, 'erd');
  assert.equal(parse('a [icon: docker]\nb [icon: postgres]\n').mode, 'cloud');
  assert.equal(parse('a > b\nb > c\n').mode, 'flowchart');
});

// ───────────────────────────────────────────── error recovery
test('a broken line is isolated: everything around it still parses', () => {
  const src = 'title: Recovery\na "First"\n@@@ nonsense @@@\nb "Second"\na > b\n';
  const p = parse(src);
  assert.equal(errs(p).length, 1);
  assert.equal(errs(p)[0].line, 3);
  assert.deepEqual(nodes(p).map((n) => n.id), ['a', 'b']);
  assert.equal(edges(p).length, 1);
  assert.ok(p.body.some((s) => s.type === 'error' && s.line === 3));
});

test('a half-written connector points at the line it broke on', () => {
  const p = parse('a "One"\nb "Two"\na >\nb > a\n');
  assert.equal(errs(p).length, 1);
  assert.equal(errs(p)[0].line, 3);
  assert.equal(edges(p).length, 1);
});

test('an unclosed attribute list is reported once', () => {
  const p = parse('a [icon: docker\nb\n');
  assert.ok(errs(p).some((e) => /unclosed/.test(e.message)));
});

test('a connector to a shape nobody declared is a warning that names it', () => {
  const p = parse('a\na > ghost\n');
  assert.equal(errs(p).length, 0);
  assert.ok(warns(p).some((w) => /ghost/.test(w.message)));
});

test('comments and blank lines are kept as statements so the generator can echo them', () => {
  const p = parse('# header\n\na\n');
  assert.ok(p.body.some((s) => s.type === 'comment' && s.text === '# header'));
  assert.ok(p.body.some((s) => s.type === 'blank'));
});

test('parsing never throws, whatever it is fed', () => {
  const junk = [
    '', '   ', '\n\n\n', '{{{{', '}}}}', '[[[[', '"""', "a > > b",
    'group', 'group {', 'a { { }', '> > >', '::::', ' ',
    'a'.repeat(5000), '>'.repeat(500), 'mode:\n', 'title:\n',
  ];
  for (const src of junk) {
    assert.doesNotThrow(() => parse(src), `threw on ${JSON.stringify(src.slice(0, 24))}`);
  }
});

// ───────────────────────────────────────────── highlighting
test('the highlighter reproduces the source exactly once the tags are stripped', () => {
  const src = 'title: Demo\n# note\ngroup g "G" {\n  a [icon: aws-s3]\n}\na > b: label\n';
  const html = highlight(src, [2], [5]);
  // each line is its own block span, so the newlines live in the markup:
  // closing one line span and opening the next is the line break
  const text = html
    .replace(/<\/span><span class="dsl-line/g, '\n<span class="dsl-line')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\u200b/g, '');
  assert.equal(text, src);
  assert.ok(html.includes('dsl-line-err'));
  assert.ok(html.includes('dsl-line-warn'));
});
