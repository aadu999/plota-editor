/**
 * Stencil geometry. Every stencil (and every core shape) has to produce valid,
 * non-degenerate SVG path data at a small node (80×48) and a large one
 * (600×400), and expose a text inset that is finite and positive.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { SHAPES, shapePath, shapeInset, defaultSize } from '../src/engine/shapes.ts';
import { STENCIL_CATEGORIES, STENCIL_KINDS, stencilDefaultStyle, isStencilKind } from '../src/stencils/catalog.ts';
import { readTable, defaultTable, tableGeometry, withRow, withCol, withoutRow, withoutCol, withCell, withColBoundary, tableFromRows, tableDecor } from '../src/stencils/table.ts';
import { compartments } from '../src/stencils/uml.ts';
import { attributeRows } from '../src/stencils/erd.ts';

/**
 * Path parser. Returns every point the pen visits. Stencil paths are required
 * to be absolute-only (pass `{ absolute: true }`); the older core shapes use
 * relative commands, which are tracked but not rejected.
 */
const ARGS = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

function parsePath(d, opt = {}) {
  const pts = [];
  const tokens = String(d).match(/[A-Za-z]|[-+]?(\d*\.\d+|\d+)(e[-+]?\d+)?/gi) ?? [];
  let i = 0, cx = 0, cy = 0, cmd = null, started = false;
  while (i < tokens.length) {
    const t = tokens[i];
    if (/^[A-Za-z]$/.test(t)) {
      cmd = t; i++;
      const up = cmd.toUpperCase();
      assert.ok(up in ARGS, `unsupported path command “${cmd}” in: ${d}`);
      if (opt.absolute) assert.equal(cmd, up, `relative path command “${cmd}” in: ${d}`);
      if (up === 'Z') { continue; }
      if (!started) assert.equal(up, 'M', `path must start with M: ${d}`);
      continue;
    }
    assert.ok(cmd, `numbers before any command in: ${d}`);
    const rel = cmd === cmd.toLowerCase();
    const up = cmd.toUpperCase();
    const n = ARGS[up];
    const nums = tokens.slice(i, i + n).map(Number);
    assert.equal(nums.length, n, `command ${cmd} is missing arguments in: ${d}`);
    nums.forEach((v) => assert.ok(Number.isFinite(v), `non-finite number in: ${d}`));
    i += n;
    const px = cx, py = cy;
    if (up === 'H') cx = rel ? cx + nums[0] : nums[0];
    else if (up === 'V') cy = rel ? cy + nums[0] : nums[0];
    else if (rel) { cx += nums[n - 2]; cy += nums[n - 1]; }
    else { cx = nums[n - 2]; cy = nums[n - 1]; }
    if (up === 'A') {
      if (opt.absolute) assert.ok(nums[0] > 0 && nums[1] > 0, `zero arc radius in: ${d}`);
      assert.ok(nums[3] === 0 || nums[3] === 1, `bad large-arc flag in: ${d}`);
      assert.ok(nums[4] === 0 || nums[4] === 1, `bad sweep flag in: ${d}`);
    }
    if (up === 'A' && Number.isFinite(px) && nums[0] > 0 && nums[1] > 0) {
      pts.push(...arcPoints(px, py, nums[0], nums[1], nums[2], nums[3], nums[4], cx, cy));
    }
    started = true;
    pts.push([cx, cy]);
    if (up === 'M') cmd = rel ? 'l' : 'L';   // implicit line-to for repeated pairs
  }
  return pts;
}

/** Sample an SVG elliptical arc so the bbox sees its bulge, not just its ends. */
function arcPoints(x0, y0, rx, ry, phiDeg, largeArc, sweep, x1, y1) {
  const phi = (phiDeg * Math.PI) / 180;
  const cos = Math.cos(phi), sin = Math.sin(phi);
  const dx2 = (x0 - x1) / 2, dy2 = (y0 - y1) / 2;
  const x1p = cos * dx2 + sin * dy2, y1p = -sin * dx2 + cos * dy2;
  let a = Math.abs(rx), b = Math.abs(ry);
  const lam = (x1p * x1p) / (a * a) + (y1p * y1p) / (b * b);
  if (lam > 1) { const k = Math.sqrt(lam); a *= k; b *= k; }
  const sq = Math.max(0, (a * a * b * b - a * a * y1p * y1p - b * b * x1p * x1p) /
    (a * a * y1p * y1p + b * b * x1p * x1p));
  const coef = (largeArc === sweep ? -1 : 1) * Math.sqrt(sq);
  const cxp = (coef * a * y1p) / b, cyp = (-coef * b * x1p) / a;
  const cx = cos * cxp - sin * cyp + (x0 + x1) / 2;
  const cy = sin * cxp + cos * cyp + (y0 + y1) / 2;
  const ang = (ux, uy, vx, vy) => {
    const d = (Math.hypot(ux, uy) * Math.hypot(vx, vy)) || 1;
    let t = Math.acos(Math.min(1, Math.max(-1, (ux * vx + uy * vy) / d)));
    if (ux * vy - uy * vx < 0) t = -t;
    return t;
  };
  const th0 = ang(1, 0, (x1p - cxp) / a, (y1p - cyp) / b);
  let dth = ang((x1p - cxp) / a, (y1p - cyp) / b, (-x1p - cxp) / a, (-y1p - cyp) / b);
  if (!sweep && dth > 0) dth -= 2 * Math.PI;
  if (sweep && dth < 0) dth += 2 * Math.PI;
  const out = [];
  for (let i = 0; i <= 12; i++) {
    const t = th0 + (dth * i) / 12;
    out.push([cx + a * Math.cos(t) * cos - b * Math.sin(t) * sin,
              cy + a * Math.cos(t) * sin + b * Math.sin(t) * cos]);
  }
  return out;
}

const bbox = (pts) => pts.reduce((b, [x, y]) => ({
  x0: Math.min(b.x0, x), y0: Math.min(b.y0, y),
  x1: Math.max(b.x1, x), y1: Math.max(b.y1, y),
}), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });

const SIZES = [
  { name: '80×48', r: { x: 17, y: 23, w: 80, h: 48 } },
  { name: '600×400', r: { x: -120, y: 60, w: 600, h: 400 } },
];

test('the stencil catalogue is complete and categorised', () => {
  assert.ok(STENCIL_KINDS.length >= 39, `expected the four libraries + table, got ${STENCIL_KINDS.length}`);
  const inCats = STENCIL_CATEGORIES.flatMap((c) => c.kinds);
  assert.deepEqual([...inCats].sort(), [...STENCIL_KINDS].sort());
  for (const k of STENCIL_KINDS) {
    assert.ok(SHAPES[k], `${k} is not in the shape registry`);
    assert.ok(isStencilKind(k));
    const st = stencilDefaultStyle(k);
    assert.ok(st && typeof st === 'object', `${k} has no default style`);
    const [w, h] = defaultSize(k);
    assert.ok(w > 8 && h > 8, `${k} has a silly default size`);
  }
  assert.equal(stencilDefaultStyle('process'), undefined);
});

for (const { name, r } of SIZES) {
  test(`every shape draws a valid, non-degenerate outline at ${name}`, () => {
    for (const kind of Object.keys(SHAPES)) {
      const d = shapePath(kind, r);
      if (kind === 'text') { assert.equal(d, ''); continue; }
      assert.ok(d.length > 4, `${kind}: empty path`);
      const pts = parsePath(d, { absolute: isStencilKind(kind) });
      assert.ok(pts.length >= 2, `${kind}: fewer than two points`);
      const b = bbox(pts);
      const w = b.x1 - b.x0, h = b.y1 - b.y0;
      // a lifeline and a sequence message are single strokes: one of their
      // two extents is zero by construction
      if (kind === 'lifeline' || kind === 'figLifeline') { assert.ok(h > 0); continue; }
      if (kind === 'figMsg') { assert.ok(w > 0); continue; }
      assert.ok(w > 1 && h > 1, `${kind}: degenerate bbox ${w}×${h} at ${name}`);
      // the outline stays in (or very near) the node box — no runaway geometry
      assert.ok(b.x0 >= r.x - r.w && b.x1 <= r.x + r.w * 2, `${kind}: outline escapes horizontally`);
      assert.ok(b.y0 >= r.y - r.h && b.y1 <= r.y + r.h * 2, `${kind}: outline escapes vertically`);
      // …and a stencil should actually use the box it was given. The BPMN
      // annotation is the one deliberate exception: its outline is an open
      // left bracket, so only its height spans the node.
      if (isStencilKind(kind)) {
        if (kind !== 'bpmnAnnotation') {
          assert.ok(w >= r.w * 0.4, `${kind}: only fills ${(w / r.w * 100) | 0}% of the width`);
        }
        assert.ok(h >= r.h * 0.4, `${kind}: only fills ${(h / r.h * 100) | 0}% of the height`);
      }
    }
  });

  test(`every decoration is valid SVG at ${name}`, () => {
    for (const kind of Object.keys(SHAPES)) {
      const def = SHAPES[kind];
      if (!def.decor) continue;
      const frag = def.decor(r);
      assert.equal(typeof frag, 'string');
      if (!frag) continue;
      // balanced, well-formed-enough markup
      const open = (frag.match(/</g) ?? []).length;
      const close = (frag.match(/>/g) ?? []).length;
      assert.equal(open, close, `${kind}: unbalanced decor markup`);
      assert.ok(!/NaN|Infinity|undefined/.test(frag), `${kind}: bad number in decor — ${frag.slice(0, 120)}`);
      for (const m of frag.matchAll(/ d="([^"]+)"/g)) {
        parsePath(m[1], { absolute: isStencilKind(kind) });
      }
    }
  });

  test(`every text inset is finite and usable at ${name}`, () => {
    for (const kind of Object.keys(SHAPES)) {
      const box = shapeInset(kind, r);
      for (const k of ['x', 'y', 'w', 'h']) {
        assert.ok(Number.isFinite(box[k]), `${kind}: inset.${k} is not finite`);
      }
      // core `lane` reserves a fixed 160px header and legitimately underflows
      // on a tiny node; every stencil has to survive both sizes.
      if (isStencilKind(kind)) {
        assert.ok(box.w > 0 && box.h > 0, `${kind}: empty inset ${box.w}×${box.h} at ${name}`);
      } else {
        assert.ok(Number.isFinite(box.w) && Number.isFinite(box.h));
      }
    }
  });
}

test('content-driven stencils follow the node body', () => {
  const r = { x: 0, y: 0, w: 240, h: 160 };
  const plain = compartments(r, 'a: int\nb: string');
  assert.equal(plain.opsY, null, 'no separator means no operations divider');
  assert.deepEqual(plain.attributes, ['a: int', 'b: string']);
  const split = compartments(r, 'a: int\n--\nrun()\nstop()');
  assert.ok(split.opsY !== null && split.opsY > r.y + split.nameH && split.opsY < r.y + r.h);
  assert.deepEqual(split.operations, ['run()', 'stop()']);
  // three attributes → two interior row lines under the header
  const rows = attributeRows(r, 'id\nname\nemail');
  assert.equal(rows.ys.length, 2);
  assert.ok(rows.headH > 0 && rows.headH < r.h);
  assert.equal(attributeRows(r, undefined).ys.length, 2, 'unresolved nodes fall back to three rows');
});

test('table model: normalisation, geometry and mutations', () => {
  const m = defaultTable(3, 2);
  assert.equal(m.cols, 3);
  assert.equal(m.cells.length, 2);
  assert.ok(Math.abs(m.colW.reduce((a, b) => a + b, 0) - 1) < 1e-9);

  const ragged = readTable({ meta: { table: { cols: 2, rows: 2, cells: [['a']], colW: [3, 1] } } });
  assert.deepEqual(ragged.cells, [['a', ''], ['', '']]);
  assert.ok(Math.abs(ragged.colW[0] - 0.75) < 1e-9);
  assert.deepEqual(readTable(undefined).cols, 3);
  assert.deepEqual(readTable({ meta: { table: 'nonsense' } }).rows, 3);

  const g = tableGeometry({ x: 10, y: 20, w: 400, h: 200 }, ragged);
  assert.equal(g.xs[0], 10);
  assert.equal(g.xs[g.xs.length - 1], 410);
  assert.equal(g.cell(0, 0).w, 300);
  assert.equal(g.cell(1, 1).y, 120);

  let t = withRow(withCol(m));
  assert.equal(t.cols, 4);
  assert.equal(t.rows, 3);
  assert.ok(Math.abs(t.colW.reduce((a, b) => a + b, 0) - 1) < 1e-9);
  t = withCell(t, 1, 2, 'hello');
  assert.equal(t.cells[1][2], 'hello');
  t = withoutCol(withoutRow(t));
  assert.equal(t.cols, 3);
  assert.equal(t.rows, 2);
  assert.ok(Math.abs(t.colW.reduce((a, b) => a + b, 0) - 1) < 1e-9);
  // a one-row, one-column table cannot be emptied
  const tiny = withoutCol(withoutCol(withoutRow(defaultTable(2, 2))));
  assert.equal(tiny.cols, 1);
  assert.equal(tiny.rows, 1);

  const moved = withColBoundary(defaultTable(2, 1), 0, 0.8);
  assert.ok(Math.abs(moved.colW[0] - 0.8) < 1e-9 && Math.abs(moved.colW[1] - 0.2) < 1e-9);
  // boundaries cannot collapse a column to nothing
  assert.ok(withColBoundary(defaultTable(2, 1), 0, 5).colW[1] >= 0.029);

  const fromRows = tableFromRows([['a', 'b'], ['c']]);
  assert.deepEqual(fromRows.cells, [['a', 'b'], ['c', '']]);
});

test('table decor escapes cell text and draws a grid', () => {
  const m = withCell(defaultTable(2, 2), 1, 0, '<script>&"x"');
  const frag = tableDecor({ x: 0, y: 0, w: 300, h: 100 }, m);
  assert.ok(!frag.includes('<script>'));
  assert.ok(frag.includes('&lt;script&gt;'));
  assert.ok(frag.includes('<rect'), 'header band');
  assert.match(frag, /<path d="M/);
});
