import assert from 'node:assert/strict';
import test from 'node:test';
import { hitNode, onContainerFrame, dropSlop, FRAME_BAND } from '../src/canvas/hitTest.ts';

const node = (id, kind, x, y, w, h, extra = {}) => ({ id, kind, x, y, w, h, ...extra });
const at = (x, y) => ({ x, y });

test('an ordinary shape is hit inside its rect and missed outside it', () => {
  const box = node('a', 'process', 100, 100, 190, 84);
  assert.equal(hitNode([box], at(150, 130))?.id, 'a');
  assert.equal(hitNode([box], at(400, 130)), null);
});

test('an icon is hit exactly like any other shape', () => {
  const icon = node('i', 'icon', 0, 0, 92, 92, { image: { src: 'x' } });
  assert.equal(hitNode([icon], at(46, 46))?.id, 'i');
  assert.equal(hitNode([icon], at(46, 200)), null);
});

test('an image node is hit exactly like any other shape', () => {
  const img = node('m', 'image', 0, 0, 200, 140, { image: { src: 'x' } });
  assert.equal(hitNode([img], at(100, 70))?.id, 'm');
});

test('the excluded node is never returned', () => {
  const box = node('a', 'process', 0, 0, 100, 100);
  assert.equal(hitNode([box], at(50, 50), 'a'), null);
});

test('a hidden node is never returned', () => {
  const box = node('a', 'process', 0, 0, 100, 100, { hidden: true });
  assert.equal(hitNode([box], at(50, 50)), null);
});

test('contents win over the container they sit in', () => {
  const lane = node('lane', 'lane', 0, 0, 600, 200);
  const box = node('b', 'process', 40, 40, 120, 60);
  // document order: the lane is painted first, the box on top of it
  assert.equal(hitNode([lane, box], at(100, 70))?.id, 'b');
});

test('a container is connectable on its frame', () => {
  const lane = node('lane', 'lane', 0, 0, 600, 200);
  assert.equal(hitNode([lane], at(4, 100))?.id, 'lane', 'left border attaches');
  assert.equal(hitNode([lane], at(596, 100))?.id, 'lane', 'right border attaches');
  assert.equal(hitNode([lane], at(300, 3))?.id, 'lane', 'top border attaches');
});

test('a container interior stays empty space, so a drag there still spawns a node', () => {
  for (const kind of ['lane', 'group', 'plane', 'fragment']) {
    const c = node('c', kind, 0, 0, 600, 200);
    assert.equal(hitNode([c], at(300, 100)), null, `${kind} interior`);
  }
});

test('the frame band is measured from the outline', () => {
  const g = node('g', 'group', 0, 0, 400, 400);
  assert.ok(onContainerFrame(g, at(FRAME_BAND - 1, 200)));
  assert.ok(!onContainerFrame(g, at(FRAME_BAND + 1, 200)));
});

test('a hairline lifeline is reachable despite being two pixels wide', () => {
  const ll = node('l', 'lifeline', 300, 100, 2, 400);
  assert.ok(dropSlop(ll) > 0);
  assert.equal(hitNode([ll], at(303, 300))?.id, 'l');
  assert.equal(hitNode([ll], at(340, 300)), null, 'far away still misses');
});

test('a normal shape gets no slop, so just outside it is still empty space', () => {
  const box = node('a', 'process', 0, 0, 190, 84);
  assert.equal(dropSlop(box), 0);
  assert.equal(hitNode([box], at(195, 40)), null);
});

test('the topmost of two overlapping shapes wins', () => {
  const under = node('u', 'process', 0, 0, 200, 200);
  const over = node('o', 'rect', 50, 50, 100, 100);
  assert.equal(hitNode([under, over], at(100, 100))?.id, 'o');
});

// ── port handle geometry ─────────────────────────────────────────
/**
 * "it only shows 4 connectors" — eight were drawn, four were unreachable.
 *
 * The hit discs were a flat `14 / zoom` document units while the gap between
 * ports is fixed in document space, so below roughly 67% zoom each disc
 * reached its neighbour and paint order decided which port a press hit. These
 * pin the rule that replaced it: a target never reaches the next one, at any
 * zoom, on any shape.
 */
import {
  portHandleSizes, portPitch, portsOverlap, PORT_HIT_PX,
} from '../src/canvas/portHandles.ts';

test('the pitch is half the shorter side, because that pair is tightest', () => {
  assert.equal(portPitch(190, 84), 42);   // default process node
  assert.equal(portPitch(84, 190), 42);   // orientation cannot matter
  assert.equal(portPitch(92, 92), 46);    // a square icon
  assert.equal(portPitch(0, 0), 1, 'a degenerate node still yields a usable pitch');
});

test('hit targets never overlap, at any zoom — this is the bug', () => {
  const pitch = portPitch(190, 84);
  for (const zoom of [2, 1, 0.75, 0.67, 0.5, 0.25, 0.18, 0.05]) {
    const { hit } = portHandleSizes(190, 84, zoom);
    assert.ok(!portsOverlap(hit, pitch),
      `at ${zoom * 100}% zoom a ${hit.toFixed(1)}-unit radius overlaps a ${pitch}-unit pitch`);
  }
});

test('the old flat radius did overlap, which is what this replaced', () => {
  // the previous behaviour, kept here so the regression has a name
  const pitch = portPitch(190, 84);
  assert.ok(portsOverlap(PORT_HIT_PX / 0.5, pitch), '28 units at 50% zoom overlapped a 42 pitch');
  assert.ok(!portsOverlap(PORT_HIT_PX / 1, pitch), 'and did not at 100%, which is why it looked fine');
});

test('a roomy shape keeps the full screen-size target', () => {
  // 600x400: pitch 200, so the screen-size cap governs and nothing shrinks
  assert.equal(portHandleSizes(600, 400, 1).hit, PORT_HIT_PX);
  assert.equal(portHandleSizes(600, 400, 0.5).hit, PORT_HIT_PX / 0.5);
});

test('a small shape shrinks its targets rather than swallowing itself', () => {
  // an icon at 18%: eight distinct targets cannot exist on a 17px shape, and
  // a target wider than the shape is what made it unselectable
  const icon = portHandleSizes(92, 92, 0.18);
  assert.ok(icon.hit * 2 < 92, 'one target no longer spans the whole node');
  assert.ok(icon.dot < icon.active, 'the hovered dot is still the larger one');
});

test('dots stay inside their own hit target', () => {
  for (const [w, h] of [[190, 84], [92, 92], [40, 24], [600, 400]]) {
    for (const zoom of [1, 0.5, 0.18]) {
      const s = portHandleSizes(w, h, zoom);
      assert.ok(s.dot <= s.hit, `dot ${s.dot} exceeds hit ${s.hit} at ${w}x${h} @${zoom}`);
      assert.ok(s.active <= s.hit, `active dot ${s.active} exceeds hit ${s.hit}`);
    }
  }
});

test('a zero or negative zoom is treated as 1 rather than dividing by it', () => {
  assert.deepEqual(portHandleSizes(190, 84, 0), portHandleSizes(190, 84, 1));
  assert.deepEqual(portHandleSizes(190, 84, -2), portHandleSizes(190, 84, 1));
});
