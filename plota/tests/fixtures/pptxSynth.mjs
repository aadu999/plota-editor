/**
 * Synthetic PowerPoint files for the converter's tests and the fidelity gate
 * (tools/pptx-fidelity/gate.sh). Each one is a complete, valid package —
 * content types, relationships, theme, masters, layouts, slides, media — that
 * PowerPoint, LibreOffice and python-pptx open, written by hand so it can live
 * in the repo and exercise one family of DrawingML features each:
 *
 *   classic43   4:3, theme colours with lumMod/lumOff/tint/shade/alpha, a gradient
 *               master background, bullets and numbering on five levels, vertical and
 *               rotated text, normAutofit, footers, slide number and date fields, RTL,
 *               a missing font, a hidden slide
 *   shapes      16:9, many preset shapes (arrows, callouts, stars, flowchart), custom
 *               geometry, connectors with heads and dashes, groups with flip / rotate /
 *               scale, shadows, a styled table, a picture with crop and transparency
 *   masters     two masters (light and dark), a picture background, a layout that hides
 *               the master shapes, a colour-map override, a layout gradient background
 *   custom      a custom slide size (20 × 10 in) saved as a .potx template
 *   designed    a "Canva-style" file: blank layouts, the design lives on the slides as
 *               free text boxes over pictures and shapes (cover, agenda cards, section,
 *               content, quote, closing)
 *
 * `node tests/fixtures/pptxSynth.mjs <out dir>` writes all of them.
 */
import { deflateRawSync, deflateSync } from 'node:zlib';
import { crc32 } from '../../src/io/zip.ts';

// ───────────────────────────────────────────── zip

export function makeZip(files) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = typeof content === 'string' ? enc.encode(content) : content;
    const body = new Uint8Array(deflateRawSync(data));
    const nm = enc.encode(name);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034B50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nm.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014B50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(body.length, 20); cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nm.length, 28); cd.writeUInt32LE(offset, 42);
    parts.push(local, nm, body);
    central.push(cd, nm);
    offset += 30 + nm.length + body.length;
  }
  const cdSize = central.reduce((a, c) => a + c.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054B50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cdSize, 12); end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, ...central, end]));
}

// ───────────────────────────────────────────── pictures

/** An RGB PNG of w × h from a pixel function (x, y) → [r, g, b] or [r, g, b, a]. */
export function png(w, h, fn) {
  const alpha = fn(0, 0).length === 4;
  const bpp = alpha ? 4 : 3;
  const raw = Buffer.alloc((w * bpp + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * bpp + 1)] = 0;
    for (let x = 0; x < w; x++) {
      const px = fn(x, y);
      for (let c = 0; c < bpp; c++) raw[y * (w * bpp + 1) + 1 + x * bpp + c] = px[c];
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(new Uint8Array(td)) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = alpha ? 6 : 2;
  return new Uint8Array(Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]));
}

/** A "photo": a diagonal sky-to-sand gradient with a dark disc, 160 × 100. */
export const PHOTO = png(160, 100, (x, y) => {
  const t = (x + y) / 260;
  const d = Math.hypot(x - 110, y - 45) < 22;
  return d ? [30, 40, 60] : [Math.round(70 + 170 * t), Math.round(140 + 80 * t), Math.round(220 - 120 * t)];
});
/** A logo: a red rounded mark on transparency, 80 × 24. */
export const LOGO = png(80, 24, (x, y) => (Math.hypot(x - 12, y - 12) < 10 || (x > 28 && x < 76 && y > 8 && y < 16) ? [200, 16, 46, 255] : [0, 0, 0, 0]));

// ───────────────────────────────────────────── XML helpers

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.presentationml';
const relsXml = (list) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${R}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

let nid = 10;
const id = () => ++nid;
export const xfrm = (x, y, cx, cy, extra = '') => `<a:xfrm${extra}><a:off x="${Math.round(x)}" y="${Math.round(y)}"/><a:ext cx="${Math.round(cx)}" cy="${Math.round(cy)}"/></a:xfrm>`;
const tree = (body) => `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${body}</p:spTree>`;
export const solid = (c) => (c.startsWith('<') ? `<a:solidFill>${c}</a:solidFill>` : `<a:solidFill><a:srgbClr val="${c.replace('#', '')}"/></a:solidFill>`);
export const scheme = (v, mods = '') => `<a:schemeClr val="${v}">${mods}</a:schemeClr>`;
export const ln = (w, fill, extra = '') => `<a:ln w="${w}">${fill}${extra}</a:ln>`;

/** A paragraph: text, or [{t, rPr}] runs; pPr attributes and children; endPara rPr. */
export function para(text, o = {}) {
  const runs = typeof text === 'string' ? [{ t: text }] : text;
  const pPr = o.pPr || o.lvl || o.algn || o.pChildren ? `<a:pPr${o.lvl ? ` lvl="${o.lvl}"` : ''}${o.algn ? ` algn="${o.algn}"` : ''}${o.pPr ?? ''}>${o.pChildren ?? ''}</a:pPr>` : '';
  return `<a:p>${pPr}${runs.map((r) => (r.fld ? `<a:fld id="{B6F15528-21DE-4FAA-801E-634DDDAF4B2B}" type="${r.fld}"><a:rPr lang="en-US"${r.rPr ?? ''}>${r.rChildren ?? ''}</a:rPr><a:t>${esc(r.t)}</a:t></a:fld>`
    : r.br ? '<a:br><a:rPr lang="en-US"/></a:br>'
      : `<a:r><a:rPr lang="en-US"${r.rPr ?? ''}${r.rChildren ? `>${r.rChildren}</a:rPr>` : '/>'}<a:t>${esc(r.t)}</a:t></a:r>`)).join('')}</a:p>`;
}

export function txBody(paras, bodyPr = '', lstStyle = '') {
  return `<p:txBody><a:bodyPr${bodyPr}/>${lstStyle ? `<a:lstStyle>${lstStyle}</a:lstStyle>` : '<a:lstStyle/>'}${(Array.isArray(paras) ? paras : [paras]).join('') || '<a:p><a:endParaRPr lang="en-US"/></a:p>'}</p:txBody>`;
}
const bodyPrRaw = (attrs, children) => ({ attrs, children });

/** A shape: geometry (prst name or custGeom xml), box, fill, line, text. */
export function sp(o) {
  const geo = o.cust ?? `<a:prstGeom prst="${o.prst ?? 'rect'}"><a:avLst>${o.av ?? ''}</a:avLst></a:prstGeom>`;
  const ph = o.ph ? `<p:ph${o.ph.type ? ` type="${o.ph.type}"` : ''}${o.ph.idx !== undefined ? ` idx="${o.ph.idx}"` : ''}${o.ph.sz ? ` sz="${o.ph.sz}"` : ''}/>` : '';
  const box = o.box ? xfrm(...o.box, `${o.rot ? ` rot="${Math.round(o.rot * 60000)}"` : ''}${o.flipH ? ' flipH="1"' : ''}${o.flipV ? ' flipV="1"' : ''}`) : '';
  const fill = o.fill === undefined ? '' : o.fill === 'none' ? '<a:noFill/>' : /^<a:(schemeClr|srgbClr|prstClr)/.test(o.fill) ? solid(o.fill) : o.fill.startsWith('<') ? o.fill : solid(o.fill);
  const body = o.text !== undefined
    ? `<p:txBody><a:bodyPr${o.bodyPr ?? ''}>${o.bodyKids ?? ''}</a:bodyPr>${o.lstStyle ? `<a:lstStyle>${o.lstStyle}</a:lstStyle>` : '<a:lstStyle/>'}${(Array.isArray(o.text) ? o.text : [o.text]).join('') || '<a:p><a:endParaRPr lang="en-US"/></a:p>'}</p:txBody>`
    : '';
  return `<${o.cxn ? 'p:cxnSp' : 'p:sp'}><${o.cxn ? 'p:nvCxnSpPr' : 'p:nvSpPr'}><p:cNvPr id="${id()}" name="${esc(o.name ?? 'Shape')}"${o.hidden ? ' hidden="1"' : ''}/>${o.cxn ? '<p:cNvCxnSpPr/>' : `<p:cNvSpPr${o.txBox ? ' txBox="1"' : ''}/>`}<p:nvPr>${ph}</p:nvPr></${o.cxn ? 'p:nvCxnSpPr' : 'p:nvSpPr'}>`
    + `<p:spPr>${box}${o.ph && !o.box && !o.geoOnPh ? '' : geo}${fill}${o.line ?? ''}${o.effects ?? ''}</p:spPr>${o.style ?? ''}${o.cxn ? '' : body}</${o.cxn ? 'p:cxnSp' : 'p:sp'}>`;
}

export function pic(o) {
  return `<p:pic><p:nvPicPr><p:cNvPr id="${id()}" name="${esc(o.name ?? 'Picture')}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr>${o.ph ? `<p:ph type="${o.ph.type}"${o.ph.idx !== undefined ? ` idx="${o.ph.idx}"` : ''}/>` : ''}</p:nvPr></p:nvPicPr>`
    + `<p:blipFill><a:blip r:embed="${o.rid}">${o.blip ?? ''}</a:blip>${o.crop ? `<a:srcRect l="${o.crop[0]}" t="${o.crop[1]}" r="${o.crop[2]}" b="${o.crop[3]}"/>` : ''}<a:stretch><a:fillRect/></a:stretch></p:blipFill>`
    + `<p:spPr>${xfrm(...o.box, `${o.rot ? ` rot="${Math.round(o.rot * 60000)}"` : ''}${o.flipH ? ' flipH="1"' : ''}`)}<a:prstGeom prst="${o.prst ?? 'rect'}"><a:avLst/></a:prstGeom>${o.line ?? ''}</p:spPr></p:pic>`;
}

export function grp(o, kids) {
  return `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${id()}" name="${esc(o.name ?? 'Group')}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm${o.rot ? ` rot="${Math.round(o.rot * 60000)}"` : ''}${o.flipH ? ' flipH="1"' : ''}${o.flipV ? ' flipV="1"' : ''}><a:off x="${o.box[0]}" y="${o.box[1]}"/><a:ext cx="${o.box[2]}" cy="${o.box[3]}"/><a:chOff x="${o.ch[0]}" y="${o.ch[1]}"/><a:chExt cx="${o.ch[2]}" cy="${o.ch[3]}"/></a:xfrm>${o.fill ? solid(o.fill) : ''}</p:grpSpPr>${kids.join('')}</p:grpSp>`;
}

export function table(o) {
  const { box, cols, rows, styleId, flags = 'firstRow="1" bandRow="1"' } = o;
  const cell = (c) => {
    const tc = typeof c === 'string' ? { t: c } : c;
    return `<a:tc${tc.span ? ` gridSpan="${tc.span}"` : ''}${tc.hMerge ? ' hMerge="1"' : ''}><a:txBody><a:bodyPr/><a:lstStyle/>${tc.hMerge ? '<a:p><a:endParaRPr lang="en-US"/></a:p>' : para(tc.t, tc.p ?? {})}</a:txBody><a:tcPr${tc.anchor ? ` anchor="${tc.anchor}"` : ''}>${tc.fill ? solid(tc.fill) : ''}</a:tcPr></a:tc>`;
  };
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id()}" name="${esc(o.name ?? 'Table')}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>${xfrm(...box).replace('a:xfrm', 'p:xfrm').replace('/a:xfrm', '/p:xfrm')}`
    + `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr ${flags}>${styleId ? `<a:tableStyleId>${styleId}</a:tableStyleId>` : ''}</a:tblPr><a:tblGrid>${cols.map((w) => `<a:gridCol w="${w}"/>`).join('')}</a:tblGrid>`
    + rows.map((r) => `<a:tr h="${r.h}">${r.cells.map(cell).join('')}</a:tr>`).join('') + '</a:tbl></a:graphicData></a:graphic></p:graphicFrame>';
}

// ───────────────────────────────────────────── theme

export function themeXml(o = {}) {
  const c = {
    dk1: '000000', lt1: 'FFFFFF', dk2: '1F2A44', lt2: 'E8ECF2', accent1: '0B6E99', accent2: 'E36414', accent3: '2A9D8F',
    accent4: 'E9C46A', accent5: '8E44AD', accent6: 'C0392B', hlink: '0563C1', folHlink: '954F72', ...(o.colors ?? {}),
  };
  const clr = (k) => (k === 'dk1' && !o.colors?.dk1 ? '<a:sysClr val="windowText" lastClr="000000"/>' : k === 'lt1' && !o.colors?.lt1 ? '<a:sysClr val="window" lastClr="FFFFFF"/>' : `<a:srgbClr val="${c[k]}"/>`);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:theme ${NS} name="${esc(o.name ?? 'Synth')}"><a:themeElements><a:clrScheme name="${esc(o.name ?? 'Synth')}">`
    + ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'].map((k) => `<a:${k}>${clr(k)}</a:${k}>`).join('')
    + `</a:clrScheme><a:fontScheme name="F"><a:majorFont><a:latin typeface="${o.major ?? 'Arial'}"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="${o.minor ?? 'Arial'}"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>`
    + '<a:fmtScheme name="F"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"><a:lumMod val="110000"/><a:satMod val="105000"/><a:tint val="67000"/></a:schemeClr></a:gs><a:gs pos="100000"><a:schemeClr val="phClr"><a:lumMod val="105000"/><a:satMod val="109000"/><a:tint val="81000"/></a:schemeClr></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill><a:solidFill><a:schemeClr val="phClr"><a:shade val="80000"/></a:schemeClr></a:solidFill></a:fillStyleLst>'
    + '<a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>'
    + '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst><a:outerShdw blurRad="57150" dist="19050" dir="5400000" algn="ctr" rotWithShape="0"><a:srgbClr val="000000"><a:alpha val="63000"/></a:srgbClr></a:outerShdw></a:effectLst></a:effectStyle></a:effectStyleLst>'
    + '<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"><a:tint val="95000"/></a:schemeClr></a:solidFill><a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:schemeClr val="phClr"><a:tint val="93000"/></a:schemeClr></a:gs><a:gs pos="100000"><a:schemeClr val="phClr"><a:shade val="63000"/></a:schemeClr></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>';
}

const CLRMAP = '<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>';

/** Master text styles: title, body (5 levels with bullets), other. */
export function txStyles(o = {}) {
  const lv = (n, extra) => `<a:lvl${n}pPr marL="${228600 * n}" indent="-228600" algn="l" rtl="0">${extra}</a:lvl${n}pPr>`;
  const bodyLv = (n) => lv(n, `<a:lnSpc><a:spcPct val="${o.lnSpc ?? 100000}"/></a:lnSpc><a:spcBef><a:spcPts val="${n === 1 ? 1000 : 500}"/></a:spcBef>${o.buFont ?? '<a:buFont typeface="Arial"/>'}<a:buChar char="${o.bullets?.[n - 1] ?? ['•', '–', '•', '–', '»'][n - 1]}"/><a:defRPr sz="${[2400, 2000, 1800, 1600, 1600][n - 1]}" kern="1200"><a:solidFill>${o.bodyColor ?? scheme('tx1')}</a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr>`);
  return `<p:txStyles><p:titleStyle><a:lvl1pPr algn="${o.titleAlign ?? 'l'}"><a:lnSpc><a:spcPct val="90000"/></a:lnSpc><a:buNone/><a:defRPr sz="${o.titleSize ?? 4000}"${o.titleBold ? ' b="1"' : ''}${o.titleCaps ? ' cap="all"' : ''} kern="1200"><a:solidFill>${o.titleColor ?? scheme('tx1')}</a:solidFill><a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle>`
    + `<p:bodyStyle>${[1, 2, 3, 4, 5].map(bodyLv).join('')}</p:bodyStyle><p:otherStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr><a:lvl1pPr marL="0" algn="l"><a:defRPr sz="1800"><a:solidFill>${scheme('tx1')}</a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr></p:otherStyle></p:txStyles>`;
}

// ───────────────────────────────────────────── package

/**
 * Build a package. `spec`: { cx, cy, potx?, masters: [{ theme: themeXml(), bg?, shapes, txStyles?,
 * layouts: [{ name, type?, showMasterSp?, bg?, shapes, clrMapOvr? }] }], slides: [{ layout: [mi, li],
 * shapes, bg?, hidden?, showMasterSp?, media? }], media: { 'image1.png': bytes } }.
 * Every part's relationships include every media file as rIdImg<N> (N = 1-based media order).
 */
export function buildPptx(spec) {
  const files = {};
  const ct = [];
  const media = Object.entries(spec.media ?? {});
  const mediaRels = (up) => media.map(([name], i) => [`rIdImg${i + 1}`, 'image', `${up}media/${name}`]);
  let themeN = 0; let layoutN = 0;
  const masterRefs = [];
  spec.masters.forEach((m, mi) => {
    themeN++;
    files[`ppt/theme/theme${themeN}.xml`] = m.theme ?? themeXml();
    ct.push([`/ppt/theme/theme${themeN}.xml`, 'application/vnd.openxmlformats-officedocument.theme+xml']);
    const lrefs = [];
    m.layouts.forEach((l) => {
      layoutN++;
      l._n = layoutN;
      const bg = l.bg ? `<p:bg>${l.bg}</p:bg>` : '';
      files[`ppt/slideLayouts/slideLayout${layoutN}.xml`] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldLayout ${NS}${l.type ? ` type="${l.type}"` : ''} preserve="1"${l.showMasterSp === false ? ' showMasterSp="0"' : ''}><p:cSld name="${esc(l.name)}">${bg}${tree((l.shapes ?? []).join(''))}</p:cSld><p:clrMapOvr>${l.clrMapOvr ?? '<a:masterClrMapping/>'}</p:clrMapOvr></p:sldLayout>`;
      files[`ppt/slideLayouts/_rels/slideLayout${layoutN}.xml.rels`] = relsXml([['rId1', 'slideMaster', `../slideMasters/slideMaster${mi + 1}.xml`], ...mediaRels('../')]);
      ct.push([`/ppt/slideLayouts/slideLayout${layoutN}.xml`, `${CT}.slideLayout+xml`]);
      lrefs.push(layoutN);
    });
    files[`ppt/slideMasters/slideMaster${mi + 1}.xml`] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sldMaster ${NS}><p:cSld>${m.bg ? `<p:bg>${m.bg}</p:bg>` : '<p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>'}${tree((m.shapes ?? []).join(''))}</p:cSld>${m.clrMap ?? CLRMAP}<p:sldLayoutIdLst>${lrefs.map((n, i) => `<p:sldLayoutId id="${2147483649 + mi * 100 + i}" r:id="rIdL${n}"/>`).join('')}</p:sldLayoutIdLst>${m.txStyles ?? txStyles()}</p:sldMaster>`;
    files[`ppt/slideMasters/_rels/slideMaster${mi + 1}.xml.rels`] = relsXml([...lrefs.map((n) => [`rIdL${n}`, 'slideLayout', `../slideLayouts/slideLayout${n}.xml`]), ['rIdT', 'theme', `../theme/theme${themeN}.xml`], ...mediaRels('../')]);
    ct.push([`/ppt/slideMasters/slideMaster${mi + 1}.xml`, `${CT}.slideMaster+xml`]);
    masterRefs.push(mi + 1);
  });
  const slideRefs = [];
  (spec.slides ?? []).forEach((s, si) => {
    const n = si + 1;
    const layout = spec.masters[s.layout[0]].layouts[s.layout[1]];
    files[`ppt/slides/slide${n}.xml`] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld ${NS}${s.hidden ? ' show="0"' : ''}${s.showMasterSp === false ? ' showMasterSp="0"' : ''}><p:cSld>${s.bg ? `<p:bg>${s.bg}</p:bg>` : ''}${tree((s.shapes ?? []).join(''))}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
    files[`ppt/slides/_rels/slide${n}.xml.rels`] = relsXml([['rId1', 'slideLayout', `../slideLayouts/slideLayout${layout._n}.xml`], ...mediaRels('../')]);
    ct.push([`/ppt/slides/slide${n}.xml`, `${CT}.slide+xml`]);
    slideRefs.push(n);
  });
  for (const [name, bytes] of media) files[`ppt/media/${name}`] = bytes;
  // embedded fonts: spec.fonts = [{ typeface, regular?, bold?, italic?, boldItalic? }] (bytes of each .fntdata)
  const fontRels = [];
  const fontLst = (spec.fonts ?? []).map((f, fi) => `<p:embeddedFont><p:font typeface="${esc(f.typeface)}"/>${['regular', 'bold', 'italic', 'boldItalic'].filter((k) => f[k]).map((k) => {
    const id = `rIdF${fi}${k}`;
    files[`ppt/fonts/font${fi + 1}-${k}.fntdata`] = f[k];
    fontRels.push([id, 'font', `fonts/font${fi + 1}-${k}.fntdata`]);
    return `<p:${k} r:id="${id}"/>`;
  }).join('')}</p:embeddedFont>`).join('');
  files['ppt/presentation.xml'] = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation ${NS} saveSubsetFonts="1"><p:sldMasterIdLst>${masterRefs.map((n, i) => `<p:sldMasterId id="${2147483648 + i * 100}" r:id="rIdM${n}"/>`).join('')}</p:sldMasterIdLst>`
    + `${slideRefs.length ? `<p:sldIdLst>${slideRefs.map((n) => `<p:sldId id="${255 + n}" r:id="rIdS${n}"/>`).join('')}</p:sldIdLst>` : ''}<p:sldSz cx="${spec.cx}" cy="${spec.cy}"/><p:notesSz cx="6858000" cy="9144000"/>${fontLst ? `<p:embeddedFontLst>${fontLst}</p:embeddedFontLst>` : ''}`
    + `<p:defaultTextStyle><a:defPPr><a:defRPr lang="en-US"/></a:defPPr><a:lvl1pPr marL="0" algn="l" rtl="0"><a:defRPr sz="1800" kern="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr></p:defaultTextStyle></p:presentation>`;
  files['ppt/_rels/presentation.xml.rels'] = relsXml([...masterRefs.map((n) => [`rIdM${n}`, 'slideMaster', `slideMasters/slideMaster${n}.xml`]), ...slideRefs.map((n) => [`rIdS${n}`, 'slide', `slides/slide${n}.xml`]), ['rIdTh', 'theme', 'theme/theme1.xml'], ['rIdTS', 'tableStyles', 'tableStyles.xml'], ...fontRels]);
  files['ppt/tableStyles.xml'] = spec.tableStyles ?? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:tblStyleLst ${NS} def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`;
  ct.push(['/ppt/tableStyles.xml', `${CT}.tableStyles+xml`]);
  files['_rels/.rels'] = relsXml([['rId1', 'officeDocument', 'ppt/presentation.xml']]);
  const main = spec.potx ? `${CT}.template.main+xml` : `${CT}.presentation.main+xml`;
  files['[Content_Types].xml'] = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="fntdata" ContentType="application/x-fontdata"/>'
    + `<Override PartName="/ppt/presentation.xml" ContentType="${main}"/>${ct.map(([p, t]) => `<Override PartName="${p}" ContentType="${t}"/>`).join('')}</Types>`;
  // the content types first, the way Office writes them
  const ordered = { '[Content_Types].xml': files['[Content_Types].xml'], ...files };
  return makeZip(ordered);
}

// ───────────────────────────────────────────── placeholders

const E16 = 12192000 / 1280;
/** standard placeholder shapes for a layout (no geometry: positions come from the master) */
const phShape = (name, type, idx, o = {}) => sp({ name, ph: { type, idx }, ...(o.box ? { box: o.box, geoOnPh: true } : {}), text: o.text ?? [], bodyPr: o.bodyPr, bodyKids: o.bodyKids, lstStyle: o.lstStyle, fill: o.fill });
const footers = (W, H) => [
  phShape('Date', 'dt', '10', { box: [W * 0.05, H * 0.92, W * 0.2, H * 0.05], text: [para([{ fld: 'datetime1', t: '3/14/2026' }])] }),
  phShape('Footer', 'ftr', '11', { box: [W * 0.33, H * 0.92, W * 0.34, H * 0.05], text: [para('Synthetic template', { algn: 'ctr' })] }),
  phShape('Number', 'sldNum', '12', { box: [W * 0.75, H * 0.92, W * 0.2, H * 0.05], text: [para([{ fld: 'slidenum', t: '‹#›' }], { algn: 'r' })] }),
];
const masterPhs = (W, H) => [
  phShape('Title', 'title', undefined, { box: [W * 0.06, H * 0.05, W * 0.88, H * 0.16], bodyPr: ' anchor="b"', bodyKids: '<a:normAutofit/>', text: [para('Click to edit Master title style')] }),
  phShape('Body', 'body', '1', {
    box: [W * 0.06, H * 0.25, W * 0.88, H * 0.62], bodyKids: '<a:normAutofit/>',
    text: ['Click to edit Master text styles', 'Second level', 'Third level', 'Fourth level', 'Fifth level'].map((t, i) => para(t, i ? { lvl: i } : {})),
  }),
  ...footers(W, H),
];

// ───────────────────────────────────────────── the stress files

/** 4:3, theme colour modifiers, gradient background, bullets/numbering, vertical/rotated text, autofit, fields, RTL, missing font, hidden slide. */
export function classic43() {
  const W = 9144000; const H = 6858000;
  const grad = '<p:bgPr><a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0">' + scheme('bg1') + '</a:gs><a:gs pos="100000">' + scheme('bg2', '<a:lumMod val="90000"/>') + '</a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill><a:effectLst/></p:bgPr>';
  const master = {
    theme: themeXml({ name: 'Classic', major: 'Georgia', minor: 'Verdana', colors: { accent1: '1F5F8B', dk2: '2C3E50' } }),
    bg: grad,
    txStyles: txStyles({ titleColor: scheme('tx2'), titleSize: 3600, bodyColor: scheme('tx1', '<a:lumMod val="75000"/><a:lumOff val="25000"/>') }),
    shapes: [
      sp({ name: 'Rule', box: [W * 0.06, H * 0.215, W * 0.88, 38100], fill: scheme('accent1', '<a:lumMod val="60000"/><a:lumOff val="40000"/>') }),
      sp({ name: 'Corner', prst: 'rtTriangle', box: [0, H - 914400, 914400, 914400], fill: scheme('accent2', '<a:alpha val="60000"/>') }),
      ...masterPhs(W, H),
    ],
    layouts: [
      { name: 'Title Slide', type: 'title', shapes: [
        phShape('Title', 'ctrTitle', undefined, { box: [W * 0.1, H * 0.3, W * 0.8, H * 0.2], bodyPr: ' anchor="b"', lstStyle: '<a:lvl1pPr algn="ctr"><a:defRPr sz="4400" b="1"/></a:lvl1pPr>', text: [para('Click to edit Master title style')] }),
        phShape('Subtitle', 'subTitle', '1', { box: [W * 0.15, H * 0.53, W * 0.7, H * 0.12], lstStyle: '<a:lvl1pPr marL="0" indent="0" algn="ctr"><a:buNone/><a:defRPr sz="2000"><a:solidFill>' + scheme('tx1', '<a:tint val="75000"/>') + '</a:solidFill></a:defRPr></a:lvl1pPr>', text: [para('Click to edit Master subtitle style')] }),
        ...footers(W, H),
      ] },
      { name: 'Title and Content', type: 'obj', shapes: [phShape('Title', 'title'), phShape('Content', undefined, '1', { text: [] }), ...footers(W, H)] },
      { name: 'Section Header', type: 'secHead', shapes: [
        sp({ name: 'Band', box: [0, H * 0.45, W, H * 0.3], fill: scheme('accent1', '<a:shade val="50000"/>') }),
        phShape('Title', 'title', undefined, { box: [W * 0.08, H * 0.47, W * 0.84, H * 0.15], lstStyle: '<a:lvl1pPr><a:defRPr cap="all"><a:solidFill>' + scheme('bg1') + '</a:solidFill></a:defRPr></a:lvl1pPr>', text: [para('Click to edit Master title style')] }),
        phShape('Text', 'body', '1', { box: [W * 0.08, H * 0.62, W * 0.84, H * 0.1], lstStyle: '<a:lvl1pPr marL="0" indent="0"><a:buNone/><a:defRPr sz="2000"><a:solidFill>' + scheme('bg1', '<a:alpha val="80000"/>') + '</a:solidFill></a:defRPr></a:lvl1pPr>', text: [para('Click to edit Master text styles')] }),
      ] },
      { name: 'Vertical Title and Text', type: 'vertTitleAndTx', shapes: [
        phShape('Vertical Title', 'title', undefined, { box: [W * 0.78, H * 0.06, W * 0.16, H * 0.82], bodyPr: ' vert="eaVert"', text: [para('Click to edit Master title style')] }),
        phShape('Vertical Text', 'body', '1', { box: [W * 0.06, H * 0.06, W * 0.68, H * 0.82], bodyPr: ' vert="vert270"', text: [para('Click to edit Master text styles'), para('Second level', { lvl: 1 })] }),
      ] },
    ],
  };
  const slides = [
    { layout: [0, 0], shapes: [phShape('Title', 'ctrTitle', undefined, { text: [para('Quarterly review')] }), phShape('Subtitle', 'subTitle', '1', { text: [para('Synthetic 4:3 template · Georgia over Verdana')] })] },
    { layout: [0, 1], shapes: [
      phShape('Title', 'title', undefined, { text: [para('Five levels, bullets and numbers')] }),
      phShape('Content', undefined, '1', { bodyKids: '<a:normAutofit fontScale="92500" lnSpcReduction="10000"/>', text: [
        para('Revenue grew in every region'), para('North led with a new channel', { lvl: 1 }), para('Third level detail', { lvl: 2 }), para('Fourth level', { lvl: 3 }), para('Fifth level', { lvl: 4 }),
        para('Numbered step one', { pChildren: '<a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod"/>' }),
        para('Numbered step two', { pChildren: '<a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod"/>' }),
        para('Lettered (a)', { lvl: 1, pChildren: '<a:buAutoNum type="alphaLcParenR"/>' }),
        para([{ t: 'Mixed ' }, { t: 'bold', rPr: ' b="1"' }, { t: ' and ' }, { t: 'coloured', rPr: '', rChildren: solid(scheme('accent2')) }, { t: ' runs' }]),
      ] }),
      ...footers(W, H),
    ] },
    { layout: [0, 2], shapes: [phShape('Title', 'title', undefined, { text: [para('Section two')] }), phShape('Text', 'body', '1', { text: [para('What changes next')] })] },
    { layout: [0, 1], shapes: [
      phShape('Title', 'title', undefined, { text: [para('Rotated, vertical and right-to-left text')] }),
      sp({ name: 'Rotated box', box: [W * 0.08, H * 0.35, W * 0.35, H * 0.12], rot: -12, fill: scheme('accent1'), text: [para('Rotated −12°', { algn: 'ctr' })], bodyPr: ' anchor="ctr"', lstStyle: '<a:lvl1pPr><a:defRPr sz="2000"><a:solidFill>' + scheme('bg1') + '</a:solidFill></a:defRPr></a:lvl1pPr>' }),
      sp({ name: 'Vertical', txBox: true, box: [W * 0.55, H * 0.28, W * 0.08, H * 0.55], bodyPr: ' vert="vert270" wrap="square" anchor="ctr"', text: [para('Vertical 270', { algn: 'ctr' })] }),
      sp({ name: 'RTL', txBox: true, box: [W * 0.66, H * 0.3, W * 0.28, H * 0.1], text: [para('مرحبا بالعالم', { algn: 'r', pPr: ' rtl="1"' })] }),
      sp({ name: 'Missing font', txBox: true, box: [W * 0.66, H * 0.45, W * 0.28, H * 0.2], bodyPr: ' wrap="square"', text: [para([{ t: 'A font nobody has: Zyxwvut Sans falls back', rPr: ' sz="1600"', rChildren: '<a:latin typeface="Zyxwvut Sans"/>' }])] }),
      sp({ name: 'Autofit shape', box: [W * 0.08, H * 0.62, W * 0.4, H * 0.1], fill: scheme('accent2', '<a:lumMod val="20000"/><a:lumOff val="80000"/>'), line: ln(12700, solid(scheme('accent2'))), bodyKids: '<a:spAutoFit/>', text: [para('This box grows with its text (spAutoFit) and wraps across two lines at least')] }),
    ] },
    { layout: [0, 3], shapes: [phShape('Vertical Title', 'title', undefined, { text: [para('Vertical title')] }), phShape('Vertical Text', 'body', '1', { text: [para('Text runs up the page')] })] },
    { layout: [0, 1], hidden: true, shapes: [phShape('Title', 'title', undefined, { text: [para('A hidden slide')] })] },
  ];
  return buildPptx({ cx: W, cy: H, masters: [master], slides });
}

/** 16:9: presets, custom geometry, connectors, groups with flip/rotate/scale, shadows, a styled table, pictures with crop and alpha. */
export function shapes() {
  const W = 12192000; const H = 6858000; const e = E16;
  const presets = ['rightArrow', 'leftRightArrow', 'chevron', 'homePlate', 'star5', 'hexagon', 'octagon', 'donut', 'wedgeRectCallout', 'wedgeRoundRectCallout', 'cloudCallout', 'flowChartDecision', 'flowChartDocument', 'can', 'cube', 'heart', 'lightningBolt', 'moon', 'parallelogram', 'trapezoid', 'pie', 'blockArc', 'plus', 'frame'];
  const cells = presets.map((p, i) => sp({
    name: p, prst: p, box: [(40 + (i % 8) * 152) * e, (110 + Math.floor(i / 8) * 120) * e, 120 * e, 90 * e],
    fill: scheme(['accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6'][i % 6]), line: ln(12700, solid(scheme('tx1'))),
  }));
  const cust = `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="200" h="100"><a:moveTo><a:pt x="0" y="100"/></a:moveTo><a:cubicBezTo><a:pt x="40" y="0"/><a:pt x="80" y="0"/><a:pt x="100" y="50"/></a:cubicBezTo><a:quadBezTo><a:pt x="140" y="100"/><a:pt x="200" y="20"/></a:quadBezTo><a:lnTo><a:pt x="200" y="100"/></a:lnTo><a:close/></a:path></a:pathLst></a:custGeom>`;
  const master = {
    theme: themeXml({ name: 'Shapes', major: 'Calibri Light', minor: 'Calibri' }),
    txStyles: txStyles({ titleSize: 3200, titleBold: true, titleColor: scheme('tx2') }),
    shapes: [sp({ name: 'Top bar', box: [0, 0, W, 8 * e], fill: scheme('accent1') }), pic({ name: 'Logo', rid: 'rIdImg2', box: [1150 * e, 676 * e, 100 * e, 30 * e] }), ...masterPhs(W, H)],
    layouts: [
      { name: 'Title Only', type: 'titleOnly', shapes: [phShape('Title', 'title', undefined, { box: [40 * e, 20 * e, 1200 * e, 70 * e], text: [para('Click to edit Master title style')] }), ...footers(W, H)] },
      { name: 'Blank', type: 'blank', shapes: [] },
    ],
  };
  const conn = (name, box, o = {}) => sp({ name, cxn: true, prst: o.prst ?? 'straightConnector1', box, flipH: o.flipH, flipV: o.flipV, line: ln(o.w ?? 19050, solid(scheme(o.c ?? 'tx2')), `${o.dash ? `<a:prstDash val="${o.dash}"/>` : ''}${o.head ? `<a:headEnd type="${o.head}"/>` : ''}${o.tail ? `<a:tailEnd type="${o.tail}"/>` : ''}`) });
  const tstyle = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:tblStyleLst ${NS} def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"><a:tblStyle styleId="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}" styleName="Medium Style 2 - Accent 1"><a:wholeTbl><a:tcTxStyle><a:fontRef idx="minor"><a:prstClr val="black"/></a:fontRef><a:schemeClr val="dk1"/></a:tcTxStyle><a:tcStyle><a:tcBdr><a:left><a:ln w="12700"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:ln></a:left><a:right><a:ln w="12700"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:ln></a:right><a:top><a:ln w="12700"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:ln></a:top><a:bottom><a:ln w="12700"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:ln></a:bottom><a:insideH><a:ln w="12700"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:ln></a:insideH><a:insideV><a:ln w="12700"><a:solidFill><a:schemeClr val="lt1"/></a:solidFill></a:ln></a:insideV></a:tcBdr><a:fill><a:solidFill><a:schemeClr val="accent1"><a:tint val="20000"/></a:schemeClr></a:solidFill></a:fill></a:tcStyle></a:wholeTbl><a:band1H><a:tcStyle><a:tcBdr/><a:fill><a:solidFill><a:schemeClr val="accent1"><a:tint val="40000"/></a:schemeClr></a:solidFill></a:fill></a:tcStyle></a:band1H><a:firstRow><a:tcTxStyle b="on"><a:fontRef idx="minor"><a:prstClr val="black"/></a:fontRef><a:schemeClr val="lt1"/></a:tcTxStyle><a:tcStyle><a:tcBdr/><a:fill><a:solidFill><a:schemeClr val="accent1"/></a:solidFill></a:fill></a:tcStyle></a:firstRow></a:tblStyle></a:tblStyleLst>`;
  const slides = [
    { layout: [0, 0], shapes: [phShape('Title', 'title', undefined, { text: [para('Twenty-four preset shapes')] }), ...cells] },
    { layout: [0, 0], shapes: [
      phShape('Title', 'title', undefined, { text: [para('Connectors, custom geometry and groups')] }),
      conn('Arrow', [60 * e, 140 * e, 300 * e, 0], { tail: 'triangle' }),
      conn('Both ends', [60 * e, 190 * e, 300 * e, 0], { head: 'oval', tail: 'stealth', c: 'accent2' }),
      conn('Dashed', [60 * e, 240 * e, 300 * e, 80 * e], { dash: 'dash', tail: 'arrow', w: 28575 }),
      conn('Elbow', [60 * e, 360 * e, 300 * e, 120 * e], { prst: 'bentConnector3', tail: 'triangle', c: 'accent3' }),
      conn('Dotted up', [60 * e, 520 * e, 300 * e, 100 * e], { flipV: true, dash: 'sysDot', w: 25400 }),
      sp({ name: 'Wave', cust, box: [420 * e, 130 * e, 360 * e, 180 * e], fill: '<a:gradFill><a:gsLst><a:gs pos="0">' + scheme('accent1') + '</a:gs><a:gs pos="100000">' + scheme('accent3') + '</a:gs></a:gsLst><a:lin ang="0" scaled="0"/></a:gradFill>' }),
      grp({ name: 'Scaled group', box: [840 * e, 120 * e, 380 * e, 200 * e], ch: [0, 0, 1900, 1000], rot: 8 }, [
        sp({ name: 'G rect', prst: 'roundRect', box: [0, 0, 900, 1000], fill: scheme('accent4'), line: ln(25400, solid(scheme('tx2'))) }),
        sp({ name: 'G ellipse', prst: 'ellipse', box: [1000, 100, 900, 800], fill: scheme('accent5'), text: [para('in a group', { algn: 'ctr' })], bodyPr: ' anchor="ctr"' }),
      ]),
      grp({ name: 'Flipped group', box: [420 * e, 380 * e, 360 * e, 220 * e], ch: [0, 0, 360, 220], flipH: true }, [
        sp({ name: 'Flip arrow', prst: 'rightArrow', box: [0, 40, 260, 140], fill: scheme('accent6') }),
        sp({ name: 'Flip tri', prst: 'triangle', box: [260, 0, 100, 220], fill: scheme('accent2'), rot: 90 }),
      ]),
      sp({ name: 'Shadowed', prst: 'roundRect', box: [860 * e, 420 * e, 320 * e, 150 * e], fill: scheme('bg1'), line: ln(9525, solid(scheme('accent1'))), effects: '<a:effectLst><a:outerShdw blurRad="76200" dist="38100" dir="2700000" algn="tl" rotWithShape="0"><a:prstClr val="black"><a:alpha val="40000"/></a:prstClr></a:outerShdw></a:effectLst>', text: [para('A card with a shadow', { algn: 'ctr' })], bodyPr: ' anchor="ctr"' }),
    ] },
    { layout: [0, 0], shapes: [
      phShape('Title', 'title', undefined, { text: [para('A styled table and cropped pictures')] }),
      table({ box: [40 * e, 120 * e, 640 * e, 300 * e], styleId: '{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}', cols: [200 * e, 220 * e, 220 * e], rows: [
        { h: 60 * e, cells: ['Region', 'Q1', 'Q2'] },
        { h: 60 * e, cells: ['North', '12.4', '13.1'] },
        { h: 60 * e, cells: ['South', '9.8', { t: '11.2', fill: 'FDE2C8' }] },
        { h: 60 * e, cells: [{ t: 'Total across all regions', span: 2 }, { t: '', hMerge: true }, '24.3'] },
        { h: 60 * e, cells: ['West', { t: 'n/a', anchor: 'ctr' }, '0.0'] },
      ] }),
      pic({ name: 'Cropped photo', rid: 'rIdImg1', box: [720 * e, 120 * e, 520 * e, 260 * e], crop: [10000, 5000, 20000, 15000] }),
      pic({ name: 'Faded photo', rid: 'rIdImg1', box: [720 * e, 400 * e, 250 * e, 160 * e], blip: '<a:alphaModFix amt="45000"/>' }),
      pic({ name: 'Oval photo', rid: 'rIdImg1', box: [990 * e, 400 * e, 250 * e, 160 * e], prst: 'ellipse', line: ln(38100, solid(scheme('accent2'))) }),
      pic({ name: 'Grey photo', rid: 'rIdImg1', box: [720 * e, 580 * e, 160 * e, 90 * e], blip: '<a:grayscl/>' }),
      pic({ name: 'Mirrored photo', rid: 'rIdImg1', box: [900 * e, 580 * e, 160 * e, 90 * e], flipH: true }),
    ] },
  ];
  return buildPptx({ cx: W, cy: H, masters: [master], slides, media: { 'image1.png': PHOTO, 'image2.png': LOGO }, tableStyles: tstyle });
}

/** Two masters (light, dark), a picture background, showMasterSp="0", a colour-map override and a gradient layout background. */
export function masters() {
  const W = 12192000; const H = 6858000; const e = E16;
  const light = {
    theme: themeXml({ name: 'Light', major: 'Segoe UI Semibold', minor: 'Segoe UI', colors: { accent1: '005A9E' } }),
    txStyles: txStyles({ titleColor: scheme('accent1'), titleSize: 3600 }),
    shapes: [sp({ name: 'Side band', box: [0, 0, 24 * e, H], fill: scheme('accent1') }), pic({ name: 'Logo', rid: 'rIdImg2', box: [1150 * e, 20 * e, 100 * e, 30 * e] }), ...masterPhs(W, H)],
    layouts: [
      { name: 'Cover photo', type: 'title', showMasterSp: false, bg: '<p:bgPr><a:blipFill dpi="0" rotWithShape="1"><a:blip r:embed="rIdImg1"/><a:srcRect/><a:stretch><a:fillRect/></a:stretch></a:blipFill><a:effectLst/></p:bgPr>', shapes: [
        sp({ name: 'Scrim', box: [0, H * 0.55, W, H * 0.45], fill: '<a:solidFill><a:srgbClr val="000000"><a:alpha val="55000"/></a:srgbClr></a:solidFill>' }),
        phShape('Title', 'ctrTitle', undefined, { box: [60 * e, 430 * e, 1000 * e, 110 * e], lstStyle: '<a:lvl1pPr><a:defRPr sz="4800"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:defRPr></a:lvl1pPr>', text: [para('Click to edit Master title style')] }),
        phShape('Subtitle', 'subTitle', '1', { box: [60 * e, 560 * e, 1000 * e, 60 * e], lstStyle: '<a:lvl1pPr marL="0" indent="0"><a:buNone/><a:defRPr sz="2000"><a:solidFill><a:srgbClr val="FFFFFF"><a:alpha val="85000"/></a:srgbClr></a:solidFill></a:defRPr></a:lvl1pPr>', text: [para('Click to edit Master subtitle style')] }),
      ] },
      { name: 'Two Content', type: 'twoObj', shapes: [phShape('Title', 'title'), phShape('Left', undefined, '1', { box: [60 * e, 180 * e, 560 * e, 440 * e] }), phShape('Right', undefined, '2', { box: [660 * e, 180 * e, 560 * e, 440 * e] }), ...footers(W, H)] },
      { name: 'Picture with Caption', type: 'picTx', shapes: [phShape('Title', 'title', undefined, { box: [60 * e, 60 * e, 460 * e, 120 * e] }), sp({ name: 'Picture', ph: { type: 'pic', idx: '1' }, box: [560 * e, 60 * e, 660 * e, 560 * e], geoOnPh: true, text: [] }), phShape('Caption', 'body', '2', { box: [60 * e, 200 * e, 460 * e, 400 * e], lstStyle: '<a:lvl1pPr marL="0" indent="0"><a:buNone/><a:defRPr sz="1600"/></a:lvl1pPr>' })] },
    ],
  };
  const dark = {
    theme: themeXml({ name: 'Dark', major: 'Montserrat', minor: 'Open Sans', colors: { dk1: '0B1320', lt1: 'F5F7FA', dk2: '101826', lt2: 'C9D3E0', accent1: '00B3A4' } }),
    clrMap: '<p:clrMap bg1="dk1" tx1="lt1" bg2="dk2" tx2="lt2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>',
    txStyles: txStyles({ titleColor: scheme('accent1'), titleBold: true, titleCaps: true, titleSize: 3200 }),
    shapes: [sp({ name: 'Glow', prst: 'ellipse', box: [W * 0.7, -H * 0.3, W * 0.6, H * 0.8], fill: '<a:gradFill><a:gsLst><a:gs pos="0">' + scheme('accent1', '<a:alpha val="45000"/>') + '</a:gs><a:gs pos="100000">' + scheme('accent1', '<a:alpha val="0"/>') + '</a:gs></a:gsLst><a:path path="circle"><a:fillToRect l="50000" t="50000" r="50000" b="50000"/></a:path></a:gradFill>' }), ...masterPhs(W, H)],
    layouts: [
      { name: 'Dark Title and Content', type: 'obj', shapes: [phShape('Title', 'title'), phShape('Content', undefined, '1'), ...footers(W, H)] },
      { name: 'Dark Statement', shapes: [phShape('Statement', 'body', '1', { box: [100 * e, 220 * e, 1080 * e, 260 * e], bodyPr: ' anchor="ctr"', lstStyle: '<a:lvl1pPr marL="0" indent="0" algn="ctr"><a:buNone/><a:defRPr sz="4000" b="1"/></a:lvl1pPr>', text: [para('Click to add a statement')] })] },
      { name: 'Inverted map', clrMapOvr: '<a:overrideClrMapping bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>', bg: '<p:bgPr><a:gradFill><a:gsLst><a:gs pos="0">' + scheme('bg1') + '</a:gs><a:gs pos="100000">' + scheme('accent1', '<a:lumMod val="40000"/><a:lumOff val="60000"/>') + '</a:gs></a:gsLst><a:lin ang="2700000" scaled="1"/></a:gradFill><a:effectLst/></p:bgPr>', shapes: [phShape('Title', 'title'), phShape('Content', undefined, '1')] },
    ],
  };
  const slides = [
    { layout: [0, 0], shapes: [phShape('Title', 'ctrTitle', undefined, { text: [para('A picture background')] }), phShape('Subtitle', 'subTitle', '1', { text: [para('The layout hides the master shapes')] })] },
    { layout: [0, 1], shapes: [phShape('Title', 'title', undefined, { text: [para('Two columns on the light master')] }), phShape('Left', undefined, '1', { text: [para('Left point'), para('Detail', { lvl: 1 })] }), phShape('Right', undefined, '2', { text: [para('Right point'), para('Detail', { lvl: 1 })] })] },
    { layout: [0, 2], shapes: [phShape('Title', 'title', undefined, { text: [para('A picture with a caption')] }), pic({ name: 'Picture', ph: { type: 'pic', idx: '1' }, rid: 'rIdImg1', box: [560 * e, 60 * e, 660 * e, 560 * e], crop: [0, 12000, 0, 12000] }), phShape('Caption', 'body', '2', { text: [para('The picture fills the placeholder, cropped to it.')] })] },
    { layout: [1, 0], shapes: [phShape('Title', 'title', undefined, { text: [para('The dark master')] }), phShape('Content', undefined, '1', { text: [para('Light text on a dark ground'), para('Colour map: bg1 = dk1', { lvl: 1 })] })] },
    { layout: [1, 1], shapes: [phShape('Statement', 'body', '1', { text: [para('One statement, centred and bold.')] })] },
    { layout: [1, 2], shapes: [phShape('Title', 'title', undefined, { text: [para('A colour-map override')] }), phShape('Content', undefined, '1', { text: [para('Dark text again on a gradient')] })] },
  ];
  return buildPptx({ cx: W, cy: H, masters: [light, dark], slides, media: { 'image1.png': PHOTO, 'image2.png': LOGO } });
}

/** A custom size (20 × 10 in) saved as a .potx: no slides, the layouts are the template. */
export function custom() {
  const W = 18288000; const H = 9144000; const e = W / 1280;
  const master = {
    theme: themeXml({ name: 'Wide', major: 'Trebuchet MS', minor: 'Tahoma', colors: { accent1: '6A0572', accent2: 'AB83A1' } }),
    txStyles: txStyles({ titleColor: scheme('accent1'), titleSize: 5400, bullets: ['▪', '▫', '▪', '▫', '▪'], buFont: '<a:buFont typeface="Arial"/>' }),
    shapes: [sp({ name: 'Arc', prst: 'arc', box: [-W * 0.1, H * 0.6, W * 0.5, H * 0.8], line: ln(76200, solid(scheme('accent2'))), av: '<a:gd name="adj1" fmla="val 10800000"/><a:gd name="adj2" fmla="val 0"/>' }), ...masterPhs(W, H)],
    layouts: [
      { name: 'Wide Title', type: 'title', shapes: [phShape('Title', 'ctrTitle', undefined, { box: [100 * e, 220 * e, 1080 * e, 160 * e], text: [para('Click to edit Master title style')] }), phShape('Sub', 'subTitle', '1', { box: [100 * e, 400 * e, 1080 * e, 80 * e], lstStyle: '<a:lvl1pPr marL="0" indent="0"><a:buNone/></a:lvl1pPr>', text: [para('Click to edit Master subtitle style')] })] },
      { name: 'Wide Content', type: 'obj', shapes: [phShape('Title', 'title'), phShape('Content', undefined, '1'), ...footers(W, H)] },
    ],
  };
  return buildPptx({ cx: W, cy: H, potx: true, masters: [master], slides: [] });
}

/** A "Canva-style" file: blank layouts; every design lives on the slides as free text boxes. */
export function designed() {
  const W = 18288000; const H = 10287000; const e = W / 1280;
  const G = '14B85A'; const D = '1B1F24'; const L = 'EEF0EC';
  const tb = (name, box, text, o = {}) => sp({
    name, txBox: true, box: box.map((v) => v * e), bodyPr: ` wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="${o.anchor ?? 't'}"`, bodyKids: '<a:spAutoFit/>',
    text: (Array.isArray(text) ? text : [text]).map((t) => para([{ t, rPr: ` sz="${o.sz ?? 2400}"${o.b ? ' b="1"' : ''}`, rChildren: `${solid(o.c ?? D)}<a:latin typeface="${o.font ?? 'Poppins'}"/>` }], { algn: o.algn ?? 'l', pChildren: `<a:lnSpc><a:spcPct val="${o.ln ?? 100000}"/></a:lnSpc><a:buNone/>` })),
  });
  const rect = (name, box, fill, o = {}) => sp({ name, prst: o.prst ?? 'rect', box: box.map((v) => v * e), fill, line: o.line, rot: o.rot });
  const stripes = (x, y) => grp({ name: 'Stripes', box: [x * e, y * e, 180 * e, 180 * e], ch: [0, 0, 1800, 1800] }, [0, 1, 2, 3, 4].map((i) => sp({ name: 'Stripe', prst: 'rect', box: [i * 360, 0, 180, 1800], fill: G })));
  const master = { theme: themeXml({ name: 'Designed', major: 'Poppins', minor: 'Poppins', colors: { dk2: D, lt2: L } }), shapes: [], layouts: [{ name: 'BLANK', type: 'blank', shapes: [] }, { name: 'TITLE_ONLY', type: 'titleOnly', shapes: [phShape('Title', 'title', undefined, { box: [40 * 9525 / 2, 20 * 9525 / 2, 600 * 9525 / 2, 60 * 9525 / 2] })] }] };
  const slides = [
    { layout: [0, 0], bg: `<p:bgPr>${solid(L)}<a:effectLst/></p:bgPr>`, shapes: [
      pic({ name: 'Photo', rid: 'rIdImg1', box: [640 * e, 0, 640 * e, 720 * e], crop: [20000, 0, 20000, 0] }),
      rect('Green block', [0, 470, 700, 250], G), stripes(1080, 520),
      tb('Kicker', [60, 80, 500, 30], 'QUARTERLY BUSINESS REVIEW', { sz: 1800, c: G, font: 'Poppins Medium' }),
      tb('Title', [60, 140, 560, 220], 'Business Meeting Agenda', { sz: 6000, font: 'Poppins Medium', ln: 90000 }),
      tb('Date', [60, 540, 400, 40], 'March 2026', { sz: 2400, c: 'FFFFFF' }),
    ] },
    { layout: [0, 0], bg: `<p:bgPr>${solid(G)}<a:effectLst/></p:bgPr>`, shapes: [
      tb('Heading', [240, 60, 800, 90], 'Meeting Agenda', { sz: 5400, c: 'FFFFFF', algn: 'ctr', font: 'Poppins Medium' }),
      ...[0, 1, 2, 3].flatMap((i) => [
        rect(`Card ${i + 1}`, [40 + i * 304, 180, 280, 470], 'none', { prst: 'roundRect', line: ln(57150, solid('FFFFFF')) }),
        tb(`Card label ${i + 1}`, [60 + i * 304, 210, 240, 70], ['PROJECT OVERVIEW', 'PROJECT TIMELINE', 'STATUS REPORT', 'UPCOMING REPORT'][i], { sz: 1800, c: 'FFFFFF', algn: 'ctr', font: 'Poppins Medium' }),
        tb(`Card number ${i + 1}`, [60 + i * 304, 300, 240, 200], `0${i + 1}`, { sz: 13000, c: 'FFFFFF', algn: 'ctr', ln: 120000 }),
        tb(`Card text ${i + 1}`, [60 + i * 304, 560, 240, 50], 'Write an agenda here.', { sz: 1400, c: 'FFFFFF', algn: 'ctr' }),
      ]),
    ] },
    { layout: [0, 0], bg: `<p:bgPr>${solid(L)}<a:effectLst/></p:bgPr>`, shapes: [
      rect('Green panel', [0, 0, 640, 720], G), pic({ name: 'Photo', rid: 'rIdImg1', box: [640 * e, 0, 640 * e, 720 * e], blip: '<a:grayscl/>' }),
      rect('Label band', [0, 120, 640, 80], 'FFFFFF'), tb('Section label', [40, 132, 560, 60], 'PROJECT SCHEDULE', { sz: 3600, c: G, font: 'Poppins Medium' }),
      tb('Section number', [60, 240, 520, 300], '01', { sz: 20000, c: 'FFFFFF', algn: 'ctr' }),
      tb('Section text', [60, 560, 520, 40], 'Elaborate on what you want to discuss.', { sz: 1800, c: 'FFFFFF', algn: 'ctr' }),
    ] },
    { layout: [0, 0], bg: `<p:bgPr>${solid(L)}<a:effectLst/></p:bgPr>`, shapes: [
      stripes(0, 0), stripes(1100, 540),
      tb('Heading', [200, 60, 880, 80], 'Project Achievements', { sz: 4800, c: G, algn: 'ctr', font: 'Poppins Medium' }),
      tb('Body', [200, 190, 880, 380], ['Shipped the new onboarding flow to every region', 'Cut support tickets by a third in one quarter', 'Hired four engineers and a designer'], { sz: 2400 }),
    ] },
    { layout: [0, 0], shapes: [
      pic({ name: 'Backdrop', rid: 'rIdImg1', box: [0, 0, W, H], blip: '<a:alphaModFix amt="35000"/>' }),
      tb('Quote', [160, 200, 960, 260], 'Write an original statement or inspiring quote', { sz: 8000, c: 'FFFFFF', algn: 'ctr', font: 'Poppins Medium' }),
      tb('Credit', [340, 520, 600, 40], '— Include a credit, citation, or supporting message', { sz: 2000, c: 'FFFFFF', algn: 'ctr' }),
    ], bg: `<p:bgPr>${solid(G)}<a:effectLst/></p:bgPr>` },
    { layout: [0, 0], bg: `<p:bgPr>${solid(G)}<a:effectLst/></p:bgPr>`, shapes: [
      stripes(0, 0), stripes(1100, 540),
      tb('Closing', [140, 260, 1000, 140], 'THANK YOU', { sz: 10000, c: 'FFFFFF', algn: 'ctr', font: 'Poppins Medium' }),
      tb('Closing note', [240, 420, 800, 40], 'Write a closing statement or call-to-action here.', { sz: 2000, c: 'FFFFFF', algn: 'ctr' }),
    ] },
  ];
  return buildPptx({ cx: W, cy: H, masters: [master], slides, media: { 'image1.png': PHOTO } });
}

export const SYNTH = { classic43, shapes, masters, custom, designed };

if (import.meta.url === `file://${process.argv[1]}`) {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const out = process.argv[2] ?? '.';
  mkdirSync(out, { recursive: true });
  for (const [name, fn] of Object.entries(SYNTH)) {
    const bytes = fn();
    const file = `${out}/${name}.${name === 'custom' ? 'potx' : 'pptx'}`;
    writeFileSync(file, bytes);
    console.log(`${file} ${bytes.length} bytes`);
  }
}
