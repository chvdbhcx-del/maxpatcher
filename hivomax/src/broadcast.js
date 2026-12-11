// One step of sending one broadcast message in a Max page (web.max.ru), run by Hivo Max with
// webview.eval() about once a second until it reports. Hivo Max drives the timing from Rust: a
// hidden page gets its timers throttled, so this script never waits on its own timers.
//
// It does what a person does by hand: types the number into the chat search, presses
// «Найти по номеру» (Max opens the chat with that person, nothing is added to contacts), puts the
// text into the message field as a normal new message (not a forward) and presses send.
// The result goes back through the page title: the Max page has no IPC (see main.rs).
(() => {
  const job = __JOB__;
  const TAG = '⁣HVB:';
  let s = window.__hvb;
  if (!s || s.nonce !== job.nonce) {
    s = window.__hvb = { nonce: job.nonce, phase: 'start', t: Date.now(), done: null, tries: 0 };
  }
  const report = (r) => {
    if (!document.title.startsWith(TAG)) s.oldTitle = document.title;
    document.title = TAG + job.nonce + ':' + JSON.stringify(r);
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
  const searchInput = () => all('input').find((i) => /поиск|search/i.test(i.placeholder || i.getAttribute('aria-label') || ''));
  const setInput = (el, value) => {
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const clearComposer = (c) => {
    c.focus();
    const r = document.createRange();
    r.selectNodeContents(c);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    document.execCommand('delete');
  };
  const escape = (el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }));

  // The person does not accept messages from strangers: about them, not about the account.
  const RECIPIENT = /ограничил|запретил|не принимает|только (от )?контакт|нельзя написать/i;
  const limit = s.phase !== 'start' && limitNotice();
  if (limit && RECIPIENT.test(limit)) return fin('recipient_blocked', { text: limit.slice(0, 200) });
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
        if (chats && !s.navTried) { s.navTried = true; chats.click(); }
        return age > 15000 ? fin('no_search') : undefined;
      }
      const open = document.querySelector('dialog[open]');
      if (open && s.tries++ < 3) { escape(open); return; }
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
      if (text(c)) return fin('draft_present');
      c.focus();
      const dt = new DataTransfer();
      dt.setData('text/plain', job.text);
      c.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      return go('verify');
    }
    case 'verify': {
      const c = composer();
      if (!c) return fin('no_composer');
      if (location.href !== s.chatHref) return fin('interrupted');
      if (text(c) === norm(job.text)) return go('send');
      if (age > 1500 && !s.typed) {
        s.typed = true;
        if (text(c)) clearComposer(c);
        c.focus();
        document.execCommand('insertText', false, job.text);
        return;
      }
      if (age > 5000) {
        if (text(c)) clearComposer(c);
        return fin('insert_failed');
      }
      return;
    }
    case 'send': {
      const c = composer();
      if (!c) return fin('no_composer');
      // Another chat got opened meanwhile: never send the text there.
      if (location.href !== s.chatHref || text(c) !== norm(job.text)) {
        if (location.href === s.chatHref && text(c)) clearComposer(c);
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
      if (c && !text(c)) return go('settle');
      if (age > 4000 && s.how === 'button' && !s.enter && c) {
        s.enter = true;
        c.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
        return;
      }
      if (age > 9000) {
        // The text is still in the field: Max did not take it, nothing was sent.
        if (c && text(c)) clearComposer(c);
        return fin('send_failed');
      }
      return;
    }
    case 'settle':
      // A short look for Max's «слишком часто» / restriction notices after the send.
      return age > 2500 ? fin('ok', { how: s.how }) : undefined;
    default:
      return fin('error');
  }
})();
