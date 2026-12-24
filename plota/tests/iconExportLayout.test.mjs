import assert from 'node:assert/strict';
import test from 'node:test';
import { iconExportLayout, iconLabelClipId } from '../src/io/iconExportLayout.ts';

test('reserves a non-overlapping label band below an exported icon', () => {
  const layout = iconExportLayout({ x: 20, y: 30, w: 92, h: 92 }, 11);

  assert.deepEqual(layout.graphic, { x: 24, y: 34, w: 84, h: 56 });
  assert.deepEqual(layout.label, { x: 20, y: 94, w: 92, h: 28 });
  assert.ok(layout.graphic.y + layout.graphic.h < layout.label.y);
});

test('keeps useful icon and label space for a compact node', () => {
  const layout = iconExportLayout({ x: 0, y: 0, w: 48, h: 48 }, 10);

  assert.ok(layout.graphic.w >= 4);
  assert.ok(layout.graphic.h >= 4);
  assert.ok(layout.label.h >= 16);
  assert.ok(layout.graphic.y + layout.graphic.h <= layout.label.y);
});

test('keeps tiny imported icon geometry inside bounds without overlap', () => {
  for (const height of [2, 16, 20, 24]) {
    const layout = iconExportLayout({ x: 0, y: 0, w: 24, h: height }, 10);
    assert.ok(layout.graphic.y >= 0);
    assert.ok(layout.label.y >= 0);
    assert.ok(layout.graphic.y + layout.graphic.h <= layout.label.y);
    assert.ok(layout.label.y + layout.label.h <= height);
  }
});

test('generates collision-free SVG clip IDs for lossy-safe node IDs', () => {
  const colon = iconLabelClipId('icon:a');
  const slash = iconLabelClipId('icon/a');

  assert.notEqual(colon, slash);
  assert.match(colon, /^[a-zA-Z_][a-zA-Z0-9_-]*$/);
  assert.match(slash, /^[a-zA-Z_][a-zA-Z0-9_-]*$/);
  assert.equal(iconLabelClipId('icon:a'), colon);
});