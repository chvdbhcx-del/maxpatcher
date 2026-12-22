// Вкладки статусов над списком чатов (src/labels.js) on the demo page: choosing, counters, mouse, keyboard.
// Run: NODE_PATH=$(npm root -g) node tools/preview/tabs-test.mjs [папка для снимков]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import { serve } from './serve.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2]; if (out) fs.mkdirSync(out, { recursive: true });
let failed = 0;
const check = (name, ok, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` — got ${JSON.stringify(got)}`}`); if (!ok) failed++; };
const srv = await serve();
const browser = await chromium.launch();
const errs = [];
const open = async (colorScheme, width = 1280, height = 820) => {
  const page = await (await browser.newContext({ viewport: { width, height }, locale: 'ru-RU', colorScheme, deviceScaleFactor: out ? 2 : 1 })).newPage();
  page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto(`http://127.0.0.1:${srv.address().port}/?s=main`);
  await page.waitForTimeout(900);
  return { page, f: page.frames().find((x) => x.url().includes('demo.html')) };
};
const { page, f } = await open('light'); page.setDefaultTimeout(5000);
const tabs = () => f.evaluate(() => [...document.querySelectorAll('#hv-tabs [role=tab]')].map((b) => b.dataset.tab));
const on = () => f.evaluate(() => document.querySelector('#hv-tabs [aria-selected=true]').dataset.tab);
// the names of our own list (one tab's chats), top to bottom
const own = () => f.evaluate(() => { const b = document.querySelector('#hv-sort .hv-sl, #hv-lb-own'); return b && [...b.children].map((r) => r.children[1] && r.children[1].querySelector('span').textContent); });
const settle = () => page.waitForTimeout(400);
const shot = async (p, name) => { if (out) await p.screenshot({ path: `${out}/${name}.png` }); };
const all = await tabs();
check('«Все» first, then a tab for each status in use', all[0] === 'all' && ['s:new', 's:work', 's:wait', 's:done'].every((t) => all.includes(t)), all);
const place = () => f.evaluate(() => { const t = document.querySelector('#hv-tabs').getBoundingClientRect(); const l = document.querySelector('#list').getBoundingClientRect(); return [t.height, l.top - t.bottom, l.bottom - innerHeight]; });
check('the row stands right above the list and the list ends where it did', (([h, gap, end]) => h === 41 && Math.abs(gap) < 1 && Math.abs(end) < 1)(await place()), await place());
await shot(page, 'tabs-all-light');

await f.click('#hv-tabs [data-tab="s:wait"]'); await settle();
check('a status shows only its chats', JSON.stringify(await own()) === '["Олег Р."]', await own());
await shot(page, 'tabs-status-light');
await f.evaluate(() => { const b = document.querySelector('#hv-sort .hv-sl, #hv-lb-own'); b.children[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 })); b.children[0].click(); }); await page.waitForTimeout(500);
check('a click opens the chat', (await f.textContent('#head b')) === 'Олег Р.', await f.textContent('#head b'));
check('the tab stays after that', (await on()) === 's:wait' && (await own()).length === 1);

// the status of the open chat is changed: it leaves the tab, the empty tab says so and goes when another is chosen
await f.locator('#hv-lb [role=button]').first().click();
await f.locator('body > [role=menu] [role=menuitemcheckbox]', { hasText: 'В работе' }).click(); await settle();
check('a chat whose status changed leaves the tab', (await own())[0] == null, await own());
check('an empty tab says so', /Чатов с этим статусом нет/.test(await f.evaluate(() => document.querySelector('#hv-sort .hv-sl, #hv-lb-own').textContent)));
await f.click('#hv-tabs [data-tab="s:work"]'); await settle();
check('it is in the tab of its new status', (await own()).slice().sort().join() === ['Клиенты VIP', 'Олег Р.'].sort().join(), await own());
check('a status nobody has leaves the row', !(await tabs()).includes('s:wait'), await tabs());
check('the counter of a tab', (await f.evaluate(() => document.querySelector('#hv-tabs [data-tab="s:work"]').lastElementChild.textContent)) !== '');

// keyboard
await f.focus('#hv-tabs [aria-selected=true]'); await page.keyboard.press('ArrowRight'); await settle();
check('→ goes to the next tab with the focus', (await on()) !== 's:work' && await f.evaluate(() => document.activeElement.getAttribute('aria-selected') === 'true'), await on());

// the mouse: the wheel and a pull scroll the row, a pull chooses nothing
await f.click('#hv-tabs [data-tab="all"]'); await settle();
await f.evaluate(() => { document.querySelector('aside').style.cssText = 'width:215px;min-width:0'; dispatchEvent(new Event('resize')); }); await settle();
const box = await (await f.$('#hv-tabs')).boundingBox(); const y = box.y + 20;
const left = () => f.evaluate(() => Math.round(document.querySelector('#hv-tabs').scrollLeft));
const from = await left();
await page.mouse.move(box.x + 150, y); await page.mouse.wheel(0, 60); await settle();
check('the wheel scrolls the row', (await left()) >= from + 30, [from, await left()]);
const wheeled = await left();
await page.mouse.down(); await page.mouse.move(box.x + 100, y, { steps: 6 }); await page.mouse.up(); await settle();
check('a pull scrolls it and chooses nothing', (await left()) > wheeled + 30 && (await on()) === 'all', [await left(), await on()]);
await f.evaluate(() => { document.querySelector('aside').style.cssText = ''; dispatchEvent(new Event('resize')); });

// kept over a restart of the page
await f.click('#hv-tabs [data-tab="s:done"]'); await settle();
await f.evaluate(() => location.reload()); await page.waitForTimeout(1200);
const g = page.frames().find((x) => x.url().includes('demo.html'));
check('the tab is kept over a reload', (await g.evaluate(() => document.querySelector('#hv-tabs [aria-selected=true]').dataset.tab)) === 's:done');

const dark = await open('dark'); await dark.f.click('#hv-tabs [data-tab="s:work"]'); await dark.page.waitForTimeout(400);
await shot(dark.page, 'tabs-status-dark');
check('no errors on the page', !errs.length, errs);
await browser.close(); srv.close();
process.exit(failed ? 1 : 0);
