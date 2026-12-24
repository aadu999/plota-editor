// End to end: import a PowerPoint template, save it, reload, find it, build a deck on it, export .pptx.
//
//   npx vite --port 5391 &      (or any running editor)
//   PLAYWRIGHT=/path/to/playwright/index.mjs E2E_URL=http://localhost:5391/?site=editor SHOTS=/tmp/shots \
//     node --experimental-strip-types --no-warnings --import ./tests/resolve.mjs tests/e2e/presentationTemplates.e2e.mjs
//
// The template is synthetic (tests/helpers/templateFixture.mjs): a small deck written by the PPTX writer.
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportPptxForTest } from '../helpers/templateFixture.mjs';
import { openZip } from '../../src/io/zipRead.ts';

const { chromium } = await import(process.env.PLAYWRIGHT ?? 'playwright');
const URL = process.env.E2E_URL ?? 'http://localhost:5391/?site=editor';
const SHOTS = process.env.SHOTS ?? join(tmpdir(), 'plota-template-e2e');
mkdirSync(SHOTS, { recursive: true });
const pptxPath = join(SHOTS, 'Northwind Brand.pptx');
writeFileSync(pptxPath, await exportPptxForTest());

let step = 0;
const failures = [];
const check = (ok, what) => { console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failures.push(what); };

const browser = await chromium.launch({ chromiumSandbox: false });
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const shot = async (name) => { step++; const p = join(SHOTS, `${String(step).padStart(2, '0')}-${name}.png`); await page.screenshot({ path: p }); console.log(`  shot ${p}`); };
const toast = () => page.locator('.st-toast').first().textContent({ timeout: 4000 }).catch(() => '');

await page.goto(URL, { waitUntil: 'networkidle' });
await page.waitForTimeout(1500);

// 1. the Presentations panel, empty
await page.click('aside.left button[title^="Decks"]');
await page.waitForSelector('[data-panel="decks"]');
await shot('presentations-panel-empty');
check(await page.locator('[data-panel="decks"]').getByText('No saved templates yet').isVisible(), 'empty library explains how to start');

// 2. import the PowerPoint from the panel
const chooser = page.waitForEvent('filechooser');
await page.locator('[data-panel="decks"]').getByRole('button', { name: /Import template/ }).click();
await (await chooser).setFiles(pptxPath);
await page.waitForSelector('.pptx-tpl', { timeout: 60000 });
await page.waitForTimeout(1200);
await page.fill('[data-testid="tpl-name"]', 'Northwind');
await page.fill('[data-testid="tpl-description"]', 'Sales and board decks');
await page.fill('[data-testid="tpl-tags"]', 'sales, board');
await shot('import-dialog-named');

// 3. save it (then a deck opens on it)
await page.getByRole('button', { name: 'Save template' }).click();
await page.waitForSelector('[data-testid="ptpl-Northwind"]', { timeout: 30000 });
await page.waitForTimeout(800);
check(/Saved “Northwind” to Presentation templates/.test(await toast()), 'a toast says where it was saved');
await shot('saved-deck-opened');

// 4. reload: still there, with its thumbnail
await page.reload({ waitUntil: 'networkidle' });
await page.waitForTimeout(1500);
await page.click('aside.left button[title^="Decks"]');
await page.waitForSelector('[data-testid="ptpl-Northwind"]', { timeout: 20000 });
const card = page.locator('[data-testid="ptpl-Northwind"]');
check(await card.locator('img').count() === 1, 'the card shows the cover thumbnail');
check(/sales/.test(await card.textContent()), 'tags shown');
await shot('after-reload-library');

// 5. palette finds it by name
await page.keyboard.press('Control+k');
await page.keyboard.type('Northwind');
await page.waitForTimeout(400);
check(await page.getByText('New deck from template: Northwind').isVisible(), 'command palette: New deck from template: Northwind');
await shot('palette-finds-template');
await page.keyboard.press('Escape');

// 6. new deck from it
await card.getByRole('button', { name: 'New deck', exact: true }).click();
await page.waitForTimeout(1500);
const pages = await page.locator('.page-strip [role=tab], .page-tab, [data-page-id]').count();
check(pages >= 3 || /sample slides/.test(await toast()), `a deck opened on the template (${pages} page tabs)`);
await shot('new-deck-from-template');

// 7. save this deck's look as a second template
await page.locator('[data-panel="decks"]').getByRole('button', { name: /Save deck as template/ }).click();
await page.waitForSelector('.save-tpl');
await page.fill('[data-testid="save-tpl-name"]', 'Northwind look');
await shot('save-deck-look-dialog');
await page.getByRole('button', { name: 'Save template' }).click();
await page.waitForSelector('[data-testid="ptpl-Northwind look"]', { timeout: 20000 });
await shot('two-templates');

// 8. export the deck as .pptx, every slide, on the template's own masters
await page.click('button[title^="Export the diagram"]');
const dl = page.waitForEvent('download', { timeout: 60000 });
await page.click('.export-menu [data-format="pptx"][data-scope="all"]');
const d = await dl;
const out = join(SHOTS, d.suggestedFilename());
await d.saveAs(out);
const zip = openZip(new Uint8Array(readFileSync(out)));
const names = zip.names ?? zip.entries?.map((e) => e.name) ?? [];
const slides = names.filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).length;
const layouts = names.filter((n) => /^ppt\/slideLayouts\/slideLayout\d+\.xml$/.test(n)).length;
check(slides >= 3, `deck exported as .pptx (${d.suggestedFilename()}, ${slides} slides, ${layouts} layouts)`);
await shot('deck-exported-pptx');

// 9. card menu: export the template as .potx, delete with undo
await card.getByRole('button', { name: /More actions/ }).click();
await shot('card-menu');
const dl2 = page.waitForEvent('download', { timeout: 60000 });
await page.getByRole('menuitem', { name: /\.potx/ }).click();
const d2 = await dl2;
check(/\.potx$/.test(d2.suggestedFilename()), `template exported as ${d2.suggestedFilename()}`);
await page.locator('[data-testid="ptpl-Northwind look"]').getByRole('button', { name: /More actions/ }).click();
await page.getByRole('menuitem', { name: 'Delete…' }).click();
await page.getByRole('button', { name: 'Delete', exact: true }).click();
await page.waitForTimeout(600);
check(await page.locator('[data-testid="ptpl-Northwind look"]').count() === 0, 'deleted');
await shot('deleted-with-undo');
await page.locator('.st-toast-action', { hasText: 'Undo' }).click();
await page.waitForSelector('[data-testid="ptpl-Northwind look"]', { timeout: 10000 });
check(true, 'undo brings it back');

// 10. edit the template: brand footer, save a new version, restore the previous one
await card.getByRole('button', { name: /More actions/ }).click();
await page.getByRole('menuitem', { name: /Edit template/ }).click();
const confirmBtn = page.getByRole('button', { name: 'Open template' });
if (await confirmBtn.isVisible({ timeout: 1000 }).catch(() => false)) await confirmBtn.click();
await page.waitForSelector('.ptpl-editor', { timeout: 15000 });
await page.fill('[data-testid="ptpl-footer"]', 'Northwind · Confidential');
await page.locator('[data-testid="ptpl-footer"]').blur();
await page.waitForTimeout(300);
await shot('editing-template');
await page.locator('.ptpl-editor').getByRole('button', { name: /Save template/ }).click();
await page.waitForSelector('.save-tpl');
await shot('save-new-version-dialog');
await page.getByRole('button', { name: 'Save new version' }).click();
await page.waitForTimeout(1200);
check(/v2/.test(await card.textContent()), 'the card shows version 2');
await card.getByRole('button', { name: /More actions/ }).click();
await page.getByRole('menuitem', { name: 'Restore previous version' }).click();
await page.waitForTimeout(800);
check(/back to version 1/.test(await toast()), 'restore previous version');
await shot('restored-previous-version');

check(!errors.length, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
await browser.close();
console.log(failures.length ? `\n${failures.length} failed` : '\nall steps passed');
process.exit(failures.length ? 1 : 0);
