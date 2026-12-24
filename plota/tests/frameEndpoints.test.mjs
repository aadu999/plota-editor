/**
 * A frame is transparent to connectors passing through it, solid to one that
 * ends on it.
 *
 * `PASSTHROUGH_KINDS` (group, lane, plane, fragment, …) are excluded from the
 * obstacle set so an edge can reach a child inside them. That exclusion was
 * unconditional, so an edge terminating on the *frame's own* far-side port was
 * routed straight across its interior — measured at 3 path vertices inside a
 * 340×220 group — and because a frame's fill paints over connectors, all the
 * user could see was an arrowhead stranded on the opposite edge. The same edge
 * into a `rect` or `card` routed around the outside with 0 vertices inside.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { routeEdge } from '../src/engine/routing.ts';
import { THEME } from '../src/engine/theme.ts';

const FRAMES = ['group', 'lane', 'plane', 'fragment'];
const SOLIDS = ['rect', 'card', 'process'];

function pathInto(kind, toPort, extra = {}) {
  const nodes = {
    tgt: { id: 'tgt', kind, x: 200, y: 300, w: 340, h: 220, text: '', layer: 'base', style: {} },
    box: { id: 'box', kind: 'rect', x: 760, y: 120, w: 180, h: 90, text: '', layer: 'base', style: {} },
    ...extra.nodes,
  };
  const e = {
    id: 'e1', from: { node: extra.from ?? 'box' }, to: { node: 'tgt', ...(toPort ? { port: toPort } : {}) },
    routing: 'orthogonal', styleKey: 'default', layer: 'base', waypoints: [], style: { end: 'arrow' },
  };
  const pts = routeEdge(e, nodes, { obstacles: Object.values(nodes), avoid: true, edges: [e], theme: THEME }).points;
  const t = nodes.tgt;
  return {
    pts,
    inside: pts.filter((p) => p.x > t.x + 2 && p.x < t.x + t.w - 2
      && p.y > t.y + 2 && p.y < t.y + t.h - 2).length,
    end: pts[pts.length - 1],
  };
}

test('a connector ending on a frame does not cross it', () => {
  for (const kind of FRAMES) {
    for (const port of [null, 'w', 's']) {
      const r = pathInto(kind, port);
      assert.equal(r.inside, 0, `${kind} port=${port}: ${r.inside} vertices inside the frame`);
    }
  }
});

test('frames behave like ordinary shapes for their own endpoints', () => {
  for (const kind of [...FRAMES, ...SOLIDS]) {
    const r = pathInto(kind, 'w');
    assert.equal(r.inside, 0, kind);
    assert.ok(Math.abs(r.end.x - 200) < 2, `${kind} reaches the west port, got x=${r.end.x}`);
  }
});

test('a connector to a child inside a frame still passes through it', () => {
  // the frame is NOT this edge's endpoint, so it must stay transparent —
  // otherwise nothing could ever be connected inside a group.
  const nodes = {
    tgt: { id: 'tgt', kind: 'group', x: 200, y: 300, w: 340, h: 220, text: '', layer: 'base', style: {} },
    kid: { id: 'kid', kind: 'rect', x: 300, y: 380, w: 120, h: 60, text: '', layer: 'base', parent: 'tgt', style: {} },
    box: { id: 'box', kind: 'rect', x: 760, y: 120, w: 180, h: 90, text: '', layer: 'base', style: {} },
  };
  const e = {
    id: 'e2', from: { node: 'box' }, to: { node: 'kid' }, routing: 'orthogonal',
    styleKey: 'default', layer: 'base', waypoints: [], style: { end: 'arrow' },
  };
  const pts = routeEdge(e, nodes, { obstacles: Object.values(nodes), avoid: true, edges: [e], theme: THEME }).points;
  const k = nodes.kid;
  const end = pts[pts.length - 1];
  const touches = end.x >= k.x - 2 && end.x <= k.x + k.w + 2 && end.y >= k.y - 2 && end.y <= k.y + k.h + 2;
  assert.ok(touches, `the edge must still reach the child, ended at ${JSON.stringify(end)}`);
});
