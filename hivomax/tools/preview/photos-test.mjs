// Usage: NODE_PATH=$(npm root -g) node tools/preview/photos-test.mjs [folder for screenshots]
// Runs src/photos.js on a small fake of the web Max chat: a list that keeps only the messages around the screen
// and loads older ones at the top, photos served as webp / jpeg / error pages from i.oneme.ru.
import { createRequire } from 'node:module'; const { chromium } = createRequire(import.meta.url)('playwright');
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const src = (f) => fs.readFileSync(path.join(here, '../../src', f), 'utf8');
const shots = process.argv[2];
const N = 90; // messages; every third has a photo, message 30 has two, 45 a video, 60 a sticker
const FAKE = `<!doctype html><meta charset=utf-8><title>Max</title><style>body{margin:0;display:flex;height:100vh;font:14px system-ui}aside{width:330px}main{flex:1;display:flex;flex-direction:column;background:#eef1f5}header{height:58px;background:#fff;padding:10px 18px;box-sizing:border-box}.scroll{flex:1;overflow-y:auto;overflow-anchor:none}.messageWrapper{height:150px;padding:4px 20px;box-sizing:border-box}img{height:120px}</style>
<aside></aside><main class="openedChat"><header><b>Склад: фото/накладные</b><div>в сети</div></header><div class="scroll"><div id=pad></div><div id=list></div><div id=pad2></div></div><footer><div contenteditable role=textbox>x</div></footer></main><script>
const N=${N}, H=150; let loaded=30, busy=false; const s=document.querySelector('.scroll');
const pic=(r)=>'<div class="media svelte-x"><button><img src="https://i.oneme.ru/i?r='+r+'&fn=w_480"></button></div>';
const body=(i)=> i===30?pic('p30a')+pic('p30b'): i===45?'<div class="media"><button><img src="https://i.oneme.ru/i?r=video&fn=w_480"><span class="duration">0:15</span></button></div>': i===60?'<div class="sticker"><img src="https://i.oneme.ru/i?r=sticker"></div>': i%3===0?pic('p'+i):'текст '+i;
let shownKey='';
const draw=()=>{const from=N-loaded; const a=Math.max(0,Math.floor(s.scrollTop/H)-2), b=Math.min(loaded,Math.ceil((s.scrollTop+s.clientHeight)/H)+2); const k=from+':'+a+':'+b; if(k===shownKey)return; shownKey=k; pad.style.height=a*H+'px'; pad2.style.height=(loaded-b)*H+'px'; list.innerHTML=''; for(let i=from+a;i<from+b;i++){const d=document.createElement('div'); d.className='messageWrapper'; d.innerHTML='<div class="header"><img class="avatar" src="https://i.oneme.ru/i?r=ava&fn=sqr_64" style="height:10px"></div>'+body(i); list.append(d);}};
s.addEventListener('scroll',()=>{draw(); if(s.scrollTop<200&&loaded<N&&!busy){busy=true;setTimeout(()=>{const add=Math.min(30,N-loaded);loaded+=add;s.scrollTop+=add*H;busy=false;shownKey='';draw();},900);}});
draw(); s.scrollTop=s.scrollHeight;
</script>`;
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
// real pictures to serve
const pics = await page.evaluate(async () => { const c = document.createElement('canvas'); c.width = 64; c.height = 48; const x = c.getContext('2d'); x.fillStyle = '#3a7bd5'; x.fillRect(0, 0, 64, 48); const b = (t) => c.toDataURL(t).split(',')[1]; return { jpeg: b('image/jpeg'), webp: b('image/webp'), png: b('image/png') }; });
const serve = (r, kind) => r.fulfill({ contentType: 'image/' + kind, body: Buffer.from(pics[kind], 'base64'), headers: { 'access-control-allow-origin': '*' } });
const HTML = { status: 400, contentType: 'text/html', body: '<html>400 Bad Request</html>', headers: { 'access-control-allow-origin': '*' } };
await page.route('https://i.oneme.ru/**', (r) => {
  const u = new URL(r.request().url()); const id = u.searchParams.get('r'); const full = u.searchParams.get('fn') === 'external_28';
  if (id === 'gone' || id === 'p9' && r.request().resourceType() === 'fetch') return r.fulfill(HTML);
  if (id === 'p3' && full) return r.fulfill(HTML);                    // full size refused: the original (webp) is taken
  if (id === 'p6' && full) return r.fulfill({ ...HTML, status: 200 }); // an error page with status 200
  if (id === 'p12') return serve(r, 'png');
  return serve(r, full ? 'jpeg' : 'webp');
});
await page.route('https://web.max.ru/**', (r) => r.fulfill({ contentType: 'text/html', body: FAKE }));
await page.addInitScript(() => {
  // Hivo Max's side (photos.rs), checked like there: whole, and a picture
  window.FILES = []; window.OPENED = null; const p = {};
  window.chrome = { webview: { postMessage: (m) => {
    const o = JSON.parse(m.slice('hivomax:photo:'.length));
    if (o.t === 'start') p[o.id] = { ...o, bytes: '' };
    else if (o.t === 'piece') p[o.id].bytes += atob(o.data);
    else if (o.t === 'finish') window.OPENED = o.dir;
    else { const f = p[o.id]; const kind = f.bytes.startsWith('\xff\xd8\xff') ? 'jpg' : f.bytes.startsWith('\x89PNG') ? 'png' : 'BAD'; window.FILES.push({ name: f.name, dir: f.dir, kind, whole: f.bytes.length === f.size }); setTimeout(() => window.__hvPhotos.done(o.id, true), 5); }
  } } };
});
await page.addInitScript(src('maxdom.js')); await page.addInitScript(src('photos.js')); await page.addInitScript(src('labels.js').replace('__META__', 'null'));
let bad = 0; const check = (name, ok, info) => { bad += !ok; console.log(ok ? 'ok  ' : 'FAIL', name, ok ? '' : JSON.stringify(info)); };
await page.goto('https://web.max.ru/1'); await page.waitForTimeout(500);

// Max's own «Скачать»: fetch(`${url}&fn=external_28&ext=jpeg`) → blob → <a download="">
const maxDownload = (r) => page.evaluate(async (r) => { const b = await (await fetch(`https://i.oneme.ru/i?r=${r}&fn=external_28&ext=jpeg`)).blob(); const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = ''; a.target = '_self'; document.body.append(a); a.click(); a.remove(); return b.type; }, r);
for (const [r, name] of [['p15', 'обычное фото'], ['p3', 'сервер отказал в полном размере'], ['p6', 'страница с ошибкой вместо фото']]) {
  const [d, type] = await Promise.all([page.waitForEvent('download'), maxDownload(r)]);
  const head = fs.readFileSync(await d.path()).subarray(0, 3).toString('hex');
  check(`«Скачать»: ${name} → jpg`, type === 'image/jpeg' && head === 'ffd8ff' && /^Фото .*\.jpg$/.test(d.suggestedFilename()), [type, head, d.suggestedFilename()]);
}
check('«Скачать»: фото нет → ошибка, а не html-файл', await maxDownload('gone').then(() => false, () => true));
check('…и понятное сообщение', /Не удалось скачать фото/.test(await page.textContent('#hv-ph')));
await page.evaluate(() => window.__hvPhotos.save('https://i.oneme.ru/i?r=p15&fn=w_720'));
let files = await page.evaluate(() => window.FILES.splice(0));
check('«Сохранить изображение как…» webp → jpg', files.length === 1 && files[0].kind === 'jpg' && files[0].dir === '', files);

// «Выгрузить фото» from the strip under the header
const button = page.locator('#hv-lb button', { hasText: 'Выгрузить фото' });
check('кнопка под шапкой чата', await button.count() === 1);
if (shots) await page.screenshot({ path: path.join(shots, '1-button.png') });
await button.dispatchEvent('mousedown');
await page.waitForTimeout(2500); if (shots) await page.screenshot({ path: path.join(shots, '2-scrolling.png') });
await page.waitForFunction(() => /^Сохранено/.test(document.querySelector('#hv-ph')?.textContent || ''), null, { timeout: 90000 });
if (shots) await page.screenshot({ path: path.join(shots, '3-done.png') });
files = await page.evaluate(() => window.FILES.splice(0));
// 0,3,…,87 = 30 messages; −video −sticker, +1 second photo in 30, −p9 that the server never gives
const text = await page.textContent('#hv-ph');
check('все фото, без видео, стикеров и аватаров', files.length === 28 && /28 из 29/.test(text) && /Не удалось скачать: 1/.test(text), [files.length, text]);
check('каждый файл целый, jpg или png', files.every((f) => f.whole && f.kind !== 'BAD' && f.name.endsWith('.' + f.kind)), files);
check('по порядку от старых к новым', files[0].name === '001.jpg' && files.find((f) => f.kind === 'png')?.name === '005.png' && files.at(-1).name === '029.jpg', files.map((f) => f.name));
check('папка по имени чата', files.every((f) => /^Склад фото накладные \d{4}-\d\d-\d\d \d\d-\d\d$/.test(f.dir)) && await page.evaluate(() => window.OPENED) === files[0].dir, files[0]);
// stop
await page.evaluate(() => { document.querySelector('.scroll').scrollTop = 1e9; });
await button.dispatchEvent('mousedown'); await page.waitForTimeout(1200);
await page.click('#hv-ph button:has-text("Отмена")'); await page.waitForTimeout(900);
check('«Отмена» ничего не сохраняет', (await page.evaluate(() => window.FILES.length)) === 0 && await page.locator('#hv-ph').count() === 0);
await browser.close(); process.exit(bad ? 1 : 0);
