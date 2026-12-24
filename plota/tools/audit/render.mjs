// node --import ./tests/resolve.mjs render.mjs <outdir> [ids...]  -> <id>.svg + <id>.html
import { writeFileSync } from 'node:fs';
import { ALL, build } from './lib.mjs';
const out = process.argv[2];
const ids = process.argv.length > 3 ? process.argv.slice(3) : ALL.map((d) => d.id);
for (const id of ids) {
  const { svg } = build(id);
  writeFileSync(`${out}/${id}.svg`, svg);
  writeFileSync(`${out}/${id}.html`, `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#fff}</style>${svg.replace(/^<\?xml[^>]*>/, '')}`);
  const m = svg.match(/viewBox="([^"]+)"/); console.log(id, m[1]);
}
