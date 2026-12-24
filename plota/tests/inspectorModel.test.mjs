/**
 * The Inspector's structure, asserted.
 *
 * ### What this file is guarding against, measured
 *
 * Before `src/ui/inspectorModel.ts` existed the panel was 29 hand-written
 * `<Section>` blocks across `src/ui/Inspector.tsx` and
 * `src/style/StyleSections.tsx`, and nothing anywhere related them to
 * `NodeStyle` / `EdgeStyle`. Three defects that were live in that tree:
 *
 *   • `grep -rn fillGradient src/ui src/style` → 0 hits, while
 *     `src/colour/gradient.ts` had a complete, parity-tested gradient
 *     implementation. The feature existed and was unreachable.
 *   • `shadow`, `opacity`, `bodySize`, `bodyInDecor`, `iconOnly`, `autoFitMin`,
 *     `autoFitMax` (node) and `opacity` (edge) had no control either.
 *   • `fontSize`, `fontWeight`, `color` and `align` each had *two* controls in
 *     different sections; `bus` was rendered twice in one edge section.
 *
 * The reachability test below is the anti-drift guarantee: it fails if any
 * style property loses its control, and it fails if any property gains a
 * second one. Both directions matter — the first is how gradient went missing,
 * the second is how the panel became 29 headings.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  INSPECTOR_GROUPS, INSPECTOR_CONTROLS, NODE_STYLE_KEYS, EDGE_STYLE_KEYS,
  groupsForScope, groupsForSelection, controlsInGroup, hasAdvanced, ownerOf, panelTitle,
  readFill, fillPatch, changeFillKind, fillSwatch, shade, gradientPreviewCss,
  addStop, removeStop, setStop, FILL_KINDS,
  readBorders, bordersPatch, setBorderSide, toggleBorderSide, setAllSides,
  litSides, uniformSide, sameOnAllSides, bordersSupported, bordersDisabledReason,
  bordersSummary, ACCENT_LEFT, ACCENT_LEFT_LABEL, BORDER_NEW_WIDTH, BORDER_LINE_STYLES,
  BORDER_PROBE_RECT, NO_BORDERS, resetNodeStylePatch, unifySides,
} from '../src/ui/inspectorModel.ts';
import { flatten, gradientId, isGradientRef, normaliseGradient } from '../src/colour/gradient.ts';
import { borderSegments } from '../src/style/borderGeometry.ts';
import { shapePath } from '../src/engine/shapes.ts';
import { BORDER_SIDES } from '../src/engine/types.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// ───────────────────────────────────────────── reachability (the guarantee)
test('every NodeStyle property is owned by exactly one control', () => {
  for (const key of NODE_STYLE_KEYS) {
    const owners = INSPECTOR_CONTROLS.filter((c) => c.target === 'nodeStyle' && c.props.includes(key));
    assert.equal(owners.length, 1,
      `NodeStyle.${key} is reachable through ${owners.length} controls (${owners.map((o) => o.id).join(', ') || 'none'}); it must be exactly 1`);
  }
});

test('every EdgeStyle property is owned by exactly one control', () => {
  for (const key of EDGE_STYLE_KEYS) {
    const owners = INSPECTOR_CONTROLS.filter((c) => c.target === 'edgeStyle' && c.props.includes(key));
    assert.equal(owners.length, 1,
      `EdgeStyle.${key} is reachable through ${owners.length} controls (${owners.map((o) => o.id).join(', ') || 'none'}); it must be exactly 1`);
  }
});

test('no control claims a style property that does not exist on the interface', () => {
  const node = new Set(NODE_STYLE_KEYS);
  const edge = new Set(EDGE_STYLE_KEYS);
  for (const c of INSPECTOR_CONTROLS) {
    if (c.target === 'nodeStyle') for (const p of c.props) assert.ok(node.has(p), `${c.id} claims unknown NodeStyle.${p}`);
    if (c.target === 'edgeStyle') for (const p of c.props) assert.ok(edge.has(p), `${c.id} claims unknown EdgeStyle.${p}`);
  }
});

test('the gradient properties are reachable, and through the same control as the flat fill', () => {
  // The user's report was "i do not see options for gradient fill". This is
  // that report turned into a permanent assertion.
  const owner = ownerOf('nodeStyle', 'fillGradient');
  assert.ok(owner, 'NodeStyle.fillGradient has no control');
  for (const p of ['fill', 'fillFlat', 'fillOpacity']) {
    assert.equal(ownerOf('nodeStyle', p).id, owner.id,
      `${p} must be edited by the same control as fillGradient — flat and gradient are one choice`);
  }
  assert.equal(owner.tier, 'common', 'fill is a daily control, not one behind a More disclosure');
});

// ───────────────────────────────────────────── structural sanity
test('control ids are unique', () => {
  const seen = new Set();
  for (const c of INSPECTOR_CONTROLS) {
    assert.ok(!seen.has(c.id), `duplicate control id ${c.id}`);
    seen.add(c.id);
  }
});

test('no control appears in two groups', () => {
  const byId = new Map();
  for (const c of INSPECTOR_CONTROLS) {
    const prev = byId.get(c.id);
    assert.ok(prev === undefined || prev === c.group, `${c.id} is in both ${prev} and ${c.group}`);
    byId.set(c.id, c.group);
  }
});

test('every control belongs to a declared group', () => {
  const groups = new Set(INSPECTOR_GROUPS.map((g) => g.id));
  for (const c of INSPECTOR_CONTROLS) assert.ok(groups.has(c.group), `${c.id} is in unknown group ${c.group}`);
});

test('every group has a non-empty label and at least one control', () => {
  for (const g of INSPECTOR_GROUPS) {
    assert.equal(typeof g.label, 'string');
    assert.ok(g.label.trim().length > 0, `group ${g.id} has an empty label`);
    assert.ok(controlsInGroup(g.id).length > 0, `group ${g.id} is empty — an empty heading is pure scan cost`);
  }
});

test('group ids are unique and every group declares a known scope', () => {
  const seen = new Set();
  for (const g of INSPECTOR_GROUPS) {
    assert.ok(!seen.has(g.id), `duplicate group id ${g.id}`);
    seen.add(g.id);
    assert.ok(['doc', 'node', 'edge'].includes(g.scope), `${g.id} has scope ${g.scope}`);
  }
});

test('every group opens with something visible — no group is advanced-only', () => {
  // A group whose contents are all behind "More" costs a heading and shows
  // nothing when opened. That is precisely the 29-heading failure mode.
  for (const g of INSPECTOR_GROUPS) {
    assert.ok(controlsInGroup(g.id, 'common').length > 0,
      `group ${g.id} has no common control — it would open empty`);
  }
});

test('the always-visible surface stays small', () => {
  // The complaint was scan cost. Cap what a scope shows before any disclosure
  // is opened, so a future edit cannot quietly reintroduce a 29-heading wall.
  for (const scope of ['doc', 'node', 'edge']) {
    const groups = groupsForScope(scope);
    assert.ok(groups.length <= 7, `${scope} shows ${groups.length} groups`);
    const common = groups.reduce((n, g) => n + controlsInGroup(g.id, 'common').length, 0);
    assert.ok(common <= 20, `${scope} shows ${common} controls before any More is opened`);
  }
});

// ───────────────────────────────────────────── selection routing
test('groupsForSelection routes each selection state', () => {
  assert.deepEqual(groupsForSelection({ nodes: 0, edges: 0 }).map((g) => g.id), groupsForScope('doc').map((g) => g.id));
  assert.deepEqual(groupsForSelection({ nodes: 1, edges: 0 }).map((g) => g.id), groupsForScope('node').map((g) => g.id));
  assert.deepEqual(groupsForSelection({ nodes: 0, edges: 3 }).map((g) => g.id), groupsForScope('edge').map((g) => g.id));
  assert.deepEqual(
    groupsForSelection({ nodes: 2, edges: 2 }).map((g) => g.id),
    [...groupsForScope('node'), ...groupsForScope('edge')].map((g) => g.id),
  );
});

test('a mixed selection never shows document-only groups', () => {
  const ids = groupsForSelection({ nodes: 1, edges: 1 }).map((g) => g.id);
  assert.ok(!ids.some((id) => id.startsWith('doc.')), 'document settings leaked into a shape selection');
});

test('panelTitle names every selection state', () => {
  assert.equal(panelTitle({ nodes: 0, edges: 0 }), 'Document');
  assert.equal(panelTitle({ nodes: 1, edges: 0 }), 'Node');
  assert.equal(panelTitle({ nodes: 4, edges: 0 }), 'Nodes');
  assert.equal(panelTitle({ nodes: 0, edges: 1 }), 'Edge');
  assert.equal(panelTitle({ nodes: 0, edges: 2 }), 'Edges');
  assert.equal(panelTitle({ nodes: 2, edges: 1 }), 'Selection');
});

test('hasAdvanced reports whether a group needs a More affordance', () => {
  assert.equal(hasAdvanced('node.fill'), true);
  assert.equal(hasAdvanced('doc.contents'), false);
  assert.equal(hasAdvanced('nope'), false);
});

// ───────────────────────────────────────────── fill, as one value
test('readFill recognises all four fill states', () => {
  assert.deepEqual(readFill(undefined), { kind: 'theme' });
  assert.deepEqual(readFill({}), { kind: 'theme' });
  assert.deepEqual(readFill({ fill: 'none' }), { kind: 'none' });
  assert.deepEqual(readFill({ fill: 'transparent' }), { kind: 'none' });
  assert.deepEqual(readFill({ fill: '#123456' }), { kind: 'flat', color: '#123456', opacity: 1 });
  assert.deepEqual(readFill({ fill: '#123456', fillOpacity: 0.4 }), { kind: 'flat', color: '#123456', opacity: 0.4 });
  const g = { type: 'linear', angle: 90, stops: [{ offset: 0, color: '#FF0000' }, { offset: 1, color: '#0000FF' }] };
  const read = readFill({ fill: 'url(#x)', fillGradient: g, fillFlat: '#800080' });
  assert.equal(read.kind, 'gradient');
  assert.deepEqual(read.gradient, normaliseGradient(g));
});

test('fillPatch writes the three fields the renderers read, and clears them on the way back', () => {
  const g = normaliseGradient({ type: 'linear', angle: 45, stops: [{ offset: 0, color: '#FF0000' }, { offset: 1, color: '#0000FF' }] });
  const grad = fillPatch({ kind: 'gradient', gradient: g, opacity: 1 });
  assert.ok(isGradientRef(grad.fill), 'gradient fill must be the url(#…) both renderers paint from');
  assert.equal(grad.fill, `url(#${gradientId(g)})`);
  assert.deepEqual(grad.fillGradient, g);
  assert.equal(grad.fillFlat, flatten(g));

  // The switch back must not leave a stale gradient behind: collectGradients()
  // would keep emitting a <defs> entry, and effectiveFill() would keep
  // answering the gradient's flattened colour to every contrast check.
  const flat = fillPatch({ kind: 'flat', color: '#112233', opacity: 1 });
  assert.equal(flat.fill, '#112233');
  assert.equal(flat.fillGradient, undefined);
  assert.equal(flat.fillFlat, undefined);
  assert.equal(flat.fillOpacity, undefined);

  assert.deepEqual(fillPatch({ kind: 'theme' }),
    { fill: undefined, fillGradient: undefined, fillFlat: undefined, fillOpacity: undefined });
  assert.equal(fillPatch({ kind: 'none' }).fill, 'none');
  assert.equal(fillPatch({ kind: 'none' }).fillGradient, undefined);
});

test('every fill branch names all four properties, so no switch can leave one stale', () => {
  const g = normaliseGradient({ type: 'radial', stops: [{ offset: 0, color: '#FFFFFF' }, { offset: 1, color: '#000000' }] });
  const values = [
    { kind: 'theme' }, { kind: 'none' },
    { kind: 'flat', color: '#ABCDEF', opacity: 0.5 },
    { kind: 'gradient', gradient: g, opacity: 0.5 },
  ];
  for (const v of values) {
    const keys = Object.keys(fillPatch(v)).sort();
    assert.deepEqual(keys, ['fill', 'fillFlat', 'fillGradient', 'fillOpacity'], `branch ${v.kind}`);
  }
});

test('fill opacity rides with the fill and drops out when opaque', () => {
  assert.equal(fillPatch({ kind: 'flat', color: '#FFFFFF', opacity: 1 }).fillOpacity, undefined);
  assert.equal(fillPatch({ kind: 'flat', color: '#FFFFFF', opacity: 0.25 }).fillOpacity, 0.25);
  const g = normaliseGradient({ type: 'linear', angle: 0, stops: [{ offset: 0, color: '#FFF' }, { offset: 1, color: '#000' }] });
  assert.equal(fillPatch({ kind: 'gradient', gradient: g, opacity: 0.3 }).fillOpacity, 0.3);
});

test('changeFillKind carries the colour across, it does not reset it', () => {
  const flat = { kind: 'flat', color: '#3366CC', opacity: 0.6 };
  const grad = changeFillKind(flat, 'gradient');
  assert.equal(grad.kind, 'gradient');
  assert.equal(grad.opacity, 0.6, 'opacity survives the switch');
  assert.equal(grad.gradient.stops[0].color, '#3366CC', 'the colour becomes the first stop');
  assert.notEqual(grad.gradient.stops[1].color, '#3366CC', 'a gradient of one colour is not a gradient');

  const back = changeFillKind(grad, 'flat');
  assert.equal(back.kind, 'flat');
  // flatten() is area-weighted, so this is the colour the shape read as — not
  // the first stop and not the midpoint.
  assert.equal(back.color, flatten(grad.gradient));
  assert.equal(back.opacity, 0.6);

  assert.deepEqual(changeFillKind(flat, 'theme'), { kind: 'theme' });
  assert.deepEqual(changeFillKind(flat, 'flat'), flat, 'same kind is identity');
});

test('changeFillKind from none or theme still produces a usable gradient', () => {
  for (const start of [{ kind: 'none' }, { kind: 'theme' }]) {
    const g = changeFillKind(start, 'gradient', '#2A7DE1');
    assert.equal(g.kind, 'gradient');
    assert.equal(g.gradient.stops.length, 2);
    assert.equal(g.gradient.stops[0].color, '#2A7DE1');
    assert.equal(g.opacity, 1);
  }
});

test('fillSwatch answers a paintable colour for every state', () => {
  const g = normaliseGradient({ type: 'linear', angle: 90, stops: [{ offset: 0, color: '#FF0000' }, { offset: 1, color: '#00FF00' }] });
  assert.equal(fillSwatch({ kind: 'gradient', gradient: g, opacity: 1 }), flatten(g));
  assert.equal(fillSwatch({ kind: 'flat', color: '#ABC123', opacity: 1 }), '#ABC123');
  assert.equal(fillSwatch({ kind: 'none' }), 'none');
  assert.equal(fillSwatch({ kind: 'theme' }, '#EEEEEE'), '#EEEEEE');
});

test('FILL_KINDS covers every branch of FillValue, and nothing else', () => {
  assert.deepEqual(FILL_KINDS.map((k) => k.value).sort(), ['flat', 'gradient', 'none', 'theme']);
  for (const k of FILL_KINDS) assert.ok(k.label.trim().length > 0);
});

// ───────────────────────────────────────────── gradient stop editing
test('stops can be added, moved and removed — but never below two', () => {
  const g = normaliseGradient({ type: 'linear', angle: 90, stops: [{ offset: 0, color: '#000000' }, { offset: 1, color: '#FFFFFF' }] });
  const three = addStop(g, 0.5);
  assert.equal(three.stops.length, 3);
  assert.equal(three.stops[1].offset, 0.5);
  // the inserted stop is the colour already painted there, so inserting is
  // visually a no-op until the user changes it
  assert.equal(three.stops[1].color, '#808080');

  assert.equal(removeStop(three, 1).stops.length, 2);
  assert.equal(removeStop(g, 0).stops.length, 2, 'a two-stop gradient cannot lose a stop');

  const moved = setStop(three, 1, { offset: 0.9, color: '#FF0000' });
  assert.equal(moved.stops.length, 3);
  assert.ok(moved.stops.some((s) => s.color === '#FF0000' && s.offset === 0.9));
  // normalisation re-sorts, so the editor never has to
  assert.deepEqual(moved.stops.map((s) => s.offset), [...moved.stops.map((s) => s.offset)].sort((a, b) => a - b));
});

test('shade lightens and darkens without leaving the hex range', () => {
  assert.equal(shade('#808080', 0), '#808080');
  assert.equal(shade('#FFFFFF', -1), '#000000');
  assert.equal(shade('#000000', 1), '#FFFFFF');
  assert.equal(shade('not a colour', -0.5), 'not a colour');
});

test('the CSS preview follows the SVG angle convention, not the CSS one', () => {
  // SVG here: 0° = left→right. CSS: 0deg = bottom→top. A preview that ignored
  // the 90° offset would show every gradient rotated a quarter turn from what
  // the canvas paints.
  const css = gradientPreviewCss({ type: 'linear', angle: 0, stops: [{ offset: 0, color: '#FF0000' }, { offset: 1, color: '#0000FF' }] });
  assert.match(css, /^linear-gradient\(90deg,/);
  assert.match(css, /#FF0000 0%/);
  assert.match(css, /#0000FF 100%/);
  const rad = gradientPreviewCss({ type: 'radial', cx: 0.25, cy: 0.75, r: 0.6, stops: [{ offset: 0, color: '#FFFFFF' }, { offset: 1, color: '#000000' }] });
  assert.match(rad, /^radial-gradient\(circle at 25% 75%,/);
});


// ───────────────────────────────────────────── side borders
/**
 * `NodeStyle.borders` shipped with a pure geometry module, both renderers
 * painting from it, 12 parity tests and full serialisation — and no control.
 * `grep -rn "\.borders" src/ui src/style/StyleSections.tsx` returned 0 hits,
 * which is the gradient failure repeated verbatim. These tests hold the wiring
 * down: the ownership claim above already covers `borders` through
 * `NODE_STYLE_KEYS`, and the rest of this section covers the value.
 */
test('the borders property is owned, and by a control in the fill group', () => {
  const owner = ownerOf('nodeStyle', 'borders');
  assert.ok(owner, 'NodeStyle.borders has no control — the feature is unreachable again');
  assert.equal(owner.id, 'node.borders');
  assert.equal(owner.group, 'node.fill');
  // it must be on screen without opening a disclosure: the user's report was
  // that the feature "is not present", and behind a More is halfway to absent
  assert.equal(owner.tier, 'common');
  assert.deepEqual(owner.props, ['borders']);
});

test('readBorders and bordersPatch round-trip a node style', () => {
  const style = { borders: { left: { width: 3, color: '#0F4C81' } } };
  const v = readBorders(style);
  assert.deepEqual(v, { left: { width: 3, color: '#0F4C81' } });
  assert.deepEqual(bordersPatch(v), { borders: { left: { width: 3, color: '#0F4C81' } } });
  // and back again, unchanged — no field invented, none lost
  assert.deepEqual(readBorders(bordersPatch(v)), v);
});

test('readBorders answers an empty value for a node with no accent', () => {
  assert.deepEqual(readBorders(undefined), NO_BORDERS);
  assert.deepEqual(readBorders({}), NO_BORDERS);
  assert.deepEqual(litSides(readBorders({ stroke: '#000' })), []);
  // and it runs the same validator the loader does, so the panel cannot show a
  // side that `io/serialize.ts` would have thrown away
  assert.deepEqual(readBorders({ borders: { left: { width: -4 }, bogus: { width: 3 } } }), { left: {} });
});

test('clearing every side names `borders` in the patch, it does not return an empty object', () => {
  // `patchNodeStyle` iterates Object.entries and deletes on `undefined`. A `{}`
  // patch is therefore a no-op, so the node would keep painting the accent the
  // panel says it no longer has — the stale-`fillGradient` bug, in `borders`.
  const patch = bordersPatch(NO_BORDERS);
  assert.ok('borders' in patch, 'the empty branch must name `borders` so it is deleted, not skipped');
  assert.equal(patch.borders, undefined);
  // the same must hold for a value whose only side was widthed down to nothing
  const gone = setBorderSide(ACCENT_LEFT, 'left', { width: 0 });
  assert.deepEqual(litSides(gone), []);
  assert.ok('borders' in bordersPatch(gone));
  assert.equal(bordersPatch(gone).borders, undefined);
});

test('width 0 removes a side, a positive width keeps it', () => {
  const two = toggleBorderSide(ACCENT_LEFT, 'top');
  assert.deepEqual(litSides(two), ['top', 'left']);
  assert.deepEqual(litSides(setBorderSide(two, 'top', { width: 0 })), ['left']);
  assert.deepEqual(litSides(setBorderSide(two, 'top', { width: -1 })), ['left']);
  assert.equal(setBorderSide(two, 'top', { width: 8 }).top.width, 8);
});

test('a freshly lit side inherits the sides already lit, rather than snapping to a default', () => {
  const wide = setBorderSide(ACCENT_LEFT, 'left', { width: 9 });
  assert.equal(toggleBorderSide(wide, 'right').right.width, 9);
  // nothing lit yet → the house accent weight, not the hairline fallback
  assert.equal(toggleBorderSide(NO_BORDERS, 'top').top.width, BORDER_NEW_WIDTH);
});

test('toggling a lit side off keeps the others untouched', () => {
  const all = setAllSides(NO_BORDERS, true);
  const off = toggleBorderSide(all, 'bottom');
  assert.deepEqual(litSides(off), ['top', 'right', 'left']);
  assert.deepEqual(off.top, all.top);
});

test('all / none and "same on all sides"', () => {
  const all = setAllSides(ACCENT_LEFT, true);
  assert.deepEqual(litSides(all), BORDER_SIDES);
  // "all" carries the settings the user already chose across
  for (const s of BORDER_SIDES) assert.deepEqual(all[s], { width: 3, color: '#0F4C81' });
  assert.ok(sameOnAllSides(all));
  assert.ok(!sameOnAllSides(ACCENT_LEFT), 'one lit side is not "all sides"');
  assert.ok(!sameOnAllSides(setBorderSide(all, 'top', { width: 7 })));
  assert.deepEqual(setAllSides(all, false), NO_BORDERS);
  // uniformSide is what the linked editor writes through
  assert.deepEqual(uniformSide(all), { width: 3, color: '#0F4C81' });
  assert.equal(uniformSide(setBorderSide(all, 'top', { width: 7 })), undefined);
  assert.equal(uniformSide(NO_BORDERS), undefined);
});

test('an omitted line style and an explicit "solid" are the same side', () => {
  // solid is the documented default in engine/types.ts and `borderSegments`
  // reads `undefined` as solid, so storing it would put a redundant key in
  // every saved document — and make two identical sides compare as different.
  const v = setBorderSide(ACCENT_LEFT, 'left', { style: 'solid' });
  assert.deepEqual(v, ACCENT_LEFT);
  assert.equal(setBorderSide(ACCENT_LEFT, 'left', { style: 'dashed' }).left.style, 'dashed');
  assert.deepEqual(BORDER_LINE_STYLES.map((o) => o.value), ['solid', 'dashed', 'dotted']);
});

test('clearing a colour falls back to the node stroke rather than storing a blank', () => {
  const v = setBorderSide(ACCENT_LEFT, 'left', { color: '' });
  assert.equal('color' in v.left, false);
  // and the geometry then paints the node's own stroke, which is the promise
  // the control's `fallback` swatch makes
  const r = { x: 0, y: 0, w: 160, h: 80 };
  const [bar] = borderSegments({ stroke: '#123456', ...bordersPatch(v) }, r, shapePath('rect', r, 0));
  assert.equal(bar.color, '#123456');
});

test('the preset is exactly the Plota house accent', () => {
  assert.deepEqual(ACCENT_LEFT, { left: { width: 3, color: '#0F4C81' } });
  assert.equal(ACCENT_LEFT_LABEL, 'Accent left 3 px #0F4C81');
  assert.deepEqual(litSides(ACCENT_LEFT), ['left'], 'the preset lights the left edge and nothing else');
  // and it survives the patch it is written through, unchanged
  assert.deepEqual(bordersPatch(ACCENT_LEFT), { borders: { left: { width: 3, color: '#0F4C81' } } });
  // …and reaches the renderers as one 3 px #0F4C81 bar down the left of the box
  const r = { x: 0, y: 0, w: 160, h: 80 };
  const bars = borderSegments(bordersPatch(ACCENT_LEFT), r, shapePath('process', r, 0));
  assert.equal(bars.length, 1);
  assert.equal(bars[0].side, 'left');
  assert.equal(bars[0].width, 3);
  assert.equal(bars[0].color, '#0F4C81');
  assert.equal(bars[0].dash, undefined, 'the house accent is solid');
});

test('the control enables itself on exactly the shapes the renderer will paint', () => {
  // Not a hand-kept list: `bordersSupported` asks `shapePath` → `rectOutline`,
  // the same pair `borderSegments` consults before drawing anything. The two
  // lists below are measured from that call, and the second half of this test
  // proves they really are what `borderSegments` does.
  const rect = ['figCallout', 'process', 'rect', 'cloudTile', 'figCard', 'group', 'card'];
  const round = ['decision', 'ellipse', 'store', 'data', 'note', 'cloud'];
  for (const k of rect) assert.ok(bordersSupported(k), `${k} draws a rectangle, the control must be enabled`);
  for (const k of round) assert.ok(!bordersSupported(k), `${k} has no straight sides, the control must be disabled`);

  const r = BORDER_PROBE_RECT;
  for (const k of [...rect, ...round]) {
    const drawn = borderSegments(bordersPatch(ACCENT_LEFT), r, shapePath(k, r, undefined)).length > 0;
    assert.equal(bordersSupported(k), drawn,
      `${k}: the control says ${bordersSupported(k)} but borderSegments draws ${drawn} bars — the panel would lie`);
  }
});

test('the disabled control says why, and a mixed shape selection disables it too', () => {
  assert.equal(bordersDisabledReason('process'), undefined);
  assert.match(bordersDisabledReason('ellipse'), /rectangular/);
  // `common()` answers undefined when the selected nodes are different kinds;
  // there is then no one outline to measure, so the control cannot promise
  assert.match(bordersDisabledReason(undefined), /one kind/);
  assert.equal(bordersSupported(undefined), false);
  // An unrecognised kind is *not* treated as unsupported, and that is measured,
  // not assumed: `shapePath('no-such-shape', …)` falls through to the rounded
  // rect `rr()` — `M10,0 H150 A10,10 0 0 1 160,10 V70 … Z` — so `borderSegments`
  // really would paint a bar on it. The control answering `false` here would be
  // the panel refusing an edit the renderer honours.
  assert.equal(bordersSupported('no-such-shape'), true);
  assert.ok(borderSegments(bordersPatch(ACCENT_LEFT), BORDER_PROBE_RECT,
    shapePath('no-such-shape', BORDER_PROBE_RECT, undefined)).length > 0);
});

test('bordersSummary describes every state in one line', () => {
  assert.equal(bordersSummary(NO_BORDERS), 'None');
  assert.equal(bordersSummary(ACCENT_LEFT), 'Left · 3 px #0F4C81');
  assert.equal(bordersSummary(setAllSides(ACCENT_LEFT, true)), 'All sides · 3 px #0F4C81');
  assert.equal(bordersSummary(setBorderSide(setAllSides(ACCENT_LEFT, true), 'top', { width: 9 })), 'All sides (mixed)');
  assert.match(bordersSummary(setBorderSide(ACCENT_LEFT, 'left', { style: 'dashed' })), /dashed$/);
});

test('BordersControl.tsx keeps its logic in the model', () => {
  // The same source-level check the panel gets: nothing here can render React,
  // so this proves the component is a renderer over the pure functions rather
  // than a second copy of the rules. A `style.borders` assignment inside the
  // component would be exactly the drift `inspectorModel.ts` exists to stop.
  const src = readFileSync(join(ROOT, 'src/ui/BordersControl.tsx'), 'utf8');
  for (const fn of ['setBorderSide', 'toggleBorderSide', 'setAllSides', 'ACCENT_LEFT', 'uniformSide']) {
    assert.match(src, new RegExp(`\\b${fn}\\b`), `BordersControl.tsx must use the model's ${fn}`);
  }
  // the rect rule belongs in the model: the component may *name* it in prose,
  // but it must not import the geometry and re-decide it
  const imports = src.split('\n').filter((l) => l.startsWith('import')).join('\n');
  assert.doesNotMatch(imports, /rectOutline|shapePath|borderGeometry/,
    'the rect rule belongs in the model, not the component');
});

test('the inspector wires the borders control to the model, not to a local copy', () => {
  // Matched against call sites, not against the prose: an earlier draft of this
  // test asserted /bordersDisabledReason/ over the whole file and kept passing
  // after the prop was deleted, because the surrounding comment still named it.
  const src = readFileSync(join(ROOT, 'src/ui/Inspector.tsx'), 'utf8');
  assert.match(src, /<BordersControl\b/, 'the panel must render the control');
  assert.match(src, /onChange=\{\(v\) => patchNodeStyle\(ids, bordersPatch\(v\)/,
    'writes must go through the model patch, so the clear branch is used');
  assert.match(src, /disabledReason=\{bordersDisabledReason\(/,
    'the panel must honour the rect-only degradation rule');
});


test('"Reset to theme" clears every NodeStyle property, including the newest one', () => {
  // Measured defect: `Inspector.tsx` hand-listed 30 keys under a button whose
  // tooltip says "Drop every style override on the selection". `borders` was
  // the 31st, so a shape with an accent edge kept it through a reset — the
  // panel claiming a clean slate it had not delivered.
  const patch = resetNodeStylePatch();
  for (const key of NODE_STYLE_KEYS) {
    assert.ok(key in patch, `Reset to theme does not clear NodeStyle.${key}`);
    assert.equal(patch[key], undefined, `Reset to theme must clear ${key}, not set it`);
  }
  assert.equal(Object.keys(patch).length, NODE_STYLE_KEYS.length,
    'the reset patch must be exactly the key list — no extras to confuse patchNodeStyle');
  assert.ok('borders' in patch);
});

test('Inspector.tsx derives the reset patch instead of re-listing the keys', () => {
  const src = readFileSync(join(ROOT, 'src/ui/Inspector.tsx'), 'utf8');
  assert.match(src, /patchNodeStyle\(ids, resetNodeStylePatch\(\)/,
    'the reset button must derive its patch, or the list goes stale again');
  assert.doesNotMatch(src, /labelPlacement: undefined/,
    'the hand-written 30-key reset literal must be gone');
});


test('"same on all sides" replaces the other sides, it does not merge into them', () => {
  // Merging is what a per-side `setBorderSide` loop would do, and it is wrong:
  // copying a side that names no colour would leave every other side's colour
  // standing, so ticking "same on all sides" would leave them different.
  const mixed = { left: { width: 4 }, right: { width: 2, color: '#FF0000' } };
  const same = unifySides(mixed);
  // the base is `litSides()[0]`, i.e. the first in top→right→bottom→left order,
  // which is the top-most row the unlinked editor was showing — so the value
  // the user was looking at is the one that wins, whatever order they lit them
  assert.deepEqual(same, { right: { width: 2, color: '#FF0000' }, left: { width: 2, color: '#FF0000' } });
  assert.deepEqual(uniformSide(same), { width: 2, color: '#FF0000' });
  // and the replace, not merge, claim: a colourless base clears the others
  assert.deepEqual(unifySides({ top: { width: 4 }, right: { width: 2, color: '#FF0000' } }),
    { top: { width: 4 }, right: { width: 4 } });
  assert.ok(!sameOnAllSides(same), 'two sides matching is still not all four');
  // fewer than two lit sides: nothing to unify, and the value is returned as-is
  assert.equal(unifySides(ACCENT_LEFT), ACCENT_LEFT);
  assert.equal(unifySides(NO_BORDERS), NO_BORDERS);
});

// ───────────────────────────────────────────── model ↔ renderer link
test('Inspector.tsx renders from the model and names every control it declares', () => {
  // Nothing here can render React (node_modules is empty), so this is a
  // source-level check, not a behavioural one: it proves the renderer has a
  // case for each declared control id, which is what keeps a control from
  // being declared in the model and silently never drawn.
  const src = readFileSync(join(ROOT, 'src/ui/Inspector.tsx'), 'utf8');
  const missing = INSPECTOR_CONTROLS.filter((c) => !src.includes(`'${c.id}'`)).map((c) => c.id);
  assert.deepEqual(missing, [], `Inspector.tsx has no renderer for: ${missing.join(', ')}`);
});

test('Inspector.tsx no longer hand-rolls its own section list', () => {
  const src = readFileSync(join(ROOT, 'src/ui/Inspector.tsx'), 'utf8');
  assert.match(src, /groupsForSelection/, 'the panel must take its structure from the model');
  // The duplicated `bus` field — the same JSX block twice in one section — was
  // one of the things a 958-line hand-written panel made invisible.
  const busFields = (src.match(/label="Bus"/g) ?? []).length;
  assert.ok(busFields <= 1, `the edge Bus field is rendered ${busFields} times`);
});
