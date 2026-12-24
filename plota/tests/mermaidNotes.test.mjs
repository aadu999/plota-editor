// NOTES-BADGES-2: Mermaid note constructs become document notes. Sequence, class and state
// notes stay drawn as note shapes (registered as `display: 'shape'` notes, nothing drawn twice);
// a flowchart's `%% note …` / `%% <kind> …` comments become marker notes, and are written back.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mermaidToDoc, docToMermaid } from '../src/io/mermaid.ts';
import { docToSvg } from '../src/io/exportSvg.ts';

const read = (src) => { const r = mermaidToDoc(src); assert.ok(r.ok, r.error); return r; };
const stripNotes = (d) => { const { notes, ...rest } = d; return rest; };

const SEQ = `sequenceDiagram
  participant C as Client
  participant A as API
  C->>A: POST /orders
  Note right of A: Warning: retries 3x<br/>then dead-letters
  Note over C,A: TLS 1.3 only
  A-->>C: 201 Created
  Note left of C: Cost: $0.002 per call`;

test('sequence notes stay note shapes and are registered as shape notes with their kinds', () => {
  const { doc } = read(SEQ);
  const shapes = Object.values(doc.nodes).filter((n) => n.kind === 'note');
  assert.equal(shapes.length, 3);
  assert.equal(doc.notes.length, 3);
  for (const n of doc.notes) {
    assert.equal(n.display, 'shape');
    assert.equal(n.anchor.type, 'node');
    assert.equal(doc.nodes[n.anchor.id].kind, 'note');
  }
  const kinds = Object.fromEntries(doc.notes.map((n) => [doc.nodes[n.anchor.id].text.split('\n')[0], n.kind]));
  assert.equal(kinds['Warning: retries 3x'], 'warning');
  assert.equal(kinds['TLS 1.3 only'], 'info');
  assert.equal(kinds['Cost: $0.002 per call'], 'cost');
  assert.match(doc.notes.find((n) => n.kind === 'warning').body, /retries 3x\nthen dead-letters/);
});

// A note shape draws itself; the only extra ink is its kind tag (a note of a kind other than
// Info), straddling its top edge. The rest of the drawing is the drawing without the notes.
test('shape notes add only their kind tags: the rest of the SVG is the drawing without them', () => {
  const { doc } = read(SEQ);
  const page = (s) => s.replace(/<metadata[\s\S]*?<\/metadata>/, '').replace(/viewBox="[^"]*" width="[^"]*" height="[^"]*"/, '').replace(/<rect x="[^"]*" y="[^"]*" width="[^"]*" height="[^"]*" class="bg"\/>/, '');
  const a = page(docToSvg(doc, { watermark: false }));
  const b = page(docToSvg(stripNotes(doc), { watermark: false }));
  const tagged = doc.notes.filter((n) => n.kind !== 'info').length;
  assert.ok(tagged > 0);
  assert.equal((a.match(/class="pn-badge"/g) ?? []).length, tagged);
  assert.doesNotMatch(a, /class="pn-(mark|panel)"/);
  assert.equal(a.replace(/<g data-part="notes">[\s\S]*(?=\n<\/g>\n<\/svg>)/, ''), b);
  const plain = { ...doc, notes: doc.notes.map((n) => ({ ...n, kind: 'info' })) };
  assert.doesNotMatch(docToSvg(plain), /data-part="notes"/, 'an Info note shape draws nothing extra');
});

test('sequence → Mermaid writes each note once', () => {
  const { doc } = read(SEQ);
  const out = docToMermaid(doc);
  assert.equal((out.match(/Note /g) ?? []).length, 3);
  assert.doesNotMatch(out, /%% (info|warning|cost)/);
});

test('class and state diagram notes are registered', () => {
  const cls = read(`classDiagram
  class Order
  note for Order "Decision: orders are immutable"
  note "TODO: add refunds"`).doc;
  assert.deepEqual(cls.notes.map((n) => [n.kind, n.display]), [['decision', 'shape'], ['todo', 'shape']]);
  const st = read(`stateDiagram-v2
  [*] --> Idle
  Idle --> Busy
  note right of Busy : Risk: can stall on a lock`).doc;
  assert.equal(st.notes.length, 1);
  assert.equal(st.notes[0].kind, 'risk');
  assert.equal(st.nodes[st.notes[0].anchor.id].kind, 'note');
});

const FLOW = `flowchart LR
  %% a plain comment stays a comment
  api[Orders API] --> db[(Orders DB)]
  api --> q[Queue]
  %% note api: Validates and prices orders<br>- POST /orders
  %% warning api [100 rps]: rate-limited per tenant
  %% cost db [$1.2k/mo] "Aurora Multi-AZ": two r6g.large
  %% sla api-->q: p99 under 300 ms
  %% note: applies to the whole page
  %% security ghost: nothing called ghost
  %% TODO fix this later`;

test('flowchart comment notes: kinds, badges, titles, connector and page anchors', () => {
  const r = read(FLOW);
  const { doc } = r;
  assert.equal(doc.notes.length, 6);
  const [info, warn, cost, sla, page, ghost] = doc.notes;
  assert.deepEqual([info.kind, info.anchor], ['info', { type: 'node', id: 'api' }]);
  assert.equal(info.body, 'Validates and prices orders\n- POST /orders');
  assert.deepEqual([warn.kind, warn.badge], ['warning', '100 rps']);
  assert.deepEqual([cost.kind, cost.badge, cost.title, cost.anchor.id], ['cost', '$1.2k/mo', 'Aurora Multi-AZ', 'db']);
  assert.equal(sla.kind, 'sla');
  assert.equal(sla.anchor.type, 'edge');
  const e = doc.edges[sla.anchor.id];
  assert.deepEqual([e.from.node, e.to.node], ['api', 'q']);
  assert.deepEqual(page.anchor, { type: 'page' });
  assert.deepEqual([ghost.kind, ghost.anchor], ['security', { type: 'page' }]);
  assert.ok(r.warnings.some((w) => /ghost/.test(w)));
  // marker notes are drawn: markers and the panel
  const svg = docToSvg(doc, { watermark: false });
  assert.match(svg, /class="pn-mark"/);
  assert.match(svg, /class="pn-panel"/);
});

test('flowchart notes round-trip through docToMermaid', () => {
  const { doc } = read(FLOW);
  const src = docToMermaid(doc);
  assert.match(src, /%% cost db \[\$1\.2k\/mo\] "Aurora Multi-AZ": two r6g\.large/);
  assert.match(src, /%% sla api-->q: p99 under 300 ms/);
  const back = read(src).doc;
  const key = (n) => [n.kind, n.anchor.type, n.badge ?? '', n.title ?? '', n.body].join('|');
  assert.deepEqual(back.notes.map(key), doc.notes.map(key));
});

test('a flowchart without note comments is unchanged (no notes key)', () => {
  const { doc } = read(`flowchart TD
  %% just a comment
  %%{init: {"theme": "dark"}}%%
  a --> b`);
  assert.equal(doc.notes, undefined);
});
