/**
 * "Use your own PowerPoint template": read a .pptx / .potx and turn its brand
 * into a Plota deck theme.
 *
 * What is read (OOXML, ECMA-376 part 1):
 *   - ppt/theme/themeN.xml   colour scheme (dk1 lt1 dk2 lt2 accent1-6 hlink)
 *                            and the major (headings) / minor (body) fonts
 *   - ppt/presentation.xml   slide size
 *   - slide master + layouts layout names, title and body placeholder boxes
 *                            (EMU → px on the 1280 × 720 slide the deck engine
 *                            draws), background fills (solid colour, or a
 *                            picture from ppt/media as a size-capped data URI)
 *                            and small pictures on the master (the logo)
 *
 * Everything here is pure and runs in the browser, the CLI and `node --test`:
 * the archive is read by `io/zipRead.ts` and the XML by `io/xmlLite.ts`.
 *
 * `themeFromPptx` maps the scheme onto the engine's colour roles and then
 * fixes contrast: every accent is darkened until white text on it reaches
 * 4.5:1, body text reaches 7:1 on the slide, and so on, so a deck built with
 * an imported theme passes the same lint as the bundled ones.
 */
import { assertPowerPoint, notPowerPointZip } from './pptx/sniff.ts';
import { openZip, type ZipReader } from '../io/zipRead.ts';
import { findAll, findFirst, parseXml, type XmlNode } from '../io/xmlLite.ts';
import type { AccentRole, DeckSpec, DeckTheme } from './types.ts';
import { THEMES } from './themes.ts';
import { contrast } from './lint.ts';
import { buildDeck, completeTheme, type DeckResult } from './deck.ts';
import { LAYOUT_CATALOG } from './catalog.ts';
import { SLIDE_H, SLIDE_W } from './workarounds.ts';
import { LAYOUT_NAMES } from './layouts.ts';

// ───────────────────────────────────────────────────────── shapes

export interface PptxColorScheme {
  name: string;
  dk1: string; lt1: string; dk2: string; lt2: string;
  accent1: string; accent2: string; accent3: string; accent4: string; accent5: string; accent6: string;
  hlink: string; folHlink: string;
}

/** A box on the 1280 × 720 slide: [x, y, w, h] in px. */
export type SlideBox = [number, number, number, number];

export interface PptxLayoutInfo {
  name: string;
  /** the layout's `type` (title, obj, secHead, twoObj, titleOnly, blank, …) */
  type?: string;
  title?: SlideBox;
  body?: SlideBox;
  /** solid background colour, when the layout sets its own */
  background?: string;
  /** true when the layout has its own background picture */
  backgroundImage?: boolean;
}

export interface PptxTemplateInfo {
  name: string;
  slide: { cx: number; cy: number; width: number; height: number; aspect: string };
  colors: PptxColorScheme;
  fonts: { major: string; minor: string };
  master: {
    background?: string;
    backgroundImage?: string;
    title?: SlideBox;
    body?: SlideBox;
    logo?: string;
  };
  /** background of the title-slide layout, used for cover and section slides */
  titleBackground?: string;
  titleBackgroundImage?: string;
  layouts: PptxLayoutInfo[];
  /** what could not be read (a missing part, an oversize picture) */
  notes: string[];
}

/** A theme the user imported, as it is stored and as `theme.json` carries it. */
export interface UserDeckTheme {
  format: 'plota-deck-theme';
  version: 1;
  id: string;
  name: string;
  source: 'pptx';
  createdAt: number;
  theme: DeckTheme;
  colors: PptxColorScheme;
  fonts: { major: string; minor: string };
  slide: PptxTemplateInfo['slide'];
  layouts: PptxLayoutInfo[];
  /** the reproduced template (pages + placeholder map), stored apart under this id */
  templateId?: string;
  /** the brand kit derived from the template (editable) */
  brand?: import('./brand.ts').BrandKit;
}

// ───────────────────────────────────────────────────────── limits

/** pictures larger than this are left out of the theme (it is stored in the browser and in theme.json) */
export const MAX_BACKGROUND_BYTES = 1_500_000;
export const MAX_LOGO_BYTES = 400_000;

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp', bmp: 'image/bmp',
};

// ───────────────────────────────────────────────────────── colour maths

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

function rgb(hex: string): [number, number, number] {
  let h = hex.replace(/^#/, '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16) || 0;
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const toHex = (r: number, g: number, b: number): string =>
  '#' + [r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('').toUpperCase();

/** `a` moved `t` of the way towards `b`. */
export function mix(a: string, b: string, t: number): string {
  const [r1, g1, b1] = rgb(a);
  const [r2, g2, b2] = rgb(b);
  return toHex(r1 + (r2 - r1) * t, g1 + (g2 - g1) * t, b1 + (b2 - b1) * t);
}

function toHsl(hex: string): [number, number, number] {
  const [r, g, b] = rgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}

function fromHsl(h: number, s: number, l: number): string {
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const ch = (t: number): number => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  if (s === 0) return toHex(l * 255, l * 255, l * 255);
  const hh = h / 360;
  return toHex(ch(hh + 1 / 3) * 255, ch(hh) * 255, ch(hh - 1 / 3) * 255);
}

const isLight = (hex: string): boolean => contrast(hex, '#000000') > contrast(hex, '#FFFFFF');

/** `c` darkened (on a light ground) or lightened (on a dark one) until it reaches `ratio` against `on`. */
export function ensureContrast(c: string, on: string, ratio: number): string {
  const towards = isLight(on) ? '#000000' : '#FFFFFF';
  let out = c;
  for (let i = 1; i <= 40 && contrast(out, on) < ratio; i++) out = mix(c, towards, i / 40);
  return out;
}

const hueDistance = (a: number, b: number): number => {
  const d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
};

// ───────────────────────────────────────────────────────── OOXML helpers

const SCHEME_KEYS = ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'] as const;

const DEFAULT_SCHEME: PptxColorScheme = {
  name: 'Office', dk1: '#000000', lt1: '#FFFFFF', dk2: '#0E2841', lt2: '#E8E8E8',
  accent1: '#156082', accent2: '#E97132', accent3: '#196B24', accent4: '#0F9ED5', accent5: '#A02B93', accent6: '#4EA72E',
  hlink: '#467886', folHlink: '#96607D',
};

/** scheme names used inside masters and layouts → the theme's slot */
const SCHEME_ALIAS: Record<string, keyof PptxColorScheme> = {
  bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2', phclr: 'accent1',
};

const PRESET: Record<string, string> = {
  black: '#000000', white: '#FFFFFF', red: '#FF0000', green: '#008000', blue: '#0000FF', yellow: '#FFFF00',
  gray: '#808080', grey: '#808080', navy: '#000080', orange: '#FFA500', purple: '#800080', teal: '#008080',
};

const COLOR_TAGS = ['a:srgbclr', 'a:sysclr', 'a:schemeclr', 'a:prstclr', 'a:scrgbclr', 'a:hslclr'];

const pct = (v: string | undefined): number => (v === undefined ? NaN : Number(v) / 100000);

/** Apply the luminance / tint / shade modifiers PowerPoint puts inside a colour element. */
function applyMods(hex: string, el: XmlNode): string {
  let out = hex;
  let [h, s, l] = toHsl(out);
  let hslTouched = false;
  for (const m of el.children) {
    const v = pct(m.attrs.val);
    if (!Number.isFinite(v)) continue;
    switch (m.tag) {
      case 'a:lummod': l *= v; hslTouched = true; break;
      case 'a:lumoff': l += v; hslTouched = true; break;
      case 'a:satmod': s *= v; hslTouched = true; break;
      case 'a:tint':
        if (hslTouched) { out = fromHsl(h, clamp01(s), clamp01(l)); hslTouched = false; }
        out = mix(out, '#FFFFFF', 1 - v); [h, s, l] = toHsl(out); break;
      case 'a:shade':
        if (hslTouched) { out = fromHsl(h, clamp01(s), clamp01(l)); hslTouched = false; }
        out = mix(out, '#000000', 1 - v); [h, s, l] = toHsl(out); break;
      default: break;
    }
  }
  return hslTouched ? fromHsl(h, clamp01(s), clamp01(l)) : out;
}

/** The colour an element holding one colour child means, or undefined. */
function colorOf(holder: XmlNode | undefined, scheme: PptxColorScheme): string | undefined {
  if (!holder) return undefined;
  const el = holder.children.find((c) => COLOR_TAGS.includes(c.tag));
  if (!el) return undefined;
  let hex: string | undefined;
  if (el.tag === 'a:srgbclr') hex = el.attrs.val ? `#${el.attrs.val}` : undefined;
  else if (el.tag === 'a:sysclr') hex = el.attrs.lastClr ? `#${el.attrs.lastClr}` : (el.attrs.val === 'window' ? '#FFFFFF' : '#000000');
  else if (el.tag === 'a:prstclr') hex = PRESET[(el.attrs.val ?? '').toLowerCase()];
  else if (el.tag === 'a:schemeclr') {
    const key = el.attrs.val ?? '';
    const slot = (SCHEME_ALIAS[key.toLowerCase()] ?? key) as keyof PptxColorScheme;
    hex = slot !== 'name' && slot in scheme ? scheme[slot] : undefined;
  } else if (el.tag === 'a:scrgbclr') {
    const lin = (v: string | undefined) => {
      const x = clamp01(pct(v) || 0);
      return (x <= 0.0031308 ? x * 12.92 : 1.055 * x ** (1 / 2.4) - 0.055) * 255;
    };
    hex = toHex(lin(el.attrs.r), lin(el.attrs.g), lin(el.attrs.b));
  } else if (el.tag === 'a:hslclr') {
    hex = fromHsl((Number(el.attrs.hue) || 0) / 60000, clamp01(pct(el.attrs.sat) || 0), clamp01(pct(el.attrs.lum) || 0));
  }
  if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) return undefined;
  return applyMods(hex.toUpperCase(), el);
}

function readScheme(themeXml: XmlNode | undefined): PptxColorScheme {
  const out: PptxColorScheme = { ...DEFAULT_SCHEME };
  const cs = themeXml && findFirst(themeXml, 'a:clrscheme');
  if (!cs) return out;
  if (cs.attrs.name) out.name = cs.attrs.name;
  // the slots reference only literal colours, so a default scheme resolves them
  for (const key of SCHEME_KEYS) {
    const el = cs.children.find((c) => c.tag === `a:${key.toLowerCase()}`);
    const hex = colorOf(el, DEFAULT_SCHEME);
    if (hex) out[key] = hex;
  }
  return out;
}

function readFonts(themeXml: XmlNode | undefined): { major: string; minor: string } {
  const fs = themeXml && findFirst(themeXml, 'a:fontscheme');
  const face = (tag: string): string => {
    const f = fs && findFirst(fs, tag);
    const latin = f?.children.find((c) => c.tag === 'a:latin');
    return (latin?.attrs.typeface ?? '').trim();
  };
  return { major: face('a:majorfont'), minor: face('a:minorfont') };
}

/** Relationship id → part path, for one part. */
async function readRels(zip: ZipReader, part: string): Promise<Map<string, { target: string; type: string }>> {
  const slash = part.lastIndexOf('/');
  const dir = part.slice(0, slash + 1);
  const relsPath = `${dir}_rels/${part.slice(slash + 1)}.rels`;
  const out = new Map<string, { target: string; type: string }>();
  const xml = await zip.text(relsPath).catch(() => undefined);
  if (!xml) return out;
  for (const r of findAll(parseXml(xml), 'relationship')) {
    if (!r.attrs.Id || !r.attrs.Target || r.attrs.TargetMode === 'External') continue;
    out.set(r.attrs.Id, { target: resolvePart(dir, r.attrs.Target), type: (r.attrs.Type ?? '').split('/').pop() ?? '' });
  }
  return out;
}

function resolvePart(dir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = (dir + target).split('/');
  const out: string[] = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p && p !== '.') out.push(p);
  }
  return out.join('/');
}

function bytesToBase64(bytes: Uint8Array): string {
  const B = (globalThis as { Buffer?: { from(b: Uint8Array): { toString(enc: string): string } } }).Buffer;
  if (B) return B.from(bytes).toString('base64');
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function mediaDataUri(zip: ZipReader, part: string, cap: number, notes: string[]): Promise<string | undefined> {
  const ext = part.split('.').pop()?.toLowerCase() ?? '';
  const mime = IMAGE_MIME[ext];
  if (!mime) { notes.push(`${part.split('/').pop()}: ${ext.toUpperCase()} pictures cannot be shown in a browser (left out)`); return undefined; }
  const bytes = await zip.read(part).catch(() => undefined);
  if (!bytes) return undefined;
  if (bytes.length > cap) {
    notes.push(`${part.split('/').pop()}: ${Math.round(bytes.length / 1024)} KB is over the ${Math.round(cap / 1024)} KB limit (left out)`);
    return undefined;
  }
  return `data:${mime};base64,${bytesToBase64(bytes)}`;
}

interface Background { color?: string; imagePart?: string }

function readBackground(root: XmlNode, scheme: PptxColorScheme, rels: Map<string, { target: string }>): Background | undefined {
  const csld = findFirst(root, 'p:csld');
  const bg = csld?.children.find((c) => c.tag === 'p:bg');
  if (!bg) return undefined;
  const pr = bg.children.find((c) => c.tag === 'p:bgpr');
  if (pr) {
    const solid = pr.children.find((c) => c.tag === 'a:solidfill');
    if (solid) return { color: colorOf(solid, scheme) };
    const grad = pr.children.find((c) => c.tag === 'a:gradfill');
    if (grad) {
      const stop = findFirst(grad, 'a:gs');
      return { color: colorOf(stop, scheme) };
    }
    const blip = pr.children.find((c) => c.tag === 'a:blipfill');
    if (blip) {
      const id = findFirst(blip, 'a:blip')?.attrs['r:embed'];
      const rel = id ? rels.get(id) : undefined;
      return { imagePart: rel?.target };
    }
    return undefined;
  }
  const ref = bg.children.find((c) => c.tag === 'p:bgref');
  if (ref) return { color: colorOf(ref, scheme) };
  return undefined;
}

interface Placeholder { type: string; idx?: string; box?: SlideBox }

function readPlaceholders(root: XmlNode, sx: number, sy: number): Placeholder[] {
  const out: Placeholder[] = [];
  for (const sp of findAll(root, 'p:sp')) {
    const ph = findFirst(sp, 'p:ph');
    if (!ph) continue;
    const xfrm = findFirst(sp.children.find((c) => c.tag === 'p:sppr') ?? sp, 'a:xfrm');
    const off = xfrm && findFirst(xfrm, 'a:off');
    const ext = xfrm && findFirst(xfrm, 'a:ext');
    const box: SlideBox | undefined = off && ext
      ? [Number(off.attrs.x) * sx, Number(off.attrs.y) * sy, Number(ext.attrs.cx) * sx, Number(ext.attrs.cy) * sy]
        .map((v) => Math.round((Number.isFinite(v) ? v : 0) * 10) / 10) as SlideBox
      : undefined;
    out.push({ type: ph.attrs.type ?? (ph.attrs.idx ? 'body' : 'obj'), idx: ph.attrs.idx, box });
  }
  return out;
}

const isTitle = (p: Placeholder): boolean => p.type === 'title' || p.type === 'ctrTitle';
const isBody = (p: Placeholder): boolean => p.type === 'body' || p.type === 'obj' || p.type === 'subTitle';

interface Picture { part: string; box: SlideBox }

function readPictures(root: XmlNode, rels: Map<string, { target: string }>, sx: number, sy: number): Picture[] {
  const out: Picture[] = [];
  for (const pic of findAll(root, 'p:pic')) {
    const id = findFirst(pic, 'a:blip')?.attrs['r:embed'];
    const rel = id ? rels.get(id) : undefined;
    const xfrm = findFirst(pic, 'a:xfrm');
    const off = xfrm && findFirst(xfrm, 'a:off');
    const ext = xfrm && findFirst(xfrm, 'a:ext');
    if (!rel || !off || !ext) continue;
    out.push({ part: rel.target, box: [Number(off.attrs.x) * sx, Number(off.attrs.y) * sy, Number(ext.attrs.cx) * sx, Number(ext.attrs.cy) * sy] });
  }
  return out;
}

// ───────────────────────────────────────────────────────── parse

const baseName = (fileName: string | undefined): string =>
  (fileName ?? '').split(/[\\/]/).pop()?.replace(/\.(pptx|potx|pptm|potm)$/i, '').replace(/[_]+/g, ' ').trim() || '';

/** Read a PowerPoint file (.pptx or .potx bytes) into a template description. */
export async function parsePptxTemplate(bytes: Uint8Array | ArrayBuffer, fileName?: string): Promise<PptxTemplateInfo> {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  assertPowerPoint(data, fileName);
  let zip: ZipReader;
  try { zip = openZip(data); } catch (e) { throw new Error(`${fileName ?? 'the file'} cannot be unpacked — the ZIP container is damaged (${(e as Error).message}) — re-save it from PowerPoint, or re-download it`); }
  if (!zip.has('ppt/presentation.xml')) throw notPowerPointZip(zip.entries.map((e) => e.name), fileName);
  const notes: string[] = [];
  const xml = async (part: string): Promise<XmlNode | undefined> => {
    const t = await zip.text(part).catch(() => undefined);
    return t ? parseXml(t) : undefined;
  };

  // slide size
  const pres = await xml('ppt/presentation.xml');
  const sz = pres && findFirst(pres, 'p:sldsz');
  const cx = Number(sz?.attrs.cx) || 12192000;
  const cy = Number(sz?.attrs.cy) || 6858000;
  const sx = SLIDE_W / cx;
  const sy = SLIDE_H / cy;
  const ratio = cx / cy;
  const aspect = Math.abs(ratio - 16 / 9) < 0.02 ? '16:9' : Math.abs(ratio - 4 / 3) < 0.02 ? '4:3'
    : Math.abs(ratio - 16 / 10) < 0.02 ? '16:10' : `${ratio.toFixed(2)}:1`;
  if (aspect !== '16:9') notes.push(`the template is ${aspect}; Plota slides are 16:9, so positions are stretched to fit`);

  // the first slide master, through the presentation's relationships
  const presRels = await readRels(zip, 'ppt/presentation.xml');
  // the first master in the presentation's own list (the rels file has no order)
  const firstId = pres ? findFirst(pres, 'p:sldmasterid')?.attrs['r:id'] : undefined;
  const masterPart = (firstId ? presRels.get(firstId)?.target : undefined)
    ?? [...presRels.values()].find((r) => r.type === 'slideMaster')?.target
    ?? zip.entries.map((e) => e.name).filter((n) => /^ppt\/slideMasters\/slideMaster\d+\.xml$/.test(n)).sort()[0];
  const masterRels = masterPart ? await readRels(zip, masterPart) : new Map<string, { target: string; type: string }>();
  const themePart = [...masterRels.values()].find((r) => r.type === 'theme')?.target
    ?? [...presRels.values()].find((r) => r.type === 'theme')?.target
    ?? 'ppt/theme/theme1.xml';
  const themeXml = await xml(themePart);
  if (!themeXml) notes.push('no theme part: the Office default colours are used');
  const colors = readScheme(themeXml);
  const fonts = readFonts(themeXml);
  const themeName = themeXml ? findFirst(themeXml, 'a:theme')?.attrs.name : undefined;

  // master: background, placeholders, logo
  const master: PptxTemplateInfo['master'] = {};
  let titleBackground: string | undefined;
  let titleBackgroundImage: string | undefined;
  const layouts: PptxLayoutInfo[] = [];
  const masterXml = masterPart ? await xml(masterPart) : undefined;
  if (masterXml && masterPart) {
    const bg = readBackground(masterXml, colors, masterRels);
    if (bg?.color) master.background = bg.color;
    if (bg?.imagePart) master.backgroundImage = await mediaDataUri(zip, bg.imagePart, MAX_BACKGROUND_BYTES, notes);
    const ph = readPlaceholders(masterXml, sx, sy);
    master.title = ph.find(isTitle)?.box;
    master.body = ph.find(isBody)?.box;
    // a logo is a small picture on the master, not a full-bleed one
    const small = readPictures(masterXml, masterRels, sx, sy)
      .filter((p) => p.box[2] < SLIDE_W * 0.4 && p.box[3] < SLIDE_H * 0.3 && p.box[2] > 4 && p.box[3] > 4)
      .sort((a, b) => b.box[2] * b.box[3] - a.box[2] * a.box[3]);
    for (const p of small) {
      master.logo = await mediaDataUri(zip, p.part, MAX_LOGO_BYTES, notes);
      if (master.logo) break;
    }

    // layouts, in the master's order
    const idList = findFirst(masterXml, 'p:sldlayoutidlst');
    const ordered = idList
      ? idList.children.map((c) => masterRels.get(c.attrs['r:id'] ?? '')?.target).filter((t): t is string => !!t)
      : [...masterRels.values()].filter((r) => r.type === 'slideLayout').map((r) => r.target);
    for (const part of ordered) {
      const lx = await xml(part);
      if (!lx) continue;
      const root = findFirst(lx, 'p:sldlayout');
      const name = findFirst(lx, 'p:csld')?.attrs.name ?? part.split('/').pop()!.replace(/\.xml$/, '');
      const lrels = await readRels(zip, part);
      const lph = readPlaceholders(lx, sx, sy);
      const lbg = readBackground(lx, colors, lrels);
      const type = root?.attrs.type;
      const info: PptxLayoutInfo = { name };
      if (type) info.type = type;
      const title = lph.find(isTitle);
      const body = lph.find(isBody);
      if (title) info.title = title.box ?? master.title;
      if (body) info.body = body.box ?? master.body;
      if (lbg?.color) info.background = lbg.color;
      if (lbg?.imagePart) info.backgroundImage = true;
      layouts.push(info);
      if (type === 'title' && !titleBackground && !titleBackgroundImage) {
        titleBackground = lbg?.color;
        if (lbg?.imagePart) titleBackgroundImage = await mediaDataUri(zip, lbg.imagePart, MAX_BACKGROUND_BYTES, notes);
      }
    }
  } else {
    notes.push('no slide master: only the theme colours and fonts were read');
  }

  return {
    name: baseName(fileName) || themeName || colors.name || 'My template',
    slide: { cx, cy, width: Math.round(cx / 9525), height: Math.round(cy / 9525), aspect },
    colors, fonts, master, titleBackground, titleBackgroundImage, layouts, notes,
  };
}

// ───────────────────────────────────────────────────────── theme mapping

/** target hue for each named accent role */
const ROLE_HUE: [AccentRole, number][] = [['red', 355], ['green', 135], ['blue', 215], ['teal', 178], ['amber', 38], ['violet', 275]];

export const slugify = (s: string): string =>
  s.toLowerCase().normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_-]+/g, '-').slice(0, 40) || 'template';

/** The engine theme a PowerPoint template stands for. */
export function themeFromPptx(info: PptxTemplateInfo): DeckTheme {
  const c = info.colors;
  const masterBg = info.master.background;
  const dark = masterBg ? !isLight(masterBg) : false;
  const W = '#FFFFFF';
  const K = '#000000';
  const accentsRaw = [c.accent1, c.accent2, c.accent3, c.accent4, c.accent5, c.accent6];
  const fallback = dark ? THEMES.midnight : THEMES.aero;

  const bg = dark ? masterBg! : (masterBg ?? (isLight(c.lt1) ? c.lt1 : W));
  const inkSeed = dark
    ? (isLight(c.lt1) ? c.lt1 : W)
    : [c.dk2, c.dk1].find((x) => contrast(x, bg) >= 7) ?? c.dk1;
  const ink = ensureContrast(inkSeed, bg, 7);
  const text = ensureContrast(mix(ink, bg, 0.14), bg, 7);
  let mute = ensureContrast(mix(ink, bg, 0.42), bg, 4.6);
  const line = mix(ink, bg, dark ? 0.8 : 0.84);
  const frame = dark ? bg : mix(ink, bg, 0.88);
  const lt2Usable = !dark && isLight(c.lt2) && contrast(c.lt2, bg) < 1.2 && c.lt2.toUpperCase() !== bg.toUpperCase();
  const surface = lt2Usable ? c.lt2 : mix(ink, bg, dark ? 0.9 : 0.955);

  // a fill colour carries white text, so every accent fill reaches 4.5:1 against white
  // and, on light slides, accent text on a panel reaches it too
  const fillable = (x: string): string => {
    const f = ensureContrast(x, W, 4.6);
    return dark ? f : ensureContrast(f, mix(surface, K, 0.03), 4.6);
  };
  const accent = fillable(c.accent1);
  const dk2Dark = contrast(c.dk2, W) >= 7 && toHsl(c.dk2)[1] > 0.08;
  const primary = dark ? accent : (dk2Dark ? c.dk2 : ensureContrast(accent, W, 7));

  // named roles: the template accent closest in hue, else the bundled colour
  const used = new Set<number>([0]);
  const accents = { ...fallback.accents, primary, ink, accent, mute } as Record<AccentRole, string>;
  for (const [role, hue] of ROLE_HUE) {
    let best = -1;
    let bestD = 30;
    accentsRaw.forEach((x, i) => {
      if (used.has(i)) return;
      const [h, s] = toHsl(x);
      if (s < 0.2) return;
      const d = hueDistance(h, hue);
      if (d < bestD) { bestD = d; best = i; }
    });
    if (best >= 0) { used.add(best); accents[role] = fillable(accentsRaw[best]); }
    else accents[role] = fillable(fallback.accents[role]);
  }
  const tints = {} as Record<AccentRole, string>;
  for (const k of Object.keys(accents) as AccentRole[]) tints[k] = mix(accents[k], bg, dark ? 0.84 : 0.9);
  tints.mute = surface;
  // secondary text sits on panels and tints as well as on the slide
  const grounds = [bg, surface, ...Object.values(tints)];
  const lowest = grounds.reduce((a, b) => (contrast(mute, b) < contrast(mute, a) ? b : a));
  mute = ensureContrast(mute, lowest, 4.6);
  accents.mute = mute;
  if (!dark) {
    for (const k of Object.keys(accents) as AccentRole[]) {
      const worst = grounds.reduce((a, b) => (contrast(accents[k], b) < contrast(accents[k], a) ? b : a));
      if (k !== 'mute') accents[k] = ensureContrast(accents[k], worst, 4.6);
    }
  }

  // dark slides: the title layout's own background when it is dark, else the brand's darkest colour
  const titleBg = info.titleBackground && !isLight(info.titleBackground) ? info.titleBackground : undefined;
  const darkSeed = titleBg ?? (dark ? mix(bg, K, 0.35) : (contrast(primary, W) >= 9 ? primary : mix(primary, K, 0.45)));
  const darkBg = ensureContrast(darkSeed, W, 10);
  const darkSurface = mix(darkBg, W, 0.07);
  const darkLine = mix(darkBg, W, 0.16);
  const darkText = ensureContrast(mix(W, darkBg, 0.2), darkBg, 7);
  const darkMute = ensureContrast(mix(W, darkBg, 0.45), darkBg, 4.6);
  const brandBright = accentsRaw.find((x) => toHsl(x)[1] >= 0.3) ?? c.accent1;
  const darkAccent = ensureContrast(brandBright, darkBg, 4.6);
  const codeBg = mix(darkBg, K, 0.25);

  const theme: DeckTheme = {
    id: `user-${slugify(info.name)}`,
    label: `${info.name} — imported from PowerPoint`,
    bg, frame, surface, ink, text, mute, line, primary, onAccent: W,
    radius: 8,
    fontHead: info.fonts.major || fallback.fontHead,
    fontBody: info.fonts.minor || info.fonts.major || fallback.fontBody,
    fontMono: fallback.fontMono,
    accents, tints,
    darkBg, darkSurface, darkLine, darkInk: W, darkText, darkMute, darkAccent,
    codeBg, codeText: mix(W, codeBg, 0.1), codeMute: ensureContrast(mix(W, codeBg, 0.5), codeBg, 4.6),
    chartNeutral: mix(ink, bg, 0.75),
    heat: [...fallback.heat],
  };
  if (dark) {
    const ta = {} as Record<AccentRole, string>;
    for (const k of Object.keys(accents) as AccentRole[]) {
      const worst = grounds.reduce((a, b) => (contrast(accents[k], b) < contrast(accents[k], a) ? b : a));
      ta[k] = ensureContrast(accents[k], worst, 4.6);
    }
    ta.ink = ink;
    ta.mute = mute;
    theme.textAccents = ta;
  }
  if (info.master.logo) theme.logo = info.master.logo;
  if (info.master.backgroundImage) {
    if (dark) theme.darkBgImage = info.master.backgroundImage;
    else theme.bgImage = info.master.backgroundImage;
  }
  if (info.titleBackgroundImage) theme.darkBgImage = info.titleBackgroundImage;
  return theme;
}

/** Parse a .pptx and wrap the result as a storable user theme. */
export async function importPptxTemplate(bytes: Uint8Array | ArrayBuffer, fileName?: string, now = Date.now()): Promise<UserDeckTheme & { notes: string[] }> {
  const info = await parsePptxTemplate(bytes, fileName);
  const theme = themeFromPptx(info);
  return {
    format: 'plota-deck-theme', version: 1,
    id: theme.id, name: info.name, source: 'pptx', createdAt: now,
    theme, colors: info.colors, fonts: info.fonts, slide: info.slide, layouts: info.layouts,
    notes: info.notes,
  };
}

// ───────────────────────────────────────────────────────── starter deck

/** Six slides (title, agenda, section, content, diagram, closing) to start a deck in a theme. */
export function starterDeckSpec(name: string): DeckSpec {
  const brand = name.trim().slice(0, 40) || 'Our team';
  return {
    meta: { id: `deck_${slugify(brand)}`, title: `${brand} presentation`, footer: `${brand}  |  Presentation` },
    slides: [
      {
        layout: 'cover', kicker: brand, title: 'Presentation title',
        subtitle: 'One sentence on what this deck is about and who it is for',
        byline: `Presenter name\n${brand} · ${new Date().getFullYear()}`,
      },
      {
        layout: 'agenda', kicker: 'Agenda', title: 'Four chapters, from context to next steps',
        items: [
          'Context | Where we are and why it matters',
          'Approach | What we propose and how it works',
          'Architecture | The moving parts and how they connect',
          'Next steps | Decisions, owners and dates',
        ],
        pages: [3, 4, 5, 6],
      },
      {
        layout: 'section', number: 1, title: 'Context',
        subtitle: 'The situation in one or two sentences',
        points: ['Current state', 'What is changing', 'Why now'],
      },
      {
        layout: 'cards', kicker: 'Approach', title: 'Three ideas carry the proposal', badge: 'Proposal',
        style: 'accent',
        items: [
          { title: 'First idea', body: 'What it is and the result it brings, in one or two lines.', icon: 'check', color: 'accent' },
          { title: 'Second idea', body: 'What it is and the result it brings, in one or two lines.', icon: 'layers', color: 'blue' },
          { title: 'Third idea', body: 'What it is and the result it brings, in one or two lines.', icon: 'rocket', color: 'green' },
        ],
        takeaway: 'State the conclusion the audience should remember.',
      },
      {
        layout: 'architecture', kicker: 'Architecture', title: 'Three parts work together',
        subtitle: 'Replace the boxes with your own system',
        zones: [{ at: [0, 0, 8, 6], label: 'Platform', color: 'accent' }, { at: [8, 0, 4, 6], label: 'Users', color: 'blue' }],
        nodes: [
          { id: 'app', at: [0, 1, 4, 2], title: 'Application', sub: 'web and mobile', icon: 'laptop', color: 'accent' },
          { id: 'api', at: [4, 1, 4, 2], title: 'Service', sub: 'API', icon: 'api', color: 'accent' },
          { id: 'db', at: [4, 3, 4, 2], title: 'Data store', sub: 'records', icon: 'db', color: 'primary', variant: 'dark' },
          { id: 'user', at: [8, 1, 4, 2], title: 'Customer', sub: 'browser', icon: 'user', color: 'blue', variant: 'soft' },
        ],
        links: [
          { from: 'user', to: 'api', sides: 'we' },
          { from: 'app', to: 'api', label: 'calls' },
          { from: 'api', to: 'db', sides: 'sn', label: 'reads' },
        ],
      },
      {
        layout: 'closing', title: 'Thank you',
        items: [
          { title: 'Decision', body: 'What we ask for today.' },
          { title: 'Owner', body: 'Who takes it forward.' },
          { title: 'Next date', body: 'When we meet again.' },
        ],
        byline: `${brand} — questions and contact`,
      },
    ],
  } as DeckSpec;
}

/** The starter deck, built in a user theme — on the template's own layouts when one is given. */
export function buildStarterDeck(t: Pick<UserDeckTheme, 'name' | 'theme'> & { brand?: UserDeckTheme['brand'] }, template?: unknown): DeckResult {
  if (template) return buildDeck(starterDeckSpec(t.name), { template: template as Record<string, unknown>, ...(t.brand ? { brand: t.brand } : {}) });
  return buildDeck(starterDeckSpec(t.name), { theme: t.theme, ...(t.brand ? { brand: t.brand } : {}) });
}

// ───────────────────────────────────────────────────────── theme.json and SKILL.md

/** `theme.json`: the user theme without anything that only the browser needs. */
export function themeFileJson(t: UserDeckTheme): string {
  const { format, version, id, name, source, createdAt, theme, colors, fonts, slide, layouts, brand } = t;
  return JSON.stringify({ format, version, id, name, source, createdAt, theme, colors, fonts, slide, layouts, ...(brand ? { brand } : {}) }, null, 2) + '\n';
}

/**
 * A theme file as `plota deck --theme` reads it: a `theme.json` written by
 * the importer, or a bare deck theme object. Missing tokens are filled in.
 */
export function readThemeFile(text: string): DeckTheme {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) { throw new Error(`theme file is not valid JSON: ${(e as Error).message}`); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('a theme file is a JSON object');
  const obj = raw as Record<string, unknown>;
  const theme = (obj.theme && typeof obj.theme === 'object' ? obj.theme : obj) as Record<string, unknown>;
  const hex = /^#[0-9a-f]{3,8}$/i;
  const bad = ['bg', 'ink', 'text', 'primary', 'darkBg'].filter((k) => theme[k] !== undefined && !hex.test(String(theme[k])));
  if (bad.length) throw new Error(`theme file: ${bad.join(', ')} must be #hex colours`);
  if (!['bg', 'ink', 'primary', 'accents'].some((k) => k in theme)) throw new Error('theme file has no colours (expected bg, ink, primary or accents)');
  const id = typeof theme.id === 'string' ? theme.id : (typeof obj.name === 'string' ? `user-${slugify(obj.name)}` : 'custom');
  const brand = obj.brand && typeof obj.brand === 'object' ? obj.brand as DeckTheme['brand'] : undefined;
  return completeTheme({ ...theme, id, ...(brand ? { brand } : {}) });
}

export const skillFolderName = (t: Pick<UserDeckTheme, 'name'>): string => `${slugify(t.name)}-deck`;

/** SKILL.md for coding agents: the brand rules and how to build a deck with `theme.json`. */
export function brandSkillMarkdown(t: UserDeckTheme, o: { template?: boolean } = {}): string {
  const th = t.theme;
  const name = t.name;
  const skill = skillFolderName(t);
  const role = (r: string, v: string, use: string): string => `| ${r} | \`${v}\` | ${use} |`;
  const layoutLines = t.layouts.length
    ? t.layouts.map((l) => {
      const box = (b?: SlideBox) => (b ? `${Math.round(b[0])},${Math.round(b[1])} ${Math.round(b[2])}×${Math.round(b[3])}` : '—');
      return `| ${l.name} | ${l.type ?? '—'} | ${box(l.title)} | ${box(l.body)} |`;
    }).join('\n')
    : '| (none found) | | | |';
  const scheme = t.colors;
  return `---
name: ${skill}
description: Build presentations in the ${name} brand with Plota — the brand's colours, fonts and slide rules, imported from its PowerPoint template. Use for any deck, slides or keynote for ${name}.
---

# ${name} presentations with Plota

This skill carries the ${name} brand, imported from its PowerPoint template, as a
Plota deck theme (\`theme.json\`, next to this file). Write a deck spec (JSON), then
build it with the theme:

\`\`\`bash
npx @plota/cli deck talk.json --theme ./theme.json -o talk.diagram.json   # editable Plota document
npx @plota/cli deck talk.json --theme ./theme.json -o talk.html           # one offline HTML deck
npx @plota/cli deck talk.json --theme ./theme.json --lint                 # check only
\`\`\`

\`theme.json\` lives in this skill's folder; pass its path. A build exits 1 when text
overflows or leaves a slide: shorten the text, never shrink the slide.
${o.template ? `
## Build on the template's own layouts

\`template.diagram.json\` (next to this file) reproduces every layout of the PowerPoint
template as Plota pages. Build on it and each slide takes the matching layout (cover,
section, title and content, two contents, picture with caption, end slide), with all
brand graphics, and the text laid into its placeholders:

\`\`\`bash
npx @plota/cli deck talk.json --template ./template.diagram.json -o talk.diagram.json
\`\`\`

Layout kinds the template lacks (cards, process, architecture, chart, …) are drawn by the
Plota layout on the template's title layout. Open \`template.diagram.json\` in Plota to see
every layout before writing the spec.
` : ''}${t.brand ? `
## Brand kit

\`brand.json\` holds the brand tokens (colour roles, chart palette, fonts and sizes, logos,
footer and disclaimer, element styles). Pass it with \`--brand ./brand.json\`, or put a
patch in the spec as \`"brand": { "chrome": { "footer": { "text": "…" } } }\`.
` : ''}

## Deck spec

\`{ "meta": { "title": "...", "footer": "${name}  |  ..." }, "slides": [ ... ] }\`. Every
slide names a layout and carries content only, never coordinates. Every content layout
also takes \`kicker\`, \`subtitle\`, \`badge\` and \`takeaway\`.

| Layout | Required fields |
|---|---|
${LAYOUT_NAMES.map((l) => `| \`${l}\` | ${LAYOUT_CATALOG[l].required.map((f) => `\`${f}\``).join(', ')} |`).join('\n')}

\`[]\` marks a non-empty list. Items: cards \`{ title, body, icon?, color? }\`, process steps
\`{ title, body? }\`, kpis \`{ value, label, note? }\`, timeline \`{ date, title, body? }\`,
agenda \`"Title | one-line description"\`.

\`\`\`json
{ "meta": { "title": "Quarterly review", "footer": "${name}  |  Q3 review" },
  "slides": [
    { "layout": "cover", "kicker": "${name}", "title": "Q3 review", "subtitle": "Results and next steps" },
    { "layout": "cards", "title": "Three results matter this quarter",
      "items": [{ "title": "Growth", "body": "Revenue up 12%.", "color": "accent" },
                { "title": "Quality", "body": "Incidents halved.", "color": "green" },
                { "title": "Reach", "body": "Two new regions live.", "color": "blue" }] },
    { "layout": "closing", "title": "Thank you" } ] }
\`\`\`

## Palette roles

| Role | Colour | Use for |
|---|---|---|
${role('primary', th.primary, 'title bar, default card and pill fill, the main brand colour')}
${role('accent', th.accents.accent, 'kickers, highlights, the one thing to look at')}
${role('ink', th.ink, 'titles and headings')}
${role('text', th.text, 'body text')}
${role('mute', th.mute, 'captions, footers, secondary text')}
${role('bg', th.bg, 'content slide background')}
${role('surface', th.surface, 'panels and soft cards')}
${role('darkBg', th.darkBg, 'cover, section, quote and closing slides')}
${role('darkAccent', th.darkAccent, 'accent text on dark slides')}
${(['blue', 'teal', 'green', 'amber', 'red', 'violet'] as AccentRole[]).map((r) => role(r, th.accents[r], 'secondary series, status colours')).join('\n')}

Colour fields in a spec (\`color\`, \`marker_color\`, \`takeaway_color\`) take these role
names. Prefer roles to literal \`#hex\`: the theme has already adjusted every role for
contrast (white text on fills ≥ 4.5:1, body text ≥ 7:1).

Source scheme "${scheme.name}": dk1 ${scheme.dk1} · lt1 ${scheme.lt1} · dk2 ${scheme.dk2} · lt2 ${scheme.lt2} ·
accents ${[scheme.accent1, scheme.accent2, scheme.accent3, scheme.accent4, scheme.accent5, scheme.accent6].join(' ')} · link ${scheme.hlink}.

## Typography

- Headings: **${th.fontHead}** (the template's major font)
- Body: **${th.fontBody}** (the template's minor font)
- Code: ${th.fontMono}

## Template layouts

The PowerPoint template is ${t.slide.aspect} (${t.slide.width} × ${t.slide.height} px). Its layouts, with
title and body placeholders on Plota's 1280 × 720 slide (x,y w×h):

| Layout | Type | Title | Body |
|---|---|---|---|
${layoutLines}

Map them to Plota layouts: Title Slide → \`cover\`; Section Header → \`section\`;
Title and Content → \`cards\`, \`process\`, \`table\` or \`agenda\`; Two Content /
Comparison → \`comparison\`; Title Only → \`architecture\`, \`chart\`, \`timeline\`;
closing slide → \`closing\`.

## Do

- One message per slide; make the title the conclusion ("Latency fell 40% after caching").
- Open with \`cover\`, follow with \`agenda\`, mark chapters with \`section\`, end with \`closing\`.
- Use \`primary\` for structure and \`accent\` for the one thing to notice; at most three
  accent colours on one slide.
- Keep body text to two lines per card and six bullets per slide.
- Put the brand name in \`meta.footer\`.${th.logo ? '\n- The logo is drawn by the theme in the footer of every content slide; do not add it again.' : ''}

## Don't

- Don't set colours outside the palette or change fonts per slide.
- Don't put coordinates in a spec or stack text to fill space.
- Don't ignore lint errors (OVERFLOW, OFFSLIDE); fix the content and rebuild.
- Don't use the bundled \`aero\` / \`studio\` / \`midnight\` themes for ${name} decks.
`;
}
