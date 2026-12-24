import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test, { after, before } from 'node:test';
import { runCli } from '../src/cli/index.ts';

const ROOT = resolve(import.meta.dirname, '..');
const BUNDLE = join(ROOT, 'dist-cli', 'plota.mjs');
const tmp = mkdtempSync(join(tmpdir(), 'plota-cli-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

const SAMPLE = `flowchart LR
  subgraph Ingest[Ingestion Layer]
    A[Receive raw events from webhook gateway] --> B{Schema valid?}
    B -->|Yes| C[Normalize payload]
  end
  subgraph Store[Storage Layer]
    C --> D[(Time-series DB)]
  end`;
const SMALL = 'flowchart LR\n  A --> B\n  A --> C\n';
const file = (name, text) => { const p = join(tmp, name); mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, text); return p; };
const isPng = (buf) => buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
const oneLine = (s) => s.trim().split('\n').length === 1;

// ───────────────────────────────────────── the bundle, run with plain `node` (no loader)
before(() => {
  const b = spawnSync('node', ['scripts/build-cli.mjs'], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(b.status, 0, b.stderr);
});
const plota = (args, input) => spawnSync('node', [BUNDLE, ...args], { input, cwd: tmp });
const text = (r) => ({ code: r.status, out: r.stdout.toString('utf8'), err: r.stderr.toString('utf8') });

test('bundle: plain node renders svg and png, critiques, splits views', () => {
  const src = file('flow.mmd', SAMPLE);
  const svg = text(plota(['render', src]));
  assert.equal(svg.code, 0, svg.err);
  assert.match(svg.out, /<svg/);

  const png = join(tmp, 'flow.png');
  const r = text(plota(['render', src, '-o', png]));
  assert.equal(r.code, 0, r.err);
  assert.ok(isPng(readFileSync(png)), 'a real PNG');

  const piped = plota(['render', '-', '-f', 'png'], SAMPLE);
  assert.equal(piped.status, 0);
  assert.ok(isPng(piped.stdout), 'PNG to a pipe is raw bytes');

  const crit = text(plota(['critique', src, '--json']));
  assert.equal(crit.code, 0, crit.err);
  assert.equal(typeof JSON.parse(crit.out).score, 'number');

  const views = text(plota(['views', src]));
  assert.equal(JSON.parse(views.out).count, 3);
});

test('bundle: runs through the symlink npm puts in node_modules/.bin, and --version', () => {
  mkdirSync(join(tmp, 'bin'), { recursive: true });
  const link = join(tmp, 'bin', 'plota');
  symlinkSync(BUNDLE, link);
  const r = spawnSync(link, ['--version'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^plota \d+\.\d+\.\d+/);
  assert.equal(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).bin.plota, './dist-cli/plota.mjs');
});

// ───────────────────────────────────────── exit codes and errors
test('failures are non-zero with one stderr line; unknown flags are rejected with a hint', async () => {
  const bad = [
    [['render', join(tmp, 'missing.mmd')], 1, /not found/],
    [['render', '-'], 1, null, 'this is not a diagram {{{'],
    [['render', file('x.mmd', SMALL), '-f', 'gif'], 2, /unknown format "gif"/],
    [['render', file('x.mmd', SMALL), '--formt', 'svg'], 2, /unknown option --formt \(did you mean --format\?\)/],
    [['render', file('x.mmd', SMALL), '-z'], 2, /unknown option -z/],
    [['render', file('x.mmd', SMALL), '-d', 'sideways'], 2, /unknown direction/],
    [['render', file('x.mmd', SMALL), '-o'], 2, /needs a value/],
    [['frobnicate'], 2, /unknown command/],
    [['render', file('x.mmd', SMALL), '-o', join(tmp, 'x.mmd', 'cannot', 'out.svg')], 1, /cannot write/],
    [['critique', file('x.mmd', SMALL), '--max-score', 'abc'], 2, /number/],
  ];
  for (const [args, code, re, stdin] of bad) {
    const r = await runCli(args, stdin ?? '');
    assert.equal(r.code, code, `${args.join(' ')} -> ${r.stderr}`);
    assert.ok(r.stderr.startsWith('plota: ') && oneLine(r.stderr), `one line: ${r.stderr}`);
    if (re) assert.match(r.stderr, re);
    assert.equal(r.stdout, '');
    // and the real process agrees
    const p = plota(args, stdin);
    assert.equal(p.status, code);
  }
  assert.equal((await runCli([])).code, 2, 'no command is a usage error');
  assert.equal((await runCli(['render', file('x.mmd', SMALL), '--format=gif'])).code, 2, '--flag=value form is parsed');
  const v = await runCli(['--version']);
  assert.equal(v.code, 0);
  assert.match(v.stdout, /^plota \d/);
});

// ───────────────────────────────────────── the original behaviours
test('help, render (svg/json/mermaid), critique, views, and bootstrap', async () => {
  const help = await runCli(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /plota render/);
  assert.match(help.stdout, /Exit codes/);

  const svgRes = await runCli(['render', '-', '--compact-legend'], SAMPLE);
  assert.equal(svgRes.code, 0);
  assert.match(svgRes.stdout, /^<\?xml|<svg/m);
  assert.match(svgRes.stdout, /Legend/);

  const jsonRes = await runCli(['render', '-', '--format', 'json'], SAMPLE);
  assert.ok(JSON.parse(jsonRes.stdout).nodes.A);
  const mmd = await runCli(['render', '-', '--format', 'mermaid'], SAMPLE);
  assert.match(mmd.stdout, /flowchart/);

  const crit = JSON.parse((await runCli(['critique', '-', '--json'], SAMPLE)).stdout);
  assert.equal(typeof crit.score, 'number');
  assert.equal(crit.feasibility.nodeOverlaps, 0);

  const views = JSON.parse((await runCli(['views', '-'], SAMPLE)).stdout);
  assert.equal(views.count, 3, 'overview + 2 section detail pages');

  const boot = await runCli(['bootstrap', '.']);
  assert.match(boot.stdout, /flowchart LR/);
  assert.equal((await runCli(['bootstrap', join(tmp, 'nope')])).code, 1);
});

test('render -o infers the format and creates parent directories', async () => {
  const out = join(tmp, 'deep', 'er', 'o.json');
  const r = await runCli(['render', file('o.mmd', SMALL), '-o', out]);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(JSON.parse(readFileSync(out, 'utf8')).nodes.A);
});

// ───────────────────────────────────────── CI gating
test('critique gates: --max-score and --fail-on exit 1 with a reason; --json is stable', async () => {
  const src = file('gate.mmd', SMALL);
  const base = JSON.parse((await runCli(['critique', src, '--json'])).stdout);
  for (const k of ['title', 'width', 'height', 'score', 'bands', 'feasibility', 'tie', 'crossings', 'defectCounts', 'defectCodes', 'defects', 'passed', 'failures']) {
    assert.ok(k in base, `critique --json has "${k}"`);
  }
  assert.equal(base.passed, true);
  assert.deepEqual(base.failures, []);

  assert.equal((await runCli(['critique', src, '--max-score', String(base.score)])).code, 0, 'equal to the limit passes');
  const tight = await runCli(['critique', src, '--max-score', String(base.score - 0.01), '--json']);
  assert.equal(tight.code, 1);
  assert.equal(JSON.parse(tight.stdout).passed, false);
  assert.match(JSON.parse(tight.stdout).failures[0], /score/);
  assert.match((await runCli(['critique', src, '--max-score', '0'])).stderr, /^plota: gate failed: score/);

  const code = Object.keys(base.defectCodes)[0];
  assert.ok(code, 'the small sample has at least one defect code to gate on');
  assert.equal((await runCli(['critique', src, '--fail-on', code])).code, 1);
  assert.equal((await runCli(['critique', src, '--fail-on', code.split('_')[0]])).code, 1, 'the short code matches too');
  assert.equal((await runCli(['critique', src, '--fail-on', 'D99_not_present'])).code, 0);
  assert.equal((await runCli(['critique', src, '--fail-on', 'crossings,feasibility'])).code, 0);
  assert.equal(plota(['critique', src, '--max-score', '0']).status, 1, 'the real process exits 1');
});

// ───────────────────────────────────────── batch
test('batch render: directory and glob, one line per file, non-zero if any failed', async () => {
  const dir = join(tmp, 'batch');
  file('batch/a.mmd', SMALL);
  file('batch/sub/b.mmd', SAMPLE);
  file('batch/sub/a.mmd', SMALL); // same stem as batch/a.mmd
  const out = join(tmp, 'batch-out');
  const r = await runCli(['render', dir, '--out-dir', out]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trim().split('\n').filter((l) => l.startsWith('ok')).length, 3);
  assert.equal(readdirSync(out).length, 3, 'no output overwritten by a same-named input');
  assert.ok(readdirSync(out).every((n) => n.endsWith('.svg')));

  const png = join(tmp, 'batch-png');
  const g = await runCli(['render', join(dir, '**/*.mmd'), '--out-dir', png, '--format', 'png']);
  assert.equal(g.code, 0, g.stderr);
  assert.equal(readdirSync(png).length, 3);
  assert.ok(isPng(readFileSync(join(png, readdirSync(png)[0]))));

  file('batch/bad2.json', '{ not json');
  const f = await runCli(['render', dir, '--out-dir', join(tmp, 'batch-out2')]);
  assert.equal(f.code, 1);
  assert.match(f.stderr, /FAIL  .*bad2\.json: /);
  assert.equal(f.stdout.trim().split('\n').filter((l) => l.startsWith('ok')).length, 3, 'the good files still rendered');

  assert.equal((await runCli(['render', dir])).code, 2, 'a batch needs --out-dir');
  assert.equal((await runCli(['render', join(dir, '*.nothing'), '--out-dir', out])).code, 1, 'a glob with no match fails');

  const many = await runCli(['critique', dir.concat('/a.mmd'), join(dir, 'sub', 'b.mmd'), '--json']);
  assert.equal(JSON.parse(many.stdout).files.length, 2, 'critique takes several inputs');
});

// ───────────────────────────────────────── multi-page
test('views writes every page, page-named, as svg or png; render --views is multi-page', async () => {
  const src = file('pages.mmd', SAMPLE);
  const out = join(tmp, 'views-out');
  const r = await runCli(['views', src, '--out-dir', out]);
  assert.equal(r.code, 0, r.stderr);
  const names = readdirSync(out).sort();
  assert.equal(names.length, 3);
  assert.match(names[0], /^01-.+\.svg$/);
  assert.ok(names.every((n) => /^\d\d-[\w.-]+\.svg$/.test(n)));
  assert.ok(new Set(names).size === 3);

  const outPng = join(tmp, 'views-png');
  assert.equal((await runCli(['views', src, '--out-dir', outPng, '--format', 'png', '--json'])).code, 0);
  assert.ok(readdirSync(outPng).every((n) => n.endsWith('.png')) && readdirSync(outPng).length === 3);
  assert.equal((await runCli(['views', file('d.json', '{}')])).code, 1, 'views needs Mermaid');

  const multi = join(tmp, 'render-views');
  const m = await runCli(['render', src, '--views', 'overview-detail', '--out-dir', multi]);
  assert.equal(m.code, 0, m.stderr);
  assert.equal(readdirSync(multi).length, 3);
  assert.equal((await runCli(['render', src, '--views', 'overview-detail'])).code, 2, 'multi-page to stdout is a usage error');
  const named = await runCli(['render', src, '--views', 'overview-detail', '-o', join(tmp, 'rv', 'set.svg')]);
  assert.equal(named.code, 0, named.stderr);
  assert.ok(readdirSync(join(tmp, 'rv')).every((n) => n.startsWith('set-')));
  const auto = await runCli(['render', src, '--views', 'auto', '--out-dir', join(tmp, 'auto')]);
  assert.equal(auto.code, 0, auto.stderr);
  assert.ok(readdirSync(join(tmp, 'auto')).length >= 1);
  assert.equal((await runCli(['render', file('s.mmd', SMALL), '--views', 'auto'])).code, 0, 'a one-page result still goes to stdout');
});

// ───────────────────────────────────────── watch
test('--watch serves the drawing, rebuilds on edit, and survives a parse error', async () => {
  const src = file('live.mmd', SMALL);
  const logs = [];
  const r = await runCli(['render', src, '--watch', '--port', '0'], '', { log: (l) => logs.push(l) });
  try {
    assert.equal(r.code, 0, r.stderr);
    const base = /(http:\/\/127\.0.0.1:\d+)/.exec(r.stdout)[1];
    const get = async (p) => (await fetch(base + p)).text();
    const hasNode = (svg, label) => svg.includes(label);
    const until = async (cond, ms = 4000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await cond()) return true; await new Promise((k) => setTimeout(k, 40)); } return false; };

    assert.match(await get('/'), /Plota live preview/);
    assert.match(await get('/diagram.svg'), /<svg/);

    // SSE client sees events
    const events = [];
    const ac = new AbortController();
    const es = await fetch(base + '/events', { signal: ac.signal });
    (async () => { try { for await (const c of es.body) events.push(Buffer.from(c).toString()); } catch { /* aborted */ } })();

    writeFileSync(src, 'flowchart LR\n  Zebra --> Yak\n');
    assert.ok(await until(async () => hasNode(await get('/diagram.svg'), 'Zebra')), 'edit is rebuilt');

    writeFileSync(src, 'this is not a diagram {{{');
    assert.ok(await until(() => logs.some((l) => /still serving the last good drawing/.test(l))), 'parse error is reported, not fatal');
    assert.ok(await get('/diagram.svg').then((s) => hasNode(s, 'Zebra')), 'last good drawing still served');
    assert.ok(await until(() => events.join('').includes('"error":"')), 'the page is told about the error');

    writeFileSync(src, 'flowchart LR\n  Quokka --> Yak\n');
    assert.ok(await until(async () => hasNode(await get('/diagram.svg'), 'Quokka')), 'recovers after the error');
    assert.ok(events.join('').includes('"error":null'));
    ac.abort();
  } finally {
    r.stop();
  }
  assert.equal((await runCli(['render', '-', '--watch'], SMALL)).code, 2, '--watch needs a file');
});

test('--watch process stays alive across a parse error and exits cleanly on SIGTERM', async () => {
  const src = file('live2.mmd', SMALL);
  const child = spawn('node', [BUNDLE, 'render', src, '--watch'], { cwd: tmp });
  let err = '', out = '';
  child.stderr.on('data', (d) => { err += d; });
  child.stdout.on('data', (d) => { out += d; });
  const until = async (cond, ms = 5000) => { const t = Date.now(); while (Date.now() - t < ms) { if (cond()) return true; await new Promise((k) => setTimeout(k, 40)); } return false; };
  assert.ok(await until(() => /Watching/.test(out)), 'announces the URL');
  writeFileSync(src, 'this is not a diagram {{{');
  assert.ok(await until(() => /still serving/.test(err)), 'parse error reported on stderr');
  assert.equal(child.exitCode, null, 'still running');
  const exited = new Promise((k) => child.on('exit', (c) => k(c)));
  child.kill('SIGTERM');
  assert.equal(await exited, 0);
});

test('render -f html: one offline page with the drawing, the editable doc and an editor link', async () => {
  const src = file('html/flow.mmd', SAMPLE);
  const out = join(tmp, 'html', 'flow.html');
  const r = await runCli(['render', src, '-o', out]);
  assert.equal(r.code, 0, r.stderr);
  const html = readFileSync(out, 'utf8');
  assert.match(html, /^<!doctype html>/);
  assert.match(html, /<div id="paper"><svg/, 'the SVG is inline');
  assert.match(html, /<title>flow<\/title>/, 'titled after the input file');
  const doc = JSON.parse(html.match(/<script type="application\/json" id="plota-source">([\s\S]*?)<\/script>/)[1]);
  assert.ok(Object.keys(doc.nodes).length >= 4, 'the editable doc travels with the page');
  assert.match(html, /href="https:\/\/editor\.plota\.live\/#d=/);
  assert.doesNotMatch(html, /<script[^>]+src=|<link[^>]+href="http/, 'no external script or stylesheet');
});

test('editor -o writes the offline editor with the input preloaded; a missing build is a clear failure', async () => {
  const built = ['dist-single-clean/diagrammer.html'].some((p) => existsSync(join(ROOT, p)));
  const out = join(tmp, 'editor', 'plota.html');
  const r = await runCli(['editor', file('editor/flow.mmd', SMALL), '-o', out]);
  if (!built) {
    assert.equal(r.code, 1);
    assert.match(r.stderr, /build:single:clean/);
    return;
  }
  assert.equal(r.code, 0, r.stderr);
  const html = readFileSync(out, 'utf8');
  assert.match(html, /<head><script>if\(!location\.hash\)history\.replaceState\(null,'',location\.pathname\+location\.search\+"#d=/);
  assert.equal((await runCli(['editor', file('editor/a.mmd', SMALL), file('editor/b.mmd', SMALL)])).code, 2, 'one diagram at a time is a usage error');
});

test('skill: the repository SKILL.md is the one the CLI installs, and install writes every agent\'s location', async () => {
  const { SKILL_MD, installSkill, AGENT_TARGETS } = await import('../src/cli/skill.ts');
  assert.equal(readFileSync(join(ROOT, '..', 'skills', 'plota', 'SKILL.md'), 'utf8'), SKILL_MD,
    'regenerate skills/plota/SKILL.md from src/cli/skill.ts');
  assert.match(SKILL_MD, /^---\nname: plota\ndescription: "[^\n]+"\n/, 'the description is quoted YAML');
  const home = join(tmp, 'home'), repo = join(tmp, 'repo');
  mkdirSync(repo, { recursive: true });
  writeFileSync(join(repo, 'AGENTS.md'), '# Agents\n');
  const dry = installSkill(['claude-code', 'cursor'], 'global', repo, home, true);
  assert.equal(dry.length, 2);
  assert.ok(!existsSync(join(home, '.claude')), 'a dry run writes nothing');
  // every agent's exact folders are pinned in tests/agentSetup.test.mjs
  const g = installSkill(AGENT_TARGETS.map((t) => t.id), 'global', repo, home);
  assert.equal(readFileSync(join(home, '.claude', 'skills', 'plota', 'SKILL.md'), 'utf8'), SKILL_MD);
  assert.match(g.find((r) => r.agent === 'agents-md').skipped, /project/, 'AGENTS.md is per repository');
  const ids = AGENT_TARGETS.map((t) => t.id);
  installSkill(ids, 'project', repo, home);
  installSkill(['agents-md'], 'project', repo, home);
  assert.doesNotMatch(SKILL_MD, /npx -y plota\b/, 'the package is @plota/cli');
  const agentsMd = readFileSync(join(repo, 'AGENTS.md'), 'utf8');
  assert.ok(agentsMd.startsWith('# Agents\n'), 'the existing file is kept');
  assert.equal(agentsMd.split('<!-- plota:start -->').length, 2, 'installing twice replaces the block, never duplicates it');
  const r = await runCli(['skill', 'install', '--agent', 'nope']);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /plota skill --help/, 'a usage error says where the help is');
  assert.match((await runCli(['render', '--help'])).stdout, /Examples:/, 'per-command help has examples');
});
