// Usage: LEXICAL_DIR=/tmp/lex NODE_PATH=$(npm root -g) node tools/preview/lexical-test.mjs
// (once: mkdir /tmp/lex && cd /tmp/lex && npm init -y && npm i lexical @lexical/rich-text esbuild)
// The broadcast step script (src/broadcast.js) against a message field made of the real Lexical
// editor, wired the way web.max.ru wires its own (nodes/10 in Max's bundle, 2026-12): rich text,
// theme classes bold / italic / strikethrough, Ctrl+B / Ctrl+I / Ctrl+Shift+X → FORMAT_TEXT_COMMAND
// on KEY_DOWN at priority 2, and on send the text + elements (STRONG / EMPHASIZED / STRIKETHROUGH)
// read from the text formats the way Max's iU() does. Proves the formats reach what Max sends.
import { createRequire } from 'node:module'; const { chromium } = createRequire(import.meta.url)('playwright');
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const dir = process.env.LEXICAL_DIR;
if (!dir) { console.error('LEXICAL_DIR is not set (see the first lines of this file)'); process.exit(2); }
const STEP = fs.readFileSync(path.join(here, '../../src/broadcast.js'), 'utf8');
const SRC = `
import { createEditor, $getRoot, $isTextNode, $isLineBreakNode, $isParagraphNode, KEY_DOWN_COMMAND, FORMAT_TEXT_COMMAND, $getSelection } from 'lexical';
import { registerRichText, HeadingNode, QuoteNode } from '@lexical/rich-text';
const editor = createEditor({ namespace: 'max', nodes: [HeadingNode, QuoteNode], onError: (e) => console.error(e),
  theme: { paragraph: 'paragraph', text: { bold: 'bold', italic: 'italic', strikethrough: 'strikethrough', underline: 'underline', code: 'monospaced' } } });
editor.setRootElement(document.querySelector('[contenteditable]'));
registerRichText(editor);
editor.registerCommand(KEY_DOWN_COMMAND, (e) => {
  if (!(e.ctrlKey || e.metaKey) || !$getSelection()) return false;
  const f = e.code === 'KeyB' && !e.shiftKey ? 'bold' : e.code === 'KeyI' && !e.shiftKey ? 'italic' : e.code === 'KeyX' && e.shiftKey ? 'strikethrough' : null;
  if (!f) return false; editor.dispatchCommand(FORMAT_TEXT_COMMAND, f); e.preventDefault(); return true;
}, 2);
window.maxValue = () => editor.getEditorState().read(() => {
  const out = { text: '', elements: [] }; const open = new Map();
  const T = { bold: 'STRONG', italic: 'EMPHASIZED', strikethrough: 'STRIKETHROUGH' };
  const walk = (n) => {
    if ($isTextNode(n)) { for (const f of Object.keys(T)) { const has = n.hasFormat(f); if (has && !open.has(f)) open.set(f, out.text.length); if (!has && open.has(f)) { out.elements.push({ type: T[f], from: open.get(f), length: out.text.length - open.get(f) }); open.delete(f); } } out.text += n.getTextContent(); }
    else if ($isLineBreakNode(n)) out.text += '\\n';
    else { n.getChildren().forEach(walk); if ($isParagraphNode(n) && n.getNextSibling()) out.text += '\\n'; }
  };
  walk($getRoot());
  for (const [f, s] of open) out.elements.push({ type: T[f], from: s, length: out.text.length - s });
  return out;
});
window.clearEditor = () => editor.update(() => $getRoot().clear());
`;
const { build } = createRequire(path.join(dir, 'package.json'))('esbuild');
const LEX = (await build({ stdin: { contents: SRC, resolveDir: dir }, bundle: true, format: 'iife', write: false, logLevel: 'warning' })).outputFiles[0].text;
const FAKE = `<!doctype html><meta charset=utf-8><title>Max</title><body>
<input placeholder="Поиск"><div id=res></div><div id=chat hidden><div class=wrap><div contenteditable role=textbox></div><button aria-label="Отправить">↑</button></div></div>
<script>
const q = (s) => document.querySelector(s);
q('input').addEventListener('input', (e) => { q('#res').innerHTML = e.target.value ? '<button id=find>Найти по номеру</button>' : ''; const b = q('#find'); if (b) b.onclick = () => { location.hash = 'chat'; q('#chat').hidden = false; }; });
</script>`;
async function run(page, job, setup) {
  await page.goto('about:blank'); await page.setContent(FAKE); await page.addScriptTag({ content: LEX });
  if (setup) await page.evaluate(setup);
  await page.evaluate(() => { document.querySelector('[aria-label=Отправить]').onclick = () => { window.SENT = window.maxValue(); window.clearEditor(); }; });
  const script = STEP.replace('__JOB__', JSON.stringify({ ...job, nonce: 'n1', phone: '+79990001122', files: [] }));
  for (let i = 0; i < 60; i++) {
    await page.evaluate(script);
    const t = await page.title();
    if (t.startsWith('⁣HVB:')) return { result: JSON.parse(t.slice(t.indexOf('n1:') + 3)), sent: await page.evaluate(() => window.SENT || null) };
    await page.waitForTimeout(300);
  }
  return { result: 'no answer' };
}
// As broadcast.rs passes «😀 Привет, **Анна**! __Курсив__ и ~~старое~~ **a __b__ c**\n~~вторая~~ строка  два <b>&amp; **пробела**\n\nконец».
const FMT = { text: '😀 Привет, Анна! Курсив и старое a b c\nвторая строка  два <b>&amp; пробела\n\nконец',
  marks: [{ offset: 11, length: 4, kind: 'b' }, { offset: 17, length: 6, kind: 'i' }, { offset: 26, length: 6, kind: 's' }, { offset: 33, length: 5, kind: 'b' }, { offset: 35, length: 1, kind: 'i' }, { offset: 39, length: 6, kind: 's' }, { offset: 67, length: 7, kind: 'b' }] };
const at = (r, type) => r.sent.elements.filter((e) => e.type === type).map((e) => r.sent.text.substr(e.from, e.length).trim()).join('|');
const good = (r) => r.result.r === 'ok' && !r.result.fmt && r.sent.text === FMT.text && at(r, 'STRONG') === 'Анна|a b c|пробела' && at(r, 'EMPHASIZED') === 'Курсив|b' && at(r, 'STRIKETHROUGH') === 'старое|вторая';
const cases = [
  ['вставкой (HTML)', FMT, null, good],
  ['горячими клавишами, если вставка не сработала', FMT, () => document.querySelector('[contenteditable]').addEventListener('paste', (e) => { e.stopImmediatePropagation(); e.preventDefault(); }, true), good],
  ['вставка взяла только текст: поле очищается и набирается клавишами', FMT, () => document.querySelector('[contenteditable]').addEventListener('paste', (e) => {
    if (!e.clipboardData.types.includes('text/html')) return;
    e.stopImmediatePropagation(); e.preventDefault();
    const dt = new DataTransfer(); dt.setData('text/plain', e.clipboardData.getData('text/plain'));
    e.target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, true), good],
  ['без выделения: как раньше', { text: 'Просто текст\nстрока 2', marks: [] }, null, (r) => r.result.r === 'ok' && r.sent.text === 'Просто текст\nстрока 2' && !r.sent.elements.length],
];
const browser = await chromium.launch();
let bad = 0;
for (const [name, job, setup, ok] of cases) { const page = await browser.newPage(); const r = await run(page, job, setup); await page.close(); const pass = ok(r); bad += !pass; console.log(pass ? 'ok  ' : 'FAIL', name, JSON.stringify(r)); }
await browser.close(); process.exit(bad ? 1 : 0);
