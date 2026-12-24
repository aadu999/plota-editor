// Repository → repo model → diagram set: the analyzer on the synthetic
// fixture repos (tests/fixtures/repos/*), the generators, the local renderer
// and `plota analyze` end to end.
import assert from 'node:assert/strict';
import test, { before } from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanDirectory } from '../src/repo/scan.ts';
import { analyzeRepo, repoDiagrams, renderRepoDiagram, lintDoc, normalizeModel, memoryFiles, parseKinds, archToMermaid } from '../src/repo/index.ts';
import { loadAwsArt } from '../src/assets/icons/awsArtStore.ts';
import { runCli } from '../src/cli/index.ts';
import { resolveIcon } from '../src/dsl/icons.ts';

const REPOS = new URL('./fixtures/repos/', import.meta.url).pathname;
const models = {};
const analyze = (name) => (models[name] ??= (() => { const s = scanDirectory(join(REPOS, name)); return analyzeRepo(s, { allPaths: s.allPaths, defaultName: name }); })());
const FIXTURES = readdirSync(REPOS).sort();
before(async () => { await loadAwsArt(); });

const rel = (m, from, to) => m.relations.find((r) => r.from === from && r.to === to);
const link = (m, from, to) => m.cloud.links.find((l) => l.from === from && l.to === to);
const res = (m, id) => m.cloud.resources.find((r) => r.id === id);

test('node + postgres + redis compose app: services, env-URL links, routes, ERD, CI', () => {
  const m = analyze('node-compose');
  assert.deepEqual(m.compose.services.map((s) => s.name), ['proxy', 'api', 'worker', 'db', 'cache']);
  assert.equal(m.components.find((c) => c.id === 'svc-db').type, 'database');
  assert.equal(m.components.find((c) => c.id === 'svc-api').tech, 'TypeScript / Express', 'the compose build context is the api package');
  const sql = rel(m, 'svc-api', 'svc-db');
  assert.equal(sql.label, 'SQL', 'DATABASE_URL names the db host');
  assert.deepEqual(sql.evidence[0], { file: 'docker-compose.yml', line: 15 }, 'the api service\'s DATABASE_URL line');
  assert.equal(rel(m, 'svc-api', 'svc-cache').label, 'cache');
  assert.ok(rel(m, 'svc-api', 'ext-stripe'), 'stripe dependency and api.stripe.com are one external system');
  assert.equal(m.components.filter((c) => /stripe/i.test(c.name)).length, 1);
  const post = m.routes.find((r) => r.method === 'POST' && r.path === '/orders');
  assert.ok(post, 'router mounted at /orders');
  assert.deepEqual(new Set(post.touches), new Set(['svc-db', 'ext-stripe']));
  assert.deepEqual(m.routes.find((r) => r.path === '/orders/:id').touches.sort(), ['svc-cache', 'svc-db']);
  assert.deepEqual(m.data.entities.map((e) => e.name), ['customers', 'orders', 'order_items']);
  assert.ok(m.data.relations.some((r) => r.from === 'orders' && r.to === 'customers' && r.cardinality === 'n-1'));
  const ci = m.ci.pipelines[0];
  assert.deepEqual(ci.jobs.map((j) => [j.id, j.needs, j.deploys ?? null]), [['test', [], null], ['build', ['test'], 'Container registry'], ['deploy', ['build'], 'Kubernetes']]);
  assert.deepEqual(repoDiagrams(m).map((d) => d.id), ['context', 'docker', 'flow', 'sequence', 'erd', 'ci']);
});

test('Terraform AWS serverless: frames, merged subnets, wiring as edges, IAM left out', () => {
  const m = analyze('tf-aws-serverless');
  assert.equal(res(m, 'region-aws').name, 'eu-west-1', 'region from var.region default');
  assert.equal(res(m, 'aws_subnet.private_a').service, 'Private subnets', 'private_a and private_b are one frame');
  assert.equal(res(m, 'aws_subnet.private_b'), undefined);
  assert.equal(res(m, 'aws_lambda_function.create_order').parent, 'aws_subnet.private_a', 'vpc_config subnet_ids');
  assert.equal(res(m, 'aws_subnet.private_a').parent, 'aws_vpc.main');
  assert.equal(res(m, 'aws_cloudfront_distribution.site').parent, undefined, 'CloudFront is global');
  assert.ok(!m.cloud.resources.some((r) => /iam_role|security_group|log_group|event_source_mapping|integration|route\./.test(r.id)));
  assert.equal(link(m, 'aws_apigatewayv2_api.http', 'aws_lambda_function.create_order').label, 'invoke');
  assert.ok(link(m, 'aws_sqs_queue.order_events', 'aws_lambda_function.send_receipt'), 'event source mapping: queue → function');
  assert.equal(link(m, 'aws_lambda_function.create_order', 'aws_sqs_queue.order_events').label, 'publish');
  assert.ok(link(m, 'aws_lambda_function.send_receipt', 'aws_s3_bucket.receipts'), 'env BUCKET reads as function → bucket');
  assert.equal(link(m, 'aws_cloudfront_distribution.site', 'aws_s3_bucket.site').label, 'origin');
  const tf = readFileSync(join(REPOS, 'tf-aws-serverless/infra/main.tf'), 'utf8').split('\n');
  const ev = res(m, 'aws_dynamodb_table.orders').evidence[0];
  assert.match(tf[ev.line - 1], /resource "aws_dynamodb_table" "orders"/, 'evidence points at the resource line');
});

test('Bicep on Azure: web/function app by kind, subnet frame, references as links', () => {
  const m = analyze('bicep-azure');
  assert.equal(res(m, 'bicep:web').service, 'App Service');
  assert.equal(res(m, 'bicep:func').service, 'Azure Functions');
  assert.equal(res(m, 'bicep:web').parent, 'bicep:appSubnet');
  assert.equal(res(m, 'bicep:appSubnet').parent, 'bicep:vnet');
  assert.ok(!m.cloud.resources.some((r) => r.id === 'bicep:plan'), 'the App Service plan is not drawn');
  for (const [a, b] of [['bicep:web', 'bicep:cosmos'], ['bicep:web', 'bicep:vault'], ['bicep:func', 'bicep:bus'], ['bicep:func', 'bicep:storage']]) assert.ok(link(m, a, b), `${a} → ${b}`);
  assert.equal(m.ci.pipelines[0].provider, 'gitlab');
  assert.deepEqual(m.ci.pipelines[0].jobs.find((j) => j.id === 'deploy').needs, ['lint'], 'stage order when needs is absent');
});

test('Kubernetes manifests: selectors, ingress backends, env URLs, config and autoscaling', () => {
  const m = analyze('k8s-app');
  const L = (a, b) => m.k8s.links.find((l) => l.from === a && l.to === b);
  assert.equal(L('k8s-service-shop-api', 'k8s-deployment-shop-api').label, 'selects');
  assert.ok(L('k8s-ingress-shop-shop', 'k8s-service-shop-web') && L('k8s-ingress-shop-shop', 'k8s-service-shop-api'));
  assert.ok(L('k8s-deployment-shop-web', 'k8s-service-shop-api'), 'API_URL names api.shop.svc');
  assert.ok(L('k8s-horizontalpodautoscaler-shop-api', 'k8s-deployment-shop-api'));
  assert.ok(!L('k8s-horizontalpodautoscaler-shop-api', 'k8s-service-shop-api'), 'an HPA targets the workload, not the Service');
  assert.ok(!L('k8s-statefulset-shop-postgres', 'k8s-service-shop-postgres'), 'serviceName is not a backend');
  assert.ok(L('k8s-deployment-shop-api', 'k8s-secret-shop-db-credentials'));
  assert.ok(rel(m, 'k8s-deployment-shop-web', 'k8s-deployment-shop-api'), 'component level: web calls api');
  assert.equal(m.components.find((c) => c.name === 'postgres').type, 'database');
});

test('Django app: models, foreign keys, urls → views → stores, settings engine', () => {
  const m = analyze('django-app');
  assert.deepEqual(m.data.entities.map((e) => e.name).sort(), ['Category', 'Order', 'OrderLine', 'Product']);
  assert.ok(m.data.relations.some((r) => r.from === 'OrderLine' && r.to === 'Product'), '"catalog.Product" string reference');
  assert.ok(m.components.some((c) => c.tech === 'PostgreSQL'), 'ENGINE django.db.backends.postgresql');
  const orders = m.routes.find((r) => r.path === '/orders/');
  assert.ok(orders.touches.some((t) => /paymentprovider/.test(t)), 'the view calls the payment API');
  assert.ok(m.summary.entryPoints.some((e) => e.name === 'manage.py'));
});

test('monorepo: workspaces, import graph, CDK, Prisma, Fastify', () => {
  const m = analyze('monorepo');
  assert.ok(m.modules.edges.some((e) => e.from === 'mod-apps-web' && e.to === 'mod-packages-ui'));
  assert.ok(m.modules.edges.some((e) => e.from === 'mod-packages-ui' && e.to === 'mod-packages-core'));
  assert.equal(m.components.find((c) => c.id === 'app-ui').type, 'library', 'a component package is not a web app');
  assert.equal(m.components.find((c) => c.id === 'app-web').type, 'web');
  assert.equal(link(m, 'cdk:InvoiceEvents', 'cdk:PostToLedger').label, 'invoke', 'addEventSource(new SqsEventSource(queue))');
  assert.ok(link(m, 'cdk:PostToLedger', 'cdk:Ledger'), 'table.grantWriteData(fn)');
  assert.ok(link(m, 'cdk:ReportsApi', 'cdk:Reports'), 'LambdaRestApi handler');
  assert.deepEqual(m.data.entities.map((e) => e.name), ['Customer', 'Invoice', 'LineItem']);
  assert.ok(m.data.entities.find((e) => e.name === 'Invoice').attributes.includes('FK customerId: String'));
  assert.ok(m.routes.find((r) => r.method === 'POST' && r.path === '/invoices').touches.includes('ext-sqs'));
});

test('GCP Terraform and SAM: subscriptions and S3 events become edges', () => {
  const g = analyze('gcp-run');
  assert.ok(link(g, 'google_pubsub_topic.events', 'google_cloud_run_v2_service.indexer'));
  assert.equal(link(g, 'google_cloud_run_v2_service.api', 'google_sql_database_instance.main').label, 'SQL');
  const s = analyze('sam-app');
  assert.ok(link(s, 'UploadsBucket', 'ThumbnailFunction'), 'S3 event source');
  assert.ok(link(s, 'ServerlessImplicitApi', 'ListFunction'), 'implicit HttpApi');
  assert.ok(link(s, 'ThumbnailFunction', 'ThumbnailsTable'));
});

test('every claim carries evidence that exists in the fixture', () => {
  for (const name of FIXTURES) {
    const m = analyze(name);
    const items = [...m.components, ...m.relations, ...m.cloud.resources, ...m.cloud.links, ...m.k8s.resources, ...m.data.entities, ...m.routes];
    for (const it of items) {
      assert.ok(it.evidence.length, `${name}: ${it.id ?? it.name ?? `${it.from}→${it.to}`} has evidence`);
      for (const e of it.evidence) {
        const p = join(REPOS, name, e.file);
        assert.ok(existsSync(p), `${name}: ${e.file} exists`);
        if (e.line) assert.ok(e.line <= readFileSync(p, 'utf8').split('\n').length, `${name}: ${e.file}:${e.line} is a real line`);
      }
    }
  }
});

test('every generated diagram renders without overlaps, with short labels and the right provider icons', () => {
  for (const name of FIXTURES) {
    for (const d of repoDiagrams(analyze(name))) {
      const r = renderRepoDiagram(d);
      const lint = lintDoc(r.doc);
      assert.ok(lint.feasible, `${name}/${d.id}: no overlaps or shapes outside frames (${JSON.stringify(lint)})`);
      assert.ok(lint.score < 15, `${name}/${d.id}: score ${lint.score}`);
      if (d.tool === 'create_architecture_spec') {
        for (const n of d.args.nodes) assert.ok(n.text.split(' ').length <= 6 && n.text.length <= 40, `${name}/${d.id}: label "${n.text}"`);
        for (const e of d.args.edges) assert.ok(!e.label || e.label.length <= 14, `${name}/${d.id}: edge label "${e.label}"`);
        assert.ok(d.args.nodes.some((n) => n.notes?.some((x) => /Evidence:/.test(x.body ?? ''))), `${name}/${d.id}: notes cite evidence`);
      }
      if (d.kind === 'cloud') {
        const vendor = d.id.replace('cloud-', '');
        const tiles = Object.values(r.doc.nodes).filter((n) => n.kind === 'cloudTile' && n.meta?.iconWord && n.meta.iconWord !== 'users');
        assert.ok(tiles.length >= 3, `${name}/${d.id}: vendor tiles`);
        for (const n of tiles) {
          assert.ok(n.image?.src, `${name}/${d.id}: ${n.id} carries its mark`);
          assert.ok(resolveIcon(n.meta.iconWord)?.id.startsWith(`cloud:${vendor}-`), `${name}/${d.id}: ${n.meta.iconWord} is a real ${vendor} mark`);
        }
      }
    }
  }
});

test('the model an agent sends is filled out; kinds parse; bootstrap Mermaid stays a flowchart', () => {
  const m = normalizeModel({ name: 'x', components: [{ id: 'a', name: 'API', type: 'service', evidence: ['src/a.ts:3'] }], relations: [{ from: 'a', to: 'b' }] });
  assert.deepEqual(m.components[0].evidence, [{ file: 'src/a.ts', line: 3 }]);
  assert.equal(m.compose.services.length, 0);
  assert.equal(normalizeModel({ model: { name: 'wrapped' }, diagrams: [] }).name, 'wrapped', 'analyze --json output is accepted');
  assert.deepEqual(parseKinds('c4,aws,compose'), ['context', 'cloud', 'docker']);
  assert.throws(() => parseKinds('nope'), /unknown diagram kind/);
  const ctx = repoDiagrams(analyze('node-compose'), ['context'])[0];
  assert.match(archToMermaid(ctx.args), /^---\ntitle: .*\n---\nflowchart LR\n/);
  const mem = analyzeRepo(memoryFiles({ 'docker-compose.yml': 'services:\n  web:\n    image: nginx\n    ports: ["80:80"]\n' }));
  assert.equal(mem.compose.services[0].name, 'web');
});

test('the scanner respects .gitignore and skips dependency folders', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plota-scan-'));
  const put = (p, t) => { mkdirSync(join(dir, p, '..'), { recursive: true }); writeFileSync(join(dir, p), t); };
  put('.gitignore', 'generated/\n*.secret.json\n!keep.secret.json\n');
  put('src/a.ts', 'export const a = 1;\n');
  put('generated/b.ts', 'export const b = 1;\n');
  put('node_modules/x/index.js', 'module.exports = 1;\n');
  put('x.secret.json', '{}');
  put('keep.secret.json', '{}');
  const s = scanDirectory(dir);
  assert.deepEqual(s.paths, ['keep.secret.json', 'src/a.ts']);
});

test('plota analyze: writes one file set per diagram, the model and the index; deterministic; --json; usage errors', async () => {
  const out = mkdtempSync(join(tmpdir(), 'plota-analyze-'));
  const r = await runCli(['analyze', join(REPOS, 'tf-aws-serverless'), '-o', out, '--format', 'svg,html']);
  assert.equal(r.code, 0, r.stderr);
  for (const f of ['cloud-aws.diagram.json', 'cloud-aws.svg', 'cloud-aws.html', 'cloud-aws.plota', 'sequence.mmd', 'repo-model.json', 'README.md']) assert.ok(existsSync(join(out, f)), f);
  assert.match(readFileSync(join(out, 'cloud-aws.svg'), 'utf8'), /Create order/);
  assert.match(readFileSync(join(out, 'README.md'), 'utf8'), /\| AWS architecture \(eu-west-1\) \|/);
  const first = readFileSync(join(out, 'cloud-aws.diagram.json'), 'utf8');
  const again = await runCli(['analyze', join(REPOS, 'tf-aws-serverless'), '-o', out, '--kinds', 'cloud']);
  assert.equal(again.code, 0);
  assert.equal(readFileSync(join(out, 'cloud-aws.diagram.json'), 'utf8'), first, 'the same repository gives the same file');
  const j = JSON.parse((await runCli(['analyze', join(REPOS, 'bicep-azure'), '--json', '--kinds', 'cloud'])).stdout);
  assert.equal(j.diagrams[0].call.tool, 'create_architecture_spec');
  assert.equal(j.model.schema, 'plota.repo-model/1');
  const modelFile = join(out, 'm.json');
  writeFileSync(modelFile, JSON.stringify(j));
  const fromModel = await runCli(['analyze', '--model', modelFile, '-o', join(out, 'm'), '--json']);
  assert.equal(JSON.parse(fromModel.stdout).diagrams[0].id, 'cloud-azure', 'redraw from the --json output');
  assert.equal((await runCli(['analyze', '.', '--kinds', 'nope'])).code, 2);
  assert.equal((await runCli(['analyze', '.', '--format', 'pdf'])).code, 2);
  assert.equal((await runCli(['analyze', join(out, 'missing')])).code, 1);
  const boot = await runCli(['bootstrap', join(REPOS, 'node-compose')]);
  assert.match(boot.stdout, /flowchart LR/);
  assert.match(boot.stdout, /PostgreSQL/);
});
