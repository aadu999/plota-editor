// "Use your own PowerPoint template": .pptx → deck theme, starter deck, theme.json, SKILL.md, CLI.
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { crc32 } from '../src/io/zip.ts';
import { openZip } from '../src/io/zipRead.ts';
import {
  parsePptxTemplate, themeFromPptx, importPptxTemplate, buildStarterDeck, starterDeckSpec,
  themeFileJson, readThemeFile, brandSkillMarkdown, buildDeck, contrast, lintSummary,
} from '../src/present/index.ts';
import { listUserDeckThemes, saveUserDeckTheme, deleteUserDeckTheme } from '../src/present/userThemes.ts';
import { memoryDocStore } from '../src/io/docStore.ts';
import { runCli } from '../src/cli/index.ts';

const tmp = mkdtempSync(join(tmpdir(), 'plota-pptx-'));
after(() => rmSync(tmp, { recursive: true, force: true }));

/** A tiny zip writer with DEFLATE entries (and stored ones for media), like PowerPoint writes. */
function makeZip(files) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const data = typeof content === 'string' ? enc.encode(content) : content;
    const store = name.endsWith('.png');
    const body = store ? data : new Uint8Array(deflateRawSync(data));
    const nm = enc.encode(name);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034B50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(store ? 0 : 8, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(body.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nm.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014B50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(store ? 0 : 8, 10);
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
// 1×1 PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

const THEME_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<a:theme ${NS} name="Acme Theme"><a:themeElements>
<a:clrScheme name="Acme">
  <a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>
  <a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
  <a:dk2><a:srgbClr val="1B2A4A"/></a:dk2>
  <a:lt2><a:srgbClr val="EEF1F5"/></a:lt2>
  <a:accent1><a:srgbClr val="E4002B"/></a:accent1>
  <a:accent2><a:srgbClr val="0072CE"/></a:accent2>
  <a:accent3><a:srgbClr val="00A651"/></a:accent3>
  <a:accent4><a:srgbClr val="FFB81C"/></a:accent4>
  <a:accent5><a:srgbClr val="7F3F98"/></a:accent5>
  <a:accent6><a:srgbClr val="00A3AD"/></a:accent6>
  <a:hlink><a:srgbClr val="0563C1"/></a:hlink>
  <a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
</a:clrScheme>
<a:fontScheme name="Acme"><a:majorFont><a:latin typeface="Montserrat"/><a:ea typeface=""/></a:majorFont>
<a:minorFont><a:latin typeface="Source Sans Pro"/></a:minorFont></a:fontScheme>
</a:themeElements></a:theme>`;

const sp = (type, x, y, cx, cy) => `<p:sp><p:nvSpPr><p:cNvPr id="2" name="${type}"/><p:cNvSpPr/><p:nvPr><p:ph type="${type}"/></p:nvPr></p:nvSpPr>
<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm></p:spPr></p:sp>`;

function pptx({ masterBg = '<p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef>' } = {}) {
  return makeZip({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    'ppt/presentation.xml': `<?xml version="1.0"?><p:presentation ${NS}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="${REL}/slideMaster" Target="slideMasters/slideMaster1.xml"/>
<Relationship Id="rId2" Type="${REL}/theme" Target="theme/theme1.xml"/></Relationships>`,
    'ppt/theme/theme1.xml': THEME_XML,
    'ppt/slideMasters/slideMaster1.xml': `<?xml version="1.0"?><p:sldMaster ${NS}><p:cSld><p:bg>${masterBg}</p:bg><p:spTree>
${sp('title', 838200, 365125, 10515600, 1325563)}${sp('body', 838200, 1825625, 10515600, 4351338)}
<p:pic><p:nvPicPr><p:cNvPr id="7" name="Logo"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId9"/></p:blipFill>
<p:spPr><a:xfrm><a:off x="10800000" y="6200000"/><a:ext cx="1000000" cy="400000"/></a:xfrm></p:spPr></p:pic>
</p:spTree></p:cSld><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/><p:sldLayoutId id="2147483650" r:id="rId2"/></p:sldLayoutIdLst></p:sldMaster>`,
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>
<Relationship Id="rId2" Type="${REL}/slideLayout" Target="../slideLayouts/slideLayout2.xml"/>
<Relationship Id="rId3" Type="${REL}/theme" Target="../theme/theme1.xml"/>
<Relationship Id="rId9" Type="${REL}/image" Target="../media/image1.png"/></Relationships>`,
    'ppt/slideLayouts/slideLayout1.xml': `<?xml version="1.0"?><p:sldLayout ${NS} type="title"><p:cSld name="Title Slide"><p:bg><p:bgPr><a:solidFill><a:schemeClr val="tx2"/></a:solidFill></p:bgPr></p:bg><p:spTree>
${sp('ctrTitle', 1524000, 1122363, 9144000, 2387600)}${sp('subTitle', 1524000, 3602038, 9144000, 1655762)}</p:spTree></p:cSld></p:sldLayout>`,
    'ppt/slideLayouts/_rels/slideLayout1.xml.rels': `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="${REL}/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>`,
    'ppt/slideLayouts/slideLayout2.xml': `<?xml version="1.0"?><p:sldLayout ${NS} type="obj"><p:cSld name="Title and Content"><p:spTree>
<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>
<p:sp><p:nvSpPr><p:cNvPr id="3" name="Content"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp>
</p:spTree></p:cSld></p:sldLayout>`,
    'ppt/media/image1.png': PNG,
  });
}

test('the zip reader inflates DEFLATE entries', async () => {
  const z = openZip(makeZip({ 'a.txt': 'hello '.repeat(200), 'b.png': PNG }));
  assert.equal(await z.text('a.txt'), 'hello '.repeat(200));
  assert.deepEqual(Buffer.from(await z.read('b.png')), PNG);
  assert.equal(await z.read('missing'), undefined);
  assert.throws(() => openZip(new Uint8Array([1, 2, 3])), /not a zip/);
});

test('colours, fonts, slide size and layouts are read from the .pptx', async () => {
  const info = await parsePptxTemplate(pptx(), 'Acme_Brand.pptx');
  assert.equal(info.name, 'Acme Brand');
  assert.equal(info.colors.name, 'Acme');
  assert.equal(info.colors.dk1, '#000000');
  assert.equal(info.colors.lt1, '#FFFFFF');
  assert.equal(info.colors.dk2, '#1B2A4A');
  assert.equal(info.colors.accent1, '#E4002B');
  assert.equal(info.colors.accent6, '#00A3AD');
  assert.equal(info.colors.hlink, '#0563C1');
  assert.deepEqual(info.fonts, { major: 'Montserrat', minor: 'Source Sans Pro' });
  assert.equal(info.slide.width, 1280);
  assert.equal(info.slide.height, 720);
  assert.equal(info.slide.aspect, '16:9');
  assert.equal(info.master.background, '#FFFFFF');
  assert.deepEqual(info.master.title?.map(Math.round), [88, 38, 1104, 139]);
  assert.match(info.master.logo ?? '', /^data:image\/png;base64,/);
  assert.equal(info.layouts.length, 2);
  assert.deepEqual(info.layouts.map((l) => [l.name, l.type]), [['Title Slide', 'title'], ['Title and Content', 'obj']]);
  assert.equal(info.layouts[0].background, '#1B2A4A');
  // placeholders without their own position inherit the master's
  assert.deepEqual(info.layouts[1].title, info.master.title);
  assert.deepEqual(info.layouts[1].body, info.master.body);
  assert.equal(info.titleBackground, '#1B2A4A');
});

test('the scheme maps onto theme roles with readable contrast', async () => {
  const theme = themeFromPptx(await parsePptxTemplate(pptx(), 'Acme.pptx'));
  assert.equal(theme.id, 'user-acme');
  assert.equal(theme.fontHead, 'Montserrat');
  assert.equal(theme.fontBody, 'Source Sans Pro');
  assert.equal(theme.bg, '#FFFFFF');
  assert.equal(theme.primary, '#1B2A4A');
  assert.equal(theme.darkBg, '#1B2A4A');
  // accent1, darkened only as far as text on the light panels needs
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(theme.accents.accent.slice(i, i + 2), 16));
  assert.ok(r > 0xB0 && g < 0x40 && b < 0x50, theme.accents.accent);
  assert.ok(contrast(theme.accents.accent, theme.surface) >= 4.5);
  // hue matching: the template's blue, green and violet fill those roles
  assert.match(theme.accents.blue, /^#00[67]/);
  assert.ok(theme.accents.green.startsWith('#0'), theme.accents.green);
  for (const [role, c] of Object.entries(theme.accents)) {
    assert.ok(contrast(c, theme.onAccent) >= 4.5 || role === 'ink' || role === 'mute', `${role} ${c}`);
  }
  assert.ok(contrast(theme.text, theme.bg) >= 7);
  assert.ok(contrast(theme.mute, theme.bg) >= 4.5);
  assert.ok(contrast(theme.darkText, theme.darkBg) >= 7);
  assert.ok(contrast(theme.darkAccent, theme.darkBg) >= 4.5);
  assert.match(theme.logo ?? '', /^data:image\/png/);
});

test('a dark master gives a dark content theme', async () => {
  const theme = themeFromPptx(await parsePptxTemplate(pptx({ masterBg: '<p:bgPr><a:solidFill><a:srgbClr val="101820"/></a:solidFill></p:bgPr>' })));
  assert.equal(theme.bg, '#101820');
  assert.ok(contrast(theme.ink, theme.bg) >= 7);
  assert.ok(theme.textAccents);
  for (const c of Object.values(theme.textAccents)) assert.ok(contrast(c, theme.bg) >= 4.5, c);
});

test('a starter deck builds in the imported theme and passes the deck lint', async () => {
  for (const masterBg of [undefined, '<p:bgPr><a:solidFill><a:srgbClr val="101820"/></a:solidFill></p:bgPr>']) {
    const user = await importPptxTemplate(pptx(masterBg ? { masterBg } : {}), 'Acme.pptx');
    const res = buildStarterDeck(user);
    assert.equal(res.theme, 'user-acme');
    assert.deepEqual(starterDeckSpec('Acme').slides.map((s) => s.layout), ['cover', 'agenda', 'section', 'cards', 'architecture', 'closing']);
    assert.equal(res.file.pages.length, 6);
    const sum = lintSummary(res.issues);
    assert.equal(sum.errors, 0, JSON.stringify(res.issues));
    assert.equal(res.issues.filter((i) => i.code === 'CONTRAST').length, 0, JSON.stringify(res.issues));
    // the logo is drawn on content slides, the fonts are the template's
    const agenda = res.file.pages[1].doc;
    assert.ok(Object.values(agenda.nodes).some((n) => n.kind === 'image' && n.meta?.role === 'image'));
    assert.ok(Object.values(agenda.nodes).some((n) => n.style?.fontFamily === 'Source Sans Pro'));
  }
});

test('theme.json round-trips and SKILL.md describes the brand', async () => {
  const user = await importPptxTemplate(pptx(), 'Acme.pptx');
  const json = themeFileJson(user);
  const back = readThemeFile(json);
  assert.deepEqual(back.accents, user.theme.accents);
  assert.equal(back.fontHead, 'Montserrat');
  // a bare, partial theme object is completed from the defaults
  const partial = readThemeFile(JSON.stringify({ primary: '#123456', fontBody: 'Arial' }));
  assert.equal(partial.primary, '#123456');
  assert.ok(partial.accents.teal && partial.darkBg);
  assert.throws(() => readThemeFile('{"bg":"red"}'), /#hex/);
  assert.throws(() => readThemeFile('nope'), /JSON/);
  const md = brandSkillMarkdown(user);
  assert.match(md, /^---\nname: acme-deck\n/);
  assert.match(md, /Montserrat/);
  assert.match(md, /#E4002B/);
  assert.match(md, /Title and Content/);
  assert.match(md, /--theme \.\/theme\.json/);
  assert.doesNotMatch(md, /aero.*theme for|undefined/);
});

test('user themes are stored, listed and deleted', async () => {
  const store = memoryDocStore();
  const user = await importPptxTemplate(pptx(), 'Acme.pptx');
  assert.deepEqual(await listUserDeckThemes({ store, storage: null }), []);
  await saveUserDeckTheme(user, { store, storage: null });
  await saveUserDeckTheme({ ...user, createdAt: user.createdAt + 1 }, { store, storage: null });
  const list = await listUserDeckThemes({ store, storage: null });
  assert.equal(list.length, 1);
  assert.equal(list[0].name, 'Acme');
  assert.equal('notes' in list[0], false);
  await deleteUserDeckTheme(user.id, { store, storage: null });
  assert.deepEqual(await listUserDeckThemes({ store, storage: null }), []);
  // localStorage fallback when IndexedDB refuses
  const mem = new Map();
  const storage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  await saveUserDeckTheme(user, { store: memoryDocStore({ failWrites: true }), storage });
  assert.equal((await listUserDeckThemes({ store: null, storage })).length, 1);
});

test('plota template import writes theme.json and SKILL.md; plota deck --theme uses it', async () => {
  const file = join(tmp, 'Acme.pptx');
  writeFileSync(file, pptx());
  const out = join(tmp, 'acme');
  const r = await runCli(['template', 'import', file, '--out', out, '--skill']);
  assert.equal(r.code, 0, r.stderr);
  assert.ok(existsSync(join(out, 'theme.json')));
  assert.ok(existsSync(join(out, 'SKILL.md')));
  assert.match(r.stdout, /theme\.json/);
  const spec = join(tmp, 'spec.json');
  writeFileSync(spec, JSON.stringify(starterDeckSpec('Acme')));
  const deck = await runCli(['deck', spec, '--theme', join(out, 'theme.json'), '--lint']);
  assert.equal(deck.code, 0, deck.stdout + deck.stderr);
  assert.match(deck.stdout, /theme user-acme/);
  const plain = await runCli(['template', 'import', file, '--out', join(tmp, 'plain')]);
  assert.equal(plain.code, 0, plain.stderr);
  assert.ok(!existsSync(join(tmp, 'plain', 'SKILL.md')));
  const bad = await runCli(['template', 'import', spec]);
  assert.equal(bad.code, 1);
  const usage = await runCli(['template', 'export']);
  assert.equal(usage.code, 2);
  // a built deck and a deck in a bundled theme still differ only by theme
  assert.equal(buildDeck(starterDeckSpec('Acme')).theme, 'aero');
  assert.ok(readFileSync(join(out, 'theme.json'), 'utf8').includes('"format": "plota-deck-theme"'));
});
