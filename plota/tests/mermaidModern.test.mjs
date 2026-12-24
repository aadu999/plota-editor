/**
 * What a current Mermaid flowchart carries that the reader used to drop.
 *
 * Reported as a side-by-side comparison on a pasted diagram,
 * with the difference visible at a glance. Running the pasted diagram through
 * `mermaidToDoc` found four separate losses rather than one styling gap, and
 * all four were in the reader, not the renderer:
 *
 *  1. **YAML front matter was parsed as diagram body.** A `---` fence became
 *     three junk shapes (`:`, `: boardroom`, `LR`) and two `could not read
 *     "---"` warnings, the title was discarded, and — because `flowchart LR`
 *     was no longer the first meaningful line — the direction went with it.
 *     Measured on the reported source: 19 nodes, 2 warnings, no title, TD.
 *  2. **`@{ shape: …, label: … }` was not understood.** Mermaid v11's shape
 *     syntax produced a `process` whose text was the literal clause
 *     `@{ shape: doc, label: "Shipping label" }`.
 *  3. **`class` without a matching `classDef` meant nothing.** Authors lean on
 *     this constantly — `class found,in,damaged gate` with the palette left to
 *     the theme — and every such node came out unstyled, so a chart that reads
 *     as four colour families read as one.
 *  4. Direction, as a consequence of (1).
 *
 * After: 16 nodes, 0 warnings, the title kept, `document` for the `@{}` node,
 * LR preserved, and same-class nodes sharing a hue that differs between
 * classes. These tests pin each of the four so a future reader cannot quietly
 * lose one again.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { THEME } from '../src/engine/theme.ts';
import { contrast as contrastRatio } from '../src/colour/space.ts';

const CONTAINER = new Set(['group', 'lane', 'plane']);

const parse = (src) => {
  const r = mermaidToDoc(src);
  assert.ok(r.ok, `expected a Doc, got: ${r.error}`);
  return r;
};
const shapes = (doc) => Object.values(doc.nodes).filter((n) => !CONTAINER.has(n.kind));
const texts = (doc) => shapes(doc).map((n) => n.text ?? '');

/** The diagram from the report, verbatim. */
const PARCEL = `---
title: Parcel Delivery
config:
  theme: boardroom
---
flowchart LR
  order([Order placed]) --> pick[Pick and pack]
  pick --> depot[(Depot)]
  pick -. prints .-> label@{ shape: doc, label: "Shipping label" }
  depot --> van[Load onto the van]
  van --> attempt[Attempt delivery]
  attempt --> found{Address found?}
  found -. No .-> depot
  found -- Yes --> in{Someone in?}
  in -- Yes --> sign[Take a signature]
  sign --> damaged{Damaged?}
  damaged -. Yes .-> pick
  damaged -- No --> done([Delivered])
  in -- No --> card[Leave a card]
  card --> choice{Customer option?}
  choice -- Redeliver --> van
  choice -- Collect --> shop[Hold at the local shop]
  shop --> picked{Picked up?}
  picked -- Yes --> done
  picked -- No --> back([Returned to sender])
  class found,in,damaged,choice,picked gate
  class label,depot artifact
  class done,back ending`;

// ───────────────────────────────────────────────────── 1. front matter
test('YAML front matter is metadata, not three junk shapes', () => {
  const r = parse(PARCEL);
  assert.equal(r.doc.title, 'Parcel Delivery');
  assert.deepEqual(r.warnings ?? [], []);
  for (const t of texts(r.doc)) {
    assert.ok(!t.includes('boardroom'), `front matter leaked into a shape: ${t}`);
    assert.notEqual(t.trim(), ':');
    assert.notEqual(t.trim(), 'LR');
  }
  assert.equal(shapes(r.doc).length, 16);
});

test('an unknown front-matter key is ignored rather than refused', () => {
  const r = parse('---\ntitle: T\nsomeVendor:\n  opt: 1\n---\nflowchart TD\n  a-->b');
  assert.equal(r.doc.title, 'T');
  assert.equal(shapes(r.doc).length, 2);
});

test('a quoted front-matter title is unquoted', () => {
  assert.equal(parse('---\ntitle: "Quoted"\n---\nflowchart TD\n  a-->b').doc.title, 'Quoted');
  assert.equal(parse("---\ntitle: 'Single'\n---\nflowchart TD\n  a-->b").doc.title, 'Single');
});

test('a diagram with no front matter still reads, and keeps the stock title', () => {
  const r = parse('flowchart TD\n  a[One] --> b[Two]');
  assert.equal(r.doc.title, 'Imported flowchart');
  assert.equal(shapes(r.doc).length, 2);
});

// ───────────────────────────────────────────────────── 2. @{ shape: … }
test('@{ shape, label } sets the kind and the text, not the text alone', () => {
  const r = parse('flowchart TD\n  a@{ shape: doc, label: "Shipping label" } --> b');
  const n = shapes(r.doc).find((x) => x.text === 'Shipping label');
  assert.ok(n, `no node labelled "Shipping label"; got ${JSON.stringify(texts(r.doc))}`);
  assert.equal(n.kind, 'document');
});

test('the @{} shape vocabulary maps onto our kinds', () => {
  const cases = [
    ['rect', 'process'], ['stadium', 'start'], ['cyl', 'store'],
    ['diam', 'decision'], ['doc', 'document'], ['hex', 'gate'],
    ['circle', 'ellipse'], ['subproc', 'subroutine'],
    ['lean-r', 'data'], ['card', 'note'], ['cloud', 'cloud'], ['text', 'text'],
  ];
  for (const [word, kind] of cases) {
    const r = parse(`flowchart TD\n  a@{ shape: ${word}, label: "L" } --> b`);
    const n = shapes(r.doc).find((x) => x.text === 'L');
    assert.ok(n, `${word}: no node`);
    assert.equal(n.kind, kind, `@{ shape: ${word} } should be ${kind}, got ${n.kind}`);
  }
});

test('an unknown @{} shape keeps the label and falls back rather than refusing', () => {
  const r = parse('flowchart TD\n  a@{ shape: notAShape, label: "Still me" } --> b');
  const n = shapes(r.doc).find((x) => x.text === 'Still me');
  assert.ok(n, 'the label should survive an unrecognised shape word');
});

// ───────────────────────────────────────────────────── 3. classDef-less class
test('class without classDef tints, and same class means same hue', () => {
  const r = parse(`flowchart LR
  a{Gate one} --> b{Gate two}
  b --> c([End])
  class a,b gate
  class c ending`);
  const by = Object.fromEntries(shapes(r.doc).map((n) => [n.text, n.style ?? null]));
  assert.ok(by['Gate one']?.stroke, 'a classed node should take a hue');
  assert.equal(by['Gate one'].stroke, by['Gate two'].stroke, 'one class, one hue');
  assert.notEqual(by['Gate one'].stroke, by.End.stroke, 'different classes must differ');
});

test('an explicit classDef still wins over the automatic hue', () => {
  const r = parse(`flowchart LR
  a[One] --> b[Two]
  classDef mine fill:#ff0000,stroke:#00ff00
  class a mine`);
  const n = shapes(r.doc).find((x) => x.text === 'One');
  assert.equal(n.style?.stroke?.toLowerCase(), '#00ff00');
});

test('an unclassed node is left alone', () => {
  const r = parse('flowchart LR\n  a[Plain] --> b[Also plain]');
  for (const n of shapes(r.doc)) {
    assert.ok(!n.style?.stroke, `an unclassed node should carry no hue, got ${JSON.stringify(n.style)}`);
  }
});

// ───────────────────────────────────────────────────── 4. direction
test('direction survives front matter', () => {
  assert.equal(parse(PARCEL).doc.meta.direction, 'LR');
  assert.equal(parse('---\ntitle: T\n---\nflowchart RL\n  a-->b').doc.meta.direction, 'RL');
  assert.equal(parse('flowchart LR\n  a-->b').doc.meta.direction, 'LR');
  assert.equal(parse('flowchart TD\n  a-->b').doc.meta.direction, 'TD');
});

// ──────────────────────────────── 5. a class must be visible, and readable
/**
 * Two classes on two `([…])` nodes used to paint the same navy pill.
 *
 * `hueFor` tinted the outline and the text and left the fill alone, which is
 * the right reading on a pale shape and no reading at all on an opaque one.
 * `start`'s theme fill is `#0B1F3A`; measured on the reported paste, `main`
 * (class `ref`) and `Deploy` (class `auto`) both painted that navy, differing
 * only by a stroke nobody can see against it — and the matching `color` put
 * their labels at 1.87:1 and 3.29:1 where the theme's own white was 16.52:1.
 */
const GIT = `flowchart LR
  Main([main]) --> Feature[feature branch]
  Feature --> Commit@{ shape: doc, label: "Commit" }
  Commit --> PR[[Open PR]]
  PR --> Review[/Code review\\]
  Review -->|changes| Revise[Revise]
  Revise --> Commit
  Review -->|approve| CI{CI pass?}
  CI -->|fail| Fix[Fix]
  Fix --> Commit
  CI -->|pass| Merge[Merge to main]
  Merge --> Deploy([Deploy])

  class Main,Feature ref
  class Commit,PR artifact
  class Review,Revise,Fix human
  class CI,Merge,Deploy auto`;

test('two classes on the same dark kind do not paint the same shape', () => {
  const doc = parse(GIT).doc;
  const by = Object.fromEntries(shapes(doc).map((n) => [n.text, n]));
  const main = by.main, deploy = by.Deploy;
  assert.equal(main.kind, 'start');
  assert.equal(deploy.kind, 'start');
  const fillOf = (n) => n.style?.fill ?? THEME.node[n.kind]?.fill;
  assert.notEqual(fillOf(main), fillOf(deploy),
    'two different classes on the same kind must not render identically');
});

test('every classed node clears WCAG AA against the fill it lands on', () => {
  const doc = parse(GIT).doc;
  for (const n of shapes(doc)) {
    const fill = n.style?.fill ?? THEME.node[n.kind]?.fill;
    if (!fill || fill === 'none') continue;
    const ink = n.style?.color ?? THEME.node[n.kind]?.color;
    if (!ink) continue;
    const cr = contrastRatio(ink, fill);
    assert.ok(cr >= 4.5,
      `"${n.text}" (${n.kind}): ${ink} on ${fill} is ${cr.toFixed(2)}:1, under AA`);
  }
});
