// The strip under the header (src/labels.js) in an open chat laid out as web.max.ru does it since 24.12.2026: a grid of
// `auto 1fr` rows with two children. The messages must scroll and the field must stay on the screen.
// Run: NODE_PATH=$(npm root -g) node tools/preview/chat-grid-test.mjs [folder for screenshots]
import { createRequire } from 'node:module';
import fs from 'node:fs';

const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2]; if (out) fs.mkdirSync(out, { recursive: true });
let failed = 0;
const check = (name, ok, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` — got ${JSON.stringify(got)}`}`); if (!ok) failed++; };
const src = (f) => fs.readFileSync(new URL('../../src/' + f, import.meta.url), 'utf8').replace('__META__', 'null').replace('__SORT__', 'null');
const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%;font:15px sans-serif}#app{display:flex;height:100%;position:relative}aside{flex:none;width:300px}
.openedChat{grid-auto-rows:auto 1fr;width:100%;display:grid}.openedChat header{height:56px;display:flex;align-items:center;padding:0 16px}
.history{flex-direction:column;display:flex;position:relative;overflow:hidden;background:#9cd3ea}
.inner{flex-direction:column;justify-content:flex-end;height:100%;display:flex;position:relative;overflow:hidden}
.scroll{flex:1;min-height:0;overflow-y:auto}.m{height:44px;margin:8px 16px}.composerContainer{flex:none;padding:0 16px 16px}
[role=textbox]{min-height:40px;background:#fff;border-radius:20px;padding:10px}@media(max-width:700px){aside{display:none}}
</style></head><body><div id="app"><aside></aside></div><script>
window.openChat = (n, name) => { document.querySelector('.openedChat')?.remove(); const c = document.createElement('div'); c.className = 'openedChat'; c.innerHTML = '<header><div><b>' + name + '</b><div>был(-а) недавно</div></div></header><div class="history"><div class="inner"><div class="scroll">' + (n ? Array.from({ length: n }, (_, i) => '<div class="m messageWrapper">Сообщение ' + i + '</div>').join('') : '<div class="m">Сообщений пока нет</div>') + '</div><div class="composerContainer"><div role="textbox" contenteditable="true"></div></div></div></div>'; document.getElementById('app').append(c); };
</script></body></html>`;
const browser = await chromium.launch();
for (const [w, h] of [[360, 700], [1280, 800], [290, 560]]) {
  const page = await (await browser.newContext({ viewport: { width: w, height: h }, locale: 'ru-RU', deviceScaleFactor: out ? 2 : 1 })).newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
  await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html; charset=utf-8', body: html }));
  for (const f of ['maxdom.js', 'labels.js']) await page.addInitScript(src(f));
  await page.goto('https://web.max.ru/12345');
  for (const [n, name] of [[0, 'Евгений'], [60, 'Ирина']]) {
    await page.evaluate(([a, b]) => window.openChat(a, b), [n, name]);
    await page.waitForTimeout(700);
    const s = await page.evaluate(() => {
      const box = (q) => { const r = document.querySelector(q).getBoundingClientRect(); return { top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height) }; };
      const sc = document.querySelector('.scroll'); sc.scrollTop = 1e6;
      const bar = document.querySelector('#hv-lb');
      return { bar: bar && box('#hv-lb'), inner: bar && Math.round(bar.firstElementChild.getBoundingClientRect().height), history: box('.history'), field: box('[role=textbox]'), scrolled: sc.scrollTop };
    });
    const at = `${w} px, ${n || 'no'} messages`;
    check(`${at}: the strip is as tall as its chips`, s.bar && s.bar.h - s.inner <= 14, s);
    check(`${at}: the message field is on the screen`, s.field.bottom <= h && s.field.top > h - 120, s);
    if (n) check(`${at}: the messages scroll`, s.scrolled > 500, s);
    if (out) await page.screenshot({ path: `${out}/grid-${w}-${n}.png` });
  }
  // «Новый контакт» and the chat's information: Max keeps the chat and lays a page of its own over it (.absolute)
  const over = await page.evaluate(() => {
    const o = document.createElement('div'); o.className = 'over'; o.style.cssText = 'position:absolute;inset:0;background:#eceef2';
    o.innerHTML = '<header style="height:56px">Новый контакт</header>'; document.getElementById('app').append(o);
    const r = document.querySelector('#hv-lb').getBoundingClientRect(); const e = document.elementFromPoint(r.left + 20, r.top + r.height / 2);
    const hit = !!(e && e.closest('.over')); o.remove(); return hit;
  });
  check(`${w} px: a page of Max over the chat covers the strip`, over);
  // our strip goes (the header has): the page gets its own rows back
  await page.evaluate(() => document.querySelector('.openedChat header').remove()); await page.waitForTimeout(500);
  check(`${w} px: without the strip the page's own rows are back`, await page.evaluate(() => !document.querySelector('#hv-lb') && !document.querySelector('.openedChat').style.gridTemplateRows));
  check(`${w} px: no errors on the page`, !errs.length, errs);
}
await browser.close();
process.exit(failed ? 1 : 0);
