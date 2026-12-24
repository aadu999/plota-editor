import assert from 'node:assert/strict';
import test from 'node:test';
import {
  coreShapeAssets, stencilAssets, imageAssets, namedStyleAssets,
  searchAssets, mergeRecent, readRecents, noteRecent, clearRecents,
  KIND_ORDER, KIND_LABEL,
} from '../src/ui/assetLibrary.ts';

const doc = {
  meta: {
    assets: { a1: { src: 'data:,x', name: 'Rack photo', w: 400, h: 200 } },
    namedStyles: [
      { key: 'named.brand', name: 'Brand box', target: 'node' },
      { key: 'named.thin', name: 'Thin link', target: 'edge' },
    ],
  },
};

test('the core shape and stencil libraries both produce named, grouped assets', () => {
  const shapes = coreShapeAssets();
  const stencils = stencilAssets();
  assert.ok(shapes.length >= 20, `only ${shapes.length} core shapes`);
  assert.ok(stencils.length >= 30, `only ${stencils.length} stencils`);
  for (const a of [...shapes, ...stencils]) {
    assert.ok(a.label.trim().length > 0, `${a.id} has no label`);
    assert.ok(a.group.trim().length > 0, `${a.id} has no group`);
    assert.ok(a.id.startsWith(a.kind + ':'));
  }
  assert.ok(shapes.some((s) => s.ref === 'decision'));
  assert.ok(stencils.some((s) => s.ref === 'bpmnTask'));
  // the two libraries never claim the same id
  const ids = new Set([...shapes, ...stencils].map((a) => a.id));
  assert.equal(ids.size, shapes.length + stencils.length);
});

test('document images and named styles become assets', () => {
  const imgs = imageAssets(doc);
  assert.deepEqual(imgs.map((a) => a.label), ['Rack photo']);
  assert.equal(imgs[0].preview, 'data:,x');
  const styles = namedStyleAssets(doc);
  assert.deepEqual(styles.map((a) => a.label), ['Brand box', 'Thin link']);
  assert.deepEqual(styles.map((a) => a.group), ['Shape styles', 'Connector styles']);
  assert.deepEqual(imageAssets({}), []);
  assert.deepEqual(namedStyleAssets({ meta: { namedStyles: 'nope' } }), []);
});

test('an empty query keeps everything, bucketed in library order', () => {
  const pool = [...coreShapeAssets(), ...stencilAssets(), ...namedStyleAssets(doc)];
  const groups = searchAssets(pool, '');
  const order = groups.map((g) => g.kind);
  assert.deepEqual(order, KIND_ORDER.filter((k) => order.includes(k)));
  assert.ok(groups.every((g) => g.label === KIND_LABEL[g.kind]));
});

test('a query reaches across every library at once', () => {
  const pool = [
    ...coreShapeAssets(),
    ...stencilAssets(),
    { id: 'icon:lucide:server', kind: 'icon', label: 'server', group: 'Lucide', ref: 'lucide:server' },
    { id: 'figure:servers', kind: 'figure', label: 'Server estate', group: 'Bundled figures', ref: 'servers' },
  ];
  const kinds = searchAssets(pool, 'server').map((g) => g.kind);
  assert.ok(kinds.includes('stencil'), 'no stencil hit');
  assert.ok(kinds.includes('icon'), 'no icon hit');
  assert.ok(kinds.includes('figure'), 'no figure hit');
});

test('keyword matches rank below label matches', () => {
  const pool = [
    { id: 'shape:a', kind: 'shape', label: 'Cloud', group: 'Architecture', ref: 'cloud' },
    { id: 'shape:b', kind: 'shape', label: 'Process', group: 'Flowchart', ref: 'process', keywords: 'cloud step' },
  ];
  const [group] = searchAssets(pool, 'cloud');
  assert.deepEqual(group.items.map((a) => a.id), ['shape:a', 'shape:b']);
});

test('per-kind caps stop one library swamping the list', () => {
  const pool = coreShapeAssets();
  const [group] = searchAssets(pool, '', 4);
  assert.equal(group.items.length, 4);
});

test('a query that matches nothing yields no groups', () => {
  assert.deepEqual(searchAssets(coreShapeAssets(), 'zzzzzqqq'), []);
});

test('recents move to the front, dedupe and stay bounded', () => {
  let list = [];
  for (let i = 0; i < 25; i++) {
    list = mergeRecent(list, { id: `shape:s${i}`, kind: 'shape', label: `S${i}`, ref: `s${i}`, at: i });
  }
  assert.equal(list.length, 18);
  assert.equal(list[0].id, 'shape:s24');
  list = mergeRecent(list, { id: 'shape:s20', kind: 'shape', label: 'S20', ref: 's20', at: 99 });
  assert.equal(list[0].id, 'shape:s20');
  assert.equal(list.filter((r) => r.id === 'shape:s20').length, 1, 'duplicated');
  assert.equal(list.length, 18);
});

test('recents persist through a storage-shaped object and survive junk', () => {
  const backing = new Map();
  const store = {
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => backing.set(k, v),
    removeItem: (k) => backing.delete(k),
  };
  assert.deepEqual(readRecents(store), []);
  noteRecent({ id: 'icon:lucide:server', kind: 'icon', label: 'server', ref: 'lucide:server' }, store);
  noteRecent({ id: 'shape:decision', kind: 'shape', label: 'Decision', ref: 'decision' }, store);
  const back = readRecents(store);
  assert.deepEqual(back.map((r) => r.id), ['shape:decision', 'icon:lucide:server']);
  assert.ok(back.every((r) => typeof r.at === 'number'));
  backing.set('plota.assets.recent', '{not json');
  assert.deepEqual(readRecents(store), []);
  backing.set('plota.assets.recent', JSON.stringify([{ nope: 1 }]));
  assert.deepEqual(readRecents(store), []);
  clearRecents(store);
  assert.deepEqual(readRecents(store), []);
});

test('a storage that throws never takes the panel down', () => {
  const hostile = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('blocked'); },
    removeItem() { throw new Error('blocked'); },
  };
  assert.deepEqual(readRecents(hostile), []);
  assert.doesNotThrow(() => noteRecent({ id: 'x', kind: 'shape', label: 'X', ref: 'x' }, hostile));
  assert.doesNotThrow(() => clearRecents(hostile));
});
