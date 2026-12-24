/**
 * Small grid sections seated against the shape that feeds them (LAYOUT-WORST-1,
 * `layout/compiler/moves/optimize.ts` `seatGrids`): the AWS three-tier template's Data tier put
 * ElastiCache between the API service and Aurora primary on one row, so `SQL` ran round it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { codeToDoc } from '../src/dsl/index.ts';
import { TEMPLATES } from '../src/dsl/templates.ts';
import { routedPolylines } from '../src/routing/render.ts';

test('aws-three-tier: the API service reaches the cache and the primary without one standing in the other\'s way', () => {
  const doc = codeToDoc(TEMPLATES.find((t) => t.id === 'aws-three-tier').code).doc;
  const { cache, primary, replica, api } = doc.nodes;
  const cx = (n) => n.x + n.w / 2, cy = (n) => n.y + n.h / 2;
  // the shapes the API feeds stand in one column facing it; the replica beside its primary
  assert.equal(Math.round(cx(cache)), Math.round(cx(primary)), 'cache and primary in one column');
  assert.ok(Math.abs(cy(replica) - cy(primary)) < 1, 'replica on its primary\'s row');
  // no shape between the API and either of them on the way
  const routes = routedPolylines(Object.values(doc.edges), doc.nodes, Object.values(doc.nodes).filter((n) => !n.hidden), true);
  const sql = Object.values(doc.edges).find((e) => e.from.node === 'api' && e.to.node === 'primary');
  const pts = routes[sql.id];
  const len = pts.slice(1).reduce((t, p, i) => t + Math.abs(p.x - pts[i].x) + Math.abs(p.y - pts[i].y), 0);
  const direct = Math.abs(cx(api) - cx(primary)) + Math.abs(cy(api) - cy(primary));
  assert.ok(len <= direct * 1.2, `SQL runs ${Math.round(len)} px for a ${Math.round(direct)} px gap`);
});
