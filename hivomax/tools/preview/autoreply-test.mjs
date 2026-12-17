// Usage: NODE_PATH=$(npm root -g) node tools/preview/autoreply-test.mjs [outdir]
// Runs the auto-reply's page scripts the way autoreply.rs drives them, against the demo Max page
// (ui/demo.html, Max's message classes, a contenteditable message field) inside the preview window:
// scan the chat list → open a chat with an unread counter (a group is recognised by its header) →
// read the messages → send a reply with broadcast.js in `here` mode. The AI reply is canned.
// With [outdir], saves a screenshot of the window after the reply (deviceScaleFactor 2).
import { createRequire } from 'node:module'; const { chromium } = createRequire(import.meta.url)('playwright');
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'; import { serve } from './serve.mjs';
const here = path.dirname(fileURLToPath(import.meta.url));
const WATCH = fs.readFileSync(path.join(here, '../../src/autoreply.js'), 'utf8');
const STEP = fs.readFileSync(path.join(here, '../../src/broadcast.js'), 'utf8');
const out = process.argv[2];
const scheme = process.argv[3] || 'light';

const srv = await serve(); const port = srv.address().port;
const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: scheme, deviceScaleFactor: 2, reducedMotion: 'reduce', locale: 'ru-RU' });
const page = await ctx.newPage();
const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
await page.goto(`http://127.0.0.1:${port}/?s=main-ai`); await page.waitForTimeout(800);
const frame = page.frames().find((f) => f.url().includes('demo.html'));
if (!frame) throw new Error('no demo frame');

// one job: eval about every 0.7 s until the title carries the result (as autoreply.rs / broadcast.rs do)
async function run(src, tag, job) {
  const nonce = Math.random().toString(16).slice(2);
  const script = src.replace('__JOB__', JSON.stringify({ ...job, nonce }));
  for (let i = 0; i < 80; i++) {
    await frame.evaluate(script);
    const t = await frame.evaluate(() => document.title);
    if (t.startsWith(tag + nonce + ':')) {
      await frame.evaluate((tg) => { const s = tg.includes('HVA') ? window.__hva : window.__hvb; if (s && document.title.startsWith(tg)) document.title = s.oldTitle || ''; delete window.__hva; delete window.__hvb; }, tag);
      return JSON.parse(t.slice(tag.length + nonce.length + 1));
    }
    await page.waitForTimeout(700);
  }
  throw new Error('no result for ' + JSON.stringify(job));
}
const watch = (job) => run(WATCH, '\u2063HVA:', job);
const send = (text) => run(STEP, '\u2063HVB:', { here: true, phone: '', text, marks: [], files: [], uploadMs: 60000 });
const ok = (cond, what) => { if (!cond) { console.error('FAIL:', what); process.exitCode = 1; } else console.log('ok  ', what); };

const scan = await watch({ mode: 'scan' });
ok(scan.r === 'scan', 'scan reports');
const names = scan.chats.map((c) => c.name);
ok(names.includes('Ирина Соколова') && names.includes('Клиенты VIP') && names.includes('Олег Р.'), 'unread chats found: ' + names.join(', '));
ok(!names.includes('Склад') && !names.includes('Поддержка'), 'chats without a counter are not listed');
ok(scan.open && scan.open.name === 'Клиенты VIP', 'the open chat is known: ' + (scan.open && scan.open.name));
ok(scan.idle >= 0 && scan.draft === false, 'idle time and empty field reported');

const group = await watch({ mode: 'open', name: 'Клиенты VIP', href: '' });
ok(group.r === 'chat' && group.kind === 'group', 'a group is recognised by its header: ' + group.sub);

const chat = await watch({ mode: 'open', name: 'Ирина Соколова', href: '' });
ok(chat.r === 'chat' && chat.kind === 'private' && chat.name === 'Ирина Соколова', 'private chat opened: ' + chat.name + ' · ' + chat.sub);
ok(chat.messages.length === 3 && !chat.messages[2].out && chat.messages[1].out, 'messages and directions read');
ok(chat.messages[2].text === 'Здравствуйте! Сколько стоит доставка по городу?' && chat.messages[2].t === '14:31', 'text without the time, time kept: ' + JSON.stringify(chat.messages[2]));
ok(/\?chat=1/.test(chat.href), 'chat link known: ' + chat.href);

// a draft in the field is never touched
await frame.evaluate(() => { document.getElementById('input').textContent = 'черновик'; });
const d = await send('Не должно уйти');
ok(d.r === 'draft_present', 'a draft blocks the send: ' + d.r);
ok(await frame.evaluate(() => document.getElementById('input').textContent) === 'черновик', 'the draft stays');
await frame.evaluate(() => { document.getElementById('input').textContent = ''; });

const reply = 'Здравствуйте! Доставка по городу — 300 ₽, а от 5000 ₽ бесплатно. Оформить заказ можно на sad.example.ru';
const r = await send(reply);
ok(r.r === 'ok' && r.appeared === true, 'reply sent and seen in the chat: ' + JSON.stringify(r));
const after = await watch({ mode: 'read' });
ok(after.messages.at(-1).out && after.messages.at(-1).text === reply, 'the reply is the last message');
ok(!errs.length, 'no page errors ' + errs.join(' | '));

if (out) {
  fs.mkdirSync(out, { recursive: true });
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(out, `ai-chat-reply-${scheme}.png`) });
  console.log('saved', path.join(out, `ai-chat-reply-${scheme}.png`));
}
await browser.close(); srv.close();
