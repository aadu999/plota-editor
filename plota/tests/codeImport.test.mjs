import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  codeToDsl, detectCodeKind, parseSql, sqlType, sqlToDsl, prismaToDsl, djangoToDsl,
  openApiToDsl, composeToDsl, kubernetesToDsl, terraformToDsl, sourceToDsl, imageIcon,
} from '../src/ai/codeImport.ts';
import { parseYaml, parseYamlAll, parseJsonOrYaml, parseScalar } from '../src/ai/miniYaml.ts';
import { codeToDoc } from '../src/dsl/index.ts';

const fixture = (name) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const SQL = fixture('shop.sql');
const PRISMA = fixture('schema.prisma');
const DJANGO = fixture('models.py');
const OPENAPI = fixture('petstore.json');
const COMPOSE = fixture('compose.yml');
const K8S = fixture('k8s.yaml');
const TF = fixture('main.tf');

const clean = (dsl) => {
  const r = codeToDoc(dsl);
  assert.deepEqual(r.diagnostics.filter((d) => d.severity === 'error'), [], dsl);
  return r.doc;
};

// ───────────────────────────────────────────── detection
test('each fixture is detected as the format it is', () => {
  assert.equal(detectCodeKind(SQL), 'sql');
  assert.equal(detectCodeKind(PRISMA), 'prisma');
  assert.equal(detectCodeKind(DJANGO), 'django');
  assert.equal(detectCodeKind(OPENAPI), 'openapi');
  assert.equal(detectCodeKind(COMPOSE), 'compose');
  assert.equal(detectCodeKind(K8S), 'kubernetes');
  assert.equal(detectCodeKind(TF), 'terraform');
  assert.equal(detectCodeKind('export function hello() { return 1; }\n'), 'source');
});

// ───────────────────────────────────────────── the mini YAML reader
test('the YAML reader handles nested maps, sequences and inline collections', () => {
  const v = parseYaml([
    'a: 1',
    'b:',
    '  c: two',
    '  d:',
    '    - one',
    '    - two',
    'e: [x, y, z]',
    'f: {g: 1, h: two}',
    'quoted: "with: colon"',
    'flag: true',
  ].join('\n'));
  assert.equal(v.a, 1);
  assert.equal(v.b.c, 'two');
  assert.deepEqual(v.b.d, ['one', 'two']);
  assert.deepEqual(v.e, ['x', 'y', 'z']);
  assert.deepEqual(v.f, { g: 1, h: 'two' });
  assert.equal(v.quoted, 'with: colon');
  assert.equal(v.flag, true);
});

test('the YAML reader splits documents and skips comments', () => {
  const docs = parseYamlAll('# lead\na: 1\n---\nb: 2   # trailing\n---\nc: 3\n');
  assert.deepEqual(docs, [{ a: 1 }, { b: 2 }, { c: 3 }]);
});

test('a list of maps reads as a list of maps', () => {
  const v = parseYaml('items:\n  - name: one\n    port: 80\n  - name: two\n    port: 443\n');
  assert.deepEqual(v.items, [{ name: 'one', port: 80 }, { name: 'two', port: 443 }]);
});

test('JSON is preferred when the text looks like JSON', () => {
  assert.deepEqual(parseJsonOrYaml('{"a": [1, 2], "b": {"c": true}}'), { a: [1, 2], b: { c: true } });
  assert.equal(parseScalar("'quoted'"), 'quoted');
  assert.equal(parseScalar('~'), null);
});

// ───────────────────────────────────────────── SQL → ERD
test('SQL column types stop at the type, not at the constraint', () => {
  assert.equal(sqlType('uuid PRIMARY KEY DEFAULT gen_random_uuid()'), 'uuid');
  assert.equal(sqlType('varchar(200) NOT NULL'), 'varchar(200)');
  assert.equal(sqlType('double precision NOT NULL'), 'double precision');
  assert.equal(sqlType('timestamp with time zone'), 'timestamp with time zone');
  assert.equal(sqlType('text[] DEFAULT \'{}\''), 'text[]');
});

test('real DDL yields every table, column, key and foreign key', () => {
  const { tables } = parseSql(SQL);
  assert.deepEqual(tables.map((t) => t.name), ['customers', 'addresses', 'orders', 'products', 'order_items']);

  const customers = tables[0];
  assert.deepEqual(customers.columns.map((c) => c.name), ['id', 'email', 'full_name', 'created_at']);
  assert.equal(customers.columns[0].pk, true);
  assert.equal(customers.columns[1].unique, true);
  assert.equal(customers.columns[2].notNull, true);

  // inline REFERENCES
  const addresses = tables[1];
  assert.deepEqual(addresses.columns.find((c) => c.name === 'customer_id').fk, { table: 'customers', column: 'id' });
  // table-level CONSTRAINT … FOREIGN KEY
  const orders = tables[2];
  assert.deepEqual(orders.columns.find((c) => c.name === 'customer_id').fk, { table: 'customers', column: 'id' });
  assert.deepEqual(orders.columns.find((c) => c.name === 'shipping_address_id').fk, { table: 'addresses', column: 'id' });
  // UNIQUE (sku) as a table constraint
  assert.equal(tables[3].columns.find((c) => c.name === 'sku').unique, true);
  // ALTER TABLE … ADD CONSTRAINT
  const items = tables[4];
  assert.deepEqual(items.columns.find((c) => c.name === 'order_id').fk, { table: 'orders', column: 'id' });
  assert.deepEqual(items.columns.find((c) => c.name === 'product_id').fk, { table: 'products', column: 'id' });
  // the CHECK constraint is not a column
  assert.ok(!orders.columns.some((c) => /check/i.test(c.name)));
});

test("SQL becomes an ERD with crow's feet pointing the right way", () => {
  const out = sqlToDsl(SQL);
  assert.equal(out.mode, 'erd');
  const doc = clean(out.dsl);
  assert.equal(Object.keys(doc.nodes).length, 5);
  const edges = Object.values(doc.edges);
  assert.equal(edges.length, 5);
  for (const e of edges) {
    assert.equal(e.style.start, 'crowMany', 'the referencing side is the many side');
    assert.equal(e.style.end, 'crowOne', 'the referenced side is the one side');
  }
  const pairs = edges.map((e) => `${e.from.node}->${e.to.node}`).sort();
  assert.deepEqual(pairs, [
    'addresses->customers',
    'order_items->orders',
    'order_items->products',
    'orders->addresses',
    'orders->customers',
  ]);
  assert.match(doc.nodes.customers.body, /^PK id: uuid$/m);
  assert.match(doc.nodes.orders.body, /^FK customer_id: uuid$/m);
});

test('SQL with nothing to read says so rather than pretending', () => {
  const out = sqlToDsl('SELECT 1;');
  assert.ok(out.notes.some((n) => /No CREATE TABLE/.test(n)));
});

// ───────────────────────────────────────────── Prisma → ERD
test('a Prisma schema becomes an ERD with the scalar FK columns wired up', () => {
  const out = prismaToDsl(PRISMA);
  const doc = clean(out.dsl);
  assert.deepEqual(Object.keys(doc.nodes).sort(), ['Comment', 'Post', 'Profile', 'User']);
  assert.match(doc.nodes.User.body, /^PK id: String$/m);
  assert.match(doc.nodes.User.body, /^UQ email: String$/m);
  assert.match(doc.nodes.User.body, /^nn role: Role$/mi, 'an enum counts as a scalar');
  assert.ok(!/posts/.test(doc.nodes.User.body), 'the relation list field is not a column');
  const edges = Object.values(doc.edges).map((e) => `${e.from.node}->${e.to.node}`).sort();
  assert.deepEqual(edges, ['Comment->Post', 'Post->User', 'Profile->User']);
  assert.match(doc.nodes.Profile.body, /^FK userId: String$/m);
});

// ───────────────────────────────────────────── Django → ERD
test('Django models become an ERD, with an implicit id and _id foreign keys', () => {
  const out = djangoToDsl(DJANGO);
  const doc = clean(out.dsl);
  assert.deepEqual(Object.keys(doc.nodes).sort(), ['Author', 'Book', 'Publisher', 'Review']);
  assert.match(doc.nodes.Author.body, /^PK id: AutoField$/m);
  assert.match(doc.nodes.Author.body, /^UQ email: EmailField$/m);
  assert.match(doc.nodes.Book.body, /^FK author_id: ForeignKey$/m);
  assert.match(doc.nodes.Book.body, /^FK publisher_id: ForeignKey$/m, 'a quoted model name still resolves');
  const edges = Object.values(doc.edges).map((e) => `${e.from.node}->${e.to.node}`).sort();
  assert.deepEqual(edges, ['Book->Author', 'Book->Publisher', 'Review->Author', 'Review->Book']);
});

// ───────────────────────────────────────────── OpenAPI → endpoint map
test('an OpenAPI document becomes an endpoint map grouped by tag', () => {
  const out = openApiToDsl(OPENAPI);
  const doc = clean(out.dsl);
  assert.equal(doc.title, 'Petstore');
  const labels = Object.values(doc.nodes).map((n) => n.text);
  assert.ok(labels.includes('GET /pets — List pets'));
  assert.ok(labels.includes('DELETE /pets/{petId} — Delete a pet'));
  assert.ok(labels.includes('POST /orders — Place an order'));
  // three tags: pets, orders, and the untagged /health falling back to its path
  const groups = Object.values(doc.nodes).filter((n) => n.kind === 'group').map((n) => n.text).sort();
  assert.deepEqual(groups, ['health', 'orders', 'pets']);
  assert.ok(out.notes.some((n) => /7 operation/.test(n)));
  assert.ok(out.notes.some((n) => /api\.petstore\.example/.test(n)));
});

test('an OpenAPI document in YAML reads the same as one in JSON', () => {
  const yaml = [
    'openapi: 3.0.0',
    'info:',
    '  title: Tiny',
    '  version: "1"',
    'paths:',
    '  /things:',
    '    get:',
    '      tags: [things]',
    '      summary: List things',
  ].join('\n');
  const doc = clean(openApiToDsl(yaml).dsl);
  assert.equal(doc.title, 'Tiny');
  assert.ok(Object.values(doc.nodes).some((n) => n.text === 'GET /things — List things'));
});

// ───────────────────────────────────────────── docker-compose → architecture
test('an image reference picks a sensible vendor icon', () => {
  assert.equal(imageIcon('postgres:16'), 'postgres');
  assert.equal(imageIcon('redis:7-alpine'), 'redis');
  assert.equal(imageIcon('confluentinc/cp-kafka:7.6.0'), 'kafka');
  assert.equal(imageIcon('nginx:1.27-alpine'), 'network');
  assert.equal(imageIcon('ghcr.io/acme/whatever:1'), 'docker');
});

test('docker-compose becomes an architecture with dependency edges and volumes', () => {
  const out = composeToDsl(COMPOSE);
  const doc = clean(out.dsl);
  for (const id of ['gateway', 'web', 'api', 'worker', 'db', 'cache', 'broker']) {
    assert.ok(doc.nodes[id], `${id} is missing`);
  }
  assert.equal(doc.nodes.db.meta.iconWord, 'postgres');
  assert.equal(doc.nodes.broker.meta.iconWord, 'kafka');
  assert.match(doc.nodes.api.body, /ports 8080:8080/);
  const edges = Object.values(doc.edges).map((e) => `${e.from.node}->${e.to.node}`);
  assert.ok(edges.includes('api->db'));
  assert.ok(edges.includes('web->api'), 'the long-form depends_on map is read too');
  assert.ok(edges.includes('worker->broker'));
  assert.ok(edges.includes('db->vol_pgdata'), 'named volumes are attached');
  assert.ok(edges.includes('users->gateway'), 'published ports imply a client');
  assert.ok(Object.values(doc.nodes).some((n) => n.kind === 'group' && n.text === 'Compose stack'));
});

// ───────────────────────────────────────────── Kubernetes → architecture
test('Kubernetes manifests group by namespace and resolve selectors and backends', () => {
  const out = kubernetesToDsl(K8S);
  const doc = clean(out.dsl);
  assert.ok(doc.nodes.ns_shop, 'the namespace container exists');
  assert.equal(doc.nodes.Deployment_api.text, 'api (Deployment)');
  assert.equal(doc.nodes.StatefulSet_postgres.meta.iconWord, 'database');
  const edges = Object.values(doc.edges).map((e) => `${e.from.node}->${e.to.node}`);
  assert.ok(edges.includes('Service_api->Deployment_api'), 'the label selector matched');
  assert.ok(edges.includes('Ingress_shop_ingress->Service_api'), 'the ingress backend matched');
  assert.ok(!edges.includes('Service_api->StatefulSet_postgres'), 'a non-matching selector does not connect');
});

// ───────────────────────────────────────────── Terraform → architecture
test('Terraform resources become an architecture with vendor icons and references', () => {
  const out = terraformToDsl(TF);
  const doc = clean(out.dsl);
  assert.equal(doc.nodes.aws_lambda_function_api.meta.iconWord, 'aws-lambda');
  assert.equal(doc.nodes.aws_s3_bucket_assets.meta.iconWord, 'aws-s3');
  assert.equal(doc.nodes.aws_dynamodb_table_sessions.meta.iconWord, 'aws-dynamodb');
  assert.equal(doc.nodes.aws_apigatewayv2_api_http.meta.iconWord, 'aws-api-gateway');
  const edges = Object.values(doc.edges).map((e) => `${e.from.node}->${e.to.node}`);
  assert.ok(edges.includes('aws_lambda_function_api->aws_s3_bucket_assets'));
  assert.ok(edges.includes('aws_lambda_function_api->aws_iam_role_api'));
  assert.ok(edges.includes('aws_apigatewayv2_api_http->aws_lambda_function_api'));
  assert.ok(edges.includes('aws_cloudwatch_log_group_api->aws_lambda_function_api'),
    'an interpolated reference counts');
});

// ───────────────────────────────────────────── source → module graph
test('a source file becomes an import + declaration graph with call edges', () => {
  const src = `
import { readFile } from 'node:fs/promises';
import helper from './helper.js';
const cfg = require('config');

export function load(path) {
  return readFile(path);
}

export async function main() {
  const data = load('x');
  return transform(data);
}

function transform(data) {
  return helper(data);
}
`;
  const out = sourceToDsl(src);
  const doc = clean(out.dsl);
  const labels = Object.values(doc.nodes).map((n) => n.text);
  assert.ok(labels.includes('node:fs/promises'));
  assert.ok(labels.includes('./helper.js'));
  assert.ok(labels.includes('config'));
  assert.ok(labels.includes('main'));
  assert.ok(labels.includes('transform'));
  const edges = Object.values(doc.edges).map((e) => `${e.from.node}->${e.to.node}`);
  assert.ok(edges.includes('fn_main->fn_load'));
  assert.ok(edges.includes('fn_main->fn_transform'));
  assert.ok(out.notes.some((n) => /name-matched/.test(n)), 'the limitation is stated');
});

test('a Python file is read too', () => {
  const src = 'from os import path\nimport json\n\ndef load(p):\n    return json.load(p)\n\ndef main():\n    return load("x")\n';
  const doc = clean(sourceToDsl(src).dsl);
  const labels = Object.values(doc.nodes).map((n) => n.text);
  assert.ok(labels.includes('os'));
  assert.ok(labels.includes('json'));
  assert.ok(labels.includes('load'));
  const edges = Object.values(doc.edges).map((e) => `${e.from.node}->${e.to.node}`);
  assert.ok(edges.includes('fn_main->fn_load'));
});

// ───────────────────────────────────────────── the dispatcher
test('codeToDsl routes every format to a reader that produces clean source', () => {
  for (const [name, src] of Object.entries({ SQL, PRISMA, DJANGO, OPENAPI, COMPOSE, K8S, TF })) {
    const out = codeToDsl(src);
    const r = codeToDoc(out.dsl);
    assert.deepEqual(r.diagnostics.filter((d) => d.severity === 'error'), [], `${name}: ${out.dsl}`);
    assert.ok(Object.keys(r.doc.nodes).length >= 3, `${name} produced too few shapes`);
    assert.ok(out.notes.length >= 1, `${name} reported nothing about what it read`);
  }
});

test('the readers never throw on junk', () => {
  const junk = ['', '   ', '{{{', 'CREATE TABLE', 'model {', 'apiVersion:', 'services:', 'resource "x"'];
  for (const src of junk) {
    for (const kind of ['sql', 'prisma', 'django', 'openapi', 'compose', 'kubernetes', 'terraform', 'source']) {
      assert.doesNotThrow(() => codeToDsl(src, kind), `${kind} threw on ${JSON.stringify(src)}`);
    }
  }
});
