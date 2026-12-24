/**
 * A cloud drawing with no `layout:` of its own is offered to Tidy and judged by the review
 * (dsl/build.ts `cloudTidyInto`). Found by the landing work: the cloud layout flowed a service
 * and the seven it feeds into one band in declaration order, the seven connectors stacked over
 * the top of the row.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { codeToDoc } from '../src/dsl/index.ts';

const FAN = `title: API fan-out
mode: cloud

api "API Gateway" [icon: aws-api-gateway]
auth "Auth" [icon: aws-lambda]
orders "Orders" [icon: aws-lambda]
users "Users" [icon: aws-dynamodb]
media "Media" [icon: aws-s3]
search "Search" [icon: aws-opensearch]
queue "Events" [icon: aws-sqs]
mail "Email" [icon: aws-ses]

api > auth
api > orders
api > users
api > media
api > search
api > queue
api > mail
`;

test('a cloud service feeding seven others is drawn as a fan, not one row with the connectors over the top', () => {
  const doc = codeToDoc(FAN).doc;
  const hub = doc.nodes.api;
  for (const id of ['auth', 'orders', 'users', 'media', 'search', 'queue', 'mail']) {
    assert.ok(doc.nodes[id].y >= hub.y + hub.h, `${id} is beside the hub, not under it`);
  }
  // deterministic, and the same with or without the icon pictures
  assert.deepEqual(codeToDoc(FAN).doc.nodes, doc.nodes);
  const bare = codeToDoc(FAN, { icons: false }).doc;
  for (const [id, n] of Object.entries(doc.nodes)) assert.deepEqual([bare.nodes[id].x, bare.nodes[id].y], [n.x, n.y], id);
});

test('a cloud drawing that pins a shape keeps its own layout', () => {
  const doc = codeToDoc(FAN.replace('auth "Auth" [icon: aws-lambda]', 'auth "Auth" [icon: aws-lambda, at: 900 40]')).doc;
  assert.equal(doc.nodes.auth.x, 900);
  assert.equal(doc.nodes.auth.y, 40);
});
