/**
 * Assembles the presentation package: media (deduplicated), chart parts and
 * their workbooks, slides with their relationships, notes, masters and
 * layouts (generated, or the template's own), theme, properties, content
 * types — and zips it.
 */
import type { DNode, Theme } from '../../../engine/types';
import type { ChartSpec } from '../../../chart/types.ts';
import { chartTypeOf } from '../../../chart/format.ts';
import { chartMarkup, chartsReady } from '../../../chart/render.ts';
import { chartXml, NATIVE_CHARTS } from './chart.ts';
import {
  appXml, BLANK_PNG, OFFICE_COLORS, blankLayoutXml, coreXml, masterXml, notesMasterXml, notesSlideXml, presPropsXml, slideXml, tableStylesXml,
  textStyleLevels, themeXml, viewPropsXml, type ThemeColors,
} from './parts.ts';
import type { TemplateOoxml } from './ooxml.ts';
import type { EmbedFace } from './fonts.ts';
import { packZip, type PackEntry } from './zip.ts';
import { CT, dataUri, esc, fromBase64, hashBytes, imageSize, NS, REL, Rels, XML_HEAD } from './xml.ts';

/** Rasterises an SVG to PNG bytes at a pixel size (the PNG fallback of SVG pictures). */
export type Rasterize = (svg: string, width: number, height: number) => Promise<Uint8Array | undefined>;

export interface MediaRef { name: string; size?: [number, number]; svg?: string }

interface PendingChart { name: string; spec: ChartSpec; theme: Theme | undefined; w: number; h: number; ptPerPx: number; style?: DNode['style'] }

export interface SlideOut {
  xml: string;
  rels: Rels;
  /** the layout part the slide is built on */
  layout: string;
  notes?: string;
}

const EXT: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpeg', 'image/jpg': 'jpeg', 'image/gif': 'gif', 'image/bmp': 'bmp', 'image/tiff': 'tiff', 'image/svg+xml': 'svg', 'image/x-emf': 'emf', 'image/x-wmf': 'wmf' };
const MIME: Record<string, string> = { png: 'image/png', jpeg: 'image/jpeg', jpg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', tiff: 'image/tiff', svg: 'image/svg+xml', emf: 'image/x-emf', wmf: 'image/x-wmf', xlsx: CT.xlsx, xml: 'application/xml', rels: CT.rels };

export class PackageBuilder {
  private readonly mediaByHash = new Map<string, MediaRef>();
  private readonly files = new Map<string, Uint8Array | string>();
  private mediaN = 0;
  private readonly pendingSvg: { svg: string; png: string; w: number; h: number }[] = [];
  private readonly charts: PendingChart[] = [];
  readonly compress: boolean;
  readonly rasterize?: Rasterize;
  /** SVG pictures whose PNG fallback could not be made */
  blankFallbacks = 0;

  constructor(o: { compress?: boolean; rasterize?: Rasterize } = {}) {
    this.compress = o.compress !== false;
    this.rasterize = o.rasterize;
  }

  /** Embed a picture (a data URI); SVG gets a PNG fallback made at build time. */
  media(src: string): MediaRef | undefined {
    const du = dataUri(src);
    if (!du) return undefined;
    let mime = du.mime;
    if (mime === 'image/jpg') mime = 'image/jpeg';
    const key = hashBytes(du.bytes) + mime;
    const had = this.mediaByHash.get(key);
    if (had) return had;
    const size = imageSize(mime, du.bytes);
    let ref: MediaRef;
    if (mime === 'image/svg+xml') {
      const n = ++this.mediaN;
      const svgName = `image${n}.svg`;
      const pngName = `image${n}.png`;
      this.files.set(`ppt/media/${svgName}`, du.bytes);
      const [w, h] = size ?? [256, 256];
      const k = Math.max(1, Math.min(4, 1024 / Math.max(w, h)));
      this.pendingSvg.push({ svg: new TextDecoder().decode(du.bytes), png: `ppt/media/${pngName}`, w: Math.round(w * k), h: Math.round(h * k) });
      ref = { name: pngName, svg: svgName, ...(size ? { size } : {}) };
    } else if (EXT[mime] && mime !== 'image/x-emf' && mime !== 'image/x-wmf') {
      const name = `image${++this.mediaN}.${EXT[mime]}`;
      this.files.set(`ppt/media/${name}`, du.bytes);
      ref = { name, ...(size ? { size } : {}) };
    } else if (mime === 'image/webp' || mime === 'image/avif') {
      // no PowerPoint reads these everywhere: wrap them in an SVG and rasterise
      const [w, h] = size ?? [512, 512];
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><image href="${src.replace(/"/g, '&quot;')}" width="${w}" height="${h}"/></svg>`;
      const n = ++this.mediaN;
      this.pendingSvg.push({ svg, png: `ppt/media/image${n}.png`, w, h });
      ref = { name: `image${n}.png` };
    } else return undefined;
    this.mediaByHash.set(key, ref);
    return ref;
  }

  /** A native chart part for a chart node, or undefined when the type cannot be one. */
  chart(n: DNode, theme: Theme | undefined, ptPerPx: number): string | undefined {
    const spec = n.chart;
    if (!spec) return undefined;
    const type = chartTypeOf(spec);
    if (!NATIVE_CHARTS.has(type)) return undefined;
    if (spec.option && Object.keys(spec.option).includes('series')) return undefined;
    const name = `chart${this.charts.length + 1}.xml`;
    this.charts.push({ name, spec: n.text ? { ...spec, title: n.text } : spec, theme, w: n.w, h: n.h, ptPerPx, style: n.style });
    return name;
  }

  /** The chart drawn by Plota, as a standalone SVG (for chart types PowerPoint has none of). */
  chartSvg(n: DNode, theme: Theme | undefined): string | undefined {
    if (!chartsReady()) return undefined;
    const m = chartMarkup(n, theme);
    if (!m.ready) return undefined;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(n.w)}" height="${Math.round(n.h)}" viewBox="0 0 ${Math.round(n.w)} ${Math.round(n.h)}">${m.svg}</svg>`;
  }

  /** Everything into one .pptx. */
  async build(o: {
    slides: SlideOut[]; title: string; sldSz: [number, number]; template?: TemplateOoxml;
    theme?: { name: string; colors: ThemeColors; fonts: { major: string; minor: string } }; when?: Date;
    /** faces to embed (the document's own fonts) */
    fonts?: EmbedFace[];
    /** write a PowerPoint template (.potx) rather than a presentation */
    potx?: boolean;
  }): Promise<Uint8Array> {
    const when = o.when ?? new Date();
    const f = this.files;
    // PNG fallbacks for SVG pictures
    for (const p of this.pendingSvg) {
      let png: Uint8Array | undefined;
      if (this.rasterize) png = await this.rasterize(p.svg, p.w, p.h).catch(() => undefined);
      if (!png) { png = BLANK_PNG; this.blankFallbacks++; }
      f.set(p.png, png);
    }
    // charts and their workbooks
    for (const [i, c] of this.charts.entries()) {
      const part = await chartXml(c.spec, c.theme, c.w, c.h, c.ptPerPx, this.compress);
      if (!part) continue;
      f.set(`ppt/charts/${c.name}`, part.xml);
      const wb = `Microsoft_Excel_Worksheet${i + 1}.xlsx`;
      f.set(`ppt/embeddings/${wb}`, part.xlsx);
      const rels = new Rels();
      rels.add(REL.package, `../embeddings/${wb}`);
      f.set(`ppt/charts/_rels/${c.name}.rels`, rels.xml());
    }
    const types = new Map<string, string>();
    const defaults = new Map<string, string>([['rels', CT.rels], ['xml', 'application/xml']]);

    // masters, layouts, theme
    const presRels = new Rels();
    let masterIds = '';
    if (o.template) {
      const t = o.template;
      for (const [path, text] of Object.entries(t.parts)) f.set(path, text);
      for (const [path, b64] of Object.entries(t.bin)) f.set(path, fromBase64(b64));
      for (const [path, ct] of Object.entries(t.types)) if (t.parts[path] !== undefined || t.bin[path] !== undefined) types.set(path, ct);
      for (const [ext, ct] of Object.entries(t.defaults)) if (ext !== 'xml' && ext !== 'rels') defaults.set(ext, ct);
      let next = 2147483648;
      const ids = new Set<number>();
      masterIds = t.masters.map((m) => {
        const rid = presRels.add(REL.slideMaster, m.path.replace(/^ppt\//, ''));
        let id = Number(m.id);
        if (!Number.isFinite(id) || id < 2147483648 || ids.has(id)) { while (ids.has(next)) next++; id = next; }
        ids.add(id);
        return `<p:sldMasterId id="${id}" r:id="${rid}"/>`;
      }).join('');
      // the presentation's theme is its first master's
      const m0 = t.masters[0]?.path ?? '';
      const relText = t.parts[`${m0.slice(0, m0.lastIndexOf('/') + 1)}_rels/${m0.slice(m0.lastIndexOf('/') + 1)}.rels`] ?? '';
      const th = /Target="([^"]*theme[^"]*\.xml)"/.exec(relText)?.[1];
      if (th) presRels.add(REL.theme, th.replace(/^\.\.\//, ''));
    } else {
      const th = o.theme ?? { name: 'Plota', colors: OFFICE_COLORS, fonts: { major: 'Inter Display', minor: 'Inter' } };
      f.set('ppt/theme/theme1.xml', themeXml(th.name, th.colors, th.fonts));
      types.set('ppt/theme/theme1.xml', CT.theme);
      const mrels = new Rels();
      const lrid = mrels.add(REL.slideLayout, '../slideLayouts/slideLayout1.xml');
      mrels.add(REL.theme, '../theme/theme1.xml');
      f.set('ppt/slideMasters/slideMaster1.xml', masterXml(o.sldSz[0], o.sldSz[1], lrid));
      f.set('ppt/slideMasters/_rels/slideMaster1.xml.rels', mrels.xml());
      types.set('ppt/slideMasters/slideMaster1.xml', CT.slideMaster);
      const lrels = new Rels();
      lrels.add(REL.slideMaster, '../slideMasters/slideMaster1.xml');
      f.set('ppt/slideLayouts/slideLayout1.xml', blankLayoutXml());
      f.set('ppt/slideLayouts/_rels/slideLayout1.xml.rels', lrels.xml());
      types.set('ppt/slideLayouts/slideLayout1.xml', CT.slideLayout);
      const rid = presRels.add(REL.slideMaster, 'slideMasters/slideMaster1.xml');
      masterIds = `<p:sldMasterId id="2147483648" r:id="${rid}"/>`;
      presRels.add(REL.theme, 'theme/theme1.xml');
    }

    // notes master (with its own theme) when any slide has notes
    const withNotes = o.slides.filter((s) => s.notes && s.notes.trim()).length;
    let notesMasterLst = '';
    if (withNotes) {
      const nth = 'ppt/theme/themePlotaNotes.xml';
      f.set(nth, themeXml('Notes', o.theme?.colors ?? OFFICE_COLORS, { major: 'Calibri Light', minor: 'Calibri' }));
      types.set(nth, CT.theme);
      const nmRels = new Rels();
      nmRels.add(REL.theme, '../theme/themePlotaNotes.xml');
      f.set('ppt/notesMasters/notesMaster1.xml', notesMasterXml());
      f.set('ppt/notesMasters/_rels/notesMaster1.xml.rels', nmRels.xml());
      types.set('ppt/notesMasters/notesMaster1.xml', CT.notesMaster);
      const rid = presRels.add(REL.notesMaster, 'notesMasters/notesMaster1.xml');
      notesMasterLst = `<p:notesMasterIdLst><p:notesMasterId r:id="${rid}"/></p:notesMasterIdLst>`;
    }

    // slides
    const sldIds: string[] = [];
    o.slides.forEach((s, i) => {
      const n = i + 1;
      const path = `ppt/slides/slide${n}.xml`;
      s.rels.add(REL.slideLayout, `../${s.layout.replace(/^ppt\//, '')}`);
      if (s.notes && s.notes.trim()) {
        const np = `ppt/notesSlides/notesSlide${n}.xml`;
        s.rels.add(REL.notesSlide, `../notesSlides/notesSlide${n}.xml`);
        const nr = new Rels();
        nr.add(REL.notesMaster, '../notesMasters/notesMaster1.xml');
        nr.add(REL.slide, `../slides/slide${n}.xml`);
        f.set(np, notesSlideXml(s.notes));
        f.set(`ppt/notesSlides/_rels/notesSlide${n}.xml.rels`, nr.xml());
        types.set(np, CT.notesSlide);
      }
      f.set(path, s.xml);
      f.set(`ppt/slides/_rels/slide${n}.xml.rels`, s.rels.xml());
      types.set(path, CT.slide);
      const rid = presRels.add(REL.slide, `slides/slide${n}.xml`);
      sldIds.push(`<p:sldId id="${256 + i}" r:id="${rid}"/>`);
    });
    for (const c of this.charts) if (f.has(`ppt/charts/${c.name}`)) types.set(`ppt/charts/${c.name}`, CT.chart);

    // embedded fonts: one part per face, grouped by family in the list
    let fontLst = '';
    if (o.fonts?.length) {
      const fams = new Map<string, Partial<Record<'regular' | 'bold' | 'italic' | 'boldItalic', string>>>();
      o.fonts.forEach((face, i) => {
        const name = `fonts/font${i + 1}.fntdata`;
        f.set(`ppt/${name}`, face.eot);
        const rid = presRels.add(REL.font, name);
        const slot = face.bold ? (face.italic ? 'boldItalic' : 'bold') : face.italic ? 'italic' : 'regular';
        const e = fams.get(face.family) ?? {};
        e[slot] = rid;
        fams.set(face.family, e);
      });
      defaults.set('fntdata', 'application/x-fontdata');
      fontLst = `<p:embeddedFontLst>${[...fams].map(([fam, e]) => `<p:embeddedFont><p:font typeface="${esc(fam)}"/>${(['regular', 'bold', 'italic', 'boldItalic'] as const).filter((k) => e[k]).map((k) => `<p:${k} r:id="${e[k]}"/>`).join('')}</p:embeddedFont>`).join('')}</p:embeddedFontLst>`;
    }
    presRels.add(REL.presProps, 'presProps.xml');
    presRels.add(REL.viewProps, 'viewProps.xml');
    presRels.add(REL.tableStyles, 'tableStyles.xml');
    f.set('ppt/presProps.xml', presPropsXml());
    f.set('ppt/viewProps.xml', viewPropsXml());
    f.set('ppt/tableStyles.xml', tableStylesXml());
    types.set('ppt/presProps.xml', CT.presProps);
    types.set('ppt/viewProps.xml', CT.viewProps);
    types.set('ppt/tableStyles.xml', CT.tableStyles);
    const [cx, cy] = o.sldSz;
    const nsz = o.template?.notesSz ?? [6858000, 9144000];
    const dts = o.template?.defaultTextStyle ?? `<p:defaultTextStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr>${textStyleLevels(1800)}</p:defaultTextStyle>`;
    f.set('ppt/presentation.xml', `${XML_HEAD}<p:presentation xmlns:a="${NS.a}" xmlns:r="${NS.r}" xmlns:p="${NS.p}" saveSubsetFonts="1"${fontLst ? ' embedTrueTypeFonts="1"' : ''}><p:sldMasterIdLst>${masterIds}</p:sldMasterIdLst>${notesMasterLst}<p:sldIdLst>${sldIds.join('')}</p:sldIdLst><p:sldSz cx="${Math.round(cx)}" cy="${Math.round(cy)}"/><p:notesSz cx="${nsz[0]}" cy="${nsz[1]}"/>${fontLst}${dts}</p:presentation>`);
    f.set('ppt/_rels/presentation.xml.rels', presRels.xml());
    types.set('ppt/presentation.xml', o.potx ? CT.potx : CT.presentation);
    f.set('docProps/core.xml', coreXml(o.title, when));
    f.set('docProps/app.xml', appXml(o.slides.length, withNotes));
    types.set('docProps/core.xml', CT.core);
    types.set('docProps/app.xml', CT.app);
    const root = new Rels();
    root.add(REL.officeDocument, 'ppt/presentation.xml');
    root.add(REL.coreProps, 'docProps/core.xml');
    root.add(REL.extProps, 'docProps/app.xml');
    f.set('_rels/.rels', root.xml());

    // every part's extension has a default, or the part an override
    for (const path of f.keys()) {
      if (types.has(path)) continue;
      const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
      if (!defaults.has(ext)) defaults.set(ext, MIME[ext] ?? 'application/octet-stream');
    }
    const ct = `${XML_HEAD}<Types xmlns="${NS.ct}">${[...defaults].map(([e, c]) => `<Default Extension="${esc(e)}" ContentType="${esc(c)}"/>`).join('')}${[...types].map(([p, c]) => `<Override PartName="/${esc(p)}" ContentType="${esc(c)}"/>`).join('')}</Types>`;
    const entries: PackEntry[] = [{ name: '[Content_Types].xml', data: ct }];
    const order = (p: string): number => (p === '_rels/.rels' ? 0 : p.startsWith('docProps/') ? 1 : p === 'ppt/presentation.xml' ? 2 : 3);
    for (const p of [...f.keys()].sort((a, b) => order(a) - order(b) || a.localeCompare(b, 'en', { numeric: true }))) entries.push({ name: p, data: f.get(p)! });
    return packZip(entries, { compress: this.compress, when });
  }
}

export { slideXml };
