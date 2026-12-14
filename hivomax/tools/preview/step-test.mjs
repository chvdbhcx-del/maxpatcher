// Usage: NODE_PATH=$(npm root -g) node tools/preview/step-test.mjs
// Runs the broadcast step script (src/broadcast.js) against a small fake of the web Max chat
// (search → «Найти по номеру» → chat → message field with attachments above it), the way
// broadcast.rs drives it: file pieces first, then the step script about once a second.
import { createRequire } from 'node:module'; const { chromium } = createRequire(import.meta.url)('playwright');
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const STEP = fs.readFileSync(path.join(here, '../../src/broadcast.js'), 'utf8');
// The strict files mode of guard.rs («Полностью запретить»): the broadcast's own files must still pass.
const GUARD = (() => { const g = fs.readFileSync(path.join(here, '../../src/guard.rs'), 'utf8'); return g.slice(g.indexOf('r#"(') + 3, g.indexOf(')();"#;') + 4); })()
  .replace('__FILES_OFF__', 'true').replace('__SCREEN_OFF__', 'false').replace('__MEDIA__', '{"mic":"ask","camera":"ask"}');
const FAKE = `<!doctype html><meta charset=utf-8><title>Max</title><body>
<input placeholder="Поиск"><div id=res></div><div id=chat hidden><div class=wrap><div class="attaches" hidden><div role=list aria-label="Вложения сообщения"></div></div>
<div contenteditable role=textbox></div><button aria-label="Отправить">↑</button></div></div><div id=sent></div>
<script>
const q = (s) => document.querySelector(s);
q('input').addEventListener('input', (e) => { q('#res').innerHTML = e.target.value ? '<button id=find>Найти по номеру</button>' : ''; const b = q('#find'); if (b) b.onclick = () => { location.hash = 'chat'; q('#chat').hidden = false; }; });
const box = q('[contenteditable]'), list = q('[role=list]');
box.addEventListener('paste', (e) => {
  e.preventDefault();
  const files = [...e.clipboardData.files];
  if (!files.length) { box.textContent += e.clipboardData.getData('text/plain'); return; }
  q('.attaches').hidden = false;
  for (const f of files) {
    const it = document.createElement('div'); it.setAttribute('role', 'listitem'); it.className = 'attach';
    it.innerHTML = '<span>' + f.name + ' ' + f.size + '</span><div class="progress svelte-x">…</div><button class="removeBtn svelte-x" aria-label="Удалить вложение">×</button>';
    it.querySelector('button').onclick = () => it.remove();
    list.append(it);
    setTimeout(() => { if (window.FAIL) it.querySelector('.progress').outerHTML = '<div class="error svelte-x" role=alert>Не удалось подготовить медиа.</div>'; else it.querySelector('.progress').remove(); }, 1500);
  }
});
q('[aria-label=Отправить]').onclick = () => { const n = list.children.length; window.SENT = { text: box.textContent, files: [...list.children].map((x) => x.firstChild.textContent) }; box.textContent = ''; list.innerHTML = ''; };
</script>`;
const b64 = (buf) => Buffer.from(buf).toString('base64');
async function run(page, { files = [], fail = false, strict = false }) {
  if (strict) await page.addInitScript(GUARD);
  await page.goto('about:blank'); await page.setContent(FAKE); await page.evaluate((f) => { window.FAIL = f; }, fail);
  const nonce = Math.random().toString(16).slice(2);
  const CH = 512 * 1024; const meta = [];
  for (const [i, f] of files.entries()) {
    const s = b64(f.data); const parts = [];
    for (let j = 0; j < s.length; j += CH) parts.push(s.slice(j, j + CH));
    for (const [j, p] of parts.entries()) await page.evaluate(([n, k, p]) => { const P = window.__hvbParts || (window.__hvbParts = {}); (P[n] || (P[n] = {}))[k] = p; }, [nonce, i + ':' + j, p]);
    meta.push({ name: f.name, type: f.type, parts: parts.length });
  }
  const job = { nonce, phone: '+79990001122', text: 'Привет, это тест', files: meta, uploadMs: 20000 };
  const script = STEP.replace('__JOB__', JSON.stringify(job));
  for (let i = 0; i < 60; i++) {
    await page.evaluate(script);
    const t = await page.title();
    if (t.startsWith('⁣HVB:')) return { guarded: await page.evaluate(() => Object.getOwnPropertyDescriptor(window, 'showOpenFilePicker')?.writable === false), result: JSON.parse(t.slice(t.indexOf(':', 5 + nonce.length) + 1)), sent: await page.evaluate(() => window.SENT || null), left: await page.evaluate(() => document.querySelectorAll('[role=listitem]').length) };
    await page.waitForTimeout(400);
  }
  return { result: 'no answer' };
}
const browser = await chromium.launch();
const big = Buffer.alloc(1_300_000, 7);
const cases = [
  ['только текст', {}, (r) => r.result.r === 'ok' && r.sent.text === 'Привет, это тест' && !r.sent.files.length],
  ['текст + фото + документ', { files: [{ name: 'фото.jpg', type: 'image/jpeg', data: Buffer.from('jpegdata') }, { name: 'прайс.pdf', type: 'application/pdf', data: big }] },
    (r) => r.result.r === 'ok' && r.sent.files.length === 2 && r.sent.files[1] === 'прайс.pdf ' + big.length],
  ['строгий режим файлов: файлы рассылки проходят', { strict: true, files: [{ name: 'фото.png', type: 'image/png', data: Buffer.from('png') }] }, (r) => r.guarded && r.result.r === 'ok' && r.sent.files.length === 1],
  ['Max не принял файл', { files: [{ name: 'a.jpg', type: 'image/jpeg', data: Buffer.from('x') }], fail: true }, (r) => r.result.r === 'attach_failed' && !r.sent && r.left === 0],
];
let bad = 0;
for (const [name, c, ok] of cases) { const page = await browser.newPage(); const r = await run(page, c); await page.close(); const pass = ok(r); bad += !pass; console.log(pass ? 'ok  ' : 'FAIL', name, JSON.stringify(r)); }
await browser.close(); process.exit(bad ? 1 : 0);
