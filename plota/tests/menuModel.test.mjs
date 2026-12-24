/**
 * The context-menu model.
 *
 * After the "too long, and it lost the colours" rebuild the menu has two hard
 * jobs, and this file holds it to both:
 *
 *   1. **it must be short** — `ROOT_ROW_BUDGET` caps the root rows for every
 *      one of the eleven target kinds, counted the way a person counts them;
 *   2. **it must not have lost anything** — `fixtures/legacyMenuActions.json`
 *      is a frozen capture of every `action:arg` the *previous* menu could
 *      reach, per target, and the new model must be a superset of it. Things
 *      may move; nothing may disappear.
 *
 * Plus the invariants from before: every activatable entry has a non-empty
 * accessible name, every action is declared, ids are unique per panel, and
 * the placement maths flips at the viewport edges.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  buildContextMenu, resolveMenuTarget, menuScope, walkEntries, focusableEntries,
  MENU_ACTION_IDS, isMenuAction, ROOT_ROW_BUDGET, rootRowCount, paintStrip,
} from '../src/ui/menuModel.ts';
import { placeMenu, maxMenuHeight } from '../src/ui/menuPlacement.ts';
import { fillPalette, strokePalette, mixHex, FILL_TINT } from '../src/ui/palette.ts';

const LEGACY = JSON.parse(readFileSync(new URL('./fixtures/legacyMenuActions.json', import.meta.url), 'utf8'));

// ───────────────────────────────────────────────── fixture
const node = (id, kind, extra = {}) => ({ id, kind, x: 10, y: 10, w: 160, h: 80, ...extra });

const PALETTE = ['#0F4C81', '#0E7490', '#15803D', '#B45309', '#B91C1C', '#6D28D9', '#4B5C6E', '#0B1F3A', '#5EDCF5'];

const THEME = {
  id: 't', name: 'T', canvasBg: '#fff', gridColor: '#eee',
  node: { process: { fill: '#FFFFFF', stroke: '#0F4C81' } },
  edge: { default: {} },
  palette: PALETTE,
};

function doc(over = {}) {
  const nodes = {
    n1: node('n1', 'process', { text: 'Provision' }),
    n2: node('n2', 'decision', { x: 400 }),
    n3: node('n3', 'process', { x: 800 }),
    g1: node('g1', 'group', { x: 0, y: 0, w: 900, h: 400 }),
    img: node('img', 'image', { image: { src: 'data:,x', fit: 'contain' } }),
    ent: node('ent', 'erdEntity', { text: 'Device' }),
    tbl: node('tbl', 'table'),
  };
  const edges = {
    e1: { id: 'e1', from: { node: 'n1', port: 'e' }, to: { node: 'n2', port: 'w' }, routing: 'orthogonal', label: 'ok' },
    e2: { id: 'e2', from: { node: 'n2', port: 'e' }, to: { node: 'n3', port: 'w' }, routing: 'curved' },
  };
  return {
    id: 'd', version: 1, title: 'Fixture', width: 1400, height: 900,
    nodes, edges, order: Object.keys(nodes),
    layers: [{ id: 'base', name: 'Base', visible: true, locked: false }, { id: 'notes', name: 'Notes', visible: true, locked: false }],
    theme: THEME, meta: { namedStyles: [{ key: 'named.brand', name: 'Brand box', target: 'node' }] },
    ...over,
  };
}

const COMMANDS = [
  { id: 'ai.outline', title: 'AI: outline the diagram', group: 'AI', enabled: true },
  { id: 'ai.critique', title: 'AI: critique', group: 'AI', enabled: false },
  { id: 'erd.fit', title: 'ERD: fit entity to its attributes', group: 'ERD', enabled: true },
  { id: 'erd.attribute.add', title: 'ERD: add attribute', group: 'ERD', enabled: true },
  { id: 'table.row.add', title: 'Table: add row', group: 'Table', enabled: true },
  { id: 'table.col.add', title: 'Table: add column', group: 'Table', enabled: true },
];

function ctx(over = {}) {
  return {
    source: 'canvas',
    doc: doc(),
    sel: { nodes: [], edges: [] },
    mod: 'Ctrl',
    hasClipboard: true,
    hasStyleClip: true,
    styleClipFrom: 'Provision',
    canUndo: true,
    canRedo: false,
    showGrid: true,
    snap: true,
    darkCanvas: false,
    commands: COMMANDS,
    ...over,
  };
}

// ───────────────────────────────────────────────── helpers
const allEntries = (m) => { const out = []; walkEntries(m.sections, (e) => out.push(e)); return out; };
const ids = (m) => allEntries(m).map((e) => e.id);
const labels = (m) => allEntries(m).filter((e) => e.kind !== 'separator').map((e) => e.label);
const sectionIds = (m) => m.sections.map((s) => s.id);
const findItem = (m, id) => allEntries(m).find((e) => e.id === id);
const rootIds = (m) => m.sections.flatMap((s) => focusableEntries(s.entries)).map((e) => e.id);

/** Every `action:arg` the model can reach, at any depth. */
function reachableActions(m) {
  const out = new Set();
  walkEntries(m.sections, (e) => {
    if (e.kind === 'item') out.add(e.action + (e.arg ? ':' + e.arg : ''));
    if (e.kind === 'swatches') e.swatches.forEach((s) => out.add(s.action));
    if (e.kind === 'chips') e.chips.forEach((c) => out.add(c.action + (c.arg ? ':' + c.arg : '')));
  });
  return out;
}

/** How deep the deepest submenu goes. Root entries are depth 0. */
function maxDepth(entries, depth = 0) {
  let deepest = depth;
  for (const e of entries) {
    if (e.kind === 'submenu') deepest = Math.max(deepest, maxDepth(e.entries, depth + 1));
  }
  return deepest;
}

const TARGETS = [
  ['canvas', ctx()],
  ['node', ctx({ source: 'node', focusId: 'n1', sel: { nodes: ['n1'], edges: [] } })],
  ['nodes', ctx({ source: 'node', focusId: 'n1', sel: { nodes: ['n1', 'n2', 'n3'], edges: [] } })],
  ['edge', ctx({ source: 'edge', focusId: 'e1', sel: { nodes: [], edges: ['e1'] } })],
  ['edges', ctx({ source: 'edge', focusId: 'e1', sel: { nodes: [], edges: ['e1', 'e2'] } })],
  ['container', ctx({ source: 'node', focusId: 'g1', sel: { nodes: ['g1'], edges: [] } })],
  ['image', ctx({ source: 'node', focusId: 'img', sel: { nodes: ['img'], edges: [] } })],
  ['erd', ctx({ source: 'node', focusId: 'ent', sel: { nodes: ['ent'], edges: [] } })],
  ['table', ctx({ source: 'node', focusId: 'tbl', sel: { nodes: ['tbl'], edges: [] } })],
  ['mixed', ctx({ source: 'node', focusId: 'n1', sel: { nodes: ['n1', 'n2'], edges: ['e1'] } })],
  ['page', ctx({ source: 'page', page: { id: 'p1', name: 'Overview', index: 0, count: 3 }, pages: [{ id: 'p1', name: 'Overview' }, { id: 'p2', name: 'Detail' }, { id: 'p3', name: 'Appendix' }] })],
];

/** The same targets with a full recents row, which adds one strip row. */
const RECENT = TARGETS.map(([n, c]) => [n, { ...c, recentColours: ['#123456', '#ABCDEF', '#FF8800'] }]);

// ───────────────────────────────────────────────── target resolution
test('resolves one target kind per click situation', () => {
  const got = TARGETS.map(([, c]) => resolveMenuTarget(c));
  assert.deepEqual(got, [
    'canvas', 'node', 'nodes', 'edge', 'edges', 'container', 'image', 'erd', 'table', 'mixed', 'page',
  ]);
});

test('the scope falls back to the clicked object when it is outside the selection', () => {
  const c = ctx({ source: 'node', focusId: 'n3', sel: { nodes: ['n1', 'n2'], edges: [] } });
  assert.deepEqual(menuScope(c), { nodes: ['n3'], edges: [] });
  const inside = ctx({ source: 'node', focusId: 'n1', sel: { nodes: ['n1', 'n2'], edges: [] } });
  assert.deepEqual(menuScope(inside), { nodes: ['n1', 'n2'], edges: [] });
  const edge = ctx({ source: 'edge', focusId: 'e2', sel: { nodes: [], edges: ['e1'] } });
  assert.deepEqual(menuScope(edge), { nodes: [], edges: ['e2'] });
});

// ───────────────────────────────────────────────── the row budget
test('every root menu is inside its row budget', () => {
  const report = [];
  for (const [name, c] of TARGETS) {
    const m = buildContextMenu(c);
    const n = rootRowCount(m);
    const budget = ROOT_ROW_BUDGET[m.target];
    report.push(`${name}: ${n.verbs} verbs / ${n.total} rows (budget ${budget.verbs}/${budget.total})`);
    assert.ok(budget, `${name}: no budget for ${m.target}`);
    assert.ok(n.verbs <= budget.verbs, `${name}: ${n.verbs} verb rows exceeds ${budget.verbs}`);
    assert.ok(n.total <= budget.total, `${name}: ${n.total} rows exceeds ${budget.total}`);
  }
  assert.equal(report.length, 11);
});

test('a recently-used row still leaves every menu inside budget', () => {
  for (const [name, c] of RECENT) {
    const m = buildContextMenu(c);
    const n = rootRowCount(m);
    const budget = ROOT_ROW_BUDGET[m.target];
    assert.ok(n.total <= budget.total, `${name}: ${n.total} rows with recents exceeds ${budget.total}`);
  }
});

// The absolute ceiling, independent of the per-target table: no menu may grow
// into a list nobody reads. Twelve rather than eleven because the picture
// target promotes "Replace icon…" to its root — see ROOT_ROW_BUDGET.image.
const MAX_ROOT_VERBS = 12;

test('the root menu is between five and twelve verb rows for every target', () => {
  for (const [name, c] of TARGETS) {
    const n = rootRowCount(buildContextMenu(c));
    assert.ok(n.verbs >= 5 && n.verbs <= MAX_ROOT_VERBS,
      `${name}: ${n.verbs} verb rows is outside 5..${MAX_ROOT_VERBS}`);
  }
});

test('the per-target budgets never exceed that ceiling either', () => {
  for (const [target, b] of Object.entries(ROOT_ROW_BUDGET)) {
    assert.ok(b.verbs <= MAX_ROOT_VERBS, `${target}: budget of ${b.verbs} verbs is over the ceiling`);
  }
});

test('nothing is more than two submenus deep', () => {
  for (const [name, c] of TARGETS) {
    const m = buildContextMenu(c);
    const d = maxDepth(m.sections.flatMap((s) => s.entries));
    assert.ok(d <= 2, `${name}: submenu depth ${d}`);
  }
});

// ───────────────────────────────────────────────── nothing was dropped
test('every action the old menu could reach is still reachable', () => {
  for (const [name, c] of TARGETS) {
    const now = reachableActions(buildContextMenu(c));
    const before = LEGACY[name];
    assert.ok(Array.isArray(before) && before.length > 0, `${name}: no legacy capture`);
    const missing = before.filter((a) => !now.has(a));
    assert.deepEqual(missing, [], `${name}: no longer reachable — ${missing.join(', ')}`);
  }
});

test('the colour actions moved to the root, not out of the menu', () => {
  const m = buildContextMenu(TARGETS[1][1]);
  const strip = m.sections[0];
  assert.equal(strip.id, 'paint');
  assert.deepEqual(strip.entries.map((e) => e.id), ['fill-swatches', 'stroke-swatches', 'line-chips']);
  // and they are genuinely at the top level, not inside a submenu
  assert.ok(rootIds(m).includes('fill-swatches'));
  assert.ok(rootIds(m).includes('stroke-swatches'));
});

// ───────────────────────────────────────────────── the paint strip
test('the swatches are generated from the document theme palette', () => {
  const m = buildContextMenu(TARGETS[1][1]);
  const fills = findItem(m, 'fill-swatches');
  const strokes = findItem(m, 'stroke-swatches');
  // strokes are the palette verbatim, then "no border" and "custom…"
  const plain = strokes.swatches.filter((s) => !s.none && !s.custom).map((s) => s.value);
  assert.deepEqual(plain, strokePalette(THEME).map((s) => s.value));
  assert.deepEqual(plain.slice(0, 3), ['#0F4C81', '#0E7490', '#15803D']);
  // fills are white plus the same palette mixed towards paper
  const paint = fills.swatches.filter((s) => !s.none && !s.custom).map((s) => s.value);
  assert.deepEqual(paint, fillPalette(THEME).map((s) => s.value));
  assert.equal(paint[0], '#FFFFFF');
  assert.equal(paint[1], mixHex('#0F4C81', '#FFFFFF', FILL_TINT));
});

test('a different theme palette produces a different strip', () => {
  const hot = doc();
  hot.theme = { ...THEME, palette: ['#FF0000', '#00FF00'] };
  const m = buildContextMenu(ctx({ source: 'node', focusId: 'n1', sel: { nodes: ['n1'], edges: [] }, doc: hot }));
  const strokes = findItem(m, 'stroke-swatches').swatches.filter((s) => !s.none && !s.custom);
  assert.deepEqual(strokes.map((s) => s.value), ['#FF0000', '#00FF00']);
  assert.equal(strokes[0].name, 'Red border colour (#FF0000)');
});

test('every strip row carries a transparent chip and a custom-colour chip', () => {
  const m = buildContextMenu(TARGETS[1][1]);
  const fills = findItem(m, 'fill-swatches').swatches;
  const none = fills.find((s) => s.none);
  const custom = fills.find((s) => s.custom);
  assert.equal(none.action, 'transparentFill');
  assert.equal(none.name, 'No fill — transparent');
  assert.equal(custom.action, 'fill');
  assert.equal(custom.name, 'Custom fill colour…');
  assert.match(custom.value, /^#[0-9A-F]{6}$/);
  const strokes = findItem(m, 'stroke-swatches').swatches;
  assert.equal(strokes.find((s) => s.none).action, 'noBorder');
  assert.equal(strokes.find((s) => s.custom).name, 'Custom border colour…');
});

test('the swatch matching the current style is the only active one', () => {
  const d = doc();
  const tint = mixHex('#0E7490', '#FFFFFF', FILL_TINT);
  d.nodes.n1.style = { fill: tint, stroke: '#0F4C81' };
  const m = buildContextMenu(ctx({ source: 'node', focusId: 'n1', sel: { nodes: ['n1'], edges: [] }, doc: d }));
  const active = findItem(m, 'fill-swatches').swatches.filter((s) => s.active);
  assert.equal(active.length, 1);
  assert.equal(active[0].value, tint);
  const strokeActive = findItem(m, 'stroke-swatches').swatches.filter((s) => s.active);
  assert.equal(strokeActive.length, 1);
  assert.equal(strokeActive[0].name, 'Deep blue border colour (#0F4C81)');
});

test('the line chips cover style and width in one wrapped row', () => {
  const m = buildContextMenu(TARGETS[1][1]);
  const chips = findItem(m, 'line-chips');
  assert.equal(chips.wrap, true);
  assert.deepEqual(chips.chips.map((c) => c.id), ['line-solid', 'line-dashed', 'line-dotted', 'w-thin', 'w-regular', 'w-bold']);
  assert.equal(chips.chips.find((c) => c.id === 'line-solid').active, true);
  assert.equal(chips.chips.find((c) => c.id === 'w-regular').active, true);
  assert.equal(chips.chips.find((c) => c.id === 'w-bold').name, 'Bold border, 3px');
});

test('the recently-used row appears only when there are recents, and paints the right property', () => {
  const bare = buildContextMenu(TARGETS[1][1]);
  assert.equal(findItem(bare, 'recent-swatches'), undefined);

  const withRecents = buildContextMenu({ ...TARGETS[1][1], recentColours: ['#123456', '#abcdef'] });
  const row = findItem(withRecents, 'recent-swatches');
  assert.deepEqual(row.swatches.map((s) => s.value), ['#123456', '#ABCDEF']);
  assert.ok(row.swatches.every((s) => s.action === 'fill'));
  assert.match(row.swatches[0].name, /recently used$/);

  const onEdge = buildContextMenu({ ...TARGETS[3][1], recentColours: ['#123456'] });
  assert.equal(findItem(onEdge, 'recent-swatches').swatches[0].action, 'stroke');
});

test('an edge strip has no fill row and calls the stroke row a line colour', () => {
  const m = buildContextMenu(TARGETS[3][1]);
  assert.equal(findItem(m, 'fill-swatches'), undefined);
  assert.equal(findItem(m, 'stroke-swatches').label, 'Line colour');
  assert.equal(findItem(m, 'line-chips').label, 'Line style and width');
  // a connector has no border to remove, so there is no "none" chip
  assert.equal(findItem(m, 'stroke-swatches').swatches.some((s) => s.none), false);
});

test('paintStrip is pure and callable on its own — the Inspector uses it too', () => {
  const c = TARGETS[1][1];
  const a = paintStrip(c, [c.doc.nodes.n1], []);
  const b = paintStrip(c, [c.doc.nodes.n1], []);
  assert.deepEqual(a, b);
  assert.equal(a.id, 'paint');
});

// ───────────────────────────────────────────────── the hard invariants
test('every activatable entry carries a non-empty accessible name', () => {
  for (const [name, c] of RECENT) {
    const model = buildContextMenu(c);
    walkEntries(model.sections, (e) => {
      if (e.kind === 'separator') return;
      if (e.kind === 'swatches' || e.kind === 'chips') {
        assert.ok(e.label.trim().length > 0, `${name}: ${e.id} has no group label`);
        const kids = e.kind === 'swatches' ? e.swatches : e.chips;
        assert.ok(kids.length > 0, `${name}: ${e.id} is empty`);
        for (const k of kids) {
          const accessible = e.kind === 'swatches' ? k.name : (k.name ?? k.label);
          assert.ok(accessible && accessible.trim().length > 0, `${name}: ${e.id}/${k.id} is unlabelled`);
        }
        return;
      }
      assert.ok(typeof e.label === 'string' && e.label.trim().length > 0, `${name}: ${e.id} is unlabelled`);
    });
    assert.ok(model.title.trim().length > 0, `${name}: the menu has no title`);
  }
});

test('every action the model emits is a declared action id', () => {
  for (const [name, c] of RECENT) {
    walkEntries(buildContextMenu(c).sections, (e) => {
      if (e.kind === 'item') assert.ok(isMenuAction(e.action), `${name}: unknown action ${e.action}`);
      if (e.kind === 'swatches') e.swatches.forEach((s) => assert.ok(isMenuAction(s.action), `${name}: ${s.action}`));
      if (e.kind === 'chips') e.chips.forEach((s) => assert.ok(isMenuAction(s.action), `${name}: ${s.action}`));
    });
  }
  assert.equal(new Set(MENU_ACTION_IDS).size, MENU_ACTION_IDS.length, 'duplicate action id');
});

test('entry ids are unique inside any one panel', () => {
  for (const [name, c] of RECENT) {
    const model = buildContextMenu(c);
    const check = (list, where) => {
      const seen = new Set();
      for (const e of list) {
        assert.ok(!seen.has(e.id), `${name}: duplicate id ${e.id} in ${where}`);
        seen.add(e.id);
        if (e.kind === 'submenu') check(e.entries, e.id);
      }
    };
    check(model.sections.flatMap((s) => s.entries), 'root');
  }
});

test('swatch and chip ids are unique inside their own row', () => {
  for (const [name, c] of RECENT) {
    walkEntries(buildContextMenu(c).sections, (e) => {
      if (e.kind !== 'swatches' && e.kind !== 'chips') return;
      const kids = e.kind === 'swatches' ? e.swatches : e.chips;
      const seen = new Set();
      for (const k of kids) {
        assert.ok(!seen.has(k.id), `${name}: duplicate ${e.id}/${k.id}`);
        seen.add(k.id);
      }
    });
  }
});

// ───────────────────────────────────────────────── per-target content
test('the empty-canvas menu is nine rows of paste, insert, history and two submenus', () => {
  const m = buildContextMenu(ctx());
  assert.equal(m.target, 'canvas');
  assert.deepEqual(sectionIds(m), ['clipboard', 'insert', 'history', 'more']);
  assert.deepEqual(rootIds(m), [
    'paste', 'paste-in-place', 'add-shape', 'open-images', 'undo', 'redo', 'select-all', 'view', 'more',
  ]);
  assert.equal(findItem(m, 'grid').checked, true);
  assert.equal(findItem(m, 'redo').disabled, true);
  assert.equal(findItem(m, 'undo').disabled, false);
  // the AI submenu is filled from the command registry, disabled state and all
  assert.equal(findItem(m, 'ai-ai.critique').disabled, true);
  // the canvas has no selection, so no paint strip
  assert.equal(findItem(m, 'fill-swatches'), undefined);
});

test('a single node opens with the strip and ten verbs', () => {
  const m = buildContextMenu(ctx({ source: 'node', focusId: 'n1', sel: { nodes: ['n1'], edges: [] } }));
  assert.equal(m.target, 'node');
  assert.equal(m.title, 'Provision');
  assert.deepEqual(sectionIds(m), ['paint', 'verbs', 'order', 'submenus', 'danger']);
  assert.deepEqual(rootIds(m), [
    'fill-swatches', 'stroke-swatches', 'line-chips',
    'edit-text', 'duplicate', 'copy', 'paste',
    'to-front', 'to-back',
    'morph', 'arrange', 'more',
    'delete',
  ]);
  assert.equal(findItem(m, 'morph').label, 'Shape');
  assert.equal(findItem(m, 'cut').hint, 'Ctrl+X');
  assert.equal(findItem(m, 'paste-in-place').hint, 'Ctrl+⇧V');
  assert.equal(findItem(m, 'select-same').label, 'Select all Process shapes');
  // align lives in Arrange and still needs two shapes
  assert.equal(findItem(m, 'align-left').disabled, true);
});

test('multi-select enables align, distribute, match size and group', () => {
  const m = buildContextMenu(ctx({ source: 'node', focusId: 'n1', sel: { nodes: ['n1', 'n2', 'n3'], edges: [] } }));
  assert.equal(m.target, 'nodes');
  assert.equal(m.title, '3 shapes');
  assert.equal(findItem(m, 'align-left').disabled, false);
  assert.equal(findItem(m, 'dist-h').disabled, false);
  assert.equal(findItem(m, 'match-both').disabled, false);
  assert.equal(findItem(m, 'group').disabled, false);
  assert.equal(findItem(m, 'delete').label, 'Delete 3 shapes');
  assert.equal(findItem(m, 'edit-text').disabled, true);
});

test('two nodes still cannot be distributed', () => {
  const m = buildContextMenu(ctx({ source: 'node', focusId: 'n1', sel: { nodes: ['n1', 'n2'], edges: [] } }));
  assert.equal(findItem(m, 'align-left').disabled, false);
  assert.equal(findItem(m, 'dist-v').disabled, true);
});

test('Arrange is one flat submenu, not four nested ones', () => {
  const m = buildContextMenu(ctx({ source: 'node', focusId: 'n1', sel: { nodes: ['n1'], edges: [] } }));
  const arrange = findItem(m, 'arrange');
  assert.equal(arrange.kind, 'submenu');
  assert.equal(arrange.entries.filter((e) => e.kind === 'submenu').length, 0);
  ['forward', 'backward', 'align-left', 'dist-h', 'match-w', 'autosize', 'rot-90', 'group', 'ungroup']
    .forEach((id) => assert.ok(arrange.entries.some((e) => e.id === id), `Arrange lost ${id}`));
});

test('an edge gets routing, arrowheads and waypoints — and no shape morphing', () => {
  const m = buildContextMenu(ctx({ source: 'edge', focusId: 'e1', sel: { nodes: [], edges: ['e1'] }, at: { x: 5, y: 5 } }));
  assert.equal(m.target, 'edge');
  assert.equal(m.subtitle, 'Routing: orthogonal');
  assert.deepEqual(sectionIds(m), ['paint', 'verbs', 'order', 'submenus', 'danger']);
  assert.deepEqual(rootIds(m), [
    'stroke-swatches', 'line-chips',
    'edit-edge-label-top', 'duplicate', 'copy', 'paste',
    'to-front', 'to-back',
    'connector', 'more',
    'delete',
  ]);
  assert.ok(!ids(m).includes('morph'));
  assert.equal(findItem(m, 'route-orthogonal').checked, true);
  assert.equal(findItem(m, 'route-curved').checked, false);
  assert.equal(findItem(m, 'end-arrow').checked, true);
  assert.equal(findItem(m, 'start-none').checked, true);
  assert.ok(ids(m).includes('end-crowMany'));
  assert.equal(findItem(m, 'add-wp').disabled, false);
  assert.equal(findItem(m, 'clear-wp').disabled, true);
  assert.equal(findItem(m, 'delete').label, 'Delete connector');
});

test('a waypoint cannot be added without a document point', () => {
  const m = buildContextMenu(ctx({ source: 'edge', focusId: 'e1', sel: { nodes: [], edges: ['e1'] } }));
  assert.equal(findItem(m, 'add-wp').disabled, true);
});

test('a container keeps its own top-level submenu', () => {
  const m = buildContextMenu(ctx({ source: 'node', focusId: 'g1', sel: { nodes: ['g1'], edges: [] } }));
  assert.equal(m.target, 'container');
  assert.ok(rootIds(m).includes('container'));
  ['fit-contents', 'select-children', 'ungroup-container', 'delete-smart'].forEach((id) =>
    assert.ok(ids(m).includes(id), `missing ${id}`));
});

test('an image node keeps picture fit one hover away', () => {
  const m = buildContextMenu(ctx({ source: 'node', focusId: 'img', sel: { nodes: ['img'], edges: [] } }));
  assert.equal(m.target, 'image');
  assert.ok(rootIds(m).includes('image'));
  assert.equal(findItem(m, 'fit-contain').checked, true);
  assert.equal(findItem(m, 'fit-cover').checked, false);
  assert.ok(ids(m).includes('replace-image'));
});

test('an ERD entity surfaces the registered ERD commands one hover away', () => {
  const m = buildContextMenu(ctx({ source: 'node', focusId: 'ent', sel: { nodes: ['ent'], edges: [] } }));
  assert.equal(m.target, 'erd');
  const erd = findItem(m, 'erd');
  assert.ok(rootIds(m).includes('erd'));
  assert.deepEqual(erd.entries.map((e) => e.label), ['ERD: fit entity to its attributes', 'ERD: add attribute']);
  assert.deepEqual(erd.entries.map((e) => e.arg), ['erd.fit', 'erd.attribute.add']);
});

test('a table surfaces the registered table commands one hover away', () => {
  const m = buildContextMenu(ctx({ source: 'node', focusId: 'tbl', sel: { nodes: ['tbl'], edges: [] } }));
  assert.equal(m.target, 'table');
  assert.ok(rootIds(m).includes('table'));
  assert.deepEqual(findItem(m, 'table').entries.map((e) => e.arg), ['table.row.add', 'table.col.add']);
});

test('a mixed selection keeps both the shape and the connector tools', () => {
  const m = buildContextMenu(ctx({ source: 'node', focusId: 'n1', sel: { nodes: ['n1', 'n2'], edges: ['e1'] } }));
  assert.equal(m.target, 'mixed');
  assert.equal(m.title, '2 shapes · 1 connectors');
  assert.ok(rootIds(m).includes('arrange'));
  assert.ok(rootIds(m).includes('connector'));
  assert.ok(rootIds(m).includes('fill-swatches'));
  assert.equal(findItem(m, 'delete').label, 'Delete 3 objects');
});

test('the page-tab menu can rename, duplicate, jump and delete', () => {
  const m = buildContextMenu(TARGETS[10][1]);
  assert.equal(m.target, 'page');
  assert.equal(m.title, 'Overview');
  assert.equal(m.subtitle, 'Page 1 of 3');
  ['page-rename', 'page-duplicate', 'page-add', 'page-go-p2', 'page-delete'].forEach((id) =>
    assert.ok(ids(m).includes(id), `missing ${id}`));
  assert.equal(findItem(m, 'page-go-p1').checked, true);
  assert.equal(findItem(m, 'page-delete').disabled, false);
});

test('the last page cannot be deleted', () => {
  const m = buildContextMenu(ctx({ source: 'page', page: { id: 'p1', name: 'Only', index: 0, count: 1 }, pages: [{ id: 'p1', name: 'Only' }] }));
  assert.equal(findItem(m, 'page-delete').disabled, true);
  assert.ok(!ids(m).includes('page-go-p1'), 'no jump list for a single page');
});

test('clipboard and style-clipboard state drive enablement', () => {
  const cold = ctx({ source: 'node', focusId: 'n1', sel: { nodes: ['n1'], edges: [] }, hasClipboard: false, hasStyleClip: false });
  const m = buildContextMenu(cold);
  // "Paste here" also reads the system clipboard, so it is never greyed out
  assert.equal(findItem(m, 'paste').disabled, false);
  assert.equal(findItem(m, 'paste-in-place').disabled, true);
  assert.equal(findItem(m, 'paste-style').disabled, true);
  assert.equal(findItem(m, 'clear-style-clip').disabled, true);
  assert.equal(findItem(m, 'copy').disabled, undefined);
});

test('named styles from the document appear under More ▸ Named styles', () => {
  const m = buildContextMenu(ctx({ source: 'node', focusId: 'n1', sel: { nodes: ['n1'], edges: [] } }));
  const entry = findItem(m, 'named-named.brand');
  assert.equal(entry.label, 'Brand box');
  assert.equal(entry.action, 'applyNamedStyle');
  assert.equal(entry.arg, 'named.brand');
  assert.ok(findItem(m, 'more').entries.some((e) => e.id === 'named-styles'));
});

test('the layer submenu lists the document layers', () => {
  const m = buildContextMenu(ctx({ source: 'node', focusId: 'n1', sel: { nodes: ['n1'], edges: [] } }));
  const layer = findItem(m, 'layer');
  assert.deepEqual(layer.entries.map((e) => e.label), ['Base', 'Notes']);
});

test('macOS hints drop the plus', () => {
  const m = buildContextMenu(ctx({ source: 'node', focusId: 'n1', sel: { nodes: ['n1'], edges: [] }, mod: '⌘' }));
  assert.equal(findItem(m, 'copy').hint, '⌘C');
  assert.equal(findItem(m, 'to-front').hint, '⌘]');
});

test('focusableEntries skips separators and group headings', () => {
  const m = buildContextMenu(ctx());
  const flat = m.sections.flatMap((s) => s.entries);
  const focusable = focusableEntries(flat);
  assert.ok(focusable.length > 0);
  assert.ok(focusable.every((e) => e.kind !== 'separator' && e.kind !== 'label'));
});

test('labels never come back blank across every target', () => {
  for (const [, c] of RECENT) {
    for (const l of labels(buildContextMenu(c))) {
      assert.ok(typeof l === 'string' && l.trim().length > 0);
    }
  }
});

// ───────────────────────────────────────────────── placement maths
test('a root menu hangs down-and-right when there is room', () => {
  const p = placeMenu({ x: 100, y: 120, w: 240, h: 400, vw: 1600, vh: 900 });
  assert.deepEqual(p, { x: 100, y: 120, flippedX: false, flippedY: false });
});

test('a root menu flips left at the right edge and up at the bottom edge', () => {
  const right = placeMenu({ x: 1500, y: 100, w: 240, h: 300, vw: 1600, vh: 900 });
  assert.equal(right.flippedX, true);
  assert.equal(right.x, 1260);
  const bottom = placeMenu({ x: 100, y: 850, w: 240, h: 300, vw: 1600, vh: 900 });
  assert.equal(bottom.flippedY, true);
  assert.equal(bottom.y, 550);
  const corner = placeMenu({ x: 1580, y: 880, w: 240, h: 300, vw: 1600, vh: 900 });
  assert.ok(corner.flippedX && corner.flippedY);
  assert.ok(corner.x + 240 <= 1600 - 8);
  assert.ok(corner.y + 300 <= 900 - 8);
});

test('a menu taller than the viewport is clamped inside the margin, not flipped off-screen', () => {
  const p = placeMenu({ x: 40, y: 700, w: 240, h: 1200, vw: 1600, vh: 900 });
  assert.equal(p.y, 8);
  assert.equal(p.flippedY, false);
  const q = placeMenu({ x: 1500, y: 40, w: 2000, h: 200, vw: 1600, vh: 900 });
  assert.equal(q.x, 8);
});

test('a submenu opens off the parent edge and flips to the other side', () => {
  const right = placeMenu({ x: 100, y: 200, anchorW: 240, w: 210, h: 300, vw: 1600, vh: 900, kind: 'sub' });
  assert.deepEqual(right, { x: 337, y: 200, flippedX: false, flippedY: false });
  const flip = placeMenu({ x: 1300, y: 200, anchorW: 240, w: 210, h: 300, vw: 1600, vh: 900, kind: 'sub' });
  assert.equal(flip.flippedX, true);
  assert.equal(flip.x, 1093);
});

test('a submenu slides up rather than flipping above its row', () => {
  const p = placeMenu({ x: 100, y: 800, anchorW: 240, w: 210, h: 300, vw: 1600, vh: 900, kind: 'sub' });
  assert.equal(p.y, 592);
  assert.equal(p.flippedY, true);
});

test('maxMenuHeight leaves the margins clear', () => {
  assert.equal(maxMenuHeight(900), 884);
  assert.equal(maxMenuHeight(100), 160);
});
