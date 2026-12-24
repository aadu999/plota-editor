/**
 * Copy the official AWS Architecture Icons into `vendor/aws-architecture-icons/`.
 *
 *   node scripts/import-aws-icons.mjs <path to the unzipped Icon-package_*>
 *
 * Run once per AWS release; `src/assets/icons/build-catalog.mjs` then bakes
 * the vendored copies into `src/assets/icons/awsArt.ts`. Nothing reads the
 * download folder at build time, so the repo builds without it.
 *
 * ## What is taken
 *
 * | Set        | Source in the package                                   | Size taken |
 * | ---------- | ------------------------------------------------------- | ---------- |
 * | services   | `Architecture-Service-Icons_<ver>/Arch_<Cat>/48/<name>.svg`        | 48 (64×64 viewBox) |
 * | resources  | `Resource-Icons_<ver>/Res_<Cat>/<name>_48.svg`, plus the `_Light` general icons | 48 |
 * | groups     | `Architecture-Group-Icons_<ver>/<name>_32.svg`, light and `_Dark`  | 32 (40×40 viewBox) |
 * | categories | `Category-Icons_<ver>/Arch-Category_48/<name>.svg`                 | 48 (74×74 viewBox) |
 *
 * PNGs, `__MACOSX` and the other sizes are ignored. The general resource icons
 * (User, Client, Internet …) ship as `_Light`/`_Dark` pairs; only `_Light`
 * (dark ink, for a light canvas) is taken. `AWS-Marketplace` is a service with
 * the same pair; `_Light` again.
 *
 * ## Minification — and what it must not touch
 *
 * AWS publishes these for use in architecture diagrams on condition that the
 * artwork is not altered (see `src/assets/icons/LICENSES.md`). So this strips
 * only what cannot paint: the XML prolog, comments, `<title>`/`<desc>`, the
 * Sketch layer ids, `version`, the root `width`/`height` (the viewBox stays),
 * an unused `xmlns:xlink`, and inter-tag whitespace. Every colour, fill rule,
 * transform and shape is kept. The size-only rewrites (`awsSvgMinify.mjs`):
 *
 *  - numbers are rounded to 3 decimals (the exports carry up to 7, e.g.
 *    `22.6794094`): at the largest size the app draws a tile, 94.8 px for a
 *    64-unit viewBox, 0.0005 units is 0.0007 px;
 *  - path data is re-spelled, not re-shaped: each segment written absolute or
 *    relative, whichever is shorter (relative values are exact differences of
 *    the rounded absolutes, so nothing accumulates), axis-aligned lines as
 *    `H`/`V`, repeated command letters omitted, and — in unstroked icons only
 *    — a closing lineto that `Z` draws anyway dropped.
 *
 * Measured on this release: 2 613 749 → 1 388 543 bytes (−47%). Rendered in
 * Chromium at 96 px, every one of the 811 vendored files beside its source:
 * 0.26% of pixels differ, all of them anti-aliasing on curve edges, no icon by
 * more than 0.34% of its pixels (at full precision, 0.013%).
 *
 * Ids that *are* referenced (`clipPath`, used by 16 icons) are kept and
 * renamed per icon, because the icon panel inlines hundreds of these into one
 * document and two `id="clip0"` would make the second icon clip to the first.
 * `manifest.json` records each source file's paint inventory (elements,
 * colours, fill rules, transforms) and `tests/awsArchitectureIcons.test.mjs`
 * holds every vendored copy to it.
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { inventory, minify } from './awsSvgMinify.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const OUT = resolve(root, 'vendor/aws-architecture-icons');

const pkg = process.argv[2];
if (!pkg) {
  console.error('usage: node scripts/import-aws-icons.mjs <unzipped Icon-package_* folder>');
  process.exit(2);
}
const version = (/Icon-package_(\d{8})/.exec(pkg) ?? [])[1] ?? 'unknown';

function walk(dir) {
  const out = [];
  for (const f of readdirSync(dir).sort()) {
    if (f === '__MACOSX' || f.startsWith('.')) continue;
    const p = join(dir, f);
    if (statSync(p).isDirectory()) out.push(...walk(p));
    else if (f.endsWith('.svg')) out.push(p);
  }
  return out;
}

// ── classify ─────────────────────────────────────────────────────────
const all = walk(pkg);
const pick = [];
for (const f of all) {
  const rel = relative(pkg, f);
  const parts = rel.split('/');
  const file = basename(f);
  if (parts[0].startsWith('Architecture-Service-Icons') && parts[2] === '48') {
    if (/_Dark_48\.svg$/.test(file)) continue;
    pick.push({ set: 'services', cat: parts[1].replace(/^Arch_/, ''), file, src: f });
  } else if (parts[0].startsWith('Resource-Icons')) {
    if (/_48\.svg$/.test(file) || /_48_Light\.svg$/.test(file)) {
      pick.push({ set: 'resources', cat: parts[1].replace(/^Res_/, ''), file, src: f });
    }
  } else if (parts[0].startsWith('Architecture-Group-Icons') && /_32(_Dark)?\.svg$/.test(file)) {
    pick.push({ set: 'groups', cat: '', file, src: f });
  } else if (parts[0].startsWith('Category-Icons') && parts[1] === 'Arch-Category_48') {
    pick.push({ set: 'categories', cat: '', file, src: f });
  }
}

rmSync(OUT, { recursive: true, force: true });
const manifest = { source: 'AWS Architecture Icons', url: 'https://aws.amazon.com/architecture/icons/', version, icons: [] };
let rawBytes = 0, outBytes = 0;
for (const it of pick) {
  const raw = readFileSync(it.src, 'utf8');
  const dest = join(it.set, it.cat, it.file);
  const svg = minify(raw, dest);
  mkdirSync(join(OUT, it.set, it.cat), { recursive: true });
  writeFileSync(join(OUT, dest), svg + '\n');
  rawBytes += raw.length; outBytes += svg.length;
  manifest.icons.push({
    set: it.set, category: it.cat || undefined, file: dest, from: relative(pkg, it.src),
    // what the *source* paints with — the test holds the vendored copy to it
    source: inventory(raw),
  });
}
writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 1) + '\n');
const count = (s) => manifest.icons.filter((i) => i.set === s).length;
console.log(`vendored AWS Architecture Icons ${version}: services ${count('services')}, resources ${count('resources')}, `
  + `groups ${count('groups')}, categories ${count('categories')} — ${rawBytes} → ${outBytes} bytes`);
