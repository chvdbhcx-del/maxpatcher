// Скопировано из hivomax/src/personal.js (HEAD, 9c85502) скриптом hivomax-ios/tools/sync-shared.sh. Не править здесь.
// «Только личные сообщения» for one account (its menu in the rail), as in Hivo WA: the account's
// counter and its Windows notifications count only private chats, not groups or channels. Max's
// own page is not changed: its title «(N) MAX» (which Hivo Max reads for the counter) gets the
// number of private chats with unread messages in Max's list, and notifications of group chats
// are not shown. Max's list on screen is what there is (maxdom.js reads it), so a group the list
// has scrolled away is told apart by its name only when it was seen there before.
// Injected into every account page at start (main.rs) with this account's setting;
// window.__hvPersonalSet(on) changes it at once.
(() => {
  if (window.__hvPersonalOn !== undefined) return;
  window.__hvPersonalOn = (function () { try { return !!window.parent.__hvHost.personal(window.__hvAccount); } catch (e) { return false; } })();
  const D = () => window.__hvDom;
  // names of groups and channels seen in the list (a notification only carries the chat's name)
  const groups = new Set();
  const personalUnread = () => {
    const d = D(); if (!d) return null;
    const rows = d.rows();
    if (!rows.length) return null;
    let n = 0;
    for (const r of rows) {
      const i = d.rowInfo(r);
      if (i.group) { groups.add(i.name); continue; }
      if (i.unread && !i.muted) n++;
    }
    return n;
  };
  const desc = Object.getOwnPropertyDescriptor(Document.prototype, 'title');
  const fix = (t) => {
    if (!window.__hvPersonalOn || typeof t !== 'string' || t.startsWith('\u2063')) return t;
    let m = t.match(/^\((\d+)\)\s*(.*)$/);
    let rest = m ? m[2] : t;
    if (!m) { m = t.match(/^(.*?)\s*\((\d+)\)$/); if (m) rest = m[1]; }
    if (!/max/i.test(rest)) return t;
    const n = personalUnread();
    if (n === null) return t;
    return n ? `(${n}) ${rest}` : rest;
  };
  let own = '';
  if (desc && desc.set) {
    Object.defineProperty(document, 'title', {
      configurable: true,
      get() { return desc.get.call(document); },
      set(v) { own = v; desc.set.call(document, fix(v)); },
    });
  }
  const refresh = () => { try { const t = desc.get.call(document); if (t.startsWith('\u2063')) return; const f = fix(own || t); if (f !== t) desc.set.call(document, f); } catch (e) { /* not yet */ } };
  setInterval(refresh, 2000);
  window.__hvPersonalSet = (on) => {
    window.__hvPersonalOn = !!on;
    // back to Max's own title
    if (!on) { if (own) desc.set.call(document, own); } else refresh();
  };
  // notifications: Max shows them with `new Notification(title, …)`; the title is the chat's name
  const N = window.Notification;
  if (typeof N === 'function') {
    const isGroupTitle = (title) => {
      const t = String(title || '').trim();
      const d = D();
      const r = d && d.rowByName(t);
      if (r) { const i = d.rowInfo(r); if (i.group) groups.add(t); return i.group; }
      return groups.has(t);
    };
    // «Тихие часы»: [from, to] in minutes since midnight by the computer's clock, or nothing (main.rs)
    const quiet = () => {
      const q = window.__hvQuiet; if (!Array.isArray(q)) return false;
      const d = new Date(), m = d.getHours() * 60 + d.getMinutes(), [a, b] = q;
      return a === b || (a < b ? m >= a && m < b : m >= a || m < b);
    };
    const Wrapped = function (title, opts) {
      if (quiet() || (window.__hvPersonalOn && isGroupTitle(title))) {
        // a silent stand-in: the page gets an object to work with, no notification is shown
        const fake = new EventTarget(); fake.close = () => {}; fake.title = title; fake.body = (opts && opts.body) || '';
        return fake;
      }
      // «Блокировка»: while the app is locked nobody reads who wrote what from the corner of the screen
      if (window.__hvLocked) return new N('Hivo Max', { body: 'Новое сообщение', tag: 'hivo-locked', silent: !!(opts && opts.silent) });
      return new N(title, opts);
    };
    Object.defineProperty(Wrapped, 'permission', { get: () => N.permission });
    Wrapped.requestPermission = N.requestPermission.bind(N);
    Wrapped.prototype = N.prototype;
    try { window.Notification = Wrapped; } catch (e) { /* read-only */ }
  }
})();
