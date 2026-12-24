import assert from 'node:assert/strict';
import test from 'node:test';
import { gitignoreRules } from '../src/repo/scan.ts';

const hit = (line, path, base = '') => gitignoreRules(line, base).some((r) => r.test(path));

test('.gitignore patterns match as git does', () => {
  for (const [line, path, want] of [
    ['node_modules', 'a/node_modules/x.js', true], ['*.log', 'a/b.log', true], ['*.log', 'a/b.logs', false],
    ['/dist', 'dist/a.js', true], ['/dist', 'a/dist/b.js', false], ['a/*.js', 'a/b.js', true], ['a/*.js', 'a/c/b.js', false],
    ['a/**/z.ts', 'a/z.ts', true], ['a/**/z.ts', 'a/b/c/z.ts', true], ['a/**/z.ts', 'a/bz.ts', false], ['a/**', 'a/b/c', true],
    ['**/tmp', 'x/y/tmp/f', true], ['?at', 'cat', true], ['?at', 'a/at', false], ['[cb]at', 'x/bat', true], ['[!c]at', 'cat', false],
    ['a.b', 'axb', false], ['a+(b)', 'a+(b)', true], ['[z', '[z', true],
  ]) assert.equal(hit(line, path), want, `${line} on ${path}`);
  assert.equal(hit('*.js', 'pkg/a/b.js', 'pkg'), true);
  assert.equal(hit('/b.js', 'pkg/a/b.js', 'pkg'), false);
  assert.equal(hit('*.js', 'other/b.js', 'pkg'), false);
});

test('a hostile pattern costs no time', () => {
  const t = performance.now();
  assert.equal(hit(`${'*a'.repeat(200)}b`, 'a'.repeat(250)), false);
  assert.equal(hit(`${'**/a/'.repeat(100)}b`, 'a/'.repeat(500)), false);
  assert.ok(performance.now() - t < 1500);
});
