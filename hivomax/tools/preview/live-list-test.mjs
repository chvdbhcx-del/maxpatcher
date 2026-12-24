// Статусы и заметки в списке чатов (src/labels.js) on a page built in layers, as the messengers' live pages are: the rows
// have layers of their own, far above the page's. The marks and a tab's own list must be what the eye sees there.
// Run: NODE_PATH=$(npm root -g) node tools/preview/live-list-test.mjs [folder for screenshots]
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
const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 }, locale: 'ru-RU', deviceScaleFactor: out ? 2 : 1 })).newPage();
page.on('pageerror', (e) => errs.push(String(e)));
await page.goto(`http://127.0.0.1:${srv.address().port}/?s=main`);
await page.waitForTimeout(900);
const f = page.frames().find((x) => x.url().includes('demo.html'));
await f.evaluate(() => { if (window.__hvSortSet) window.__hvSortSet({ enabled: false, rules: [] }); });

// marks on the list that lie under something of the page (hit-testing sees them only with pointer events on)
const hidden = () => f.evaluate(() => {
  const layer = document.querySelector('#hv-lb-list'); const list = document.querySelector('#list').getBoundingClientRect();
  if (!layer || !layer.children.length) return ['no marks'];
  layer.style.pointerEvents = 'auto';
  const bad = [...layer.querySelectorAll(':scope > div > div')].filter((c) => {
    const r = c.getBoundingClientRect(); const x = r.right - 6; const y = r.top + r.height / 2;
    return y > list.top && y < list.bottom && !c.contains(document.elementFromPoint(x, y));
  }).map((c) => c.textContent);
  layer.style.pointerEvents = 'none';
  return bad;
});
const css = (text) => f.evaluate((t) => { let s = document.getElementById('live'); if (!s) { s = document.createElement('style'); s.id = 'live'; document.head.append(s); } s.textContent = t; window.dispatchEvent(new Event('resize')); }, text);
const settle = () => page.waitForTimeout(2300);
const cover = () => f.evaluate(() => {
  const own = document.querySelector('#hv-sort, #hv-lb-own'); if (!own) return 'no list of ours';
  const r = own.getBoundingClientRect();
  return [0.1, 0.3, 0.6, 0.9].every((k) => own.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height * k)));
});
await settle();
// the status is on the name's line, right after it; the note is read as words
const near = await f.evaluate(() => [...document.querySelectorAll('.chat')].map((row) => {
  const nm = row.querySelector('.nm'); if (!nm) return null;
  const rg = document.createRange(); rg.selectNodeContents(nm); const n = rg.getBoundingClientRect();
  const c = [...document.querySelectorAll('#hv-lb-list > div > div')].find((x) => { const r = x.getBoundingClientRect(); return r.top < n.top + n.height / 2 && r.bottom > n.top + n.height / 2; });
  return c ? [nm.textContent.trim(), c.textContent, Math.round(c.getBoundingClientRect().left - n.right)] : null;
}).filter(Boolean));
check('the status stands right after the name', near.length >= 3 && near.every((x) => x[2] >= 0 && x[2] < 14), near);
const note = await f.evaluate(() => (document.querySelector('#hv-lb-list [data-note]') || {}).textContent);
check('the note is read in the list', !!note && note.length > 6, note);
check('the marks are fixed to their rows: no script is needed to move them', await f.evaluate(() => {
  const list = document.querySelector('#list'); const was = list.getAttribute('style'); list.style.overflowY = 'auto'; list.style.flex = 'none'; list.style.height = '200px';
  const y = () => [...document.querySelectorAll('#hv-lb-list > div > div')].map((x) => x.getBoundingClientRect().top);
  const a = y(); list.scrollTop = 37; const by = list.scrollTop; const b = y();
  list.scrollTop = 0; if (was === null) list.removeAttribute('style'); else list.setAttribute('style', was);
  return a.length > 0 && by > 0 && b.every((v, i) => Math.abs(a[i] - v - by) < 0.01);
}));
const LAYOUTS = {
  'rows in high layers': '.chat{position:relative;z-index:428}',
  'the whole page in a high layer': 'body>*:not(#hv-lb-list):not(#hv-sort):not(#hv-lb-own){position:relative;z-index:100} .chat{position:relative;z-index:15}',
  'the column in a layer, the rows moved by transform': 'aside{position:relative;z-index:300} .chat{position:relative;z-index:12;transform:translateY(0)}',
};
for (const [name, text] of Object.entries(LAYOUTS)) {
  await css(text); await settle();
  check(`${name}: the marks are seen`, !(await hidden()).length, await hidden());
  if (out) await page.screenshot({ path: `${out}/list-${Object.keys(LAYOUTS).indexOf(name)}.png` });
  await f.locator('#hv-tabs [data-tab="s:work"]').click(); await settle();
  check(`${name}: a tab shows its own list`, (await cover()) === true, await cover());
  if (out) await page.screenshot({ path: `${out}/tab-${Object.keys(LAYOUTS).indexOf(name)}.png` });
  await f.locator('#hv-tabs [data-tab="all"]').click(); await settle();
}
// a drawer of the page over the list
await f.evaluate(() => { const d = document.createElement('div'); d.id = 'drawer'; const r = document.querySelector('aside').getBoundingClientRect(); d.setAttribute('style', `position:fixed;z-index:200;background:#fff;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`); document.body.append(d); });
await css(''); await settle();
check('a drawer over the list is not drawn over', (await hidden()).length > 0);
await f.evaluate(() => document.getElementById('drawer').remove()); await settle();
check('it closes: the marks are back', !(await hidden()).length && await f.evaluate(() => getComputedStyle(document.querySelector('#hv-lb-list')).visibility) === 'visible', await hidden());

// WhatsApp only: its own data name a chat otherwise than the marks do, and give a picture nobody expects
if (await f.evaluate(() => !!window.__hvSortSet)) {
  const got = await f.evaluate(async () => {
    const wait = () => new Promise((r) => setTimeout(r, 2300));
    const row = document.querySelector('.chat'); const old = row.querySelector('.nm').textContent.trim();
    const title = document.createElement('span'); title.title = 'Клиент 🎄'; row.append(title);
    const id = '79005554433@c.us';
    const chat = { id: { _serialized: id, user: '79005554433' }, formattedTitle: 'Клиент 🎄', msgs: [], contact: { get profilePicThumb() { throw new Error('changed'); } } };
    window.__hvrStore = { Chat: { getActive: () => null, get: (k) => (k === id ? chat : null), _models: [chat] } };
    await wait(); window.__hvInboxScan();
    return { old, tabs: !!document.querySelector('#hv-tabs') };
  });
  check('the page goes on with a store of another shape', got.tabs, got);
}
check('no errors on the page', !errs.length, errs);

await browser.close(); srv.close();
process.exit(failed ? 1 : 0);
