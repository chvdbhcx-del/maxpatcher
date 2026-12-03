// Usage: node tools/preview/shoot.mjs <outdir> [scenario...]
// Renders the Hivo Max window (rail + account page / settings) with mocked IPC and demo data.
import { createRequire } from 'node:module'; const { chromium } = createRequire(import.meta.url)('playwright'); import { serve } from './serve.mjs'; import fs from 'node:fs';
const out = process.argv[2] || 'shots'; fs.mkdirSync(out, { recursive: true });
const ALL = {
  'main-light': { s: 'main', scheme: 'light' }, 'main-dark': { s: 'main', scheme: 'dark' },
  'settings-light': { s: 'settings', scheme: 'light' }, 'settings-dark': { s: 'settings', scheme: 'dark' },
  'settings-scrolled': { s: 'settings', scheme: 'light', scroll: 9999 },
  'update-light': { s: 'main-update', scheme: 'light' }, 'settings-update': { s: 'settings-update', scheme: 'dark' },
  'many-dark': { s: 'many', scheme: 'dark' }, 'one-light': { s: 'one', scheme: 'light' },
  'empty-dark': { s: 'empty', scheme: 'dark' },
  'small-light': { s: 'main', scheme: 'light', w: 600, h: 440 }, 'small-settings': { s: 'settings', scheme: 'light', w: 600, h: 440 },
  'hover-rail': { s: 'main', scheme: 'dark', hover: 'rail:.acct[data-id=a3]' },
  'focus-keyboard': { s: 'settings', scheme: 'light', tabs: 6 },
};
const pick = process.argv.slice(3).length ? process.argv.slice(3) : Object.keys(ALL);
const srv = await serve(); const port = srv.address().port;
const browser = await chromium.launch();
for (const name of pick) {
  const c = ALL[name];
  const ctx = await browser.newContext({ viewport: { width: c.w || 1280, height: c.h || 820 }, colorScheme: c.scheme, deviceScaleFactor: 1, reducedMotion: 'reduce', locale: 'ru-RU' });
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(String(e))); page.on('console', (m) => m.type() === 'error' && errs.push(m.text()));
  await page.goto(`http://127.0.0.1:${port}/?s=${c.s}`); await page.waitForTimeout(700);
  if (c.scroll) await page.frameLocator('#pane').locator('#page').evaluate((el, y) => el.scrollTo(0, y), c.scroll);
  if (c.hover) { const [fr, sel] = c.hover.split(':'); await page.frameLocator('#' + fr).locator(sel).hover(); await page.waitForTimeout(400); }
  if (c.tabs) { await page.frameLocator('#pane').locator('body').click({ position: { x: 5, y: 5 } }); for (let i = 0; i < c.tabs; i++) await page.keyboard.press('Tab'); await page.waitForTimeout(200); }
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/${name}.png` });
  if (errs.length) console.log(name, 'ERRORS:', errs.join(' | '));
  await ctx.close();
}
await browser.close(); srv.close(); console.log('ok', pick.length, '->', out);
