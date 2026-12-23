// Settings on a phone. Talks to the app through HivoNative (SettingsPanel.kt): state() returns the
// snapshot, call(cmd, json) sends a command; the app pushes new snapshots with hvState(snapshot).
'use strict';
const native = window.HivoNative || { state: () => 'null', call: () => {} };
const call = (cmd, args = {}) => native.call(cmd, JSON.stringify(args));
const $ = (s) => document.querySelector(s);
const page = $('#page');
const COLORS = ['#007AFF', '#F7891F', '#22B07D', '#E53935', '#8E44AD', '#00A3BF', '#E91E63', '#5C6BC0'];
let snap = null;
let paletteFor = null;

// ---- the «Автоответы» module (hivomax/ui/autoreply.js, shared with the desktop) talks Tauri-style:
// invoke(cmd, args) → Promise, listen(event, fn). Here both go through HivoNative: call('ai', {id, cmd, args})
// and the app answers with hvAiResult(id, ok, value); hvAi(view) pushes the module's state.
window.hvDevice = 'телефоне';
const aiWaiting = new Map();
let aiReq = 0;
const aiListeners = {};
window.listen = (ev, fn) => { (aiListeners[ev] = aiListeners[ev] || []).push(fn); return Promise.resolve(() => {}); };
const emitAi = (ev, payload) => (aiListeners[ev] || []).forEach((fn) => { try { fn({ payload }); } catch (e) { console.error(e); } });
window.invoke = (cmd, args = {}, opts = {}) => {
  if (cmd === 'state_get') return Promise.resolve(aiState());
  if (cmd === 'ai_open') { call('ai_open'); return Promise.resolve(); }
  if (cmd === 'repeat_open') { call('repeat_open'); return Promise.resolve(); }
  if (cmd === 'inbox_open') { call('inbox_open'); return Promise.resolve(); }
  if (cmd === 'broadcast_open') { call('broadcast_open'); return Promise.resolve(); }
  // «Рассылка» hands a picked file over as bytes (Tauri's raw body): here it goes as base64
  if (cmd === 'bc_attach_add' && args instanceof Uint8Array) {
    const h = opts.headers || {};
    args = { name: decodeURIComponent(h['x-name'] || ''), type: decodeURIComponent(h['x-type'] || ''), b64: toB64(args) };
  }
  // «Повтор» (hivomax/ui/repeat.js) answers the same way, through its own channel call('rp', …)
  const ch = cmd.startsWith('rp_') ? 'rp' : cmd.startsWith('bc_') ? 'bc' : /^(tpl|inbox|px|sort|backup|lock|groups)_/.test(cmd) ? 'app' : 'ai';
  if (cmd === 'bc_attach_data') {
    // the preview's bytes come back as base64
    return new Promise((resolve, reject) => {
      const id = ++aiReq;
      aiWaiting.set(id, { resolve: (b) => resolve(fromB64(b)), reject });
      call(ch, { id, cmd, args });
    });
  }
  return new Promise((resolve, reject) => {
    const id = ++aiReq;
    aiWaiting.set(id, { resolve, reject });
    call(ch, { id, cmd, args });
  });
};
function toB64(u8) {
  let out = '';
  for (let i = 0; i < u8.length; i += 0x8000) out += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(out);
}
function fromB64(b) {
  const bin = atob(b || '');
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8.buffer;
}
// the shared desktop pages that ask Tauri directly (broadcast.js) get the same invoke / listen
window.__TAURI__ = { core: { invoke: (...a) => window.invoke(...a) }, event: { listen: (...a) => window.listen(...a), emit: () => Promise.resolve() } };
window.hvAiResult = (id, ok, value) => {
  const w = aiWaiting.get(id);
  if (!w) return;
  aiWaiting.delete(id);
  if (ok) w.resolve(value); else w.reject(value);
};
window.hvAi = (view) => emitAi('autoreply', view);
window.hvRp = (view) => emitAi('repeat', view);
window.hvBc = (view) => emitAi('broadcast', view);
window.hvRpResult = window.hvAiResult;
// the module page: «ai» when opened from its button in the account strip, '' for the settings
let mode = '';
const aiState = () => Object.assign({}, snap || { accounts: [] }, { panel_open: true, panel_ai: mode === 'ai', panel_repeat: mode === 'rp', panel_inbox: mode === 'in' || mode === 'all', panel_all: mode === 'all', panel_broadcast: mode === 'bc' });
const TITLE = { ai: 'Автоответы', rp: 'Автоповтор', in: 'Входящие', all: 'Все чаты', bc: 'Рассылка', '': 'Настройки' };
function setMode(m) {
  // a module starts on «Настройки» every time it is opened (autoreply.js / repeat.js see closed → open)
  emitAi('state', Object.assign(aiState(), { panel_open: false }));
  mode = m;
  document.body.classList.toggle('only-ai', m === 'ai');
  document.body.classList.toggle('only-rp', m === 'rp');
  document.body.classList.toggle('only-in', m === 'in' || m === 'all');
  document.body.classList.toggle('in-all', m === 'all');
  document.body.classList.toggle('only-bc', m === 'bc');
  $('.head h1').textContent = TITLE[m];
  document.title = TITLE[m] + ' — Hivo Max';
  emitAi('state', aiState());
}
$('#rpGo').addEventListener('click', () => call('repeat_open'));
$('#bcGo').addEventListener('click', () => call('broadcast_open'));
listen('broadcast', (e) => {
  const c = e.payload.campaign;
  const pending = c.recipients.filter((r) => r.status === 'pending').length;
  $('#bcGoNote').textContent = ['trial', 'running'].includes(c.phase) ? `Идёт · в очереди ${pending}` : c.recipients.length ? `Не идёт · в очереди ${pending}` : 'Не идёт';
});
// the app's files are not being saved (no room on the disk): said at once, and again when it changes
let saveTold = '';
function saveProblem(t) { if (t && t !== saveTold) toast(t); saveTold = t || ''; }
// «Прокси»: one for the whole app (Proxy.kt); the saved password never comes back here
function pxPaint(v) {
  $('#pxNote').textContent = !v.supported ? 'Эта версия Android System WebView не умеет прокси. Обновите её в Google Play.'
    : v.on ? `Через прокси ${v.label}${v.login ? ' (с логином)' : ''}${v.applied ? '' : ' · включается…'}` : 'Напрямую, без прокси.';
  $('#pxOff').hidden = !v.on;
  $('#pxText').placeholder = v.on ? 'Новый адрес, чтобы заменить' : 'socks5://логин:пароль@1.2.3.4:1080';
}
async function pxSet(text, force = false) {
  if (text && !force) $('#pxNote').textContent = 'Проверяю прокси…';
  try {
    pxPaint(await invoke('px_set', { text, force }));
    $('#pxText').value = '';
    toast(text ? 'Прокси сохранён: аккаунты перезагружаются через него' : 'Прокси выключен');
  } catch (e) {
    invoke('px_get').then(pxPaint).catch(() => {});
    // the address is fine, the proxy just does not reach Max now: the user may keep it anyway
    if (String(e).startsWith('Прокси не пускает к') && await hvDialog({ title: 'Сохранить прокси всё равно?', text: String(e) + ' Пока прокси не заработает, Max не загрузится.', ok: 'Сохранить' })) return pxSet(text, true);
    toast(String(e));
  }
}
$('#pxSave').addEventListener('click', () => { const t = $('#pxText').value.trim(); if (t) pxSet(t); });
$('#pxOff').addEventListener('click', () => pxSet(''));
invoke('px_get').then(pxPaint).catch(() => {});
listen('repeat', (e) => {
  const c = e.payload.config;
  const n = e.payload.waiting.length;
  $('#rpGoNote').textContent = !c.enabled ? 'Выключен' : n ? `Включён · ждут повтора: ${n}` : 'Включён · следит за новыми чатами';
});

document.querySelectorAll('[data-icon]').forEach((el) => {
  // data-fam: the Hivo family shape (family-icons.js) of «Входящие», «Рассылка», «Автоответы», «Автоповтор»
  const svg = el.dataset.fam && window.hvFamilyIcon ? hvFamilyIcon(el.dataset.fam) : hvIcon(el.dataset.icon);
  if (el.tagName === 'H2') el.insertAdjacentHTML('afterbegin', svg); else el.innerHTML = svg;
});
$('#close').innerHTML = hvIcon('close');
document.querySelectorAll('.ripple').forEach(hvRipple);
hvAutoMotion(); // data-m elements in settings.html animate when they are shown (icons.js, motion.css)

function announce(text) {
  const sr = $('#sr');
  sr.textContent = '';
  requestAnimationFrame(() => { sr.textContent = text; });
}

function toast(text, { error = false } = {}) {
  const t = $('#toast');
  t.textContent = text;
  t.hidden = false;
  t.classList.remove('leaving');
  announce(text);
  t.style.animation = 'none'; void t.offsetWidth; t.style.animation = '';
  // a refused value: the field being edited shakes (motion.css «shake»)
  const f = document.activeElement;
  if (error && f && f.matches('input:not([type=checkbox]):not([type=radio]), textarea, select')) hvShake(f);
  clearTimeout(toast.t);
  // leaving: slides down and fades (settings.css .toast.leaving), then hides
  toast.t = setTimeout(() => hvLeave(t, 'leaving', 220).then(() => { if (t.classList.contains('leaving')) { t.hidden = true; t.classList.remove('leaving'); } }), error ? 6000 : 3500);
}

function status(a) {
  if (a.id === snap.active) return '<span class="dot"></span>Открыт';
  if (a.checking) return '<span class="dot check"></span>Проверяется…';
  if (a.asleep) {
    const ago = a.checked_ago_min;
    return `<span class="dot sleep"></span>Спит${ago === null || ago === undefined ? '' : ago < 1 ? ' · проверен только что' : ` · проверен ${ago} мин назад`}`;
  }
  return '<span class="dot"></span>Загружен';
}

function avatar(el, a) {
  el.style.setProperty('--c', a.color);
  const ini = hvInitials(a.name);
  el.textContent = ini;
  el.dataset.len = [...ini].length;
}

function accountRow(a) {
  const row = document.createElement('div');
  row.className = 'acc';
  row.dataset.id = a.id;
  row.innerHTML = `
    <button class="av" aria-label="Цвет"></button>
    <div class="mid"><input class="name" aria-label="Имя аккаунта" maxlength="40" spellcheck="false" enterkeyhint="done"><span class="st"></span></div>
    <span class="unread" hidden></span>
    <div class="tools">
      <button class="open" aria-label="Открыть">${hvIcon('user')}</button>
      <button class="keep" aria-label="Не усыплять">${hvIcon('bolt')}</button>
      <button class="rl" aria-label="Перезагрузить">${hvIcon('reload')}</button>
      <button class="mv up" aria-label="Выше">${hvIcon('up')}</button>
      <button class="mv dn" aria-label="Ниже">${hvIcon('down')}</button>
      <button class="danger rm" aria-label="Удалить">${hvIcon('trash')}</button>
    </div>`;
  const id = a.id;
  const cur = () => snap.accounts.find((x) => x.id === id);
  const name = row.querySelector('.name');
  const save = () => { const c = cur(); if (c && name.value.trim() && name.value !== c.name) { call('account_update', { id, patch: { name: name.value } }); announce('Имя сохранено'); } };
  name.addEventListener('change', save);
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); name.blur(); } });
  row.querySelector('.av').addEventListener('click', () => { paletteFor = paletteFor === id ? null : id; render(); });
  row.querySelector('.open').addEventListener('click', () => call('account_open', { id }));
  row.querySelector('.keep').addEventListener('click', () => {
    const c = cur();
    call('account_update', { id, patch: { keep_awake: !c.keep_awake } });
    toast(c.keep_awake ? `${hvQ(c.name)} снова может засыпать` : `${hvQ(c.name)} не будет засыпать`);
  });
  row.querySelector('.rl').addEventListener('click', () => {
    const c = cur();
    if (c.asleep && !c.checking) return toast(`${hvQ(c.name)} спит — страница загрузится при открытии`);
    call('account_reload', { id });
    toast('Страница перезагружается');
  });
  row.querySelector('.up').addEventListener('click', () => move(id, -1));
  row.querySelector('.dn').addEventListener('click', () => move(id, 1));
  row.querySelector('.rm').addEventListener('click', () => call('account_remove', { id }));
  return row;
}

function move(id, d) {
  const i = snap.accounts.findIndex((x) => x.id === id);
  const to = i + d;
  if (to < 0 || to >= snap.accounts.length) return;
  call('account_move', { id, to });
  announce(`${to + 1}-е место из ${snap.accounts.length}`);
}

function palette(a) {
  const box = document.createElement('div');
  box.className = 'palette';
  box.setAttribute('role', 'group');
  box.setAttribute('aria-label', `Цвет ${hvQ(a.name)}`);
  for (const c of COLORS) {
    const b = document.createElement('button');
    b.style.setProperty('--c', c);
    b.setAttribute('aria-pressed', String(c.toUpperCase() === a.color.toUpperCase()));
    b.setAttribute('aria-label', c);
    b.addEventListener('click', () => { call('account_update', { id: a.id, patch: { color: c } }); paletteFor = null; });
    box.append(b);
  }
  return box;
}

function renderAccounts() {
  const box = $('#accounts');
  const have = new Map([...box.querySelectorAll('.acc:not(.leaving)')].map((el) => [el.dataset.id, el]));
  box.querySelectorAll('.palette').forEach((p) => p.remove());
  const last = snap.accounts.length - 1;
  let prev = null;
  snap.accounts.forEach((a, i) => {
    let row = have.get(a.id);
    if (!row) row = accountRow(a);
    have.delete(a.id);
    if (prev ? prev.nextSibling !== row : box.firstChild !== row) (prev ? prev.after(row) : box.prepend(row));
    prev = row;
    avatar(row.querySelector('.av'), a);
    row.querySelector('.av').setAttribute('aria-label', `Цвет ${hvQ(a.name)}`);
    row.querySelector('.av').setAttribute('aria-expanded', String(paletteFor === a.id));
    if (paletteFor === a.id) {
      const pal = palette(a);
      row.append(pal);
      if (palette.shown !== a.id) hvPlay(pal, 'drop'); // opening the colours: they drop in once
    }
    const name = row.querySelector('.name');
    if (document.activeElement !== name) name.value = a.name;
    row.querySelector('.st').innerHTML = status(a);
    hvNumber(row, a);
    const u = row.querySelector('.unread');
    if (a.unread && u.textContent && u.textContent !== String(a.unread > 99 ? '99+' : a.unread)) hvPlay(u, 'badge'); // the count changed
    u.hidden = !a.unread;
    u.textContent = a.unread > 99 ? '99+' : a.unread;
    u.setAttribute('aria-label', `Непрочитанных: ${a.unread}`);
    row.classList.toggle('asleep', a.asleep && !a.checking);
    const keep = row.querySelector('.keep');
    keep.classList.toggle('on', a.keep_awake);
    keep.hidden = !snap.settings.sleep;
    keep.setAttribute('aria-pressed', String(a.keep_awake));
    row.querySelector('.open').hidden = a.id === snap.active;
    row.querySelector('.up').disabled = i === 0;
    row.querySelector('.dn').disabled = i === last;
    row.querySelectorAll('.mv').forEach((b) => { b.hidden = snap.accounts.length < 2; });
  });
  palette.shown = paletteFor;
  // a removed account's row collapses away; a new one comes in (icons.js)
  for (const row of have.values()) {
    if (row.classList.contains('leaving')) continue;
    row.inert = true;
    const rows = () => [...box.querySelectorAll('.acc:not(.leaving)')];
    hvLeave(row, 'leaving', 260).then(() => { const up = hvFlip(rows); row.remove(); up(); }); // then the rows below move up
  }
  hvRowsIn(box, (el) => (el.classList.contains('acc') ? el.dataset.id : null));
  $('#noMulti').hidden = snap.multi_profile;
  $('#maxGo').hidden = !snap.accounts.length;
  $('#add').hidden = !snap.multi_profile && snap.accounts.length > 0;
}

function select(kind, value) {
  return `<select data-kind="${kind}" class="${value}">
    <option value="ask"${value === 'ask' ? ' selected' : ''}>Спрашивать</option>
    <option value="allow"${value === 'allow' ? ' selected' : ''}>Разрешить</option>
    <option value="block"${value === 'block' ? ' selected' : ''}>Запретить</option></select>`;
}

function renderMedia() {
  const box = $('#media');
  const focused = document.activeElement && box.contains(document.activeElement);
  if (focused) return;
  box.innerHTML = '';
  for (const a of snap.accounts) {
    const row = document.createElement('div');
    row.className = 'media-acc';
    row.innerHTML = `<span class="av"></span><span class="nm"></span>
      <div class="pick"><label>${hvIcon('mic')}${select('mic', a.media.mic)}</label><label>${hvIcon('camera')}${select('camera', a.media.camera)}</label></div>`;
    avatar(row.querySelector('.av'), a);
    row.querySelector('.nm').textContent = a.name;
    row.querySelectorAll('select').forEach((s) => {
      s.setAttribute('aria-label', `${s.dataset.kind === 'mic' ? 'Микрофон' : 'Камера'} для ${hvQ(a.name)}`);
      s.addEventListener('change', () => {
        s.className = s.value;
        call('account_update', { id: a.id, patch: { [s.dataset.kind]: s.value } });
      });
    });
    box.append(row);
  }
  for (const [id, kind] of [['#permMic', 'mic'], ['#permCam', 'camera']]) {
    const ok = snap.android[kind];
    const row = $(id);
    const small = row.querySelector('small');
    small.textContent = ok ? 'Разрешён' : 'Не разрешён. Android спросит при первом звонке или по кнопке.';
    if (kind === 'camera') small.textContent = ok ? 'Разрешена' : 'Не разрешена. Android спросит при первом видеозвонке или по кнопке.';
    small.className = ok ? 'ok' : '';
    row.querySelector('button').hidden = ok;
  }
}

function renderSettings() {
  const s = snap.settings;
  document.querySelectorAll('[data-k]').forEach((el) => {
    const v = s[el.dataset.k];
    if (el.type === 'checkbox') el.checked = !!v;
    else if (document.activeElement !== el) el.value = String(v);
  });
  document.querySelectorAll('[data-dep]').forEach((el) => el.classList.toggle('off', !s[el.dataset.dep]));
  document.querySelectorAll('input[name=files]').forEach((r) => { r.checked = r.value === s.files; });
  const n = $('#notifState');
  if (s.notifications && (!snap.android.notifications || !snap.android.notifications_on)) {
    n.innerHTML = 'Уведомления выключены в Android. <a href="#" id="notifFix">Включить</a>';
    $('#notifFix').addEventListener('click', (e) => { e.preventDefault(); call(snap.android.notifications ? 'notification_settings' : 'request_permission', { kind: 'notifications' }); });
    n.classList.add('bad');
  } else {
    n.textContent = 'Когда в аккаунте прибавляются непрочитанные.';
    n.classList.remove('bad');
  }
}

function renderUpdate() {
  $('#ver').textContent = `Hivo Max ${snap.version}${snap.build ? ` (сборка ${snap.build})` : ' (тестовая сборка)'}`;
  $('#updState').textContent = snap.update_state || 'Проверяются автоматически раз в час.';
  const install = $('#install');
  install.hidden = !snap.update;
  install.disabled = snap.update_busy;
  install.setAttribute('aria-busy', String(snap.update_busy && !!snap.update));
  const check = $('#check');
  check.disabled = snap.update_busy;
  check.setAttribute('aria-busy', String(snap.update_busy && !snap.update));
  check.hidden = !!snap.update && !snap.update_busy;
  $('#installHint').hidden = !snap.update || snap.android.installs;
}

// the welcome screen while there are no accounts (the desktop app shows the same)
function renderWelcome() { document.body.classList.toggle('hv-welcome', !snap.accounts.length); }
$('#wAdd').addEventListener('click', () => call('account_add'));
$('#wRestore').addEventListener('click', () => $('#bkFile').click());

function render() {
  if (!snap) return;
  renderWelcome();
  $('#demo').checked = !!snap.demo;
  renderAccounts();
  renderMedia();
  renderSettings();
  renderUpdate();
}

document.querySelectorAll('[data-k]').forEach((el) => el.addEventListener('change', () => {
  const v = el.type === 'checkbox' ? el.checked : el.hasAttribute('data-num') ? Number(el.value) : el.value;
  call('settings_set', { patch: { [el.dataset.k]: v } });
}));
document.querySelectorAll('input[name=files]').forEach((r) => r.addEventListener('change', () => {
  call('settings_set', { patch: { files: r.value } });
  toast(r.value === 'off' ? 'Файлы запрещены, страницы Max перезагружаются' : 'Файлы — только выбранные вами');
}));
$('#demo').addEventListener('change', (e) => call('demo_set', { on: e.target.checked }));
$('#close').addEventListener('click', () => call('close'));
$('#maxGo').addEventListener('click', () => call('max_profile'));
$('#add').addEventListener('click', () => call('account_add'));
$('#checkNow').addEventListener('click', () => { call('check_sleeping_now'); toast('Спящие аккаунты проверяются'); });
$('#check').addEventListener('click', () => call('update_check'));
$('#install').addEventListener('click', () => call('update_install'));
$('#appSettings').addEventListener('click', () => call('app_settings'));
$('#permMic button').addEventListener('click', () => call('request_permission', { kind: 'mic' }));
$('#permCam button').addEventListener('click', () => call('request_permission', { kind: 'camera' }));

window.hvState = (s) => { snap = s; render(); saveProblem(s.save_problem); emitAi('state', aiState()); };
window.hvOpened = (section) => {
  paletteFor = null;
  const isModule = ['ai', 'rp', 'in', 'all', 'bc'].includes(section);
  setMode(isModule ? section : '');
  if (isModule) section = '';
  page.classList.remove('enter');
  void page.offsetWidth;
  page.classList.add('enter');
  const target = section ? document.getElementById(section) : null;
  if (target) {
    target.scrollIntoView({ block: 'start' });
    target.classList.add('focus');
    setTimeout(() => target.classList.remove('focus'), 1600);
  } else {
    page.scrollTop = 0;
  }
};

try { snap = JSON.parse(native.state()); } catch (_) { snap = null; }
render();
