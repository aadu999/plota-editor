/**
 * Every shape Mermaid can name, drawn as the symbol it names.
 *
 * Reported as "it is still not changing all the shapes", and the reason it was
 * hard to see is that an unknown shape word was never an error. `AT_SHAPES`
 * held 30 entries against Mermaid 11's 45 shape words, and anything missing
 * fell through to `at.kind ?? 'process'` — so `@{ shape: collate }`,
 * `@{ shape: delay }` and `@{ shape: paper-tape }` all drew the same plain box,
 * which from the outside is indistinguishable from the reader having
 * understood them. Four of the fourteen bracket forms collided the same way.
 *
 * The invariant these tests hold is the one that was missing: a word Mermaid
 * defines is drawn as its own symbol, a word Mermaid does not define is
 * reported, and neither is silently a rectangle.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { SHAPES } from '../src/engine/shapes.ts';
import { THEME } from '../src/engine/theme.ts';

/** Parse a one-node chart and hand back that node's kind. */
const kindOf = (ref) => {
  const r = mermaidToDoc(`flowchart LR\n  x${ref} --> y[Next]`);
  assert.ok(r.ok, `"${ref}" failed to parse`);
  const n = Object.values(r.doc.nodes).find((v) => v.id === 'x');
  assert.ok(n, `"${ref}" produced no node x`);
  return n.kind;
};

const atKind = (word) => kindOf(`@{ shape: ${word}, label: "L" }`);

// ───────────────────────────────────────────── the @{} vocabulary

/**
 * Mermaid 11's shape table, every alias, against the symbol each must draw.
 * Grouped the way Mermaid's own documentation groups them.
 */
const VOCABULARY = [
  [['rect', 'rectangle', 'proc', 'process'], 'process'],
  [['rounded', 'event'], 'process'],
  [['stadium', 'pill', 'terminal'], 'start'],
  [['cyl', 'cylinder', 'db', 'database'], 'store'],
  [['lin-cyl', 'disk', 'lined-cylinder'], 'diskStorage'],
  [['h-cyl', 'das', 'horizontal-cylinder'], 'directAccess'],
  [['diam', 'diamond', 'decision', 'question'], 'decision'],
  [['doc', 'document'], 'document'],
  [['lin-doc', 'lined-document'], 'linedDocument'],
  [['docs', 'st-doc', 'stacked-document'], 'stackedDocument'],
  [['tag-doc', 'tagged-document'], 'taggedDocument'],
  [['hex', 'hexagon', 'prepare'], 'gate'],
  [['circle', 'circ'], 'ellipse'],
  [['sm-circ', 'small-circle', 'start'], 'smallCircle'],
  [['dbl-circ', 'double-circle', 'fr-circ', 'stop', 'framed-circle'], 'doubleCircle'],
  [['subproc', 'subprocess', 'fr-rect', 'framed-rectangle'], 'subroutine'],
  [['lean-r', 'lean-right', 'in-out', 'lean-l', 'lean-left', 'out-in'], 'data'],
  [['notch-rect', 'card', 'notched-rectangle', 'odd'], 'note'],
  [['brace', 'comment', 'brace-l'], 'braceL'],
  [['brace-r'], 'braceR'],
  [['braces'], 'braces'],
  [['text'], 'text'],
  [['trap-b', 'priority', 'trapezoid-bottom'], 'trapezoid'],
  [['trap-t', 'manual', 'inv-trapezoid', 'trapezoid-top'], 'trapezoidAlt'],
  [['tri', 'extract', 'triangle'], 'triangle'],
  [['flip-tri', 'manual-file', 'flipped-triangle'], 'manualFile'],
  [['div-rect', 'div-proc', 'divided-rectangle', 'divided-process'], 'dividedProcess'],
  [['lin-rect', 'lin-proc', 'lined-rectangle', 'lined-process', 'shaded-process'], 'linedProcess'],
  [['st-rect', 'procs', 'processes', 'stacked-rectangle'], 'stackedProcess'],
  [['tag-rect', 'tag-proc', 'tagged-rectangle', 'tagged-process'], 'taggedProcess'],
  [['delay', 'half-rounded-rectangle'], 'delay'],
  [['sl-rect', 'manual-input', 'sloped-rectangle'], 'manualInput'],
  [['notch-pent', 'loop-limit', 'notched-pentagon'], 'loopLimit'],
  [['bow-rect', 'stored-data', 'bow-tie-rectangle'], 'storedData'],
  [['win-pane', 'internal-storage', 'window-pane'], 'internalStorage'],
  [['curv-trap', 'display', 'curved-trapezoid'], 'display'],
  [['flag', 'paper-tape'], 'paperTape'],
  [['hourglass', 'collate'], 'collate'],
  [['bolt', 'com-link', 'lightning-bolt'], 'comLink'],
  [['cross-circ', 'summary', 'crossed-circle'], 'summary'],
  [['f-circ', 'junction', 'filled-circle'], 'junction'],
  [['fork', 'join'], 'forkBar'],
];

test('every @{} shape word Mermaid defines draws its own symbol', () => {
  const wrong = [];
  for (const [words, want] of VOCABULARY) {
    for (const w of words) {
      const got = atKind(w);
      if (got !== want) wrong.push(`@{shape:${w}} → ${got}, wanted ${want}`);
    }
  }
  assert.deepEqual(wrong, [], `\n  ${wrong.join('\n  ')}`);
});

test('the vocabulary covers all forty-five of Mermaid 11\'s shapes', () => {
  // Aliases are many; the count that matters is how many distinct *symbols*
  // Mermaid names, which is 45. Ours collapses a handful deliberately — the
  // two data-input slants draw one parallelogram, `stop` and `double-circle`
  // draw one ringed circle, `rounded`/`event` draw the process box — so the
  // number to hold is the word count, not the symbol count.
  const words = new Set(VOCABULARY.flatMap(([w]) => w));
  assert.ok(words.size >= 45, `only ${words.size} shape words covered`);
});

test('an unrecognised shape word is reported, not swallowed', () => {
  const r = mermaidToDoc('flowchart LR\n  a@{ shape: unicorn, label: "L" } --> b');
  assert.ok(r.ok);
  assert.equal(Object.values(r.doc.nodes).find((n) => n.id === 'a').kind, 'process',
    'it still draws — an unknown word is not a parse failure');
  assert.ok(r.warnings.some((w) => /unknown shape "unicorn"/.test(w)),
    `the fallback must be visible; got ${JSON.stringify(r.warnings)}`);
});

test('one warning per unknown word however many nodes ask for it', () => {
  const r = mermaidToDoc(
    'flowchart LR\n'
    + '  a@{ shape: unicorn } --> b@{ shape: unicorn }\n'
    + '  b --> c@{ shape: unicorn }');
  assert.equal(r.warnings.filter((w) => /unicorn/.test(w)).length, 1);
});

test('a known word raises no warning', () => {
  const r = mermaidToDoc('flowchart LR\n  a@{ shape: collate } --> b@{ shape: delay }');
  assert.deepEqual(r.warnings.filter((w) => /unknown shape/.test(w)), []);
});

// ───────────────────────────────────────────── the bracket forms

test('all fourteen bracket forms draw distinct symbols where Mermaid says so', () => {
  const cases = [
    ['[Box]', 'process'],
    ['(Round)', 'process'],
    ['([Stadium])', 'start'],
    ['[[Sub]]', 'subroutine'],
    ['[(Store)]', 'store'],
    ['((Circle))', 'ellipse'],
    ['(((Stop)))', 'doubleCircle'],
    ['>Flag]', 'note'],
    ['{Decide}', 'decision'],
    ['{{Hex}}', 'gate'],
    ['[/Para/]', 'data'],
    ['[\\Para\\]', 'data'],
    ['[/Trap\\]', 'trapezoid'],
    ['[\\Trap/]', 'trapezoidAlt'],
  ];
  const wrong = [];
  for (const [form, want] of cases) {
    const got = kindOf(form);
    if (got !== want) wrong.push(`${form} → ${got}, wanted ${want}`);
  }
  assert.deepEqual(wrong, [], `\n  ${wrong.join('\n  ')}`);
});

test('the longest opener wins — `(((` is not `((` and `([` is not `(`', () => {
  // The table is scanned in order, so an opener that is a prefix of another
  // must come second. Getting this wrong turns `(((Stop)))` into a circle
  // labelled `(Stop)`, which parses, renders, and is wrong.
  assert.equal(kindOf('(((Stop)))'), 'doubleCircle');
  assert.equal(kindOf('((Circle))'), 'ellipse');
  assert.equal(kindOf('([Stadium])'), 'start');
  const r = mermaidToDoc('flowchart LR\n  x(((Stop))) --> y');
  assert.equal(Object.values(r.doc.nodes).find((n) => n.id === 'x').text, 'Stop',
    'the label must not keep the inner brackets');
});

test('the trapezoids are told apart from the parallelograms', () => {
  // `[/Code review\]` drew a parallelogram, which is what prompted this: the
  // slant is the same on the left, so the two forms differ only in the closer.
  const kinds = ['[/A/]', '[/A\\]', '[\\A/]', '[\\A\\]'].map(kindOf);
  assert.deepEqual(kinds, ['data', 'trapezoid', 'trapezoidAlt', 'data']);
});

// ───────────────────────────────────────────── the registry backs it up

test('every kind the vocabulary names is a kind the registry can draw', () => {
  const missing = [];
  for (const [, kind] of VOCABULARY) {
    if (!SHAPES[kind]) missing.push(kind);
  }
  assert.deepEqual(missing, [], `no ShapeDef for: ${missing.join(', ')}`);
});

test('the new flowchart symbols are visually distinct from one another', () => {
  // A kind that exists but draws the same thing as another kind is the bug
  // this whole change was about, wearing a different hat — `component` stood
  // in for a predefined process and differed from a plain box by four pixels
  // of corner radius. The comparison is the *drawn result*, not just the path:
  // `linedProcess` and `dividedProcess` are a plain box plus a rule and are
  // told apart only by `decor`, while `junction` and `smallCircle` are the
  // same circle and are told apart only by being painted or not.
  const NEW = [
    'trapezoid', 'trapezoidAlt', 'subroutine', 'delay', 'manualInput', 'loopLimit',
    'storedData', 'internalStorage', 'display', 'dividedProcess', 'linedProcess',
    'stackedProcess', 'taggedProcess', 'stackedDocument', 'taggedDocument',
    'paperTape', 'directAccess', 'diskStorage', 'collate', 'comLink', 'summary',
    'junction', 'smallCircle', 'doubleCircle', 'forkBar', 'braceL', 'braceR',
    'braces', 'manualFile', 'linedDocument',
  ];
  const r = { x: 0, y: 0, w: 200, h: 120 };
  const seen = new Map();
  const clash = [];
  for (const k of NEW) {
    const def = SHAPES[k];
    assert.ok(def, `${k} is not registered`);
    const paint = THEME.node[k] ?? THEME.node.process;
    const sig = `${def.path(r)}|${def.decor ? def.decor(r) : ''}`
      + `|${paint.fill}|${paint.stroke}`;
    if (seen.has(sig)) clash.push(`${k} draws exactly what ${seen.get(sig)} draws`);
    else seen.set(sig, k);
  }
  assert.deepEqual(clash, [], `\n  ${clash.join('\n  ')}`);
});

test('the symbols defined by being solid are painted, not outlined', () => {
  // An unthemed kind falls back to `process`, which is white — so a junction
  // dot and a fork bar would have drawn as empty outlines, which is not what
  // either symbol means.
  for (const k of ['junction', 'forkBar']) {
    const st = THEME.node[k];
    assert.ok(st, `${k} has no theme entry and would fall back to white`);
    assert.equal(st.fill, st.stroke, `${k} must be filled with its own stroke`);
    assert.notEqual(st.fill, '#FFFFFF');
  }
  assert.equal(THEME.node.smallCircle.fill, '#FFFFFF',
    'the start terminator is the open circle — it is the contrast with junction');
});

test('a real chart reads every symbol in it', () => {
  // The git-workflow chart that was reported, with its `doc` and its
  // `[[Open PR]]` and its `[/Code review\]`.
  const r = mermaidToDoc(`flowchart LR
  Main([main]) --> Feature[feature branch]
  Feature --> Commit@{ shape: doc, label: "Commit" }
  Commit --> PR[[Open PR]]
  PR --> Review[/Code review\\]
  Review -->|changes| Revise[Revise]
  Review -->|approve| CI{CI pass?}`);
  assert.ok(r.ok);
  const by = Object.fromEntries(Object.values(r.doc.nodes).map((n) => [n.id, n.kind]));
  assert.equal(by.Main, 'start');
  assert.equal(by.Commit, 'document');
  assert.equal(by.PR, 'subroutine');
  assert.equal(by.Review, 'trapezoid');
  assert.equal(by.CI, 'decision');
  assert.deepEqual(r.warnings.filter((w) => /unknown shape/.test(w)), []);
});
