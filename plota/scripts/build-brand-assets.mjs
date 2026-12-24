#!/usr/bin/env node
/**
 * Derive the web brand assets in public/ from the approved Plota logo
 * (src/assets/brand/*.svg — the single source of truth, rolled out in 43e84bd).
 * Run by hand when the logo or the share image needs to change; the outputs
 * are committed.
 *
 *   node scripts/build-brand-assets.mjs
 *
 * Writes:
 *   public/favicon.svg                 copy of logo-mark.svg (square mark)
 *   public/favicon.ico                 16, 32, 48 px PNGs in one ICO
 *   public/icon-{64,128,256,384}.png   transparent mark (the 16/32/48/192/512,
 *                                      apple-touch and maskable PNGs of 43e84bd
 *                                      are kept as they are)
 *   public/og-image.png                1200×630 share card: logo-on-dark lockup,
 *                                      tagline, and a diagram rendered by the
 *                                      plota CLI itself (real product output)
 *
 * Text is set in the landing page's own fonts (public/fonts, found through a
 * private fontconfig file), so the card matches the page.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
const BRAND = join(ROOT, 'src', 'assets', 'brand');
const PUB = join(ROOT, 'public');

// libvips reads FONTCONFIG_FILE once, at load: re-run this script with it set.
if (!process.env.PLOTA_BRAND_FC) {
  const dir = mkdtempSync(join(tmpdir(), 'plota-brand-'));
  const conf = join(dir, 'fonts.conf');
  writeFileSync(conf, `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "fonts.dtd">
<fontconfig>
  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>
  <dir>${join(PUB, 'fonts')}</dir>
  <cachedir>${join(dir, 'cache')}</cachedir>
</fontconfig>
`);
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
    stdio: 'inherit',
    env: { ...process.env, PLOTA_BRAND_FC: '1', FONTCONFIG_FILE: conf },
  });
  rmSync(dir, { recursive: true, force: true });
  process.exit(r.status ?? 1);
}

const { default: sharp } = await import('sharp');

const mark = readFileSync(join(BRAND, 'logo-mark.svg'));
copyFileSync(join(BRAND, 'logo-mark.svg'), join(PUB, 'favicon.svg'));

const markPng = (size) => sharp(mark, { density: Math.max(72, (72 * size) / 222 * 4) })
  .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
  .png({ compressionLevel: 9 })
  .toBuffer();

// ── favicon.ico (PNG-compressed entries, supported by every current browser)
const icoSizes = [16, 32, 48];
const pngs = await Promise.all(icoSizes.map(markPng));
const header = Buffer.alloc(6 + 16 * pngs.length);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(pngs.length, 4);
let offset = header.length;
pngs.forEach((png, i) => {
  const e = 6 + 16 * i;
  header.writeUInt8(icoSizes[i], e);
  header.writeUInt8(icoSizes[i], e + 1);
  header.writeUInt8(0, e + 2);
  header.writeUInt8(0, e + 3);
  header.writeUInt16LE(1, e + 4);
  header.writeUInt16LE(32, e + 6);
  header.writeUInt32LE(png.length, e + 8);
  header.writeUInt32LE(offset, e + 12);
  offset += png.length;
});
writeFileSync(join(PUB, 'favicon.ico'), Buffer.concat([header, ...pngs]));

for (const size of [64, 128, 256, 384]) writeFileSync(join(PUB, `icon-${size}.png`), await markPng(size));

// ── og-image.png ────────────────────────────────────────────────────────────
const tmp = mkdtempSync(join(tmpdir(), 'plota-og-'));
const mmd = join(tmp, 'architecture.mmd');
const svgOut = join(tmp, 'architecture.svg');
writeFileSync(mmd, `flowchart LR
  user([Users]) --> cdn[CloudFront]
  cdn --> api[API Gateway]
  api --> auth[Auth service]
  api --> orders[Orders service]
  orders --> db[(Orders DB)]
  orders --> q[[Event queue]]
  q --> worker[Fulfilment worker]
  worker --> db
`);
const cli = spawnSync('npm', ['run', '-s', 'cli', '--', 'render', mmd, '-o', svgOut, '--no-watermark'], { cwd: ROOT, stdio: 'inherit' });
if (cli.status !== 0) throw new Error('plota render failed');

const W = 1200, H = 630;
const card = { x: 448, y: 262, w: 704, h: 318, pad: 22 };
// the page margin of the export is trimmed: the card supplies its own
const rendered = await sharp(readFileSync(svgOut), { density: 192 }).flatten({ background: '#fbfcfe' }).png().toBuffer();
const diagram = await sharp(rendered)
  .trim({ background: '#fbfcfe', threshold: 8 })
  .resize(card.w - 2 * card.pad, card.h - 2 * card.pad, { fit: 'contain', background: '#fbfcfe' })
  .png()
  .toBuffer();
rmSync(tmp, { recursive: true, force: true });

// logo-on-dark lockup, ids prefixed so they cannot collide with the card's
const lockup = readFileSync(join(BRAND, 'logo-on-dark.svg'), 'utf8')
  .replace(/^[\s\S]*?<svg[^>]*>/, '')
  .replace(/<\/svg>\s*$/, '')
  .replace(/<!--[\s\S]*?-->/g, '');
const bullets = ['Automatic layout &amp; routing', 'Mermaid &amp; draw.io import', 'CLI + MCP for AI agents'];
const base = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <radialGradient id="ga" cx="0.9" cy="0.05" r="0.6"><stop offset="0" stop-color="#9144fc" stop-opacity=".42"/><stop offset="1" stop-color="#9144fc" stop-opacity="0"/></radialGradient>
    <radialGradient id="gb" cx="0.05" cy="1" r="0.6"><stop offset="0" stop-color="#4466ff" stop-opacity=".34"/><stop offset="1" stop-color="#4466ff" stop-opacity="0"/></radialGradient>
    <linearGradient id="gt" x1="0" x2="1"><stop offset="0" stop-color="#ca43f4"/><stop offset=".35" stop-color="#9144fc"/><stop offset=".7" stop-color="#4466ff"/><stop offset="1" stop-color="#19b6ff"/></linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="#05060d"/>
  <rect width="${W}" height="${H}" fill="url(#ga)"/>
  <rect width="${W}" height="${H}" fill="url(#gb)"/>
  <g transform="translate(64 52) scale(${64 / 222})">${lockup}</g>
  <text x="64" y="206" font-family="Bricolage Grotesque" font-weight="800" font-size="68" letter-spacing="-2.4" fill="#f3f5ff">Draw faster. <tspan fill="url(#gt)">Route smarter.</tspan></text>
  ${bullets.map((b, i) => `<g transform="translate(64 ${318 + i * 58})"><rect x="0" y="-13" width="12" height="12" rx="3" fill="url(#gt)" transform="rotate(45 6 -7)"/><text x="28" y="0" font-family="Geist" font-weight="500" font-size="25" fill="#c9cfe6">${b}</text></g>`).join('\n  ')}
  <text x="64" y="566" font-family="Geist Mono" font-weight="500" font-size="22" fill="#9ba4c2">plota.live</text>
  <rect x="${card.x}" y="${card.y}" width="${card.w}" height="${card.h}" rx="22" fill="#fbfcfe" stroke="#ffffff" stroke-opacity=".5" stroke-width="2"/>
</svg>`;

await sharp(Buffer.from(base))
  .composite([{ input: diagram, left: card.x + card.pad, top: card.y + card.pad }])
  // full colour: a palette PNG bands and speckles the background glows
  .png({ compressionLevel: 9, adaptiveFiltering: true })
  .toFile(join(PUB, 'og-image.png'));

console.log('brand assets written: favicon.svg, favicon.ico, icon-{64,128,256,384}.png, og-image.png');
