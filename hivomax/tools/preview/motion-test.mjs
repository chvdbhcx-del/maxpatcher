// How statuses move (src/labels.js), frame by frame: a row that slides takes its marks along, our own list slides its
// rows instead of being built anew, a changed status comes in softly, another chat never shows the status of the last.
// Run: NODE_PATH=$(npm root -g) node tools/preview/motion-test.mjs
import { createRequire } from 'node:module';
import { serve } from './serve.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
let failed = 0;
const check = (name, ok, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` — got ${JSON.stringify(got)}`}`); if (!ok) failed++; };
const srv = await serve();
const browser = await chromium.launch();
const errs = [];
const open = async (reducedMotion) => {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 820 }, locale: 'ru-RU', reducedMotion })).newPage();
  page.setDefaultTimeout(5000); page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto(`http://127.0.0.1:${srv.address().port}/?s=main`); await page.waitForTimeout(900);
  const f = page.frames().find((x) => x.url().includes('demo.html'));
  await f.evaluate(() => { if (window.__hvSortSet) window.__hvSortSet({ enabled: false, rules: [] }); });
  await page.waitForTimeout(1800);
  await f.evaluate(() => {
    window.order = [...document.querySelectorAll('.chat')];
    const mid = (r) => r.top + r.height / 2;
    window.nm = (row) => row.querySelector('.nm').textContent.trim();
    window.frame = () => new Promise((r) => requestAnimationFrame(() => { const c = new MessageChannel(); c.port1.onmessage = r; c.port2.postMessage(0); }));
    // the farthest a status stands from the line of its name, in pixels; null = a status without a row
    window.off = () => Math.max(...[...document.querySelectorAll('.chat')].map((row) => {
      const m = window.__hvMeta().chats; const r = Object.values(m).find((x) => x.name === nm(row)); if (!r || !r.status) return 0;
      const y = mid(row.querySelector('.nm').getBoundingClientRect());
      return Math.min(...[...document.querySelectorAll('#hv-lb-list > div > :first-child')].map((c) => Math.abs(mid(c.getBoundingClientRect()) - y)));
    }));
  });
  return { page, f };
};
const { page, f } = await open('no-preference');
check('the statuses stand on the names', (await f.evaluate(() => off())) < 3, await f.evaluate(() => off()));

// a new message lifts the last chat to the top; the rows slide to their places
for (const [how, ms] of [['at once', 0], ['sliding', 300]]) {
  const worst = await f.evaluate(async (dur) => {
    const list = document.querySelector('#list'); const rows = [...list.querySelectorAll('.chat')];
    const was = new Map(rows.map((r) => [r, r.getBoundingClientRect().top]));
    list.insertBefore(rows[3], rows[0]);
    if (dur) rows.forEach((r) => r.animate([{ transform: `translateY(${was.get(r) - r.getBoundingClientRect().top}px)` }, { transform: 'none' }], { duration: dur, easing: 'ease' }));
    let bad = 0; const n = dur ? 26 : 4;
    for (let i = 0; i < n; i++) { await frame(); if (i) bad = Math.max(bad, off()); }
    return Math.round(bad * 10) / 10;
  }, ms);
  check(`a chat goes up (${how}): the statuses go with their rows at every frame`, worst < 3, worst);
}
// (the demo page finds a chat by its place: the first order again)
await f.evaluate(() => { const l = document.querySelector('#list'); [...l.querySelectorAll('.chat')].sort((a, b) => window.order.indexOf(a) - window.order.indexOf(b)).forEach((r, i) => l.insertBefore(r, l.querySelectorAll('.chat')[i])); });

// the page moves its rows by style only, nothing in them changes
const moved = await f.evaluate(async () => {
  const rows = [...document.querySelectorAll('.chat')]; const h = rows[0].offsetHeight;
  rows[0].style.cssText += ';position:relative;top:' + h + 'px'; rows[1].style.cssText += ';position:relative;top:-' + h + 'px';
  await frame(); await frame(); const bad = off(); rows[0].style.top = rows[1].style.top = '0'; await frame(); await frame();
  return Math.max(bad, off());
});
check('rows moved by their style alone: the statuses are with them in two frames', moved < 3, moved);

// the status of the open chat is chosen: it comes in softly in the list and under the name
const pick = async (text) => { await f.locator('#hv-lb [role=button]').first().click(); await f.locator('body > [role=menu] [role=menuitemcheckbox]', { hasText: text }).click(); };
const soft = () => f.evaluate(async () => { await frame(); await frame(); return ['#hv-lb [role=button]', '#hv-lb-list'].map((s) => { const e = document.querySelector(s); return !!e && e.getAnimations({ subtree: true }).length > 0; }); });
await pick('Готово');
check('a changed status comes in softly under the name and in the list', (await soft()).every(Boolean), await soft());
await page.waitForTimeout(500);
check('and then rests', (await soft()).every((x) => !x), await soft());

// a chosen chat is painted by a box inside its row: the marks stand on that colour, not on a white patch
const patch = await f.evaluate(async () => {
  const row = document.querySelector('.chat.on'); const css = document.createElement('style'); css.textContent = '.chat.on{background:transparent!important;position:relative}.chat.on>.in{position:absolute;inset:0;z-index:-1;background:rgb(1,2,3)}'; document.head.append(css);
  const b = document.createElement('div'); b.className = 'in'; row.append(b); dispatchEvent(new Event('resize')); await frame(); await frame(); await frame();
  const y = row.getBoundingClientRect(); const m = [...document.querySelectorAll('#hv-lb-list > div')].find((x) => Math.abs(x.getBoundingClientRect().top - y.top) < 2); const got = m && [...m.children].map((x) => x.style.background).join(); css.remove(); b.remove(); return got;
});
check('the marks of a chosen chat stand on its colour', /1, ?2, ?3/.test(patch || ''), patch);

// another chat: its status, not that of the chat before
const strip = await f.evaluate(async () => {
  const rows = [...document.querySelectorAll('.chat')]; const to = rows.find((r) => !r.classList.contains('on') && Object.values(window.__hvMeta().chats).some((x) => x.name === nm(r) && x.status === 'new'));
  to.click(); await frame(); await frame(); await frame();
  return [document.querySelector('#head b').textContent, document.querySelector('#hv-lb').textContent.slice(0, 30), nm(to)];
});
check('another chat shows its own status at once', strip[0] === strip[2] && /^Открыт/.test(strip[1]), strip);

// our own list (a tab): a chat leaves it, the others slide up and are the same rows
await f.evaluate(() => { Object.values(window.__hvMeta().chats).forEach((c) => { c.status = 'work'; }); dispatchEvent(new Event('resize')); });
await page.waitForTimeout(300); await f.click('#hv-tabs [data-tab="s:work"]'); await page.waitForTimeout(1700);
// a label, a reminder and a note are read there too, on the line of the last message, as in the messenger's list
const line = await f.evaluate(() => { const box = document.querySelector('#hv-sort .hv-sl, #hv-lb-own'); const n = box.querySelector('[data-note]'); const row = n && [...box.children].find((r) => r.contains(n)); return { note: n && n.textContent, wide: n && n.offsetWidth, inside: !!n && n.getBoundingClientRect().right <= row.getBoundingClientRect().right, rows: new Set([...box.children].map((r) => r.offsetHeight)).size }; });
check('a note is read in our list on the line of the message, the rows are of one height', !!line.note && line.wide > 60 && line.inside && line.rows === 1, line);
const slid = await f.evaluate(async () => {
  const box = document.querySelector('#hv-sort .hv-sl, #hv-lb-own'); const was = [...box.children]; const first = was[0].dataset.hvn; const y = was[1].getBoundingClientRect().top;
  Object.values(window.__hvMeta().chats).find((c) => c.name === first).status = 'done'; dispatchEvent(new Event('resize'));
  await frame(); await frame();
  const now = [...document.querySelector('#hv-sort .hv-sl, #hv-lb-own').children]; const at = now[0].getBoundingClientRect().top;
  return { n: [was.length, now.length], same: now.every((r, i) => r === was[i + 1]), slides: now[0].getAnimations().length > 0, near: Math.abs(at - y) < 60 && at > box.getBoundingClientRect().top + 8 };
});
check('a chat leaves our list: the other rows stay and slide to their places', slid.n[1] === slid.n[0] - 1 && slid.same && slid.slides && slid.near, slid);
await page.waitForTimeout(400);
await f.click('#hv-tabs [data-tab="all"]'); await page.waitForTimeout(500);
const back = await f.evaluate(() => [!document.querySelector('#hv-sort, #hv-lb-own, .hv-sl'), document.querySelector('#hv-lb-list').children.length, off()]);
check('back to all chats: our list is gone, the statuses are there', back[0] && back[1] > 0 && back[2] < 3, back);

const calm = await open('reduce');
const still = await calm.f.evaluate(async () => { Object.values(window.__hvMeta().chats).forEach((c) => { c.status = 'done'; }); dispatchEvent(new Event('resize')); await frame(); await frame(); return document.getAnimations().filter((a) => a.effect && a.effect.target && a.effect.target.closest('#hv-lb-list, #hv-lb')).length; });
check('with less motion asked for in the system nothing moves', still === 0, still);
check('no errors on the page', !errs.length, errs);

await browser.close(); srv.close();
process.exit(failed ? 1 : 0);
