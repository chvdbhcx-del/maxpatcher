// Метки, статусы и заметки (src/labels.js) on the demo page: namesakes, keyboard, clicks inside the menus.
// Run: NODE_PATH=$(npm root -g) node tools/preview/labels-test.mjs
import { createRequire } from 'node:module';
import { serve } from './serve.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
let failed = 0;
const check = (name, ok, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` — got ${JSON.stringify(got)}`}`); if (!ok) failed++; };
const srv = await serve();
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 }, locale: 'ru-RU' })).newPage();
const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
await page.goto(`http://127.0.0.1:${srv.address().port}/?s=main`);
await page.waitForTimeout(900);
const f = page.frames().find((x) => x.url().includes('demo.html'));
const chips = () => f.evaluate(() => document.querySelectorAll('#hv-lb-list > div').length);
const scan = (name) => f.evaluate((n) => window.__hvInboxScan().filter((r) => r.name === n).map((r) => r.status), name);

const before = await chips();
check('marked chats have chips', before >= 3, before);
check('a marked chat keeps its status in «Входящие»', (await scan('Ирина Соколова')).includes('new'), await scan('Ирина Соколова'));
// another person with the same name comes into the list
await f.evaluate(() => {
  const row = [...document.querySelectorAll('.chat')].find((r) => r.querySelector('.nm').textContent.trim() === 'Ирина Соколова');
  const twin = row.cloneNode(true); twin.classList.remove('on'); row.after(twin);
});
await page.waitForTimeout(5200);
check('namesakes: neither row shows the marks of the other', (await chips()) === before - 1, await chips());
check('namesakes: opening by the name alone is refused', (await f.evaluate(() => window.__hvOpenChat('n:Ирина Соколова'))) === false);

// keyboard: Enter opens the status menu, arrows move, Enter chooses, Escape closes and gives the focus back
const status = f.locator('#hv-lb [role=button]').first();
await status.focus();
await page.keyboard.press('Enter');
check('Enter opens the menu on its first line', (await f.evaluate(() => document.activeElement.getAttribute('role'))) === 'menuitemcheckbox');
await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
check('arrows move', (await f.evaluate(() => document.activeElement.textContent)) === 'Ждёт клиента', await f.evaluate(() => document.activeElement.textContent));
await page.keyboard.press('Enter'); await page.waitForTimeout(500);
check('Enter chooses', (await f.locator('#hv-lb [role=button]').first().textContent()).includes('Ждёт клиента'));
await f.locator('#hv-lb [role=button]').first().focus();
await page.keyboard.press('Enter'); await page.keyboard.press('Escape'); await page.waitForTimeout(300);
check('Escape closes and gives the focus back', await f.evaluate(() => !document.querySelector('body > [role=menu]') && document.activeElement.closest('#hv-lb') !== null));

// a click into the field of an open menu does not close it
await f.locator('#hv-lb button', { hasText: '+ Метка' }).click();
await f.locator('body > [role=dialog] input').click();
await page.keyboard.type('Новинка'); await page.keyboard.press('Enter'); await page.waitForTimeout(300);
check('a new label from the menu', await f.evaluate(() => window.__hvMeta().labels.some((l) => l.name === 'Новинка')));
check('the menu stays open and in place for the next one', await f.evaluate(() => { const d = document.querySelector('body > [role=dialog]'); return !!d && d.getBoundingClientRect().left > 200; }));
// «Входящие» show the time from the row, not a made-up one
const t = await f.evaluate(() => { const r = window.__hvInboxScan().find((x) => x.name === 'Поддержка'); return new Date(r.t * 1000).toDateString() === new Date(Date.now() - 864e5).toDateString(); });
check('«вчера» in the list is yesterday in «Входящие»', t);
// a very narrow chat: the strip is one row that a mouse scrolls with its wheel and by pulling; a pull opens nothing
await page.keyboard.press('Escape');
await page.setViewportSize({ width: 600, height: 560 });
await f.waitForSelector('#hv-lb [data-lane]', { timeout: 8000 });
const seen = [];
for (let i = 0; i < 5; i++) { await page.waitForTimeout(800); seen.push(await f.evaluate(() => { const l = document.querySelector('#hv-lb'); return `${!!l.querySelector('[data-lane]')} ${l.offsetWidth} ${l.previousElementSibling.offsetWidth}`; })); }
check('a narrow window: one steady row', new Set(seen).size === 1 && seen[0].startsWith('true'), seen);
const lane = f.locator('#hv-lb [data-lane]');
const laneLeft = () => lane.evaluate((e) => Math.round(e.scrollLeft));
const popped = () => f.evaluate(() => !!document.querySelector('body > [role=menu], body > [role=dialog]'));
const lb = await lane.boundingBox(); const ly = lb.y + lb.height / 2;
await page.mouse.move(lb.x + 30, ly); await page.mouse.wheel(0, 60); await page.waitForTimeout(200);
check('the wheel scrolls the strip', (await laneLeft()) === 60, await laneLeft());
await page.mouse.move(lb.x + 70, ly); await page.mouse.down(); await page.mouse.move(lb.x + 30, ly, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(300);
check('a pull scrolls the strip', Math.abs((await laneLeft()) - 100) <= 1, await laneLeft());
check('a pull opens no menu', !(await popped()), true);
await page.waitForTimeout(1700);
check('a redraw leaves the strip where it was', Math.abs((await laneLeft()) - 100) <= 1, await laneLeft());
await lane.evaluate((e) => { e.scrollLeft = 0; });
await page.mouse.click(lb.x + 40, ly); await page.waitForTimeout(300);
check('a click on the status still opens its menu', await popped(), false);
await page.keyboard.press('Escape');

// «Изменить статусы»: rename, add, delete, save; the chats and «Входящие» follow; an older list changes nothing
await page.setViewportSize({ width: 1280, height: 820 }); await page.waitForTimeout(600);
const openEditor = async () => {
  await f.locator('#hv-lb [role=button], #hv-lb button').first().focus(); await page.keyboard.press('Enter');
  await f.locator('body > [role=menu] >> text=Изменить статусы…').click();
  await f.waitForSelector('body > [role=dialog][aria-label=Статусы]');
};
const names = () => f.evaluate(() => (window.__hvMeta().statuses || []).map((x) => x.name));
await openEditor();
await f.locator('[aria-label=Статусы] input').nth(0).fill('Лид');
await f.locator('[aria-label=Статусы] button', { hasText: '+ Статус' }).click(); await page.waitForTimeout(200);
await page.keyboard.type('Думает');
await f.locator('[aria-label=Статусы] button[title=Удалить]').nth(2).click();
if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
await f.locator('[aria-label=Статусы] button', { hasText: 'Сохранить' }).click(); await page.waitForTimeout(500);
check('statuses: renamed, deleted, a new one before «Готово»', (await names()).join() === 'Лид,Открыт,Ждёт клиента,Думает,Готово', await names());
const lead = await f.evaluate(() => window.__hvInboxScan().find((r) => r.status === 'wait'));
check('statuses: «Входящие» get the name, colour and place', !!lead && lead.sn === 'Ждёт клиента' && lead.sc === '#8e24aa' && lead.si === 2, lead);
check('statuses: a chat with a deleted one has none', await f.evaluate(() => window.__hvInboxScan().every((r) => r.status !== 'work')));
await f.evaluate(() => { window.__hvStatusesSet([{ id: 'new', name: 'Старое', color: '#1e88e5' }], 1); });
check('statuses: an older list from another account is ignored', (await names())[0] === 'Лид', await names());
await f.evaluate(() => { window.__hvStatusesSet([{ id: 'new', name: 'Свежее', color: '#1e88e5' }, { id: '<b>', name: 'x', color: 'red' }], Date.now() + 1000); });
check('statuses: a newer one is taken, cleaned', (await names()).join() === 'Свежее', await names());
// «Отложить на 1 ч» and «Прочитано» of «Входящие»
const one = () => f.evaluate(() => { const r = window.__hvInboxScan().find((x) => x.unread && x.w); return r && { key: r.key, name: r.name }; });
const rowIs = (k) => f.evaluate((key) => { const r = window.__hvInboxScan().find((x) => x.key === key); return r && { w: r.w, z: r.z, unread: r.unread, rem: r.rem > Date.now() }; }, k);
const chat = await one();
await f.evaluate((c) => window.__hvChatsAct([c], 'later'), chat);
check('put off: leaves «Входящие», keeps its reminder', JSON.stringify([(await rowIs(chat.key)).w, (await rowIs(chat.key)).z, (await rowIs(chat.key)).rem]) === '[false,true,true]', await rowIs(chat.key));
await f.evaluate((c) => { const m = window.__hvMeta(); const k = Object.keys(m.chats).find((x) => m.chats[x].remind && m.chats[x].remind.z); m.chats[k].remind.at = Date.now() - 1000; }, chat);
check('its hour is over: back in «Входящие»', (await rowIs(chat.key)).w === true && (await rowIs(chat.key)).z === false, await rowIs(chat.key));
await f.evaluate((c) => window.__hvChatsAct([c], 'read'), chat); await page.waitForTimeout(500);
check('read: no counter, no reminder left', await f.evaluate((k) => { const r = window.__hvInboxScan().find((x) => x.key === k); return !r || (!r.unread && !r.rem); }, chat.key), await rowIs(chat.key));
check('no errors on the page', !errs.length, errs);

await browser.close(); srv.close();
process.exit(failed ? 1 : 0);
