// any Playwright install: PLAYWRIGHT=/path/to/node_modules/playwright
const { chromium } = require(process.env.PLAYWRIGHT ?? 'playwright');
const D = process.argv[2];
(async () => {
  const b = await chromium.launch({ chromiumSandbox: false });
  const p = await b.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1.5 });
  for (const t of ['midnight', 'studio', 'paper']) {
    await p.goto('file://' + D + '/' + t + '.html'); await p.waitForTimeout(1500);
    await p.addStyleTag({content:'*{animation:none!important;transition:none!important}'});
    const slides = await p.$$('.slide');
    console.log(t, slides.length, JSON.stringify(await slides[0].boundingBox()));
    for (let i = 0; i < slides.length; i++) { const v = await p.$(`.slide:nth-of-type(${i+1}) > svg`); await v.screenshot({ path: `${D}/${t}-${i + 1}.png` }); await p.keyboard.press("ArrowRight"); await p.waitForTimeout(1600); }
  }
  await b.close();
})();
