// Скопировано из hivomax/src/phone.js (HEAD, d0e93dd) скриптом hivomax-ios/tools/sync-shared.sh. Не править здесь.
// Номер, набранный как 7 9XX… или +7 9XX…, in Max's own phone fields and chat search (web.max.ru).
//
// Max's phone field («Найти по номеру», «Добавить контакт», sign-in) already shows «+7» and takes ten
// digits more. A number typed from its 7 keeps that 7 as the first of the ten and loses its last digit:
// 79990001001 turns into the Kazakh +7 799 900 01 00, which nobody has, and Max answers «Не нашли номер».
// The chat search offers «Найти по номеру» only for a number that starts with + or 8.
// Both understand +79990001001 set as a whole, so that is what they get here, before Max's own
// listener reads the field. Runs in the account page at start; top frame only.
(() => {
  if (window.__hvPhone) return;
  window.__hvPhone = true;
  const FULL = /^7[79]\d{9}$/; // a whole Russian or Kazakh mobile number with its country code
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
  // The country button next to the field: «+7» for Russia and Kazakhstan (its text goes on with the hint).
  const isPlus7 = (el) => {
    for (let x = el.parentElement, i = 0; x && i < 4; x = x.parentElement, i++) {
      const b = x.querySelector('button[aria-haspopup]');
      if (b) return /^\+7(\s|$)/.test(b.textContent.trim());
    }
    return false;
  };
  const isSearch = (el) => /^(найти|поиск|search)(\s|$)/i.test((el.placeholder || el.getAttribute('aria-label') || '').trim())
    && !el.closest('dialog, [role=dialog]')
    && el.getBoundingClientRect().left < innerWidth / 2
    // on a phone the search inside an open chat stands in the same place; it looks for words, not people
    && !(innerWidth < 700 && /^\/-?\d+/.test(location.pathname));
  addEventListener('input', (e) => {
    const el = e.target;
    if (!(el instanceof HTMLInputElement) || !/^\s*\+?[\d\s()-]+$/.test(el.value)) return;
    const digits = el.value.replace(/\D/g, '');
    if (!FULL.test(digits)) return;
    if (el.autocomplete === 'tel' ? isPlus7(el) : !el.value.includes('+') && isSearch(el)) setValue.call(el, '+' + digits);
  }, true);

  // The account's own number and name, for the list in Hivo Max's settings: Max keeps the signed-in person in its
  // database (`max-db-<version>-<person>`, store `viewer`). Only that record is read; nothing is written.
  const nothing = { digits: '', name: '' };
  const ownPerson = async () => {
    let me = '';
    try { me = String(JSON.parse(localStorage.getItem('__oneme_auth')).viewerId || ''); } catch (e) { /* not signed in */ }
    if (!/^\d+$/.test(me) || !indexedDB.databases) return nothing;
    const name = (await indexedDB.databases()).map((d) => d.name).filter((n) => /^max-db-\d+-\d+$/.test(n) && n.endsWith('-' + me))
      .sort((a, b) => b.split('-')[2] - a.split('-')[2])[0];
    if (!name) return nothing;
    const db = await new Promise((ok, no) => {
      const q = indexedDB.open(name);
      q.onupgradeneeded = () => q.transaction.abort(); // it has just been deleted: not made again
      q.onsuccess = () => ok(q.result);
      q.onerror = no;
    });
    try {
      if (!db.objectStoreNames.contains('viewer')) return nothing;
      const rows = await new Promise((ok, no) => {
        const q = db.transaction('viewer', 'readonly').objectStore('viewer').getAll();
        q.onsuccess = () => ok(q.result);
        q.onerror = no;
      });
      const mine = rows.map((r) => r && r.model && r.model.contact).filter((c) => c && String(c.id) === me)
        .sort((a, b) => Number(b.updateTime || 0) - Number(a.updateTime || 0))[0];
      const digits = String((mine && mine.phone) || '').replace(/\D/g, '');
      // the name the person gave themself in Max (ONEME), not one from an address book: other people see this one
      const own = ((mine && Array.isArray(mine.names) && mine.names) || []).find((n) => n && n.type === 'ONEME');
      const said = own ? [own.firstName, own.lastName].filter(Boolean).join(' ') || own.name || '' : '';
      return { digits: /^\d{8,15}$/.test(digits) ? digits : '', name: Array.from(String(said).replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim()).slice(0, 64).join('') };
    } finally { db.close(); }
  };
  // It goes to Hivo Max through the title, as in labels.js; on the iPhone site the shell takes __hvOwnNumber and __hvOwnName.
  const tell = (text) => {
    const t = document.title;
    if (t.startsWith('\u2063')) { setTimeout(() => tell(text), 700); return; }
    document.title = text;
    setTimeout(() => { if (document.title === text) document.title = t; }, 30);
  };
  const look = async () => {
    const { digits, name } = await ownPerson().catch(() => nothing);
    if (digits && digits !== window.__hvOwnNumber) {
      window.__hvOwnNumber = digits;
      if (window.top === window) tell('\u2063HVN:' + digits);
    }
    if (name && name !== window.__hvOwnName) {
      window.__hvOwnName = name;
      if (window.top === window) tell('\u2063HVU:' + name);
    }
    setTimeout(look, digits ? 60000 : 4000);
  };
  setTimeout(look, 3000);
})();
