import test from 'node:test';
import assert from 'node:assert/strict';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { iacToDoc, looksLikeIac } from '../src/io/importIac.ts';
import { importClipboardDiagram } from '../src/io/importClipboard.ts';
import { solveVisionTopology } from '../src/io/visionTopology.ts';

test('Pillar 1: Mermaid linkStyle (indexed + default) applies stroke, width, and dashed style', () => {
  const res = mermaidToDoc(`flowchart LR
    A[Gateway] --> B[Validator]
    B --> C[Vault]
    linkStyle 0 stroke:#ef4444,stroke-width:3px,stroke-dasharray:4 4
    linkStyle default stroke:#0ea5e9,stroke-width:2px
  `);
  assert.ok(res.ok && res.doc);
  const edges = Object.values(res.doc.edges);
  assert.equal(edges.length, 2);
  const e0 = edges.find((e) => e.from.node === 'A' && e.to.node === 'B');
  const e1 = edges.find((e) => e.from.node === 'B' && e.to.node === 'C');
  assert.ok(e0 && e1);
  assert.equal(e0.style?.stroke, '#ef4444');
  assert.equal(e0.style?.strokeWidth, 3);
  assert.equal(e0.style?.strokeStyle, 'dashed');
  assert.equal(e1.style?.stroke, '#0ea5e9');
  assert.equal(e1.style?.strokeWidth, 2);
});

test('Pillar 2: Terraform HCL compiles into tiered AWS architecture diagram', async () => {
  const tf = `
resource "aws_cloudfront_distribution" "cdn" {
  origin { domain_name = aws_lb.api.dns_name }
}
resource "aws_lb" "api" {
  subnets = [aws_subnet.pub.id]
}
resource "aws_ecs_service" "worker" {
  load_balancer = aws_lb.api.arn
  environment = aws_db_instance.pg.endpoint
}
resource "aws_db_instance" "pg" {
  kms_key_id = aws_kms_key.main.arn
}
resource "aws_kms_key" "main" {}
  `;
  assert.equal(looksLikeIac(tf), true);
  const res = iacToDoc(tf, 'AWS Stack');
  assert.ok(res.ok && res.doc);
  assert.ok(Object.keys(res.doc.nodes).length >= 5);
  assert.ok(Object.keys(res.doc.edges).length >= 3);

  const clip = await importClipboardDiagram(tf);
  assert.ok(clip.ok);
  assert.equal(clip.source, 'iac');
});

test('Pillar 2: Docker Compose YAML compiles into tiered services + depends_on edges', () => {
  const compose = `
services:
  nginx:
    ports:
      - "80:80"
    depends_on:
      - api
  api:
    depends_on:
      - postgres
      - redis
  postgres:
    image: postgres:16
  redis:
    image: redis:7
  `;
  assert.equal(looksLikeIac(compose), true);
  const res = iacToDoc(compose, 'Compose Stack');
  assert.ok(res.ok && res.doc);
  assert.ok(Object.keys(res.doc.edges).length >= 3);
});

test('Pillar 3: Vision Connector Topology Solver chains L-bends, snaps ports, reverses arrowheads, and attaches labels', () => {
  const nodes = [
    { id: 'n1', x: 100, y: 100, w: 120, h: 60 },
    { id: 'n2', x: 360, y: 220, w: 120, h: 60 },
  ];
  // L-bend from n1 right face (224,130) -> (300,130) -> (300,250) -> n2 left face (356,250),
  // with arrowAt: 'end' on the n1-side segment (x2=224, y2=130) to test direction reversal (n2 -> n1).
  const segments = [
    { x1: 300, y1: 130, x2: 224, y2: 130, arrowAt: 'end' },
    { x1: 300, y1: 132, x2: 300, y2: 250 },
    { x1: 300, y1: 250, x2: 356, y2: 250 },
  ];
  const labels = [{ text: 'Pass', x: 250, y: 108, w: 36, h: 18 }];
  const solved = solveVisionTopology(nodes, segments, labels);
  assert.equal(solved.length, 1);
  assert.equal(solved[0].from, 'n2');
  assert.equal(solved[0].to, 'n1');
  assert.equal(solved[0].label, 'Pass');
  assert.equal(solved[0].points.length, 4);
});
