// The scripts that put text into Max's message field (src/maxdom.js for repeat.js, templates.js and the AI draft of
// labels.js; src/broadcast.js for the auto-reply) against a field made of the real Lexical editor, the one web.max.ru
// uses: the text must go in once, be sent once and never stay behind. The twin of Hivo WA's lexical-test.mjs.
// Once: mkdir /tmp/lex && cd /tmp/lex && npm init -y && npm i lexical @lexical/rich-text @lexical/plain-text esbuild
// Run: LEXICAL_DIR=/tmp/lex NODE_PATH=$(npm root -g) node tools/preview/text-insert-test.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const src = process.env.SRC_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '../../src');
const dir = process.env.LEXICAL_DIR;
if (!dir) { console.error('LEXICAL_DIR is not set (see the first lines of this file)'); process.exit(2); }
const read = (f) => fs.readFileSync(path.join(src, f), 'utf8');
const { build } = createRequire(path.join(dir, 'package.json'))('esbuild');
const LEX = (await build({ stdin: { resolveDir: dir, contents: `
import { createEditor, $getRoot } from 'lexical';
import { registerRichText } from '@lexical/rich-text'; import { registerPlainText } from '@lexical/plain-text';
window.mount = (rich) => {
  const ed = createEditor({ namespace: 'max', onError: (e) => { throw e; } });
  ed.setRootElement(document.querySelector('footer [contenteditable]')); (rich ? registerRichText : registerPlainText)(ed);
  window.value = () => ed.getEditorState().read(() => $getRoot().getTextContent());
  window.wipe = () => ed.update(() => $getRoot().clear());
};` }, bundle: true, format: 'iife', write: false, logLevel: 'warning' })).outputFiles[0].text;

const PAGE = `<!doctype html><meta charset=utf-8><title>Max</title><style>body{margin:0;display:flex}aside{width:320px}aside a{display:block;height:60px}main{flex:1}footer{display:flex}[contenteditable]{flex:1;min-height:20px}</style>
<aside><input placeholder="Найти"><a href="/1" role=listitem><div>Анна</div><div>Вы: x</div></a><a href="/2" role=listitem><div>Борис</div><div>Вы: x</div></a></aside>
<main class=openedChat><header><div id=name>Анна</div></header><div id=log></div>
<footer><div contenteditable=true role=textbox></div><button aria-label="Отправить">↑</button></footer></main>`;
const browser = await chromium.launch();
let failed = 0;
const check = (name, ok, got) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ` — got ${JSON.stringify(got)}`}`); if (!ok) failed++; };
const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim();
const field = 'footer [contenteditable]';

async function open(rich) {
  const page = await (await browser.newContext({ viewport: { width: 1100, height: 700 } })).newPage();
  page.on('pageerror', (e) => check('no errors on the page', false, String(e)));
  await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: PAGE }));
  await page.goto('https://web.max.ru/1');
  await page.addScriptTag({ content: LEX });
  await page.evaluate((r) => {
    mount(r); window.sent = [];
    const log = document.querySelector('#log');
    const say = (t) => { const d = document.createElement('div'); d.className = 'messageWrapper messageWrapper--out'; d.innerText = t; log.append(d); };
    say('x');
    document.querySelectorAll('aside a').forEach((a) => { a.onclick = (e) => {
      e.preventDefault(); history.pushState(null, '', a.getAttribute('href'));
      document.querySelector('#name').textContent = a.firstChild.textContent; log.textContent = ''; say('x'); wipe();
    }; });
    document.querySelector('footer button').onclick = () => { const t = value(); if (t) { sent.push(t); say(t); wipe(); } };
  }, rich);
  await page.evaluate(read('maxdom.js'));
  return page;
}
const paste = async (page, t) => {
  await page.evaluate((x) => {
    const f = document.querySelector('footer [contenteditable]'); f.focus();
    const dt = new DataTransfer(); dt.setData('text/plain', x);
    f.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, t);
  await page.waitForTimeout(100);
};
async function drive(page, file, job, during) {
  const tag = file === 'repeat.js' ? 'HVR:' : 'HVB:';
  const script = read(file).replace('__JOB__', JSON.stringify({ nonce: 'n1', ...job }));
  for (let i = 0; i < 60; i++) {
    await page.evaluate(script);
    const t = await page.title();
    if (t.startsWith('⁣' + tag)) return { ...JSON.parse(t.slice(t.indexOf('n1:') + 3)), sent: await page.evaluate(() => sent), left: await page.evaluate(() => value()) };
    if (during) await during(page, i);
    await page.waitForTimeout(300);
  }
  return { r: 'no answer', sent: await page.evaluate(() => sent), left: await page.evaluate(() => value()) };
}
const repeat = (text, key = 'u:/1') => ['repeat.js', { mode: 'send', key, out: 1, text }];
const reply = (text) => ['broadcast.js', { here: true, text, phone: '', files: [] }];
const once = (g, t) => g.r === 'ok' && g.sent.length === 1 && norm(g.sent[0]) === norm(t) && !g.left;
const kept = (g, t) => g.r === 'draft_present' && !g.sent.length && g.left === t;

const cases = [];
const add = (rich, name, run) => cases.push(async () => {
  const p = await open(rich);
  try { const [ok, got] = await run(p); check(`${rich ? 'rich' : 'plain'}: ${name}`, ok, got); } catch (e) { check(name, false, String(e)); } finally { await p.context().close(); }
});
const hello = 'Здравствуйте я менеджер 👋'; const ask = 'Здравствуйте! Подскажите, актуально обращение?'; const other = 'Напоминаю о себе';
for (const rich of [false, true]) {
  for (const text of [hello, 'Первая строка\n\nВторая ❤️ строка']) {
    const w = text.includes('\n') ? 'lines' : 'one line';
    add(rich, `repeat (${w}): sent once, the field is empty`, async (p) => { const g = await drive(p, ...repeat(text)); return [once(g, text), g]; });
    add(rich, `auto-reply (${w}): sent once, the field is empty`, async (p) => { const g = await drive(p, ...reply(text)); return [once(g, text), g]; });
    add(rich, `template, then the AI draft (${w}): each replaces the text, once`, async (p) => {
      await p.evaluate(read('templates.js').replace('__TPL__', JSON.stringify([{ title: 'Привет', text }])));
      await p.locator(field).pressSequentially('/при'); await p.keyboard.press('Enter'); await p.waitForTimeout(150);
      const a = await p.evaluate(() => value());
      await p.evaluate(() => window.__hvDom.put(window.__hvDom.composer(), 'Другой текст')); await p.waitForTimeout(150);
      const b = await p.evaluate(() => value());
      return [norm(a) === norm(text) && b === 'Другой текст', [a, b]];
    });
  }
  for (const left of [ask + ask, ask + '\n' + ask]) {
    const w = left.includes('\n') ? 'two lines' : 'one line';
    add(rich, `repeat: its own doubled left-over (${w}) is replaced`, async (p) => { await paste(p, left); const g = await drive(p, ...repeat(ask)); return [once(g, ask), g]; });
    add(rich, `repeat: a doubled left-over (${w}) in the open chat does not hold up another chat`, async (p) => { await paste(p, left); const g = await drive(p, ...repeat(other, 'u:/2')); return [once(g, other), g]; });
    add(rich, `auto-reply: a doubled left-over (${w}) gives way`, async (p) => { await paste(p, left); const g = await drive(p, ...reply(other)); return [once(g, other), g]; });
  }
  for (const own of ['мой черновик', 'ахахахахахахахахахахахахахахах', 'да да да да']) {
    for (const [name, job] of [['repeat', repeat(hello)], ['repeat, another chat', repeat(hello, 'u:/2')], ['auto-reply', reply(hello)]]) {
      add(rich, `${name}: a person's draft «${own.slice(0, 12)}» is left alone`, async (p) => { await paste(p, own); const g = await drive(p, ...job); return [kept(g, own), g]; });
    }
  }
  add(rich, 'repeat: a person types into it meanwhile: not sent, nothing erased', async (p) => {
    let typed = false;
    const g = await drive(p, ...repeat(hello), async (pg) => { if (!typed && await pg.evaluate(() => !!value())) { typed = true; await pg.locator(field).pressSequentially(' и ещё'); } });
    return [g.r === 'draft_present' && !g.sent.length && /и ещё/.test(g.left), g];
  });
}
// several pages at a time: each waits on the script's own pauses
await Promise.all(Array.from({ length: 4 }, async () => { while (cases.length) await cases.shift()(); }));
await browser.close();
process.exit(failed ? 1 : 0);
