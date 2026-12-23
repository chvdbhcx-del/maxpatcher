// «Все чаты» and «Входящие» (ui/inbox.js): a right click on a chat gives it a status.
// Run: NODE_PATH=$(npm root -g) node tools/preview/inbox-menu-test.mjs
import { createRequire } from 'node:module';
import { serve } from './serve.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
let failed = 0;
const check = (name, ok, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` — got ${JSON.stringify(got)}`}`); if (!ok) failed++; };
const srv = await serve();
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 }, locale: 'ru-RU', deviceScaleFactor: process.env.SHOT ? 2 : 1 })).newPage();
page.on('pageerror', (e) => check('no page errors', false, String(e)));
await page.goto(`http://127.0.0.1:${srv.address().port}/?s=inpage-inall`); await page.waitForTimeout(900);
const f = page.frameLocator('#pane');
const row = f.locator('.in-item', { hasText: 'Мама' }); const menu = f.locator('.in-menu');
const acts = () => page.evaluate(() => (window.__HV.acts || []).map((a) => `${a.account} ${a.chats[0].key} ${a.act}`));
await row.locator('.in-row').click({ button: 'right' });
check('the menu has every status', /Срочно[\s\S]*Готово/.test(await menu.innerText()), await menu.innerText());
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
await menu.locator('text=В работе').click();
check('the page of the account gets it', (await acts()).join() === 'a2 k4 status:work', await acts());
check('the row shows it at once', /В работе/.test(await row.innerText()), await row.innerText());
await row.locator('.in-row').click({ button: 'right' });
check('the menu ticks it', (await menu.locator('[aria-checked=true]').innerText()) === 'В работе');
await page.keyboard.press('Escape');
check('Escape closes the menu only', (await menu.count()) === 0 && await row.isVisible());
await row.locator('.in-row').click({ button: 'right' });
await menu.locator('text=Убрать статус').click();
check('and takes it off', (await acts()).pop() === 'a2 k4 status:' && !/В работе/.test(await row.innerText()), await acts());
await row.hover(); await row.locator('[data-act=status]').click();
check('«Статус» on the row opens the same menu', await menu.isVisible());
await page.mouse.click(700, 10);
check('a press elsewhere closes it', (await menu.count()) === 0);
await browser.close(); srv.close();
process.exit(failed ? 1 : 0);
