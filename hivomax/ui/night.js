// «Автоответы» → «Обычный»: the user's ready text, by the clock (after hours) or round the clock, without AI
// (src/night.rs, worker in src/autoreply.rs). Round the clock = «с» and «до» are the same time.
// Reads the auto-reply's view (the 'autoreply' event, ai_get) and saves the whole setting with
// night_set; pausing an account is the same as for the AI bot (ai_pause).
(() => {
  let v = null;      // autoreply::View
  let snapN = null;  // the app snapshot (accounts: names, colours)
  const open = new Set(); // accounts whose «свой текст» field is shown
  const accN = (id) => (snapN && snapN.accounts.find((a) => a.id === id)) || null;
  const escN = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const hmN = (sec) => new Date(sec * 1000).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const fill = (t, c) => String(t).replaceAll('{до}', c.to).replaceAll('{с}', c.from);

  const NIGHT_TEXT = 'Здравствуйте! Спасибо за сообщение. Сейчас нерабочее время — менеджер ответит вам после {до}.';
  const DAY_TEXT = 'Здравствуйте! Спасибо за сообщение. Менеджер скоро ответит вам.';
  const always = (c) => c.from === c.to;
  // the hours to come back to from «Круглосуточно»
  const HOURS_KEY = 'hv-night-hours';
  let lastHours = null;
  try { lastHours = JSON.parse(localStorage.getItem(HOURS_KEY)); } catch (e) { /* no storage */ }

  function config() {
    const c = structuredClone(v.night);
    c.enabled = $('#nOn').checked;
    if (!always(c)) { c.from = $('#nFrom').value || c.from; c.to = $('#nTo').value || c.to; }
    c.zone = $('#nZone').value;
    c.away_min = Number($('#nAway').value);
    c.text = $('#nText').value.trim() || (always(c) ? DAY_TEXT : NIGHT_TEXT);
    return c;
  }
  async function save(c) {
    try {
      v = await invoke('night_set', { config: c || config() });
      paint();
      return true;
    } catch (e) { toast(String(e), { error: true }); return false; }
  }

  $('#nOn').addEventListener('change', async () => {
    const c = config();
    // no account picked yet: all of them, so «включить» does something (as in Hivo Space)
    if (c.enabled && !c.accounts.length && snapN) c.accounts = snapN.accounts.map((a) => a.id);
    if (await save(c) && c.enabled) toast(v.night.accounts.length ? `Автоответ включён ${whenText(v.night)}, аккаунтов: ${v.night.accounts.length}` : 'Автоответ включён — выберите аккаунты ниже');
  });
  const whenText = (c) => (always(c) ? 'круглосуточно' : `с ${c.from} до ${c.to}`);
  hvRadios($('#nWhen'), (b) => {
    if (!v) return;
    const c = config();
    const all = b.dataset.when === 'always';
    if (all === always(c)) return;
    if (all) {
      lastHours = { from: c.from, to: c.to };
      try { localStorage.setItem(HOURS_KEY, JSON.stringify(lastHours)); } catch (e) { /* no storage */ }
      c.from = '00:00'; c.to = '00:00';
      if (c.text === NIGHT_TEXT) c.text = DAY_TEXT;
    } else {
      const h = lastHours && lastHours.from !== lastHours.to ? lastHours : { from: '19:00', to: '09:00' };
      c.from = h.from; c.to = h.to;
      if (c.text === DAY_TEXT) c.text = NIGHT_TEXT;
    }
    save(c);
  });
  for (const id of ['#nFrom', '#nTo', '#nZone', '#nAway', '#nText']) $(id).addEventListener('change', () => save());
  $('#nText').addEventListener('input', () => { if (v) paintPreview(); });

  function accountRow(id) {
    const el = document.createElement('div');
    el.className = 'ai-acc n-acc';
    el.dataset.id = id;
    el.innerHTML = `<span class="av" aria-hidden="true"></span>
      <span class="ai-mid"><span class="nm"></span><span class="ai-st"><i class="dot"></i><span></span></span></span>
      <button class="n-own ripple" type="button" aria-expanded="false">Свой текст</button>
      <button class="ai-pp ripple" type="button"></button>
      <label class="sw ai-sw"><input type="checkbox"><i></i></label>
      <div class="n-own-text" hidden><textarea rows="2" maxlength="1000"></textarea></div>`;
    el.querySelectorAll('.ripple').forEach(hvRipple);
    el.querySelector('input').addEventListener('change', (e) => {
      const c = config();
      c.accounts = e.target.checked ? [...new Set([...c.accounts, id])] : c.accounts.filter((x) => x !== id);
      // an account switched on while the reply is off: the user wants it to answer
      const start = e.target.checked && !c.enabled;
      if (start) { c.enabled = true; c.accounts = [id]; }
      save(c).then((ok) => { if (ok && start) toast(`Автоответ включён ${whenText(v.night)}`); });
    });
    el.querySelector('.n-own').addEventListener('click', () => {
      if (open.has(id)) open.delete(id); else open.add(id);
      paintAccounts();
      if (open.has(id)) el.querySelector('textarea').focus();
    });
    el.querySelector('textarea').addEventListener('change', (e) => {
      const c = config();
      const t = e.target.value.trim();
      if (t) c.texts[id] = t; else delete c.texts[id];
      save(c);
    });
    el.querySelector('.ai-pp').addEventListener('click', () => {
      const a = v.accounts.find((x) => x.id === id);
      if (!a) return; // the account was just removed
      invoke('ai_pause', { id, paused: !a.paused }).catch((err) => toast(String(err), { error: true }));
    });
    return el;
  }

  function statusOf(a, on) {
    const c = v.night;
    if (!c.enabled) return ['выключен', 'off'];
    if (!on) return ['не отвечает в этом аккаунте', 'off'];
    if (a.paused) return [`на паузе: ${a.paused}`, 'bad'];
    if (v.config.enabled && v.config.accounts.includes(a.id) && (v.has_key || v.providers.find((p) => p.id === v.config.provider)?.keyless)) return ['здесь отвечает ИИ', 'ok'];
    if (!v.night_now && !always(c)) return [`ждёт ${c.from}`, 'off'];
    if (a.status && /автоответ|отправляет|ждёт|загружается|не /.test(a.status)) return [a.status, /отправляет|ждёт|загружается/.test(a.status) ? 'wait' : /молчит/.test(a.status) ? 'off' : /не /.test(a.status) ? 'bad' : 'ok'];
    return [a.status || 'включён · следит за чатами', 'ok'];
  }

  function paintAccounts() {
    const box = $('#nAccounts');
    const have = new Map([...box.children].map((el) => [el.dataset.id, el]));
    let prev = null;
    const focused = document.activeElement;
    for (const a of v.accounts) {
      const x = accN(a.id);
      if (!x) continue;
      let el = have.get(a.id);
      if (!el) el = accountRow(a.id);
      have.delete(a.id);
      if (prev ? prev.nextSibling !== el : box.firstChild !== el) (prev ? prev.after(el) : box.prepend(el));
      prev = el;
      // while the whole reply is off no account answers: the switches say so
      const on = v.night.enabled && v.night.accounts.includes(a.id);
      const av = el.querySelector('.av');
      av.style.setProperty('--c', x.color);
      av.textContent = hvInitials(x.name);
      el.querySelector('.nm').textContent = x.name;
      const [text, cls] = statusOf(a, on);
      const st = el.querySelector('.ai-st');
      st.className = 'ai-st ' + cls;
      st.querySelector('span').textContent = text;
      const own = v.night.texts[a.id];
      const ob = el.querySelector('.n-own');
      const shown = open.has(a.id) || !!own;
      ob.textContent = own ? 'Свой текст ✓' : 'Свой текст';
      ob.setAttribute('aria-expanded', String(shown));
      ob.setAttribute('aria-label', `Свой текст автоответа для ${hvQ(x.name)}`);
      ob.hidden = !on;
      const box2 = el.querySelector('.n-own-text');
      box2.dataset.m = 'drop';
      hvToggle(box2, on && shown);
      const ta = box2.querySelector('textarea');
      if (ta !== focused) ta.value = own || '';
      ta.placeholder = `Пусто — уходит общий текст. Для ${x.name} можно написать свой.`;
      ta.setAttribute('aria-label', `Свой текст автоответа: ${x.name}`);
      const pp = el.querySelector('.ai-pp');
      pp.hidden = !on || !v.night.enabled || !a.paused;
      pp.innerHTML = hvIcon('play');
      pp.title = 'Продолжить';
      pp.setAttribute('aria-label', `Продолжить: автоответ ${hvQ(x.name)}`);
      const sw = el.querySelector('input');
      sw.checked = on;
      sw.setAttribute('aria-label', `Автоответ в аккаунте ${hvQ(x.name)}`);
    }
    have.forEach((el) => el.remove());
    const n = v.night.enabled ? v.night.accounts.length : 0;
    $('#nAccHint').textContent = n
      ? 'Пока автоответ работает, его аккаунты не засыпают. Если вы сами написали в чат, он молчит там 60 мин.'
      : 'Включите автоответ для нужных аккаунтов.';
  }

  function paintPreview() {
    const day = always(v.night);
    const c = day ? v.night : { ...v.night, from: $('#nFrom').value || v.night.from, to: $('#nTo').value || v.night.to };
    const text = $('#nText').value.trim() || (day ? DAY_TEXT : NIGHT_TEXT);
    const odd = day && /\{(до|с)\}/.test(text);
    const help = $('#nHelp');
    help.classList.toggle('bad', odd);
    help.innerHTML = odd ? 'Ответ круглосуточный, поэтому времени в нём нет: уберите из текста <b>{до}</b> и <b>{с}</b>.'
      : day ? 'Так увидит клиент:' : '<b>{до}</b> и <b>{с}</b> заменятся временем из «Когда отвечать». Так увидит клиент:';
    $('#nPreview').textContent = fill(text, c);
  }

  function paintLog() {
    const list = v.night_log || [];
    $('#nLogBox').hidden = !list.length;
    $('#nLog').innerHTML = list.slice(0, 8).map((e) => {
      const x = accN(e.account);
      return `<div class="ai-log" role="listitem"><time>${hmN(e.at)}</time><i class="ai-dot" style="--c:${x ? x.color : '#888'}"></i><span class="ai-mid"><span class="ai-who">${escN(e.chat || 'Чат')}</span><small>${escN(x ? x.name : '')}${e.note ? ' · ' + escN(e.note) : ''}</small></span></div>`;
    }).join('');
  }

  function paint() {
    if (!v || !snapN || !v.night) return;
    const c = v.night;
    const focused = document.activeElement;
    const set = (sel, val) => { const el = $(sel); if (el !== focused) el.value = val; };
    $('#nOn').checked = c.enabled;
    const day = always(c);
    if (!day) { set('#nFrom', c.from); set('#nTo', c.to); }
    document.querySelectorAll('#nWhen [data-when]').forEach((b) => {
      const cur = (b.dataset.when === 'always') === day;
      b.setAttribute('aria-checked', String(cur));
      b.tabIndex = cur ? 0 : -1;
    });
    hvToggle($('#nHours'), !day);
    set('#nZone', c.zone);
    set('#nAway', String(c.away_min));
    set('#nText', c.text);
    const n = c.accounts.length;
    const zone = c.zone === 'moscow' ? 'по Москве' : 'по Киеву';
    const gone = c.away_min ? `, когда вас нет ${c.away_min === 60 ? '1 ч' : c.away_min + ' мин'}` : '';
    $('#nNote').textContent = !c.enabled ? 'Выключен: клиентам ничего не уходит.'
      : !n ? 'Включён, но ни один аккаунт не выбран.'
        : day ? `Круглосуточно${gone} · аккаунтов: ${n}.`
          : `С ${c.from} до ${c.to} ${zone}${gone} · аккаунтов: ${n}.`;
    $('#nAwayNote').textContent = c.away_min === 0
      ? 'Отвечает, даже если вы сидите в Hivo Max (кроме открытого у вас на экране аккаунта, пока вы в нём работаете).'
      : `${window.hvDevice === 'телефоне' ? 'Hivo Max свёрнут, экран погас или вы не трогаете телефон' : 'Hivo Max свёрнут, открыта другая программа или никто не трогает мышь и клавиатуру'} ${c.away_min} мин.${c.enabled && v.night_now ? (v.away_for >= c.away_min ? ' Сейчас: вас нет — отвечает.' : ' Сейчас: вы здесь — молчит.') : ''}`;
    paintPreview();
    paintAccounts();
    paintLog();
  }

  listen('autoreply', (e) => { v = e.payload; paint(); });
  listen('state', (e) => { snapN = e.payload; paint(); });
  invoke('state_get').then((s) => { snapN = s; paint(); }).catch(() => {});
  invoke('ai_get').then((x) => { v = x; paint(); }).catch(() => {});
})();
