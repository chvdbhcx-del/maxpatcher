// Скопировано из hivomax/src/maxdom.js (HEAD, f31eea7) скриптом hivomax-ios/tools/sync-shared.sh. Не править здесь.
// Max page helpers shared by labels.js, templates.js, personal.js and repeat.js (window.__hvDom).
//
// web.max.ru has no module loader to borrow data from (unlike WhatsApp Web), so everything here
// reads the screen the way autoreply.js / broadcast.js do: the chat list is found from row-sized
// elements in the left half, the open chat from its header and its message field, messages from
// .messageWrapper (--out / --isOut for ours, as motion.js knows them). Nothing here changes Max's
// own nodes. Also runs on the demo page (ui/demo.html), whose list and chat use the same shapes.
(() => {
  if (window.__hvDom) return;
  const shown = (el) => !!el && el.isConnected && el.getClientRects().length > 0;
  const all = (sel, root) => Array.from((root || document).querySelectorAll(sel)).filter(shown);
  const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  const lines = (el) => String((el && (el.innerText || el.textContent)) || '').split('\n').map(norm).filter(Boolean);
  const cls = (el) => (el && typeof el.className === 'string' ? el.className : (el && el.getAttribute && el.getAttribute('class')) || '');
  const W = () => window.innerWidth || 1200;
  const narrow = () => W() < 700;
  const INITIALS = /^[A-ZА-ЯЁ0-9]{1,3}$/;
  const TIME = /^\d{1,2}:\d{2}$/;
  const DAY = /^(вчера|сегодня|пн|вт|ср|чт|пт|сб|вс|\d{1,2}[./]\d{1,2}([./]\d{2,4})?|\d{1,2} [а-я]{3,9}\.?)$/i;
  const COUNTER = /^\d{1,4}\+?$/;
  const named = (ls) => ls.filter((l) => !INITIALS.test(l));

  const composer = () => {
    const list = all('[contenteditable][role=textbox], footer [contenteditable="true"], footer #input').filter((el) => !el.closest('dialog'));
    return list[list.length - 1] || null;
  };
  const loggedOut = () => /Войти по QR|Войти по номеру телефона/.test(document.body ? document.body.innerText : '');

  // ---- the chat list (left column)
  const rowOk = (el) => {
    const r = el.getBoundingClientRect();
    return r.left < W() * 0.5 && r.width > 140 && r.height >= 36 && r.height <= 120
      && !el.closest('dialog, [role=menu], [role=dialog], #hv-lb, #hv-tpl, #hv-lb-list, #hv-lb-own, #hv-tabs');
  };
  const ROWS = 'a[href], [role=listitem], [role=row], [role=option], [role=link], [role=button], button, [class*=chatListItem], [class*=ChatListItem], [class*=cell], .chat';
  const rows = () => {
    if (narrow() && composer()) return [];
    const c = all(ROWS).filter(rowOk);
    return c.filter((el) => !c.some((o) => o !== el && o.contains(el)));
  };
  const rowFrom = (el) => {
    let row = null;
    for (let x = el; x && x !== document.body; x = x.parentElement) if (rowOk(x)) row = x; else if (row) break;
    return row;
  };
  const filled = (el) => { const bg = getComputedStyle(el).backgroundColor; return !!bg && bg !== 'transparent' && !/^rgba\(\d+, \d+, \d+, 0\)$/.test(bg); };
  const counterOf = (row) => {
    for (const el of row.querySelectorAll('span, div, i, b, em')) {
      if (el.children.length || !shown(el)) continue;
      const t = norm(el.textContent);
      if (!COUNTER.test(t)) continue;
      const r = el.getBoundingClientRect();
      if (r.height > 30 || r.width > 64) continue;
      if (filled(el) || (el.parentElement && el.parentElement !== row && filled(el.parentElement))
        || /counter|badge|unread|cnt/i.test(cls(el) + ' ' + cls(el.parentElement))) return parseInt(t, 10);
    }
    return 0;
  };
  const hrefOf = (row) => { const a = row.matches('a[href]') ? row : row.querySelector('a[href]'); return a ? new URL(a.getAttribute('href'), location.href).href : ''; };
  const rowInfo = (row) => {
    const ls = named(lines(row));
    const time = ls.find((l) => TIME.test(l) || DAY.test(l)) || '';
    const rest = ls.filter((l) => !TIME.test(l) && !DAY.test(l) && !COUNTER.test(l));
    const name = rest[0] || '';
    let preview = rest.slice(1).join(' ').slice(0, 300);
    const label = norm([row.getAttribute('aria-label'), row.title, ...Array.from(row.querySelectorAll('svg[aria-label], [aria-label] svg, svg title')).map((x) => x.getAttribute ? (x.getAttribute('aria-label') || x.textContent) : '')].join(' '));
    const group = /групп|канал|сообществ|group|channel/i.test(label) || /^(?!вы:)[A-ZА-ЯЁ][^:]{0,28}:\s/i.test(preview) || /участник|подписчик/.test(row.dataset.sub || '');
    const icons = Array.from(row.querySelectorAll('svg, use')).map((x) => (x.getAttribute('class') || '') + ' ' + (x.getAttribute('href') || x.getAttribute('xlink:href') || '')).join(' ');
    const muted = /без звука|звук выключен|уведомления выключены|\bmuted\b/i.test(label) || /mute|sound-?off|bell-?off/i.test(icons);
    // the last message is ours: «Вы: …» in the preview, or the sent / read ticks next to it
    const youPrefix = /^(вы|you):\s*/i;
    const mine = youPrefix.test(preview) || /check|tick|read|sent|delivered/i.test(icons) || !!row.querySelector('.tk');
    preview = preview.replace(youPrefix, '').replace(/^✓✓?\s*/, '');
    const pinned = /закреп|pinned/i.test(label) || /pin/i.test(icons);
    const href = hrefOf(row);
    const unread = counterOf(row);
    return { name, href, key: href ? 'u:' + new URL(href).pathname : (name ? 'n:' + name : ''), preview, time, group, muted, mine, pinned, unread, saved: /^(избранное|saved messages)$/i.test(name) };
  };
  // When the chat's last message was sent, as its row says it («14:05», «вчера», «пн», «12.12»,
  // «12 дек»): [earliest, latest] unix seconds, null = the row shows no time.
  const DAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
  const MONTHS = ['янв', 'фев', 'мар', 'апр', 'ма', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
  const rowTime = (label) => {
    const now = Math.floor(Date.now() / 1000);
    const l = norm(label).toLowerCase();
    let m = /^(\d{1,2}):(\d{2})$/.exec(l);
    const d = new Date();
    if (m) {
      d.setHours(Number(m[1]), Number(m[2]), 0, 0);
      let t = Math.floor(d.getTime() / 1000);
      if (t > now + 60) t -= 86400; // a clock time later than now is yesterday's
      return [t, Math.min(t + 59, now)];
    }
    d.setHours(0, 0, 0, 0);
    const ago = l === 'сегодня' ? 0 : l === 'вчера' ? 1 : DAYS.includes(l) ? ((d.getDay() - DAYS.indexOf(l) + 7) % 7 || 7) : -1;
    if (ago >= 0) d.setDate(d.getDate() - ago);
    else {
      let day = 0; let month = -1; let year = 0;
      if ((m = /^(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?$/.exec(l))) { day = Number(m[1]); month = Number(m[2]) - 1; year = Number(m[3]) || 0; }
      else if ((m = /^(\d{1,2}) ([а-я]{3,9})\.?$/.exec(l))) { day = Number(m[1]); month = MONTHS.findIndex((x) => m[2].startsWith(x)); }
      if (!day || month < 0 || month > 11) return null;
      if (year && year < 100) year += 2000;
      d.setFullYear(year || d.getFullYear(), month, day);
      if (!year && d.getTime() / 1000 > now) d.setFullYear(d.getFullYear() - 1);
    }
    const t = Math.floor(d.getTime() / 1000);
    return [t, Math.min(t + 86399, now)];
  };
  const rowByKey = (key) => rows().find((r) => rowInfo(r).key === key) || null;
  const rowByName = (name) => rows().find((r) => rowInfo(r).name === name) || null;
  const listBox = () => {
    const rs = rows();
    if (!rs.length) return null;
    // the scrolling list that holds the rows
    for (let x = rs[0].parentElement; x && x !== document.body; x = x.parentElement) {
      const st = getComputedStyle(x);
      if (/(auto|scroll)/.test(st.overflowY) && x.contains(rs[rs.length - 1])) return x;
    }
    return rs[0].parentElement;
  };
  const searchField = () => all('input[type=search], input[type=text], input:not([type])').find((f) => !f.closest('[data-label]') && f.getBoundingClientRect().left < W() * 0.5 && f.getBoundingClientRect().top < 160) || null;

  // ---- the open chat (right side)
  const right = (el) => el.getBoundingClientRect().right > W() * 0.4;
  const header = () => {
    const cands = all('.openedChat header, header, [class*=chatHeader], [class*=ChatHeader], [class*=topbar], [class*=TopBar]')
      .filter((h) => right(h) && h.getBoundingClientRect().top < 160 && (narrow() || h.getBoundingClientRect().left > W() * 0.2) && !h.closest('#hv-lb'));
    const h = cands[0] || null;
    if (h) { const ls = named(lines(h)); return { el: h, name: ls[0] || '', sub: ls.slice(1).join(' ').slice(0, 120) }; }
    return { el: null, name: '', sub: '' };
  };
  // the open chat's key: its address when Max put the chat in it, else its name
  const openKey = () => {
    const c = composer();
    const h = header();
    if (!c || !h.name) return null;
    const path = location.pathname.replace(/\/+$/, '');
    const key = path && path !== '' && path !== '/' && !/^\/(chats?|settings|contacts)?$/i.test(path) ? 'u:' + path : 'n:' + h.name;
    return { key, name: h.name, sub: h.sub, group: /участник|подписчик|members|subscribers|канал|групп/i.test(h.sub) };
  };
  const messages = () => {
    const c = all('.messageWrapper, [class*=messageWrapper]').filter(right);
    const top = c.filter((el) => !c.some((o) => o !== el && o.contains(el)));
    return top.map((el) => {
      const k = cls(el) + ' ' + Array.from(el.querySelectorAll('[class*=--isOut], [class*=--out], .message--isOut')).map(cls).join(' ');
      const out = /messageWrapper--(out|isOut)|message--isOut|--isOut/.test(k);
      const raw = String(el.innerText || el.textContent || '').split('\n');
      while (raw.length && (!norm(raw[raw.length - 1]) || TIME.test(norm(raw[raw.length - 1])) || /^(изменено|ред\.?|edited)$/i.test(norm(raw[raw.length - 1])))) raw.pop();
      const text = raw.join('\n').trim();
      let media = '';
      if (el.querySelector('.sticker, [class*=sticker]')) media = 'Стикер';
      else if (el.querySelector('audio, [class*=voice], [class*=Voice]')) media = 'Голосовое';
      else if (el.querySelector('img, video, [class*=photo], [class*=media]')) media = 'Фото';
      else if (el.querySelector('[class*=file], [class*=File]')) media = 'Файл';
      return { out, text: text.slice(0, 4000), media };
    }).filter((m) => m.text || m.media);
  };
  const sendButton = () => {
    const f = composer(); if (!f) return null;
    const box = f.closest('footer, form, [class*=composer], [class*=Composer], [class*=input]') || f.parentElement;
    const btns = all('button, [role=button]', box && box.parentElement ? box.parentElement : document);
    return btns.find((b) => /отправить|send/i.test(norm(b.getAttribute('aria-label') || b.title || b.textContent)))
      || btns.filter((b) => b.getBoundingClientRect().left > f.getBoundingClientRect().right - 8).pop() || null;
  };
  const click = (row) => {
    const t = row.matches('a[href], button, [role=button], [role=link]') ? row : (row.querySelector('a[href], [role=link], button') || row);
    for (const type of ['mousedown', 'mouseup']) t.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
    t.click();
  };
  // «Прочитать всё» of a row's own right-click menu (the languages Max has); false = the menu has no such item
  const READ = /^(прочитать вс[её]|read all|прачытаць усё|барлығын оқу|баарын окуу|hammasini o.qish|leer todo|ler tudo|tout lire)$/i;
  const pause = (ms) => new Promise((ok) => setTimeout(ok, ms));
  const markRead = async (row) => {
    if (row.matches('.chat')) { const n = row.querySelector('.cnt'); if (n) n.remove(); return true; } // the demo page
    const r = row.getBoundingClientRect();
    const t = row.matches('a[href], button, [role=button]') ? row : (row.querySelector('a[href], button, [role=button]') || row);
    window.__hvReadMenu = true; // not the user's right click: labels.js shows no menu of its own
    try { t.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, view: window, button: 2, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 })); } finally { window.__hvReadMenu = false; }
    for (let i = 0; i < 12; i++) {
      await pause(80);
      const item = all('[role=menuitem], [popover] button, [role=menu] button, dialog button, button').find((b) => READ.test(norm(b.innerText || b.textContent)));
      if (item) { item.click(); await pause(250); return true; }
    }
    const close = new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true });
    (document.activeElement || document.body).dispatchEvent(close);
    return false;
  };
  // ---- the message field (Lexical), as in Hivo WA
  // The field's text; an emoji may be a picture there, its alt is the emoji itself.
  const said = (el) => {
    if (!el || !el.querySelector('img')) return norm(el && (el.innerText || el.value));
    const c = el.cloneNode(true);
    c.querySelectorAll('img').forEach((i) => i.replaceWith(i.getAttribute('data-plain-text') || i.alt || ''));
    c.querySelectorAll('br').forEach((b) => b.replaceWith(' '));
    c.querySelectorAll('p, div').forEach((b) => b.append(' '));
    return norm(c.textContent);
  };
  // The field ignores execCommand('delete') on a selection it has not seen yet; it takes the same delete as an input event.
  const clear = (f) => {
    f.focus();
    document.execCommand('selectAll');
    const ev = new InputEvent('beforeinput', { inputType: 'deleteContentBackward', bubbles: true, cancelable: true });
    f.dispatchEvent(ev);
    if (!ev.defaultPrevented) document.execCommand('delete');
  };
  // The field takes a paste but shows it only after this script has ended: an empty field right after the paste does
  // not mean it failed, and typing the text in as well would double it. A field that took the paste cancels the event.
  const put = (f, t) => {
    if (said(f)) clear(f); else f.focus();
    let refused = true;
    try {
      const dt = new DataTransfer(); dt.setData('text/plain', t);
      refused = f.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    } catch (e) { /* typed in below */ }
    if (refused) document.execCommand('insertText', false, t);
  };
  // What an older version left behind: the text put in twice (or more) and never sent.
  const copies = (have, one) => { const h = have.replace(/ /g, ''); const o = one.replace(/ /g, ''); const n = o ? h.length / o.length : 0; return n > 0 && n % 1 === 0 && h === o.repeat(n) ? n : 0; };
  // The same when the text is not known. A person's draft is not that: long halves of several words, the same to the letter.
  const leftover = (have) => { const h = have.replace(/ /g, ''); const n = h.length / 2; return n >= 12 && n % 1 === 0 && h.slice(0, n) === h.slice(n) && have.split(' ').length > 3; };
  const dark = () => {
    const bg = getComputedStyle(document.body).backgroundColor.match(/\d+/g);
    if (bg && bg.length >= 3 && !(bg.length === 4 && bg[3] === '0')) return (Number(bg[0]) + Number(bg[1]) + Number(bg[2])) / 3 < 100;
    return matchMedia('(prefers-color-scheme: dark)').matches;
  };
  // Max's own bottom bar on a phone (Контакты, Звонки, Чаты, Настройки): the Hivo capsule lies over it, so the app
  // opens its sections from here. false: there is no bar (a wide window, the sign-in, an open chat).
  const TABS = ['contacts', 'calls', 'chats', 'settings'];
  const tab = (name) => {
    const bar = document.querySelector('nav[class*=tabbar]');
    const b = bar && bar.children.length === TABS.length && bar.children[TABS.indexOf(name)].querySelector('button');
    if (!b) return false;
    if (!/button--active/.test(cls(b))) b.click();
    return true;
  };
  window.__hvDom = { tab, shown, all, norm, composer, loggedOut, rows, rowFrom, rowInfo, rowByKey, rowByName, rowTime, counterOf, listBox, searchField, header, openKey, messages, sendButton, click, markRead, said, clear, put, copies, leftover, dark, narrow };
})();
