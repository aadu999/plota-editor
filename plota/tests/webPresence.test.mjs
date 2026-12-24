/**
 * WEB-1: the public web build.
 *
 * - scripts/check-public-dist.mjs, the build's last step, really refuses an
 *   internal document or an internal technique name in dist/ (owner rule,
 *   2026-10-29: internal docs stay internal; describe outcomes, not how).
 * - The landing page's shared facts (src/landingContent.ts, which also feed the
 *   JSON-LD) stay true: the Mermaid list is exactly what the app reads, and
 *   the FAQ answers carry none of the internal terms.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { FAQS, MERMAID_TYPES } from '../src/landingContent.ts';
import { SUPPORTED_TYPES } from '../src/io/mermaidTypes.ts';
import { FORBIDDEN_TERMS } from '../scripts/check-public-dist.mjs';

const CHECK = new URL('../scripts/check-public-dist.mjs', import.meta.url).pathname;
const runCheck = (dir) => spawnSync(process.execPath, [CHECK, dir], { encoding: 'utf8' });

test('check-public-dist fails on an internal document or an internal term, passes a clean build', () => {
  const root = mkdtempSync(join(tmpdir(), 'web1-'));
  try {
    const clean = join(root, 'clean');
    mkdirSync(join(clean, 'assets'), { recursive: true });
    writeFileSync(join(clean, 'index.html'), '<h1>Draw faster.</h1><p>Connectors route around shapes.</p>');
    writeFileSync(join(clean, 'assets', 'Dashboard-abc.js'), 'const s="Long flows fold to fit"');
    assert.equal(runCheck(clean).status, 0);

    const doc = join(root, 'doc');
    mkdirSync(join(doc, 'docs', 'internal'), { recursive: true });
    writeFileSync(join(doc, 'docs', 'internal', 'notes.html'), 'x');
    const r1 = runCheck(doc);
    assert.equal(r1.status, 1);
    assert.match(r1.stderr, /internal document path/);

    const term = join(root, 'term');
    mkdirSync(join(term, 'assets'), { recursive: true });
    writeFileSync(join(term, 'assets', 'Dashboard-abc.js'), 'const s="ranks by network simplex"');
    const r2 = runCheck(term);
    assert.equal(r2.status, 1);
    assert.match(r2.stderr, /network simplex/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the landing page lists exactly the Mermaid types the app reads', () => {
  assert.equal(MERMAID_TYPES.length, 13);
  const supported = SUPPORTED_TYPES.join(' ');
  for (const t of MERMAID_TYPES) {
    const word = t.startsWith('C4') ? 'C4Context' : t.split(/[\s/]/)[0];
    assert.ok(supported.includes(word), `${t} is not in SUPPORTED_TYPES`);
  }
  for (const refused of ['gantt', 'pie', 'quadrantChart', 'xychart', 'sankey']) {
    assert.ok(!MERMAID_TYPES.some((t) => t.includes(refused)), `${refused} is refused by the app`);
  }
});

test('FAQ answers (also the FAQPage JSON-LD) name no internal technique', () => {
  for (const { q, a } of FAQS) {
    for (const re of FORBIDDEN_TERMS) assert.ok(!re.test(q) && !re.test(a), `${q}: ${re}`);
  }
});
