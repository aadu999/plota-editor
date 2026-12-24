/**
 * No import door fails in silence — gap G5 in `60-production-plan.md`.
 *
 * A paste used to do nothing at all when anything inside the importer threw:
 * the handler is fired with `void`, the promise rejected, and there was no
 * toast and no console line. Each door that brings content in now routes an
 * unexpected error through `reportFailure`. This is checked against the
 * source, the way `arrivingContent.test.mjs` checks page growth, so a new door
 * cannot be added without it.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (rel) => readFileSync(path.join(ROOT, rel), 'utf8');

/** The exported door, and the name its guard reports under. */
const DOORS = [
  { file: 'src/ui/Shell.tsx', fn: 'pasteDiagramPayload', what: "'Paste'" },
  { file: 'src/ui/exporters.ts', fn: 'pasteMermaidIntoCanvas', what: "'Mermaid paste'" },
  { file: 'src/ui/exporters.ts', fn: 'applyImportMerge', what: "'Import'" },
  { file: 'src/ui/exporters.ts', fn: 'applyImportAsDocument', what: "'Open'" },
];

/** The body of a top-level function, up to the next top-level declaration. */
const bodyOf = (text, fn) => {
  const start = text.search(new RegExp(`(export )?(async )?function ${fn}\\(`));
  assert.ok(start >= 0, `${fn} not found`);
  const rest = text.slice(start + 1);
  const end = rest.search(/\n(export )?(async )?function /);
  return end < 0 ? rest : rest.slice(0, end);
};

test('every import door catches and reports what broke', () => {
  for (const d of DOORS) {
    const body = bodyOf(src(d.file), d.fn);
    assert.match(body, /try \{/, `${d.file}: ${d.fn} has no try`);
    assert.ok(body.includes(`reportFailure(${d.what}, err)`),
      `${d.file}: ${d.fn} does not report its failure — a broken import would do nothing, silently`);
  }
});

test('the doors that already caught on their own still do', () => {
  // importFilesUI and pickAndImport predate reportFailure and handle errors
  // per file; this pins that they keep doing so
  const text = src('src/ui/exporters.ts');
  for (const fn of ['importFilesUI', 'pickAndImport']) {
    assert.match(bodyOf(text, fn), /catch \(err\)/, `${fn} lost its catch`);
  }
});

test('reportFailure names the door, the error, and logs the stack', () => {
  const text = src('src/ui/failures.ts');
  assert.match(text, /console\.error\(/);
  assert.match(text, /notify\(`\$\{what\} failed: \$\{msg\}`\)/);
});
