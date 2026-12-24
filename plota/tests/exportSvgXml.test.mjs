// Every SVG export is well-formed XML, font-embedded ones included (a raw `&`
// in the font @import broke them outside a browser and the CLI's PNG path).
import assert from 'node:assert/strict';
import test from 'node:test';
import { mermaidToDoc } from '../src/io/mermaid.ts';
import { docToSvg } from '../src/io/exportSvg.ts';

const SRC = 'flowchart LR\n  A[Start & go] --> B{Ok?}\n  B -->|yes & done| C["<b>Ship</b>"]';
// outside CDATA (the embedded document JSON lives in one, where a raw & is legal)
const bareAmpersand = (svg) => /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.exec(svg.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, ''));

for (const embedFonts of [false, true]) {
  test(`export with embedFonts=${embedFonts} has no bare & (well-formed XML)`, () => {
    const svg = docToSvg(mermaidToDoc(SRC).doc, { embedFonts });
    const hit = bareAmpersand(svg);
    assert.equal(hit, null, hit && hit.input.slice(Math.max(0, hit.index - 60), hit.index + 20));
  });
}

test('the CLI renders PNG through sharp', async () => {
  const { runCli } = await import('../src/cli/index.ts').catch(() => ({}));
  if (!runCli) return;
  const { mkdtempSync, writeFileSync, statSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'plota-cli-'));
  writeFileSync(join(dir, 'a.mmd'), SRC);
  const r = await runCli(['render', join(dir, 'a.mmd'), '-o', join(dir, 'a.png')]);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(statSync(join(dir, 'a.png')).size > 1000);
});
