/**
 * The canvas camera and the ground it moves over.
 *
 * A zoom or pan used to change an SVG `transform` attribute, which Chrome
 * treats as a geometry change: every label on the chart was re-laid-out for
 * the new scale on every wheel step (~25 ms a frame on the 105-shape PHM
 * chart). The camera is now a CSS transform on an HTML box, the ground a CSS
 * background, and the screen-sized chrome is re-sized only once the view
 * settles. These tests pin the pure parts and the structure that keeps a view
 * step to that one property.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { cameraTransform, zoomAbout } from '../src/view/zoom.ts';
import { gridCss, gridGeometry, LIGHT_INK } from '../src/view/canvasBackground.ts';

const src = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('the camera is the translate-then-scale the SVG transform was', () => {
  assert.equal(cameraTransform({ x: 40, y: -12.5, zoom: 1.25 }), 'translate(40px, -12.5px) scale(1.25)');
  // a document point lands where the old attribute put it: x·zoom + view.x
  const v = zoomAbout({ x: 40, y: 40, zoom: 1 }, 2, { x: 300, y: 200 });
  const m = cameraTransform(v).match(/translate\(([-\d.]+)px, ([-\d.]+)px\) scale\(([-\d.]+)\)/);
  const [tx, ty, z] = m.slice(1).map(Number);
  assert.equal(100 * z + tx, 100 * v.zoom + v.x);
  assert.equal(100 * z + ty, 100 * v.zoom + v.y);
});

test('the dot ground is the same lattice the SVG pattern drew', () => {
  const g = gridGeometry('dots', 10, { x: 13, y: 7, zoom: 1 }, 1);
  const css = gridCss('dots', g, LIGHT_INK, 1);
  assert.equal(css.backgroundSize, `${g.pitchPx}px ${g.pitchPx}px`);
  assert.equal(css.backgroundPosition, `${g.phaseX}px ${g.phaseY}px`);
  assert.match(css.backgroundImage,
    new RegExp(`radial-gradient\\(circle at ${g.radiusPx}px ${g.radiusPx}px, ${LIGHT_INK.dot} ${g.radiusPx}px`));
});

test('the line ground puts a one-pixel rule on each tile edge, as the pattern stroke did', () => {
  const g = gridGeometry('lines', 10, { x: 13, y: 7, zoom: 1 }, 1);
  const css = gridCss('lines', g, LIGHT_INK, 1);
  // 1x: the stroke was centred half a pixel left of the phase, covering [phase-1, phase]
  assert.equal(css.backgroundPosition, `${g.phaseX - 1}px ${g.phaseY - 1}px, ${g.phaseX - 1}px ${g.phaseY - 1}px`);
  const hi = gridCss('lines', gridGeometry('lines', 10, { x: 13, y: 7, zoom: 1 }, 2), LIGHT_INK, 2);
  const g2 = gridGeometry('lines', 10, { x: 13, y: 7, zoom: 1 }, 2);
  assert.ok(hi.backgroundPosition.startsWith(`${g2.phaseX - 0.5}px`), '2x: centred on the phase');
  assert.match(css.backgroundImage, /linear-gradient\(to right, #DCE4EE 1px, transparent 1px\)/);
});

test('a view step changes the camera only: no SVG transform, no zoom-sized chrome mid-gesture', () => {
  const canvas = src('src/canvas/Canvas.tsx');
  assert.doesNotMatch(canvas, /transform=\{`translate\(\$\{view\.x\}/, 'the camera is back on an SVG attribute');
  assert.match(canvas, /className="dg-camera" style=\{\{ transform: camera \}\}/);
  // screen-sized chrome follows the settled zoom, never the live one
  const jsx = canvas.slice(canvas.indexOf('<div className="dg-camera"'), canvas.indexOf('<FloatingToolbar />'));
  assert.doesNotMatch(jsx, /view\.zoom/, 'an overlay is sized from the live zoom again');
  assert.match(jsx, /chromeZoom/);
  // the readouts follow the settled view
  for (const f of ['src/ui/Toolbar.tsx', 'src/ui/StatusBar.tsx', 'src/view/ViewToolbar.tsx', 'src/view/Minimap.tsx',
    'src/interact/GhostHandles.tsx', 'src/interact/FloatingToolbar.tsx', 'src/stencils/TableOverlay.tsx',
    'src/ai/NodeActions.tsx', 'src/ai/GhostPreview.tsx']) {
    assert.match(src(f), /useSettledView\(\)/, `${f} reads the live zoom`);
  }
});
