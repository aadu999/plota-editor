// `plota template save | list | rm` and `plota deck --template <saved name>`: the template library
// on disk (PLOTA_TEMPLATES_DIR), shared with the local MCP server.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { runCli } from '../src/cli/index.ts';
import { exportPptxForTest } from './helpers/templateFixture.mjs';
import { openZip } from '../src/io/zipRead.ts';

const tmp = mkdtempSync(join(tmpdir(), 'plota-cli-tpl-'));
const lib = join(tmp, 'library');
const prevDir = process.env.PLOTA_TEMPLATES_DIR;
before(async () => {
  process.env.PLOTA_TEMPLATES_DIR = lib;
  writeFileSync(join(tmp, 'Northwind.pptx'), await exportPptxForTest());
  writeFileSync(join(tmp, 'talk.json'), JSON.stringify({
    meta: { title: 'Q3 review' },
    slides: [
      { layout: 'cover', title: 'Q3 review', subtitle: 'Numbers and next steps' },
      { layout: 'bullets', title: 'What moved', points: ['Revenue up', 'Churn down', 'Two launches'] },
      { layout: 'closing', title: 'Thank you' },
    ],
  }));
});
after(() => {
  if (prevDir === undefined) delete process.env.PLOTA_TEMPLATES_DIR; else process.env.PLOTA_TEMPLATES_DIR = prevDir;
  rmSync(tmp, { recursive: true, force: true });
});

test('template list on an empty library says how to save one', async () => {
  const r = await runCli(['template', 'list']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /no saved templates .*plota template save/);
});

test('template save a .pptx, list it, build a deck on it by name, pptx keeps the masters', async () => {
  let r = await runCli(['template', 'save', join(tmp, 'Northwind.pptx'), '--name', 'Northwind', '--tags', 'Sales,board', '--description', 'Sales decks']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /saved: Northwind · PowerPoint template · \d+ layout\(s\) · 16:9 · version 1 · tags sales, board/);
  assert.ok(existsSync(join(lib, 'northwind', 'template.diagram.json')));

  r = await runCli(['template', 'list']);
  assert.match(r.stdout, /1 template\(s\)/);
  assert.match(r.stdout, /Northwind  ·  PowerPoint · \d+ layout\(s\) · 16:9 · v1/);
  assert.match(r.stdout, /Sales decks/);
  const json = JSON.parse((await runCli(['template', 'list', '--json'])).stdout);
  assert.equal(json.dir, lib);
  assert.equal(json.templates[0].name, 'Northwind');
  assert.deepEqual(json.templates[0].tags, ['sales', 'board']);

  const out = join(tmp, 'talk.pptx');
  r = await runCli(['deck', join(tmp, 'talk.json'), '--template', 'northwind', '-o', out]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /on the template's own masters and layouts/);
  const zip = openZip(new Uint8Array(readFileSync(out)));
  assert.ok(zip.entries.some(({ name: n }) => n.startsWith('ppt/slideLayouts/')), 'the template layouts travel');

  const html = join(tmp, 'talk.diagram.json');
  r = await runCli(['deck', join(tmp, 'talk.json'), '--template', 'Northwind', '-o', html]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(JSON.parse(readFileSync(html, 'utf8')).meta.presentation.template, 'Northwind');
});

test('saving over a name is a new version; a deck\'s look can be saved too', async () => {
  let r = await runCli(['template', 'save', join(tmp, 'Northwind.pptx'), '--name', 'northwind']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /version 2/);
  assert.ok(existsSync(join(lib, 'northwind', 'previous.diagram.json')));

  const deckFile = join(tmp, 'midnight.diagram.json');
  r = await runCli(['deck', join(tmp, 'talk.json'), '--theme', 'midnight', '-o', deckFile]);
  assert.equal(r.code, 0, r.stderr);
  r = await runCli(['template', 'save', deckFile, '--name', 'Midnight look']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /saved: Midnight look · deck look · 3 layout\(s\)/);
  const out = join(tmp, 'again.diagram.json');
  r = await runCli(['deck', join(tmp, 'talk.json'), '--template', 'Midnight look', '-o', out]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /theme midnight/);

  // a template file saved by the app (template.diagram.json) reads the same way
  r = await runCli(['template', 'save', join(lib, 'northwind', 'template.diagram.json'), '--name', 'Copy of Northwind']);
  assert.equal(r.code, 0, r.stderr);
  assert.match((await runCli(['template', 'list'])).stdout, /3 template\(s\)/);
});

test('errors: unknown saved name, not a template, rm', async () => {
  let r = await runCli(['deck', join(tmp, 'talk.json'), '--template', 'Nope', '-o', join(tmp, 'x.html')]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /no template file or saved template named "Nope" \(saved: /);
  writeFileSync(join(tmp, 'plain.json'), JSON.stringify({ id: 'x', version: 2, pages: [{ id: 'p', name: 'P', doc: { id: 'p', nodes: {}, edges: {}, order: [] } }] }));
  r = await runCli(['template', 'save', join(tmp, 'plain.json')]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /neither a presentation template nor a deck/);
  assert.equal((await runCli(['template', 'save'])).code, 2);
  assert.equal((await runCli(['template', 'frobnicate'])).code, 2);
  r = await runCli(['template', 'rm', 'Midnight look']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /removed Midnight look/);
  r = await runCli(['template', 'rm', 'Midnight look']);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /no saved template named/);
  assert.match((await runCli(['template', '--help'])).stdout, /plota template save/);
  assert.match((await runCli(['deck', '--help'])).stdout, /--template "Northwind"/);
});
