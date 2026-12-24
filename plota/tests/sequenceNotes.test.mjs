// SEQ-NOTES: the Mermaid sequence reader draws what it reads — `Note` lines as
// note shapes over the right lifelines at their row, `else`/`and` branch
// labels as dividers in their frame — and warns about anything it cannot draw.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mermaidToDoc, docToMermaid } from '../src/io/mermaid.ts';
import { docToSvg } from '../src/io/exportSvg.ts';

const read = (src) => {
  const r = mermaidToDoc(src);
  assert.ok(r.ok, r.error);
  return r;
};
const SRC = `sequenceDiagram
  participant U as User
  participant W as Web
  participant A as API
  participant D as DB
  U->>W: open page
  W->>A: GET /items
  A->>D: query
  D-->>A: rows
  Note over A,D: cached 60s
  alt found
    A-->>W: 200 items
  else missing
    A-->>W: 404
  else timeout
    A-->>W: 504
  end
  Note left of U: idle
  Note right of D: replica
  W-->>U: render`;

const lifeX = (doc, name) => {
  const a = Object.values(doc.nodes).find((n) => n.kind === 'actor' && n.text === name);
  const l = Object.values(doc.nodes).find((n) => n.kind === 'lifeline' && n.parent === a.id);
  return l.x + l.w / 2;
};
const rowOf = (doc, label) => Object.values(doc.edges).find((e) => e.label === label).waypoints[0].y;

test('Note over A,B is a note spanning both lifelines between its neighbouring messages', () => {
  const { doc, warnings } = read(SRC);
  assert.deepEqual(warnings, []);
  const note = Object.values(doc.nodes).find((n) => n.kind === 'note' && n.text === 'cached 60s');
  assert.ok(note, 'note drawn');
  assert.ok(note.x < lifeX(doc, 'API') && note.x + note.w > lifeX(doc, 'DB'), 'spans API and DB');
  assert.ok(note.x > lifeX(doc, 'Web'), 'not over Web');
  assert.ok(note.y > rowOf(doc, 'rows') && note.y + note.h < rowOf(doc, '200 items') - 12, 'at its row');
});

test('Note left of / right of sit beside their lifeline', () => {
  const { doc } = read(SRC);
  const left = Object.values(doc.nodes).find((n) => n.text === 'idle');
  const right = Object.values(doc.nodes).find((n) => n.text === 'replica');
  assert.equal(left?.kind, 'note');
  assert.equal(right?.kind, 'note');
  assert.ok(left.x + left.w <= lifeX(doc, 'User'), 'left of User');
  assert.ok(right.x >= lifeX(doc, 'DB'), 'right of DB');
  assert.ok(left.y > rowOf(doc, '504') && right.y > left.y + left.h - 1 && right.y + right.h < rowOf(doc, 'render'));
});

test('each else of an alt is a labelled divider inside its frame, between its branches', () => {
  const { doc } = read(SRC);
  const alt = Object.values(doc.nodes).find((n) => n.kind === 'fragment' && /found/.test(n.text ?? ''));
  const ops = Object.values(doc.nodes).filter((n) => n.parent === alt.id).sort((a, b) => a.y - b.y);
  assert.deepEqual(ops.map((n) => n.text), ['[missing]', '[timeout]']);
  for (const o of ops) {
    assert.equal(o.styleKey, 'operand');
    assert.ok(o.x >= alt.x - 0.5 && o.x + o.w <= alt.x + alt.w + 0.5 && o.y + o.h <= alt.y + alt.h + 0.5, 'inside the frame');
  }
  assert.ok(ops[0].y > rowOf(doc, '200 items') && ops[0].y + 16 < rowOf(doc, '404') - 18, 'first divider between its branches, label clear of the next message label');
  assert.ok(ops[1].y > rowOf(doc, '404') && ops[1].y < rowOf(doc, '504'));
  assert.ok(Math.abs(ops[0].y + ops[0].h - ops[1].y) < 0.5, 'an operand ends where the next begins');
});

test('the export draws the notes and the branch labels', () => {
  const svg = docToSvg(read(SRC).doc);
  for (const w of ['cached 60s', 'idle', 'replica', '[missing]', '[timeout]']) assert.ok(svg.includes(w), w);
});

test('back to Mermaid: notes and else branches survive', () => {
  const out = docToMermaid(read(SRC).doc);
  assert.match(out, /Note over \w+,\w+: cached 60s/);
  assert.match(out, /Note left of \w+: idle/);
  assert.match(out, /Note right of \w+: replica/);
  assert.match(out, /else missing\n[\s\S]*else timeout/);
  const again = read(out).doc;
  assert.equal(Object.values(again.nodes).filter((n) => n.kind === 'note').length, 3);
  assert.equal(Object.values(again.nodes).filter((n) => n.styleKey === 'operand').length, 2);
});

test('par/and, critical/option, break are drawn with their labels; nested blocks do not share a tab', () => {
  const { doc, warnings } = read(`sequenceDiagram
  A->>B: go
  par to B
    A->>B: one
  and to C
    A->>C: two
  end
  critical connect
    A->>B: open
  option timeout
    A->>A: retry
  end
  loop poll
    opt changed
      A->>B: fetch
    end
  end
  break failed
    B-->>A: error
  end`);
  assert.deepEqual(warnings, []);
  const texts = Object.values(doc.nodes).map((n) => n.text);
  for (const t of ['[to C]', '[timeout]']) assert.ok(texts.includes(t), t);
  const brk = Object.values(doc.nodes).find((n) => n.kind === 'fragment' && /^BREAK/.test(n.text ?? ''));
  assert.ok(brk, 'break frame');
  const loop = Object.values(doc.nodes).find((n) => /^LOOP/.test(n.text ?? ''));
  const opt = Object.values(doc.nodes).find((n) => /^OPT/.test(n.text ?? ''));
  assert.ok(opt.y >= loop.y + 20, 'the inner tab below the outer one');
  assert.ok(opt.y + opt.h <= loop.y + loop.h - 6, 'the inner frame ends inside the outer');
});

test('activation shorthand is not a participant; what cannot be drawn is named', () => {
  const { doc, warnings } = read(`sequenceDiagram
  autonumber
  box Aqua Front
  participant A
  end
  participant B
  A->>+B: call
  B-->>-A: done
  link A: Dashboard @ https://example.com
  A->>B: again`);
  const actors = Object.values(doc.nodes).filter((n) => n.kind === 'actor').map((n) => n.text);
  assert.deepEqual(actors, ['A', 'B']);
  const act = Object.values(doc.nodes).filter((n) => n.kind === 'activation');
  assert.equal(act.length, 1, 'B activated for the call');
  assert.deepEqual(Object.values(doc.edges).map((e) => [e.label, e.meta.seq]), [['call', 1], ['done', 2], ['again', 3]], 'autonumber: each message numbered once, by its badge, not again in its label');
  assert.ok(warnings.some((w) => /box/.test(w)), `box named: ${warnings}`);
  assert.ok(warnings.some((w) => /link/.test(w)), `link named: ${warnings}`);
});
