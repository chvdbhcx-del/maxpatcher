// «Автоответы» → «Обычные» (ui/night.js, the mode choice in ui/autoreply.js), clicked as a user does.
// Usage: NODE_PATH=$(npm root -g) node tools/preview/night-test.mjs
import { createRequire } from 'node:module'; const { chromium } = createRequire(import.meta.url)('playwright'); import { serve } from './serve.mjs';
const srv = await serve(); const browser = await chromium.launch(); let bad = 0;
const check = (name, ok, got) => { console.log((ok ? 'ok  ' : 'FAIL') + ' ' + name + (ok ? '' : ' — ' + JSON.stringify(got))); if (!ok) bad++; };
const open = async (s) => {
  const page = await browser.newPage({ reducedMotion: 'reduce', locale: 'ru-RU' });
  page.on('pageerror', (e) => check('no page error', false, String(e)));
  await page.goto(`http://127.0.0.1:${srv.address().port}/?s=${s}`); await page.waitForTimeout(700);
  const f = page.frames().find((x) => x.url().includes('settings.html'));
  return { page, f, night: () => page.evaluate(() => window.__HV.ai.night), on: (sel) => f.locator(sel).evaluate((e) => e.getAttribute('aria-checked') === 'true') };
};
{
  const { page, f, night, on } = await open('aipage-aioff');
  check('opens on «Обычные»', await on('#arMode [data-mode=plain]') && await f.locator('#arPanePlain').isVisible() && !await f.locator('#arPaneAi').isVisible());
  await f.locator('#nOn + i').click(); await page.waitForTimeout(200);
  let n = await night();
  check('switched on: every account is in', n.enabled && n.accounts.length === 5, n);
  await f.locator('#nWhen [data-when=always]').click(); await page.waitForTimeout(200);
  n = await night();
  check('«Круглосуточно»: all day, a text without hours', n.from === n.to && !/\{/.test(n.text), n);
  check('the hours are hidden', !await f.locator('#nHours').isVisible());
  await f.locator('#nWhen [data-when=always]').press('ArrowLeft'); await page.waitForTimeout(200);
  n = await night();
  check('back «По времени» with the arrow key: the hours return', n.from === '19:00' && n.to === '09:00' && n.text.includes('{до}'), n);
  await f.locator('#nFrom').fill('18:30'); await f.locator('#nFrom').press('Tab'); await page.waitForTimeout(100);
  await f.locator('#nWhen [data-when=always]').click(); await page.waitForTimeout(200);
  await f.locator('#nText').fill('Ответим после {до}'); await f.locator('#nText').press('Tab'); await page.waitForTimeout(100);
  check('{до} in a round-the-clock text: a warning', /уберите/.test(await f.locator('#nHelp').textContent()));
  await f.locator('#nWhen [data-when=hours]').click(); await page.waitForTimeout(200);
  n = await night();
  check('own hours and own text are kept', n.from === '18:30' && n.text === 'Ответим после {до}', n);
  await f.locator('#nOn + i').click(); await page.waitForTimeout(200);
  await f.locator('#nAccounts .ai-acc[data-id=a2] .ai-sw i').click(); await page.waitForTimeout(200);
  n = await night();
  check('an account switched on while all is off starts the reply only there', n.enabled && n.accounts.join() === 'a2', n);
  await f.locator('#arMode [data-mode=ai]').click();
  check('«ИИ» shows the AI settings', await f.locator('#aiKey').isVisible() && !await f.locator('#nText').isVisible());
  await page.close();
}
{
  const { page, on } = await open('aipage');
  check('only the AI is on: opens on «ИИ»', await on('#arMode [data-mode=ai]'));
  await page.close();
}
await browser.close(); srv.close(); process.exit(bad ? 1 : 0);
