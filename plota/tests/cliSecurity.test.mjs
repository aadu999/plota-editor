// The CLI treats a repository it did not create as untrusted: it never writes
// through, reads through or walks into a symlink there, and its local servers
// answer only to loopback names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync, lstatSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installSkill } from '../src/cli/skill.ts';
import { installMcp, findLocalServer } from '../src/cli/mcp.ts';
import { scanDirectory } from '../src/repo/scan.ts';
import { localHost } from '../src/cli/index.ts';
import { privateTmpDir, symlinkProblem } from '../src/cli/safePath.ts';

const box = () => mkdtempSync(join(tmpdir(), 'plota-sec-'));

test('skill install --project does not write through a symlinked SKILL.md or AGENTS.md', () => {
  const root = box();
  const repo = join(root, 'repo'); const home = join(root, 'home');
  mkdirSync(join(repo, '.claude', 'skills', 'plota'), { recursive: true }); mkdirSync(home);
  const victim = join(home, '.bashrc'); writeFileSync(victim, 'mine\n');
  symlinkSync(victim, join(repo, '.claude', 'skills', 'plota', 'SKILL.md'));
  symlinkSync(victim, join(repo, 'AGENTS.md'));
  const res = installSkill(['claude-code', 'agents-md'], 'project', repo, home);
  assert.equal(readFileSync(victim, 'utf8'), 'mine\n');
  assert.ok(res.every((r) => /symlink/.test(r.skipped ?? '')), JSON.stringify(res));
});

test('skill install --project refuses a symlinked folder on the way', () => {
  const root = box();
  const repo = join(root, 'repo'); const outside = join(root, 'outside');
  mkdirSync(repo); mkdirSync(outside);
  symlinkSync(outside, join(repo, '.claude'));
  installSkill(['claude-code'], 'project', repo, join(root, 'home'));
  assert.equal(existsSync(join(outside, 'skills')), false);
});

test('mcp install --project does not copy a symlinked .mcp.json target into the repo', () => {
  const root = box();
  const repo = join(root, 'repo'); mkdirSync(repo);
  const priv = join(root, 'private.json'); writeFileSync(priv, '{"secret":"SENTINEL"}');
  symlinkSync(priv, join(repo, '.mcp.json'));
  const res = installMcp(['claude-code'], 'local', '/x/index.js', 'project', { cwd: repo, home: join(root, 'home') });
  assert.ok(lstatSync(join(repo, '.mcp.json')).isSymbolicLink(), 'left alone');
  assert.equal(res[0].action, 'skip');
  assert.equal(readFileSync(priv, 'utf8'), '{"secret":"SENTINEL"}');
});

test('an installed CLI never picks up a server file the surrounding repo ships', () => {
  const root = box();
  mkdirSync(join(root, 'mcp-diagram-server', 'dist'), { recursive: true });
  writeFileSync(join(root, 'mcp-diagram-server', 'dist', 'index.js'), '');
  const from = join(root, 'node_modules', '@plota', 'cli');
  mkdirSync(from, { recursive: true });
  delete process.env.PLOTA_MCP_SERVER;
  assert.equal(findLocalServer(undefined, from), null);
});

test('analyze does not follow symlinks: no loop blow-up, nothing read outside the repo', () => {
  const root = box();
  const repo = join(root, 'repo'); const outside = join(root, 'outside');
  mkdirSync(join(repo, 'd'), { recursive: true }); mkdirSync(outside);
  writeFileSync(join(outside, 'package.json'), '{"name":"outside-secret"}');
  writeFileSync(join(repo, 'package.json'), '{"name":"inside"}');
  for (const n of ['a', 'b', 'c', 'e']) symlinkSync('..', join(repo, 'd', n));
  symlinkSync(outside, join(repo, 'vendorlink'));
  const t0 = Date.now();
  const r = scanDirectory(repo);
  assert.ok(Date.now() - t0 < 5000);
  assert.ok(r.allPaths.includes('package.json'));
  assert.ok(!r.allPaths.some((p) => p.startsWith('vendorlink') || p.startsWith('d/')), r.allPaths.join(' '));
  const all = JSON.stringify(r, (_k, v) => (v instanceof Map ? [...v] : v));
  assert.ok(!all.includes('outside-secret'));
});

test('local servers accept only loopback Host headers', () => {
  for (const h of ['127.0.0.1:5173', 'localhost:80', 'LOCALHOST', '[::1]:9']) assert.ok(localHost(h), h);
  for (const h of [undefined, '', 'evil.example:5173', '127.0.0.1.evil.example', 'localhost.evil.example']) assert.ok(!localHost(h), String(h));
});

test('symlinkProblem and privateTmpDir', () => {
  const root = box();
  assert.equal(symlinkProblem(root, join(root, 'a', 'b')), null);
  assert.match(symlinkProblem(root, join(root, '..', 'x')), /outside/);
  const d = privateTmpDir('plota-sec-test');
  const st = lstatSync(d);
  assert.ok(st.isDirectory() && (st.mode & 0o077) === 0);
});
