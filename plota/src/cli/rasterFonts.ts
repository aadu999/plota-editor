/**
 * Bundled Inter Display for the CLI's PNG path (QUALITY-6).
 *
 * sharp rasterises SVG with librsvg, which ignores `@font-face` and reads
 * fonts through fontconfig only (and only sfnt files, not WOFF2). So before
 * sharp is loaded the TrueType faces are written to a private directory and
 * `FONTCONFIG_FILE` points at a config that adds it to the system's — the PNG
 * then draws in the face `style/interMetrics.ts` measured, on any machine.
 */
import { mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { privateTmpDir } from './safePath.ts';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { INTER_TTF_GZ } from '../style/interFontRaster.ts';
import { contentKey } from '../io/assetStore.ts';

let done = false;
let dirMemo: string | undefined;
// private to this user (see privateTmpDir): fontconfig parses what is in it
const fontDir = (): string => (dirMemo ??= privateTmpDir('plota-fonts-v1'));

/**
 * A document's own fonts (`style/docFonts.ts`: an imported template's embedded
 * faces) go into the same private directory, so the PNG draws in them too —
 * fontconfig reads the directory when sharp first loads, so the first
 * document rendered in a process is the one whose faces are certain to count.
 */
export function installRasterFonts(docFonts: { src: string }[] = []): void {
  const dir = fontDir();
  for (const f of docFonts) {
    try {
      const m = /^data:[^;,]+;base64,(.*)$/.exec(f.src);
      if (!m) continue;
      mkdirSync(dir, { recursive: true });
      const file = join(dir, `doc-${contentKey(f.src)}.ttf`);
      if (!existsSync(file)) writeFileSync(file, Buffer.from(m[1], 'base64'));
    } catch { /* falls back to the system faces */ }
  }
  if (done) return;
  done = true;
  try {
    mkdirSync(join(dir, 'cache'), { recursive: true });
    for (const [w, b64] of Object.entries(INTER_TTF_GZ)) {
      const f = join(dir, `InterDisplay-${w}.ttf`);
      if (!existsSync(f)) writeFileSync(f, gunzipSync(Buffer.from(b64, 'base64')));
    }
    const base = process.env.FONTCONFIG_FILE || '/etc/fonts/fonts.conf';
    const conf = join(dir, 'fonts.conf');
    writeFileSync(conf,
      '<?xml version="1.0"?>\n<!DOCTYPE fontconfig SYSTEM "fonts.dtd">\n<fontconfig>\n' +
      `  <include ignore_missing="yes">${base}</include>\n  <dir>${dir}</dir>\n  <cachedir>${join(dir, 'cache')}</cachedir>\n` +
      '</fontconfig>\n');
    process.env.FONTCONFIG_FILE = conf;
  } catch {
    // no writable temp dir: the PNG falls back to the system faces
  }
}
