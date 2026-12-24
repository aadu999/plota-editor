/**
 * Replacing the icon on a shape that already exists.
 *
 * Reported: "there is no option to replace an icon by selecting the icon and
 * search for a replacement and replace." It was a real gap — `grep -rn
 * "replaceIcon\|swapIcon"` over `src/` returned nothing. Every tile in the
 * icon library added a node, so the only way to change a picture was to delete
 * the shape and draw a new one, which loses its connectors, its position, its
 * size, its style and its group membership.
 *
 * This asserts the two rules a replace has to get right — what it is allowed
 * to touch, and what happens to the label — without needing the store.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { iconDropTarget, replaceableIconIds, nextIconLabel } from '../src/assets/icons/replaceRules.ts';
import { canonSrc } from './sourceText.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

const withIcon = (id, name, extra = {}) => ({
  id, kind: 'icon', x: 0, y: 0, w: 92, h: 92, text: name,
  image: { src: 'asset:abc', assetId: 'abc', alt: name, fit: 'contain' },
  meta: { iconId: 'aws-s3' },
  ...extra,
});
const plain = (id) => ({ id, kind: 'process', x: 0, y: 0, w: 160, h: 70, text: id });

// ───────────────────────────────────────────── what a replace may touch
test('only shapes that actually carry a picture are replace targets', () => {
  const doc = { nodes: { a: withIcon('a', 'Amazon S3'), b: plain('b') } };
  assert.deepEqual(replaceableIconIds(doc, ['a', 'b']), ['a'],
    'a shape with no image is a different shape, not a failed replace');
  assert.deepEqual(replaceableIconIds(doc, ['b']), [],
    'so the panel can stay quiet instead of offering a replace that does nothing');
});

test('a locked shape is not replaced, and a missing id is not a crash', () => {
  const doc = { nodes: { a: withIcon('a', 'Amazon S3', { locked: true }), b: withIcon('b', 'Lambda') } };
  assert.deepEqual(replaceableIconIds(doc, ['a', 'b', 'ghost']), ['b']);
  assert.deepEqual(replaceableIconIds({ nodes: {} }, ['a']), []);
  assert.deepEqual(replaceableIconIds({}, ['a']), [], 'a document mid-load is not a crash');
});

test('every selected icon is replaced, not just the first', () => {
  const doc = { nodes: { a: withIcon('a', 'S3'), b: withIcon('b', 'S3'), c: plain('c') } };
  assert.deepEqual(replaceableIconIds(doc, ['a', 'b', 'c']), ['a', 'b'],
    'a row of the same wrong icon is one gesture, not three');
});

test('a picture on an ordinary shape counts — a replace is about the image, not the kind', () => {
  // the MCP server and the figure kit both paint marks onto `process` nodes
  const doc = { nodes: { p: plain('p') } };
  doc.nodes.p.image = { src: 'asset:zz', alt: 'AWS Lambda' };
  assert.deepEqual(replaceableIconIds(doc, ['p']), ['p']);
});

// ───────────────────────────────────────────── the label
test('a caption that was the icon name follows the picture', () => {
  assert.equal(nextIconLabel('Amazon S3', 'Amazon S3', 'AWS Lambda'), 'AWS Lambda');
  assert.equal(nextIconLabel('  amazon s3 ', 'Amazon S3', 'AWS Lambda'), 'AWS Lambda',
    'the same name from a template and from a hand edit are the same name');
});

test('anything the author typed survives the swap', () => {
  assert.equal(nextIconLabel('Customer uploads', 'Amazon S3', 'AWS Lambda'), 'Customer uploads');
  assert.equal(nextIconLabel('', 'Amazon S3', 'AWS Lambda'), '', 'an empty caption stays empty');
  assert.equal(nextIconLabel(undefined, 'Amazon S3', 'AWS Lambda'), undefined);
});

test('with no previous name to compare against, the caption is left alone', () => {
  assert.equal(nextIconLabel('Storage', undefined, 'AWS Lambda'), 'Storage',
    'guessing here would overwrite a label the tool cannot prove it wrote');
});

// ───────────────────────────────────────────── the panel that offers it
/**
 * JSX cannot be mounted from `node:test`, so the panel is pinned by the
 * structure of its source — the same way `groupDiscoverability.test.mjs` pins
 * the toolbar. A replace nobody can find is the defect that was reported.
 */
test('the icon panel offers the replace, and says so before the click', () => {
  const panel = src('src/ui/IconBrowser.tsx');
  assert.match(panel, /replaceIconOnNodes/, 'the panel can actually replace');
  assert.match(panel, /replaceableIconIds/, 'and asks first whether a replace would do anything');
  assert.match(panel, /icon-replace-bar/, 'with a visible banner, not a hidden mode');
  const banner = src('src/ui/styles.css');
  assert.match(banner, /\.icon-replace-bar\b/, 'the banner is styled, not invisible');
});

test('the replace banner only appears when a replace would do something', () => {
  const panel = src('src/ui/IconBrowser.tsx');
  assert.match(panel, /const canReplace = targets\.length > 0/);
  assert.match(panel, /\{canReplace \? \(/,
    'with nothing selected the panel is exactly what it was — a library of things to place');
});

test('changing the selection forgets the mode, so a tile click is never a surprise', () => {
  const panel = src('src/ui/IconBrowser.tsx');
  assert.match(panel, /useEffect\(\(\) => \{ setReplacePref\(null\); \}, \[selNodes\]\)/,
    'a "place new" chosen for one shape must not silently apply to the next');
});

test('both tiers replace — a bundled mark and one fetched from Iconify', () => {
  const panel = src('src/ui/IconBrowser.tsx');
  // both grids call the same `place`, which is where the replace branch lives
  assert.equal((panel.match(/replacing=\{replacing\}/g) ?? []).length, 2,
    'the bundled grid and the Iconify grid both honour the mode');
  assert.match(panel, /if \(replacing\) \{/, 'and the branch is in one place, not two');
});

// ───────────────────────────────────────────── the two entry points
/**
 * "the replace icon option is not there i should be able to click replace icon
 *  and search for icons and use them or drag and drop icons to update as well"
 *
 * The panel banner from the previous round only appears once the Icons panel is
 * already open, which is no help to someone looking at a shape and wanting to
 * change it. Two direct routes now exist, and both are pinned here.
 */
test('dropping an icon replaces only where there is already a picture', () => {
  assert.equal(iconDropTarget({ image: { src: 'asset:a' } }), true);
  assert.equal(iconDropTarget({}), false,
    'dropping on a plain box must still ADD an icon node — silently turning somebody\'s '
    + 'process box into a service tile is not a replace');
  assert.equal(iconDropTarget({ image: {} }), false, 'an image record with no src is not a picture');
  assert.equal(iconDropTarget(undefined), false, 'a drop on empty canvas is not a replace');
  assert.equal(iconDropTarget(null), false);
});

test('a locked shape is not repainted by a drag passing over it', () => {
  assert.equal(iconDropTarget({ locked: true, image: { src: 'asset:a' } }), false,
    'a lock has to survive a gesture the user did not aim at it');
});

test('the canvas lights the target before the drop, and repaints on it', () => {
  const canvas = src('src/canvas/Canvas.tsx');
  assert.match(canvas, /iconDropTarget/, 'the canvas asks the same rule this file tests');
  assert.match(canvas, /setDropIcon/, 'and lights the node on drag-over');
  assert.match(canvas, /data-drop-icon=/, 'with something actually drawn — a silent repaint is worse than a missed one');
  assert.match(canvas, /replaceIconSrcOnNodes/,
    'the armed glyph is used directly: an Iconify icon fetched for the drag is in no catalogue, '
    + 'so re-resolving it by id would find nothing and do nothing');
});

test('"Replace icon…" is on the menu, and not buried', () => {
  // canonicalised: quote style and line breaks are the formatter's business,
  // not this test's — see tests/sourceText.mjs
  const menus = canonSrc('src/ui/menuModel.ts');
  assert.match(menus, /action: 'replaceIcon'/, 'the action exists');
  assert.match(menus, /id: 'replace-icon-top'/,
    'at the top level — "it is in a submenu of a submenu" is indistinguishable from "it does not exist"');
  assert.match(menus, /'image', 'icon', 'cloudTile'/,
    'a cloudTile is a picture-first node, so it gets the picture menu too — leaving it out is why '
    + 'a service tile had no replace entry anywhere');
});

test('the action opens the library with the selection kept', () => {
  const actions = src('src/ui/menuActions.ts');
  const body = actions.slice(actions.indexOf('replaceIcon:'), actions.indexOf('replaceIcon:') + 700);
  assert.match(body, /setLeftTab\('icons'\)/, 'it opens the icon library');
  assert.match(body, /ed\(\)\.select\(/,
    'and keeps the icon-bearing nodes selected, which is what arms the panel\'s replace mode');
  assert.match(body, /Select a shape that has an icon first/,
    'a selection with no picture gets a reason, not a panel that does nothing');
});
