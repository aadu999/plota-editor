// analyse.mjs <outdir>
//
// Runs the audit detectors over what collect.mjs built and measure.sh measured, scores each
// diagram, and writes <outdir>/report.json: one row per diagram with its meta, its detector
// report and its score. Plain Node: it reads files only, no source tree is imported.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { analyseDiagram } from '../audit/detectors.mjs';
import { scoreDiagram, describe } from './score.mjs';

const dir = process.argv[2];
const meta = JSON.parse(readFileSync(`${dir}/meta.json`, 'utf8'));
const ink = existsSync(`${dir}/icons-ink.json`) ? JSON.parse(readFileSync(`${dir}/icons-ink.json`, 'utf8') || '{}') : {};
const rows = [];
for (const m of meta) {
  if (m.error) { rows.push({ ...m, score: null }); continue; }
  let det, doc;
  try {
    doc = JSON.parse(readFileSync(`${dir}/doc/${m.id}.json`, 'utf8'));
    det = analyseDiagram({
      id: m.id,
      doc,
      svg: readFileSync(`${dir}/svg/${m.id}.svg`, 'utf8'),
      geom: JSON.parse(readFileSync(`${dir}/geom/${m.id}.json`, 'utf8')),
      ink, declared: m.declared,
    });
  } catch (e) { rows.push({ ...m, error: 'detect: ' + (e?.message ?? e), score: null }); continue; }
  const score = scoreDiagram(det, m.routed?.error ? null : m.routed);
  const short = (t) => (t.length > 32 ? t.slice(0, 31) + '…' : t);
  const names = Object.fromEntries(Object.values(doc.nodes).map((n) => [n.id, short(String(n.text ?? n.label ?? n.id).replace(/\s+/g, ' ').trim() || n.id)]));
  score.top = score.parts.slice(0, 5).map((p) => ({ ...p, text: describe(det, p, names) }));
  rows.push({ ...m, detect: det, score });
}
writeFileSync(`${dir}/report.json`, JSON.stringify(rows));
console.log(`${rows.length} scored, ${rows.filter((r) => r.error).length} failed`);
