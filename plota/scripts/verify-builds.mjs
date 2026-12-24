/**
 * Playwright verification for the two single-file builds and the workspace.
 *
 *   node scripts/verify-builds.mjs
 *
 * Assumes `npm run build:single` and `npm run build:single:clean` have run and
 * that each dist directory is being served (see the CLEAN_URL / FULL_URL env
 * vars). The folder workspace is driven against a fake `showDirectoryPicker`
 * injected into the page: Playwright cannot operate the native picker, but
 * everything on our side of the API can be exercised through a fake handle.
 */
import { chromium } from 'playwright';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const CLEAN_URL = process.env.CLEAN_URL ?? 'http://127.0.0.1:5311/index.html';
const FULL_URL = process.env.FULL_URL ?? 'http://127.0.0.1:5312/index.html';
const EXECUTABLE = process.env.PW_CHROME ?? '/opt/pw-browsers/chromium-1194/chrome-linux/chrome';

let failures = 0;
const check = (ok, label, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
};

/** A directory handle the page can use in place of the real picker. */
const FAKE_PICKER = `
window.__wsFiles = { 'Existing plan.json': JSON.stringify({
  id: 'f0', version: 2, title: 'Existing plan',
  pages: [{ id: 'p0', name: 'Page 1', doc: { id: 'd0', version: 1, title: 'Existing plan',
    width: 1200, height: 800, nodes: {}, edges: {}, order: [], layers: [], theme: {} } }],
}) };
window.__wsPermission = 'granted';
const fileHandle = (key) => ({
  kind: 'file', name: key,
  async getFile() {
    const text = window.__wsFiles[key];
    return { text: async () => text, size: text.length, lastModified: 1700000000000 };
  },
  async createWritable() {
    let buf = '';
    return { async write(d) { buf += d; }, async close() { window.__wsFiles[key] = buf; } };
  },
});
window.__wsDir = {
  kind: 'directory', name: 'Fake diagrams',
  async *values() { for (const k of Object.keys(window.__wsFiles)) yield fileHandle(k); },
  async getFileHandle(n, o = {}) {
    if (!(n in window.__wsFiles)) {
      if (!o.create) throw new Error('NotFoundError');
      window.__wsFiles[n] = '';
    }
    return fileHandle(n);
  },
  async removeEntry(n) { delete window.__wsFiles[n]; },
  async queryPermission() { return window.__wsPermission; },
  async requestPermission() { window.__wsPermission = 'granted'; return 'granted'; },
};
window.showDirectoryPicker = async () => window.__wsDir;
`;

async function openPage(browser, url, { init } = {}) {
  const ctx = await browser.newContext();
  const errors = [];
  if (init) await ctx.addInitScript(init);
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForSelector('.left', { timeout: 15000 });
  await page.waitForTimeout(700);
  return { ctx, page, errors };
}

// The sideways-scrolling tab strip became a vertical rail when the panel count
// reached thirteen; the buttons keep their titles, so they are still found by
// name.
const openTab = async (page, label) => {
  await page.click(`.lib-rail .rail-tab:has-text("${label}")`);
  await page.waitForTimeout(250);
};

async function verifyClean(browser) {
  console.log('\n== clean build ==');
  const { ctx, page, errors } = await openPage(browser, CLEAN_URL);

  check((await page.title()) === 'Diagrammer', 'page title is generic', await page.title());
  const nodes = await page.locator('[data-node-id]').count();
  check(nodes === 0, 'opens on an empty canvas', `${nodes} nodes`);

  await openTab(page, 'Figures');
  const figRows = await page.locator('.fig-vec-row').count();
  const docRows = await page.locator('.docfig-row').count();
  check(figRows === 0, 'no bundled figures', `${figRows} rows`);
  check(docRows === 0, 'no document images', `${docRows} rows`);
  const heads = await page.locator('.fig-section-head').allInnerTexts();
  check(!heads.some((h) => /Bundled figures|Document images/.test(h)),
    'no stale section headings', JSON.stringify(heads));
  const foot = await page.locator('.panel-foot').first().innerText();
  check(/ships no diagram library/.test(foot), 'empty-state copy is honest', foot.slice(0, 60));

  check(errors.length === 0, 'no console errors', errors.join(' | ').slice(0, 300));
  await ctx.close();
}

async function verifyFull(browser) {
  console.log('\n== Plota build ==');
  const { ctx, page, errors } = await openPage(browser, FULL_URL);

  await openTab(page, 'Figures');
  const figRows = await page.locator('.fig-vec-row').count();
  check(figRows === 31, 'lists 31 bundled figures', `${figRows}`);
  const docRows = await page.locator('.docfig-row').count();
  check(docRows === 31, 'lists 31 document images', `${docRows}`);

  await page.locator('.fig-vec-row .fig-row').nth(2).click();
  await page.waitForTimeout(600);
  const nodes = await page.locator('[data-node-id]').count();
  check(nodes > 0, 'opening a figure puts it on the canvas', `${nodes} nodes`);

  check(errors.length === 0, 'no console errors', errors.join(' | ').slice(0, 300));
  await ctx.close();
}

async function verifyWorkspace(browser) {
  console.log('\n== workspace, folder mode (fake directory handle) ==');
  const { ctx, page, errors } = await openPage(browser, CLEAN_URL, { init: FAKE_PICKER });
  await openTab(page, 'Workspace');

  const badge = async () => (await page.locator('[data-workspace-badge]').innerText()).trim().toLowerCase();
  check((await badge()) === 'folder', 'reports folder mode on http://127.0.0.1', await badge());

  await page.click('[data-workspace-pick]');
  await page.waitForTimeout(600);
  const status = await page.locator('[data-workspace-status]').innerText();
  check(/fake diagrams/i.test(status), 'shows the active folder', status.replace(/\n/g, ' '));
  const listed = await page.locator('[data-workspace-file]').count();
  check(listed === 1, 'lists what is actually in the folder', `${listed}`);

  // open a diagram from the folder
  await page.click('[data-workspace-file="Existing plan.json"] .fig-row');
  await page.waitForTimeout(500);
  const title = await page.evaluate(() => document.querySelector('[data-workspace-file-status]')?.textContent ?? '');
  check(/Existing plan\.json/.test(title), 'opening reads the file from the folder', title.slice(0, 80));

  // save the current document under a new name
  await page.click('[data-workspace-saveas]');
  await page.waitForSelector('.app-dialog input.inp', { timeout: 5000 });
  await page.fill('.app-dialog input.inp', 'Second diagram');
  await page.locator('.app-dialog input.inp').press('Enter');
  await page.waitForTimeout(900);
  const names = await page.evaluate(() => Object.keys(window.__wsFiles));
  check(names.length === 2, 'Save As writes a new .json into the folder', names.join(', '));
  const written = await page.evaluate(() => window.__wsFiles['Second diagram.json']);
  let parsed = null;
  try { parsed = JSON.parse(written); } catch { /* reported below */ }
  check(Boolean(parsed && parsed.version === 2 && Array.isArray(parsed.pages)),
    'the file is the normal document format', written ? written.slice(0, 60) : 'empty');

  const after = (await page.locator('[data-workspace-status]').innerText()).toLowerCase();
  check(after.includes('✓ saved') && !after.includes('unsaved'),
    'the unsaved-changes indicator clears after a save', after.replace(/\n/g, ' '));

  // the handle itself must be in IndexedDB, or nothing survives a reload
  const persisted = await page.evaluate(() => new Promise((res) => {
    const req = indexedDB.open('diagrammer-workspace', 1);
    req.onerror = () => res('open failed');
    req.onsuccess = () => {
      const get = req.result.transaction('handles', 'readonly').objectStore('handles').get('directory');
      get.onsuccess = () => res(get.result ? String(get.result.name ?? 'stored') : 'missing');
      get.onerror = () => res('get failed');
    };
  }));
  // The fake handle above carries methods, so it is not structured-cloneable
  // and IndexedDB refuses it (a real FileSystemDirectoryHandle is cloneable and
  // goes in fine). Exercise the store itself with something that does clone.
  check(persisted === 'missing', 'an unstorable handle fails soft rather than throwing', persisted);

  await page.evaluate(() => window.__diagrammerWorkspace.idbHandleStore()
    .save({ kind: 'directory', name: 'Persisted folder' }));
  await page.reload({ waitUntil: 'load' });
  await page.waitForSelector('.left');
  const restored = await page.evaluate(async () =>
    (await window.__diagrammerWorkspace.idbHandleStore().load())?.name ?? 'missing');
  check(restored === 'Persisted folder', 'the handle store survives a reload (IndexedDB)', restored);

  // a folder restored in the `prompt` state must ask, not silently do nothing
  await page.evaluate(async () => {
    const w = window.__diagrammerWorkspace;
    window.__wsPermission = 'prompt';
    w.setHandleStore(w.memoryHandleStore(window.__wsDir));
    await w.useWorkspace.getState().restore();
  });
  await openTab(page, 'Workspace');
  await page.waitForTimeout(300);
  check((await page.locator('[data-workspace-grant]').count()) === 1,
    'a folder whose permission lapsed offers Reconnect');
  await page.click('[data-workspace-grant]');
  await page.waitForTimeout(500);
  // the reload reset the fake folder to its one starting file
  check((await page.locator('[data-workspace-file]').count()) === 1,
    'reconnecting re-lists the folder', `${await page.locator('[data-workspace-file]').count()}`);

  check(errors.length === 0, 'no console errors', errors.join(' | ').slice(0, 300));
  await ctx.close();
}

async function verifyFallback(browser) {
  console.log('\n== workspace, API removed (Firefox/Safari behaviour) ==');
  const { ctx, page, errors } = await openPage(browser, CLEAN_URL, {
    init: 'delete window.showDirectoryPicker;',
  });
  await openTab(page, 'Workspace');
  check((await page.locator('[data-workspace-badge]').innerText()).trim().toLowerCase() === 'browser storage',
    'reports the fallback mode');
  const msg = await page.locator('[data-workspace-message]').innerText();
  check(/Firefox and Safari/.test(msg), 'says why', msg.slice(0, 90));
  check((await page.locator('[data-workspace-pick]').count()) === 0,
    'no folder button that would do nothing');
  check((await page.locator('[data-workspace-download]').count()) === 1,
    'download is offered instead');
  check((await page.locator('[data-workspace-save]').innerText()) === 'Save to browser',
    'the save button says where it saves');
  check(errors.length === 0, 'no console errors', errors.join(' | ').slice(0, 300));
  await ctx.close();
}

async function verifyFileUrl(browser) {
  console.log('\n== workspace, opened from file:// ==');
  // This used to assert the opposite: that a page opened off disk falls back to
  // browser storage and says `file://` is the reason. That was never measured,
  // only assumed — Chromium's directory picker works from a `file://` origin
  // (it is a secure context, and a real refusal *rejects* rather than opening a
  // dialog). The panel now offers the folder workspace here, and this checks
  // that it does.
  const url = pathToFileURL(resolve('dist-single-clean/diagrammer.html')).href;
  const { ctx, page, errors } = await openPage(browser, url);
  await openTab(page, 'Workspace');
  const badge = (await page.locator('[data-workspace-badge]').innerText()).trim().toLowerCase();
  check(badge === 'folder', 'offers a real folder from file://', badge);
  check(await page.locator('[data-workspace-pick]').isVisible(), 'the folder picker is offered');
  check(await page.locator('[data-workspace-save]').isVisible(), 'saving is offered');
  check(errors.length === 0, 'no console errors', errors.join(' | ').slice(0, 200));
  await ctx.close();
}

const browser = await chromium.launch({ executablePath: EXECUTABLE, args: ['--no-sandbox'] });
try {
  await verifyClean(browser);
  await verifyFull(browser);
  await verifyWorkspace(browser);
  await verifyFallback(browser);
  await verifyFileUrl(browser);
} finally {
  await browser.close();
}
console.log(`\n${failures ? `${failures} FAILED` : 'all checks passed'}`);
process.exit(failures ? 1 : 0);
