import test from 'node:test';
import assert from 'node:assert/strict';

import { embedDocInPngBytes, extractEmbeddedDocFromImageBytes } from '../src/io/embeddedPayload.ts';
import { cloudMarkHit, rankBundled } from '../src/ai/iconSearch.ts';
import { snapMove } from '../src/engine/snap.ts';
import { critiqueDoc } from '../src/ai/critique.ts';
import { sqlDdlToDiagram, looksLikeSqlDdl } from '../src/io/importSqlDdl.ts';
import { THEME } from '../src/engine/theme.ts';

const createEmptyDoc = (title) => ({
  id: 'test-doc',
  title,
  width: 1200,
  height: 800,
  theme: THEME,
  nodes: {},
  edges: {},
});

// Minimal valid 1x1 PNG (8-byte signature + 25-byte IHDR + 12-byte IEND)
const MIN_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89,
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
  0xae, 0x42, 0x60, 0x82,
]);

test('PNG iTXt plota embedding round-trips losslessly', async () => {
  const doc = createEmptyDoc('Lossless Test');
  doc.nodes.n1 = { id: 'n1', kind: 'rectangle', x: 40, y: 50, w: 140, h: 64, text: 'API Gateway' };
  const embedded = embedDocInPngBytes(MIN_PNG, doc);
  assert.ok(embedded.length > MIN_PNG.length);
  const recovered = await extractEmbeddedDocFromImageBytes(embedded);
  assert.ok(recovered, 'should recover embedded Doc from PNG');
  assert.equal(recovered.nodes.n1.text, 'API Gateway');
  assert.equal(await extractEmbeddedDocFromImageBytes(MIN_PNG), null);
});

test('Cross-cloud synonym & typo expansion resolves icons', () => {
  const k8s = rankBundled('k8s', 5);
  assert.ok(k8s.length > 0, 'k8s should resolve via synonym');
  const lamda = cloudMarkHit('lamda');
  assert.ok(lamda, 'typo "lamda" should resolve to AWS Lambda');
  assert.match(lamda.name, /lambda/i);
  const vnet = cloudMarkHit('vnet');
  assert.ok(vnet, '"vnet" should resolve via cross-cloud synonym');
});

test('Equal-spacing snap centers box between two siblings and emits spacing guides', () => {
  const left = { id: 'a', kind: 'rectangle', x: 0, y: 100, w: 100, h: 60 };
  const right = { id: 'b', kind: 'rectangle', x: 300, y: 100, w: 100, h: 60 };
  // Gap between 100 and 300 is 200; a 100px box centered is at x=150 (50px gaps). Place at x=153.
  const res = snapMove({ x: 153, y: 100, w: 100, h: 60 }, [left, right], 10, false);
  assert.equal(res.dx, -3);
  assert.ok(res.guides.some((g) => g.kind === 'spacing' && g.label === '50'));
});

test('Semantic cloud architecture critique detects public-to-DB, missing WAF, and cross-region links', () => {
  const doc = createEmptyDoc('Arch Critique');
  doc.nodes = {
    r1: { id: 'r1', kind: 'group', x: 0, y: 0, w: 400, h: 300, text: 'us-east-1' },
    r2: { id: 'r2', kind: 'group', x: 500, y: 0, w: 400, h: 300, text: 'eu-west-1' },
    user: { id: 'user', kind: 'cloudTile', x: 10, y: 20, w: 100, h: 70, text: 'Public User' },
    ec2: { id: 'ec2', kind: 'cloudTile', x: 50, y: 120, w: 120, h: 70, text: 'EC2 Compute', parent: 'r1' },
    db: { id: 'db', kind: 'cloudTile', x: 200, y: 120, w: 120, h: 70, text: 'Amazon RDS', parent: 'r1' },
    db2: { id: 'db2', kind: 'cloudTile', x: 550, y: 120, w: 120, h: 70, text: 'Aurora DB', parent: 'r2' },
  };
  doc.edges = {
    e1: { id: 'e1', from: { node: 'user' }, to: { node: 'db' }, routing: 'orthogonal' },
    e2: { id: 'e2', from: { node: 'user' }, to: { node: 'ec2' }, routing: 'orthogonal' },
    e3: { id: 'e3', from: { node: 'db' }, to: { node: 'db2' }, routing: 'orthogonal', label: 'queries' },
  };
  const findings = critiqueDoc(doc);
  const rules = new Set(findings.map((f) => f.rule));
  assert.ok(rules.has('arch-public-db'), 'expected arch-public-db');
  assert.ok(rules.has('arch-missing-edge-waf'), 'expected arch-missing-edge-waf');
  assert.ok(rules.has('arch-cross-region-sync'), 'expected arch-cross-region-sync');
});

test('SQL DDL importer parses CREATE TABLE and FOREIGN KEY into ERD entities', () => {
  const sql = `
    CREATE TABLE users (
      id UUID PRIMARY KEY,
      email VARCHAR(255) UNIQUE NOT NULL
    );
    CREATE TABLE orders (
      id SERIAL PRIMARY KEY,
      user_id UUID REFERENCES users(id),
      total DECIMAL(10,2)
    );
  `;
  assert.equal(looksLikeSqlDdl(sql), true);
  const res = sqlDdlToDiagram(sql);
  assert.equal(res.ok, true);
  if (res.ok) {
    const nodes = Object.values(res.diagram.nodes);
    const edges = Object.values(res.diagram.edges);
    assert.equal(nodes.length, 2);
    assert.equal(nodes[0].kind, 'erdEntity');
    assert.equal(edges.length, 1);
    assert.equal(edges[0].label, 'user_id');
  }
});
