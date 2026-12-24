// PowerPoint → Plota reproduction (src/present/pptx), template mode and the brand kit.
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { crc32 } from '../src/io/zip.ts';
import { convertPptx } from '../src/present/pptx/convert.ts';
import { templateOf, chooseLayout, classifyLayout } from '../src/present/pptx/template.ts';
import { resolveColor } from '../src/present/pptx/color.ts';
import { parse } from '../src/present/pptx/xml.ts';
import { customGeometry } from '../src/present/pptx/geom.ts';
import { buildDeck } from '../src/present/deck.ts';
import { brandFromTheme, patchBrand, readBrand, themeWithBrand, checkBrand, brandChartPalette } from '../src/present/brand.ts';
import { THEMES } from '../src/present/themes.ts';
import { listBrandKits, saveBrandKit, deleteBrandKit, saveUserTemplate, loadUserTemplate } from '../src/present/userThemes.ts';
import { memoryDocStore } from '../src/io/docStore.ts';
import { jsonToDiagramFile } from '../src/io/serialize.ts';
import { docToSvg } from '../src/io/exportSvg.ts';
import { runCli } from '../src/cli/index.ts';

const tmp = mkdtempSync(join(tmpdir(), 'plota-pptxconv-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

function makeZip(files) {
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

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const rels = (list) => `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`).join('')}</Relationships>`;
const TREE = (body) => `<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${body}</p:spTree>`;
const xfrm = (x, y, cx, cy) => `<a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>`;
const ph = (name, type, idx, geo = '', body = '') => `<p:sp><p:nvSpPr><p:cNvPr id="9" name="${name}"/><p:cNvSpPr/><p:nvPr><p:ph${type ? ` type="${type}"` : ''}${idx ? ` idx="${idx}"` : ''}/></p:nvPr></p:nvSpPr><p:spPr>${geo}</p:spPr>${body ? `<p:txBody><a:bodyPr/><a:lstStyle/>${body}</p:txBody>` : ''}</p:sp>`;
const para = (t, lvl) => `<a:p>${lvl ? `<a:pPr lvl="${lvl}"/>` : ''}<a:r><a:rPr lang="en-US"/><a:t>${t}</a:t></a:r></a:p>`;
const EMU = 12192000 / 1280; // per px

const THEME = `<?xml version="1.0"?><a:theme ${NS} name="Acme"><a:themeElements>
<a:clrScheme name="Acme"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1>
<a:dk2><a:srgbClr val="1B2A4A"/></a:dk2><a:lt2><a:srgbClr val="EEF1F5"/></a:lt2>
<a:accent1><a:srgbClr val="E4002B"/></a:accent1><a:accent2><a:srgbClr val="0072CE"/></a:accent2><a:accent3><a:srgbClr val="00A651"/></a:accent3>
<a:accent4><a:srgbClr val="FFB81C"/></a:accent4><a:accent5><a:srgbClr val="7F3F98"/></a:accent5><a:accent6><a:srgbClr val="00A3AD"/></a:accent6>
<a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme>
<a:fontScheme name="Acme"><a:majorFont><a:latin typeface="Montserrat"/></a:majorFont><a:minorFont><a:latin typeface="Source Sans Pro"/></a:minorFont></a:fontScheme>
<a:fmtScheme name="Acme"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"><a:tint val="50000"/></a:schemeClr></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
<a:lnStyleLst><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="25400"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="38100"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
<a:effectStyleLst/><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>
</a:themeElements></a:theme>`;

// master: title/body placeholders with styles, a logo, a red bar
const MASTER = `<?xml version="1.0"?><p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg>${TREE(`
${ph('Title', 'title', '', xfrm(40 * EMU, 30 * EMU, 1200 * EMU, 80 * EMU))}
${ph('Body', 'body', '1', xfrm(40 * EMU, 140 * EMU, 1200 * EMU, 480 * EMU))}
<p:sp><p:nvSpPr><p:cNvPr id="4" name="Bar"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(0, 0, 1280 * EMU, 8 * EMU)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:schemeClr val="accent1"><a:lumMod val="75000"/></a:schemeClr></a:solidFill></p:spPr></p:sp>
<p:pic><p:nvPicPr><p:cNvPr id="7" name="Logo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId9"/></p:blipFill><p:spPr>${xfrm(1100 * EMU, 670 * EMU, 120 * EMU, 30 * EMU)}</p:spPr></p:pic>
<p:sp><p:nvSpPr><p:cNvPr id="8" name="Disclaimer"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${xfrm(40 * EMU, 690 * EMU, 900 * EMU, 16 * EMU)}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US" sz="700"/><a:t>Confidential: this document belongs to Acme.</a:t></a:r></a:p></p:txBody></p:sp>`)}
</p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>
<p:sldLayoutIdLst><p:sldLayoutId id="1" r:id="rId1"/><p:sldLayoutId id="2" r:id="rId2"/><p:sldLayoutId id="3" r:id="rId3"/></p:sldLayoutIdLst>
<p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="3200" b="1"><a:solidFill><a:schemeClr val="tx2"/></a:solidFill><a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle>
<p:bodyStyle><a:lvl1pPr marL="228600" indent="-228600"><a:buFont typeface="Arial"/><a:buChar char="•"/><a:defRPr sz="2000"><a:solidFill><a:schemeClr val="accent2"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr>
<a:lvl2pPr marL="457200" indent="-228600"><a:buChar char="–"/><a:defRPr sz="1600"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl2pPr></p:bodyStyle><p:otherStyle/></p:txStyles></p:sldMaster>`;

const LAYOUT_TITLE = `<?xml version="1.0"?><p:sldLayout ${NS} type="title" showMasterSp="0"><p:cSld name="Title Slide"><p:bg><p:bgPr><a:solidFill><a:schemeClr val="tx2"/></a:solidFill></p:bgPr></p:bg>${TREE(`
${ph('Title', 'ctrTitle', '', xfrm(100 * EMU, 250 * EMU, 1000 * EMU, 120 * EMU), para('Presentation title'))}
${ph('Sub', 'subTitle', '1', xfrm(100 * EMU, 390 * EMU, 1000 * EMU, 60 * EMU), para('Subtitle here'))}
<p:pic><p:nvPicPr><p:cNvPr id="5" name="Photo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId9"/><a:srcRect l="10000" t="0" r="10000" b="20000"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${xfrm(800 * EMU, 0, 480 * EMU, 200 * EMU)}</p:spPr></p:pic>`)}</p:cSld></p:sldLayout>`;

// a freeform inside a scaled group (child space 0..1000 → 200 × 100 px at 100, 500)
const LAYOUT_CONTENT = `<?xml version="1.0"?><p:sldLayout ${NS} type="obj"><p:cSld name="Title and Content">${TREE(`
${ph('Title', 'title', '')}${ph('Content', '', '1', '', para('First level') + para('Second level', 1))}
<p:grpSp><p:nvGrpSpPr><p:cNvPr id="20" name="Wave"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="${100 * EMU}" y="${500 * EMU}"/><a:ext cx="${200 * EMU}" cy="${100 * EMU}"/><a:chOff x="0" y="0"/><a:chExt cx="1000" cy="500"/></a:xfrm></p:grpSpPr>
<p:sp><p:nvSpPr><p:cNvPr id="21" name="F1"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="1000" cy="500"/></a:xfrm>
<a:custGeom><a:avLst/><a:gdLst/><a:pathLst><a:path w="100" h="50"><a:moveTo><a:pt x="0" y="50"/></a:moveTo><a:cubicBezTo><a:pt x="30" y="0"/><a:pt x="70" y="0"/><a:pt x="100" y="50"/></a:cubicBezTo><a:arcTo wR="10" hR="10" stAng="0" swAng="5400000"/><a:close/></a:path></a:pathLst></a:custGeom><a:solidFill><a:srgbClr val="112233"/></a:solidFill></p:spPr></p:sp>
<p:sp><p:nvSpPr><p:cNvPr id="22" name="F2"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="500" y="0"/><a:ext cx="500" cy="250"/></a:xfrm><a:prstGeom prst="triangle"><a:avLst/></a:prstGeom></p:spPr><p:style><a:lnRef idx="0"><a:schemeClr val="accent1"/></a:lnRef><a:fillRef idx="2"><a:schemeClr val="accent2"/></a:fillRef><a:effectRef idx="0"><a:schemeClr val="accent1"/></a:effectRef><a:fontRef idx="minor"><a:schemeClr val="lt1"/></a:fontRef></p:style></p:sp>
</p:grpSp>`)}</p:cSld></p:sldLayout>`;

const LAYOUT_END = `<?xml version="1.0"?><p:sldLayout ${NS}><p:cSld name="End">${TREE('')}</p:cSld></p:sldLayout>`;

const TABLE = `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="30" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="${100 * EMU}" y="${200 * EMU}"/><a:ext cx="${400 * EMU}" cy="${80 * EMU}"/></p:xfrm>
<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid><a:gridCol w="${200 * EMU}"/><a:gridCol w="${200 * EMU}"/></a:tblGrid>
<a:tr h="${40 * EMU}"><a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${para('Head A')}</a:txBody><a:tcPr><a:solidFill><a:srgbClr val="1B2A4A"/></a:solidFill></a:tcPr></a:tc><a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${para('Head B')}</a:txBody><a:tcPr><a:lnB w="12700"><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></a:lnB></a:tcPr></a:tc></a:tr>
<a:tr h="${40 * EMU}"><a:tc gridSpan="2"><a:txBody><a:bodyPr/><a:lstStyle/>${para('Spanning cell')}</a:txBody><a:tcPr/></a:tc><a:tc hMerge="1"><a:txBody><a:bodyPr/><a:lstStyle/><a:p/></a:txBody><a:tcPr/></a:tc></a:tr>
</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;

const SLIDE1 = `<?xml version="1.0"?><p:sld ${NS}><p:cSld>${TREE(ph('T', 'ctrTitle', '', '', para('Kick-off')))}</p:cSld></p:sld>`;
const SLIDE2 = `<?xml version="1.0"?><p:sld ${NS}><p:cSld>${TREE(`${ph('T', 'title', '', '', para('Agenda for today'))}${ph('B', 'body', '1', '', para('Point one') + para('Detail', 1))}${TABLE}`)}</p:cSld></p:sld>`;

function pptx() {
  return makeZip({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'ppt/presentation.xml': `<?xml version="1.0"?><p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst><p:sldId id="256" r:id="rId3"/><p:sldId id="257" r:id="rId4"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': rels([['rId1', 'slideMaster', 'slideMasters/slideMaster1.xml'], ['rId2', 'theme', 'theme/theme1.xml'], ['rId3', 'slide', 'slides/slide1.xml'], ['rId4', 'slide', 'slides/slide2.xml']]),
    'ppt/theme/theme1.xml': THEME,
    'ppt/slideMasters/slideMaster1.xml': MASTER,
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml'], ['rId2', 'slideLayout', '../slideLayouts/slideLayout2.xml'], ['rId3', 'slideLayout', '../slideLayouts/slideLayout3.xml'], ['rId8', 'theme', '../theme/theme1.xml'], ['rId9', 'image', '../media/image1.png']]),
    'ppt/slideLayouts/slideLayout1.xml': LAYOUT_TITLE,
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml'], ['rId9', 'image', '../media/image1.png']]),
    'ppt/slideLayouts/slideLayout2.xml': LAYOUT_CONTENT,
    'ppt/slideLayouts/_rels/slideLayout2.xml.rels': rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]),
    'ppt/slideLayouts/slideLayout3.xml': LAYOUT_END,
    'ppt/slideLayouts/_rels/slideLayout3.xml.rels': rels([['rId1', 'slideMaster', '../slideMasters/slideMaster1.xml']]),
    'ppt/slides/slide1.xml': SLIDE1,
    'ppt/slides/_rels/slide1.xml.rels': rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml']]),
    'ppt/slides/slide2.xml': SLIDE2,
    'ppt/slides/_rels/slide2.xml.rels': rels([['rId1', 'slideLayout', '../slideLayouts/slideLayout2.xml']]),
    'ppt/media/image1.png': PNG,
  });
}

let conv;
const page = (id) => conv.file.pages.find((p) => p.id === id).doc;
const nodes = (id) => Object.values(page(id).nodes);
const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;

test('a template converts to one page per layout and per sample slide, 1400 × 840', async () => {
  conv = await convertPptx(pptx(), { fileName: 'Acme brand.pptx', now: 1 });
  assert.deepEqual(conv.file.pages.map((p) => p.id), ['L01', 'L02', 'L03', 'S01', 'S02']);
  assert.match(conv.file.pages[0].name, /Title Slide/);
  for (const p of conv.file.pages) { assert.equal(p.doc.width, 1400); assert.equal(p.doc.height, 840); }
  const t = conv.template;
  assert.equal(t.format, 'plota-slide-template');
  assert.deepEqual(t.layouts.map((l) => l.kind), ['cover', 'content', 'closing']);
  assert.ok(templateOf(conv.file), 'the template rides in file.meta');
  // the document survives the editor's own loader
  const loaded = jsonToDiagramFile(JSON.stringify(conv.file));
  assert.ok(loaded.ok && loaded.file.pages.length === 5 && templateOf(loaded.file));
  assert.ok(docToSvg(page('L02')).includes('<svg'));
});

test('scheme colours with modifiers and the style matrix resolve', () => {
  const cc = { scheme: { accent1: '#E4002B', dk2: '#1B2A4A', lt1: '#FFFFFF' }, map: { tx2: 'dk2', bg1: 'lt1' } };
  const c = (xml) => resolveColor(parse(xml).c[0], cc);
  assert.equal(c('<a:schemeClr val="accent1"><a:lumMod val="75000"/></a:schemeClr>').c, '#AB0020');
  assert.equal(c('<a:schemeClr val="tx2"/>').c, '#1B2A4A');
  assert.equal(c('<a:schemeClr val="bg1"><a:lumMod val="85000"/></a:schemeClr>').c, '#D9D9D9');
  // tint and shade mix in linear light (scRGB), as PowerPoint and LibreOffice do
  assert.equal(c('<a:srgbClr val="000000"><a:tint val="50000"/></a:srgbClr>').c, '#BCBCBC');
  assert.equal(c('<a:srgbClr val="FFFFFF"><a:shade val="50000"/></a:srgbClr>').c, '#BCBCBC');
  assert.equal(c('<a:srgbClr val="112233"><a:alpha val="40000"/></a:srgbClr>').a, 0.4);
  assert.equal(c('<a:prstClr val="white"/>').c, '#FFFFFF');
  // the master bar: accent1 at lumMod 75 %
  const bar = nodes('L02').find((n) => n.meta?.pptx === 'Bar');
  assert.equal(bar.style.fill, '#AB0020');
  assert.ok(near(bar.x, 60) && near(bar.w, 1280) && near(bar.h, 8));
});

test('custom geometry and group transforms become an exact vector picture', () => {
  const g = customGeometry(parse(`<a:custGeom><a:pathLst><a:path w="100" h="50"><a:moveTo><a:pt x="0" y="50"/></a:moveTo><a:lnTo><a:pt x="100" y="0"/></a:lnTo><a:arcTo wR="10" hR="10" stAng="0" swAng="10800000"/><a:close/></a:path></a:pathLst></a:custGeom>`).c[0], 200, 100);
  const cmds = g.paths[0].cmds;
  assert.deepEqual(cmds[0], { k: 'M', p: [0, 100] });
  assert.deepEqual(cmds[1], { k: 'L', p: [200, 0] });
  const last = cmds.filter((c) => c.k === 'C').pop();
  assert.ok(near(last.p[4], 160, 0.01) && near(last.p[5], 0, 0.01), 'a half arc of radius 20 ends 40 px to the left');
  // the group: two text-free vectors → one picture at the group's box
  // (the quarter arc dips 10 path units, 20 px, below the box)
  const wave = nodes('L02').find((n) => n.meta?.pptx === 'Wave');
  assert.equal(wave.kind, 'image');
  assert.ok(near(wave.x, 160, 1.5) && near(wave.y, 560, 1.5) && near(wave.w, 200, 3) && near(wave.h, 120, 3), JSON.stringify([wave.x, wave.y, wave.w, wave.h]));
  const svg = decodeURIComponent(page('L02').meta.assets[wave.image.assetId].src.split(',')[1]);
  assert.match(svg, /fill="#112233"/, 'the freeform keeps its fill');
  assert.match(svg, /fill="#BCC9E8"/, 'the triangle takes fillRef 2 of the style matrix (accent2, tint 50 %)');
});

test('placeholders inherit position and text styles from layout and master', () => {
  const title = nodes('S02').find((n) => n.text === 'Agenda for today');
  assert.ok(title, 'the slide title is drawn');
  assert.equal(title.style.color, '#1B2A4A', 'master titleStyle colour (tx2)');
  assert.equal(title.style.fontFamily, 'Montserrat', '+mj-lt');
  assert.equal(title.style.fontWeight, 700);
  assert.ok(near(title.style.fontSize, 32 * 4 / 3, 0.2), 'titleStyle 32 pt');
  assert.ok(title.x >= 100 && title.x < 115 && title.y >= 90 && title.y < 110, `master title box (${title.x}, ${title.y})`);
  const p1 = nodes('S02').find((n) => n.text === 'Point one');
  const p2 = nodes('S02').find((n) => n.text === 'Detail');
  assert.equal(p1.style.color, '#0072CE', 'level 1 body colour (accent2)');
  assert.equal(p2.style.color, '#000000', 'level 2 colour (tx1)');
  assert.ok(p2.x > p1.x + 20, 'level 2 is indented');
  assert.ok(nodes('S02').some((n) => n.text === '•') && nodes('S02').some((n) => n.text === '–'), 'bullets of both levels');
  // layout pages show the prompt; the master's logo and disclaimer appear on the content layout, not on the cover (showMasterSp=0)
  assert.ok(nodes('L02').some((n) => n.text === 'First level'));
  assert.ok(nodes('L02').some((n) => n.kind === 'image' && n.meta?.pptx === 'Logo'));
  assert.ok(!nodes('L01').some((n) => n.meta?.pptx === 'Logo'));
  const ph = conv.template.layouts[1].placeholders.find((p) => p.type === 'title');
  assert.deepEqual(ph.box.map(Math.round), [40, 30, 1200, 80]);
  assert.ok(ph.textIds.length, 'the placeholder map lists its text nodes');
});

test('pictures are cropped and clipped; the background colour comes from the layout', () => {
  const photo = nodes('L01').find((n) => n.meta?.pptx === 'Photo');
  assert.equal(photo.kind, 'image');
  const src = page('L01').meta.assets[photo.image.assetId].src;
  assert.match(src, /^data:image\/svg\+xml;base64,/, 'a cropped picture is wrapped in an SVG');
  const svg = Buffer.from(src.split(',')[1], 'base64').toString();
  assert.match(svg, /<image href="data:image\/png;base64,/);
  assert.match(svg, /x="-60"/, '10 % of the 480 px box (scaled by the kept 80 %) is cut on the left');
  const frame = nodes('L01').find((n) => n.meta?.role === 'slide-frame');
  assert.equal(frame.style.fill, '#1B2A4A');
});

test('tables keep cell fills, spans, borders and text', () => {
  const cells = nodes('S02').filter((n) => n.meta?.pptx === 'Table');
  const fill = cells.find((n) => n.style?.fill === '#1B2A4A');
  assert.ok(fill && near(fill.w, 200) && near(fill.h, 40));
  assert.ok(cells.some((n) => n.style?.fill === '#FF0000' && n.h < 3), 'the red bottom border');
  const span = cells.find((n) => n.text === 'Spanning cell');
  assert.ok(span && span.w > 300, 'a spanning cell lays its text over both columns');
});

test('template mode fills placeholders, keeps brand graphics and falls back to engine layouts', () => {
  const spec = {
    meta: { footer: 'Acme | Review' },
    slides: [
      { layout: 'cover', title: 'Growth plan 2027', subtitle: 'Board review' },
      { layout: 'bullets', title: 'Three results', points: ['Revenue up', '  Two regions live', 'Hiring on plan'] },
      { layout: 'cards', title: 'Three ideas', items: [{ title: 'A', body: 'x' }, { title: 'B', body: 'y' }] },
      { layout: 'closing', title: 'Thank you' },
    ],
  };
  const res = buildDeck(spec, { template: conv.file });
  assert.deepEqual(res.layouts.slice(0, 2), ['Title Slide', 'Title and Content']);
  assert.match(res.layouts[2], /Title and Content \(engine cards\)/);
  assert.equal(res.issues.filter((i) => i.severity === 'error').length, 0, res.issues.map((i) => i.message).join('; '));
  const cover = Object.values(res.file.pages[0].doc.nodes);
  assert.ok(cover.some((n) => n.text === 'Growth plan 2027' && n.style.fontFamily === 'Montserrat'));
  assert.ok(cover.some((n) => n.text === 'Board review'));
  assert.ok(!cover.some((n) => n.text === 'Presentation title'), 'the prompt is gone');
  assert.ok(cover.some((n) => n.meta?.pptx === 'Photo'), 'the layout picture stays');
  const bullets = Object.values(res.file.pages[1].doc.nodes);
  assert.ok(bullets.some((n) => n.text === 'Two regions live' && n.style.color === '#000000'), 'an indented point takes level 2');
  assert.ok(bullets.some((n) => n.meta?.pptx === 'Bar'), 'master graphics are kept');
  const cards = Object.values(res.file.pages[2].doc.nodes);
  assert.ok(cards.some((n) => n.text === 'Three ideas') && cards.some((n) => n.text === 'A'));
  // chooser
  const t = conv.template;
  assert.equal(chooseLayout(t, { layout: 'section', number: 1, title: 'x' }).chrome?.name, 'Title and Content');
  assert.equal(classifyLayout({ name: 'Section Header', placeholders: [] }), 'section');
});

test('the brand kit: derived from the template, patched, applied to the engine', () => {
  const b = conv.template.brand;
  assert.equal(b.format, 'plota-brand-kit');
  assert.deepEqual(b.colors.chart.slice(0, 2), ['#E4002B', '#0072CE']);
  assert.match(b.chrome.disclaimer, /Confidential/);
  assert.equal(b.logos.placement, 'footer-right');
  assert.match(b.logos.colour.src, /^data:image\/png/);
  assert.equal(b.chrome.title.color, '#1B2A4A');
  // patch semantics
  const next = patchBrand(b, { colors: { primary: '#0A3D91' }, chrome: { disclaimer: null, footer: { text: 'Acme' } } });
  assert.equal(next.colors.primary, '#0A3D91');
  assert.equal(next.colors.secondary, b.colors.secondary, 'untouched keys stay');
  assert.equal(next.chrome.disclaimer, undefined, 'null removes');
  assert.throws(() => patchBrand(b, { colors: { primary: 'blue' } }), /#hex/);
  assert.deepEqual(checkBrand(brandFromTheme(THEMES.aero)), []);
  assert.deepEqual(brandChartPalette(next), next.colors.chart);
  // the engine reads it: generic layouts get the footer, disclaimer, table header and title tokens
  const kit = readBrand({ chrome: { footer: { text: 'Kit footer' }, disclaimer: 'Internal use only', slideNumbers: false, title: { size: 26, weight: 700, x: 64, y: 62, align: 'left', caps: false } }, elements: { table: { headerFill: '#123456', banding: false, size: 11.5 } } });
  const deck = buildDeck({ slides: [{ layout: 'table', title: 'Numbers that matter', header: ['A', 'B'], rows: [['1', '2']] }] }, { brand: kit });
  const ns = Object.values(deck.file.pages[0].doc.nodes);
  assert.ok(ns.some((n) => /KIT FOOTER|Kit footer/.test(n.text ?? '')), 'footer text from the kit');
  assert.ok(ns.some((n) => n.text === 'Internal use only'), 'disclaimer line');
  assert.ok(ns.some((n) => n.style?.fill === '#123456'), 'table header fill');
  assert.ok(!ns.some((n) => n.text === '01'), 'slide numbers off');
  assert.ok(ns.some((n) => n.text === 'Numbers that matter' && n.style.fontSize === 26), 'title size');
  assert.ok(deck.file.meta.brand, 'the kit rides with the deck');
  // per-layout override and spec-level patch
  const per = buildDeck({ brand: { layouts: { cover: { colors: { dark: { bg: '#00205B' } } } } }, slides: [{ layout: 'cover', title: 'Hello' }] });
  assert.equal(Object.values(per.file.pages[0].doc.nodes).find((n) => n.meta?.role === 'slide-frame').style.fill, '#00205B');
  assert.equal(themeWithBrand(THEMES.aero, next).primary, '#0A3D91');
});

test('templates and brand kits are stored (IndexedDB)', async () => {
  const store = memoryDocStore();
  await saveUserTemplate(conv.file, { store, storage: null });
  assert.equal((await loadUserTemplate(conv.file.id, { store, storage: null })).pages.length, 5);
  await saveBrandKit(conv.template.brand, { store, storage: null });
  assert.equal((await listBrandKits({ store, storage: null }))[0].id, conv.template.brand.id);
  await deleteBrandKit(conv.template.brand.id, { store, storage: null });
  assert.equal((await listBrandKits({ store, storage: null })).length, 0);
});

test('plota template import writes template.diagram.json, theme.json and brand.json; plota deck --template uses it', async () => {
  const file = join(tmp, 'Acme.pptx');
  writeFileSync(file, pptx());
  const out = join(tmp, 'acme');
  const r = await runCli(['template', 'import', file, '--out', out, '--skill']);
  assert.equal(r.code, 0, r.stderr);
  for (const f of ['template.diagram.json', 'theme.json', 'brand.json', 'SKILL.md']) assert.ok(existsSync(join(out, f)), f);
  assert.match(readFileSync(join(out, 'SKILL.md'), 'utf8'), /--template/);
  const spec = join(tmp, 'talk.json');
  writeFileSync(spec, JSON.stringify({ slides: [{ layout: 'cover', title: 'Hello' }, { layout: 'bullets', title: 'Points', points: ['a', 'b'] }] }));
  const deckOut = join(tmp, 'talk.diagram.json');
  const d = await runCli(['deck', spec, '--template', join(out, 'template.diagram.json'), '--brand', join(out, 'brand.json'), '-o', deckOut]);
  assert.equal(d.code, 0, d.stdout + d.stderr);
  const built = JSON.parse(readFileSync(deckOut, 'utf8'));
  assert.equal(built.pages.length, 2);
  assert.ok(Object.values(built.pages[0].doc.nodes).some((n) => n.text === 'Hello'));
  const bad = await runCli(['deck', spec, '--template', spec]);
  assert.equal(bad.code, 1);
});

test('charts on a template: the chart and dashboard layouts fit the content area, take the brand palette and lint clean', async () => {
  const { loadCharts } = await import('../src/chart/render.ts');
  const { PAGE_BORDER: M } = await import('../src/present/workarounds.ts');
  const res = buildDeck({
    slides: [
      { layout: 'chart', title: 'APAC grew fastest', chart: { type: 'bar', unit: '$', data: { categories: ['EMEA', 'APAC', 'AMER'], series: [{ name: '2025', values: [42, 31, 50] }, { name: '2026', values: [51, 44, 55] }] } }, insight: { value: '+42%', label: 'APAC' } },
      {
        layout: 'dashboard', title: 'Service health', takeaway: 'Stable quarter',
        kpis: [{ value: '99.95%', label: 'Uptime' }, { value: '120 ms', label: 'p95 latency' }, { value: '3', label: 'Incidents' }],
        charts: [
          { type: 'line', title: 'Requests', data: { categories: ['Jan', 'Feb', 'Mar', 'Apr'], values: [3, 4, 4.5, 5.2] } },
          { type: 'donut', title: 'Errors', data: { categories: ['4xx', '5xx'], values: [3, 1] } },
          { type: 'bar', title: 'Deploys', palette: 'brand', data: { categories: ['W1', 'W2', 'W3'], values: [8, 12, 9] } },
          { type: 'gauge', title: 'Budget', unit: '%', data: { value: 64 } },
        ],
      },
    ],
  }, { template: conv.file });
  assert.match(res.layouts[0], /engine chart/);
  assert.match(res.layouts[1], /engine dashboard/);
  assert.deepEqual(res.issues.filter((i) => i.severity === 'error' || ['OVERFLOW', 'OVERLAP', 'SPEC'].includes(i.code)), [], res.issues.map((i) => i.message).join('; '));
  const brand = brandChartPalette(conv.template.brand);
  for (const [i, want] of [[0, 1], [1, 4]]) {
    const doc = res.file.pages[i].doc;
    const charts = Object.values(doc.nodes).filter((n) => n.kind === 'chart');
    assert.equal(charts.length, want);
    for (const c of charts) {
      // inside the slide, below the template's title placeholder (y 30..110), above its footer
      assert.ok(c.x >= M && c.x + c.w <= M + 1280 + 0.5 && c.y >= M + 110 - 0.5 && c.y + c.h <= M + 720, `${c.id} at ${c.x},${c.y} ${c.w}×${c.h}`);
      assert.deepEqual(c.chart.palette, brand, 'a branded deck paints its charts in the kit\'s chart colours');
      assert.equal(c.chart.font, 'Source Sans Pro');
      // the type scale of a template (up to 1.5) carries to the chart labels; a fit shrinks them
      assert.ok((c.chart.fontScale ?? 1) > 0.5 && (c.chart.fontScale ?? 1) <= 1.08 * 1.5, `fontScale ${c.chart.fontScale}`);
    }
  }
  // the dashboard's chart labels follow the slide's type (the template's scale, and any fit) like its KPI tiles
  const dash = Object.values(res.file.pages[1].doc.nodes).filter((n) => n.kind === 'chart');
  const kpi = Object.values(res.file.pages[1].doc.nodes).find((n) => n.text === '99.95%').style.fontSize / 30;
  assert.ok(dash.every((c) => Math.abs(c.chart.fontScale - kpi) < 0.06), `fontScale ${dash.map((c) => c.chart.fontScale)} against the tiles' ${kpi}`);
  // and the slide exports with real charts in it
  await loadCharts();
  const svg = docToSvg(res.file.pages[1].doc);
  assert.equal((svg.match(/data-chart=""/g) ?? []).length, 4);
  assert.ok(!svg.includes('Loading chart'));
  assert.ok(svg.includes('Requests') && svg.includes('64%'));
});
