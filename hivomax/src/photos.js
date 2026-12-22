// Фото обычными файлами (jpg / png / gif) from a Max page (window.__hvPhotos), Windows and Android.
//
// 1. «Скачать» in Max's photo viewer. Max fetches `<photo>&fn=external_28&ext=jpeg` and saves whatever comes
//    back without looking: when the server answers with an error page (an old link, a hiccup), the user gets an
//    .html file instead of the photo. The fetch wrapper below checks that the bytes are a picture, tries the
//    photo's other addresses, and turns webp / avif into jpg.
// 2. «Выгрузить фото» in the strip under the chat's header (labels.js): scrolls the open chat to its start,
//    collects the photos of its messages and saves each one as a file, oldest first, into
//    Загрузки/Hivo Max/<чат> <дата>. It reads the screen like the other scripts here (Max keeps only the
//    messages around the screen in the page); it sends nothing.
//
// The bytes go to Hivo Max in pieces (photos.rs / Downloads.kt), which checks that they are a picture and picks
// the folder: the page never chooses a path. Runs after maxdom.js, before labels.js; top frame only.
(() => {
  if (window.top !== window || window.__hvPhotos) return;
  const HOSTS = /(^|\.)(oneme\.ru|max\.ru|okcdn\.ru|mycdn\.me|vkuser\.net)$/;
  const nativeFetch = window.fetch;
  const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
  const two = (n) => String(n).padStart(2, '0');
  const stamp = (sec) => { const d = new Date(); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}-${two(d.getMinutes())}${sec ? '-' + two(d.getSeconds()) : ''}`; };

  // ---- one photo as jpg / png / gif
  // what the bytes really are; the server's Content-Type is not trusted
  const kindOf = async (blob) => {
    const b = new Uint8Array(await blob.slice(0, 16).arrayBuffer());
    const s = String.fromCharCode(...b);
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
    if (s.startsWith('\x89PNG')) return 'png';
    if (s.startsWith('GIF8')) return 'gif';
    return '';
  };
  const MIME = { jpg: 'image/jpeg', png: 'image/png', gif: 'image/gif' };
  const toJpeg = async (blob) => {
    const bmp = await createImageBitmap(blob); // throws when it is not a picture (an error page)
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    const x = c.getContext('2d');
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); // jpg has no transparency
    x.drawImage(bmp, 0, 0); bmp.close();
    const out = await new Promise((r) => { c.toBlob(r, 'image/jpeg', 0.95); });
    if (!out) throw new Error('canvas');
    return out;
  };
  const normal = async (blob) => {
    const k = await kindOf(blob);
    if (k) return { blob: blob.type === MIME[k] ? blob : new Blob([blob], { type: MIME[k] }), ext: k };
    return { blob: await toJpeg(blob), ext: 'jpg' };
  };
  // Max adds the size as the last parameters: «…&fn=w_480», «…&fn=external_28&ext=jpeg»
  const original = (url) => url.replace(/([?&])(fn|ext)=[^&#]*/g, '$1').replace(/&{2,}/g, '&').replace('?&', '?').replace(/[?&]+(?=#|$)/, '');
  const get = async (url, signal) => {
    const gate = new AbortController();
    const stop = () => gate.abort();
    const t = setTimeout(stop, 60000);
    if (signal) { if (signal.aborted) stop(); signal.addEventListener('abort', stop, { once: true }); }
    try {
      const r = await nativeFetch.call(window, url, { signal: gate.signal });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return await normal(await r.blob());
    } finally { clearTimeout(t); if (signal) signal.removeEventListener('abort', stop); }
  };
  // the photo's full size first; what the chat shows (already in the browser's cache) last
  const photo = async (url, signal) => {
    const o = original(url);
    const tries = [...new Set([o + (o.includes('?') ? '&' : '?') + 'fn=external_28&ext=jpeg', o, url])];
    let err;
    for (let round = 0; round < 2; round++) {
      for (const u of tries) {
        try { return await get(u, signal); } catch (e) { err = e; if (signal && signal.aborted) throw e; }
      }
      if (!round) await wait(1200);
    }
    throw err;
  };

  // ---- Max's own «Скачать»
  let savedAt = 0;
  window.fetch = function (input) {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : '';
    if (!/[?&]fn=external_\d+/.test(url)) return nativeFetch.apply(this, arguments);
    return photo(url).then(({ blob }) => {
      savedAt = Date.now();
      return new Response(blob, { headers: { 'Content-Type': blob.type } });
    }, (e) => { toast('Не удалось скачать фото: сервер Max его не отдал. Откройте чат заново и повторите.'); throw e; });
  };
  // Max gives the file no name, so the browser made one up (and .jfif on some computers)
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (!this.download && this.href.startsWith('blob:') && Date.now() - savedAt < 3000) { savedAt = 0; this.download = `Фото ${stamp(true)}.jpg`; }
    return click.call(this);
  };

  // ---- handing a file to Hivo Max: start, base64 pieces, end; it answers through done()
  const win = window.chrome && window.chrome.webview;
  const post = (m) => {
    if (window.hivoMax) window.hivoMax.postMessage(JSON.stringify({ ...m, t: 'ph-' + m.t }));
    else if (win) win.postMessage('hivomax:photo:' + JSON.stringify(m));
    else return false;
    return true;
  };
  const waiting = new Map();
  const done = (id, ok) => { const f = waiting.get(id); if (f) { waiting.delete(id); f(!!ok); } };
  const PIECE = 384 * 1024;
  const store = async (blob, name, dir) => {
    const id = Math.random().toString(36).slice(2, 14);
    if (!post({ t: 'start', id, name, dir, mime: blob.type, size: blob.size })) return false;
    const answer = new Promise((r) => { waiting.set(id, r); setTimeout(() => done(id, false), 60000); });
    for (let o = 0; o < blob.size; o += PIECE) {
      const buf = new Uint8Array(await blob.slice(o, o + PIECE).arrayBuffer());
      let s = '';
      for (let i = 0; i < buf.length; i += 32768) s += String.fromCharCode.apply(null, buf.subarray(i, i + 32768));
      post({ t: 'piece', id, data: btoa(s) });
    }
    post({ t: 'end', id });
    return answer;
  };
  // «Сохранить изображение как…» of a webp: Hivo Max stops that download and asks for the photo here
  const save = async (url) => {
    try {
      const { blob, ext } = await photo(url);
      if (!await store(blob, `Фото ${stamp(true)}.${ext}`, '')) throw new Error('store');
      toast('Фото сохранено в Загрузки/Hivo Max');
    } catch (e) { toast('Не удалось скачать фото'); }
  };

  // ---- our own panel in the corner
  const D = window.__hvDom;
  let panel = null; let hideTimer = 0;
  const show = (text, buttons, share) => {
    clearTimeout(hideTimer);
    const dark = D && D.dark();
    if (!panel) { panel = document.createElement('div'); panel.id = 'hv-ph'; panel.setAttribute('role', 'status'); }
    if (!panel.isConnected) {
      document.body.append(panel);
      if (panel.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches) panel.animate([{ opacity: 0, transform: 'translateY(12px)' }, { opacity: 1, transform: 'none' }], { duration: 200, easing: 'cubic-bezier(.22,1,.36,1)' });
    }
    panel.setAttribute('style', `position:fixed;z-index:2147483000;right:16px;bottom:88px;box-sizing:border-box;width:320px;max-width:calc(100vw - 32px);padding:14px 16px;border-radius:16px;background:${dark ? '#25262d' : '#fff'};color:${dark ? '#fff' : '#060708'};box-shadow:0 8px 28px rgba(11,20,26,.28);font:14px/1.4 Nunito,system-ui,-apple-system,"Segoe UI",sans-serif`);
    panel.textContent = '';
    const t = document.createElement('div'); t.textContent = text; panel.append(t);
    if (share != null) {
      const line = document.createElement('div'); line.setAttribute('style', `height:4px;margin-top:10px;border-radius:2px;overflow:hidden;background:${dark ? 'rgba(255,255,255,.14)' : 'rgba(9,9,9,.1)'}`);
      const fill = document.createElement('div'); fill.setAttribute('style', `height:100%;border-radius:2px;background:#007aff;width:${Math.round(share * 100)}%`);
      line.append(fill); panel.append(line);
    }
    if (buttons && buttons.length) {
      const row = document.createElement('div'); row.setAttribute('style', 'display:flex;gap:8px;justify-content:flex-end;margin-top:10px');
      buttons.forEach(([name, act]) => {
        const b = document.createElement('button'); b.type = 'button'; b.textContent = name;
        b.setAttribute('style', `border:0;border-radius:8px;padding:7px 12px;background:rgba(0,122,255,.14);color:${dark ? '#5aa9ff' : '#0060c7'};font:inherit;font-weight:600;cursor:pointer`);
        b.addEventListener('click', act); row.append(b);
      });
      panel.append(row);
    }
  };
  const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const hide = () => {
    clearTimeout(hideTimer);
    const old = panel; panel = null;
    if (!old) return;
    if (calm() || !old.animate) { old.remove(); return; }
    old.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(8px)' }], { duration: 150, easing: 'ease-in', fill: 'forwards' }).finished.then(() => old.remove(), () => old.remove());
  };
  function toast(text) { if (run) return; show(text); hideTimer = setTimeout(hide, 6000); }

  // ---- the open chat's photos
  const NOT_PHOTO = /sticker|story|avatar|emoji|header|contact|link(?![a-z])/i;
  const VIDEO = '[class*=duration], [class*=video i], [class*=play i], video';
  const photoUrl = (img, wrap) => {
    const src = img.currentSrc || img.src || '';
    let u; try { u = new URL(src); } catch (e) { return ''; }
    if (u.protocol !== 'https:' || !HOSTS.test(u.hostname) || u.hostname === 'st.max.ru' || /^sqr_/.test(u.searchParams.get('fn') || '')) return '';
    for (let e = img; e && e !== wrap; e = e.parentElement) if (NOT_PHOTO.test(e.getAttribute('class') || '')) return '';
    // a video's still: its own tile (the biggest box with only this picture) shows a duration or a play button
    let tile = img;
    while (tile.parentElement && tile.parentElement !== wrap && tile.parentElement.querySelectorAll('img').length === 1 && !/(^| )media( |$)/.test(tile.parentElement.getAttribute('class') || '')) tile = tile.parentElement;
    return tile !== img && tile.querySelector(VIDEO) ? '' : src;
  };
  const wraps = () => Array.from(document.querySelectorAll('.messageWrapper, [class*=messageWrapper]')).filter((w) => !w.parentElement.closest('.messageWrapper'));
  const scroller = () => {
    const w = wraps()[0];
    for (let x = w && w.parentElement; x && x !== document.body; x = x.parentElement) if (/(auto|scroll)/.test(getComputedStyle(x).overflowY)) return x;
    return null;
  };
  let run = null;
  const chatKey = () => { const o = D && D.openKey(); return o && o.key; };
  const exportChat = async () => {
    if (run) return;
    const chat = D && D.openKey();
    const box = scroller();
    if (!chat || !box) { toast('Откройте чат с сообщениями'); return; }
    const me = { enough: false, stop: false }; run = me;
    // key (the photo's address without its size) → address; the newest first, turned round at the end
    const found = new Map();
    // Max draws a photo only once it is on screen; messages from the bottom up, photos inside one likewise
    const collect = () => wraps().reverse().forEach((w) => {
      Array.from(w.querySelectorAll('img')).reverse().forEach((img) => {
        const u = photoUrl(img, w); if (!u) return;
        const k = original(u); if (!found.has(k)) found.set(k, u);
      });
    });
    const say = () => show(`Листаю чат к началу. Найдено фото: ${found.size}`, [['Хватит, сохранить найденные', () => { me.enough = true; }], ['Отмена', () => { me.stop = true; }]]);
    const awake = async () => { while (document.hidden && !me.stop && !me.enough) await wait(500); };
    try {
      say();
      box.scrollTop = box.scrollHeight; await wait(700); collect();
      let still = 0; let last = '';
      while (!me.stop && !me.enough && still < 16 && box.isConnected && chatKey() === chat.key) {
        await awake();
        box.scrollTop = Math.max(0, box.scrollTop - Math.max(200, box.clientHeight * 0.6));
        await wait(350); collect(); say();
        // at the top Max loads older messages: the start of the chat is where nothing changes for ~6 seconds
        const first = wraps()[0];
        const now = [Math.round(box.scrollTop), box.scrollHeight, first && first.textContent.slice(0, 80)].join('|');
        still = box.scrollTop <= 2 && now === last ? still + 1 : 0; last = now;
      }
      if (me.stop) { hide(); return; }
      const early = !me.enough && still < 16;
      if (box.isConnected && chatKey() === chat.key) box.scrollTop = box.scrollHeight;
      const list = Array.from(found.values()).reverse();
      if (!list.length) { run = null; toast('В этом чате не нашлось фото'); return; }
      const dir = `${chat.name.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').slice(0, 80).trim()} ${stamp(false)}`.trim();
      const digits = Math.max(3, String(list.length).length);
      let ok = 0; let bad = 0;
      for (const [i, url] of list.entries()) {
        if (me.stop) break;
        show(`Сохраняю фото: ${i + 1} из ${list.length}`, [['Остановить', () => { me.stop = true; }]], i / list.length);
        try {
          const { blob, ext } = await photo(url);
          if (await store(blob, `${String(i + 1).padStart(digits, '0')}.${ext}`, dir)) ok++; else bad++;
        } catch (e) { bad++; }
      }
      if (ok) post({ t: 'finish', dir, count: ok });
      const text = `Сохранено фото: ${ok} из ${list.length}. Папка: Загрузки/Hivo Max/${dir}${bad ? `. Не удалось скачать: ${bad}` : ''}${early ? '. Чат закрыли раньше, чем он долистался до начала' : ''}`;
      show(text, [['Готово', hide]], ok / list.length);
    } catch (e) { run = null; toast('Выгрузка фото прервалась'); } finally { run = null; }
  };

  window.__hvPhotos = { exportChat, save, done, original };
})();
