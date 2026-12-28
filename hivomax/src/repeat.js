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
(() => {
  const job = __JOB__;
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
})();
