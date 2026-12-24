// Свой номер: src/phone.js reads it from Max's database and tells Hivo Max. node hivomax/tools/preview/number-test.mjs
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import assert from 'node:assert';
const { chromium } = createRequire(import.meta.url)('playwright');
const src = readFileSync(new URL('../../src/phone.js', import.meta.url), 'utf8');
const srv = http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<title>Max</title>'); }).listen(0);
const b = await chromium.launch();
const p = await b.newPage();
await p.goto(`http://localhost:${srv.address().port}/`);
const seed = (over) => p.evaluate((o) => new Promise((ok) => {
  localStorage.setItem('__oneme_auth', JSON.stringify({ viewerId: 42, token: 'secret' }));
  let left = 3;
  const put = (name, rows) => { const q = indexedDB.open(name, 1);
    q.onupgradeneeded = () => { const s = q.result.createObjectStore('viewer', { keyPath: ['revision', 'id'] }); rows.forEach((r) => s.put(r)); };
    q.onsuccess = () => { q.result.close(); if (!--left) ok(); }; };
  const row = (id, phone, revision, updateTime) => ({ id, revision, model: { contact: { id, phone, updateTime, names: [{ type: 'CUSTOM', firstName: 'Из книжки' }, { type: 'ONEME', firstName: id === 42 ? ' Нина ' : 'Чужая', lastName: 'К.' }] } } });
  put('max-db-9-42', [row(42, 79990009999, 1, 1)]); // an old version of the database
  put('max-db-37-42', [row(42, 79990001000, 1, 1), row(42, o, 2, 5), row(7, 79990007777, 3, 9)]);
  put('max-db-37-7', [row(7, 79990007777, 1, 1)]); // another person
}), over);
const run = async () => {
  await p.evaluate(() => { window.__t = []; const d = Object.getOwnPropertyDescriptor(Document.prototype, 'title');
    Object.defineProperty(document, 'title', { configurable: true, get() { return d.get.call(document); }, set(v) { window.__t.push(v); d.set.call(document, v); } }); });
  await p.evaluate(src);
  await p.waitForTimeout(4600);
  return p.evaluate(() => ({ own: window.__hvOwnNumber, name: window.__hvOwnName, told: window.__t, title: document.title }));
};
let r = await run();
assert.deepStrictEqual([r.own, r.told], [undefined, []]);
console.log('ok   без входа ничего не сообщает');
await seed(79990001001);
await p.reload();
r = await run();
assert.strictEqual(r.own, '79990001001');
assert.strictEqual(r.told[0], '\u2063HVN:79990001001');
assert.strictEqual(r.name, 'Нина К.');
assert.ok(r.told.includes('\u2063HVU:Нина К.'));
assert.strictEqual(r.title, 'Max');
assert.ok(!JSON.stringify(r).includes('secret'));
console.log('ok   берёт номер вошедшего из новой базы, заголовок возвращён, токен не трогает');
assert.strictEqual((await p.evaluate(() => indexedDB.databases())).length, 3);
console.log('ok   баз не прибавилось');
await b.close(); srv.close();
