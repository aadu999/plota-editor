/**
 * PowerPoint → Plota: every layout of every master, and every slide, rebuilt
 * as a Plota page that looks like the PowerPoint.
 *
 * A page is drawn the way PowerPoint composes it: the background (slide →
 * layout → master), the master's shapes (unless the layout or slide hides
 * them), the layout's shapes, then the slide's. A placeholder inherits its
 * position, fill, outline, body properties and text styles from the layout
 * placeholder it matches and from the master's, and its paragraphs from the
 * master text styles. On a layout page placeholders show their prompt text;
 * on a slide only the placeholders the slide fills are drawn.
 *
 * Each page also yields a placeholder map (which nodes are the title, body,
 * picture, footer, … placeholders, their box and their resolved text styles),
 * which is what the deck builder's template mode fills.
 */
import { captureOoxml } from './write/ooxml.ts';
import type { DiagramFile, Doc } from '../../engine/types';
import { Page } from '../page.ts';
import { completeTheme } from '../deck.ts';
import { type BrandKit, brandFromTheme } from '../brand.ts';
import { parsePptxTemplate, themeFromPptx, slugify } from '../pptxTemplate.ts';
import type { DeckTheme } from '../types.ts';
import { SLIDE_H, SLIDE_W } from '../workarounds.ts';
import { type ColorCtx, colorOf, colorChild, resolveColor, luminance } from './color.ts';
import { type El, find, kid, kids, num, path, bool } from './xml.ts';
import { shapeGeometry, presetAdj, KNOWN_PRESETS } from './geom.ts';
import {
  type Mat, type Fill, type Line, type PicFx, type Stop, type Crop, type Shadow, Writer, IDENT, mul, apply, translate, scale, rotateAbout,
  decompose, transformCmds, bytesToBase64, isDashed,
} from './draw.ts';
import {
  type BodyStyle, type ParaStyle, type FontScheme, type Para, DEFAULT_RUN, baseParaStyle, bodyStyle, layoutParagraphs,
  levelStyle, readParagraphs, mergeRun, weightOf,
} from './text.ts';
import { type Pkg, type Master, type Layout, type Slide, openPackage, matchLayoutPh, matchMasterPh, phFamily } from './package.ts';
import { drawChart } from './chart.ts';
import { unwrapEmbeddedFont, sfntMetrics } from './embeddedFont.ts';
import { registerEmbeddedMetrics } from './fontMetrics.ts';
import type { DocFont } from '../../style/docFonts.ts';
import type { TemplateLayout, TemplatePlaceholder, SlideTemplate, TemplateSample, TemplateFidelity } from './template.ts';
import { TEMPLATE_FORMAT, classifyLayout, slideLayout, graphicsOf } from './template.ts';

export interface ConvertOptions {
  /** keep the masters, layouts and theme parts for the PowerPoint export (default true) */
  keepParts?: boolean;
  fileName?: string;
  /** pictures over this many bytes are offered to `shrinkImage`, or left out (default 6 MB) */
  maxImageBytes?: number;
  /** make a large picture smaller (the browser passes a canvas resampler) */
  shrinkImage?: (bytes: Uint8Array, mime: string) => Promise<{ bytes: Uint8Array; mime: string } | undefined>;
  /** drop a layout that renders exactly like an earlier one (default true) */
  dedupe?: boolean;
  /** include the sample slides (default true) */
  slides?: boolean;
  now?: number;
}

export interface ConvertResult {
  file: DiagramFile;
  template: SlideTemplate;
  notes: string[];
}

const IMAGE_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp', bmp: 'image/bmp',
};

const DEFAULT_PROMPT: Record<string, string> = {
  title: 'Click to add title', ctrTitle: 'Click to add title', subTitle: 'Click to add subtitle', body: 'Click to add text',
  obj: 'Click to add text', dt: '', ftr: '', sldNum: '', pic: 'Picture', chart: 'Chart', tbl: 'Table', media: 'Media', clipArt: 'Picture',
  dgm: 'SmartArt',
};

interface Env {
  pkg: Pkg;
  k: number;
  ox: number;
  oy: number;
  master: Master;
  layout: Layout;
  slide?: Slide;
  /** the part whose relationships resolve this shape's pictures */
  rels: Map<string, { target: string; type: string; external?: boolean }>;
  cc: ColorCtx;
  fonts: FontScheme;
  w: Writer;
  /** layout page: placeholders show prompts */
  mode: 'layout' | 'slide';
  /** which tree the shape is from */
  origin: 'master' | 'layout' | 'slide';
  notes: Set<string>;
  media: MediaCache;
  phs: TemplatePlaceholder[];
  /** a slide's free text boxes (not placeholders): the slots a slide-derived layout fills */
  free: TemplatePlaceholder[];
  slideNum?: number;
  /** what a date field shows */
  today: number;
}

interface MediaCache {
  get(part: string): Promise<{ src: string; w?: number; h?: number } | { missing: string }>;
}

// ───────────────────────────────────────────── fills and lines

function gradFill(g: El, cc: ColorCtx): Fill {
  const stops: Stop[] = kids(kid(g, 'a:gsLst'), 'a:gs').map((gs) => {
    const c = colorOf(gs, cc) ?? { c: '#000000', a: 1 };
    return { pos: num(gs, 'pos', 0) / 100000, c: c.c, a: c.a };
  }).sort((a, b) => a.pos - b.pos);
  if (!stops.length) return { k: 'none' };
  if (stops.length === 1) return { k: 'solid', c: stops[0].c, a: stops[0].a };
  const lin = kid(g, 'a:lin');
  const pth = kid(g, 'a:path');
  if (pth && !lin) {
    const ftr = kid(pth, 'a:fillToRect');
    const l = num(ftr, 'l', 50000) / 100000; const t = num(ftr, 't', 50000) / 100000;
    const r = num(ftr, 'r', 50000) / 100000; const b = num(ftr, 'b', 50000) / 100000;
    // DrawingML path gradients run from the centre (pos 0) outwards; SVG's from the centre too
    return { k: 'grad', stops, angle: 0, radial: { cx: (l + (1 - r)) / 2, cy: (t + (1 - b)) / 2 } };
  }
  return { k: 'grad', stops, angle: num(lin, 'ang', 5400000) / 60000 };
}

/** The fill element of an spPr-like holder, or undefined when it says nothing. */
function fillEl(holder: El | undefined): El | undefined {
  return holder?.c.find((c) => c.n === 'a:noFill' || c.n === 'a:solidFill' || c.n === 'a:gradFill' || c.n === 'a:blipFill' || c.n === 'a:pattFill' || c.n === 'a:grpFill');
}

async function readFill(el: El | undefined, env: Env, cc: ColorCtx, grp?: Fill): Promise<Fill | undefined> {
  if (!el) return undefined;
  switch (el.n) {
    case 'a:noFill': return { k: 'none' };
    case 'a:solidFill': {
      const c = colorOf(el, cc);
      return c ? { k: 'solid', c: c.c, a: c.a } : { k: 'none' };
    }
    case 'a:gradFill': return gradFill(el, cc);
    case 'a:pattFill': {
      const fg = colorOf(kid(el, 'a:fgClr'), cc);
      const bg = colorOf(kid(el, 'a:bgClr'), cc);
      const c = fg && bg ? mixHex(fg.c, bg.c, 0.5) : (fg ?? bg)?.c;
      return c ? { k: 'solid', c, a: 1 } : { k: 'none' };
    }
    case 'a:grpFill': return grp ?? { k: 'none' };
    case 'a:blipFill': case 'p:blipFill': return blipFill(el, env);
    default: return undefined;
  }
}

async function blipFill(el: El, env: Env): Promise<Fill> {
  const blip = kid(el, 'a:blip');
  const svgBlip = find(blip, 'asvg:svgBlip');
  const rid = svgBlip?.a['r:embed'] ?? blip?.a['r:embed'];
  const rid2 = blip?.a['r:embed'];
  const alphaFix = kid(blip, 'a:alphaModFix');
  const alpha = alphaFix ? num(alphaFix, 'amt', 100000) / 100000 : 1;
  const src = kid(el, 'a:srcRect');
  const crop: Crop | undefined = src ? {
    l: num(src, 'l', 0) / 100000, t: num(src, 't', 0) / 100000, r: num(src, 'r', 0) / 100000, b: num(src, 'b', 0) / 100000,
  } : undefined;
  if (blip && (blip.a['r:link'] && !rid)) return { k: 'pic', alpha, missing: 'linked picture (not embedded)' };
  for (const id of [rid, rid2]) {
    if (!id) continue;
    const rel = env.rels.get(id);
    if (!rel || rel.external) continue;
    const m = await env.media.get(rel.target);
    if ('src' in m) {
      const fx: PicFx = {};
      const bl = kid(blip, 'a:biLevel');
      if (bl) fx.biLevel = num(bl, 'thresh', 50000) / 100000;
      const lum = kid(blip, 'a:lum');
      if (lum) { fx.bright = num(lum, 'bright', 0) / 100000; fx.contrast = num(lum, 'contrast', 0) / 100000; }
      if (kid(blip, 'a:grayscl')) fx.gray = true;
      return { k: 'pic', src: m.src, crop, alpha, ...(Object.keys(fx).length ? { fx } : {}) };
    }
    if (id === rid2) return { k: 'pic', alpha, missing: m.missing };
  }
  return { k: 'pic', alpha, missing: 'picture not found' };
}

function mixHex(a: string, b: string, t: number): string {
  const pa = parseInt(a.slice(1), 16); const pb = parseInt(b.slice(1), 16);
  const ch = [16, 8, 0].map((s) => Math.round(((pa >> s) & 255) * (1 - t) + ((pb >> s) & 255) * t));
  return '#' + ch.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
}

/** Fill of a shape: its own spPr, the inherited placeholder spPr, then the style matrix. */
async function shapeFill(spPrs: (El | undefined)[], style: El | undefined, env: Env, grp?: Fill): Promise<Fill> {
  for (const sp of spPrs) {
    const f = await readFill(fillEl(sp), env, env.cc, grp);
    if (f) return f;
  }
  const ref = kid(style, 'a:fillRef');
  const idx = num(ref, 'idx', 0);
  if (ref && idx > 0) {
    const th = env.master.theme;
    const list = idx >= 1001 ? th.bgFills : th.fills;
    const entry = list[(idx >= 1001 ? idx - 1001 : idx - 1)];
    const ph = resolveColor(colorChild(ref), env.cc);
    const f = await readFill(entry, env, { ...env.cc, ph });
    if (f) return f;
  }
  return { k: 'none' };
}

function readLineEl(ln: El | undefined, cc: ColorCtx, k: number, base: Line | undefined): Line | undefined {
  if (!ln) return base;
  const out: Line = base ? { ...base } : { c: '#000000', a: 1, w: 0.75 };
  const w = num(ln, 'w');
  if (w !== undefined) out.w = w * k;
  const f = ln.c.find((c) => c.n === 'a:noFill' || c.n === 'a:solidFill' || c.n === 'a:gradFill' || c.n === 'a:pattFill');
  if (f?.n === 'a:noFill') return undefined;
  if (f?.n === 'a:solidFill') { const c = colorOf(f, cc); if (c) { out.c = c.c; out.a = c.a; } }
  if (f?.n === 'a:gradFill') { const c = colorOf(kid(kid(f, 'a:gsLst'), 'a:gs'), cc); if (c) { out.c = c.c; out.a = c.a; } }
  if (f?.n === 'a:pattFill') { const c = colorOf(kid(f, 'a:fgClr'), cc); if (c) { out.c = c.c; out.a = c.a; } }
  const dash = kid(ln, 'a:prstDash')?.a.val;
  if (dash) out.dash = dash;
  const head = kid(ln, 'a:headEnd')?.a.type;
  if (head) out.head = head;
  const tail = kid(ln, 'a:tailEnd')?.a.type;
  if (tail) out.tail = tail;
  if (!f && !base) return undefined;
  return out;
}

function shapeLine(spPrs: (El | undefined)[], style: El | undefined, env: Env): Line | undefined {
  // the style matrix line first, then the explicit outlines (lowest first)
  let line: Line | undefined;
  const ref = kid(style, 'a:lnRef');
  const idx = num(ref, 'idx', 0);
  if (ref && idx > 0) {
    const entry = env.master.theme.lines[idx - 1];
    const ph = resolveColor(colorChild(ref), env.cc);
    line = readLineEl(entry, { ...env.cc, ph }, env.k, undefined);
  }
  for (const sp of [...spPrs].reverse()) {
    const ln = kid(sp, 'a:ln');
    if (!ln) continue;
    const fillTag = ln.c.find((c) => c.n === 'a:noFill' || c.n === 'a:solidFill' || c.n === 'a:gradFill' || c.n === 'a:pattFill');
    if (fillTag?.n === 'a:noFill') { line = undefined; continue; }
    line = readLineEl(ln, env.cc, env.k, line ?? (fillTag ? undefined : undefined));
    if (!line && fillTag) line = readLineEl(ln, env.cc, env.k, { c: '#000000', a: 1, w: 0.75 });
  }
  return line;
}

/** The outer shadow a shape casts: its own effect list, the inherited one, or the theme's effect style. */
function shapeShadow(spPrs: (El | undefined)[], style: El | undefined, env: Env): Shadow | undefined {
  let lst: El | undefined;
  for (const sp of spPrs) {
    const e = kid(sp, 'a:effectLst');
    if (e) { lst = e; break; }
    if (kid(sp, 'a:effectDag')) return undefined;
  }
  let cc = env.cc;
  if (!lst) {
    const ref = kid(style, 'a:effectRef');
    const idx = num(ref, 'idx', 0);
    if (ref && idx > 0) {
      lst = kid(env.master.theme.effects[idx - 1], 'a:effectLst');
      const ph = resolveColor(colorChild(ref), env.cc);
      cc = { ...env.cc, ph };
    }
  }
  const o = kid(lst, 'a:outerShdw');
  if (!o) return undefined;
  const c = colorOf(o, cc) ?? { c: '#000000', a: 0.4 };
  const dist = num(o, 'dist', 0) * env.k; const dir = (num(o, 'dir', 0) / 60000) * Math.PI / 180;
  return { dx: dist * Math.cos(dir), dy: dist * Math.sin(dir), blur: (num(o, 'blurRad', 0) * env.k) / 2, c: c.c, a: c.a };
}

// ───────────────────────────────────────────── transforms

/** The matrix that maps a shape's own box (0..cx, 0..cy EMU) into its parent space. */
function localMatrix(xfrm: El): Mat {
  const off = kid(xfrm, 'a:off'); const ext = kid(xfrm, 'a:ext');
  const x = num(off, 'x', 0); const y = num(off, 'y', 0);
  const cx = num(ext, 'cx', 0); const cy = num(ext, 'cy', 0);
  let m: Mat = translate(x, y);
  if (bool(xfrm.a.flipH) || bool(xfrm.a.flipV)) {
    const fx = bool(xfrm.a.flipH) ? -1 : 1; const fy = bool(xfrm.a.flipV) ? -1 : 1;
    m = mul(m, mul(translate(cx / 2, cy / 2), mul(scale(fx, fy), translate(-cx / 2, -cy / 2))));
  }
  const rot = num(xfrm, 'rot', 0) / 60000;
  if (rot) m = mul(rotateAbout(rot, x + cx / 2, y + cy / 2), m);
  return m;
}

/** The matrix that maps a group's child coordinates into its parent space. */
function groupMatrix(xfrm: El | undefined): Mat {
  if (!xfrm) return IDENT;
  const off = kid(xfrm, 'a:off'); const ext = kid(xfrm, 'a:ext');
  const chOff = kid(xfrm, 'a:chOff'); const chExt = kid(xfrm, 'a:chExt');
  const x = num(off, 'x', 0); const y = num(off, 'y', 0);
  const cx = num(ext, 'cx', 0); const cy = num(ext, 'cy', 0);
  const chx = num(chOff, 'x', x); const chy = num(chOff, 'y', y);
  const chcx = num(chExt, 'cx', cx) || cx || 1; const chcy = num(chExt, 'cy', cy) || cy || 1;
  let m: Mat = mul(translate(x, y), mul(scale(cx / chcx || 1, cy / chcy || 1), translate(-chx, -chy)));
  if (bool(xfrm.a.flipH) || bool(xfrm.a.flipV)) {
    const fx = bool(xfrm.a.flipH) ? -1 : 1; const fy = bool(xfrm.a.flipV) ? -1 : 1;
    m = mul(mul(translate(x + cx / 2, y + cy / 2), mul(scale(fx, fy), translate(-(x + cx / 2), -(y + cy / 2)))), m);
  }
  const rot = num(xfrm, 'rot', 0) / 60000;
  if (rot) m = mul(rotateAbout(rot, x + cx / 2, y + cy / 2), m);
  return m;
}

// ───────────────────────────────────────────── placeholders

interface PhChain {
  type: string; idx?: string;
  layoutPh?: El; masterPh?: El;
}

function phOf(sp: El): { type: string; idx?: string } | undefined {
  const nv = kid(sp, 'p:nvSpPr') ?? kid(sp, 'p:nvPicPr') ?? kid(sp, 'p:nvGraphicFramePr') ?? kid(sp, 'p:nvCxnSpPr');
  const ph = kid(kid(nv, 'p:nvPr'), 'p:ph');
  return ph ? { type: ph.a.type ?? 'obj', ...(ph.a.idx !== undefined ? { idx: ph.a.idx } : {}) } : undefined;
}

function nameOf(sp: El): string {
  const nv = sp.c.find((c) => c.n.startsWith('p:nv'));
  return (kid(nv, 'p:cNvPr')?.a.name ?? '').replace(/\u00a0/g, ' ');
}

function hiddenOf(sp: El): boolean {
  const nv = sp.c.find((c) => c.n.startsWith('p:nv'));
  return bool(kid(nv, 'p:cNvPr')?.a.hidden) === true;
}

function chainFor(sp: El, env: Env): PhChain | undefined {
  const ph = phOf(sp);
  if (!ph) return undefined;
  if (env.origin === 'slide') {
    const lp = matchLayoutPh(env.layout.phs, ph.type, ph.idx);
    const mp = matchMasterPh(env.master.phs, lp?.type ?? ph.type);
    return { ...ph, layoutPh: lp?.sp, masterPh: mp?.sp };
  }
  if (env.origin === 'layout') {
    const mp = matchMasterPh(env.master.phs, ph.type);
    return { ...ph, masterPh: mp?.sp };
  }
  return { ...ph };
}

const spPrOf = (sp: El | undefined): El | undefined => (sp ? kid(sp, 'p:spPr') : undefined);

function masterTextStyle(type: string, m: Master): El | undefined {
  const fam = phFamily(type);
  if (fam === 'title') return m.titleStyle;
  if (type === 'dt' || type === 'ftr' || type === 'sldNum' || type === 'hdr') return m.otherStyle;
  return m.bodyStyle;
}

// ───────────────────────────────────────────── shapes

async function drawTree(tree: El | undefined, env: Env, m: Mat, grp?: Fill): Promise<void> {
  if (!tree) return;
  for (const c of tree.c) {
    if (hiddenOf(c)) continue;
    try {
      if (c.n === 'p:sp') await drawSp(c, env, m, grp);
      else if (c.n === 'p:cxnSp') await drawSp(c, env, m, grp);
      else if (c.n === 'p:pic') await drawPic(c, env, m);
      else if (c.n === 'p:grpSp') await drawGroup(c, env, m, grp);
      else if (c.n === 'p:graphicFrame') await drawFrame(c, env, m);
      else if (c.n === 'mc:AlternateContent') {
        const choice = kid(c, 'mc:Choice') ?? kid(c, 'mc:Fallback');
        await drawTree(choice, env, m, grp);
      }
    } catch (e) {
      env.notes.add(`a shape ("${nameOf(c)}") could not be converted: ${(e as Error).message}`);
    }
  }
}

/** A group whose shapes are all text-free vectors becomes one picture. */
function pureVector(g: El): boolean {
  let count = 0;
  const ok = (e: El): boolean => {
    for (const c of e.c) {
      if (c.n === 'p:grpSp') { if (!ok(c)) return false; continue; }
      if (c.n === 'p:pic' || c.n === 'p:graphicFrame' || c.n === 'mc:AlternateContent') return false;
      if (c.n === 'p:sp' || c.n === 'p:cxnSp') {
        if (phOf(c)) return false;
        const txt = kids(kid(c, 'p:txBody'), 'a:p').some((p) => p.c.some((r) => (r.n === 'a:r' || r.n === 'a:fld') && (kid(r, 'a:t')?.t ?? '').trim()));
        if (txt) return false;
        if (find(kid(c, 'p:spPr'), 'a:blipFill')) return false;
        count++;
      }
    }
    return true;
  };
  return ok(g) && count > 1;
}

async function drawGroup(g: El, env: Env, m: Mat, grp?: Fill): Promise<void> {
  const gsp = kid(g, 'p:grpSpPr');
  const gm = mul(m, groupMatrix(kid(gsp, 'a:xfrm')));
  const own = await readFill(fillEl(gsp), env, env.cc, grp);
  const fill = own ?? grp;
  if (pureVector(g)) {
    const paths: Parameters<Writer['svg']>[0] = [];
    await collectVector(g, env, gm, fill, paths);
    if (paths.length) {
      env.w.svg(paths, { name: nameOf(g) });
      return;
    }
  }
  await drawTree(g, env, gm, fill);
}

async function collectVector(g: El, env: Env, m: Mat, grp: Fill | undefined, out: Parameters<Writer['svg']>[0]): Promise<void> {
  for (const c of g.c) {
    if (hiddenOf(c)) continue;
    if (c.n === 'p:grpSp') {
      const gsp = kid(c, 'p:grpSpPr');
      const own = await readFill(fillEl(gsp), env, env.cc, grp);
      await collectVector(c, env, mul(m, groupMatrix(kid(gsp, 'a:xfrm'))), own ?? grp, out);
      continue;
    }
    if (c.n !== 'p:sp' && c.n !== 'p:cxnSp') continue;
    const spPr = kid(c, 'p:spPr');
    const xfrm = kid(spPr, 'a:xfrm');
    if (!xfrm) continue;
    const ext = kid(xfrm, 'a:ext');
    const cx = num(ext, 'cx', 0); const cy = num(ext, 'cy', 0);
    const full = mul(m, localMatrix(xfrm));
    const style = kid(c, 'p:style');
    const fill = await shapeFill([spPr], style, env, grp);
    const line = shapeLine([spPr], style, env);
    const geo = shapeGeometry(spPr, cx, cy);
    for (const p of geo.paths) {
      out.push({
        cmds: transformCmds(p.cmds, full), fill: p.fill ? fill : { k: 'none' },
        ...(p.stroke && line ? { line: line } : {}), ...(p.shade ? { shade: p.shade } : {}), ...(p.nonzero ? { nonzero: true } : {}),
      });
    }
  }
}

const LINE_PRESETS = new Set(['line', 'straightConnector1', 'bentConnector2', 'bentConnector3', 'bentConnector4', 'bentConnector5', 'curvedConnector2', 'curvedConnector3', 'curvedConnector4', 'curvedConnector5']);

async function drawSp(sp: El, env: Env, m: Mat, grp?: Fill): Promise<void> {
  const chain = chainFor(sp, env);
  // master placeholders never draw; layout placeholders draw on the layout page only
  if (chain && (env.origin === 'master' || (env.origin === 'layout' && env.mode === 'slide'))) return;
  const spPr = spPrOf(sp);
  const spPrs = [spPr, spPrOf(chain?.layoutPh), spPrOf(chain?.masterPh)];
  const xfrm = spPrs.map((s) => kid(s, 'a:xfrm')).find((x) => x && kid(x, 'a:ext'));
  if (!xfrm) return;
  const ext = kid(xfrm, 'a:ext');
  const cx = num(ext, 'cx', 0); const cy = num(ext, 'cy', 0);
  const full = mul(m, localMatrix(xfrm));
  const style = kid(sp, 'p:style') ?? kid(chain?.layoutPh, 'p:style') ?? kid(chain?.masterPh, 'p:style');
  const fill = await shapeFill(spPrs, style, env, grp);
  const line = shapeLine(spPrs, style, env);
  const shadow = shapeShadow(spPrs, style, env);
  const geoSrc = spPrs.find((s) => kid(s, 'a:custGeom') || kid(s, 'a:prstGeom')) ?? spPr;
  const prst = kid(geoSrc, 'a:prstGeom')?.a.prst ?? (kid(geoSrc, 'a:custGeom') ? 'cust' : 'rect');
  if (prst !== 'cust' && !KNOWN_PRESETS.has(prst)) env.notes.add(`shape "${prst}" is drawn as its bounding box`);
  const name = nameOf(sp);
  const tag = { name, ...(chain ? { ph: chain.type, ...(chain.idx !== undefined ? { phIdx: chain.idx } : {}) } : {}) };
  const { rot, sx, sy, flip } = decompose(full);
  const center = apply(full, cx / 2, cy / 2);
  const bw = cx * sx; const bh = cy * sy;
  const box = { x: center[0] - bw / 2, y: center[1] - bh / 2, w: bw, h: bh };
  env.w.mark();
  const visible = fill.k !== 'none' || !!line;
  let drawnBox = true;

  if (LINE_PRESETS.has(prst) || sp.n === 'p:cxnSp') {
    if (line) drawLine(prst, geoSrc, cx, cy, full, line, env, tag);
  } else if (visible) {
    const native = (prst === 'rect' || prst === 'roundRect' || prst === 'ellipse' || prst === 'flowChartProcess' || prst === 'flowChartConnector')
      && !(flip && rot) && fill.k !== 'pic' && !isDashedFancy(line);
    if (native) {
      const kind = prst === 'ellipse' || prst === 'flowChartConnector' ? 'ellipse' : 'rect';
      const radius = prst === 'roundRect' ? Math.min(bw, bh) * Math.min(0.5, presetAdj(geoSrc, 'adj', 16667)) : 0;
      env.w.shape(kind, box, fill, line, { radius, rotation: rot, tag, shadow });
    } else if (fill.k === 'pic' && (prst === 'rect' || prst === 'textNoShape') && !line) {
      await pictureNode(fill, box, rot, env, tag);
    } else {
      const geo = shapeGeometry(geoSrc, cx, cy);
      env.w.svg(geo.paths.map((p) => ({
        cmds: transformCmds(p.cmds, full), fill: p.fill ? fill : { k: 'none' as const },
        ...(p.stroke && line ? { line: line } : {}), ...(p.shade ? { shade: p.shade } : {}), ...(p.nonzero ? { nonzero: true } : {}),
      })), tag, 1, shadow);
    }
  } else drawnBox = false;
  if (fill.k === 'pic' && fill.missing) env.notes.add(`a picture was left out: ${fill.missing}`);

  // text
  const txBody = kid(sp, 'p:txBody');
  const lph = chain?.layoutPh; const mph = chain?.masterPh;
  const isPh = !!chain;
  let paraSrc = txBody;
  let prompt = false;
  if (isPh && env.mode === 'layout' && !hasText(txBody)) {
    // a layout page shows the prompt: the layout's text, the master's, or the default
    paraSrc = hasText(kid(mph, 'p:txBody')) ? kid(mph, 'p:txBody') : txBody;
    prompt = true;
  }
  const textChain: (El | undefined)[] = isPh
    ? [masterTextStyle(chain!.type, env.master), kid(kid(mph, 'p:txBody'), 'a:lstStyle'), kid(kid(lph, 'p:txBody'), 'a:lstStyle')]
    : [env.pkg.defaultTextStyle];
  const fam = chain ? phFamily(chain.type) : 'other';
  const baseRun = {
    ...DEFAULT_RUN,
    font: fam === 'title' ? env.fonts.major : env.fonts.minor,
    color: resolveColor({ n: 'a:schemeClr', a: { val: 'tx1' }, c: [], t: '' }, env.cc)?.c ?? '#000000',
  };
  const fr = kid(style, 'a:fontRef');
  if (fr) {
    const c = resolveColor(colorChild(fr), env.cc);
    if (c) baseRun.color = c.c;
    if (fr.a.idx === 'major') baseRun.font = env.fonts.major;
  }
  const base = baseParaStyle(baseRun);
  const bodyChain = [find(kid(mph, 'p:txBody'), 'a:bodyPr'), find(kid(lph, 'p:txBody'), 'a:bodyPr'), kid(txBody, 'a:bodyPr')];
  const body = bodyStyle(bodyChain);
  let paras = readParagraphs(paraSrc, textChain, base, env.cc, env.fonts, { slideNum: env.slideNum, today: env.today });
  if (isPh && env.mode === 'layout' && !paras.some((p) => p.runs.some((r) => r.text.trim()))) {
    const def = DEFAULT_PROMPT[chain!.type] ?? '';
    if (def && chain!.type !== 'pic') paras = readParagraphs(fakeBody(def), textChain, base, env.cc, env.fonts);
  }
  if (isPh && chain!.type === 'sldNum' && env.mode === 'layout') {
    paras = paras.map((p) => ({ ...p, runs: p.runs.map((r) => ({ ...r, text: r.text.replace(/‹#›|<#>/g, '#') })) }));
  }
  const vert = body.vert && body.vert !== 'horz' ? body.vert : undefined;
  let textRot = rot;
  let tbox = box;
  if (vert === 'vert' || vert === 'eaVert' || vert === 'vert270') {
    textRot = rot + (vert === 'vert270' ? -90 : 90);
    tbox = { x: center[0] - bh / 2, y: center[1] - bw / 2, w: bh, h: bw };
  }
  const textIds: string[] = [];
  const shapeIds = env.w.sinceMark();
  if (paras.length) {
    const { holders } = layoutParagraphs(paras, body, tbox, { k: env.k });
    for (const h of holders) {
      const id = env.w.holder(h, tag, textRot ? { rotation: textRot, pivot: center } : {});
      if (id) textIds.push(id);
    }
  }
  // a picture placeholder on a layout page shows a frame
  if (isPh && env.mode === 'layout' && (chain!.type === 'pic' || chain!.type === 'clipArt') && !visible) {
    const id = env.w.shape('rect', box, { k: 'solid', c: '#E8EBF0', a: 1 }, { c: '#B8C0CC', a: 1, w: 1, dash: 'dash' }, { tag: { ...tag, role: 'placeholder-frame' } });
    if (id) {
      shapeIds.push(id);
      const pg = env.w.pg;
      // keep the frame under any text
      pg.order.splice(pg.order.indexOf(id), 1);
      pg.order.splice(pg.order.length - textIds.length, 0, id);
      const lab = env.w.holder({
        x: box.x, y: box.y + box.h / 2 - 10, w: box.w, h: 20, text: 'Picture', size: 13, weight: 600, color: '#6B7685', alpha: 1,
        font: env.fonts.minor, align: 'center', leading: 1.2, ls: 0, caps: false, level: 1,
      }, { ...tag, role: 'placeholder-label' });
      if (lab) textIds.push(lab);
    }
  }
  if (isPh) recordPlaceholder(chain!, name, box, rot, body, textChain, base, env, shapeIds, textIds, paras, prompt, drawnBox);
  else if (env.mode === 'slide' && env.origin === 'slide' && textIds.length && !rot && paras.some((p) => p.runs.some((r) => r.text.trim()))) {
    recordFree(name, box, body, paras, env, textIds);
  }
}

const isDashedFancy = (l: Line | undefined): boolean => isDashed(l) && !(l!.dash === 'dash' || l!.dash === 'sysDash');

const hasText = (tx: El | undefined): boolean =>
  kids(tx, 'a:p').some((p) => p.c.some((r) => (r.n === 'a:r' || r.n === 'a:fld') && (kid(r, 'a:t')?.t ?? '') !== ''));

function fakeBody(text: string): El {
  return { n: 'p:txBody', a: {}, t: '', c: [{ n: 'a:p', a: {}, t: '', c: [{ n: 'a:r', a: {}, t: '', c: [{ n: 'a:t', a: {}, t: text, c: [] }] }] }] };
}

function drawLine(_prst: string, geoSrc: El | undefined, cx: number, cy: number, full: Mat, line: Line, env: Env, tag: { name?: string }): void {
  const geo = shapeGeometry(geoSrc, cx, cy);
  // a group's scale never thickens an outline: PowerPoint keeps line weights absolute
  const ln: Line = line;
  const cmds = transformCmds(geo.paths[0]?.cmds ?? [], full);
  const pts = cmds.filter((c) => c.k !== 'Z').map((c) => (c.k === 'C' ? [c.p[4], c.p[5]] : c.p) as [number, number]);
  const straight = cmds.every((c) => c.k !== 'C');
  const axis = straight && pts.length >= 2 && pts.every((p, i) => i === 0 || Math.abs(p[0] - pts[i - 1][0]) < 0.6 || Math.abs(p[1] - pts[i - 1][1]) < 0.6);
  const arrows = (ln.head && ln.head !== 'none') || (ln.tail && ln.tail !== 'none');
  if (axis && !arrows && !isDashed(ln) && pts.length === 2) {
    env.w.hline(pts[0][0], pts[0][1], pts[1][0], pts[1][1], ln, tag);
    return;
  }
  if (arrows && axis && !isDashedFancy(ln) && inSlide(pts)) {
    // an editable connector
    try {
      const id = env.w.pg.arrow(pts.map(([x, y]) => [x, y] as [number, number]), {
        color: ln.c, width: Math.max(0.75, Math.round(ln.w * 10) / 10), dashed: isDashed(ln),
        end: !!ln.tail && ln.tail !== 'none', start: !!ln.head && ln.head !== 'none',
      });
      const e = env.w.pg.edges[id];
      if (e) e.meta = { ...(e.meta ?? {}), pptx: tag.name };
      return;
    } catch { /* fall through to a picture */ }
  }
  env.w.svg([{ cmds, fill: { k: 'none' }, line: ln }], tag);
}

const inSlide = (pts: [number, number][]): boolean => pts.every(([x, y]) => x >= 0 && y >= 0 && x <= SLIDE_W && y <= SLIDE_H);

async function pictureNode(fill: Fill & { k: 'pic' }, box: { x: number; y: number; w: number; h: number }, rot: number, env: Env, tag: { name?: string; ph?: string; phIdx?: string }, flip?: { h: boolean; v: boolean }): Promise<string | undefined> {
  if (!fill.src) {
    return env.w.shape('rect', box, { k: 'solid', c: '#E8EBF0', a: 1 }, { c: '#B8C0CC', a: 1, w: 1 }, { tag: { ...tag, role: 'missing-picture' } });
  }
  return env.w.picture(fill.src, box, 'fill', tag, { crop: fill.crop, rotation: rot, opacity: fill.alpha, fx: fill.fx, ...(flip ? { flip } : {}) });
}

async function drawPic(pic: El, env: Env, m: Mat): Promise<void> {
  const chain = chainFor(pic, env);
  if (chain && env.origin === 'master') return;
  if (chain && env.mode === 'slide' && env.origin !== 'slide') return;
  const spPr = kid(pic, 'p:spPr');
  const spPrs = [spPr, spPrOf(chain?.layoutPh), spPrOf(chain?.masterPh)];
  const xfrm = spPrs.map((s) => kid(s, 'a:xfrm')).find((x) => x && kid(x, 'a:ext'));
  if (!xfrm) return;
  const ext = kid(xfrm, 'a:ext');
  const cx = num(ext, 'cx', 0); const cy = num(ext, 'cy', 0);
  const full = mul(m, localMatrix(xfrm));
  // rotation and scale without the picture's own mirroring (that is drawn inside the image)
  const unflipped = mul(m, localMatrix({ ...xfrm, a: { ...xfrm.a, flipH: '0', flipV: '0' } }));
  const { rot, sx, sy } = decompose(unflipped);
  const center = apply(full, cx / 2, cy / 2);
  const box = { x: center[0] - (cx * sx) / 2, y: center[1] - (cy * sy) / 2, w: cx * sx, h: cy * sy };
  const name = nameOf(pic);
  const tag = { name, ...(chain ? { ph: chain.type, ...(chain.idx !== undefined ? { phIdx: chain.idx } : {}) } : {}) };
  const bf = kid(pic, 'p:blipFill');
  const fill = bf ? await blipFill(bf, env) : { k: 'pic' as const, alpha: 1, missing: 'no picture data' };
  if (fill.k !== 'pic') return;
  if (fill.missing) env.notes.add(`a picture was left out: ${fill.missing}`);
  const geoSrc = spPrs.find((s) => kid(s, 'a:custGeom') || kid(s, 'a:prstGeom'));
  const prst = kid(geoSrc, 'a:prstGeom')?.a.prst ?? (kid(geoSrc, 'a:custGeom') ? 'cust' : 'rect');
  const line = shapeLine(spPrs, kid(pic, 'p:style'), env);
  env.w.mark();
  const mirror = { h: bool(xfrm.a.flipH) === true, v: bool(xfrm.a.flipV) === true };
  // a picture mirrored by its own xfrm stays a picture node (the image is flipped inside it)
  const ownFlipOnly = decompose(full).flip === (mirror.h !== mirror.v);
  if ((prst === 'rect' || !fill.src) && ownFlipOnly) {
    await pictureNode(fill, box, rot, env, tag, mirror);
    if (line) env.w.shape('rect', box, { k: 'none' }, line, { rotation: rot, tag });
  } else {
    // a picture in a shape, or mirrored: an SVG that clips it
    const geo = shapeGeometry(geoSrc, cx, cy);
    env.w.svg(geo.paths.map((p) => ({ cmds: transformCmds(p.cmds, full), fill, ...(line ? { line: line } : {}) })), tag);
  }
  if (chain) {
    const ids = env.w.sinceMark();
    recordPlaceholder(chain, name, box, rot, bodyStyle([]), [], baseParaStyle(), env, ids, [], [], false, true);
  }
}

// ───────────────────────────────────────────── graphic frames: tables and charts

async function drawFrame(gf: El, env: Env, m: Mat): Promise<void> {
  const xfrm = kid(gf, 'p:xfrm');
  if (!xfrm) return;
  const full = mul(m, localMatrix(xfrm));
  const ext = kid(xfrm, 'a:ext');
  const cx = num(ext, 'cx', 0); const cy = num(ext, 'cy', 0);
  const p0 = apply(full, 0, 0);
  const p1 = apply(full, cx, cy);
  const box = { x: Math.min(p0[0], p1[0]), y: Math.min(p0[1], p1[1]), w: Math.abs(p1[0] - p0[0]), h: Math.abs(p1[1] - p0[1]) };
  const gd = path(gf, 'a:graphic', 'a:graphicData');
  const tbl = kid(gd, 'a:tbl');
  const name = nameOf(gf);
  const chain = chainFor(gf, env);
  if (chain && env.mode === 'slide' && env.origin !== 'slide') return;
  env.w.mark();
  if (tbl) await drawTable(tbl, full, env, name);
  else if (find(gd, 'c:chart')) {
    const rid = find(gd, 'c:chart')!.a['r:id'];
    const rel = rid ? env.rels.get(rid) : undefined;
    const part = rel ? await env.pkg.part(rel.target) : undefined;
    if (part) drawChart(part.root, box, env.w, { cc: env.cc, fonts: env.fonts, k: env.k, notes: env.notes, name });
    else env.notes.add('a chart part is missing');
  } else {
    const uri = gd?.a.uri ?? '';
    const what = /diagram/.test(uri) ? 'SmartArt' : /ole/i.test(uri) ? 'embedded object' : 'graphic';
    env.notes.add(`a ${what} is shown as a labelled frame`);
    env.w.shape('rect', box, { k: 'solid', c: '#F1F3F6', a: 1 }, { c: '#C5CBD4', a: 1, w: 1 }, { tag: { name } });
    env.w.holder({
      x: box.x, y: box.y + box.h / 2 - 10, w: box.w, h: 20, text: what === 'graphic' ? name || 'Graphic' : what, size: 13, weight: 600,
      color: '#6B7685', alpha: 1, font: env.fonts.minor, align: 'center', leading: 1.2, ls: 0, caps: false, level: 1,
    }, { name });
  }
  if (chain) recordPlaceholder(chain, name, box, 0, bodyStyle([]), [], baseParaStyle(), env, env.w.sinceMark(), [], [], false, true);
}

interface TblStyle { parts: Map<string, El> }

let tableStylesCache: WeakMap<Pkg, Promise<Map<string, TblStyle>>> = new WeakMap();

async function tableStyles(pkg: Pkg): Promise<Map<string, TblStyle>> {
  let p = tableStylesCache.get(pkg);
  if (!p) {
    p = (async () => {
      const out = new Map<string, TblStyle>();
      const part = await pkg.part('ppt/tableStyles.xml');
      for (const s of kids(kid(part?.root, 'a:tblStyleLst'), 'a:tblStyle')) {
        const parts = new Map<string, El>();
        for (const c of s.c) parts.set(c.n.replace(/^a:/, ''), c);
        out.set(s.a.styleId ?? '', { parts });
      }
      return out;
    })();
    tableStylesCache.set(pkg, p);
  }
  return p;
}

/** Reset between conversions (tests open many packages). */
export function _resetCaches(): void { tableStylesCache = new WeakMap(); }

async function drawTable(tbl: El, full: Mat, env: Env, name: string): Promise<void> {
  const tblPr = kid(tbl, 'a:tblPr');
  const cols = kids(kid(tbl, 'a:tblGrid'), 'a:gridCol').map((g) => num(g, 'w', 0));
  const rows = kids(tbl, 'a:tr');
  const styleId = kid(tblPr, 'a:tableStyleId')?.t.trim();
  const st = styleId ? (await tableStyles(env.pkg)).get(styleId) : undefined;
  const flag = (k: string): boolean => bool(tblPr?.a[k]) === true;
  const { sx, sy } = decompose(full);
  const nR = rows.length; const nC = cols.length;
  const partsFor = (r: number, c: number): El[] => {
    if (!st) return [];
    const names = ['wholeTbl'];
    const dataR = r - (flag('firstRow') ? 1 : 0);
    if (flag('bandRow') && dataR >= 0) names.push(dataR % 2 === 0 ? 'band1H' : 'band2H');
    const dataC = c - (flag('firstCol') ? 1 : 0);
    if (flag('bandCol') && dataC >= 0) names.push(dataC % 2 === 0 ? 'band1V' : 'band2V');
    if (flag('firstCol') && c === 0) names.push('firstCol');
    if (flag('lastCol') && c === nC - 1) names.push('lastCol');
    if (flag('lastRow') && r === nR - 1) names.push('lastRow');
    if (flag('firstRow') && r === 0) names.push('firstRow');
    return names.map((n) => st.parts.get(n)).filter((e): e is El => !!e);
  };
  let y = 0;
  const covered = new Set<string>();
  for (let r = 0; r < nR; r++) {
    const tr = rows[r];
    const rh = num(tr, 'h', 0);
    let x = 0;
    const tcs = kids(tr, 'a:tc');
    for (let c = 0; c < nC && c < tcs.length; c++) {
      const tc = tcs[c];
      const cw = cols[c];
      if (covered.has(`${r},${c}`) || bool(tc.a.hMerge) || bool(tc.a.vMerge)) { x += cw; continue; }
      const span = num(tc, 'gridSpan', 1); const rspan = num(tc, 'rowSpan', 1);
      let w = 0;
      for (let i = 0; i < span && c + i < nC; i++) w += cols[c + i];
      let h = 0;
      for (let i = 0; i < rspan && r + i < nR; i++) h += num(rows[r + i], 'h', 0);
      for (let i = 0; i < rspan; i++) for (let j = 0; j < span; j++) if (i || j) covered.add(`${r + i},${c + j}`);
      const p0 = apply(full, x, y);
      const box = { x: p0[0], y: p0[1], w: w * sx, h: h * sy };
      const tcPr = kid(tc, 'a:tcPr');
      const sparts = partsFor(r, c);
      // fill: the cell's own, else the most specific style part
      let fill: Fill | undefined = await readFill(fillEl(tcPr), env, env.cc);
      let txColor: string | undefined;
      let txBold: boolean | undefined;
      for (const part of sparts) {
        const tcs2 = kid(part, 'a:tcStyle');
        const f = kid(tcs2, 'a:fill');
        const pf = f ? await readFill(fillEl(f), env, env.cc) : undefined;
        const fref = kid(tcs2, 'a:fillRef');
        if (pf && !fillEl(tcPr)) fill = pf;
        else if (fref && !fillEl(tcPr)) {
          const ph = resolveColor(colorChild(fref), env.cc);
          if (ph) fill = { k: 'solid', c: ph.c, a: ph.a };
        }
        const tx = kid(part, 'a:tcTxStyle');
        if (tx) {
          const c2 = resolveColor(colorChild(tx), env.cc) ?? resolveColor(colorChild(kid(tx, 'a:fontRef')), env.cc);
          if (c2) txColor = c2.c;
          if (tx.a.b) txBold = tx.a.b === 'on';
        }
      }
      if (fill && fill.k !== 'none') env.w.shape('rect', box, fill, undefined, { tag: { name, role: 'table-cell' } });
      // borders: the cell's own lines, else the style's
      const bdr = (side: 'L' | 'R' | 'T' | 'B'): Line | undefined => {
        const own = kid(tcPr, `a:ln${side}`);
        if (own) return readLineEl(own, env.cc, env.k, undefined);
        const key = side === 'L' ? (c === 0 ? 'left' : 'insideV') : side === 'R' ? (c + span >= nC ? 'right' : 'insideV')
          : side === 'T' ? (r === 0 ? 'top' : 'insideH') : (r + rspan >= nR ? 'bottom' : 'insideH');
        let out: Line | undefined;
        for (const part of sparts) {
          const b = kid(kid(kid(part, 'a:tcStyle'), 'a:tcBdr'), `a:${key}`);
          const ln = kid(b, 'a:ln');
          if (ln) out = readLineEl(ln, env.cc, env.k, undefined);
        }
        return out;
      };
      const L = bdr('L'); const R = bdr('R'); const T = bdr('T'); const B = bdr('B');
      if (T) env.w.hline(box.x, box.y, box.x + box.w, box.y, T, { name });
      if (B) env.w.hline(box.x, box.y + box.h, box.x + box.w, box.y + box.h, B, { name });
      if (L) env.w.hline(box.x, box.y, box.x, box.y + box.h, L, { name });
      if (R) env.w.hline(box.x + box.w, box.y, box.x + box.w, box.y + box.h, R, { name });
      // text
      const txBody = kid(tc, 'a:txBody');
      if (txBody && hasText(txBody)) {
        const baseRun = { ...DEFAULT_RUN, font: env.fonts.minor, color: txColor ?? resolveColor({ n: 'a:schemeClr', a: { val: 'tx1' }, c: [], t: '' }, env.cc)?.c ?? '#000000', ...(txBold !== undefined ? { bold: txBold } : {}) };
        const paras = readParagraphs(txBody, [env.pkg.defaultTextStyle], baseParaStyle(baseRun), env.cc, env.fonts);
        const body: BodyStyle = {
          ...bodyStyle([kid(txBody, 'a:bodyPr')]),
          lIns: num(tcPr, 'marL', 91440), rIns: num(tcPr, 'marR', 91440), tIns: num(tcPr, 'marT', 45720), bIns: num(tcPr, 'marB', 45720),
          anchor: tcPr?.a.anchor === 'ctr' ? 'ctr' : tcPr?.a.anchor === 'b' ? 'b' : 't',
        };
        const { holders } = layoutParagraphs(paras, body, box, { k: env.k });
        for (const hd of holders) env.w.holder(hd, { name, role: 'table-text' });
      }
      x += cw;
    }
    y += rh;
  }
}

// ───────────────────────────────────────────── placeholder records

function recordPlaceholder(
  chain: PhChain, name: string, box: { x: number; y: number; w: number; h: number }, rot: number, body: BodyStyle,
  textChain: (El | undefined)[], base: ParaStyle, env: Env, shapeIds: string[], textIds: string[], paras: Para[], prompt: boolean, hasShape: boolean,
): void {
  const levels: ParaStyle[] = [];
  for (let l = 1; l <= 5; l++) levels.push(levelStyle(textChain, l, base, env.cc, env.fonts));
  // the shape's own list style (on the slide or layout) matters too
  const first = paras[0];
  if (first) levels[first.level - 1] = { ...first.style, run: first.runs.find((r) => r.text.trim())?.style ?? first.style.run };
  const r = (v: number): number => Math.round(v * 10) / 10;
  env.phs.push({
    type: chain.type, ...(chain.idx !== undefined ? { idx: chain.idx } : {}), name,
    box: [r(box.x), r(box.y), r(box.w), r(box.h)], ...(rot ? { rotation: r(rot) } : {}),
    shapeIds: hasShape ? shapeIds.filter((id) => !textIds.includes(id)) : [], textIds,
    prompt: paras.map((p) => p.runs.map((x) => x.text).join('')).join('\n').slice(0, 200), ...(prompt ? { isPrompt: true } : {}),
    body, levels,
  });
}

/** A free text box on a slide, as a slot a deck can write into (its shape stays as design). */
function recordFree(name: string, box: { x: number; y: number; w: number; h: number }, body: BodyStyle, paras: Para[], env: Env, textIds: string[]): void {
  const withText = paras.filter((p) => p.runs.some((r) => r.text.trim()));
  const first = withText[0];
  const styleOf = (p: Para): ParaStyle => ({ ...p.style, run: p.runs.find((r) => r.text.trim())?.style ?? p.style.run });
  const levels: ParaStyle[] = [];
  for (let l = 1; l <= 5; l++) {
    const at = withText.find((p) => p.level === l) ?? withText.find((p) => p.level < l && p !== first) ?? first;
    levels.push(styleOf(at));
  }
  const r = (v: number): number => Math.round(v * 10) / 10;
  env.free.push({
    type: 'text', name, box: [r(box.x), r(box.y), r(box.w), r(box.h)], shapeIds: [], textIds,
    prompt: withText.map((p) => p.runs.map((x) => x.text).join('')).join('\n').slice(0, 200), body, levels,
  });
}

// ───────────────────────────────────────────── backgrounds

async function background(env: Env): Promise<{ fill: Fill } | undefined> {
  const holders: [El | undefined, Map<string, { target: string; type: string; external?: boolean }>][] = [];
  if (env.slide) holders.push([kid(path(env.slide.part.root, 'p:sld', 'p:cSld'), 'p:bg'), env.slide.part.rels]);
  holders.push([kid(path(env.layout.part.root, 'p:sldLayout', 'p:cSld'), 'p:bg'), env.layout.part.rels]);
  holders.push([kid(path(env.master.part.root, 'p:sldMaster', 'p:cSld'), 'p:bg'), env.master.part.rels]);
  for (const [bg, rels] of holders) {
    if (!bg) continue;
    const sub: Env = { ...env, rels };
    const pr = kid(bg, 'p:bgPr');
    if (pr) {
      const f = await readFill(fillEl(pr), sub, env.cc);
      if (f) return { fill: f };
    }
    const ref = kid(bg, 'p:bgRef');
    if (ref) {
      const idx = num(ref, 'idx', 0);
      const th = env.master.theme;
      const entry = idx >= 1001 ? th.bgFills[idx - 1001] : th.fills[idx - 1];
      const ph = resolveColor(colorChild(ref), env.cc);
      const f = entry ? await readFill(entry, sub, { ...env.cc, ph }) : (ph ? { k: 'solid' as const, c: ph.c, a: ph.a } : undefined);
      if (f) return { fill: f };
    }
  }
  return undefined;
}

// ───────────────────────────────────────────── pages

async function renderPage(
  pkg: Pkg, master: Master, layout: Layout, slide: Slide | undefined, title: string, media: MediaCache, theme: DeckTheme, k: number,
  ox: number, oy: number, notes: Set<string>, today: number, slideNum?: number,
): Promise<{ doc: Doc; phs: TemplatePlaceholder[]; free: TemplatePlaceholder[]; bg: string; notes: string[] }> {
  const all = notes;
  notes = new Set<string>();
  const issues: never[] = [];
  const map = slide?.clrMap ?? layout.clrMap ?? master.clrMap;
  const cc: ColorCtx = { scheme: master.theme.scheme, map };
  const pg = new Page({ theme, pageNo: slideNum ?? 1, issues }, title, false);
  const w = new Writer(pg);
  const env: Env = {
    pkg, k, ox, oy, master, layout, slide, rels: master.part.rels, cc, fonts: master.theme.fonts, w,
    mode: slide ? 'slide' : 'layout', origin: 'master', notes, media, phs: [], free: [], slideNum, today,
  };
  // background: the slide frame takes a solid colour; anything else is drawn over it
  const frame = pg.nodes[pg.order[0]];
  const bg = await background(env);
  let ground = '#FFFFFF';
  if (bg?.fill.k === 'solid') {
    ground = bg.fill.c;
    frame.style = { ...(frame.style ?? {}), fill: bg.fill.c };
  } else if (bg?.fill.k === 'grad') {
    ground = bg.fill.stops[Math.floor(bg.fill.stops.length / 2)].c;
    frame.style = { ...(frame.style ?? {}), fill: ground };
    w.shape('rect', { x: 0, y: 0, w: SLIDE_W, h: SLIDE_H }, bg.fill, undefined, { tag: { name: 'Background', role: 'background' } });
  } else if (bg?.fill.k === 'pic' && bg.fill.src) {
    w.picture(bg.fill.src, { x: 0, y: 0, w: SLIDE_W, h: SLIDE_H }, 'fill', { name: 'Background', role: 'background' }, { crop: bg.fill.crop, opacity: bg.fill.alpha, fx: bg.fill.fx });
  }
  for (const id of pg.order.slice(1)) pg.nodes[id].locked = true;
  if (frame.style) frame.style.stroke = luminance(ground) > 0.9 ? '#E2E8F0' : 'none';

  const pm: Mat = [k, 0, 0, k, ox, oy];
  const showMaster = layout.showMasterSp && (slide ? slide.showMasterSp : true);
  if (showMaster) {
    env.origin = 'master'; env.rels = master.part.rels;
    await drawTree(find(master.part.root, 'p:spTree'), env, pm);
  }
  if (!slide || slide.showMasterSp) {
    env.origin = 'layout'; env.rels = layout.part.rels;
    await drawTree(find(layout.part.root, 'p:spTree'), env, pm);
  }
  if (slide) {
    env.origin = 'slide'; env.rels = slide.part.rels;
    await drawTree(find(slide.part.root, 'p:spTree'), env, pm);
  }
  const doc = pg.doc(1);
  doc.title = title;
  for (const n of notes) all.add(n);
  return { doc, phs: env.phs, free: env.free, bg: ground, notes: [...notes] };
}

function mediaCache(pkg: Pkg, o: ConvertOptions, notes: Set<string>): MediaCache {
  const cache = new Map<string, Promise<{ src: string } | { missing: string }>>();
  const max = o.maxImageBytes ?? 6_000_000;
  const load = async (part: string): Promise<{ src: string } | { missing: string }> => {
    const ext = part.split('.').pop()?.toLowerCase() ?? '';
    let mime = IMAGE_MIME[ext];
    const file = part.split('/').pop();
    if (!mime) return { missing: `${file}: ${ext.toUpperCase()} pictures cannot be shown in a browser` };
    let bytes = await pkg.zip.read(part).catch(() => undefined);
    if (!bytes) return { missing: `${file} is missing from the file` };
    if (bytes.length > max && o.shrinkImage && mime !== 'image/svg+xml') {
      const s = await o.shrinkImage(bytes, mime).catch(() => undefined);
      if (s) { bytes = s.bytes; mime = s.mime; }
    }
    if (bytes.length > max) return { missing: `${file}: ${Math.round(bytes.length / 1024)} KB is over the ${Math.round(max / 1024)} KB limit` };
    if (mime === 'image/svg+xml') {
      // keep SVG as text: smaller and still a vector
      const text = new TextDecoder().decode(bytes);
      return { src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}` };
    }
    return { src: `data:${mime};base64,${bytesToBase64(bytes)}` };
  };
  return {
    get(part) {
      let p = cache.get(part);
      if (!p) { p = load(part); cache.set(part, p); }
      return p.then((r) => {
        if ('missing' in r) notes.add(r.missing);
        return r;
      });
    },
  };
}

/**
 * The fonts the file embeds, unwrapped (EOT / MicroType Express / ODTTF →
 * TrueType): registered for measuring, and returned for every page's
 * `meta.fonts` so the pages draw in them. A font whose licence forbids
 * extraction, or that does not decode, is left out with a note; its text
 * falls back as before.
 */
async function loadEmbeddedFonts(pkg: Pkg, notes: Set<string>): Promise<{ fonts: DocFont[]; families: string[] }> {
  const fonts: DocFont[] = [];
  const shared = new Map<string, string>();
  const used = new Map<string, number>();
  const preview = new Set<string>();
  const decoded = new Map<string, ReturnType<typeof unwrapEmbeddedFont>>();
  for (const p of pkg.embeddedFontParts) {
    const bytes = await pkg.zip.read(p.path).catch(() => undefined);
    if (!bytes) { notes.add(`embedded font ${p.typeface} (${p.face}) is missing from the file`); continue; }
    // a file often embeds the same bytes under two names (Canva: "Poppins" and "Poppins Medium"): decode once
    let h = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
    const key = `${bytes.length}:${h >>> 0}`;
    const u = decoded.get(key) ?? unwrapEmbeddedFont(bytes, p.path);
    decoded.set(key, u);
    if (!u.ttf) { notes.add(`embedded font ${p.typeface} (${p.face}): ${u.reason}; its text falls back to a similar face`); continue; }
    const m = sfntMetrics(u.ttf);
    if (m) registerEmbeddedMetrics(p.typeface, p.face, m);
    let src = `data:font/ttf;base64,${bytesToBase64(u.ttf)}`;
    src = shared.get(src) ?? (shared.set(src, src), src);
    if (u.embedding === 'preview') preview.add(p.typeface);
    fonts.push({
      family: p.typeface, weight: p.face.startsWith('bold') ? 700 : 400, style: /italic/i.test(p.face) ? 'italic' : 'normal', src,
      embedding: u.embedding === 'editable' ? 'editable' : u.embedding === 'preview' ? 'preview' : 'installable',
    });
    used.set(p.typeface, (used.get(p.typeface) ?? 0) + 1);
  }
  if (used.size) {
    notes.add(`embedded fonts decoded and used to measure and draw the text: ${[...used].map(([f, n]) => `${f} (${n} face${n === 1 ? '' : 's'})`).join(', ')}`);
  }
  if (preview.size) {
    notes.add(`${[...preview].join(', ')} ${preview.size === 1 ? 'is' : 'are'} licensed for preview & print only: ${preview.size === 1 ? 'it draws' : 'they draw'} this document and its exports, and ${preview.size === 1 ? 'is' : 'are'} not offered as a separate font file`);
  }
  return { fonts, families: [...used.keys()] };
}

/** A layout page's look, ids aside, to find layouts that render the same. */
function signature(doc: Doc): string {
  return doc.order.map((id) => {
    const n = doc.nodes[id];
    return JSON.stringify([n.kind, n.x, n.y, n.w, n.h, n.text, n.style, n.image?.assetId, n.rotation]);
  }).join('|');
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/**
 * Convert a PowerPoint file into a Plota template document: one page per
 * layout (named after it), one per sample slide, and the placeholder map.
 */
export async function convertPptx(bytes: Uint8Array | ArrayBuffer, o: ConvertOptions = {}): Promise<ConvertResult> {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const pkg = await openPackage(data, o.fileName);
  const notes = new Set<string>(pkg.notes);
  const info = await parsePptxTemplate(data, o.fileName);
  let theme = completeTheme({ ...themeFromPptx(info), topRule: false, logo: undefined, bgImage: undefined, darkBgImage: undefined });
  // uniform scale onto the 1280 × 720 slide, centred (a 4:3 deck is pillarboxed)
  const k = Math.min(SLIDE_W / pkg.cx, SLIDE_H / pkg.cy);
  const ox = (SLIDE_W - pkg.cx * k) / 2;
  const oy = (SLIDE_H - pkg.cy * k) / 2;
  if (Math.abs(pkg.cx / pkg.cy - 16 / 9) > 0.02) notes.add(`the template is ${(pkg.cx / pkg.cy).toFixed(2)}:1; Plota slides are 16:9, so it is centred on the slide`);
  const media = mediaCache(pkg, o, notes);
  const embedded = await loadEmbeddedFonts(pkg, notes);
  const today = o.now ?? Date.now();
  const pages: DiagramFile['pages'] = [];
  const layouts: TemplateLayout[] = [];
  const samples: TemplateSample[] = [];
  const seen = new Map<string, string>();
  const slideLayouts: TemplateLayout[] = [];
  const pageNotes: { pageId: string; notes: string[] }[] = [];
  const layoutPage = new Map<Layout, string>();
  let li = 0;
  let dupes = 0;
  for (const master of pkg.masters) {
    for (const layout of master.layouts) {
      li++;
      const name = layout.name;
      const { doc, phs, bg, notes: pn } = await renderPage(pkg, master, layout, undefined, name, media, theme, k, ox, oy, notes, today);
      const sig = signature(doc);
      if (o.dedupe !== false && seen.has(sig)) {
        layoutPage.set(layout, seen.get(sig)!);
        dupes++;
        continue;
      }
      const id = `L${pad2(li)}`;
      doc.id = id;
      seen.set(sig, id);
      layoutPage.set(layout, id);
      pages.push({ id, name: `Layout · ${name}`, doc });
      if (pn.length) pageNotes.push({ pageId: id, notes: pn });
      const entry: TemplateLayout = {
        pageId: id, name, master: master.index + 1, ...(layout.type ? { type: layout.type } : {}), placeholders: phs,
        dark: luminance(bg) < 0.2, bg, kind: 'other', graphics: graphicsOf(doc),
      };
      entry.kind = classifyLayout(entry);
      layouts.push(entry);
    }
  }
  if (dupes) notes.add(`${dupes} layout${dupes === 1 ? '' : 's'} identical to an earlier one (other masters) left out`);
  if (o.slides !== false) {
    let si = 0;
    for (const slide of pkg.slides) {
      si++;
      const title = slide.name.replace(/\s+/g, ' ').trim().slice(0, 60) || `Slide ${si}`;
      const { doc, phs, free, bg, notes: pn } = await renderPage(pkg, slide.layout.master, slide.layout, slide, title, media, theme, k, ox, oy, notes, today, si);
      const id = `S${pad2(si)}`;
      doc.id = id;
      pages.push({ id, name: `Slide ${pad2(si)} · ${title}`, doc });
      if (pn.length) pageNotes.push({ pageId: id, notes: pn });
      // a slide designed with free text boxes (Canva, Google Slides, most downloaded
      // templates) is a layout of its own: its boxes become the slots a deck fills
      if (!slide.hidden) {
        const sl = slideLayout({ pageId: id, doc, phs, free, bg, index: si - 1, total: pkg.slides.length, master: slide.layout.master.index + 1, ptPx: 12700 * k });
        if (sl) slideLayouts.push(sl);
      }
      const lpid = layoutPage.get(slide.layout) ?? '';
      samples.push({ pageId: id, name: title, layoutPageId: lpid });
      // the first picture a sample slide puts in a layout's picture placeholder becomes its default
      const lay = layouts.find((x) => x.pageId === lpid);
      for (const ph of phs) {
        if ((ph.type !== 'pic' && ph.type !== 'clipArt') || !ph.shapeIds.length) continue;
        if (!ph.shapeIds.every((nid) => doc.nodes[nid]?.kind === 'image')) continue;
        const target = lay?.placeholders.find((x) => x.type === ph.type && x.idx === ph.idx);
        if (target && !target.sample) target.sample = { pageId: id, nodeIds: ph.shapeIds };
      }
    }
  }
  layouts.push(...slideLayouts);
  // the embedded faces travel with every page (one shared array; one copy on disk via the asset store)
  if (embedded.fonts.length) for (const p of pages) p.doc.meta = { ...(p.doc.meta ?? {}), fonts: embedded.fonts };
  if (!pages.length) throw new Error(`${o.fileName ?? 'the file'} has no layouts or slides to convert — every master, layout and slide part is missing or damaged — open it in PowerPoint and save it again`);
  // a template designed on its slides often keeps the default Office palette in its theme:
  // the colour its slides are actually painted in becomes the brand accent
  if (slideLayouts.length && layouts.filter((l) => l.source !== 'slide').every((l) => (l.graphics ?? 1) === 0)) {
    const dom = dominantColour(pages.filter((p) => p.id.startsWith('S')).map((p) => p.doc));
    const was = info.colors.accent1;
    if (dom && hueDistance(dom, was) > 25) {
      info.colors.accent1 = dom;
      const base = themeFromPptx(info);
      // the slides' colour also leads (titles bars, card accents, chart highlight), not the theme's dark 2
      const lead = base.accents.accent;
      theme = completeTheme({ ...base, primary: lead, accents: { ...base.accents, primary: lead }, topRule: false, logo: undefined, bgImage: undefined, darkBgImage: undefined });
      notes.add(`the theme's accent ${was} is not what the slides are painted in: ${dom}, the slides' own colour, is the brand accent`);
    }
  }
  const name = info.name;
  const template: SlideTemplate = {
    format: TEMPLATE_FORMAT, version: 1, id: `tpl-${slugify(name)}`, name, source: 'pptx', createdAt: o.now ?? Date.now(),
    slide: { width: SLIDE_W, height: SLIDE_H, aspect: info.slide.aspect, emu: [pkg.cx, pkg.cy] },
    theme, colors: info.colors as unknown as Record<string, string>, fonts: info.fonts, layouts, samples, notes: [...notes],
  };
  // the masters, layouts and theme as they are, for the PowerPoint export (`write/ooxml.ts`)
  if (o.keepParts !== false) {
    const ooxml = await captureOoxml(pkg, layoutPage, pkg.slides.map((sl, i) => ({ pageId: `S${pad2(i + 1)}`, layout: sl.layout }))).catch(() => undefined);
    if (ooxml) template.ooxml = ooxml;
  }
  template.brand = brandFromTemplate(template, pages, info.master.logo);
  template.fidelity = fidelityOf(pages, pageNotes, pkg.embeddedFonts, template, embedded.families);
  const missing = template.fidelity.fontsToInstall;
  if (missing.length) {
    const undecoded = pkg.embeddedFonts.filter((f) => !embedded.families.includes(f));
    template.notes.push(`fonts to install for exact glyphs: ${missing.slice(0, 6).join(', ')}${undecoded.length ? ` (the file embeds ${undecoded.join(', ')}, which could not be used)` : ''}; without them text falls back to a similar face, and line breaks still follow the template's fonts`);
  }
  const file: DiagramFile = {
    id: template.id, version: 2, title: `${name} — template`, pages, activePageId: pages[0].id,
    meta: { presentation: { theme: theme.id, slides: pages.length, width: SLIDE_W, height: SLIDE_H }, presentationTemplate: template },
  };
  return { file, template, notes: [...notes] };
}

const FONT_SAFE = /^(arial|helvetica|times new roman|times|courier new|courier|georgia|verdana|tahoma|trebuchet ms|calibri|cambria|segoe ui|inter|liberation .*|noto .*|dejavu .*|carlito|caladea|aptos)$/i;

/**
 * What the reproduction could not do exactly, page by page, and the fonts it
 * depends on: an agent or a person reads it to know which pages to look at
 * and what to fix (install a font, replace an EMF, redraw a SmartArt).
 */
function fidelityOf(pages: DiagramFile['pages'], pageNotes: { pageId: string; notes: string[] }[], embedded: string[], t: SlideTemplate, decoded: string[] = []): TemplateFidelity {
  const fonts = new Map<string, number>();
  for (const p of pages) {
    for (const id of p.doc.order) {
      const f = p.doc.nodes[id]?.style?.fontFamily;
      if (f && (p.doc.nodes[id].text ?? '').trim()) fonts.set(f, (fonts.get(f) ?? 0) + 1);
    }
  }
  const used = [...fonts.entries()].sort((a, b) => b[1] - a[1]).map(([f]) => f);
  const issues = pageNotes.flatMap((p) => p.notes.map((n) => ({ pageId: p.pageId, note: n })));
  const approx = (re: RegExp): number => issues.filter((i) => re.test(i.note)).length;
  const counts = {
    shapesAsBox: approx(/drawn as its bounding box/), picturesLeftOut: approx(/picture was left out|cannot be shown|over the .* limit/),
    framesForGraphics: approx(/shown as a labelled frame/), unconverted: approx(/could not be converted/),
  };
  // a font the file embeds and the converter decoded travels with the document: nothing to install
  const carried = new Set(decoded.map((f) => f.toLowerCase()));
  const fontsToInstall = used.filter((f) => !FONT_SAFE.test(f) && !carried.has(f.toLowerCase()));
  const exact = pages.length - new Set(issues.map((i) => i.pageId)).size;
  return {
    pages: pages.length, exactPages: exact, counts, issues: issues.slice(0, 200), fonts: used, embeddedFonts: embedded, fontsToInstall,
    slideLayouts: t.layouts.filter((l) => l.source === 'slide').length,
  };
}

const hsl = (hex: string): [number, number, number] => {
  const v = parseInt(hex.replace('#', ''), 16);
  const r = ((v >> 16) & 255) / 255; const g = ((v >> 8) & 255) / 255; const b = (v & 255) / 255;
  const mx = Math.max(r, g, b); const mn = Math.min(r, g, b); const l = (mx + mn) / 2; const d = mx - mn;
  if (!d) return [0, 0, l];
  const sat = d / (1 - Math.abs(2 * l - 1));
  const h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, sat, l];
};
function hueDistance(a: string, b: string | undefined): number {
  if (!b || !/^#?[0-9a-f]{6}$/i.test(b)) return 360;
  const d = Math.abs(hsl(a)[0] - hsl(b)[0]);
  return Math.min(d, 360 - d);
}

/** The saturated colour that covers most of the slides (shapes and backgrounds, not photos). */
export function dominantColour(docs: Doc[]): string | undefined {
  const area = new Map<string, number>();
  let total = 0;
  for (const d of docs) {
    for (const id of d.order) {
      const n = d.nodes[id];
      const f = n?.style?.fill;
      if (!f || !/^#[0-9a-f]{6}$/i.test(f) || (n.style?.fillOpacity ?? 1) < 0.5) continue;
      const [, sat, l] = hsl(f);
      const a = n.w * n.h;
      total += a;
      if (sat < 0.35 || l < 0.18 || l > 0.82) continue;
      const key = f.toUpperCase();
      area.set(key, (area.get(key) ?? 0) + a);
    }
  }
  const best = [...area.entries()].sort((x, y) => y[1] - x[1])[0];
  return best && best[1] > total * 0.08 ? best[0] : undefined;
}

/**
 * The brand kit an imported template implies: its palette and fonts, the
 * logo on its master (and a white one from a dark layout), the title style of
 * its content layouts, the footer and the disclaimer line its master draws.
 */
export function brandFromTemplate(t: SlideTemplate, pages: DiagramFile['pages'], logo?: string): BrandKit {
  const b = brandFromTheme(t.theme, t.name);
  b.id = `brand-${slugify(t.name)}`;
  b.source = t.id;
  const sc = t.colors;
  const accents = ['accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'].map((k) => sc[k]).filter(Boolean);
  if (accents.length) b.colors.chart = accents;
  const ek = Math.min(SLIDE_W / t.slide.emu[0], SLIDE_H / t.slide.emu[1]);
  const ptPx = ek * 12700;
  const doc = (id: string): Doc | undefined => pages.find((p) => p.id === id)?.doc;
  const content = t.layouts.find((l) => l.kind === 'content' || l.kind === 'title-only') ?? t.layouts.find((l) => l.placeholders.some((p) => p.type === 'title'));
  const title = content?.placeholders.find((p) => p.type === 'title');
  if (title) {
    const r = title.levels[0].run;
    b.chrome.title = {
      size: Math.round(r.size * ptPx * 10) / 10, weight: weightOf(r), color: r.color, x: Math.round(title.box[0] + title.body.lIns * ek),
      y: Math.round(title.box[1]), align: title.levels[0].align === 'ctr' ? 'center' : 'left', caps: r.caps,
    };
    b.fonts.sizes.title = b.chrome.title.size;
    b.fonts.titleWeight = b.chrome.title.weight;
  }
  const body = content?.placeholders.find((p) => p.type === 'body' || p.type === 'obj');
  if (body) b.fonts.sizes.levels = body.levels.map((l) => Math.round(l.run.size * ptPx * 10) / 10);
  const page = content ? doc(content.pageId) : undefined;
  if (page) {
    for (const id of page.order) {
      const n = page.nodes[id];
      const m = n.meta as { role?: string; ph?: string } | undefined;
      if (m?.role === 'text' && !m.ph && n.y - 60 > SLIDE_H * 0.88 && (n.style?.fontSize ?? 99) < 14 && (n.text ?? '').length > 20) {
        b.chrome.disclaimer = (n.text ?? '').replace(/\\([\\*`~[\]_])/g, '$1');
        break;
      }
    }
    const lp = page.order.map((id) => page.nodes[id]).find((n) => n.kind === 'image' && n.w < 320 && n.h < 120 && n.y - 60 > SLIDE_H * 0.8);
    if (lp) {
      b.logos.placement = lp.x - 60 > SLIDE_W / 2 ? 'footer-right' : 'footer-left';
      b.logos.height = Math.max(8, Math.round(lp.h));
    }
  }
  if (logo) b.logos.colour = { src: logo };
  // a white logo: the small picture at the foot of a dark layout
  for (const l of t.layouts.filter((x) => x.dark)) {
    const d = doc(l.pageId);
    const n = d?.order.map((id) => d.nodes[id]).find((x) => x.kind === 'image' && x.w < 320 && x.h < 120 && x.y - 60 > SLIDE_H * 0.8);
    const aid = n?.image?.assetId;
    const src = aid ? (d?.meta as { assets?: Record<string, { src: string }> } | undefined)?.assets?.[aid]?.src : undefined;
    if (src && /^data:image\//.test(src)) { b.logos.white = { src }; break; }
  }
  if (!b.logos.colour) b.logos.placement = 'none';
  b.elements.motif = 'none';
  b.chrome.headerBar.show = false;
  return b;
}

/** Re-exported for the template filler: lay a placeholder's paragraphs out. */
export { layoutParagraphs, mergeRun };
