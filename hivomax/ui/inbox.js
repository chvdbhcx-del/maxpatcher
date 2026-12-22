// «Входящие» (rail button → this panel page in inbox mode): the chats that need an answer in all
// loaded accounts — unread ones and ones marked with a status or label (src/labels.js in the
// Max page, src/inbox.rs collects). Filters by status and label; a click opens the chat.
(() => {
  let v = null;      // inbox::View
  let filter = 'all';
  // the note and reminder icons, the same lines as in the chat strip (src/labels.js)
  const IC_NOTE = '<svg class="in-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14v10l-5 6H5z"/><path d="M14 20v-6h5"/><path d="M8.5 9h7"/></svg>';
  const IC_BELL = '<svg class="in-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16z"/><path d="M12 9v4.5l2.8 1.8"/><path d="M4 5.5 6.5 3.5"/><path d="M20 5.5 17.5 3.5"/></svg>';
  const $ = (s) => document.querySelector(s);
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  // the statuses the user has now come with the rows; these names are for a page loaded before that
  const FIRST = { new: ['Новый', '#1e88e5'], work: ['В работе', '#f57c00'], wait: ['Ждёт клиента', '#8e24aa'], done: ['Готово', '#22b07d'] };
  const statusOf = (r) => (r.sn ? [r.sn, r.sc || '#546e7a', r.si] : FIRST[r.status]);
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
  const base = () => (v ? v.rows.filter((r) => allMode() || r.w !== false) : []);
  const LEAD = {
    in: 'Чаты всех открытых аккаунтов, где есть непрочитанные, и чаты со статусом (кроме «Готово») или с меткой. Статус и метки ставятся в полосе под заголовком чата.',
    all: 'Все чаты открытых аккаунтов в одном списке, новые сверху. Нажмите на чат, чтобы открыть его в своём аккаунте.',
  };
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
  function paint() {
    if (!v) return;
    // the list is rebuilt every 5 s: a keyboard user's focus stays on the same row / filter
    const f = document.activeElement;
    const keep = f?.matches?.('#inList .in-row') ? `#inList .in-row[data-k="${CSS.escape(f.dataset.k)}"]`
      : f?.matches?.('#inFilters .in-f') ? `#inFilters .in-f[data-f="${CSS.escape(f.dataset.f)}"]` : null;
    paintFilters();
    const acc = (id) => v.accounts.find((a) => a.id === id) || { name: '', color: '#888' };
    const rows = base().filter(matches);
    const lead = LEAD[allMode() ? 'all' : 'in'];
    if ($('#inLead') && $('#inLead').textContent !== lead) $('#inLead').textContent = lead;
    $('#inList').setAttribute('aria-label', allMode() ? 'Все чаты' : 'Входящие');
    $('#inList').innerHTML = rows.map((r, i) => {
      const a = acc(r.account); const st = statusOf(r);
      const chips = (st ? `<span class="in-chip solid" style="--c:${esc(st[1])}">${esc(st[0])}</span>` : '') + r.labels.map((l) => `<span class="in-chip" style="--c:${esc(l.color)}">${esc(l.name)}</span>`).join('');
      return `${i ? '<div class="rp-sep"></div>' : ''}<button class="in-row ripple" role="listitem" data-i="${v.rows.indexOf(r)}" data-k="${esc(r.account + '/' + r.key)}">
        <span class="av" style="--c:${esc(a.color)}">${esc(ini(r.name))}</span>
        <span class="in-mid"><span class="in-top"><span class="nm">${esc(r.name)}</span><span class="rp-acc" style="--c:${esc(a.color)}">${esc(a.name)}</span></span>
        <span class="in-last${r.unread ? ' un' : ''}">${esc(r.last || '')}</span>
        ${r.nt || (r.note && !r.nt) ? `<span class="in-note" title="Заметка">${IC_NOTE}${esc(r.nt || 'Есть заметка')}</span>` : ''}
        ${chips ? `<span class="in-chips">${chips}</span>` : ''}</span>
        <span class="in-side"><small${r.unread ? ' class="un"' : ''}>${when(r.t)}</small>${r.rem ? `<small class="in-rem${r.rem <= Date.now() ? ' due' : ''}" title="Напоминание">${IC_BELL}${esc(remindShort(r.rem))}</small>` : ''}${r.unread ? `<b class="in-cnt">${r.unread > 99 ? '99+' : r.unread}</b>` : ''}</span>
      </button>`;
    }).join('');
    hvRowsIn($('#inList'));
    if (keep) document.querySelector(keep)?.focus({ preventScroll: true });
    $('#inList').querySelectorAll('.in-row').forEach((b) => b.addEventListener('click', () => {
      const r = v.rows[Number(b.dataset.i)];
      invoke('inbox_go', { account: r.account, key: r.key }).catch((e) => toast(String(e), { error: true }));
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
    $('#inAsleep').hidden = !asleep.length;
    $('#inAsleep').textContent = asleep.length ? `Спят и не показаны: ${asleep.map((a) => a.name).join(', ')}. Откройте аккаунт, чтобы его чаты появились здесь.` : '';
  }
  const load = () => invoke('inbox_get').then((r) => { v = r; paint(); }).catch(() => {});
  let wasOpen = '';
  listen('state', (e) => {
    const open = e.payload.panel_open && e.payload.panel_inbox ? (e.payload.panel_all ? 'all' : 'in') : '';
    if (open && open !== wasOpen) { filter = 'all'; hvRowsReset($('#inList')); setTimeout(load); }
    wasOpen = open;
  });
  listen('inbox', (e) => { v = e.payload; paint(); });
  setInterval(() => { if (document.body.classList.contains('only-in')) load(); }, 5e3);
  load();
})();
