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
(() => {
  const job = __JOB__;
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
})();
