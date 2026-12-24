import assert from 'node:assert/strict';
import test from 'node:test';
import {
  childIdsOf, collectSubtree, ancestorIds, isDescendantOf, wouldCycle,
  topLevelSelection, expandSelection, groupBBox, planGroup, fitRect, autoFitPlan,
  findDropParent, isNodeLocked, isNodeVisible, visibleNodes, movableIds,
  layerCounts, matchSizePlan, spaceEvenlyPlan, scalePlan,
} from '../src/engine/transform.ts';

const node = (id, x, y, w, h, extra = {}) => ({ id, kind: 'process', x, y, w, h, ...extra });

/** g1 contains a and b; g1 also contains g2, which contains c. */
function fixture() {
  return {
    g1: node('g1', 0, 0, 400, 300, { kind: 'group' }),
    a: node('a', 20, 20, 100, 60, { parent: 'g1' }),
    b: node('b', 200, 20, 100, 60, { parent: 'g1' }),
    g2: node('g2', 20, 150, 200, 120, { kind: 'group', parent: 'g1' }),
    c: node('c', 40, 170, 80, 40, { parent: 'g2' }),
    loose: node('loose', 600, 600, 90, 50),
  };
}

test('collects a container subtree recursively and cycle-safely', () => {
  const n = fixture();
  assert.deepEqual(childIdsOf(n, 'g1').sort(), ['a', 'b', 'g2']);
  assert.deepEqual(collectSubtree(n, 'g1').sort(), ['a', 'b', 'c', 'g2']);
  assert.deepEqual(collectSubtree(n, 'g2', true).sort(), ['c', 'g2']);
  assert.deepEqual(collectSubtree(n, 'loose'), []);
  assert.deepEqual(ancestorIds(n, 'c'), ['g2', 'g1']);
  assert.ok(isDescendantOf(n, 'c', 'g1'));
  assert.ok(!isDescendantOf(n, 'loose', 'g1'));

  // a malformed cycle must terminate, not hang
  const cyc = { x: node('x', 0, 0, 10, 10, { parent: 'y' }), y: node('y', 0, 0, 10, 10, { parent: 'x' }) };
  assert.deepEqual(collectSubtree(cyc, 'x'), ['y']);
  assert.deepEqual(ancestorIds(cyc, 'x'), ['y']);
});

test('re-parenting refuses to build a cycle', () => {
  const n = fixture();
  assert.ok(wouldCycle(n, 'g1', 'g1'));
  assert.ok(wouldCycle(n, 'g1', 'c'));      // c is inside g1
  assert.ok(!wouldCycle(n, 'loose', 'g1'));
  assert.ok(!wouldCycle(n, 'loose', null));
});

test('a node both selected and inside a selected container moves exactly once', () => {
  const n = fixture();
  assert.deepEqual(topLevelSelection(n, ['g1', 'a', 'c']), ['g1']);
  const moving = expandSelection(n, ['g1', 'a', 'c']);
  assert.equal(moving.length, new Set(moving).size, 'no duplicates');
  assert.deepEqual(moving.sort(), ['a', 'b', 'c', 'g1', 'g2']);
  // an unrelated node stays independent
  assert.deepEqual(expandSelection(n, ['loose']), ['loose']);
});

test('group bounding box wraps the members with padding', () => {
  const n = fixture();
  const box = groupBBox(n, ['a', 'b'], 10);
  assert.deepEqual(box, { x: 10, y: 10, w: 300, h: 80 });

  const plan = planGroup(n, ['g1', 'a', 'b', 'g2', 'c', 'loose'], ['a', 'b'], 10);
  assert.deepEqual(plan.members, ['a', 'b']);
  assert.deepEqual(plan.box, box);
  assert.equal(plan.orderIndex, 1, 'container goes behind the earliest member');

  assert.equal(planGroup(n, ['a'], ['a']), null, 'one node is not a group');
  assert.equal(planGroup(n, ['g1', 'a', 'c'], ['g1', 'a']), null, 'a lone container is not a group');
});

test('fit-to-contents shrinks a container onto its subtree', () => {
  const n = fixture();
  assert.deepEqual(fitRect(n, 'g1', 10), { x: 10, y: 10, w: 300, h: 270 });
  assert.equal(fitRect(n, 'loose', 10), null);
});

test('auto-fit grows a container when a child leaves it, and never shrinks', () => {
  const n = fixture();
  n.b.x = 600;                                    // dragged out to the right
  const plan = autoFitPlan(n, ['b'], 10);
  assert.ok(plan.g1, 'the parent grew');
  assert.equal(plan.g1.x, 0, 'existing left edge kept');
  assert.equal(plan.g1.x + plan.g1.w, 710, 'right edge now clears the child + padding');

  // a child well inside changes nothing
  const still = fixture();
  assert.deepEqual(autoFitPlan(still, ['a'], 10), {});
});

test('drop target is the topmost visible unlocked container that is not being dragged', () => {
  const n = fixture();
  const order = ['g1', 'a', 'b', 'g2', 'c', 'loose'];
  const layers = [{ id: 'base', name: 'Base', visible: true, locked: false }];
  // point inside g2 (which sits inside g1) → the inner one wins
  assert.equal(findDropParent(n, order, { x: 60, y: 200 }, ['loose'], layers), 'g2');
  // point only inside g1
  assert.equal(findDropParent(n, order, { x: 350, y: 250 }, ['loose'], layers), 'g1');
  // dragging g1 itself → g1 and its descendants are ineligible
  assert.equal(findDropParent(n, order, { x: 60, y: 200 }, ['g1', 'a', 'b', 'g2', 'c'], layers), null);
  // empty canvas
  assert.equal(findDropParent(n, order, { x: 2000, y: 2000 }, [], layers), null);
});

test('locked and hidden state resolves through layers and ancestors', () => {
  const layers = [
    { id: 'base', name: 'Base', visible: true, locked: false },
    { id: 'frozen', name: 'Frozen', visible: true, locked: true },
    { id: 'off', name: 'Off', visible: false, locked: false },
  ];
  const n = {
    a: node('a', 0, 0, 10, 10, { layer: 'base' }),
    b: node('b', 0, 0, 10, 10, { layer: 'frozen' }),
    c: node('c', 0, 0, 10, 10, { layer: 'base', locked: true }),
    d: node('d', 0, 0, 10, 10, { layer: 'off' }),
    e: node('e', 0, 0, 10, 10, { layer: 'base', hidden: true }),
    box: node('box', 0, 0, 50, 50, { kind: 'group', layer: 'off' }),
    kid: node('kid', 0, 0, 10, 10, { layer: 'base', parent: 'box' }),
  };
  assert.equal(isNodeLocked(n.a, layers), false);
  assert.equal(isNodeLocked(n.b, layers), true, 'layer lock wins');
  assert.equal(isNodeLocked(n.c, layers), true);
  assert.equal(isNodeVisible(n.d, layers), false, 'hidden layer');
  assert.equal(isNodeVisible(n.e, layers), false);
  assert.equal(isNodeVisible(n.kid, layers, n), false, 'child of a hidden container');

  const list = Object.values(n);
  assert.deepEqual(visibleNodes(list, layers, n).map((x) => x.id), ['a', 'b', 'c']);
  assert.deepEqual(movableIds(n, ['a', 'b', 'c', 'd'], layers), ['a', 'd']);
  assert.deepEqual(layerCounts([n.a, n.b, n.d], []), { base: 1, frozen: 1, off: 1 });
});

test('locked nodes are excluded from tidy and spacing', () => {
  const layers = [{ id: 'base', name: 'Base', visible: true, locked: false }];
  const list = [
    node('big', 0, 0, 200, 100, { layer: 'base' }),
    node('small', 300, 0, 50, 40, { layer: 'base' }),
    node('stuck', 600, 0, 60, 30, { layer: 'base', locked: true }),
  ];
  const m = matchSizePlan(list, 'both', layers);
  assert.deepEqual(m, { small: { w: 200, h: 100 } });
  assert.deepEqual(matchSizePlan(list, 'w', layers), { small: { w: 200 } });

  const s = spaceEvenlyPlan(list, 'h', layers);
  assert.ok(!('stuck' in s), 'a locked node is never moved');
  assert.ok(!('big' in s), 'the first node anchors the run');
  assert.equal(s.small.x, 375);
});

test('scaling a container scales its children proportionally', () => {
  const n = fixture();
  const from = { x: 0, y: 0, w: 400, h: 300 };
  const to = { x: 0, y: 0, w: 800, h: 300 };            // 2x wide
  const plan = scalePlan(n, ['g1', 'a', 'b'], from, to);
  assert.deepEqual(plan.g1, { x: 0, y: 0, w: 800, h: 300 });
  assert.deepEqual(plan.a, { x: 40, y: 20, w: 200, h: 60 });
  assert.deepEqual(plan.b, { x: 400, y: 20, w: 200, h: 60 });
});
