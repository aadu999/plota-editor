/**
 * Auto-fit text sizing — `src/style/labelGeometry.ts`.
 *
 * The solve is the single thing that decides how big a label is drawn, on the
 * canvas and in an exported file alike, so it is pinned here: it shrinks when
 * it must, grows only when asked to, never leaves the clamp, never disagrees
 * with itself, and always scales the title and the body by the same factor.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  labelGeometry, clearAutoFitCache, autoFitStats,
  AUTOFIT_MIN, AUTOFIT_MAX, AUTOFIT_STEP, DEFAULT_AUTOFIT,
} from '../src/style/labelGeometry.ts';
import { measureRuns } from '../src/style/richText.ts';

const LONG = 'Provisioning and assignment of device credentials to the airframe registry';
const SHORT = 'Go';
const BASE = { fontSize: 15.5, bodySize: 12.6, fontWeight: 700 };

const node = (w, h, text = LONG, body) => ({ kind: 'process', x: 0, y: 0, w, h, text, body });

test('the default mode is shrink', () => {
  assert.equal(DEFAULT_AUTOFIT, 'shrink');
  const small = node(120, 44);
  assert.equal(labelGeometry(small, BASE).autoFit, 'shrink');
  assert.equal(labelGeometry(small, { ...BASE, autoFit: 'off' }).autoFit, 'off');
});

test('a long string in a small box is shrunk below the authored size', () => {
  const small = node(120, 44);
  const off = labelGeometry(small, { ...BASE, autoFit: 'off' });
  const fit = labelGeometry(small, { ...BASE, autoFit: 'shrink' });
  assert.equal(off.titleSize, 15.5);
  assert.ok(fit.titleSize < off.titleSize, `${fit.titleSize} should be < ${off.titleSize}`);
  assert.ok(fit.autoFitScale < 1);
  assert.ok(fit.blockH < off.blockH);
});

test('shrink never grows text and is a no-op on a label that already fits', () => {
  const roomy = node(520, 220, SHORT);
  const g = labelGeometry(roomy, { ...BASE, autoFit: 'shrink' });
  assert.equal(g.autoFitScale, 1);
  assert.equal(g.titleSize, 15.5);
  assert.equal(g.bodySize, 12.6);
});

test('fit grows a short string in a big box', () => {
  const roomy = node(520, 220, SHORT);
  const shrink = labelGeometry(roomy, { ...BASE, autoFit: 'shrink' });
  const grow = labelGeometry(roomy, { ...BASE, autoFit: 'fit' });
  assert.ok(grow.titleSize > shrink.titleSize, `${grow.titleSize} should be > ${shrink.titleSize}`);
  assert.ok(grow.autoFitScale > 1);
});

test('the solved size never leaves the clamp', () => {
  // a huge box under `fit` cannot exceed AUTOFIT_MAX
  const huge = labelGeometry(node(4000, 3000, SHORT), { ...BASE, autoFit: 'fit' });
  assert.ok(huge.titleSize <= AUTOFIT_MAX + 1e-9, `${huge.titleSize} > ${AUTOFIT_MAX}`);
  // a box far too small for the text cannot go below AUTOFIT_MIN
  const tiny = labelGeometry(node(24, 14, LONG), { ...BASE, autoFit: 'shrink' });
  assert.ok(tiny.titleSize >= AUTOFIT_MIN - 1e-9, `${tiny.titleSize} < ${AUTOFIT_MIN}`);
  // and a per-node clamp is honoured in both directions
  const capped = labelGeometry(node(4000, 3000, SHORT), { ...BASE, autoFit: 'fit', autoFitMax: 20 });
  assert.ok(capped.titleSize <= 20 + 1e-9, `${capped.titleSize} > 20`);
  const floored = labelGeometry(node(24, 14, LONG), { ...BASE, autoFit: 'shrink', autoFitMin: 11 });
  assert.ok(floored.titleSize >= 11 - 1e-9, `${floored.titleSize} < 11`);
});

test('the solve is deterministic, cached or not', () => {
  const n = node(150, 60, LONG, 'a secondary descriptive line that also has to fit');
  clearAutoFitCache();
  const cold = labelGeometry(n, { ...BASE, autoFit: 'shrink' });
  assert.equal(autoFitStats.solves, 1);
  const warm = labelGeometry(n, { ...BASE, autoFit: 'shrink' });
  assert.equal(autoFitStats.hits, 1);
  assert.equal(warm.titleSize, cold.titleSize);
  clearAutoFitCache();
  const again = labelGeometry(n, { ...BASE, autoFit: 'shrink' });
  assert.equal(again.titleSize, cold.titleSize);
  assert.equal(again.bodySize, cold.bodySize);
  assert.equal(again.titleY, cold.titleY);
  // the size lands on the quantised ladder, so it cannot drift by float noise
  const steps = again.titleSize / AUTOFIT_STEP;
  assert.ok(Math.abs(steps - Math.round(steps)) < 1e-9, `${again.titleSize} is off the ladder`);
});

test('title and body keep their ratio through the solve', () => {
  const body = 'Aircraft and seat location, part compatibility, serial, and the work order reference';
  for (const [w, h] of [[300, 200], [200, 90], [140, 56], [110, 40]]) {
    for (const mode of ['shrink', 'fit']) {
      const g = labelGeometry(node(w, h, LONG, body), { ...BASE, autoFit: mode });
      assert.ok(
        Math.abs(g.bodySize / g.titleSize - 12.6 / 15.5) < 1e-9,
        `${w}x${h} ${mode}: ratio ${g.bodySize / g.titleSize}`,
      );
      assert.ok(Math.abs(g.titleSize / g.nominalTitleSize - g.autoFitScale) < 1e-9);
    }
  }
});

test('the solved block stays inside the shape', () => {
  const body = 'Aircraft and seat location, part compatibility, serial number and work order';
  for (const [w, h] of [[300, 200], [200, 90], [160, 64], [130, 48]]) {
    const n = node(w, h, LONG, body);
    const g = labelGeometry(n, { ...BASE, autoFit: 'shrink' });
    const trim = (line) => {
      const last = { ...line[line.length - 1] };
      last.text = last.text.replace(/\s+$/, '');
      return [...line.slice(0, -1), last];
    };
    // measured independently of the solver's own predicate: `measureRuns`
    // charges the inter-word gaps at the line's base weight where the wrapper
    // budgets them at the regular advance, so it over-estimates slightly —
    // one space of slack is allowed for that. The browser check in
    // scratch/af/verify.mjs asserts the real rendered `getBBox` extents.
    const slack = (size, bold) => size * (bold ? 0.585 : 0.552) * 1.5;
    for (const l of g.titleLines) {
      assert.ok(
        measureRuns(trim(l), g.titleSize, true, g.letterSpacing) <= g.box.w + slack(g.titleSize, true),
        `title line wider than the box at ${w}x${h}`,
      );
    }
    for (const l of g.bodyLines) {
      assert.ok(
        measureRuns(trim(l), g.bodySize, false, g.letterSpacing) <= g.box.w + slack(g.bodySize, false),
        `body line wider than the box at ${w}x${h}`,
      );
    }
    // vertically the block stays inside the node rectangle
    const top = g.titleY - g.titleSize;
    const bottom = g.titleY - g.titleSize + g.blockH;
    assert.ok(top >= n.y - 0.5, `block starts above the shape at ${w}x${h}`);
    assert.ok(bottom <= n.y + n.h + 0.5, `block ends below the shape at ${w}x${h}`);
  }
});

test('shrinking is live: the same label reflows as the box changes', () => {
  const sizes = [420, 340, 260, 200, 160, 130].map(
    (w) => labelGeometry(node(w, 60), { ...BASE, autoFit: 'shrink' }).titleSize,
  );
  // Greedy word wrap is not perfectly monotone — a slightly narrower box can
  // occasionally pack one word differently and buy back a single ladder step —
  // so the trend is asserted with a one-step tolerance rather than exactly.
  for (let i = 1; i < sizes.length; i++) {
    assert.ok(sizes[i] <= sizes[i - 1] + AUTOFIT_STEP, `size grew as the box shrank: ${sizes}`);
  }
  assert.ok(sizes[sizes.length - 1] < sizes[0]);
});

test('off is byte-identical to the pre-auto-fit behaviour', () => {
  const n = node(180, 84, 'Custody handoff', 'Packaging, tamper and Ready-for-Installation state');
  const g = labelGeometry(n, { ...BASE, autoFit: 'off' });
  assert.equal(g.titleSize, 15.5);
  assert.equal(g.bodySize, 12.6);
  assert.equal(g.autoFitScale, 1);
});

test('a label placed outside the shape is never resized', () => {
  const n = node(80, 40, LONG);
  for (const placement of ['border', 'outside']) {
    const g = labelGeometry(n, { ...BASE, autoFit: 'fit', labelPlacement: placement, labelSide: 's' });
    assert.equal(g.autoFitScale, 1);
    assert.equal(g.autoFit, 'off');
  }
});
