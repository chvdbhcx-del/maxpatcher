// «Входящие» (rail button → this panel page in inbox mode): the chats that need an answer in all
// loaded accounts — unread ones and ones marked with a status or label (src/labels.js in the
// Max page, src/inbox.rs collects). Filters by status and label; a click opens the chat.
(() => {
  let v = null;      // inbox::View
  let filter = 'all';
  let open = '';     // the row whose actions are open (a phone)
  // the note and reminder icons, the same lines as in the chat strip (src/labels.js)
  const IC_NOTE = '<svg class="in-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14v10l-5 6H5z"/><path d="M14 20v-6h5"/><path d="M8.5 9h7"/></svg>';
  const IC_BELL = '<svg class="in-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16z"/><path d="M12 9v4.5l2.8 1.8"/><path d="M4 5.5 6.5 3.5"/><path d="M20 5.5 17.5 3.5"/></svg>';
  const IC_READ = '<svg class="in-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12.5l4 4 7-9"/><path d="M11 15l2 2 8-10"/></svg>';
  const IC_STATUS = '<svg class="in-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4h8l8 8-8 8-8-8z"/><path d="M8.5 8.5v.01"/></svg>';
  const IC_MORE = '<svg class="in-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5.5v.01M12 12v.01M12 18.5v.01"/></svg>';
  const $ = (s) => document.querySelector(s);
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // the statuses the user has now come with the rows; these names are for a page loaded before that
  const FIRST = { urgent: ['Срочно', '#e53935'], new: ['Открыт', '#1e88e5'], work: ['В работе', '#f57c00'], wait: ['Ждёт клиента', '#8e24aa'], done: ['Готово', '#22b07d'] };
  const statusOf = (r) => (r.sn ? [r.sn, r.sc || '#546e7a', r.si] : FIRST[r.status]);
  // every status there is now, in the user's order: [id, name, colour]
  const allStatuses = () => (v && v.statuses && v.statuses.length ? v.statuses.map((x) => [x.id, x.name, x.color]) : Object.entries(FIRST).map(([id, x]) => [id, ...x]));
  const ini = (n) => window.hvInitials(n);
  const when = (sec) => {
    if (!sec) return '';
    const d = new Date(sec * 1000); const now = new Date();
    const y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === y.toDateString()) return 'вчера';
    return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }).replace('.', '');
  };
  // the reminder's time: «17:00» today, «завтра 9:00», «23.12 9:00»
  const remindShort = (at) => {
    const d = new Date(at); const now = new Date(); const t = new Date(now); t.setDate(now.getDate() + 1);
    const hm = d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0');
    return d.toDateString() === now.toDateString() ? hm : d.toDateString() === t.toDateString() ? 'завтра ' + hm : d.getDate() + '.' + String(d.getMonth() + 1).padStart(2, '0') + ' ' + hm;
  };
  const matches = (r) => filter === 'all' || (filter === 'unread' ? r.unread > 0
    : filter.startsWith('#') ? r.labels.some((l) => l.name === filter.slice(1)) : r.status === filter);

  // «Все чаты» (the rail's second button) is this page with every chat; «Входящие» only the waiting ones
  const allMode = () => document.body.classList.contains('in-all');
  const base = () => (v ? v.rows.map(seen).filter((r) => allMode() || r.w !== false) : []);
  const LEAD = {
    in: 'Чаты всех открытых аккаунтов, где есть непрочитанные, и чаты со статусом (кроме «Готово») или с меткой. Статус можно поставить здесь правой кнопкой мыши (на телефоне долгим нажатием) или в открытом чате под именем.',
    all: 'Все чаты открытых аккаунтов в одном списке, новые сверху. Нажмите на чат, чтобы открыть его в своём аккаунте. Правая кнопка мыши (на телефоне долгое нажатие) ставит статус.',
  };
  // an action is shown at once; the page reports it a few seconds later
  const acted = new Map(); // account/key → { act, at }
  const SETTLE = 12e3;
  const seen = (r) => {
    const a = acted.get(r.account + '/' + r.key);
    if (!a) return r;
    if (a.act.startsWith('status:')) {
      const id = a.act.slice(7); const i = allStatuses().findIndex((x) => x[0] === id); const st = allStatuses()[i];
      return { ...r, status: st ? id : '', sn: st ? st[1] : '', sc: st ? st[2] : '', si: Math.max(0, i), w: !r.z && (r.unread > 0 || r.labels.length > 0 || (!!st && id !== 'done')) };
    }
    if (a.act === 'read') return { ...r, unread: 0, w: !!statusOf(r) && r.status !== 'done' || r.labels.length > 0 };
    return a.act === 'later' ? { ...r, w: false, z: true, rem: a.at + 36e5 } : { ...r, w: true, z: false, rem: 0 };
  };
  // what the page did not do after all: it says so and the row is back as it was
  const settle = () => {
    let failed = 0;
    for (const [k, a] of acted) {
      if (Date.now() - a.at < SETTLE) continue;
      acted.delete(k);
      const r = v.rows.find((x) => x.account + '/' + x.key === k);
      if (a.act === 'read' && r && r.unread && r.unread >= a.unread && r.t === a.t) failed++;
    }
    if (failed) toast(failed === 1 ? 'Один чат не отметился прочитанным: откройте его' : `Не отметились прочитанными: ${failed}. Откройте эти чаты`, { error: true });
  };
  async function act(rows, what) {
    const by = new Map();
    rows.forEach((r) => { if (!by.has(r.account)) by.set(r.account, []); by.get(r.account).push(r); });
    for (const [account, list] of by) {
      list.forEach((r) => acted.set(r.account + '/' + r.key, { act: what, at: Date.now() + list.length * 400, unread: r.unread, t: r.t }));
      try { await invoke('inbox_act', { account, chats: list.map((r) => ({ key: r.key, name: r.name })), act: what }); } catch (e) {
        list.forEach((r) => acted.delete(r.account + '/' + r.key));
        toast(String(e), { error: true });
      }
    }
    paint();
  }
  let sure = 0; // «Прочитать все» asks once more: the clients see it
  function paintAll(rows) {
    const b = $('#inReadAll'); if (!b) return;
    const un = rows.filter((r) => r.unread > 0);
    b.hidden = !un.length;
    const ask = sure > Date.now();
    b.classList.toggle('sure', ask);
    b.querySelector('span').textContent = ask ? `Точно прочитать чатов: ${un.length}?` : 'Прочитать все';
    b.onclick = () => {
      if (!(sure > Date.now())) { sure = Date.now() + 4000; setTimeout(paint, 4100); paint(); return; }
      sure = 0; act(un, 'read');
    };
  }
  function paintFilters() {
    const rows = base();
    const count = (f) => rows.filter((r) => (f === 'all' ? true : f === 'unread' ? r.unread > 0 : f.startsWith('#') ? r.labels.some((l) => l.name === f.slice(1)) : r.status === f)).length;
    const labels = []; const states = [];
    rows.forEach((r) => { const st = statusOf(r); if (st && !states.some((x) => x[0] === r.status)) states.push([r.status, ...st]); });
    states.sort((a, b) => (a[3] || 0) - (b[3] || 0));
    rows.forEach((r) => r.labels.forEach((l) => { if (!labels.some((x) => x.name === l.name)) labels.push(l); }));
    const opts = [['all', 'Все'], ['unread', 'Непрочитанные'], ...states.filter(([k]) => k !== 'done' || allMode() || filter === 'done'), ...labels.map((l) => ['#' + l.name, '# ' + l.name, l.color])];
    if (!opts.some(([k]) => k === filter)) filter = 'all';
    $('#inFilters').innerHTML = opts.map(([k, n, c]) => `<button class="in-f${k === filter ? ' on' : ''}" data-f="${esc(k)}"${c ? ` style="--c:${esc(c)}"` : ''} aria-pressed="${k === filter}">${c ? '<i></i>' : ''}${esc(n)}<span>${count(k)}</span></button>`).join('');
    $('#inFilters').querySelectorAll('button').forEach((b) => b.addEventListener('click', () => { filter = b.dataset.f; paint(); }));
  }
  // a right click (a long press on a phone) on a chat, or its «Статус»: every status, and what else can be done
  let menu = null; let menuFrom = '';
  const closeMenu = (back) => {
    if (!menu) return;
    menu.remove(); menu = null;
    if (back) document.querySelector(`#inList .in-row[data-k="${CSS.escape(menuFrom)}"]`)?.focus({ preventScroll: true });
  };
  function openMenu(r, x, y) {
    closeMenu();
    menuFrom = r.account + '/' + r.key;
    const m = document.createElement('div');
    m.className = 'in-menu'; m.setAttribute('role', 'menu'); m.setAttribute('aria-label', 'Статус чата ' + r.name);
    const cur = statusOf(r) ? r.status : '';
    const line = (what, text, color) => `<button type="button" role="${color ? 'menuitemradio' : 'menuitem'}" data-act="${esc(what)}"${color ? ` aria-checked="${what === 'status:' + cur}"` : ''}>${color ? `<i style="--c:${esc(color)}"></i>` : ''}<span>${esc(text)}</span></button>`;
    m.innerHTML = `<b>${esc(r.name)}</b>` + allStatuses().map(([id, n, c]) => line('status:' + id, n, c)).join('') + (cur ? line('status:', 'Убрать статус') : '')
      + '<hr>' + (r.unread > 0 ? line('read', 'Прочитано') : '') + (r.z ? line('back', 'Вернуть во «Входящие»') : r.w !== false ? line('later', 'Отложить на 1 ч') : '') + line('open', 'Открыть чат');
    document.body.append(m); menu = m;
    m.style.left = Math.max(8, Math.min(x, innerWidth - m.offsetWidth - 8)) + 'px';
    m.style.top = Math.max(8, Math.min(y, innerHeight - m.offsetHeight - 8)) + 'px';
    const items = [...m.querySelectorAll('button')];
    items.forEach((b) => b.addEventListener('click', () => {
      const what = b.dataset.act; closeMenu(true); open = '';
      if (what === 'open') invoke('inbox_go', { account: r.account, key: r.key }).catch((e) => toast(String(e), { error: true }));
      else act([r], what === 'status:' + cur ? 'status:' : what); // the same status again takes it off, as in the chat
    }));
    m.addEventListener('keydown', (e) => {
      const i = items.indexOf(document.activeElement); const n = items.length;
      const to = { ArrowDown: (i + 1) % n, ArrowUp: (i - 1 + n) % n, Home: 0, End: n - 1 }[e.key];
      if (to !== undefined) { e.preventDefault(); items[to].focus(); }
      if (e.key === 'Tab') closeMenu(true);
    });
    (items.find((b) => b.getAttribute('aria-checked') === 'true') || items[0]).focus({ preventScroll: true });
  }
  addEventListener('keydown', (e) => { if (menu && e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); closeMenu(true); } }, true);
  addEventListener('pointerdown', (e) => { if (menu && !menu.contains(e.target)) closeMenu(); }, true);
  addEventListener('blur', () => closeMenu()); addEventListener('resize', () => closeMenu());
  addEventListener('scroll', (e) => { if (menu && !menu.contains(e.target)) closeMenu(); }, true);
  let shownRows = [];
  $('#inList').addEventListener('contextmenu', (e) => {
    const b = e.target.closest('.in-item')?.querySelector('.in-row'); const r = b && shownRows[Number(b.dataset.i)];
    if (!r) return;
    e.preventDefault(); e.stopPropagation();
    const q = b.getBoundingClientRect();
    openMenu(r, e.clientX || q.left + 60, e.clientY || q.top + q.height / 2);
  });
  function paint() {
    if (!v) return;
    // the list is rebuilt every 5 s: a keyboard user's focus stays on the same row / filter
    const f = document.activeElement;
    const keep = f?.matches?.('#inList .in-row') ? `#inList .in-row[data-k="${CSS.escape(f.dataset.k)}"]`
      : f?.matches?.('#inFilters .in-f') ? `#inFilters .in-f[data-f="${CSS.escape(f.dataset.f)}"]` : null;
    paintFilters();
    const acc = (id) => v.accounts.find((a) => a.id === id) || { name: '', color: '#888' };
    settle();
    const rows = base().filter(matches);
    shownRows = rows;
    paintAll(rows);
    const lead = LEAD[allMode() ? 'all' : 'in'];
    if ($('#inLead') && $('#inLead').textContent !== lead) $('#inLead').textContent = lead;
    $('#inList').setAttribute('aria-label', allMode() ? 'Все чаты' : 'Входящие');
    $('#inList').innerHTML = rows.map((r, i) => {
      const a = acc(r.account); const st = statusOf(r);
      const chips = (st ? `<span class="in-chip solid" style="--c:${esc(st[1])}">${esc(st[0])}</span>` : '') + r.labels.map((l) => `<span class="in-chip" style="--c:${esc(l.color)}">${esc(l.name)}</span>`).join('');
      const un = r.unread > 0;
      const acts = `<button class="in-act" data-act="status" title="Статус" aria-haspopup="menu">${IC_STATUS}<span>Статус</span></button>` + (un ? `<button class="in-act" data-act="read" title="Прочитано">${IC_READ}<span>Прочитано</span></button>` : '')
        + (r.z ? `<button class="in-act" data-act="back" title="Вернуть во «Входящие»">${IC_BELL}<span>Вернуть</span></button>` : r.w !== false ? `<button class="in-act" data-act="later" title="Отложить на 1 ч: чат уйдёт из «Входящих» и вернётся с напоминанием">${IC_BELL}<span>Отложить на 1 ч</span></button>` : '');
      return `${i ? '<div class="rp-sep"></div>' : ''}<div class="in-item${open === r.account + '/' + r.key ? ' open' : ''}" role="listitem"><button class="in-row ripple" data-i="${i}" data-k="${esc(r.account + '/' + r.key)}">
        <span class="av" style="--c:${esc(a.color)}">${esc(ini(r.name))}</span>
        <span class="in-mid"><span class="in-top"><span class="nm">${esc(r.name)}</span><span class="rp-acc" style="--c:${esc(a.color)}">${esc(a.name)}</span></span>
        <span class="in-last${r.unread ? ' un' : ''}">${esc(r.last || '')}</span>
        ${r.nt || (r.note && !r.nt) ? `<span class="in-note" title="Заметка">${IC_NOTE}${esc(r.nt || 'Есть заметка')}</span>` : ''}
        ${chips ? `<span class="in-chips">${chips}</span>` : ''}</span>
        <span class="in-side"><small${r.unread ? ' class="un"' : ''}>${when(r.t)}</small>${r.rem ? `<small class="in-rem${r.rem <= Date.now() ? ' due' : ''}" title="Напоминание">${IC_BELL}${esc(remindShort(r.rem))}</small>` : ''}${r.unread ? `<b class="in-cnt">${r.unread > 99 ? '99+' : r.unread}</b>` : ''}</span>
      </button>${acts ? `<button class="in-more" aria-label="Действия с чатом" aria-expanded="${open === r.account + '/' + r.key}">${IC_MORE}</button><span class="in-acts" data-i="${i}">${acts}</span>` : ''}</div>`;
    }).join('');
    hvRowsIn($('#inList'));
    if (keep) document.querySelector(keep)?.focus({ preventScroll: true });
    $('#inList').querySelectorAll('.in-row').forEach((b) => b.addEventListener('click', () => {
      const r = rows[Number(b.dataset.i)];
      invoke('inbox_go', { account: r.account, key: r.key }).catch((e) => toast(String(e), { error: true }));
    }));
    $('#inList').querySelectorAll('.in-act').forEach((b) => b.addEventListener('click', () => {
      const r = rows[Number(b.parentElement.dataset.i)];
      if (b.dataset.act === 'status') { const q = b.getBoundingClientRect(); openMenu(r, q.left, q.bottom + 4); return; }
      open = ''; act([r], b.dataset.act);
    }));
    // a phone has no hover: «⋮» opens the actions under the chat
    $('#inList').querySelectorAll('.in-more').forEach((b) => b.addEventListener('click', () => {
      const k = b.parentElement.querySelector('.in-row').dataset.k; open = open === k ? '' : k; paint();
    }));
    const none = $('#inNone');
    none.hidden = rows.length > 0;
    // the family's empty state (as «Все чаты» in Hivo Space): icon, what is empty, what will show up here
    const [title, line] = !v.accounts.length ? ['Аккаунтов пока нет', 'Добавьте аккаунт, и его чаты появятся здесь']
      : filter !== 'all' ? ['В этом фильтре пусто', 'Выберите другой фильтр сверху']
      : allMode() ? ['Чатов пока нет', 'Откройте аккаунт, и его чаты появятся здесь'] : ['Всё прочитано', 'Здесь появятся непрочитанные чаты и чаты со статусом или меткой'];
    none.innerHTML = `${window.hvFamilyIcon ? hvFamilyIcon(allMode() ? 'chats' : 'inbox', 'fam') : ''}<b></b><span></span>`;
    none.querySelector('b').textContent = title;
    none.querySelector('span').textContent = line;
    const asleep = v.accounts.filter((a) => !a.on);
    const off = allMode() ? 0 : v.rows.map(seen).filter((r) => r.z).length;
    $('#inAsleep').hidden = !asleep.length && !off;
    $('#inAsleep').textContent = (off ? `Отложено чатов: ${off}. Они вернутся сюда через час, а пока видны во «Всех чатах». ` : '') + (asleep.length ? `Спят и не показаны: ${asleep.map((a) => a.name).join(', ')}. Откройте аккаунт, чтобы его чаты появились здесь.` : '');
  }
  const load = () => invoke('inbox_get').then((r) => { v = r; paint(); }).catch(() => {});
  let wasOpen = '';
  listen('state', (e) => {
    const shown = e.payload.panel_open && e.payload.panel_inbox ? (e.payload.panel_all ? 'all' : 'in') : '';
    if (shown && shown !== wasOpen) { filter = 'all'; open = ''; hvRowsReset($('#inList')); setTimeout(load); }
    wasOpen = shown;
  });
  listen('inbox', (e) => { v = e.payload; paint(); });
  setInterval(() => { if (document.body.classList.contains('only-in')) load(); }, 5e3);
  load();
})();
