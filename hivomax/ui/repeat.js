// The «Повтор» module (rail button → this panel page in repeat mode): tabs «Настройки»,
// «Ждут повтора», «Журнал» (src/repeat.rs, src/repeat.js in the Max page).
// Auto-repeat: if we wrote first to a new client and they did not answer within N hours,
// the same message goes to the chat once more. Off by default.
(() => {
  let v = null;      // repeat::View
  let snapA = null;  // the app snapshot (accounts: names, colours)
  const acc = (id) => (snapA && snapA.accounts.find((a) => a.id === id)) || null;
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const hm = (sec) => new Date(sec * 1000).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const day = (sec) => {
    const d = new Date(sec * 1000); const now = new Date();
    const y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === now.toDateString()) return 'сегодня';
    if (d.toDateString() === y.toDateString()) return 'вчера';
    return d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }).replace('.', '');
  };
  const when = (sec) => {
    const d = new Date(sec * 1000);
    const today = new Date().toDateString() === d.toDateString();
    return today ? hm(sec) : `${hm(sec)}<small>${day(sec)}</small>`;
  };
  const left = (sec) => {
    const s = Math.max(0, sec - Math.floor(Date.now() / 1000));
    if (s < 60) return 'меньше минуты';
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h ? `${h} ч ${m} мин` : `${m} мин`;
  };
  const RESULT = {
    sent: ['повтор отправлен', 'ok'], replied: ['клиент ответил', 'hand'], own: ['вы написали сами', 'hand'],
    cancel: ['отменено вами', 'mute'], late: ['не отправлено: прошло больше 3 суток', 'bad'], limit: ['лимит, перенесено', 'mute'], error: ['ошибка', 'bad'],
  };

  // ---------- saving ----------
  function config() {
    const c = { ...v.config };
    c.enabled = $('#rpOn').checked;
    c.after_h = Number($('#rpAfter').value);
    c.what = $('#rpOwn').checked ? 'own' : 'same';
    c.text = $('#rpText').value;
    c.night = $('#rpNight').checked;
    c.daily_limit = Math.max(1, Math.min(200, Number($('#rpLimit').value) || 30));
    return c;
  }
  async function save() {
    try { v = await invoke('rp_set', { config: config() }); paint(); return true; } catch (e) { toast(String(e), { error: true }); return false; }
  }
  // switching off drops the repeats that wait: asked first, or a slip of the mouse loses them
  const dropWaiting = (n, where) => hvDialog({ title: `Выключить автоповтор${where}?`, text: `Ждут повтора: ${n}. Эти повторы отменятся и сами не вернутся.`, ok: 'Выключить', danger: true });
  $('#rpOn').addEventListener('change', async () => {
    const on = $('#rpOn').checked;
    if (!on && v.waiting.length && !(await dropWaiting(v.waiting.length, ''))) { $('#rpOn').checked = true; return; }
    if (on && !v.config.accounts.length && snapA && snapA.accounts.length === 1) await invoke('rp_account', { id: snapA.accounts[0].id, on: true });
    await save();
    if (on) toast('Автоповтор включён: считаются сообщения, отправленные с этой минуты');
  });
  for (const id of ['#rpAfter', '#rpNight', '#rpLimit', '#rpText']) $(id).addEventListener('change', () => save());
  for (const id of ['#rpSame', '#rpOwn']) $(id).addEventListener('change', () => save());

  // ---------- accounts ----------
  function accountRow(id) {
    const el = document.createElement('div');
    el.className = 'ai-acc'; el.dataset.id = id;
    el.innerHTML = '<span class="av"></span><span class="ai-mid"><span class="nm"></span><span class="ai-st"><i class="dot"></i><span></span></span></span><span class="ai-count"></span><label class="sw ai-sw"><input type="checkbox"><i></i></label>';
    el.querySelector('input').addEventListener('change', async (e) => {
      const sw = e.target; const on = sw.checked;
      const n = v.waiting.filter((w) => w.account === id).length;
      if (!on && n && !(await dropWaiting(n, ` в аккаунте ${hvQ((acc(id) || {}).name || '')}`))) { sw.checked = true; return; }
      await invoke('rp_account', { id, on });
    });
    return el;
  }
  function paintAccounts() {
    const box = $('#rpAccounts');
    const have = new Map([...box.children].map((el) => [el.dataset.id, el]));
    for (const a of v.accounts) {
      const x = acc(a.id); if (!x) continue;
      const el = have.get(a.id) || accountRow(a.id); have.delete(a.id); box.append(el);
      const av = el.querySelector('.av'); av.style.setProperty('--c', x.color); av.textContent = hvInitials(x.name);
      el.querySelector('.nm').textContent = x.name;
      const waiting = v.waiting.filter((w) => w.account === a.id).length;
      const st = el.querySelector('.ai-st');
      st.className = 'ai-st ' + (!a.on || !v.config.enabled ? 'off' : 'ok');
      st.querySelector('span').textContent = !a.on ? 'выключен' : !v.config.enabled ? 'включится вместе с автоповтором' : a.status || (waiting ? `ждут повтора: ${waiting}` : 'следит за новыми чатами');
      el.querySelector('.ai-count').textContent = a.on ? `${a.sent_day} / ${v.config.daily_limit}` : '';
      el.querySelector('.ai-count').title = 'Повторов за последние 24 часа / лимит';
      const sw = el.querySelector('input'); sw.checked = a.on; sw.setAttribute('aria-label', `Автоповтор в аккаунте ${hvQ(x.name)}`);
    }
    have.forEach((el) => el.remove());
    $('#rpAccHint').textContent = v.accounts.some((a) => a.on)
      ? 'Аккаунты с автоповтором не засыпают, чтобы повтор ушёл вовремя.'
      : 'Включите автоповтор для нужных аккаунтов.';
  }

  // ---------- waiting chats ----------
  function paintWaiting() {
    const box = $('#rpWaiting'); box.textContent = '';
    const list = [...v.waiting].sort((a, b) => a.due_at - b.due_at);
    list.forEach((w, i) => {
      const x = acc(w.account) || { name: '', color: '#8696a0' };
      const soon = w.due_at - Date.now() / 1000 < 3600;
      const el = document.createElement('div'); el.className = 'rp-chat'; el.setAttribute('role', 'listitem');
      el.innerHTML = `<span class="av" style="--c:${w.color || '#8696a0'}">${esc(hvInitials(w.name))}</span>
        <span class="rp-mid"><span class="rp-top"><span class="nm">${esc(w.name)}</span><span class="rp-acc" style="--c:${x.color}">${esc(x.name)}</span></span>
        <span class="rp-msg"><b>Вы, ${day(w.sent_at)} в ${hm(w.sent_at)}:</b> ${w.media ? esc(w.media) + ' · ' : ''}${esc(w.text)}</span>
        <span class="rp-act"><button class="ai-link" data-a="now">Повторить сейчас</button><button class="ai-link q" data-a="cancel">Не повторять</button></span></span>
        <span class="rp-when${soon ? ' soon' : ''}"><b>через ${left(w.due_at)}</b><small>${day(w.due_at)} в ${hm(w.due_at)}</small></span>`;
      el.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => invoke('rp_chat', { key: w.key, action: b.dataset.a }).catch((err) => toast(String(err), { error: true }))));
      el.dataset.k = w.key;
      box.append(el);
      if (i < list.length - 1) { const s = document.createElement('div'); s.className = 'rp-sep'; box.append(s); }
    });
    hvRowsIn(box, (el) => el.dataset.k || null); // a chat that starts waiting comes in
    $('#rpWaitingNone').hidden = list.length > 0;
    const n = $('#rpWaitN'); if (!n.hidden && list.length && n.textContent !== String(list.length)) hvPlay(n, 'badge'); n.hidden = !list.length; n.textContent = list.length;
  }

  // ---------- journal ----------
  function paintJournal() {
    const box = $('#rpJournal'); box.textContent = '';
    for (const j of v.journal) {
      const x = acc(j.account) || { name: '', color: '#8696a0' };
      const [tag, cls] = RESULT[j.result] || [j.result, 'mute'];
      const el = document.createElement('div'); el.className = 'ai-log'; el.setAttribute('role', 'listitem');
      el.dataset.k = j.at + '\n' + j.chat + '\n' + j.result;
      el.innerHTML = `<time>${when(j.at)}</time><span class="ai-dot" style="--c:${x.color}"></span><span class="ai-mid"><span class="ai-who">${esc(j.chat)} <i class="ai-tag ${cls}">${tag}</i></span>${j.text ? `<span class="ai-text">${esc(j.text)}</span>` : ''}${j.note ? `<small>${esc(j.note)}</small>` : ''}</span>`;
      box.append(el);
    }
    hvRowsIn(box); // a new entry comes in
    $('#rpJournalNone').hidden = v.journal.length > 0;
  }

  function paint() {
    if (!v) return;
    const c = v.config;
    $('#rpOn').checked = c.enabled;
    $('#rpMainNote').textContent = c.enabled
      ? `Включён: повтор через ${{ 12: '12 ч', 24: 'сутки', 36: '36 ч', 48: '2 суток', 72: '3 суток' }[c.after_h] || c.after_h + ' ч'}, если клиент не ответил.`
      : 'Выключен: повторы никому не отправляются.';
    $('#rpDep').classList.toggle('off', !c.enabled);
    $('#rpAfter').value = String(c.after_h);
    $('#rpSame').checked = c.what !== 'own'; $('#rpOwn').checked = c.what === 'own';
    $('#rpOwnBox').hidden = c.what !== 'own';
    if (document.activeElement !== $('#rpText')) $('#rpText').value = c.text;
    $('#rpNight').checked = c.night;
    $('#rpLimit').value = c.daily_limit;
    paintAccounts(); paintWaiting(); paintJournal();
  }

  // ---------- tabs ----------
  const TABS = ['Settings', 'Waiting', 'Journal'];
  let cur = 'Settings';
  function showTab(t, focus) {
    const back = TABS.indexOf(t) < TABS.indexOf(cur);
    cur = t;
    for (const x of TABS) {
      $('#rpPane' + x).dataset.mBack = back ? '1' : '';
      const b = $('#rpTab' + x);
      b.setAttribute('aria-selected', String(x === t)); b.tabIndex = x === t ? 0 : -1;
      $('#rpPane' + x).hidden = x !== t;
    }
    if (focus) $('#rpTab' + t).focus();
    $('#page').scrollTop = 0;
  }
  TABS.forEach((x, i) => {
    const b = $('#rpTab' + x);
    b.addEventListener('click', () => showTab(x));
    b.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowLeft: -1, Home: -i, End: TABS.length - 1 - i }[e.key];
      if (d === undefined) return;
      e.preventDefault(); showTab(TABS[(i + d + TABS.length) % TABS.length], true);
    });
  });
  let wasOpen = false;
  listen('state', (e) => {
    snapA = e.payload;
    const open = !!(snapA.panel_open && snapA.panel_repeat);
    if (open && !wasOpen) showTab('Settings');
    wasOpen = open;
    paint();
  });
  listen('repeat', (e) => { v = e.payload; paint(); });
  // the countdowns tick once a minute
  setInterval(() => { if (v && document.body.classList.contains('only-rp')) paintWaiting(); }, 60e3);
  Promise.all([invoke('state_get'), invoke('rp_get')]).then(([s, r]) => { snapA = s; v = r; wasOpen = !!(s.panel_open && s.panel_repeat); paint(); }).catch(() => {});
})();
