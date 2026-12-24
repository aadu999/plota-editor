#!/usr/bin/env node
/**
 * Regenerate the documentation screenshots from the app as it is today.
 *
 *   npm run docs:shots          # build the clean edition first, then this
 *
 * Why this exists: the screenshots the guide shipped with were taken from the
 * customer-branded build and showed a customer's real diagram, watermarked "C2 —
 * CONFIDENTIAL". Neither belongs on a public documentation site. Rather than
 * retouch them, they are retaken — from the **clean edition**
 * (`npm run build:single:clean`), which exists precisely so no customer name,
 * classification or bundled figure is in the bundle at all, and against a demo
 * diagram written here in this file.
 *
 * It drives Chromium over the DevTools protocol with no dependencies: Node 22
 * has a global `WebSocket`, and CDP is a JSON protocol over it. Chromium is the
 * one Playwright already downloaded for the browse tooling.
 *
 * A shot that cannot be reached is reported and skipped, never faked. The docs
 * build then simply omits any figure whose image is missing, so a failure here
 * costs a picture, not a broken page.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync, existsSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const APP = path.join(ROOT, 'dist-single-clean/index.html');
const OUT = path.join(HERE, 'shots');
const PORT = 8911;
/** The docs column shows these at up to ~900 px; 1440 is a common laptop width. */
const WIDTH = 1440;
const HEIGHT = 900;
const CDP_PORT = 9333;

const CHROME = [
  process.env.CHROME_PATH,
  `${process.env.HOME}/.cache/ms-playwright/chromium_headless_shell-1208/chrome-headless-shell-linux64/chrome-headless-shell`,
  '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
].find((p) => p && existsSync(p));

/**
 * The diagram every screenshot is taken against: the bundled **AWS three-tier
 * web app** template (`src/dsl/templates.ts`). Loading it through the Templates
 * panel, rather than pasting a diagram invented here, means the pictures show
 * something a reader can reproduce in two clicks — and it exercises the parts
 * of the editor worth showing: groups, icons, labelled connectors and routing
 * around obstacles.
 */
const TEMPLATE = 'AWS three-tier web app';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ───────────────────────────────────────────── CDP

class Cdp {
  constructor(ws) { this.ws = ws; this.id = 0; this.waiting = new Map(); }

  static async attach(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => {
      ws.addEventListener('open', res, { once: true });
      ws.addEventListener('error', rej, { once: true });
    });
    const cdp = new Cdp(ws);
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      const w = cdp.waiting.get(msg.id);
      if (!w) return;
      cdp.waiting.delete(msg.id);
      msg.error ? w.rej(new Error(msg.error.message)) : w.res(msg.result);
    });
    return cdp;
  }

  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((res, rej) => {
      this.waiting.set(id, { res, rej });
      setTimeout(() => {
        if (this.waiting.delete(id)) rej(new Error(`${method} timed out`));
      }, 30000);
    });
  }

  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true,
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' — ' + expression.slice(0, 80));
    return r.result.value;
  }

  close() { this.ws.close(); }
}

// ───────────────────────────────────────────── page helpers

/** Click the centre of the first element matching `sel`, through real input. */
async function click(cdp, sel, { button = 'left' } = {}) {
  const box = await cdp.eval(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (!box) return false;
  for (const type of ['mousePressed', 'mouseReleased']) {
    await cdp.send('Input.dispatchMouseEvent', {
      type, x: Math.round(box.x), y: Math.round(box.y), button, clickCount: 1,
    });
  }
  await sleep(320);
  return true;
}

async function key(cdp, keyDef) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...keyDef });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...keyDef });
  await sleep(320);
}

/**
 * Capture the window, or just `clip` when the shot is about one panel. A
 * cropped panel reads far better in a narrow docs column than a 1440px window
 * scaled down to illegibility.
 */
async function shot(cdp, name, clip) {
  const params = { format: 'png' };
  if (clip) {
    const box = await cdp.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(clip)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left, y: r.top, width: r.width, height: r.height };
    })()`);
    if (!box || box.width < 40) throw new Error(`clip "${clip}" not found or empty`);
    // a panel that runs past the window is shown as a reader at this width sees it
    const vw = await cdp.eval('innerWidth');
    if (box.x + box.width > vw) box.width = vw - box.x;
    // Trim trailing emptiness: a panel is as tall as the window, and its
    // content usually is not. Crop to the lowest child that actually draws
    // something, so the picture is the panel rather than the panel plus a
    // screenful of background.
    const tight = await cdp.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(clip)});
      if (!el) return null;
      // only things that actually draw: a full-height empty scroller would
      // otherwise defeat the whole point of trimming
      let bottom = 0;
      for (const c of el.querySelectorAll('*')) {
        const r = c.getBoundingClientRect();
        if (r.height <= 0 || r.width <= 0) continue;
        const draws = (c.textContent || '').trim().length > 0
          || ['IMG', 'SVG', 'INPUT', 'BUTTON', 'TEXTAREA', 'HR', 'CANVAS'].includes(c.tagName);
        if (draws && r.bottom > bottom) bottom = r.bottom;
      }
      return bottom;
    })()`);
    if (tight && tight > box.y + 80) box.height = Math.min(box.height, tight - box.y + 12);
    // captureBeyondViewport keeps the device scale factor honest on a clip
    params.clip = { ...box, scale: 2 };
    params.captureBeyondViewport = true;
  }
  const { data } = await cdp.send('Page.captureScreenshot', params);
  // WebP at the 2x capture: about a fifth of the PNG, and still sharp on a
  // high-density screen.
  await sharp(Buffer.from(data, 'base64')).webp({ quality: 86 }).toFile(path.join(OUT, `${name}.webp`));
  return name;
}

/** Click the first element whose trimmed text equals `label`. */
async function clickByText(cdp, label, selector = 'button, [role="tab"], [role="option"], li, a') {
  return cdp.eval(`(() => {
    const t = ${JSON.stringify(label)};
    const els = [...document.querySelectorAll(${JSON.stringify(selector)})];
    let el = els.find(e => (e.textContent || '').trim() === t)
          || els.find(e => (e.textContent || '').trim().startsWith(t));
    if (!el) return false;
    el.scrollIntoView({ block: 'center' });
    el.click();
    return true;
  })()`);
}

/** Open the Templates library and insert the named template. */
async function loadTemplate(cdp, name) {
  if (!await clickByText(cdp, 'Templates')) throw new Error('no Templates rail button');
  await sleep(900);
  if (!await clickByText(cdp, name, '*')) throw new Error(`template "${name}" not in the panel`);
  await sleep(600);
  // some builds put the insert behind a confirming button in the panel
  await clickByText(cdp, 'Insert');
  await sleep(2500);

  // Inserting a template opens the DSL pane over the canvas — useful when you
  // are writing one, and exactly what you do not want covering the drawing in
  // a screenshot about anything else.
  await cdp.eval(`(() => {
    const b = document.querySelector('[title="Close the code pane"]');
    if (b) b.click();
    return true;
  })()`);
  await sleep(600);
  const stillOpen = await cdp.eval(`!!document.querySelector('[data-testid="dsl-pane"]')`);
  if (stillOpen) throw new Error('the code pane would not close — it would cover every canvas shot');
}

/** Close whatever is open, so one shot cannot leak into the next. */
async function reset(cdp) {
  await key(cdp, { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await cdp.eval(`document.body.click()`);
  await sleep(200);
}

// ───────────────────────────────────────────── the shot list

const LEFT = 'aside.left';
const RIGHT = 'aside.right';

/**
 * Each entry names the file the guide already references and how to reach that
 * state. Every shot states **both** rails rather than inheriting whatever the
 * last one left open — the first version of this list did inherit, and two
 * pairs of shots came out byte-identical because a panel opened for one shot
 * was still open for the next. A screenshot that silently shows the wrong panel
 * is worse than a missing one.
 */
// Only pictures the guide actually references. `inspector.png` and
// `command-palette.png` were in the old image folder but linked from nowhere;
// regenerating them produced files no page could show, which the docs test
// calls out as dead weight.
/**
 * A Mermaid flowchart that names cloud services: on paste the app draws each
 * service as a tile with its icon. Written here so the picture is reproducible
 * by pasting the same text.
 */
const CLOUD_FLOW = `flowchart LR
  subgraph Edge
    U[Users] --> CF[CloudFront]
  end
  subgraph Application
    AG[API Gateway] --> L[Lambda]
    L --> D[(DynamoDB)]
    L --> Q[SQS queue]
  end
  CF --> AG
  Q --> W[Worker Lambda]
  W --> S[S3 bucket]`;

/** Four sections of 21 steps: past the 80-shape line, so the app offers the split. */
const SECTIONS = {
  Storefront: ['Visit site', 'Search catalogue', 'Filter results', 'Open product', 'Read reviews',
    'Pick size', 'Check stock', 'Add to basket', 'View basket', 'Apply voucher', 'Estimate shipping',
    'Sign in', 'Load profile', 'Load addresses', 'Choose address', 'Choose delivery', 'Confirm basket',
    'Reserve stock', 'Price order', 'Show summary', 'Start checkout'],
  Payment: ['Open payment form', 'Choose method', 'Enter card', 'Validate card', 'Tokenise card',
    'Risk score', 'Request 3-D Secure', 'Customer approves', 'Authorise', 'Record authorisation',
    'Create order', 'Send receipt', 'Emit order event', 'Update ledger', 'Notify finance',
    'Schedule capture', 'Capture funds', 'Reconcile', 'Mark paid', 'Close payment', 'Hand to fulfilment'],
  Fulfilment: ['Receive order', 'Allocate warehouse', 'Create pick list', 'Pick items', 'Scan items',
    'Pack parcel', 'Weigh parcel', 'Print label', 'Book carrier', 'Load truck', 'Hand over',
    'Track parcel', 'Out for delivery', 'Delivered', 'Proof of delivery', 'Close shipment',
    'Update order', 'Notify customer', 'Ask for review', 'Archive order', 'Report metrics'],
  Returns: ['Request return', 'Check policy', 'Issue label', 'Customer ships', 'Receive parcel',
    'Inspect item', 'Grade condition', 'Restock', 'Refurbish', 'Write off', 'Calculate refund',
    'Approve refund', 'Refund card', 'Notify customer ', 'Update stock', 'Update ledger ',
    'Close return', 'Log reason', 'Feed analytics', 'Review supplier', 'Done'],
};
const BIG_FLOW = (() => {
  const L = ['flowchart LR'];
  Object.entries(SECTIONS).forEach(([name, steps], s) => {
    L.push(`  subgraph ${name}`);
    steps.forEach((t, i) => { if (i) L.push(`    S${s}_${i - 1} --> S${s}_${i}[${t.trim()}]`); else L.push(`    S${s}_0[${t}]`); });
    L.push('  end');
    if (s) L.push(`  S${s - 1}_${SECTIONS[Object.keys(SECTIONS)[s - 1]].length - 1} --> S${s}_0`);
  });
  return L.join('\n');
})();

/** Paste text onto the canvas through the same `paste` event a real Ctrl+V fires. */
async function paste(cdp, text) {
  await cdp.eval(`(() => {
    const dt = new DataTransfer();
    dt.setData('text/plain', ${JSON.stringify(text)});
    document.querySelector('.canvas, svg') ?.focus?.();
    window.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    return true;
  })()`);
  await sleep(3500);
}

/** A fresh page, so a paste is the only thing on it. */
async function newPage(cdp, name) {
  await cdp.eval(`(() => { window.__editor.getState().addPage(${JSON.stringify(name)}); return true; })()`);
  await sleep(600);
}

async function fitAndDeselect(cdp) {
  await key(cdp, { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await key(cdp, { key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, modifiers: 10, text: 'f' });
  await sleep(900);
  await cdp.eval(`(() => { window.__editor.setState({ sel: { nodes: [], edges: [] } }); return true; })()`);
  await sleep(300);
}

const SHOTS = [
  { name: 'overview',        rail: 'Shapes',   inspector: true, do: fitAndDeselect },
  { name: 'shapes-panel',    rail: 'Shapes',   clip: LEFT },
  { name: 'stencils-panel',  rail: 'Stencils', clip: LEFT },
  { name: 'data-panel',      rail: 'Data',     clip: LEFT },
  { name: 'ai-panel',        rail: 'AI',       clip: LEFT },
  { name: 'copilot-panel',   rail: 'Shapes',   tab: 'Copilot', clip: RIGHT },
  { name: 'help-panel',      rail: 'Shapes',   clip: '.help-dialog', do: async (cdp) => {
    await key(cdp, { key: 'F1', code: 'F1', windowsVirtualKeyCode: 112 });
    await sleep(900);
  } },
  { name: 'export-dialog',   rail: 'Shapes',   clip: '[aria-label="Export options"]', do: async (cdp) => {
    await key(cdp, { key: 'E', code: 'KeyE', windowsVirtualKeyCode: 69, modifiers: 10 });
    await sleep(1500);
    // The badge field's placeholder is a classification marking from the
    // original customer build. A public picture must not show it, so the
    // fields are filled with neutral words, as a reader would.
    await cdp.eval(`(() => {
      const dlg = document.querySelector('[aria-label="Export options"]');
      const set = (el, v) => {
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      for (const el of dlg.querySelectorAll('input[placeholder], textarea[placeholder]')) {
        const ph = el.getAttribute('placeholder') || '';
        if (/CONFIDENTIAL/i.test(ph)) set(el, 'Draft');
        else if (/caps line/i.test(ph)) set(el, 'Reference architecture');
        else if (/footnote/i.test(ph)) set(el, 'Generated from the AWS three-tier template.');
      }
      return true;
    })()`);
    await sleep(800);
    const leak = await cdp.eval(`document.querySelector('[aria-label="Export options"]').innerText + [...document.querySelectorAll('[aria-label="Export options"] [placeholder]')].map(e => e.value ? '' : e.placeholder).join(' ')`);
    if (/CONFIDENTIAL|io[t]ec/i.test(leak)) throw new Error('the export dialog still shows a classification marking');
  } },
  // the pasted pages come last: each adds a page and leaves it showing
  { name: 'mermaid-paste',   rail: 'Shapes', do: async (cdp) => {
    await newPage(cdp, 'Pasted Mermaid');
    await paste(cdp, CLOUD_FLOW);
    await fitAndDeselect(cdp);
  } },
  { name: 'split-offer',     rail: 'Shapes', do: async (cdp) => {
    await newPage(cdp, 'Order platform');
    await paste(cdp, BIG_FLOW);
    await fitAndDeselect(cdp);
    const offered = await cdp.eval(`!!document.querySelector('.st-toast-action')`);
    if (!offered) throw new Error('no split offer after pasting a large sectioned chart');
  } },
  { name: 'overview-page',   rail: 'Shapes', do: async (cdp) => {
    // the toast's button is gone by now (any key dismisses it); the same command is in the palette
    await key(cdp, { key: 'k', code: 'KeyK', windowsVirtualKeyCode: 75, modifiers: 2 });
    await sleep(500);
    await cdp.send('Input.insertText', { text: 'Split into overview' });
    await sleep(600);
    await key(cdp, { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await sleep(4000);
    await fitAndDeselect(cdp);
  } },
];

// ───────────────────────────────────────────── run

async function main() {
  if (!CHROME) {
    console.error('docs-site/shots: no Chromium found. Set CHROME_PATH.');
    process.exit(1);
  }
  if (!existsSync(APP)) {
    console.error(`docs-site/shots: ${path.relative(ROOT, APP)} is missing.`);
    console.error('Build it first:  npm run build:single:clean');
    process.exit(1);
  }
  mkdirSync(OUT, { recursive: true });

  // serve the single-file build; file:// would block the fetches it makes
  // Serve the whole build directory: the single file now loads its layout
  // worker as a sibling script, and answering that request with the HTML page
  // would leave every import without its layout.
  const DIST = path.dirname(APP);
  const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.svg': 'image/svg+xml',
    '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
  const server = createServer((req, res) => {
    const want = decodeURIComponent((req.url || '/').split('?')[0]);
    const file = path.join(DIST, path.normalize(want === '/' ? '/index.html' : want));
    const ok = file.startsWith(DIST) && existsSync(file) && !file.endsWith(path.sep);
    const body = readFileSync(ok ? file : APP);
    res.writeHead(200, { 'content-type': TYPES[path.extname(ok ? file : APP)] ?? 'application/octet-stream' });
    res.end(body);
  }).listen(PORT);

  // A reused profile is a leak waiting to happen: the first run of this script
  // connected to a model server on the machine, the app saved that choice to
  // localStorage, and the next run screenshotted the operator's own model name
  // into the documentation. Every run starts from nothing.
  const PROFILE = '/tmp/plota-shots-profile';
  rmSync(PROFILE, { recursive: true, force: true });

  const chrome = spawn(CHROME, [
    '--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars',
    '--force-device-scale-factor=2',
    `--window-size=${WIDTH},${HEIGHT}`,
    `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${PROFILE}`,
    'about:blank',
  ], { stdio: 'ignore' });

  const done = [];
  const failed = [];
  let cdp;
  try {
    // wait for the debugging endpoint
    let target = null;
    for (let i = 0; i < 60 && !target; i++) {
      await sleep(250);
      try {
        const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
        target = list.find((t) => t.type === 'page');
      } catch { /* not up yet */ }
    }
    if (!target) throw new Error('Chromium did not expose a debugging target');

    cdp = await Cdp.attach(target.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    // Whoever runs this may have a model server on this machine, and the first
    // copilot screenshot taken here proved why that matters: it published the
    // operator's own model name into the documentation. The shots must show
    // what a reader sees on a clean machine, so the daemon ports are blocked.
    await cdp.send('Network.setBlockedURLs', {
      urls: ['*:11434/*', '*:11435/*', '*:1234/*', '*api.anthropic.com*',
             '*api.openai.com*', '*api.groq.com*', '*generativelanguage.googleapis.com*'],
    });
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: WIDTH, height: HEIGHT, deviceScaleFactor: 2, mobile: false,
    });

    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      const ready = await cdp.eval(`!!document.querySelector('.toolbar')`);
      if (ready) break;
    }
    // …and clear anything the app persisted, then start over from that clean
    // state. The fresh profile should make this redundant; it is here because
    // "should" is not the standard for something that publishes pictures.
    await cdp.eval('localStorage.clear(); sessionStorage.clear(); true');
    await cdp.send('Page.reload', { ignoreCache: true });
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      const ready = await cdp.eval(`!!document.querySelector('.toolbar')`);
      if (ready) break;
    }
    await sleep(1500);

    const leftOver = await cdp.eval('Object.keys(localStorage).join(",")');
    if (leftOver) console.warn(`docs-site/shots: storage not empty after reload: ${leftOver}`);

    await loadTemplate(cdp, TEMPLATE);
    const nodes = await cdp.eval(
      `(document.body.textContent.match(/(\\d+) nodes/) || [,'0'])[1]`);
    if (Number(nodes) < 5) {
      throw new Error(`the "${TEMPLATE}" template did not load (${nodes} nodes) — ` +
        'every shot would show an empty canvas, so nothing is written');
    }
    console.log(`docs-site/shots: loaded "${TEMPLATE}" — ${nodes} nodes`);
    await key(cdp, { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    // frame it: zoom to fit, then deselect so no handles are in the picture
    await key(cdp, {
      key: 'f', code: 'KeyF', windowsVirtualKeyCode: 70, modifiers: 10, text: 'f',
    });
    await sleep(900);

    for (const s of SHOTS) {
      try {
        await reset(cdp);
        if (s.rail) {
          const ok = await cdp.eval(`(() => {
            const b = [...document.querySelectorAll('button, [role="tab"]')]
              .find(e => (e.textContent || '').trim() === ${JSON.stringify(s.rail)});
            if (!b) return false; b.click(); return true;
          })()`);
          if (!ok) throw new Error(`no rail button "${s.rail}"`);
          await sleep(700);
        }
        // the right rail (inspector) is collapsed by default; open it only where asked,
        // and close it everywhere else so one shot cannot leak into the next
        await cdp.eval(`(() => {
          const want = ${JSON.stringify(!!(s.inspector || s.tab))};
          const expand = document.querySelector('[title^="Expand inspector"]');
          const collapse = document.querySelector('[title^="Collapse inspector"]');
          if (want && expand) expand.click();
          if (!want && collapse) collapse.click();
          return true;
        })()`);
        await sleep(500);
        if (s.tab) {
          const ok = await cdp.eval(`(() => {
            const b = [...document.querySelectorAll('button, [role="tab"]')]
              .find(e => (e.textContent || '').trim() === ${JSON.stringify(s.tab)});
            if (!b) return false; b.click(); return true;
          })()`);
          if (!ok) throw new Error(`no tab "${s.tab}"`);
          await sleep(700);
        }
        if (s.do) await s.do(cdp);
        await sleep(400);
        done.push(await shot(cdp, s.name, s.clip));
      } catch (err) {
        failed.push(`${s.name}: ${err.message}`);
      }
    }
  } finally {
    cdp?.close();
    chrome.kill();
    server.close();
  }

  console.log(`docs-site/shots: ${done.length} captured → docs-site/shots/`);
  if (done.length) console.log('  ' + done.join(', '));
  for (const f of failed) console.warn(`docs-site/shots: skipped ${f}`);
}

main().catch((e) => { console.error('docs-site/shots:', e.message); process.exit(1); });
