import test from 'node:test';
import assert from 'node:assert/strict';
import { specToImportedDiagram } from '../src/io/importVision.ts';
import {
  detectNodeShapeAndStyle,
  isDarkBannerText,
  isEdgeLabelWord,
  isWatermarkText,
} from '../src/io/visionPipeline.ts';

function createRgba(w, h, r = 255, g = 255, b = 255) {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const p = i * 4;
    buf[p] = r;
    buf[p + 1] = g;
    buf[p + 2] = b;
    buf[p + 3] = 255;
  }
  return buf;
}

function setPx(rgba, w, h, x, y, r, g, b) {
  const ix = Math.round(x);
  const iy = Math.round(y);
  if (ix < 0 || ix >= w || iy < 0 || iy >= h) return;
  const p = (iy * w + ix) * 4;
  rgba[p] = r;
  rgba[p + 1] = g;
  rgba[p + 2] = b;
  rgba[p + 3] = 255;
}

function drawLine(rgba, w, h, x0, y0, x1, y1, r, g, b) {
  const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1) * 2;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const x = x0 + (x1 - x0) * t;
    const y = y0 + (y1 - y0) * t;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        setPx(rgba, w, h, x + dx, y + dy, r, g, b);
      }
    }
  }
}

test('specToImportedDiagram renders flowchart shapes with styles instead of ? cloudTiles', () => {
  const spec = {
    title: 'Auth Flowchart',
    width: 1600,
    height: 1040,
    containers: [],
    nodes: [
      { id: 'user', text: 'User', shape: 'roundRect', style: { stroke: '#4A77A8', fill: '#FFFFFF', strokeWidth: 1.5 }, box: [100, 200, 160, 70] },
      { id: 'mfa', text: 'MFA Enabled?', shape: 'diamond', style: { stroke: '#C98A4B', fill: '#FFF8E7', strokeWidth: 1.5 }, box: [400, 200, 180, 100] },
      { id: 'done', text: 'Done', shape: 'pill', style: { stroke: '#33465A', fill: '#FFFFFF', strokeWidth: 1.5 }, box: [700, 200, 140, 60] },
      { id: 'plain', text: 'Create Session', box: [950, 200, 160, 64] },
    ],
    edges: [
      { from: 'user', to: 'mfa' },
      { from: 'mfa', to: 'done', label: 'No' },
      { from: 'mfa', to: 'plain', label: 'Yes' },
    ],
  };

  const diagram = specToImportedDiagram(spec);

  const user = diagram.nodes['user'];
  assert.equal(user.kind, 'process');
  assert.equal(user.w, 156);
  assert.equal(user.h, 64);
  assert.equal(user.text, 'User');
  assert.equal(user.image, undefined);
  assert.equal(user.style?.stroke, '#4A77A8');

  const mfa = diagram.nodes['mfa'];
  assert.equal(mfa.kind, 'decision');
  assert.equal(mfa.w, 156);
  assert.equal(mfa.h, 92);
  assert.equal(mfa.text, 'MFA Enabled?');
  assert.equal(mfa.image, undefined);
  assert.equal(mfa.style?.stroke, '#C98A4B');
  assert.equal(mfa.style?.fill, '#FFF8E7');

  const done = diagram.nodes['done'];
  assert.equal(done.kind, 'start');
  assert.equal(done.w, 156);
  assert.equal(done.h, 64);
  assert.equal(done.style?.color, '#1E293B');

  // Non-cloud flowchart node without explicit shape/icon defaults to 'process' (not '?' cloudTile)
  const plain = diagram.nodes['plain'];
  assert.equal(plain.kind, 'process');
  assert.equal(plain.text, 'Create Session');
  assert.equal(plain.image, undefined);
  assert.equal(diagram.warnings.length, 0);

  const colored = specToImportedDiagram({
    title: 'Colored edges',
    width: 800,
    height: 400,
    containers: [],
    nodes: [
      { id: 'a', text: 'Check?', shape: 'diamond', box: [80, 100, 150, 90] },
      { id: 'b', text: 'Allow', shape: 'roundRect', box: [340, 110, 150, 60] },
    ],
    edges: [
      { from: 'a', to: 'b', label: 'Yes', style: { stroke: '#166534', strokeWidth: 1.5, strokeStyle: 'solid' } },
    ],
  });
  assert.equal(colored.edges.edge_v_1.style?.stroke, '#166534');
  assert.equal(colored.edges.edge_v_1.style?.strokeWidth, 1.5);
  assert.equal(colored.edges.edge_v_1.label, 'Yes');
});

test('detectNodeShapeAndStyle detects diamond, roundRect, pill, and returns null for plain text', () => {
  const w = 400;
  const h = 300;

  // 1. Diamond: center (200, 150), half-width 80, half-height 50, cream fill #FFF8E7, amber border #C98A4B
  const diamondImg = createRgba(w, h, 255, 255, 255);
  for (let y = 100; y <= 200; y++) {
    const dy = Math.abs(y - 150) / 50;
    const xSpan = Math.round(80 * (1 - dy));
    for (let x = 200 - xSpan; x <= 200 + xSpan; x++) {
      setPx(diamondImg, w, h, x, y, 255, 248, 231);
    }
  }
  drawLine(diamondImg, w, h, 200, 100, 280, 150, 201, 138, 75);
  drawLine(diamondImg, w, h, 280, 150, 200, 200, 201, 138, 75);
  drawLine(diamondImg, w, h, 200, 200, 120, 150, 201, 138, 75);
  drawLine(diamondImg, w, h, 120, 150, 200, 100, 201, 138, 75);

  const dRes = detectNodeShapeAndStyle(diamondImg, w, h, [165, 140, 70, 20]);
  assert.ok(dRes, 'should detect diamond');
  assert.equal(dRes.shape, 'diamond');
  assert.equal(dRes.style.stroke, '#C98A4B');
  assert.equal(dRes.style.fill, '#FFF8E7');

  // 2. Box / RoundRect: [100, 100, 160, 64] with #4A77A8 border
  const boxImg = createRgba(w, h, 255, 255, 255);
  drawLine(boxImg, w, h, 110, 100, 250, 100, 74, 119, 168);
  drawLine(boxImg, w, h, 110, 164, 250, 164, 74, 119, 168);
  drawLine(boxImg, w, h, 100, 110, 100, 154, 74, 119, 168);
  drawLine(boxImg, w, h, 260, 110, 260, 154, 74, 119, 168);

  const bRes = detectNodeShapeAndStyle(boxImg, w, h, [145, 122, 70, 20]);
  assert.ok(bRes, 'should detect roundRect/box');
  assert.ok(bRes.shape === 'roundRect' || bRes.shape === 'box');
  assert.equal(bRes.style.stroke, '#4A77A8');
  assert.equal(bRes.style.fill, '#FFFFFF');

  // 3. Pill: [100, 100, 160, 60] with semicircle ends
  const pillImg = createRgba(w, h, 255, 255, 255);
  drawLine(pillImg, w, h, 130, 100, 230, 100, 51, 70, 90);
  drawLine(pillImg, w, h, 130, 160, 230, 160, 51, 70, 90);
  for (let a = 90; a <= 270; a += 2) {
    const rad = (a * Math.PI) / 180;
    const lx = 130 + 30 * Math.cos(rad);
    const ly = 130 + 30 * Math.sin(rad);
    const rx = 230 - 30 * Math.cos(rad);
    const ry = 130 + 30 * Math.sin(rad);
    for (let d = -1; d <= 1; d++) {
      setPx(pillImg, w, h, lx + d, ly, 51, 70, 90);
      setPx(pillImg, w, h, rx + d, ry, 51, 70, 90);
    }
  }
  const pRes = detectNodeShapeAndStyle(pillImg, w, h, [150, 120, 60, 20]);
  assert.ok(pRes, 'should detect pill');
  assert.equal(pRes.shape, 'pill');

  // 4. Plain white canvas -> null
  const plainImg = createRgba(w, h, 255, 255, 255);
  assert.equal(detectNodeShapeAndStyle(plainImg, w, h, [150, 120, 60, 20]), null);
});

test('watermark, dark top banner, and edge-label filters', () => {
  assert.equal(isWatermarkText('Made with Plota'), true);
  assert.equal(isWatermarkText('Plota'), true);
  assert.equal(isWatermarkText('Login Page'), false);

  assert.equal(isEdgeLabelWord('Yes'), true);
  assert.equal(isEdgeLabelWord('No'), true);
  assert.equal(isEdgeLabelWord('Retry'), true);
  assert.equal(isEdgeLabelWord('1,000 messages/sec'), true);
  assert.equal(isEdgeLabelWord('10 messages/sec'), true);
  assert.equal(isEdgeLabelWord('messages/sec'), true);
  assert.equal(isEdgeLabelWord('MFA Enabled?'), false);

  const w = 800;
  const h = 400;
  const img = createRgba(w, h, 255, 255, 255);
  for (let y = 0; y < 44; y++) {
    for (let x = 0; x < w; x++) {
      setPx(img, w, h, x, y, 11, 45, 72);
    }
  }
  assert.equal(isDarkBannerText(img, w, h, [25, 15, 60, 18]), true);
  assert.equal(isDarkBannerText(img, w, h, [25, 120, 60, 18]), false);
});

test('specToImportedDiagram preserves group frame badges, [x,y,w,h] bounds, and suggests legends by diagram type', () => {
  const iotSpec = {
    title: 'AWS IoT Edge',
    width: 1600,
    height: 1040,
    containers: [
      { id: 'edge', text: 'Edge', icon: 'aws-group-server-contents', box: [529, 84, 391, 865] },
      { id: 'aws_cloud', text: 'AWS Cloud', icon: 'aws-group-cloud-logo-dark', box: [1135, 84, 393, 786] },
    ],
    nodes: [
      { id: 'dev', text: 'Critical IoT Devices', icon: 'aws-iot-thing-freertos-device', box: [87, 344, 148, 164] },
      { id: 'gg', text: 'Greengrass Component', icon: 'aws-iot-greengrass-component', parent: 'edge', box: [659, 348, 148, 164] },
      { id: 'iot', text: 'AWS IoT Core', icon: 'aws-iot-core', parent: 'aws_cloud', box: [1248, 743, 148, 164] },
    ],
    edges: [
      { from: 'dev', to: 'gg', label: '1,000 messages/sec' },
      { from: 'gg', to: 'iot' },
    ],
  };

  const iotDiagram = specToImportedDiagram(iotSpec);
  assert.equal(iotDiagram.nodes.edge.w, 391);
  assert.equal(iotDiagram.nodes.edge.h, 865);
  assert.ok(iotDiagram.nodes.edge.image?.src.startsWith('data:image/svg+xml'));
  assert.ok(iotDiagram.nodes.aws_cloud.image?.src.startsWith('data:image/svg+xml'));
  assert.equal(iotDiagram.diagramType, 'iot-edge');
  assert.ok(Array.isArray(iotDiagram.legend) && iotDiagram.legend.length >= 3);

  const genericDiagram = specToImportedDiagram({
    title: 'Generic System',
    width: 1200,
    height: 800,
    containers: [],
    nodes: [
      { id: 'a', text: 'Service A', box: [100, 100, 156, 64] },
      { id: 'b', text: 'Service B', box: [400, 100, 156, 64] },
    ],
    edges: [{ from: 'a', to: 'b' }],
  });
  assert.equal(genericDiagram.diagramType, 'generic');
  assert.ok(Array.isArray(genericDiagram.legend) && genericDiagram.legend.length >= 3);
});

test('an untitled region ("Group N") does not turn a flowchart into a cloud diagram', () => {
  const diagram = specToImportedDiagram({
    title: 'Flow',
    width: 1600,
    height: 1040,
    containers: [{ id: 'group_1', text: 'Group 1', box: [20, 20, 1500, 980] }],
    nodes: [
      { id: 'a', text: 'Receive order', parent: 'group_1', box: [100, 100, 156, 64] },
      { id: 'b', text: 'Ship order', parent: 'group_1', box: [100, 300, 156, 64] },
    ],
    edges: [{ from: 'a', to: 'b' }],
  });
  assert.equal(diagram.nodes.a.kind, 'process');
  assert.equal(diagram.nodes.b.kind, 'process');
  assert.ok(!Object.values(diagram.nodes).some((n) => n.kind === 'cloudTile'));
});

test('isOcrNoise drops text read from icon artwork and keeps labels, acronyms, edge words and step numbers', async () => {
  const { isOcrNoise } = await import('../src/io/visionPipeline.ts');
  for (const noise of ['<=)', '7 ~—\\', 'nn S', 'Q ~\\', '~~']) assert.equal(isOcrNoise(noise), true, noise);
  for (const keep of ['S3 assets', 'WAF', 'AI', 'S3', 'EC2', 'API service', 'Yes', 'No', '12', 'Pack items']) {
    assert.equal(isOcrNoise(keep), false, keep);
  }
});
