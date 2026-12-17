// Settings → «ИИ-автоответчик» and its journal (src/autoreply.rs, src/ai.rs).
// The page never gets the API key back: only whether one is saved.
(() => {
  let v = null;      // autoreply::View
  let snapA = null;  // the app snapshot (accounts: names, colours)
  const MODELS = { gemini: 'gemini-flash-latest', openai: '', anthropic: 'claude-opus-5-5' };
  const RESULT = {
    sent: ['ответил', 'ok'], handoff: ['передал человеку', 'hand'], operator: ['вы ответили сами', 'hand'],
    error: ['ошибка, пауза', 'bad'], limit: ['лимит', 'bad'], skip: ['не отправлено', 'mute'],
    paused: ['пауза', 'mute'], resumed: ['продолжил', 'mute'],
  };

  const acc = (id) => (snapA && snapA.accounts.find((a) => a.id === id)) || null;
  const hm = (sec) => new Date(sec * 1000).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const when = (sec) => {
    const d = new Date(sec * 1000);
    const today = new Date().toDateString() === d.toDateString();
    return today ? hm(sec) : `${hm(sec)}<small>${d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }).replace('.', '')}</small>`;
  };
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---------- saving ----------
  function config() {
    const c = { ...v.config };
    c.enabled = $('#aiOn').checked;
    c.provider = (document.querySelector('input[name=aiProv]:checked') || {}).value || 'gemini';
    c.base_url = $('#aiBase').value.trim();
    c.model = $('#aiModel').value.trim();
    c.persona = $('#aiPersona').value;
    c.knowledge = $('#aiKnow').value;
    c.handoff_text = $('#aiHandoff').value;
    c.pause_s = Number($('#aiPause').value);
    c.daily_limit = Math.max(1, Math.min(1000, Number($('#aiLimit').value) || 100));
    return c;
  }
  async function save(key) {
    try {
      v = await invoke('ai_set', { config: config(), key: key === undefined ? null : key });
      paint();
      return true;
    } catch (e) { toast(String(e), { error: true }); return false; }
  }

  $('#aiOn').addEventListener('change', async () => {
    const on = $('#aiOn').checked;
    if (on && !v.config.accounts.length && snapA && snapA.accounts.length === 1) {
      // one account: switch it on as well, so «включить» does something
      await invoke('ai_account', { id: snapA.accounts[0].id, on: true });
    }
    await save();
    if (on) toast(v.has_key || v.config.provider === 'openai' ? 'Автоответчик включён' : 'Автоответчик включён, но нет ключа API — бот пока молчит');
  });
  document.querySelectorAll('input[name=aiProv]').forEach((r) => r.addEventListener('change', () => {
    // another service: its own default model, and the saved key is not sent to it
    $('#aiModel').value = MODELS[r.value] || '';
    save();
  }));
  for (const id of ['#aiBase', '#aiModel', '#aiPersona', '#aiKnow', '#aiHandoff', '#aiPause', '#aiLimit']) $(id).addEventListener('change', () => save());
  $('#aiKey').addEventListener('change', async () => {
    const k = $('#aiKey').value.trim();
    if (!k) return;
    if (await save(k)) { $('#aiKey').value = ''; toast('Ключ API сохранён на этом компьютере'); }
  });
  $('#aiTest').addEventListener('click', async () => {
    const b = $('#aiTest');
    if (b.getAttribute('aria-busy') === 'true') return;
    // a key typed but not yet saved goes first
    if ($('#aiKey').value.trim()) { if (!(await save($('#aiKey').value.trim()))) return; $('#aiKey').value = ''; }
    b.setAttribute('aria-busy', 'true'); b.setAttribute('aria-disabled', 'true'); b.textContent = 'Проверяем…';
    const out = $('#aiTestOut'); out.className = 'net-hint ai-test'; out.textContent = '';
    try { out.textContent = await invoke('ai_test'); out.classList.add('good'); } catch (e) { out.textContent = String(e); out.classList.add('bad'); }
    b.removeAttribute('aria-busy'); b.removeAttribute('aria-disabled'); b.textContent = 'Проверить';
  });
  $('#aiClear').addEventListener('click', async () => {
    if (await hvDialog({ title: 'Очистить журнал автоответчика?', text: 'Записи пропадут, настройки и паузы чатов останутся.', ok: 'Очистить' })) invoke('ai_journal_clear');
  });

  // ---------- painting ----------
  function accountRow(id) {
    const el = document.createElement('div');
    el.className = 'ai-acc';
    el.dataset.id = id;
    el.innerHTML = `<span class="av" aria-hidden="true"></span>
      <span class="ai-mid"><span class="nm"></span><span class="ai-st"><i class="dot"></i><span></span></span></span>
      <span class="ai-count"></span>
      <button class="ai-pp ripple" type="button"></button>
      <label class="sw ai-sw"><input type="checkbox"><i></i></label>`;
    el.querySelectorAll('.ripple').forEach(hvRipple);
    el.querySelector('input').addEventListener('change', (e) => invoke('ai_account', { id, on: e.target.checked }));
    el.querySelector('.ai-pp').addEventListener('click', () => {
      const a = v.accounts.find((x) => x.id === id);
      invoke('ai_pause', { id, paused: !a.paused });
    });
    return el;
  }

  function statusOf(a) {
    if (!v.config.enabled) return ['выключен', 'off'];
    if (!a.on) return ['не отвечает в этом аккаунте', 'off'];
    if (a.paused) return [`на паузе: ${a.paused}`, 'bad'];
    if (!v.has_key && v.config.provider !== 'openai') return ['нет ключа API', 'bad'];
    const x = acc(a.id);
    if (x && x.asleep && !x.checking) return ['просыпается…', 'wait'];
    return [a.status || 'включён · не засыпает', /ждёт|загружается|готовит|отправляет/.test(a.status) ? 'wait' : /не |изменил/.test(a.status) ? 'bad' : 'ok'];
  }

  function paintAccounts() {
    const box = $('#aiAccounts');
    const have = new Map([...box.children].map((el) => [el.dataset.id, el]));
    let prev = null;
    for (const a of v.accounts) {
      const x = acc(a.id);
      if (!x) continue;
      let el = have.get(a.id);
      if (!el) el = accountRow(a.id);
      have.delete(a.id);
      if (prev ? prev.nextSibling !== el : box.firstChild !== el) (prev ? prev.after(el) : box.prepend(el));
      prev = el;
      const av = el.querySelector('.av');
      av.style.setProperty('--c', x.color);
      av.textContent = hvInitials(x.name);
      el.querySelector('.nm').textContent = x.name;
      const [text, cls] = statusOf(a);
      const st = el.querySelector('.ai-st');
      st.className = 'ai-st ' + cls;
      st.querySelector('span').textContent = text;
      el.querySelector('.ai-count').textContent = a.on ? `${a.sent_day} / ${v.config.daily_limit}` : '';
      el.querySelector('.ai-count').title = 'Ответов за последние 24 часа / лимит';
      const pp = el.querySelector('.ai-pp');
      pp.hidden = !a.on || !v.config.enabled;
      pp.innerHTML = hvIcon(a.paused ? 'play' : 'pause');
      pp.title = a.paused ? 'Продолжить' : 'Пауза';
      pp.setAttribute('aria-label', `${a.paused ? 'Продолжить' : 'Пауза'}: автоответчик ${hvQ(x.name)}`);
      const sw = el.querySelector('input');
      sw.checked = a.on;
      sw.setAttribute('aria-label', `Автоответчик в аккаунте ${hvQ(x.name)}`);
    }
    have.forEach((el) => el.remove());
    const on = v.accounts.filter((a) => a.on).length;
    $('#aiAccHint').textContent = on
      ? `Аккаунты с автоответчиком не засыпают. В аккаунте, открытом у вас на экране, бот отвечает, только если вы ${v.idle_min} мин ничего в нём не делали и поле ввода пустое.`
      : 'Включите автоответчик для нужных аккаунтов.';
  }

  function paintForm() {
    const c = v.config;
    const focused = document.activeElement;
    const set = (sel, val) => { const el = $(sel); if (el !== focused) el.value = val; };
    $('#aiOn').checked = c.enabled;
    document.querySelectorAll('input[name=aiProv]').forEach((r) => { r.checked = r.value === c.provider; });
    $('#aiBaseRow').hidden = c.provider !== 'openai';
    set('#aiBase', c.base_url);
    set('#aiModel', c.model);
    $('#aiModel').placeholder = c.provider === 'openai' ? 'например, gpt-4o-mini или qwen2.5' : MODELS[c.provider];
    set('#aiPersona', c.persona);
    set('#aiKnow', c.knowledge);
    set('#aiHandoff', c.handoff_text);
    set('#aiPause', String(c.pause_s));
    set('#aiLimit', String(c.daily_limit));
    $('#aiKey').placeholder = v.has_key ? 'Сохранён · новый заменит его' : c.provider === 'gemini' ? 'AIza… (aistudio.google.com)' : c.provider === 'anthropic' ? 'sk-ant-…' : 'не нужен для локального сервера';
    const dep = $('#aiDep');
    dep.classList.toggle('off', !c.enabled);
    const n = v.accounts.filter((a) => a.on).length;
    $('#aiMainNote').textContent = !c.enabled ? 'Выключен: никто не получает ответов от ИИ.'
      : !v.has_key && c.provider !== 'openai' ? 'Включён, но нет ключа API: бот молчит.'
        : n ? `Включён в аккаунтах: ${n}.` : 'Включён, но ни один аккаунт не выбран.';
    $('#aiRules').textContent = `Всегда: отвечает только на новые входящие в личных чатах; если вы сами написали в чат — молчит там ${v.operator_pause_min} мин; ответ ИИ ждёт не дольше 45 с; при ошибке ИИ или предупреждении Max об ограничении ничего не отправляет и ставит аккаунт на паузу. Ключ хранится только на этом компьютере.`;
  }

  function paintLog() {
    const card = $('#aiLog');
    card.hidden = !v.config.enabled && !v.journal.length && !v.chats.length;
    // chats the bot keeps quiet in
    const chats = $('#aiChats');
    chats.innerHTML = '';
    if (v.chats.length) {
      chats.insertAdjacentHTML('beforeend', '<h3 class="net-sub">Бот молчит в этих чатах</h3>');
      for (const c of v.chats) {
        const x = acc(c.account);
        const row = document.createElement('div');
        row.className = 'ai-chat';
        const why = c.stopped || `пауза до ${hm(c.paused_until)}${c.reason ? ' · ' + c.reason : ''}`;
        row.innerHTML = `<i class="ai-dot" style="--c:${x ? x.color : '#888'}"></i><span class="ai-mid"><span class="nm">${esc(c.name || 'Чат')}</span><small>${esc((x ? x.name + ' · ' : '') + why)}</small></span><button class="btn ghost ripple">Вернуть боту</button>`;
        hvRipple(row.querySelector('button'));
        row.querySelector('button').addEventListener('click', () => invoke('ai_chat', { account: c.account, key: c.key, action: 'resume' }));
        chats.append(row);
      }
      chats.insertAdjacentHTML('beforeend', '<h3 class="net-sub">Журнал</h3>');
    }
    const box = $('#aiJournal');
    const list = v.journal.slice(0, showAll ? 80 : 8);
    box.innerHTML = list.map((e) => {
      const x = acc(e.account);
      const [label, cls] = RESULT[e.result] || [e.result, 'mute'];
      const who = [x ? x.name : '', e.chat].filter(Boolean).map(esc).join(' · ');
      const body = e.text ? `<span class="ai-text">${esc(e.text)}</span>` : '';
      const note = e.note ? `<small>${esc(e.note)}</small>` : '';
      return `<div class="ai-log" role="listitem"><time>${when(e.at)}</time><i class="ai-dot" style="--c:${x ? x.color : '#888'}"></i><span class="ai-mid"><span class="ai-who">${who}<em class="ai-tag ${cls}">${label}</em></span>${body}${note}</span></div>`;
    }).join('');
    $('#aiJournalNone').hidden = v.journal.length > 0;
    $('#aiClear').hidden = !v.journal.length;
    const more = $('#aiMore');
    more.hidden = v.journal.length <= 8;
    more.lastChild.textContent = showAll ? 'Свернуть журнал' : `Показать весь журнал (${v.journal.length})`;
  }

  let showAll = false;
  $('#aiMore').addEventListener('click', () => { showAll = !showAll; paintLog(); });

  function paint() {
    if (!v || !snapA) return;
    paintForm();
    paintAccounts();
    paintLog();
  }

  listen('autoreply', (e) => { v = e.payload; paint(); });
  listen('state', (e) => { snapA = e.payload; paint(); });
  invoke('state_get').then((s) => { snapA = s; paint(); }).catch(() => {});
  invoke('ai_get').then((x) => { v = x; paint(); }).catch(() => {});
})();
