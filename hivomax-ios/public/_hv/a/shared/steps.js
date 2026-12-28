// Скопировано из hivomax/src/{autoreply,broadcast,repeat}.js (HEAD, f31eea7) скриптом hivomax-ios/tools/sync-shared.sh. Не править здесь.
window.__hvSteps = window.__hvSteps || {};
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
window.__hvSteps.autoreply = (job) => {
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
};
// One step of sending one broadcast message in a Max page (web.max.ru), run by Hivo Max with
// webview.eval() about once a second until it reports. Hivo Max drives the timing from Rust: a
// hidden page gets its timers throttled, so this script never waits on its own timers.
//
// It does what a person does by hand: types the number into the chat search, presses
// «Найти по номеру» (Max opens the chat with that person, nothing is added to contacts), puts the
// text into the message field as a normal new message (not a forward) and presses send.
// Photos and documents: Hivo Max puts their bytes into window.__hvbParts beforehand (base64
// pieces); they are pasted into the field the way a pasted file is, Max uploads them and shows
// them above the field, and the message is sent once every upload is done.
// Bold, italic, strikethrough: broadcast.rs takes the user's **…**, __…__, ~~…~~ out of the text
// and passes where they were (job.marks, UTF-16 offsets). The text is pasted as rich text (HTML
// with <strong>/<em>/<s>), which Max's field (Lexical) turns into its own formatting; if that does
// not take, it is typed piece by piece with Max's own hotkeys in between (Ctrl+B, Ctrl+I,
// Ctrl+Shift+X). Max sends formatted text as message elements STRONG / EMPHASIZED / STRIKETHROUGH.
// The result goes back through the page title: the Max page has no IPC (see main.rs).
// job.here (the auto-reply, autoreply.rs): no search, the chat that is open now gets the text;
// a draft in its field is left alone (draft_present), and after the send the step checks that the
// text appeared as our last message (`appeared`).
window.__hvSteps.broadcast = (job) => {
  const TAG = '⁣HVB:';
  let s = window.__hvb;
  if (!s || s.nonce !== job.nonce) {
    s = window.__hvb = { nonce: job.nonce, phase: job.here ? 'insert' : 'start', t: Date.now(), done: null, tries: 0, oldTitle: s && s.oldTitle };
    if (job.here) s.chatHref = location.href;
  }
  const report = (r) => {
    const text = TAG + job.nonce + ':' + JSON.stringify(r);
    if (window.__hvSay && window.__hvSay(text)) return; // too long for a title (guard.rs)
    if (!document.title.startsWith(TAG)) s.oldTitle = document.title;
    document.title = text;
  };
  if (s.done) { report(s.done); return; }

  const now = Date.now();
  const age = now - s.t;
  const go = (phase) => { s.phase = phase; s.t = Date.now(); };
  const fin = (r, extra) => { s.done = Object.assign({ r, phase: s.phase }, extra || {}); report(s.done); };
  const shown = (el) => !!el && el.isConnected && el.getClientRects().length > 0;
  const all = (sel) => Array.from(document.querySelectorAll(sel)).filter(shown);
  const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim();
  const text = (el) => norm(el && (el.innerText || el.textContent));
  // Max telling the account to slow down or that it is restricted.
  const LIMIT = /слишком много|слишком часто|попробуйте позже|повторите попытку позже|ограничен|заблокирован|подозрительн|спам|превышен|лимит/i;
  const notices = () => all('dialog[open], [role=alert], [role=status], [class*=snack], [class*=toast], [class*=Snack], [class*=Toast]')
    .map(text).filter(Boolean);
  const limitNotice = () => notices().find((t) => LIMIT.test(t) && !(s.seen || []).includes(t));
  const composer = () => {
    const list = all('[contenteditable][role=textbox]').filter((el) => !el.closest('dialog'));
    return list[list.length - 1] || null;
  };
  // The chat search above the chat list. Max (2026-12) labels it «Найти»; earlier «Поиск».
  // Inputs inside a dialog or a chat (search in the chat's history) do not count; the chat list
  // is on the left, so the leftmost one wins.
  const SEARCH = /^(найти|поиск|search)(\s|$)/i;
  const leftSide = (el) => el.getBoundingClientRect().left < window.innerWidth / 2;
  const searchInput = () => all('input').filter((i) => i.type !== 'tel' && !i.closest('dialog') && leftSide(i)
    && (SEARCH.test(norm(i.placeholder)) || SEARCH.test(norm(i.getAttribute('aria-label')))))
    .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0];
  // A narrow Max shows a search button instead of the field.
  const searchButton = () => all('button, [role=button]').find((b) => !b.closest('dialog, [role=menu]') && leftSide(b)
    && /^(найти|поиск|search)$/i.test(norm(b.getAttribute('aria-label') || b.title || text(b))));
  const setInput = (el, value) => {
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  // Max's field (Lexical) ignores execCommand('delete') on a selection it has not seen yet; it
  // takes the same delete as an input event.
  const clearComposer = (c) => {
    c.focus();
    const r = document.createRange();
    r.selectNodeContents(c);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    const ev = new InputEvent('beforeinput', { inputType: 'deleteContentBackward', bubbles: true, cancelable: true });
    c.dispatchEvent(ev);
    if (!ev.defaultPrevented) document.execCommand('delete');
  };
  // What the Автоповтор of 0.3.32 and older left in a chat: a whole message put in twice and never sent (Max keeps it
  // with the chat). A person's draft is not that: long halves of several words, the same to the letter.
  const leftover = (have) => {
    const h = have.replace(/ /g, ''); const n = h.length / 2;
    return n >= 12 && n % 1 === 0 && h.slice(0, n) === h.slice(n) && have.split(' ').length > 3;
  };
  const files = job.files || [];
  // The attachments shown above the message field (Max: «Вложения сообщения»).
  const attachList = (c) => {
    let box = c;
    for (let i = 0; i < 10 && box; i++) {
      box = box.parentElement;
      if (!box) break;
      const l = box.querySelector('[role=list][aria-label="Вложения сообщения"], .attaches [role=list]');
      if (l && shown(l)) return l;
    }
    return null;
  };
  const attachItems = (c) => { const l = c && attachList(c); return l ? Array.from(l.querySelectorAll('[role=listitem]')) : []; };
  const clearAttaches = (c) => {
    for (const it of attachItems(c)) {
      const rm = it.querySelector('button[class*=removeBtn]') || Array.from(it.querySelectorAll('button')).find((b) => /удалить/i.test(b.getAttribute('aria-label') || ''));
      if (rm) rm.click();
    }
  };
  const buildFiles = () => {
    const P = (window.__hvbParts || {})[job.nonce];
    if (!P) return null;
    const out = [];
    for (let i = 0; i < files.length; i++) {
      const chunks = [];
      for (let j = 0; j < files[i].parts; j++) {
        const b64 = P[i + ':' + j];
        if (b64 === undefined) return null;
        const bin = atob(b64);
        const u = new Uint8Array(bin.length);
        for (let k = 0; k < bin.length; k++) u[k] = bin.charCodeAt(k);
        chunks.push(u);
      }
      out.push(new File(chunks, files[i].name, { type: files[i].type || 'application/octet-stream', lastModified: Date.now() }));
    }
    return out;
  };
  // The text in runs of one format: [[piece, 'b'|'i'|'s'|'bi'|…|''], …].
  const marks = job.marks || [];
  const runs = () => {
    const f = Array.from({ length: job.text.length }, () => '');
    for (const m of marks) for (let k = m.offset; k < m.offset + m.length && k < f.length; k++) if (!f[k].includes(m.kind)) f[k] += m.kind;
    const out = [];
    for (let k = 0; k < job.text.length; k++) {
      const key = ['b', 'i', 's'].filter((x) => f[k].includes(x)).join('');
      const last = out[out.length - 1];
      if (last && last[1] === key) last[0] += job.text[k]; else out.push([job.text[k], key]);
    }
    return out;
  };
  const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  // white-space: pre-wrap keeps spaces and line breaks the way Lexical's own copy does.
  const richHtml = () => '<span style="white-space: pre-wrap;">' + runs().map(([t, k]) => {
    let h = esc(t);
    if (k.includes('s')) h = '<s>' + h + '</s>';
    if (k.includes('i')) h = '<em>' + h + '</em>';
    if (k.includes('b')) h = '<strong>' + h + '</strong>';
    return h;
  }).join('') + '</span>';
  // Which formats a piece of the field shows (Max draws them as <strong>, <em>, a struck class).
  const fmtOf = (node, c) => {
    let k = '';
    for (let el = node.parentElement; el && el !== c.parentElement; el = el.parentElement) {
      const st = getComputedStyle(el);
      const cls = typeof el.className === 'string' ? el.className : '';
      if (!k.includes('b') && (Number(st.fontWeight) >= 600 || /^(B|STRONG)$/.test(el.tagName) || /\bbold\b/i.test(cls))) k += 'b';
      if (!k.includes('i') && (/italic|oblique/.test(st.fontStyle) || /^(I|EM)$/.test(el.tagName) || /\bitalic\b/i.test(cls))) k += 'i';
      if (!k.includes('s') && (/line-through/.test(st.textDecorationLine || st.textDecoration || '') || /^(S|DEL|STRIKE)$/.test(el.tagName) || /strike/i.test(cls))) k += 's';
      if (el === c) break;
    }
    return k;
  };
  // The field shows exactly the wanted bold / italic / struck pieces.
  const fmtOk = (c) => {
    if (!marks.length) return true;
    const want = { b: '', i: '', s: '' }, got = { b: '', i: '', s: '' };
    for (const [t, k] of runs()) for (const x of k) want[x] += t;
    const w = document.createTreeWalker(c, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) for (const x of fmtOf(n, c)) got[x] += n.data;
    const sq = (t) => t.replace(/\s+/g, '');
    return ['b', 'i', 's'].every((x) => sq(want[x]) === sq(got[x]));
  };
  const pasteText = (c) => {
    c.focus();
    const dt = new DataTransfer();
    dt.setData('text/plain', job.text);
    if (marks.length) dt.setData('text/html', richHtml());
    c.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  };
  // Typed the way a person does: a piece, the format hotkey, the next piece…
  const mac = /Mac|iPhone|iPad/.test(navigator.platform || '');
  const KEYS = { b: { key: 'b', code: 'KeyB', keyCode: 66 }, i: { key: 'i', code: 'KeyI', keyCode: 73 }, s: { key: 'X', code: 'KeyX', keyCode: 88, shiftKey: true } };
  const hotkey = (c, x) => c.dispatchEvent(new KeyboardEvent('keydown', Object.assign({ bubbles: true, cancelable: true, ctrlKey: !mac, metaKey: mac }, KEYS[x])));
  const typeText = (c) => {
    c.focus();
    if (!marks.length) { document.execCommand('insertText', false, job.text); return; }
    // A line break as an input event: never an Enter key, which would send the message.
    const lineBreak = () => {
      const ev = new InputEvent('beforeinput', { inputType: 'insertLineBreak', bubbles: true, cancelable: true });
      c.dispatchEvent(ev);
      if (!ev.defaultPrevented) document.execCommand('insertLineBreak');
    };
    let cur = '';
    for (const [t, k] of runs()) {
      for (const x of 'bis') if (cur.includes(x) !== k.includes(x)) hotkey(c, x);
      cur = k;
      t.split('\n').forEach((line, n) => {
        if (n) lineBreak();
        if (line) document.execCommand('insertText', false, line);
      });
    }
    for (const x of cur) hotkey(c, x);
  };
  const escape = (el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));

  // The person does not accept messages from strangers: about them, not about the account.
  // The auto-reply starts in the open chat: notices already on screen are not about this send.
  if (job.here && !s.seen) s.seen = notices();
  const RECIPIENT = /ограничил|запретил|не принимает|только (от )?контакт|нельзя написать/i;
  const limit = s.phase !== 'start' && limitNotice();
  if (limit && RECIPIENT.test(limit)) return fin('recipient_blocked', { text: limit.slice(0, 200) });
  // A file Max could not take is about the file, not about the account.
  if (limit && ['attach', 'upload'].includes(s.phase) && /не удалось (загрузить|добавить|подготовить|отправить файл)/i.test(limit)) {
    const c = composer();
    if (c) { clearAttaches(c); if (text(c)) clearComposer(c); }
    return fin('attach_failed', { text: limit.slice(0, 200) });
  }
  if (limit) {
    return fin(['send', 'sent', 'settle'].includes(s.phase) ? 'limited_after_send' : 'limited', { text: limit.slice(0, 200) });
  }

  switch (s.phase) {
    case 'start': {
      const input = searchInput();
      if (!input) {
        const body = document.body ? document.body.innerText : '';
        if (/Войти по QR|Войти по номеру телефона/.test(body)) return fin('logged_out');
        // Another tab (settings, calls) is open: go to the chat list.
        const chats = all('button, a, [role=tab]').find((b) => /^чаты$/i.test(norm(b.getAttribute('aria-label') || text(b))));
        if (chats && !s.navTried) { s.navTried = true; chats.click(); return; }
        const btn = searchButton();
        if (btn && (s.searchTried || 0) < 3 && age > 1000 * (s.searchTried || 0)) { s.searchTried = (s.searchTried || 0) + 1; btn.click(); return; }
        if (age > 15000) {
          // What the page showed instead: tells a page that did not load (proxy) from a changed Max.
          const what = !document.body || !location.host.endsWith('max.ru') ? 'не страница Max: ' + location.href
            : norm(document.title + ' · ' + document.body.innerText).slice(0, 160);
          return fin('no_search', { text: what });
        }
        return;
      }
      const open = document.querySelector('dialog[open]');
      if (open && s.tries++ < 3) { escape(open); return; }
      // A chat is open, and it may be this very person's: then the address would not change and the
      // step could not tell that the search opened it. Leave the chat first: Escape, then Max's start
      // address. If the page keeps the chat, its address is put back and everything goes as before.
      if (composer() && !/^\/?$/.test(location.pathname) && s.left !== 'no') {
        const now = Date.now();
        if (!s.left) { s.left = 'esc'; s.leftAt = now; s.chatWas = location.href; escape(composer()); return; }
        if (s.left === 'esc' && now - s.leftAt > 900) {
          s.left = 'root'; s.leftAt = now;
          history.replaceState(history.state, '', '/');
          dispatchEvent(new PopStateEvent('popstate', { state: history.state }));
          return;
        }
        if (s.left === 'esc') return;
      }
      if (s.left === 'root' && composer()) {
        if (Date.now() - s.leftAt < 2000) return;
        s.left = 'no';
        history.replaceState(history.state, '', s.chatWas);
      }
      s.seen = notices();
      s.prevHref = location.href;
      setInput(input, job.phone);
      return go('button');
    }
    case 'button': {
      const btn = all('button, [role=button], a').find((b) => /найти по номеру/i.test(text(b)) && !b.closest('[role=menu]'));
      if (btn) { btn.click(); return go('chat'); }
      return age > 8000 ? fin('no_button') : undefined;
    }
    case 'chat': {
      const dlg = all('dialog[open]').find((d) => /не нашли|не найден|нет в max|пригласите/i.test(text(d)));
      if (dlg) {
        const close = Array.from(dlg.querySelectorAll('button')).find((b) => /закрыть|отмена|понятно/i.test(b.getAttribute('aria-label') || text(b)));
        if (close) close.click(); else escape(dlg);
        const input = searchInput();
        if (input) setInput(input, '');
        return fin('not_found');
      }
      const c = composer();
      if (location.href !== s.prevHref && c) {
        s.chatHref = location.href;
        const input = searchInput();
        if (input) setInput(input, '');
        return go('insert');
      }
      if (age > 15000) {
        const fresh = notices().filter((t) => !(s.seen || []).includes(t));
        return fin(location.href !== s.prevHref ? 'no_composer' : 'chat_not_opened', { text: (fresh[0] || '').slice(0, 200) });
      }
      return;
    }
    case 'insert': {
      const c = composer();
      if (!c) return fin('no_composer');
      if (location.href !== s.chatHref) return fin('interrupted');
      // Someone's unsent text in this chat: do not wipe it.
      if (text(c) || attachItems(c).length) {
        if (s.wiped || attachItems(c).length || !leftover(text(c))) return fin('draft_present');
        s.wiped = true;
        clearComposer(c); // the field shows it empty only after this script has ended: the text goes in on the next step
        return go('insert');
      }
      pasteText(c);
      return go('verify');
    }
    case 'verify': {
      const c = composer();
      if (!c) return fin('no_composer');
      if (location.href !== s.chatHref) return fin('interrupted');
      const same = text(c) === norm(job.text);
      if (same && fmtOk(c)) return go(files.length ? 'attach' : 'send');
      // The text is right but not the formats: type it once more with the hotkeys; if even that
      // does not take, it goes without them (the marks are gone from the text anyway).
      if (same && (s.typed || age < 600)) {
        if (!s.typed) return;
        if (age < 600) return;
        s.fmtLost = true;
        return go(files.length ? 'attach' : 'send');
      }
      if ((same || age > 1500) && !s.typed) {
        s.typed = true;
        s.t = Date.now();
        if (text(c)) clearComposer(c);
        typeText(c);
        return;
      }
      if (age > 5000) {
        if (text(c)) clearComposer(c);
        return fin('insert_failed');
      }
      return;
    }
    case 'attach': {
      const c = composer();
      if (!c) return fin('no_composer');
      if (location.href !== s.chatHref) return fin('interrupted');
      const list = buildFiles();
      if (!list) {
        if (age > 20000) { clearComposer(c); return fin('attach_missing'); }
        return;
      }
      s.seen = notices();
      c.focus();
      const dt = new DataTransfer();
      for (const f of list) dt.items.add(f);
      c.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      delete (window.__hvbParts || {})[job.nonce];
      return go('upload');
    }
    case 'upload': {
      const c = composer();
      if (!c) return fin('no_composer');
      if (location.href !== s.chatHref) return fin('interrupted');
      const items = attachItems(c);
      const fresh = () => notices().filter((t) => !(s.seen || []).includes(t))[0] || '';
      const bad = items.map((it) => it.querySelector('[class*=error], [role=alert]')).find(Boolean);
      const failed = (r, t) => { clearAttaches(c); if (text(c)) clearComposer(c); return fin(r, { text: String(t || '').slice(0, 200) }); };
      if (bad) return failed('attach_failed', text(bad) || fresh());
      // Max refused some files (not allowed in this chat, too many…): a snackbar says so.
      if (age > 1500 && items.length < files.length && /не удалось|слишком много|нельзя|недоступ/i.test(fresh())) return failed('attach_failed', fresh());
      if (items.length < files.length) return age > 15000 ? failed('attach_failed', fresh()) : undefined;
      const busy = items.some((it) => it.querySelector('[class*=progress]'));
      if (!busy && age > 1200) {
        // The text must still be there, as it was.
        if (text(c) !== norm(job.text)) return failed('interrupted');
        return go('send');
      }
      return age > (job.uploadMs || 60000) ? failed('upload_timeout') : undefined;
    }
    case 'send': {
      const c = composer();
      if (!c) return fin('no_composer');
      // Another chat got opened meanwhile: never send the text there.
      if (location.href !== s.chatHref || text(c) !== norm(job.text) || attachItems(c).length < files.length) {
        if (location.href === s.chatHref) { clearAttaches(c); if (text(c)) clearComposer(c); }
        return fin('interrupted');
      }
      let box = c;
      let btn = null;
      for (let i = 0; i < 8 && box && !btn; i++) {
        box = box.parentElement;
        if (!box) break;
        btn = Array.from(box.querySelectorAll('button')).filter(shown)
          .find((b) => /^отправить( сообщение)?$/i.test(norm(b.getAttribute('aria-label') || b.title || '')));
      }
      if (btn) btn.click();
      else c.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
      s.how = btn ? 'button' : 'enter';
      return go('sent');
    }
    case 'sent': {
      const c = composer();
      if (c && !text(c) && !attachItems(c).length) return go('settle');
      if (age > 4000 && s.how === 'button' && !s.enter && c) {
        s.enter = true;
        c.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
        return;
      }
      if (age > 9000) {
        // The text is still in the field: Max did not take it, nothing was sent.
        if (c) { clearAttaches(c); if (text(c)) clearComposer(c); }
        return fin('send_failed');
      }
      return;
    }
    case 'settle':
      // A short look for Max's «слишком часто» / restriction notices after the send.
      if (age <= 2500) return undefined;
      if (job.here) {
        // Our text is now the last outgoing message of the chat.
        const outs = all('.messageWrapper--out, .messageWrapper--isOut, [class*=messageWrapper--out], [class*=messageWrapper--isOut]');
        const last = outs[outs.length - 1];
        const want = norm(job.text).slice(0, 60);
        return fin('ok', { how: s.how, appeared: !!last && text(last).includes(want) });
      }
      return fin('ok', s.fmtLost ? { how: s.how, fmt: 'lost' } : { how: s.how });
    default:
      return fin('error');
  }
};
// Автоповтор in a Max page (web.max.ru), run by Hivo Max with webview.eval() about once a second
// until it reports (repeat.rs), as in Hivo WA. Like autoreply.js / broadcast.js it never waits on
// its own timers (a hidden page gets them throttled) and reports through the page title (no IPC).
//
// Max has no in-page data to borrow, so this reads the screen (maxdom.js):
//   'scan' — Max's chat list: private chats whose last message is ours («Вы: …» or the ticks),
//            sent after job.since by the time in their row (chats already in the list when the
//            feature was switched on, and older ones scrolled to later, are remembered as old and
//            never repeated); plus the state of the
//            chats in job.keys (the client answered when the last message is no longer ours; we
//            wrote again when our last line changed). Also draws the strip «Автоповтор через …»
//            above the message field of an open chat from job.bar, and hands back what its
//            buttons were pressed for. Changes nothing in Max.
//   'send' — opens chat job.key from the list, checks on the open chat that every message there
//            is ours and that there is exactly job.out of them, and no draft; puts the text into
//            the message field as a normal new message and presses send, then checks it appeared
//            as our last message. When job.text is the start of our message (the list shows only
//            its beginning), our whole message from the chat goes again.
window.__hvSteps.repeat = (job) => {
  const TAG = '⁣HVR:';
  let s = window.__hvr;
  if (!s || s.nonce !== job.nonce) s = window.__hvr = { nonce: job.nonce, t: Date.now(), phase: 'start', done: null, oldTitle: s && s.oldTitle };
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
  const D = window.__hvDom;
  if (!D) return fin('no_store');
  const norm = D.norm;

  // The last time the user touched this page with a real key or pointer (not our script).
  if (!window.__hvaIn) {
    window.__hvaIn = Date.now();
    const mark = (e) => { if (e.isTrusted) window.__hvaIn = Date.now(); };
    for (const ev of ['keydown', 'pointerdown', 'wheel', 'touchstart']) window.addEventListener(ev, mark, { capture: true, passive: true });
  }

  // what this page remembers: chats that were there before the feature was on, when a candidate
  // was first seen, and its last line then
  const KEY = 'hv-rp-v1';
  const mem = (() => { try { const m = JSON.parse(localStorage.getItem(KEY)); if (m && m.seen) return m; } catch (e) { /* new */ } return { since: 0, old: [], seen: {} }; })();
  const keep = () => { try { localStorage.setItem(KEY, JSON.stringify(mem)); } catch (e) { /* full */ } };
  const now = Math.floor(Date.now() / 1000);

  const rowTime = D.rowTime;

  const LIMIT = /слишком много|слишком часто|попробуйте позже|заблокирован|ограничен|try again later|too many|banned|restricted/i;
  const limitNotice = () => D.all('dialog[open], [role=dialog], [role=alert], [class*=snack], [class*=toast], [class*=Snack], [class*=Toast]').map((e) => norm(e.innerText)).find((t) => LIMIT.test(t)) || '';

  // ---------- the strip above the field ----------
  function bar() {
    window.__hvrBar = job.bar || {};
    let el = document.getElementById('hv-rp');
    const o = D.openKey();
    const want = o && window.__hvrBar[o.key];
    const f = D.composer();
    const box = f && (f.closest('footer, form') || f.parentElement);
    if (!want || !box || !box.parentElement) { if (el) el.remove(); return; }
    const dark = D.dark();
    if (!el) {
      el = document.createElement('div'); el.id = 'hv-rp';
      el.innerHTML = '<svg viewBox="0 0 24 24" width="18" height="18" style="flex:none;fill:none;stroke:#007aff;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round"><path d="M17 2l3 3-3 3"/><path d="M4 11V9a4 4 0 0 1 4-4h12"/><path d="M7 22l-3-3 3-3"/><path d="M20 13v2a4 4 0 0 1-4 4H4"/></svg>'
        + '<span style="flex:1;min-width:0"></span>'
        + '<button data-a="now" style="flex:none;border:0;background:none;font:inherit;font-weight:600;color:color-mix(in srgb, #007aff 65%, currentColor);padding:5px 10px;border-radius:16px;cursor:pointer">Повторить сейчас</button>'
        + '<button data-a="cancel" style="flex:none;border:0;background:none;font:inherit;font-weight:500;color:inherit;padding:5px 10px;border-radius:16px;cursor:pointer">Не повторять</button>';
      el.addEventListener('click', (e) => {
        const b = e.target.closest('button'); if (!b || !e.isTrusted) return;
        const k = el.dataset.key;
        (window.__hvrCmds = window.__hvrCmds || []).push({ key: k, action: b.dataset.a });
        el.remove();
        if (window.__hvrBar) delete window.__hvrBar[k];
      });
    }
    el.setAttribute('style', 'display:flex;align-items:center;gap:10px;padding:7px 16px;margin:0 0 6px;border-radius:12px;font:13px/1.35 Nunito,system-ui,-apple-system,"Segoe UI",sans-serif;'
      + (dark ? 'background:#1d1e22;color:#aaaaaa;' : 'background:#f2f3f5;color:#707579;'));
    el.dataset.key = o.key;
    el.querySelector('span').textContent = want;
    if (el.nextElementSibling !== box) box.before(el);
  }

  if (D.loggedOut()) return fin('logged_out');
  const d = new Date();
  const clock = d.getHours() * 60 + d.getMinutes();
  const c = D.composer();
  const draft = !!D.said(c);
  const idle = Date.now() - window.__hvaIn;

  switch (job.mode) {
    case 'scan': {
      try { bar(); } catch (e) { /* the strip is only a hint */ }
      const cmds = window.__hvrCmds || []; window.__hvrCmds = [];
      const rows = D.rows();
      if (!rows.length) return fin(D.composer() && D.narrow() ? 'scan' : 'loading', { chats: [], tracked: {}, cmds, clock, idle, draft, focus: document.hasFocus() });
      const since = Number(job.since) || 0;
      const infos = rows.map((r) => D.rowInfo(r)).filter((i) => i.key && i.name && !i.saved);
      // switched on (again): every chat in the list now is an old one
      if (mem.since !== since) {
        const box = D.listBox();
        mem.since = since; mem.old = infos.map((i) => i.key); mem.seen = {}; mem.top = !box || box.scrollTop < 40; keep();
      }
      const old = new Set(mem.old);
      const chats = []; const tracked = {};
      const want = new Set(job.keys || []);
      let changed = false;
      // Max keeps only the chats on screen in the page, so a chat met for the first time may be an
      // old one the user has just scrolled to. New = its last message is not older than the switch.
      // A row without a time: Max sorts by time, so a new chat stands above one of the old ones.
      const lastOld = mem.top ? infos.reduce((n, i, k) => (old.has(i.key) && !i.pinned ? k : n), -1) : -1;
      const isNew = (i, k) => {
        const t = rowTime(i.time);
        return t ? (t[1] - t[0] < 60 ? t[1] : t[0]) >= since : !i.pinned && k < lastOld;
      };
      for (const [k, i] of infos.entries()) {
        if (want.has(i.key)) {
          const was = mem.seen[i.key];
          // answered: the last line is not ours; wrote again: our last line is another one
          tracked[i.key] = { in_n: i.mine ? 0 : 1, out_n: i.mine && was && was.p && was.p !== i.preview ? 2 : 1, name: i.name };
        }
        if (old.has(i.key) || i.group || !i.mine || chats.length >= 200) continue;
        if (!mem.seen[i.key]) {
          changed = true;
          if (!isNew(i, k)) { mem.old.push(i.key); old.add(i.key); continue; }
          mem.seen[i.key] = { t: Math.max((rowTime(i.time) || [0, now])[1], since), p: i.preview, name: i.name };
        }
        const seen = mem.seen[i.key];
        if (seen.p !== i.preview) continue; // we wrote more than once
        chats.push({ key: i.key, name: i.name, out_n: 1, in_n: 0, first_t: Math.max(seen.t, since), last_t: seen.t, text: i.preview.slice(0, 4000), media: '' });
      }
      // forget chats gone from the list for a week
      for (const k of Object.keys(mem.seen)) if (now - mem.seen[k].t > 7 * 86400 && !want.has(k)) { delete mem.seen[k]; changed = true; }
      if (changed) keep();
      return fin('scan', { chats, tracked, cmds, clock, idle, draft, focus: document.hasFocus() });
    }
    case 'send': {
      const notice = limitNotice();
      if (notice) return fin('limit', { text: notice.slice(0, 200) });
      const o = D.openKey();
      const opened = o && o.key === job.key;
      if (s.phase === 'start') {
        if (opened) return go('check');
        if (draft && !D.leftover(D.said(c))) return fin('draft_present'); // Max keeps the left-over with its chat
        const name = ((mem.seen[job.key] || {}).name) || '';
        const r = D.rowByKey(job.key) || (name && D.rowByName(name));
        if (!r) return age > 4000 ? fin('no_chat') : undefined;
        // queued by an earlier version, although the chat is older than the switch
        const t = rowTime(D.rowInfo(r).time);
        if (t && mem.since && t[1] < mem.since) return fin('old');
        D.click(r);
        return go('opening');
      }
      if (s.phase === 'opening') {
        if (opened && D.composer()) return age > 900 ? go('check') : undefined;
        return age > 10000 ? fin('not_opened') : undefined;
      }
      if (s.phase === 'check') {
        if (!opened) return fin('interrupted');
        const ms = D.messages();
        if (!ms.length) return age > 5000 ? fin('changed', { out_n: 0 }) : undefined;
        if (ms.some((m) => !m.out)) return fin('replied');
        if (ms.length !== job.out) return fin('changed', { out_n: ms.length });
        // the list shows our message's beginning: send the whole of it
        const ours = ms[0].text;
        s.text = job.text && ours && norm(ours).startsWith(norm(job.text)) ? ours : job.text;
        s.out0 = ms.length;
        return go('insert');
      }
      if (s.phase === 'insert') {
        if (!opened) return fin('interrupted');
        const f = D.composer();
        if (!f) return age > 6000 ? fin('no_composer') : undefined;
        const old = D.said(f);
        if (old && D.copies(old, norm(s.text)) < 2 && !D.leftover(old)) return fin('draft_present');
        D.put(f, s.text);
        return go('typed');
      }
      if (s.phase === 'typed') {
        const f = D.composer();
        if (!f) return fin('no_composer');
        if (!opened) return fin('interrupted');
        const have = D.said(f); const want = norm(s.text);
        if (!have) return age > 3000 ? fin('insert_failed') : undefined;
        if (have !== want) {
          if (age < 2000) return undefined;
          // only our own text is taken out; what a person typed meanwhile stays
          if (!want.startsWith(have) && !D.copies(have, want)) return fin('draft_present');
          D.clear(f);
          return fin('insert_failed', { have: have.slice(0, 80) });
        }
        const b = D.sendButton();
        if (b) b.click();
        else f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
        return go('sent');
      }
      if (s.phase === 'sent') {
        const ms = D.messages();
        if (ms.length > (s.out0 || 0) && ms[ms.length - 1].out) {
          const r = D.rowByKey(job.key);
          if (mem.seen[job.key]) { mem.seen[job.key].p = r ? D.rowInfo(r).preview : ''; keep(); }
          return fin('ok');
        }
        const n = limitNotice(); if (n) return fin('limit', { text: n.slice(0, 200) });
        return age > 12000 ? fin('unclear') : undefined;
      }
      return fin('error');
    }
    default:
      return fin('error');
  }
};
