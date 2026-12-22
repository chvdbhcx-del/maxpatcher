// Автоповтор on the demo page: which chats src/repeat.js takes as new after the switch.
// Run: node hivomax/tools/preview/repeat-test.mjs
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { serve } from './serve.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const REPEAT = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../src/repeat.js'), 'utf8');
let failed = 0;
const check = (name, ok, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` — got ${JSON.stringify(got)}`}`); if (!ok) failed++; };

const srv = await serve();
const browser = await chromium.launch();
const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 }, locale: 'ru-RU' })).newPage();
await page.goto(`http://127.0.0.1:${srv.address().port}/?s=main`);
await page.waitForTimeout(900);
const f = page.frames().find((x) => x.url().includes('demo.html'));

const since = Math.floor(Date.now() / 1000) - 30;
let n = 0;
const scan = async () => {
  await f.evaluate(REPEAT.replace('__JOB__', JSON.stringify({ mode: 'scan', nonce: `t${++n}`, since, keys: [], bar: {} })));
  const t = await f.evaluate(() => { const x = document.title; document.title = 'MAX'; return x; });
  return JSON.parse(t.slice(t.indexOf('{'))).chats.map((c) => c.name);
};
// a private chat of the list whose last message is ours, with the time its row shows
const make = (name, time, where) => f.evaluate(([nm, tm, w]) => {
  const D = window.__hvDom;
  const rows = D.rows();
  const row = rows.find((r) => r.querySelector('.nm') && r.querySelector('.tm') && r.querySelector('.msg')).cloneNode(true);
  row.querySelector('.nm').textContent = nm;
  row.querySelector('.tm').textContent = tm;
  row.querySelector('.msg').textContent = 'Вы: Здравствуйте! Напоминаем об акции';
  row.querySelectorAll('.cnt').forEach((c) => c.remove());
  row.classList.remove('on'); delete row.dataset.sub;
  const list = rows[0].parentElement;
  if (w === 'top') list.prepend(row); else list.append(row);
}, [name, time, where]);
const clock = (ms) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

check('switched on: nothing waits', (await scan()).length === 0);
await make('Старый Вчера', 'вчера', 'end');
await make('Старый Пн', 'пн', 'end');
await make('Старый Дата', '12.03', 'end');
await make('Старый Месяц', '3 мая', 'end');
await make('Старый БезВремени', '', 'end');
let got = await scan();
check('old chats scrolled into the list are not taken', got.length === 0, got);
await make('Новый Клиент', clock(Date.now()), 'top');
got = await scan();
check('a chat written after the switch waits', got.join() === 'Новый Клиент', got);
await make('Новый БезВремени', '', 'top');
got = await scan();
check('a row without a time above the old chats waits', got.includes('Новый БезВремени') && got.length === 2, got);

await browser.close();
srv.close();
process.exit(failed ? 1 : 0);
