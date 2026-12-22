// The auto-reply's eyes in a Max page (web.max.ru), run by Hivo Max with webview.eval() about
// once a second until it reports (autoreply.rs). Like broadcast.js it never waits on its own
// timers (a hidden page gets them throttled) and reports through the page title (no IPC).
//
// job.mode:
//   'scan'  — the chat list: chats with an unread counter (name, link, count, a group hint), the
//             chat that is open now and its last message, how long since the user last touched
//             this page, whether the message field holds a draft. Changes nothing.
//   'open'  — clicks the chat job.name / job.href in the list, waits until it is open, then reads it.
//   'read'  — reads the open chat: its header (a group or channel says «участники» / «подписчики»)
//             and the last ~20 messages with their direction.
//   'list'  — a narrow page (a phone: Hivo Max for Android) shows either the chat list or one chat:
//             goes back from the open chat to the list (Max's back button, else history.back()).
// Narrow pages (under 700 px) have no list beside the chat: the list is read only while no chat is
// open, and the header and the counters may sit anywhere across the width.
// Selectors: Max (Svelte) marks messages with .messageWrapper and own ones with
// .messageWrapper--out / --isOut (as motion.js knows them); the chat list, the counters and the
// header are found by shape (a short number in a pill, the first line of a row), because Max's
// class names there change. If Max changes its layout, scan finds nothing and the bot simply stays
// quiet; it never guesses where to type (the send step is broadcast.js, which checks the chat).
(() => {
  const job = __JOB__;
  const TAG = '⁣HVA:';
  // The last time the user touched this page with a real key or pointer (not our script).
  if (!window.__hvaIn) {
    window.__hvaIn = Date.now();
    const mark = (e) => { if (e.isTrusted) window.__hvaIn = Date.now(); };
    for (const ev of ['keydown', 'pointerdown', 'wheel', 'touchstart']) window.addEventListener(ev, mark, { capture: true, passive: true });
  }
  let s = window.__hva;
  if (!s || s.nonce !== job.nonce) s = window.__hva = { nonce: job.nonce, t: Date.now(), phase: 'start', done: null, oldTitle: s && s.oldTitle };
  const report = (r) => {
    const text = TAG + job.nonce + ':' + JSON.stringify(r);
    if (window.__hvSay && window.__hvSay(text)) return; // too long for a title (guard.rs)
    if (!document.title.startsWith(TAG)) s.oldTitle = document.title;
    document.title = text;
  };
  if (s.done) { report(s.done); return; }
  const age = Date.now() - s.t;
  const go = (phase) => { s.phase = phase; s.t = Date.now(); };
  const fin = (r, extra) => { s.done = Object.assign({ r }, extra || {}); report(s.done); };

  const shown = (el) => !!el && el.isConnected && el.getClientRects().length > 0;
  const all = (sel, root) => Array.from((root || document).querySelectorAll(sel)).filter(shown);
  const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  const text = (el) => norm(el && (el.innerText || el.textContent));
  const lines = (el) => String((el && (el.innerText || el.textContent)) || '').split('\n').map(norm).filter(Boolean);
  // an avatar without a photo shows initials («ИС»): not a name
  const INITIALS = /^[A-ZА-ЯЁ0-9]{1,3}$/;
  const named = (ls) => ls.filter((l) => !INITIALS.test(l));
  const cls = (el) => (el && typeof el.className === 'string' ? el.className : '');
  const W = () => window.innerWidth || 1200;
  const narrow = W() < 700;
  const TIME = /^\d{1,2}:\d{2}$/;
  const DAY = /^(вчера|сегодня|пн|вт|ср|чт|пт|сб|вс|\d{1,2}[./]\d{1,2}([./]\d{2,4})?|\d{1,2} [а-я]{3,9}\.?)$/i;
  const composer = () => {
    const list = all('[contenteditable][role=textbox]').filter((el) => !el.closest('dialog'));
    return list[list.length - 1] || null;
  };
  const loggedOut = () => /Войти по QR|Войти по номеру телефона/.test(document.body ? document.body.innerText : '');

  // ---- the chat list (left column) ----
  const rowOk = (el) => {
    const r = el.getBoundingClientRect();
    return r.left < W() * 0.5 && r.width > 140 && r.height >= 36 && r.height <= 120 && !el.closest('dialog, [role=menu], [role=dialog], #hv-lb, #hv-tpl, #hv-lb-list, #hv-lb-own, #hv-tabs');
  };
  const ROWS = 'a[href], [role=listitem], [role=row], [role=option], [role=link], [role=button], button, [class*=chatListItem], [class*=ChatListItem], [class*=cell]';
  // the biggest ancestor that is still row-sized (the list itself is taller)
  const rowFrom = (el) => {
    let row = null;
    for (let x = el; x && x !== document.body; x = x.parentElement) if (rowOk(x)) row = x; else if (row) break;
    return row;
  };
  const rows = () => {
    const c = all(ROWS).filter(rowOk);
    // the outermost of nested matches is the row
    return c.filter((el) => !c.some((o) => o !== el && o.contains(el)));
  };
  const COUNTER = /^\d{1,4}\+?$/;
  const filled = (el) => { const bg = getComputedStyle(el).backgroundColor; return !!bg && bg !== 'transparent' && !/^rgba\(\d+, \d+, \d+, 0\)$/.test(bg); };
  const counterOf = (row) => {
    for (const el of row.querySelectorAll('span, div, i, b, em')) {
      if (el.children.length || !shown(el)) continue;
      const t = norm(el.textContent);
      if (!COUNTER.test(t)) continue;
      const r = el.getBoundingClientRect();
      if (r.height > 30 || r.width > 64) continue;
      const pill = filled(el) || (el.parentElement && el.parentElement !== row && filled(el.parentElement))
        || /counter|badge|unread/i.test(cls(el) + ' ' + cls(el.parentElement));
      if (pill) return parseInt(t, 10);
    }
    return 0;
  };
  // rows with an unread counter, found from the counters (no need to know the row's class)
  const unreadRows = () => {
    const out = [];
    for (const el of all('span, div, i, b, em')) {
      if (el.children.length || !COUNTER.test(norm(el.textContent))) continue;
      const r = el.getBoundingClientRect();
      if ((!narrow && r.left > W() * 0.5) || r.height > 30 || r.width > 64) continue;
      const row = rowFrom(el);
      if (row && !out.includes(row) && counterOf(row)) out.push(row);
    }
    return out;
  };
  // the row of a chat by its name (an open-by-name when it has no counter)
  const rowByName = (name) => {
    for (const el of all('span, div, b, strong, a, p')) {
      if (el.children.length > 1 || norm(el.textContent) !== name || (!narrow && el.getBoundingClientRect().left > W() * 0.5)) continue;
      const row = rowFrom(el);
      if (row) return row;
    }
    return null;
  };
  const hrefOf = (row) => { const a = row.matches('a[href]') ? row : row.querySelector('a[href]'); return a ? new URL(a.getAttribute('href'), location.href).href : ''; };
  const rowInfo = (row) => {
    const ls = named(lines(row)).filter((l) => !TIME.test(l) && !DAY.test(l) && !COUNTER.test(l));
    const name = ls[0] || '';
    const preview = ls.slice(1).join(' ').slice(0, 160);
    const label = norm([row.getAttribute('aria-label'), row.title, ...Array.from(row.querySelectorAll('svg[aria-label], [aria-label] svg, svg title')).map((x) => x.getAttribute ? (x.getAttribute('aria-label') || x.textContent) : '')].join(' '));
    // A group or a channel: said in a label, or the preview starts with «Имя: » (sender of the last message).
    const group = /групп|канал|сообществ|group|channel/i.test(label) || /^(?!вы:)[A-ZА-ЯЁ][^:]{0,28}:\s/i.test(preview);
    // a chat with notifications off: said in a label, or a mute icon (an svg named so; text
    // classes like «muted» for grey text do not count)
    const icons = Array.from(row.querySelectorAll('svg, use')).map((x) => (x.getAttribute('class') || '') + ' ' + (x.getAttribute('href') || x.getAttribute('xlink:href') || '')).join(' ');
    const muted = /без звука|звук выключен|уведомления выключены|\bmuted\b/i.test(label) || /mute|sound-?off|bell-?off/i.test(icons);
    return { name, href: hrefOf(row), preview, group, muted, saved: /^(избранное|saved messages)$/i.test(name) };
  };

  // ---- the open chat (right side) ----
  const right = (el) => el.getBoundingClientRect().right > W() * 0.4;
  const header = () => {
    const c = composer();
    const cands = all('.openedChat header, header, [class*=chatHeader], [class*=ChatHeader], [class*=topbar], [class*=TopBar]')
      .filter((h) => right(h) && h.getBoundingClientRect().top < 160 && (narrow || h.getBoundingClientRect().left > W() * 0.2));
    const h = cands[0];
    if (h) { const ls = named(lines(h)); return { name: ls[0] || '', sub: ls.slice(1).join(' ').slice(0, 120) }; }
    // fallback: the selected row of the list
    const sel = rows().find((r) => r.getAttribute('aria-selected') === 'true' || r.getAttribute('aria-current') || /active|selected|current/i.test(cls(r)));
    return { name: sel ? rowInfo(sel).name : '', sub: '', weak: !c };
  };
  const kindOf = (sub) => /участник|подписчик|members|subscribers|канал|групп/i.test(sub) ? 'group' : /(^|\s)(бот|bot)(\s|$)/i.test(sub) ? 'bot' : 'private';
  const messages = () => {
    const c = all('.messageWrapper, [class*=messageWrapper]').filter(right);
    const top = c.filter((el) => !c.some((o) => o !== el && o.contains(el)));
    return top.slice(-20).map((el) => {
      const k = cls(el) + ' ' + Array.from(el.querySelectorAll('[class*=--isOut], [class*=--out], .message--isOut')).map(cls).join(' ');
      const out = /messageWrapper--(out|isOut)|message--isOut|--isOut/.test(k);
      let ls = lines(el);
      let t = '';
      while (ls.length && (TIME.test(ls[ls.length - 1]) || /^(изменено|ред\.?|edited)$/i.test(ls[ls.length - 1]))) { const l = ls.pop(); if (TIME.test(l) && !t) t = l; }
      let body = ls.join('\n').trim();
      if (!body) {
        if (el.querySelector('.sticker, [class*=sticker]')) body = '[стикер]';
        else if (el.querySelector('audio, [class*=voice], [class*=Voice]')) body = '[голосовое сообщение]';
        else if (el.querySelector('img, video, [class*=photo], [class*=media]')) body = '[фото или видео]';
        else if (el.querySelector('[class*=file], [class*=File]')) body = '[файл]';
      }
      return { out, text: body.slice(0, 2000), t };
    }).filter((m) => m.text);
  };
  const idle = () => Date.now() - window.__hvaIn;
  const now = new Date();
  const clock = now.getHours() * 60 + now.getMinutes();
  const chatData = () => {
    const h = header();
    const c = composer();
    return { href: location.href, name: h.name, sub: h.sub, kind: kindOf(h.sub), messages: messages(), draft: !!(c && text(c)), composer: !!c, idle: idle(), focus: document.hasFocus(), clock };
  };

  if (loggedOut()) return fin('logged_out');
  switch (job.mode) {
    case 'scan': {
      const chats = [];
      // a phone with a chat open: no list on screen, only that chat
      const seen = narrow && composer() ? [] : unreadRows();
      if (!(narrow && composer())) for (const row of rows()) if (!seen.includes(row) && counterOf(row)) seen.push(row);
      for (const row of seen) {
        const n = counterOf(row);
        if (!n) continue;
        const info = rowInfo(row);
        if (info.name) chats.push(Object.assign(info, { unread: n }));
        if (chats.length >= 20) break;
      }
      const c = composer();
      const m = c ? messages() : [];
      const open = c ? { href: location.href, name: header().name, last: m[m.length - 1] || null, n: m.length } : null;
      return fin('scan', { chats, open, idle: idle(), focus: document.hasFocus(), draft: !!(c && text(c)), list: narrow && c ? 0 : rows().length + seen.length, narrow, clock });
    }
    case 'open': {
      if (s.phase === 'start') {
        const want = (r) => { const i = rowInfo(r); return (job.href && i.href === job.href) || i.name === job.name; };
        const row = unreadRows().find(want) || rows().find(want) || rowByName(job.name);
        if (!row) return age > 4000 ? fin('no_item') : undefined;
        s.prevHref = location.href;
        const target = row.matches('a[href], button, [role=button], [role=link]') ? row : (row.querySelector('a[href], [role=link], button') || row);
        target.click();
        return go('wait');
      }
      if (s.phase === 'wait') {
        const h = header();
        const opened = composer() && (h.name === job.name || (job.href && location.href === job.href) || (location.href !== s.prevHref && !h.weak));
        if (opened && age > 700) return fin('chat', chatData());
        return age > 10000 ? fin('not_opened', { name: h.name }) : undefined;
      }
      return fin('error');
    }
    case 'list': {
      if (!narrow || !composer()) return fin('list');
      if (s.phase === 'start') {
        if (text(composer())) return fin('draft');
        const BACK = /^(назад|back|закрыть чат)$/i;
        const top = all('button, [role=button], a[href]').filter((b) => b.getBoundingClientRect().top < 120 && b.getBoundingClientRect().left < W() * 0.3);
        const back = top.find((b) => BACK.test(norm(b.getAttribute('aria-label') || b.title || b.textContent))) || null;
        if (back) back.click(); else history.back();
        return go('wait');
      }
      if (s.phase === 'wait') return !composer() && rows().length ? fin('list') : age > 5000 ? fin('still_open') : undefined;
      return fin('error');
    }
    case 'read': {
      if (!composer()) return fin('no_chat');
      return fin('chat', chatData());
    }
    default:
      return fin('error');
  }
})();
