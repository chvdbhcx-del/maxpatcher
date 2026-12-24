// Скопировано из hivomax/src/phone.js (HEAD, 0578c12) скриптом hivomax-ios/tools/sync-shared.sh. Не править здесь.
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

  // The account's own number, for the list in Hivo Max's settings: Max keeps the signed-in person in its
  // database (`max-db-<version>-<person>`, store `viewer`). Only that record is read; nothing is written.
  const ownNumber = async () => {
    let me = '';
    try { me = String(JSON.parse(localStorage.getItem('__oneme_auth')).viewerId || ''); } catch (e) { /* not signed in */ }
    if (!/^\d+$/.test(me) || !indexedDB.databases) return '';
    const name = (await indexedDB.databases()).map((d) => d.name).filter((n) => /^max-db-\d+-\d+$/.test(n) && n.endsWith('-' + me))
      .sort((a, b) => b.split('-')[2] - a.split('-')[2])[0];
    if (!name) return '';
    const db = await new Promise((ok, no) => {
      const q = indexedDB.open(name);
      q.onupgradeneeded = () => q.transaction.abort(); // it has just been deleted: not made again
      q.onsuccess = () => ok(q.result);
      q.onerror = no;
    });
    try {
      if (!db.objectStoreNames.contains('viewer')) return '';
      const rows = await new Promise((ok, no) => {
        const q = db.transaction('viewer', 'readonly').objectStore('viewer').getAll();
        q.onsuccess = () => ok(q.result);
        q.onerror = no;
      });
      const mine = rows.map((r) => r && r.model && r.model.contact).filter((c) => c && String(c.id) === me && c.phone)
        .sort((a, b) => Number(b.updateTime || 0) - Number(a.updateTime || 0))[0];
      const digits = mine ? String(mine.phone).replace(/\D/g, '') : '';
      return /^\d{8,15}$/.test(digits) ? digits : '';
    } finally { db.close(); }
  };
  // It goes to Hivo Max through the title, as in labels.js; on the iPhone site the shell takes __hvOwnNumber.
  const tell = (digits) => {
    const t = document.title;
    if (t.startsWith('\u2063')) { setTimeout(() => tell(digits), 700); return; }
    document.title = '\u2063HVN:' + digits;
    setTimeout(() => { if (document.title.startsWith('\u2063HVN:')) document.title = t; }, 30);
  };
  const look = async () => {
    const digits = await ownNumber().catch(() => '');
    if (digits && digits !== window.__hvOwnNumber) {
      window.__hvOwnNumber = digits;
      if (window.top === window) tell(digits);
    }
    setTimeout(look, digits ? 60000 : 4000);
  };
  setTimeout(look, 3000);
})();
