/**
 * Services by name, service tiles, and architecture prose.
 *
 * Reported from the MCP server: "the mcp generated uses not aws icon connector
 * instead it puts in to a shape not the full icon", and `diagram_from_text`
 * turned "Users call API Gateway, which invokes Lambda, …" into one decision
 * diamond with an invented Start and an invented "No" branch. These pin the
 * engine halves of both fixes: a service mark makes a `cloudTile` on every
 * path that decides a shape, and prose about services is drawn as the services
 * and relations it states — nothing added.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadAwsArt } from '../src/assets/icons/awsArtStore.ts';
import { findServices, serviceForLabel, serviceTileKind, serviceVendor, SERVICE_NAMES } from '../src/ai/services.ts';
import { readArchitectureProse } from '../src/ai/archProse.ts';
import { builderPlan, prosePlan, cloudSketch } from '../src/ai/builders.ts';
import { validatePlan, applyPlan } from '../src/ai/ops.ts';
import { drawioXmlToDiagram, vendorIconWord, parseStyle } from '../src/io/importDrawio.ts';
import { resolveIcon } from '../src/dsl/icons.ts';

await loadAwsArt();

const blankDoc = () => ({
  id: 'd', title: 't', nodes: {}, edges: {}, order: [], layers: [{ id: 'base', name: 'Base', visible: true, locked: false }],
  theme: { node: {}, edge: {} }, width: 1600, height: 1000,
});

test('every vendor product in the vocabulary resolves to its real mark', () => {
  const bad = SERVICE_NAMES.filter((s) => s.vendor !== 'generic')
    .filter((s) => { const r = resolveIcon(s.icon); return !r || r.fallback || !r.id.startsWith('cloud:'); })
    .map((s) => `${s.name} (${s.icon})`);
  assert.deepEqual(bad, []);
});

test('services are found in prose, longest name first', () => {
  const found = findServices('Kinesis Data Firehose lands records in S3 buckets; Lambda reads them.').map((m) => m.service.name);
  assert.deepEqual(found, ['Data Firehose', 'S3', 'Lambda']);
  assert.equal(serviceVendor('The mobile app calls Cloud Run'), 'gcp');
  assert.equal(serviceVendor('requests go through an api gateway to lambda'), 'aws');
});

test('a caption names a service only when it plainly does', () => {
  assert.equal(serviceForLabel('Orders table (DynamoDB)')?.icon, 'aws-dynamodb');
  assert.equal(serviceForLabel('API Gateway', { vendor: 'aws' })?.icon, 'aws-api-gateway');
  assert.equal(serviceForLabel('Check the user basket', { common: true }), undefined);
  assert.equal(serviceForLabel('Database', { common: true })?.icon, 'database');
  assert.equal(serviceForLabel('Database'), undefined, 'a common noun needs `common`');
});

test('a service mark makes a tile unless the shape means something else', () => {
  assert.equal(serviceTileKind(undefined, 'aws-lambda'), 'cloudTile');
  assert.equal(serviceTileKind('process', 'aws-lambda'), 'cloudTile');
  assert.equal(serviceTileKind('card', 'aws-s3'), 'cloudTile');
  assert.equal(serviceTileKind('process', 'aws-lambda', true), 'process', 'keepShape is honoured');
  assert.equal(serviceTileKind('decision', 'aws-lambda'), 'decision');
  assert.equal(serviceTileKind('person', 'users'), 'person');
  assert.equal(serviceTileKind('process', 'lock'), 'process', 'a generic pictogram does not make a tile');
});

test('the reported prose: exactly the services named and the relations stated', () => {
  const r = readArchitectureProse('Users call API Gateway, which invokes Lambda, which reads DynamoDB and writes files to S3. Cognito authenticates users.');
  assert.ok(r);
  assert.equal(r.vendor, 'aws');
  assert.deepEqual(r.services.map((s) => s.name), ['Users', 'API Gateway', 'Lambda', 'DynamoDB', 'S3', 'Cognito']);
  const name = Object.fromEntries(r.services.map((s) => [s.key, s.name]));
  assert.deepEqual(r.links.map((l) => `${name[l.from]} > ${name[l.to]}: ${l.label}`), [
    'Users > API Gateway: Call',
    'API Gateway > Lambda: Invokes',
    'Lambda > DynamoDB: Reads',
    'Lambda > S3: Writes files',
    'Cognito > Users: Authenticates',
  ]);
});

test('relative clauses, carried subjects, passives and lists', () => {
  const read = (t) => {
    const r = readArchitectureProse(t);
    const name = Object.fromEntries(r.services.map((s) => [s.key, s.name]));
    return r.links.map((l) => `${name[l.from]}>${name[l.to]}`);
  };
  assert.deepEqual(read('IoT Core forwards messages to Kinesis, which feeds a Lambda function that stores readings in DynamoDB and raises alerts through SNS.'),
    ['IoT Core>Kinesis', 'Kinesis>Lambda', 'Lambda>DynamoDB', 'Lambda>SNS']);
  assert.deepEqual(read('Orders are written to Postgres by the orders service. Kafka streams order events to the analytics service.'),
    ['Orders service>PostgreSQL', 'Kafka>Analytics service']);
  assert.deepEqual(read('The API reads DynamoDB and S3.'), ['API>DynamoDB', 'API>S3']);
});

test('no relation stated, nothing read', () => {
  assert.equal(readArchitectureProse('aws serverless web site with user login'), null);
  assert.equal(readArchitectureProse('Receive order -> Check stock -> Ship'), null);
});

test('prosePlan draws tiles with marks and only the stated connectors', () => {
  const plan = prosePlan(blankDoc(), 'Users call API Gateway, which invokes Lambda, which reads DynamoDB and writes files to S3. Cognito authenticates users.');
  assert.ok(plan);
  const adds = plan.ops.filter((o) => o.op === 'add_node');
  assert.equal(adds.length, 6);
  assert.ok(adds.every((o) => o.args.kind === 'cloudTile' && o.args.icon), 'every service is a tile with a mark');
  assert.equal(plan.ops.filter((o) => o.op === 'connect').length, 5);
  assert.ok(!adds.some((o) => /^(start|stop|end)$/i.test(o.args.text)), 'no invented terminators');
  // and the copilot's free-form path takes the same reading
  const built = builderPlan(blankDoc(), 'Users call API Gateway, which invokes Lambda, which reads DynamoDB and writes files to S3.');
  assert.equal(built.ops.filter((o) => o.op === 'add_node').length, 5);
});

test('an op plan naming a service gets a tile, not a box with a mark', () => {
  const v = validatePlan(blankDoc(), { ops: [
    { op: 'add_node', args: { id: 'a', icon: 'aws-lambda', text: 'Fn' } },
    { op: 'add_node', args: { id: 'b', kind: 'process', icon: 'aws-s3', text: 'Bucket' } },
    { op: 'add_node', args: { id: 'c', kind: 'process', icon: 'aws-s3', text: 'Kept', tile: false } },
    { op: 'add_node', args: { id: 'd', kind: 'decision', icon: 'aws-s3', text: 'Exists?' } },
  ] });
  assert.deepEqual(v.ops.map((o) => o.args.kind), ['cloudTile', 'cloudTile', 'process', 'decision']);
  const { doc } = applyPlan(blankDoc(), v.ops);
  const tiles = Object.values(doc.nodes).filter((n) => n.kind === 'cloudTile');
  assert.equal(tiles.length, 2);
  assert.ok(tiles.every((n) => n.image?.src?.startsWith('data:image/svg+xml')));
});

test('draw.io cloud shapes import as service tiles; their group frames as groups', () => {
  const style = (s) => parseStyle(s);
  assert.equal(vendorIconWord(style('shape=mxgraph.aws4.resourceIcon;resIcon=mxgraph.aws4.lambda;')), 'aws-lambda');
  assert.equal(vendorIconWord(style('shape=mxgraph.aws4.dynamodb_table;')), 'aws-dynamodb-table');
  assert.equal(vendorIconWord(style('image=img/lib/azure2/compute/Function_Apps.svg;')), 'azure-function-apps');
  const xml = `<mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0"/>
    <mxCell id="v" value="VPC" style="shape=mxgraph.aws4.group;grIcon=mxgraph.aws4.group_vpc;" vertex="1" parent="1"><mxGeometry x="0" y="0" width="600" height="300" as="geometry"/></mxCell>
    <mxCell id="l" value="Lambda" style="shape=mxgraph.aws4.resourceIcon;resIcon=mxgraph.aws4.lambda;fillColor=#ED7100;" vertex="1" parent="v"><mxGeometry x="40" y="60" width="78" height="78" as="geometry"/></mxCell>
    <mxCell id="d" value="Orders" style="shape=mxgraph.aws4.dynamodb_table;" vertex="1" parent="v"><mxGeometry x="300" y="60" width="78" height="78" as="geometry"/></mxCell>
    <mxCell id="e" edge="1" parent="v" source="l" target="d"><mxGeometry relative="1" as="geometry"/></mxCell>
  </root></mxGraphModel>`;
  const r = drawioXmlToDiagram(xml);
  assert.ok(r.ok);
  const n = r.diagram.nodes;
  assert.equal(n.v.kind, 'group');
  assert.equal(n.l.kind, 'cloudTile');
  assert.equal(n.d.kind, 'cloudTile');
  assert.ok(n.l.image?.src && n.d.image?.src, 'the marks are carried');
  assert.equal(n.l.style?.fill, undefined, 'the mark colour is not painted as a box');
  assert.equal(n.l.parent, 'v');
});

test('the cloud builder draws the end user without a stray second glyph', () => {
  const { dsl } = cloudSketch('aws serverless web application for customers with user login');
  assert.match(dsl, /end_user "End user" \[shape: user\]/);
});

test('the cloud builder names the products the brief names, and does not double the runtime', () => {
  const k8s = cloudSketch('kubernetes microservices with ingress load balancer, postgres database, redis cache and kafka events').dsl;
  assert.match(k8s, /"PostgreSQL" \[shape: cloudTile, icon: postgres\]/);
  assert.match(k8s, /"Kafka" \[shape: cloudTile, icon: kafka\]/);
  assert.match(k8s, /svc > k8s: Runs on/);
  assert.doesNotMatch(k8s, /k8s > (db|cache|queue)/, 'the services, not the cluster as well, talk to the stores');
  const az = cloudSketch('azure web app with app service, redis cache, cosmos db and entra id login').dsl;
  assert.match(az, /"App Service" \[shape: cloudTile/);
  assert.doesNotMatch(az, /Virtual machines/, 'App Service is not a request for virtual machines');
});

test('tileServices: a chart about services gets tiles; a flowchart that mentions one does not', async () => {
  const { mermaidToDoc } = await import('../src/io/mermaid.ts');
  const { tileServices } = await import('../src/ai/services.ts');
  const arch = mermaidToDoc('flowchart LR\n  U[Users] --> A[API Gateway]\n  A --> L[Lambda]\n  L --> D[(DynamoDB)]\n  L --> X[Check quota]');
  assert.ok(arch.ok);
  const changed = tileServices(arch.doc, { auto: true });
  const kinds = Object.values(arch.doc.nodes).map((n) => `${n.text}:${n.kind}`).sort();
  assert.deepEqual(kinds, ['API Gateway:cloudTile', 'Check quota:process', 'DynamoDB:cloudTile', 'Lambda:cloudTile', 'Users:cloudTile']);
  assert.equal(changed.length, 4);
  assert.ok(Object.values(arch.doc.nodes).filter((n) => n.kind === 'cloudTile').every((n) => n.image?.src && !n.style?.fill));
  const flow = mermaidToDoc('flowchart TD\n  A[Receive upload] --> B[Save to S3]\n  B --> C[Notify user]');
  assert.deepEqual(tileServices(flow.doc, { auto: true }), [], 'one product mention is a step, not an architecture');
  // an explicit mark always counts
  const ids = Object.keys(flow.doc.nodes);
  assert.deepEqual(tileServices(flow.doc, { icons: { [ids[1]]: 'aws-s3' } }), [ids[1]]);
});
