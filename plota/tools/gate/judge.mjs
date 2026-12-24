// Reads the review summary and the two timing files; exits non-zero on any
// degradation. Usage: judge.mjs <summary.md> <base-timing.json> <head-timing.json> [allow-file]
import { readFileSync, existsSync } from 'node:fs';
const [summary, baseT, headT, allowFile] = process.argv.slice(2);
const allow = new Set(allowFile && existsSync(allowFile)
  ? readFileSync(allowFile, 'utf8').split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean) : []);
const fail = [];
// 1. review: no class mean worse (0.02 noise), overall not worse
for (const line of readFileSync(summary, 'utf8').split('\n')) {
  const c = line.split('|').map((s) => s.trim());
  // a worse class prints its delta with a sign ("+0.06"): read both, or a
  // regression is never checked
  if (c.length < 8 || !/^[-+]?\d/.test(c[5] ?? '')) continue;
  const [, cls, , , , delta] = c;
  if (Number(delta) > 0.02 && !allow.has(`class:${cls}`)) fail.push(`review: class "${cls}" mean worse by ${delta}`);
}
// 2. review: no single diagram worse by more than 10 % unless allowed
const scores = existsSync(summary.replace(/summary\.md$/, 'review.json'))
  ? JSON.parse(readFileSync(summary.replace(/summary\.md$/, 'review.json'), 'utf8')) : null;
const diagrams = scores?.diagrams ?? scores?.rows ?? [];
for (const d of Array.isArray(diagrams) ? diagrams : []) {
  const b = typeof d.base === 'number' ? d.base : d.base?.score, h = typeof d.head === 'number' ? d.head : d.head?.score;
  if (typeof b !== 'number' || typeof h !== 'number') continue;
  if (h > b * 1.10 + 0.05 && !allow.has(d.id)) fail.push(`review: ${d.id} worse ${b.toFixed(2)} -> ${h.toFixed(2)}`);
}
// 3. speed: no fixture > 1.25x and +50 ms; corpus total <= 1.10x
const tb = JSON.parse(readFileSync(baseT, 'utf8')), th = JSON.parse(readFileSync(headT, 'utf8'));
let sb = 0, sh = 0;
for (const [id, ms] of Object.entries(th)) {
  const b = tb[id]; if (b === undefined) continue;
  sb += b; sh += ms;
  if (ms > b * 1.25 && ms - b > 50 && !allow.has(`time:${id}`)) fail.push(`speed: ${id} ${b} -> ${ms} ms`);
}
if (sh > sb * 1.10 && !allow.has('time:total')) fail.push(`speed: corpus total ${sb} -> ${sh} ms`);
console.log(`review classes checked; speed total ${sb} -> ${sh} ms`);
if (fail.length) { console.log('GATE FAILED:\n  ' + fail.join('\n  ')); process.exit(1); }
console.log('GATE PASSED');
