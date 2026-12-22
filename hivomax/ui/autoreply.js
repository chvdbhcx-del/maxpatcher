// The «Автоответы» module (the rail button → this panel page in AI mode): tabs «Настройки», «Чаты»,
// «Журнал» (src/autoreply.rs, src/ai.rs), and the one-line link to it in the settings. «Настройки» starts with
// the choice «Обычные | ИИ»: the plain reply is night.js, the AI one is this file.
// The page never gets the API key back: only whether one is saved.
(() => {
  let v = null;      // autoreply::View
  let snapA = null;  // the app snapshot (accounts: names, colours)
  const prov = (id) => (v && v.providers.find((p) => p.id === id)) || { id, title: id, keyless: false, own_base: false, base: '', default_model: '', key_hint: '' };
  const keyless = (id) => prov(id).keyless;
  const RESULT = {
    sent: ['ответил', 'ok'], handoff: ['передал человеку', 'hand'], operator: ['вы ответили сами', 'hand'],
    error: ['ошибка, пауза', 'bad'], limit: ['лимит', 'bad'], skip: ['не отправлено', 'mute'],
    paused: ['пауза', 'mute'], resumed: ['продолжил', 'mute'], night: ['автоответ', 'ok'],
  };

  const acc = (id) => (snapA && snapA.accounts.find((a) => a.id === id)) || null;
  const hm = (sec) => new Date(sec * 1000).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const when = (sec) => {
    const d = new Date(sec * 1000);
    const today = new Date().toDateString() === d.toDateString();
    return today ? hm(sec) : `${hm(sec)}<small>${d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }).replace('.', '')}</small>`;
  };
  // «на этом компьютере» / «на этом телефоне» (Hivo Max for Android sets window.hvDevice)
  const DEVICE = window.hvDevice || 'компьютере';
  // settings only some apps show (Android: the operator pause and «skip muted chats»)
  const opt = (sel) => document.querySelector(sel);
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  // ---------- saving ----------
  function config() {
    const c = { ...v.config };
    c.enabled = $('#aiOn').checked;
    c.provider = $('#aiProv').value || c.provider;
    c.base_url = $('#aiBase').value.trim();
    c.model = $('#aiModel').value.trim();
    c.persona = $('#aiPersona').value;
    c.knowledge = $('#aiKnow').value;
    c.handoff_text = $('#aiHandoff').value;
    c.pause_s = Number($('#aiPause').value);
    c.daily_limit = Math.max(1, Math.min(1000, Number($('#aiLimit').value) || 100));
    if (opt('#aiOpPause')) c.operator_pause_min = Number(opt('#aiOpPause').value);
    if (opt('#aiSkipMuted')) c.skip_muted = opt('#aiSkipMuted').checked;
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
    if (on) toast(v.has_key || keyless(v.config.provider) ? 'Ответы ИИ включены' : 'Ответы ИИ включены, но нет ключа API — бот пока молчит');
  });
  for (const id of ['#aiPersona', '#aiKnow', '#aiHandoff', '#aiPause', '#aiLimit', '#aiOpPause', '#aiSkipMuted']) if (opt(id)) opt(id).addEventListener('change', () => save());

  // ---------- service, key, models ----------
  // list: the models the key may use (ai::Model[]) for `listFor` (provider + address)
  let list = null; let listFor = ''; let listBusy = false; let listReq = 0; let tried = '';
  let det = null;        // what the pasted key looks like: { provider, sure }
  let note = null;       // [text, class] under the model field
  const forKey = (p, base) => `${p}|${prov(p).own_base ? base : ''}`;
  const title = (p) => prov(p).title;

  function paintDet() {
    const el = $('#aiDet');
    const p = $('#aiProv').value;
    if (det && det.provider) {
      if (det.provider === p || (det.alt && det.alt.includes(p))) el.innerHTML = `Определено: <b>${esc(title(p))}</b>`;
      else el.innerHTML = `Выбрано вручную · по ключу похоже на ${esc(title(det.provider))}`;
    } else if (det) el.textContent = 'Сервис не определён по ключу — выберите его в списке';
    else el.textContent = '';
    el.hidden = !el.textContent;
  }
  function paintNote() {
    const el = $('#aiModelsNote');
    if (listBusy) { el.className = 'ai-mnote'; el.textContent = 'Запрашиваем список моделей…'; return; }
    const [text, cls] = note || ['', ''];
    el.className = 'ai-mnote ' + cls;
    el.textContent = text;
  }
  const countNote = () => list && list.length
    ? `Доступно моделей: ${list.length}${list.some((m) => m.free) ? `, бесплатных: ${list.filter((m) => m.free).length}` : ''}`
    : '';

  // asks the service which models the key (typed, or the saved one) may use; `typed`: a key not
  // saved yet; `check`: the saved model must be in the list, else the recommended one is taken
  async function loadModels({ typed, auto, check } = {}) {
    const p = $('#aiProv').value;
    const base = $('#aiBase').value.trim();
    if (!typed && !v.has_key && !keyless(p)) { list = null; listFor = ''; note = null; paintNote(); paintMenu(); return null; }
    if (p === 'custom' && !base) { list = null; note = ['Укажите адрес сервера — список моделей придёт с него', '']; paintNote(); return null; }
    const req = ++listReq;
    listBusy = true; paintNote();
    let r = null; let err = null;
    try { r = await invoke('ai_models', { provider: auto ? null : p, baseUrl: base, key: typed || null }); } catch (e) { err = String(e); }
    if (req !== listReq) return null; // the service or the key changed meanwhile
    listBusy = false;
    if (err) {
      list = null; listFor = '';
      note = [`Список моделей не получен: ${err}`, 'bad'];
      paintNote(); paintMenu();
      return null;
    }
    list = r.models; listFor = forKey(r.provider, base);
    if (r.provider !== $('#aiProv').value) $('#aiProv').value = r.provider;
    if (det && det.provider) { det.provider = r.provider; det.alt = null; }
    if (r.provider !== v.config.provider) await save();
    note = [countNote() || 'Сервис не вернул ни одной модели — впишите название сами', ''];
    if (check && list.length) {
      const cur = $('#aiModel').value.trim();
      if (cur && !list.some((m) => m.id === cur) && r.recommended) {
        $('#aiModel').value = r.recommended;
        note = [`Модель «${cur}» больше недоступна — выбрана «${r.recommended}»`, 'warn'];
        await save();
      } else if (!cur && r.recommended) {
        $('#aiModel').value = r.recommended;
        await save();
      }
    }
    paintNote(); paintMenu(); paintDet();
    return r;
  }

  // a pasted key: which service, then it is saved at once (with that service), then the models it
  // may use. The key is saved even if the model list fails (Gemini from a blocked country, a slow
  // service): before, it stayed unsaved and «Проверить» / the bot went on with the old key.
  let keyTimer = 0; let keyBusy = false;
  async function onKey() {
    clearTimeout(keyTimer);
    const k = $('#aiKey').value.trim();
    if (!k || keyBusy) return;
    keyBusy = true;
    try {
      det = await invoke('ai_detect', { key: k });
      if (det.provider) {
        if (det.provider !== $('#aiProv').value) {
          $('#aiProv').value = det.provider;
          $('#aiModel').value = prov(det.provider).default_model;
          if (!prov(det.provider).own_base) $('#aiBase').value = '';
          list = null;
        }
        det.alt = det.sure ? null : ['openai', 'deepseek'];
      }
      paintDet(); paintBase();
      if ($('#aiKey').value.trim() === k && await save(k)) {
        $('#aiKey').value = '';
        toast(`Ключ ${title($('#aiProv').value)} сохранён на этом ${DEVICE}`);
        tried = forKey($('#aiProv').value, $('#aiBase').value.trim());
        // a plain sk- key: the service that takes it (DeepSeek or OpenAI) becomes the saved one
        await loadModels({ auto: !det.sure && !!det.provider, check: true });
        paintDet();
      }
    } catch (e) { toast(String(e), { error: true }); hvShake($('#aiKey')); } // the key was refused
    keyBusy = false;
  }
  $('#aiKey').addEventListener('input', () => {
    clearTimeout(keyTimer);
    if ($('#aiKey').value.trim().length >= 8) keyTimer = setTimeout(onKey, 500);
  });
  $('#aiKey').addEventListener('change', () => { if ($('#aiKey').value.trim()) onKey(); });

  function paintBase() {
    const p = prov($('#aiProv').value);
    $('#aiBaseRow').hidden = !p.own_base;
    $('#aiBase').placeholder = p.base || 'https://сервер/v1';
    $('#aiKey').placeholder = v.has_key && v.config.provider === p.id ? 'Сохранён · новый заменит его' : p.key_hint;
  }
  $('#aiProv').addEventListener('change', async () => {
    // another service by hand: its own default model; the saved key goes along only if it may be
    // that service's as well (ai_set decides)
    const p = $('#aiProv').value;
    $('#aiModel').value = prov(p).default_model;
    if (!prov(p).own_base) $('#aiBase').value = '';
    list = null; note = null;
    paintBase(); paintDet(); paintMenu();
    await save();
    loadModels({ check: true });
  });
  $('#aiBase').addEventListener('change', async () => { await save(); loadModels({ check: true }); });
  $('#aiReload').addEventListener('click', () => {
    const k = $('#aiKey').value.trim();
    if (k) onKey(); else loadModels({ check: true });
  });

  // ---------- the model field: a list to pick from, or any name typed ----------
  const menu = $('#aiModels');
  let active = -1;
  let opts = [];
  const isOpen = () => hvIsShown(menu);
  function paintMenu() {
    $('#aiModelBtn').hidden = !(list && list.length);
    if (!isOpen()) return;
    const q = $('#aiModel').value.trim().toLowerCase();
    const cur = v.config.model;
    const all = list || [];
    // the whole list while the field shows the chosen model; typed text filters it
    const filtering = q && q !== cur.toLowerCase();
    const shown = filtering ? all.filter((m) => m.id.toLowerCase().includes(q)) : all;
    opts = shown.map((m) => ({ id: m.id, rec: m.recommended, free: m.free }));
    const typed = $('#aiModel').value.trim();
    if (typed && !all.some((m) => m.id === typed)) opts.push({ id: typed, own: true });
    if (active >= opts.length) active = opts.length - 1;
    menu.innerHTML = opts.length ? opts.map((o, i) => `<div class="ai-opt${i === active ? ' on' : ''}" role="option" id="aiOpt${i}" data-i="${i}" aria-selected="${o.id === cur}">`
      + `<span class="ai-ck" aria-hidden="true">${o.id === cur ? '<svg class="icon" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>' : ''}</span>`
      + `<span class="ai-oid">${o.own ? `Использовать «${esc(o.id)}»` : esc(o.id)}</span>`
      + (o.rec ? '<em class="ai-chip rec">рекомендуем</em>' : '') + (o.free ? '<em class="ai-chip">бесплатно</em>' : '') + '</div>').join('')
      : '<div class="ai-opt none">Нет таких моделей — впишите название полностью</div>';
    $('#aiModel').setAttribute('aria-activedescendant', active >= 0 ? 'aiOpt' + active : '');
    const a = menu.querySelector('.ai-opt.on');
    if (a) a.scrollIntoView({ block: 'nearest' });
  }
  function openMenu() {
    if (!list || !list.length || isOpen()) return;
    hvToggle(menu, true);
    $('#aiModel').setAttribute('aria-expanded', 'true');
    active = Math.max(0, (list || []).findIndex((m) => m.id === v.config.model));
    paintMenu();
    menu.scrollTop = 0;
    const a = menu.querySelector('.ai-opt.on');
    if (a) a.scrollIntoView({ block: 'nearest' });
  }
  function closeMenu() {
    hvToggle(menu, false); active = -1;
    $('#aiModel').setAttribute('aria-expanded', 'false');
    $('#aiModel').removeAttribute('aria-activedescendant');
  }
  async function pick(id) {
    closeMenu();
    $('#aiModel').value = id;
    if (id !== v.config.model) {
      if (note && note[1] === 'warn') note = [countNote(), ''];
      await save(); paintNote();
    }
  }
  $('#aiModel').addEventListener('focus', openMenu);
  $('#aiModel').addEventListener('click', openMenu);
  $('#aiModel').addEventListener('input', () => { if (!isOpen()) openMenu(); active = 0; paintMenu(); });
  $('#aiModel').addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!isOpen()) { openMenu(); return; }
      const d = e.key === 'ArrowDown' ? 1 : -1;
      active = Math.max(0, Math.min(opts.length - 1, active + d));
      paintMenu();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (isOpen() && opts[active]) pick(opts[active].id); else pick($('#aiModel').value.trim());
    } else if (e.key === 'Escape' && isOpen()) {
      e.preventDefault(); e.stopPropagation();
      $('#aiModel').value = v.config.model; closeMenu();
    }
  });
  $('#aiModel').addEventListener('blur', () => setTimeout(() => {
    if (document.activeElement === $('#aiModel')) return;
    closeMenu();
    const t = $('#aiModel').value.trim();
    if (t && t !== v.config.model) pick(t); else if (!t) $('#aiModel').value = v.config.model;
  }, 120));
  menu.addEventListener('mousedown', (e) => e.preventDefault()); // keep the focus in the field
  menu.addEventListener('click', (e) => { const o = e.target.closest('.ai-opt[data-i]'); if (o) pick(opts[Number(o.dataset.i)].id); });
  $('#aiModelBtn').addEventListener('mousedown', (e) => e.preventDefault());
  $('#aiModelBtn').addEventListener('click', () => { if (isOpen()) closeMenu(); else { $('#aiModel').focus(); openMenu(); } });

  $('#aiTest').addEventListener('click', async () => {
    const b = $('#aiTest');
    if (b.getAttribute('aria-busy') === 'true') return;
    // a key typed but not yet saved goes first
    if ($('#aiKey').value.trim()) { await onKey(); if ($('#aiKey').value.trim()) return; }
    b.setAttribute('aria-busy', 'true'); b.setAttribute('aria-disabled', 'true'); b.textContent = 'Проверяем…';
    const out = $('#aiTestOut'); out.className = 'net-hint ai-test'; out.textContent = '';
    try { out.textContent = await invoke('ai_test'); out.classList.add('good'); } catch (e) { out.textContent = String(e); out.classList.add('bad'); }
    b.removeAttribute('aria-busy'); b.removeAttribute('aria-disabled'); b.textContent = 'Проверить';
  });
  // ---------- tabs (in the header while the page shows this module) ----------
  const TABS = ['Settings', 'Chats', 'Journal'];
  let tab = 'Settings';
  function showTab(t, focus) {
    const back = TABS.indexOf(t) < TABS.indexOf(tab);
    tab = t;
    for (const x of TABS) {
      $('#aiPane' + x).dataset.mBack = back ? '1' : '';
      const b = $('#aiTab' + x);
      b.setAttribute('aria-selected', String(x === t));
      b.tabIndex = x === t ? 0 : -1;
      $('#aiPane' + x).hidden = x !== t;
    }
    if (focus) $('#aiTab' + t).focus();
    $('#page').scrollTop = 0;
  }
  TABS.forEach((x, i) => {
    const b = $('#aiTab' + x);
    b.addEventListener('click', () => showTab(x));
    b.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowLeft: -1, Home: -i, End: TABS.length - 1 - i }[e.key];
      if (d === undefined) return;
      e.preventDefault();
      showTab(TABS[(i + d + TABS.length) % TABS.length], true);
    });
  });
  // ---------- «Обычные | ИИ»: what the page shows; each has its own switch, both may be on ----------
  let mode = ''; // '' = not picked since the module was opened: the one that is on, else the plain one
  const modeNow = () => mode || (v && v.config.enabled && !(v.night && v.night.enabled) ? 'ai' : 'plain');
  function paintMode() {
    const m = modeNow();
    const on = { plain: !!(v.night && v.night.enabled), ai: v.config.enabled };
    document.querySelectorAll('#arMode [data-mode]').forEach((b) => {
      const cur = b.dataset.mode === m;
      b.setAttribute('aria-checked', String(cur));
      b.tabIndex = cur ? 0 : -1;
      b.querySelector('i').hidden = !on[b.dataset.mode];
    });
    $('#arPanePlain').hidden = m !== 'plain';
    $('#arPaneAi').hidden = m !== 'ai';
    $('#arNote').textContent = on.plain && on.ai ? 'Включены оба: там, где включён ИИ, отвечает он, в остальных аккаунтах уходит готовый текст.'
      : m === 'plain' ? 'Клиенту, который написал вам в личный чат, уходит ваш готовый текст, один раз за ночь или за сутки. Без ИИ и без ключа.'
        : 'ИИ сам отвечает на вопросы клиентов по вашей базе знаний. Нужен ключ сервиса ИИ.';
  }
  hvRadios($('#arMode'), (b) => { mode = b.dataset.mode; paintMode(); });
  // every time the module is opened from the rail it starts on «Настройки»
  let wasAi = false;
  listen('state', (e) => {
    const ai = !!(e.payload.panel_open && e.payload.panel_ai);
    if (ai && !wasAi) { mode = ''; showTab('Settings'); }
    wasAi = ai;
  });
  $('#aiGo').addEventListener('click', () => invoke('ai_open').catch((e) => toast(String(e), { error: true })));

  $('#aiClear').addEventListener('click', async () => {
    if (await hvDialog({ title: 'Очистить журнал автоответов?', text: 'Записи пропадут, настройки и паузы чатов останутся.', ok: 'Очистить' })) invoke('ai_journal_clear');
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
    el.querySelector('input').addEventListener('change', (e) => invoke('ai_account', { id, on: e.target.checked }).catch((err) => toast(String(err), { error: true })));
    el.querySelector('.ai-pp').addEventListener('click', () => {
      const a = v.accounts.find((x) => x.id === id);
      if (!a) return; // the account was just removed
      invoke('ai_pause', { id, paused: !a.paused }).catch((err) => toast(String(err), { error: true }));
    });
    return el;
  }

  function statusOf(a) {
    if (!v.config.enabled) return ['выключен', 'off'];
    if (!a.on) return ['не отвечает в этом аккаунте', 'off'];
    if (a.paused) return [`на паузе: ${a.paused}`, 'bad'];
    if (!v.has_key && !keyless(v.config.provider)) return ['нет ключа API', 'bad'];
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
      pp.setAttribute('aria-label', `${a.paused ? 'Продолжить' : 'Пауза'}: автоответы ${hvQ(x.name)}`);
      const sw = el.querySelector('input');
      sw.checked = a.on;
      sw.setAttribute('aria-label', `Автоответы в аккаунте ${hvQ(x.name)}`);
    }
    have.forEach((el) => el.remove());
    const on = v.accounts.filter((a) => a.on).length;
    $('#aiAccHint').textContent = on
      ? `Аккаунты с автоответами не засыпают. В аккаунте, открытом у вас на экране, бот отвечает, только если вы ${v.idle_min} мин ничего в нём не делали и поле ввода пустое.`
      : 'Включите автоответы для нужных аккаунтов.';
  }

  function paintForm() {
    const c = v.config;
    const focused = document.activeElement;
    const set = (sel, val) => { const el = $(sel); if (el !== focused) el.value = val; };
    $('#aiOn').checked = c.enabled;
    const sel = $('#aiProv');
    if (!sel.options.length) sel.innerHTML = v.providers.map((p) => `<option value="${p.id}">${esc(p.title)}</option>`).join('');
    if (sel !== focused && !keyBusy) sel.value = c.provider;
    set('#aiBase', c.base_url);
    if (!isOpen()) set('#aiModel', c.model);
    $('#aiModel').placeholder = list && list.length ? 'выберите или впишите название' : prov(c.provider).default_model || 'название модели';
    paintBase();
    paintDet();
    // the list for this service and address: once when the page shows it, and after a change
    const want = forKey(c.provider, c.base_url);
    if (want !== tried && !listBusy && (v.has_key || keyless(c.provider)) && !$('#aiKey').value.trim()) { tried = want; loadModels({ check: true }); }
    set('#aiPersona', c.persona);
    set('#aiKnow', c.knowledge);
    set('#aiHandoff', c.handoff_text);
    set('#aiPause', String(c.pause_s));
    set('#aiLimit', String(c.daily_limit));
    if (opt('#aiOpPause') && c.operator_pause_min !== undefined) set('#aiOpPause', String(c.operator_pause_min));
    if (opt('#aiSkipMuted') && c.skip_muted !== undefined) opt('#aiSkipMuted').checked = !!c.skip_muted;
    document.querySelectorAll('.ai-dep').forEach((el) => el.classList.toggle('off', !c.enabled));
    const n = v.accounts.filter((a) => a.on).length;
    $('#aiMainNote').textContent = !c.enabled ? 'Выключены: никто не получает ответов от ИИ.'
      : !v.has_key && !keyless(c.provider) ? 'Включены, но нет ключа API: бот молчит. Ключ добавляется ниже, в «Сервис ИИ».'
        : n ? `Включены в аккаунтах: ${n}.` : 'Включены, но ни один аккаунт не выбран.';
    const paused = v.accounts.filter((a) => a.on && a.paused).length;
    const plain = v.night;
    $('#aiGoNote').textContent = [
      plain && plain.enabled ? (plain.from === plain.to ? 'Обычные: круглосуточно' : `Обычные: с ${plain.from} до ${plain.to}`) : 'Обычные: выключены',
      !c.enabled ? 'ИИ: выключен' : !v.has_key && !keyless(c.provider) ? 'ИИ: нет ключа' : `ИИ: аккаунтов ${n}`,
    ].join(' · ') + (c.enabled && paused ? ` · на паузе: ${paused}` : '');
    $('#aiRules').textContent = `Всегда: отвечает только на новые входящие в личных чатах; если вы сами написали в чат — молчит там ${v.operator_pause_min} мин; ответ ИИ ждёт не дольше 45 с; при ошибке ИИ или предупреждении Max об ограничении ничего не отправляет и ставит аккаунт на паузу. Ключ хранится только на этом ${DEVICE}.`;
  }

  // the bot's last reply in a chat, from the journal (for «Бот отвечает»)
  const lastReply = (c) => v.journal.find((e) => e.account === c.account && e.chat === c.name && e.result === 'sent');

  function chatRow(c, quiet) {
    const x = acc(c.account);
    const row = document.createElement('div');
    row.className = 'ai-chat';
    row.setAttribute('role', 'listitem');
    let why;
    if (quiet) why = c.stopped || `пауза до ${hm(c.paused_until)}${c.reason ? ' · ' + c.reason : ''}`;
    else { const r = lastReply(c); why = `ответил в ${hm(c.replied_at)}${r ? ' · ' + r.text : ''}`; }
    row.innerHTML = `<span class="av" aria-hidden="true" style="--c:${x ? x.color : '#888'}"></span><span class="ai-mid"><span class="nm"></span><small></small></span><button class="btn ghost ripple"></button>`;
    row.querySelector('.av').textContent = hvInitials(c.name || '?');
    row.querySelector('.nm').textContent = c.name || 'Чат';
    row.querySelector('small').textContent = (x ? x.name + ' · ' : '') + why;
    const b = row.querySelector('button');
    b.textContent = quiet ? 'Вернуть боту' : 'Не отвечать';
    b.setAttribute('aria-label', `${b.textContent}: ${c.name || 'чат'}`);
    hvRipple(b);
    b.addEventListener('click', () => invoke('ai_chat', { account: c.account, key: c.key, action: quiet ? 'resume' : 'stop' }).catch((e) => toast(String(e), { error: true })));
    return row;
  }

  function paintChats() {
    const fill = (box, list, quiet) => {
      const rows = list.map((c) => { const r = chatRow(c, quiet); r.dataset.k = c.account + '\n' + c.key; return r; });
      box.replaceChildren(...rows);
      hvRowsIn(box); // only a chat that was not listed before comes in (icons.js)
    };
    const answering = v.answering || [];
    fill($('#aiChats'), v.chats, true);
    fill($('#aiAnswering'), answering, false);
    $('#aiChatsNone').hidden = v.chats.length > 0;
    $('#aiAnsweringNone').hidden = answering.length > 0;
    const n = $('#aiChatsN');
    if (!n.hidden && v.chats.length && n.textContent !== String(v.chats.length)) hvPlay(n, 'badge'); // the count changed
    n.hidden = !v.chats.length;
    n.textContent = v.chats.length;
    $('#aiTabChats').setAttribute('aria-label', v.chats.length ? `Чаты, бот молчит в ${v.chats.length}` : 'Чаты');
  }

  function paintLog() {
    $('#aiJournal').innerHTML = v.journal.map((e) => {
      const x = acc(e.account);
      const [label, cls] = RESULT[e.result] || [e.result, 'mute'];
      const who = [x ? x.name : '', e.chat].filter(Boolean).map(esc).join(' · ');
      const body = e.text ? `<span class="ai-text">${esc(e.text)}</span>` : '';
      const note = e.note ? `<small>${esc(e.note)}</small>` : '';
      return `<div class="ai-log" role="listitem" data-k="${esc(e.at + '\n' + e.chat + '\n' + e.result)}"><time>${when(e.at)}</time><i class="ai-dot" style="--c:${x ? x.color : '#888'}"></i><span class="ai-mid"><span class="ai-who">${who}<em class="ai-tag ${cls}">${label}</em></span>${body}${note}</span></div>`;
    }).join('');
    hvRowsIn($('#aiJournal')); // a new entry comes in, the rest stay still
    $('#aiJournalNone').hidden = v.journal.length > 0;
    $('#aiClear').hidden = !v.journal.length;
  }

  function paint() {
    if (!v || !snapA) return;
    paintMode();
    paintForm();
    paintAccounts();
    paintChats();
    paintLog();
  }

  listen('autoreply', (e) => { v = e.payload; paint(); });
  listen('state', (e) => { snapA = e.payload; paint(); });
  invoke('state_get').then((s) => { snapA = s; paint(); }).catch(() => {});
  invoke('ai_get').then((x) => { v = x; paint(); }).catch(() => {});
})();
