// Settings → «WireGuard для аккаунтов»: a WireGuard config of its own for each account (src/wg.rs).
// The page never gets a saved config back (it holds the private key), only its server and address.
(() => {
  const list = $('#wgList');
  let accounts = [];
  let status = {};
  const editing = new Set();

  const PLACEHOLDER = '[Interface]\nPrivateKey = …\nAddress = 10.0.0.2/32\nDNS = 1.1.1.1\n\n[Peer]\nPublicKey = …\nEndpoint = 1.2.3.4:51820';

  function ago(sec) {
    if (sec == null) return '';
    if (sec < 60) return `${sec} с назад`;
    if (sec < 3600) return `${Math.floor(sec / 60)} мин назад`;
    return `${Math.floor(sec / 3600)} ч назад`;
  }

  // the status line under the account's name: [text, dot class]
  function line(a) {
    const where = a.wg ? a.wg.endpoint : '';
    if (a.wg_restart) return [`${a.wg ? where + ' · ' : ''}применится после перезапуска: закройте Hivo Max и откройте снова`, 'bad'];
    if (!a.wg) return ['Напрямую, без WireGuard', 'off'];
    if (a.wg_waiting) return [`${where} · включится, когда аккаунт откроется`, 'wait'];
    const st = status[a.id];
    if (!st || st.state === 'off') {
      return [`${where} · ${a.asleep && !a.checking ? 'аккаунт спит, туннель поднимется при открытии' : 'запускается…'}`, 'wait'];
    }
    if (st.state === 'failed') return [`${where} · ${st.error || 'туннель не запустился'}`, 'bad'];
    if (st.state === 'connecting') return [`${where} · сервер пока не ответил…`, 'wait'];
    return [`${where} · подключён${st.handshake_ago != null ? ', связь ' + ago(st.handshake_ago) : ''}`, 'ok'];
  }

  function row(a) {
    const el = document.createElement('div');
    el.className = 'wg-acc';
    el.dataset.id = a.id;
    el.innerHTML = `
      <div class="wg-top">
        <span class="av" aria-hidden="true"></span>
        <span class="wg-mid"><b class="nm"></b><small class="wg-st" role="status"><i class="dot"></i><span></span></small></span>
        <span class="wg-btns">
          <button class="btn ghost ripple wg-set"></button>
          <button class="btn ghost ripple wg-off" hidden>Убрать</button>
        </span>
      </div>
      <div class="wg-edit" hidden>
        <textarea rows="9" spellcheck="false" autocomplete="off" placeholder="${PLACEHOLDER}"></textarea>
        <div class="wg-hint" aria-live="polite"></div>
        <div class="wg-line">
          <button class="btn ripple wg-save">Проверить и сохранить</button>
          <label class="btn ghost ripple wg-file">${hvIcon('file')}Из файла .conf…<input type="file" accept=".conf,.txt,text/plain" hidden></label>
          <span class="wg-sp"></span>
          <button class="btn ghost ripple wg-cancel">Отмена</button>
        </div>
      </div>`;
    el.querySelectorAll('.ripple').forEach(hvRipple);
    const id = a.id;
    const edit = el.querySelector('.wg-edit');
    const area = edit.querySelector('textarea');
    const hint = edit.querySelector('.wg-hint');
    const save = edit.querySelector('.wg-save');
    const HINT = 'Вставьте текст файла .conf от вашего VPN или сервера WireGuard, или выберите сам файл. Ключи хранятся только на этом компьютере.';

    const setHint = (text, cls) => {
      hint.textContent = text;
      hint.classList.toggle('bad', cls === 'bad');
      hint.classList.toggle('good', cls === 'good');
    };
    const resetSave = () => { save.textContent = 'Проверить и сохранить'; delete save.dataset.force; };
    const open = (on) => {
      if (on) editing.add(id); else editing.delete(id);
      el.classList.toggle('open', on);
      if (on) {
        edit.hidden = false;
        area.value = '';
        setHint(HINT);
        resetSave();
        area.focus();
      } else {
        hvLeave(edit, 'leaving', 160).then(() => { if (!editing.has(id)) { edit.hidden = true; edit.classList.remove('leaving'); } });
        el.querySelector('.wg-set').focus();
      }
    };

    el.querySelector('.wg-set').addEventListener('click', () => open(!editing.has(id)));
    edit.querySelector('.wg-cancel').addEventListener('click', () => open(false));
    edit.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); open(false); } });
    area.addEventListener('input', () => {
      area.removeAttribute('aria-invalid');
      setHint(HINT);
      resetSave();
    });
    edit.querySelector('input[type=file]').addEventListener('change', async (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!f) return;
      if (f.size > 64 * 1024) return setHint('Это не похоже на конфиг WireGuard: файл слишком большой.', 'bad');
      area.value = await f.text();
      area.dispatchEvent(new Event('input'));
      announce(`Файл ${f.name} загружен`);
    });

    // A new config is tried first (a connection to web.max.ru through it). A server that does not
    // answer now may still work later: the second press saves it anyway.
    save.addEventListener('click', async () => {
      const text = area.value.trim();
      if (!text) { area.focus(); return setHint('Вставьте конфиг WireGuard.', 'bad'); }
      const cur = accounts.find((x) => x.id === id);
      if (!save.dataset.force) {
        save.disabled = true;
        save.setAttribute('aria-busy', 'true');
        save.textContent = 'Проверяю туннель…';
        setHint('Подключаюсь к серверу WireGuard и открываю через него web.max.ru…');
        try {
          const ms = await invoke('wg_check', { config: text });
          setHint(`Туннель работает: web.max.ru открылся за ${ms} мс.`, 'good');
        } catch (err) {
          const msg = String(err);
          save.disabled = false;
          save.removeAttribute('aria-busy');
          area.setAttribute('aria-invalid', 'true');
          // a config that cannot be read cannot be saved; a server that is silent now may answer later
          if (/^(В конфиге|PrivateKey|PublicKey|PresharedKey|Address|Endpoint)/.test(msg)) {
            resetSave();
          } else {
            save.textContent = 'Сохранить всё равно';
            save.dataset.force = '1';
          }
          setHint(msg, 'bad');
          return;
        }
        save.removeAttribute('aria-busy');
      }
      try {
        await invoke('account_wg', { id, config: text });
        editing.delete(id);
        save.disabled = false;
        open(false);
        toast(`${hvQ(cur ? cur.name : 'Аккаунт')}: WireGuard сохранён, страница откроется через туннель`);
      } catch (err) {
        save.disabled = false;
        setHint(String(err), 'bad');
      }
    });

    el.querySelector('.wg-off').addEventListener('click', async () => {
      const cur = accounts.find((x) => x.id === id);
      if (!cur) return;
      const yes = await hvDialog({
        title: `Убрать WireGuard у ${hvQ(cur.name)}?`,
        text: 'Аккаунт снова будет выходить в интернет напрямую, с IP этого компьютера. Страница откроется заново, вход в Max сохранится.',
        ok: 'Убрать',
        danger: true,
      });
      if (!yes) return;
      invoke('account_wg', { id, config: null })
        .then(() => toast(`${hvQ(cur.name)}: без WireGuard`))
        .catch((e) => toast(String(e), { error: true }));
    });
    return el;
  }

  function paint() {
    const have = new Map([...list.children].map((el) => [el.dataset.id, el]));
    let prev = null;
    for (const a of accounts) {
      let el = have.get(a.id);
      if (!el) el = row(a);
      have.delete(a.id);
      if (prev ? prev.nextSibling !== el : list.firstChild !== el) (prev ? prev.after(el) : list.prepend(el));
      prev = el;
      const av = el.querySelector('.av');
      av.style.setProperty('--c', a.color);
      av.textContent = hvInitials(a.name);
      el.querySelector('.nm').textContent = a.name;
      const [text, cls] = line(a);
      const st = el.querySelector('.wg-st');
      st.querySelector('span').textContent = text;
      st.className = `wg-st ${cls}`;
      el.classList.toggle('on', !!a.wg);
      const set = el.querySelector('.wg-set');
      set.textContent = a.wg ? 'Заменить конфиг' : 'Добавить конфиг';
      set.setAttribute('aria-expanded', String(editing.has(a.id)));
      set.setAttribute('aria-label', `${set.textContent} WireGuard: ${hvQ(a.name)}`);
      const off = el.querySelector('.wg-off');
      off.hidden = !a.wg;
      off.setAttribute('aria-label', `Убрать WireGuard у ${hvQ(a.name)}`);
    }
    have.forEach((el) => el.remove());
    $('#wgNone').hidden = accounts.length > 0;
  }

  async function poll() {
    if (document.hidden || !accounts.some((a) => a.wg)) return;
    try { status = await invoke('wg_status'); paint(); } catch (_) { /* the panel is closing */ }
  }

  function take(snapshot) {
    accounts = snapshot.accounts;
    paint();
    poll();
  }
  listen('state', (e) => take(e.payload));
  invoke('state_get').then(take).catch(() => {});
  setInterval(poll, 2000);
})();
