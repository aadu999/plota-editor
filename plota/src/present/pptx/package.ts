/**
 * The parts of a .pptx / .potx a converter needs, read once: presentation
 * (slide size, default text style), themes (colour scheme, fonts, style
 * matrix), every master with its layouts, and the slides, each knowing its
 * layout and master and its placeholders.
 */
import { openZip, type ZipReader } from '../../io/zipRead.ts';
import { assertPowerPoint, notPowerPointZip } from './sniff.ts';
import { type El, find, kid, kids, num, parse } from './xml.ts';
import { DEFAULT_MAP } from './color.ts';
import type { FontScheme } from './text.ts';

export interface Rel { target: string; type: string; external?: boolean }

export interface Part { path: string; root: El; rels: Map<string, Rel> }

export interface Theme {
  name: string;
  scheme: Record<string, string>;
  fonts: FontScheme;
  /** `a:fmtScheme` style matrix */
  fills: El[]; lines: El[]; bgFills: El[];
  /** `a:effectStyle` entries */
  effects: El[];
}

export interface PhInfo { type: string; idx?: string; sp: El }

export interface Master {
  part: Part; index: number; theme: Theme; clrMap: Record<string, string>;
  titleStyle?: El; bodyStyle?: El; otherStyle?: El;
  phs: PhInfo[];
  layouts: Layout[];
}

export interface Layout {
  part: Part; index: number; master: Master; name: string; type?: string;
  showMasterSp: boolean; clrMap?: Record<string, string>; phs: PhInfo[];
}

export interface Slide {
  part: Part; index: number; layout: Layout; name: string;
  showMasterSp: boolean; clrMap?: Record<string, string>; hidden: boolean;
}

export interface Pkg {
  zip: ZipReader;
  /** slide size, EMU */
  cx: number; cy: number;
  defaultTextStyle?: El;
  masters: Master[];
  slides: Slide[];
  notes: string[];
  /** typefaces the file embeds */
  embeddedFonts: string[];
  /** the embedded font parts: typeface, face and zip path (`ppt/fonts/*.fntdata`) */
  embeddedFontParts: { typeface: string; face: 'regular' | 'bold' | 'italic' | 'boldItalic'; path: string }[];
  part(path: string): Promise<Part | undefined>;
}

export function resolvePart(dir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const out: string[] = [];
  for (const p of (dir + target).split('/')) {
    if (p === '..') out.pop();
    else if (p && p !== '.') out.push(p);
  }
  return out.join('/');
}

const DEFAULT_SCHEME: Record<string, string> = {
  dk1: '#000000', lt1: '#FFFFFF', dk2: '#44546A', lt2: '#E7E6E6',
  accent1: '#4472C4', accent2: '#ED7D31', accent3: '#A5A5A5', accent4: '#FFC000', accent5: '#5B9BD5', accent6: '#70AD47',
  hlink: '#0563C1', folHlink: '#954F72',
};

function readTheme(root: El | undefined): Theme {
  const th = root ? kid(root, 'a:theme') : undefined;
  const el = kid(th, 'a:themeElements');
  const scheme = { ...DEFAULT_SCHEME };
  const cs = kid(el, 'a:clrScheme');
  for (const c of cs?.c ?? []) {
    const slot = c.n.replace(/^a:/, '');
    const v = c.c[0];
    if (!v) continue;
    if (v.n === 'a:srgbClr' && v.a.val) scheme[slot] = `#${v.a.val.toUpperCase()}`;
    else if (v.n === 'a:sysClr') scheme[slot] = `#${(v.a.lastClr ?? (v.a.val === 'window' ? 'FFFFFF' : '000000')).toUpperCase()}`;
  }
  const fs = kid(el, 'a:fontScheme');
  const face = (tag: string): string => (kid(kid(fs, tag), 'a:latin')?.a.typeface ?? '').trim();
  const fmt = kid(el, 'a:fmtScheme');
  return {
    name: th?.a.name ?? cs?.a.name ?? 'Theme',
    scheme,
    fonts: { major: face('a:majorFont') || 'Calibri Light', minor: face('a:minorFont') || 'Calibri' },
    fills: kid(fmt, 'a:fillStyleLst')?.c ?? [],
    lines: kid(fmt, 'a:lnStyleLst')?.c ?? [],
    bgFills: kid(fmt, 'a:bgFillStyleLst')?.c ?? [],
    effects: kid(fmt, 'a:effectStyleLst')?.c ?? [],
  };
}

function readClrMap(el: El | undefined): Record<string, string> | undefined {
  if (!el) return undefined;
  return { ...DEFAULT_MAP, ...el.a };
}

function placeholders(root: El): PhInfo[] {
  const tree = find(root, 'p:spTree');
  const out: PhInfo[] = [];
  const walk = (g: El | undefined): void => {
    for (const c of g?.c ?? []) {
      if (c.n === 'p:grpSp') { walk(c); continue; }
      const nv = kid(c, 'p:nvSpPr') ?? kid(c, 'p:nvPicPr') ?? kid(c, 'p:nvGraphicFramePr');
      const ph = kid(kid(nv, 'p:nvPr'), 'p:ph');
      if (ph) out.push({ type: ph.a.type ?? 'obj', ...(ph.a.idx !== undefined ? { idx: ph.a.idx } : {}), sp: c });
    }
  };
  walk(tree);
  return out;
}

/** Title-like placeholder types share one master placeholder. */
export const phFamily = (t: string): string =>
  (t === 'ctrTitle' || t === 'title' ? 'title'
    : t === 'dt' || t === 'ftr' || t === 'sldNum' || t === 'hdr' ? t
      : 'body');

/** The placeholder on a layout a slide placeholder inherits from. */
export function matchLayoutPh(list: PhInfo[], type: string, idx?: string): PhInfo | undefined {
  if (idx !== undefined && idx !== '0') {
    const byIdx = list.find((p) => p.idx === idx);
    if (byIdx) return byIdx;
  }
  return list.find((p) => p.type === type)
    ?? (type === 'ctrTitle' || type === 'title' ? list.find((p) => phFamily(p.type) === 'title') : undefined)
    ?? (type === 'subTitle' || type === 'body' || type === 'obj' ? list.find((p) => p.type === 'body' || p.type === 'subTitle' || p.type === 'obj') : undefined);
}

/** The master placeholder a layout placeholder inherits from (by type). */
export function matchMasterPh(list: PhInfo[], type: string): PhInfo | undefined {
  const fam = phFamily(type);
  return list.find((p) => p.type === type) ?? list.find((p) => phFamily(p.type) === fam);
}

export async function openPackage(bytes: Uint8Array, fileName?: string): Promise<Pkg> {
  assertPowerPoint(bytes, fileName);
  let zip: ZipReader;
  try { zip = openZip(bytes); } catch (e) { throw new Error(`${fileName ?? 'the file'} cannot be unpacked — the ZIP container is damaged (${(e as Error).message}) — re-save it from PowerPoint, or re-download it`); }
  if (!zip.has('ppt/presentation.xml')) throw notPowerPointZip(zip.entries.map((e) => e.name), fileName);
  const notes: string[] = [];
  const cache = new Map<string, Promise<Part | undefined>>();
  const load = async (path: string): Promise<Part | undefined> => {
    const text = await zip.text(path).catch(() => undefined);
    if (!text) return undefined;
    const slash = path.lastIndexOf('/');
    const dir = path.slice(0, slash + 1);
    const rels = new Map<string, Rel>();
    const relText = await zip.text(`${dir}_rels/${path.slice(slash + 1)}.rels`).catch(() => undefined);
    if (relText) {
      for (const r of kids(kid(parse(relText), 'Relationships'), 'Relationship')) {
        if (!r.a.Id || !r.a.Target) continue;
        const external = r.a.TargetMode === 'External';
        rels.set(r.a.Id, { target: external ? r.a.Target : resolvePart(dir, r.a.Target), type: (r.a.Type ?? '').split('/').pop() ?? '', ...(external ? { external } : {}) });
      }
    }
    return { path, root: parse(text), rels };
  };
  const part = (path: string): Promise<Part | undefined> => {
    let p = cache.get(path);
    if (!p) { p = load(path); cache.set(path, p); }
    return p;
  };

  const pres = (await part('ppt/presentation.xml'))!;
  const pe = kid(pres.root, 'p:presentation');
  const sz = kid(pe, 'p:sldSz');
  const cx = num(sz, 'cx', 12192000);
  const cy = num(sz, 'cy', 6858000);

  const themes = new Map<string, Theme>();
  const theme = async (path: string | undefined): Promise<Theme> => {
    const key = path ?? '';
    let t = themes.get(key);
    if (!t) {
      const p = path ? await part(path) : undefined;
      if (path && !p) notes.push(`theme part ${path} is missing: Office colours are used`);
      t = readTheme(p?.root);
      themes.set(key, t);
    }
    return t;
  };

  // masters in the presentation's order
  const masterIds = kids(kid(pe, 'p:sldMasterIdLst'), 'p:sldMasterId').map((m) => pres.rels.get(m.a['r:id'] ?? '')?.target).filter((t): t is string => !!t);
  if (!masterIds.length) {
    masterIds.push(...zip.entries.map((e) => e.name).filter((n) => /^ppt\/slideMasters\/slideMaster\d+\.xml$/.test(n))
      .sort((a, b) => Number(/(\d+)\.xml$/.exec(a)![1]) - Number(/(\d+)\.xml$/.exec(b)![1])));
  }
  const masters: Master[] = [];
  const layoutByPath = new Map<string, Layout>();
  for (const mp of masterIds) {
    const m = await part(mp);
    if (!m) continue;
    const root = kid(m.root, 'p:sldMaster');
    if (!root) { notes.push(`${mp} is damaged (no p:sldMaster element) and was skipped`); continue; }
    const themePath = [...m.rels.values()].find((r) => r.type === 'theme')?.target;
    const tx = kid(root, 'p:txStyles');
    const master: Master = {
      part: m, index: masters.length, theme: await theme(themePath),
      clrMap: readClrMap(kid(root, 'p:clrMap')) ?? { ...DEFAULT_MAP },
      titleStyle: kid(tx, 'p:titleStyle'), bodyStyle: kid(tx, 'p:bodyStyle'), otherStyle: kid(tx, 'p:otherStyle'),
      phs: placeholders(m.root), layouts: [],
    };
    const ids = kids(kid(root, 'p:sldLayoutIdLst'), 'p:sldLayoutId').map((l) => m.rels.get(l.a['r:id'] ?? '')?.target).filter((t): t is string => !!t);
    for (const lp of ids) {
      const l = await part(lp);
      if (!l) continue;
      const lr = kid(l.root, 'p:sldLayout');
      if (!lr) { notes.push(`${lp} is damaged (no p:sldLayout element) and was skipped`); continue; }
      const ovr = kid(kid(lr, 'p:clrMapOvr'), 'a:overrideClrMapping');
      const layout: Layout = {
        part: l, index: master.layouts.length, master,
        name: kid(lr, 'p:cSld')?.a.name || lp.split('/').pop()!.replace(/\.xml$/, ''),
        ...(lr.a.type ? { type: lr.a.type } : {}),
        showMasterSp: lr.a.showMasterSp !== '0' && lr.a.showMasterSp !== 'false',
        ...(ovr ? { clrMap: readClrMap(ovr) } : {}),
        phs: placeholders(l.root),
      };
      master.layouts.push(layout);
      layoutByPath.set(lp, layout);
    }
    masters.push(master);
  }
  if (!masters.length) throw new Error(`${fileName ?? 'the file'} has no readable slide master — its ppt/slideMasters parts are missing or damaged — open it in PowerPoint, check View › Slide Master, and save it again`);

  const slides: Slide[] = [];
  const slideIds = kids(kid(pe, 'p:sldIdLst'), 'p:sldId').map((s) => pres.rels.get(s.a['r:id'] ?? '')?.target).filter((t): t is string => !!t);
  for (const sp of slideIds) {
    const s = await part(sp);
    if (!s) continue;
    const sr = kid(s.root, 'p:sld');
    if (!sr) { notes.push(`${sp} is damaged (no p:sld element) and was skipped`); continue; }
    const lp = [...s.rels.values()].find((r) => r.type === 'slideLayout')?.target;
    const layout = (lp && layoutByPath.get(lp)) ?? masters[0].layouts[0];
    if (!layout) continue;
    const ovr = kid(kid(sr, 'p:clrMapOvr'), 'a:overrideClrMapping');
    const title = placeholders(s.root).find((p) => p.type === 'title' || p.type === 'ctrTitle');
    const titleText = title ? kids(kid(title.sp, 'p:txBody'), 'a:p').map((p) => kids(p, 'a:r').map((r) => kid(r, 'a:t')?.t ?? '').join('')).join(' ').trim() : '';
    slides.push({
      part: s, index: slides.length, layout,
      name: titleText || kid(sr, 'p:cSld')?.a.name || `Slide ${slides.length + 1}`,
      showMasterSp: sr.a.showMasterSp !== '0' && sr.a.showMasterSp !== 'false',
      ...(ovr ? { clrMap: readClrMap(ovr) } : {}),
      hidden: sr.a.show === '0',
    });
  }
  const embeddedFonts = kids(kid(pe, 'p:embeddedFontLst'), 'p:embeddedFont').map((f) => kid(f, 'p:font')?.a.typeface ?? '').filter(Boolean);
  const embeddedFontParts: Pkg['embeddedFontParts'] = [];
  for (const f of kids(kid(pe, 'p:embeddedFontLst'), 'p:embeddedFont')) {
    const typeface = kid(f, 'p:font')?.a.typeface;
    if (!typeface) continue;
    for (const face of ['regular', 'bold', 'italic', 'boldItalic'] as const) {
      const path = pres.rels.get(kid(f, `p:${face}`)?.a['r:id'] ?? '')?.target;
      if (path) embeddedFontParts.push({ typeface, face, path });
    }
  }
  return { zip, cx, cy, defaultTextStyle: kid(pe, 'p:defaultTextStyle'), masters, slides, notes, part, embeddedFonts, embeddedFontParts };
}
