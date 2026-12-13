// End-to-end smoke test. Loads the site the way production does (through the
// micro-react WASM runtime), on a desktop and a phone viewport, and
// fails on anything the runtime reports:
//   - "[micro-react] ..." console errors (e.g. unbalanced '{' hole)
//   - uncaught page errors
//   - horizontal overflow on phones
// Then opens the Document viewer with the bundled samples and checks that
// maths, diagrams and LaTeX actually render.
//
//   node scripts/serve.mjs 4173 &  node tests/e2e/smoke.mjs
import { readFileSync } from 'node:fs';
import { chromium, devices } from 'playwright';

const BASE = process.env.BASE_URL || 'http://localhost:4173';
const ROUTES = ['/', '/document', '/dice', '/weather', '/extra', '/links', '/subnet', '/code', '/video',
  '/navigator', '/animation', '/urltable', '/test3d', '/no-such-page'];
const showcase = readFileSync(new URL('../../samples/showcase.md', import.meta.url));
const paper = readFileSync(new URL('../../samples/paper.tex', import.meta.url));

const failures = [];
const fail = (where, msg) => { failures.push(where + ': ' + msg); console.log('  FAIL ' + where + ': ' + msg); };

// Errors from third-party CDNs that do not say anything about this repo.
const IGNORED = [/darkreader/i, /favicon/i, /wttr\.in/i, /Failed to load resource/i];

async function watch(page, label) {
  page.on('pageerror', (e) => { if (!IGNORED.some((r) => r.test(String(e)))) fail(label, 'page error: ' + e.message); });
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const t = m.text();
    if (/\[micro-react\]/.test(t) || (!IGNORED.some((r) => r.test(t)) && /uncaught|unbalanced|SyntaxError|TypeError|ReferenceError/i.test(t))) fail(label, 'console: ' + t);
  });
}

async function noHorizontalOverflow(page, label) {
  const o = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
  if (o.sw > o.iw + 1) fail(label, 'horizontal overflow: page is ' + o.sw + 'px wide on a ' + o.iw + 'px screen');
}

async function run(name, contextOptions) {
  console.log('\n== ' + name + ' ==');
  const browser = await chromium.launch();
  const context = await browser.newContext(contextOptions);
  const mobile = !!contextOptions.isMobile;

  for (const route of ROUTES) {
    const label = name + ' ' + route;
    const page = await context.newPage();
    await watch(page, label);
    await page.goto(BASE + route, { waitUntil: 'load' });
    try {
      await page.waitForSelector('#root > *', { timeout: 30000 });
      await page.waitForTimeout(route === '/' ? 500 : 1500); // let lazy pages and Suspense settle
    } catch {
      fail(label, 'nothing rendered inside #root');
    }
    if (mobile) await noHorizontalOverflow(page, label);
    console.log('  ok   ' + route);
    await page.close();
  }

  // ── Document viewer ──
  const label = name + ' /document (files)';
  const page = await context.newPage();
  await watch(page, label);
  await page.goto(BASE + '/document', { waitUntil: 'load' });
  await page.waitForSelector('#filePicker', { state: 'attached', timeout: 30000 });

  await page.setInputFiles('#filePicker', { name: 'showcase.md', mimeType: 'text/markdown', buffer: showcase });
  try {
    await page.waitForSelector('.md-render .katex', { timeout: 45000 });
    await page.waitForSelector('.md-mermaid-done svg', { timeout: 45000 });
    const counts = await page.evaluate(() => ({
      math: document.querySelectorAll('.md-render .katex').length,
      callouts: document.querySelectorAll('.md-callout').length,
      footnotes: document.querySelectorAll('.md-footnotes li').length,
      tables: document.querySelectorAll('.md-render table').length,
      toc: document.querySelectorAll('.md-toc a').length,
      // "alignAttr=computedTextAlign" per aligned cell: the showcase table
      // is left/centre/right, and CSS once flattened all of it to left.
      aligns: Array.from(document.querySelectorAll('.md-render th[align], .md-render td[align]'))
        .map((c) => c.getAttribute('align') + '=' + getComputedStyle(c).textAlign),
    }));
    if (counts.math < 5) fail(label, 'expected at least 5 rendered formulas, got ' + counts.math);
    if (counts.callouts < 3) fail(label, 'expected callouts, got ' + counts.callouts);
    if (counts.footnotes !== 2) fail(label, 'expected 2 footnotes, got ' + counts.footnotes);
    if (counts.tables < 2) fail(label, 'expected 2+ tables, got ' + counts.tables);
    if (counts.toc < 5) fail(label, 'expected a table of contents, got ' + counts.toc + ' links');
    const badAligns = counts.aligns.filter((a) => a.split('=')[0] !== a.split('=')[1]);
    if (!counts.aligns.includes('center=center') || !counts.aligns.includes('right=right') || badAligns.length) {
      fail(label, 'table column alignment not honoured: ' + JSON.stringify(counts.aligns));
    }
    console.log('  ok   markdown showcase ' + JSON.stringify(counts));
  } catch (e) {
    fail(label, 'markdown showcase did not render: ' + e.message.split('\n')[0]);
  }
  if (mobile) await noHorizontalOverflow(page, label + ' markdown');

  await page.setInputFiles('#filePicker', { name: 'paper.tex', mimeType: 'application/x-tex', buffer: paper });
  try {
    await page.waitForFunction(() => document.querySelector('#fileType')?.textContent === 'TEX', null, { timeout: 15000 });
    await page.waitForSelector('.md-render .katex', { timeout: 45000 });
    const h = await page.textContent('.md-render h1');
    if (!/Heat Equation/.test(h || '')) fail(label, 'LaTeX title missing, got: ' + h);
    else console.log('  ok   LaTeX paper');
  } catch (e) {
    fail(label, 'LaTeX paper did not render: ' + e.message.split('\n')[0]);
  }
  if (mobile) await noHorizontalOverflow(page, label + ' latex');

  // The New menu must stay on screen (it used to hang off the right edge on phones).
  await page.click('#newBtn');
  const box = await page.locator('.toolbar-menu-list').boundingBox();
  const vw = page.viewportSize().width;
  if (!box || box.x < -1 || box.x + box.width > vw + 1) fail(label, 'New menu is outside the screen: ' + JSON.stringify(box));
  else console.log('  ok   New menu fits the screen');

  await browser.close();
}

await run('desktop', { viewport: { width: 1280, height: 800 } });
await run('phone', { ...devices['iPhone 13'], defaultBrowserType: undefined });

console.log(failures.length ? '\n' + failures.length + ' failure(s):\n - ' + failures.join('\n - ') : '\nAll smoke checks passed.');
process.exit(failures.length ? 1 : 0);
