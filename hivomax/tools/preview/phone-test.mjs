// Номер в поле телефона и в поиске Max (src/phone.js) on a page that treats the text the way web.max.ru
// did on 23.12.2026: the field keeps ten digits after «+7», the search wants a number that starts with + or 8.
// Run: NODE_PATH=$(npm root -g) node tools/preview/phone-test.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';

const { chromium } = createRequire(import.meta.url)('playwright');
let failed = 0;
const check = (name, got, want) => { const ok = got === want; console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` — got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`); if (!ok) failed++; };
const browser = await chromium.launch();
const html = `<body style="margin:0"><input id="search" placeholder="Найти"><button id="byNumber" hidden>Найти по номеру</button>
<dialog open style="top:80px"><div><button type="button" aria-haspopup="dialog"> <span id="code">+7</span> <span>999 123 45 67</span></button><input id="tel" autocomplete="tel" inputmode="decimal"></div>
<input id="name" placeholder="Имя"></dialog><script>
const whole = (v) => { v = v.replace(/[\\s()-]/g, ''); if (/^8/.test(v)) v = '+7' + v.slice(1); return /^\\+7\\d{10}$/.test(v) ? v.slice(2) : ''; };
tel.addEventListener('input', () => { tel.value = whole(tel.value) || tel.value.replace(/\\D/g, '').slice(0, code.textContent === '+7' ? 10 : 12); });
search.addEventListener('input', () => { byNumber.hidden = !(/^[+8][\\d\\s()-]+$/.test(search.value) && whole(search.value)); });
</script>`;
const open = async (path = '/', width = 1280) => {
  const page = await (await browser.newContext({ viewport: { width, height: 800 } })).newPage();
  await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
  await page.addInitScript(fs.readFileSync(new URL('../../src/phone.js', import.meta.url), 'utf8'));
  await page.goto('https://web.max.ru' + path);
  return page;
};
const page = await open();
const enter = async (p, id, text, whole) => {
  await p.fill(id, ''); await p.focus(id);
  if (whole) await p.keyboard.insertText(text); else await p.keyboard.type(text);
  return p.inputValue(id);
};
for (const [text, want] of [['79990001001', '9990001001'], ['+79990001001', '9990001001'], ['89990001001', '9990001001'], ['9990001001', '9990001001'], ['77010001001', '7010001001'], ['7010001001', '7010001001']]) {
  check(`field, typed ${text}`, await enter(page, '#tel', text), want);
}
check('field, put in whole: 7 (999) 000-10-01', await enter(page, '#tel', '7 (999) 000-10-01', true), '9990001001');
await page.evaluate(() => { code.textContent = '+998'; });
check('field of another country is left alone', await enter(page, '#tel', '79990001001'), '79990001001');
check('search, typed 7…', await enter(page, '#search', '79990001001'), '+79990001001');
check('search offers «Найти по номеру»', await page.isVisible('#byNumber'), true);
check('search, put in whole with spaces', await enter(page, '#search', '7 999 000-10-01', true), '+79990001001');
check('search, other digits stay', await enter(page, '#search', '71234567890'), '71234567890');
check('search, words stay', await enter(page, '#search', 'счёт 79990001001'), 'счёт 79990001001');
check('another field stays', await enter(page, '#name', '79990001001'), '79990001001');
check('search inside a chat on a phone stays', await enter(await open('/12345', 390), '#search', '79990001001'), '79990001001');
await browser.close();
if (failed) { console.error(`${failed} failed`); process.exit(1); }
