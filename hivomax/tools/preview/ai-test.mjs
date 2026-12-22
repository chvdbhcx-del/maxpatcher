// «ИИ» в чате (src/labels.js) on the demo page: the menu, the request to the app, a draft into the empty field only.
// Run: NODE_PATH=$(npm root -g) node tools/preview/ai-test.mjs [папка для снимков]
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
const open = async (colorScheme) => {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 }, locale: 'ru-RU', colorScheme, deviceScaleFactor: out ? 2 : 1 })).newPage();
  page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto(`http://127.0.0.1:${srv.address().port}/?s=main`);
  await page.waitForTimeout(900);
  const f = page.frames().find((x) => x.url().includes('demo.html'));
  // the app that answers through __hvAiDone
  await f.evaluate(() => {
    window.__asked = [];
    window.__hvSay = (text) => { if (!text.startsWith('\u2063HVQ:')) return true; const i = text.indexOf(':', 5); window.__asked.push([text.slice(5, i), JSON.parse(text.slice(i + 1))]); return true; };
  });
  return { page, f };
};
const { page, f } = await open('light'); page.setDefaultTimeout(5000);
const menu = async (text) => { await f.locator('#hv-lb button', { hasText: /^ИИ$/ }).click(); if (text) await f.locator('[role=menuitem]', { hasText: text }).click(); await page.waitForTimeout(250); };
const asked = () => f.evaluate(() => window.__asked[window.__asked.length - 1]);
const answer = async (ok, text) => { await f.evaluate(([o, t]) => window.__hvAiDone(window.__asked[window.__asked.length - 1][0], o, t), [ok, text]); await page.waitForTimeout(300); };
const box = () => f.evaluate(() => { const b = document.querySelector('[data-label="Помощь ИИ"]'); return b ? b.textContent : ''; });
const field = () => f.evaluate(() => document.querySelector('#input').innerText.trim());
const esc = () => f.evaluate(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
const shot = async (p, name) => { if (out) await p.screenshot({ path: `${out}/${name}.png` }); };

await menu(); const menuText = await box();
check('the menu has all three', ['Черновик ответа', 'Кратко о чате', 'Перевести на русский'].every((t) => menuText.includes(t)), await box());
await shot(page, 'ai-menu-light');
await esc(); await page.waitForTimeout(200);

await menu('Черновик ответа');
check('the box tells it is working', /Пишу черновик/.test(await box()), await box());
const [nonce, job] = await asked();
check('the request carries the messages, without service lines', /^[0-9a-f]{16}$/.test(nonce) && job.kind === 'draft'
  && job.messages.length > 2 && job.messages.some((m) => m.out) && job.messages.some((m) => !m.out && /заказ/i.test(m.text)), job);
await answer(true, 'Да, завтра привезём.');
check('a draft goes into the empty field', (await field()) === 'Да, завтра привезём.', await field());
check('and the box closes', (await box()) === '', await box());

await menu('Черновик ответа'); await answer(true, 'Другой ответ');
check('typed text is not replaced', (await field()) === 'Да, завтра привезём.' && /Другой ответ/.test(await box()), await field());
await shot(page, 'ai-draft-light');
await f.locator('button', { hasText: 'Вставить' }).click(); await page.waitForTimeout(300);
check('«Вставить» replaces it when the user asks', (await field()) === 'Другой ответ', await field());

await menu('Кратко о чате'); await answer(true, 'Клиент спрашивает о доставке.\nОсталось назвать срок.');
check('the summary is shown', /Осталось назвать срок/.test(await box()), await box());
await shot(page, 'ai-summary-light');
await esc(); await page.waitForTimeout(200);

await menu('Кратко о чате'); await answer(false, 'Сначала добавьте ключ ИИ: раздел «Автоответы»');
check('an error is told', /добавьте ключ/.test(await box()), await box());
await f.locator('button', { hasText: 'Понятно' }).click(); await page.waitForTimeout(250);

await menu('Перевести'); await esc(); await page.waitForTimeout(200); await answer(true, 'поздно');
check('a closed box drops the answer', (await box()) === '', await box());

const d = await open('dark');
await d.f.locator('#hv-lb button', { hasText: /^ИИ$/ }).click(); await d.f.locator('[role=menuitem]', { hasText: 'Кратко' }).click(); await d.page.waitForTimeout(200);
await d.f.evaluate(() => window.__hvAiDone(window.__asked[0][0], true, 'Клиент спрашивает о доставке.\nОсталось назвать срок.')); await d.page.waitForTimeout(300);
await shot(d.page, 'ai-summary-dark');
check('no page errors', !errs.length, errs);
await browser.close(); srv.close();
if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log('all ok');
