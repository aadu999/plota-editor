// Regenerate src/present/templates/*.diagram.json from the showcase spec.
// Run with: npm run present:templates
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DECK_TEMPLATES, buildDeckTemplate } from '../src/present/templates/index.ts';
import { deckToCompactJson } from '../src/present/deck.ts';

const dir = fileURLToPath(new URL('../src/present/templates/', import.meta.url));
for (const t of DECK_TEMPLATES) {
  const r = buildDeckTemplate(t.id);
  if (r.issues.length) throw new Error(`${t.id}: ${r.issues.length} lint issue(s)`);
  const json = deckToCompactJson(r.file) + '\n';
  writeFileSync(dir + `${t.id}.diagram.json`, json);
  console.log(`${t.id}.diagram.json  ${r.stats.pages} slides  ${(json.length / 1024).toFixed(0)} KB`);
}
