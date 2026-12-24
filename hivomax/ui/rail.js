// Account rail (Web A folders sidebar look, as in Hivogram). Talks to the app only via IPC;
// the Max pages themselves are native webviews to the right of it.
const { invoke } = window.__TAURI__.core;
const { listen, emit } = window.__TAURI__.event;

const list = document.getElementById('list');
const pill = document.getElementById('pill');
const upd = document.getElementById('update');
const settingsBtn = document.getElementById('settings');
const bcastBtn = document.getElementById('bcast');
const aiBtn = document.getElementById('aiBtn');
const rpBtn = document.getElementById('rpBtn');
const lockBtn = document.getElementById('lock');
const inBtn = document.getElementById('inBtn');
const chBtn = document.getElementById('chBtn');
const grpBtn = document.getElementById('grpBtn');
let snap = { accounts: [], active: null, panel_open: false };
let dragId = null;
let pendingReveal = null; // id of a tile moved with Alt+↑/↓: scroll it into view on the next render

document.querySelector('#add .f-icon').innerHTML = hvFamilyIcon('plus');
upd.querySelector('.f-icon').innerHTML = hvIcon('up');
settingsBtn.querySelector('.f-icon').innerHTML = hvFamilyIcon('settings');
bcastBtn.querySelector('.f-icon').innerHTML = hvFamilyIcon('broadcast');
aiBtn.querySelector('.f-icon').innerHTML = hvFamilyIcon('autoreply');
rpBtn.querySelector('.f-icon').innerHTML = hvFamilyIcon('repeat');
lockBtn.querySelector('.f-icon').innerHTML = hvFamilyIcon('lock');
inBtn.querySelector('.f-icon').innerHTML = hvFamilyIcon('inbox');
chBtn.querySelector('.f-icon').innerHTML = hvFamilyIcon('chats');
grpBtn.querySelector('.f-icon').innerHTML = hvFamilyIcon('folder');
document.querySelectorAll('.ripple').forEach(hvRipple);

function fmtTime(sec) {
  if (!sec) return '';
  const d = new Date(sec * 1000);
  return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

function tile(a) {
  const b = document.createElement('button');
  b.className = 'folder acct ripple';
  b.setAttribute('role', 'tab');
  b.dataset.id = a.id;
  b.draggable = true;
  const av = document.createElement('span');
  av.className = 'avatar';
  av.setAttribute('aria-hidden', 'true');
  av.style.setProperty('--c', a.color);
  av.textContent = hvInitials(a.name);
  av.dataset.len = [...av.textContent].length;
  const icon = document.createElement('span');
  icon.className = 'f-icon';
  icon.append(av);
  const title = document.createElement('span');
  title.className = 'f-title';
  title.setAttribute('aria-hidden', 'true');
  title.textContent = a.name;
  b.append(icon, title);
  hvRipple(b);
  b.addEventListener('click', () => invoke('account_select', { id: b.dataset.id }));
  b.addEventListener('contextmenu', (e) => { e.preventDefault(); invoke('account_menu', { id: b.dataset.id }); });
  b.addEventListener('dragstart', (e) => { dragId = b.dataset.id; b.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; });
  b.addEventListener('dragend', () => { dragId = null; b.classList.remove('dragging'); clearOver(); });
  b.addEventListener('dragover', (e) => {
    if (!dragId || dragId === b.dataset.id) return;
    e.preventDefault();
    clearOver();
    const r = b.getBoundingClientRect();
    b.classList.add(e.clientY > r.top + r.height / 2 ? 'over-after' : 'over');
  });
  b.addEventListener('drop', (e) => {
    e.preventDefault();
    if (!dragId) return;
    const ids = snap.accounts.map((x) => x.id).filter((x) => x !== dragId);
    let to = ids.indexOf(b.dataset.id);
    if (b.classList.contains('over-after')) to += 1;
    clearOver();
    invoke('account_move', { id: dragId, to });
  });
  return b;
}

function clearOver() { list.querySelectorAll('.over, .over-after').forEach((x) => x.classList.remove('over', 'over-after')); }

const unreadWord = (n) => (n % 10 === 1 && n % 100 !== 11 ? 'непрочитанное' : 'непрочитанных');

function update(b, a, i, n) {
  b.classList.toggle('active', a.id === snap.active && !snap.panel_open);
  b.classList.toggle('asleep', a.asleep && !a.checking);
  b.classList.toggle('checking', a.checking);
  b.querySelector('.avatar').style.setProperty('--c', a.color);
  const ini = hvInitials(a.name);
  b.querySelector('.avatar').firstChild.nodeValue = ini;
  b.querySelector('.avatar').dataset.len = [...ini].length;
  b.querySelector('.f-title').textContent = a.name;
  const state = a.checking ? 'Проверяется…' : a.asleep ? `Спит${a.checked_at ? ' · проверено в ' + fmtTime(a.checked_at) : ''}` : '';
  b.title = [a.name, a.unread ? `${a.unread} ${unreadWord(a.unread)}` : '', state, a.ai ? `Автоответы: ${a.ai.note}` : a.keep_awake && snap.settings?.sleep ? 'Не усыплять' : '', a.personal_only ? 'Только личные сообщения: счётчик и уведомления без групп' : '', a.net_now && a.net_now.kind === 'proxy' ? `Прокси: ${a.net_now.label}` : a.net_now && a.net_now.kind === 'wg' ? `WireGuard: ${a.net_now.label}` : '', 'Правый клик — меню · порядок: перетаскивание или Alt+↑/↓'].filter(Boolean).join('\n');
  if (a.max_name) b.title = b.title.replace(a.name, () => `${a.name}\nВ Max: ${a.max_name}`); // hvNumber: Max only
  b.setAttribute('aria-selected', String(b.classList.contains('active')));
  b.setAttribute('aria-posinset', String(i + 1));
  b.setAttribute('aria-setsize', String(n));
  b.setAttribute('aria-label', [a.name, a.unread ? `${a.unread} ${unreadWord(a.unread)}` : '', a.checking ? 'проверяется' : a.asleep ? 'спит' : '', a.ai ? (a.ai.paused ? 'автоответы на паузе' : 'автоответы включены') : a.keep_awake && snap.settings?.sleep ? 'не усыплять' : ''].filter(Boolean).join(', '));
  const icon = b.querySelector('.f-icon');
  let badge = icon.querySelector('.badge:not(.leaving)');
  if (a.unread) {
    if (!badge) { badge = document.createElement('span'); badge.className = 'badge'; badge.setAttribute('aria-hidden', 'true'); icon.append(badge); }
    const text = a.unread > 99 ? '99+' : String(a.unread);
    // a changed count bumps once, so new messages are noticed without a full re-pop
    if (badge.textContent && badge.textContent !== text && !hvReduced()) {
      badge.animate([{ scale: '1' }, { scale: '1.22' }, { scale: '1' }], { duration: 260, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' });
    }
    badge.classList.toggle('wide', a.unread > 99);
    badge.textContent = text;
  } else popOut(badge);
  let moon = icon.querySelector('.mark.moon:not(.leaving)');
  if (a.asleep && !a.checking) {
    if (!moon) { moon = document.createElement('span'); moon.className = 'mark moon'; moon.setAttribute('aria-hidden', 'true'); moon.innerHTML = hvIcon('moon'); icon.append(moon); }
  } else popOut(moon);
  let pin = icon.querySelector('.mark.pin:not(.leaving)');
  if (a.keep_awake && snap.settings?.sleep && !a.ai) {
    if (!pin) { pin = document.createElement('span'); pin.className = 'mark pin'; pin.setAttribute('aria-hidden', 'true'); pin.innerHTML = hvIcon('bolt'); icon.append(pin); }
  } else popOut(pin);
  // the AI auto-reply answers here (the account stays awake for it); grey while paused
  let bot = icon.querySelector('.mark.ai:not(.leaving)');
  if (a.ai) {
    if (!bot) { bot = document.createElement('span'); bot.className = 'mark ai'; bot.setAttribute('aria-hidden', 'true'); bot.innerHTML = hvIcon('bot'); icon.append(bot); }
    bot.classList.toggle('paused', !!a.ai.paused);
  } else popOut(bot);
}

// badges and marks shrink away instead of vanishing
function popOut(el) {
  if (!el || el.classList.contains('leaving')) return;
  hvLeave(el, 'leaving', 200).then(() => el.remove());
}

// «Кнопки на полосе»: a module button can be hidden (right click, or Настройки → Кнопки на полосе)
const railButtons = [[inBtn, 'rail_inbox'], [chBtn, 'rail_chats'], [bcastBtn, 'rail_bcast'], [aiBtn, 'rail_ai'], [rpBtn, 'rail_repeat']];
railButtons.forEach(([b, key]) => b.addEventListener('contextmenu', (e) => { e.preventDefault(); e.stopPropagation(); invoke('rail_button_menu', { key }); }));
function renderRailButtons() {
  const s = snap.settings || {};
  railButtons.forEach(([b, key]) => { b.hidden = s[key] === false; });
  document.querySelector('.divider.top').hidden = railButtons.every(([b]) => b.hidden); // no line over nothing
}

// «Группы»: the picked group leaves only its accounts on the rail; the tile says which and opens the menu (main.rs)
const group = () => (snap.groups && snap.groups.list.find((g) => g.id === snap.groups.current)) || null;
function shown() {
  const g = group();
  return g ? snap.accounts.filter((a) => g.accounts.includes(a.id)) : snap.accounts;
}
grpBtn.addEventListener('click', () => invoke('groups_menu'));
grpBtn.addEventListener('contextmenu', (e) => { e.preventDefault(); invoke('groups_menu'); });
function renderGroup() {
  const g = group();
  grpBtn.hidden = !(snap.groups && snap.groups.list.length);
  grpBtn.classList.toggle('on', !!g);
  grpBtn.style.setProperty('--c', g ? g.color : '');
  grpBtn.querySelector('.f-title').textContent = g ? g.name : 'Группы';
  // what waits unread in the accounts the group leaves out
  const rest = g ? snap.accounts.filter((a) => !g.accounts.includes(a.id)).reduce((n, a) => n + a.unread, 0) : 0;
  grpBtn.classList.toggle('rest', rest > 0);
  grpBtn.title = g ? `Группа ${hvQ(g.name)}: показаны только её аккаунты${rest ? `\nВ остальных: ${rest} ${unreadWord(rest)}` : ''}` : 'Группы аккаунтов: что показывать на полосе';
  grpBtn.setAttribute('aria-label', grpBtn.title.replace('\n', '. '));
}

function render() {
  renderRailButtons();
  renderGroup();
  const accounts = shown();
  // keep existing tiles (no re-animation), add new, drop removed, reorder
  const focused = document.activeElement;
  const tilesNow = () => [...list.querySelectorAll('.acct:not(.leaving)')];
  const slide = hvFlip(tilesNow); // reordered tiles glide to their new places
  const have = new Map(tilesNow().map((el) => [el.dataset.id, el]));
  let prev = pill;
  for (const [i, a] of accounts.entries()) {
    let b = have.get(a.id);
    if (!b) b = tile(a);
    have.delete(a.id);
    if (prev.nextSibling !== b) prev.after(b);
    update(b, a, i, accounts.length);
    prev = b;
  }
  // a removed account's tile shrinks away, then the tiles below move up
  have.forEach((el) => {
    el.classList.add('leaving');
    el.inert = true;
    hvLeave(el, 'leaving', 260).then(() => { const up = hvFlip(tilesNow); el.remove(); up(); movePill(); });
  });
  slide();
  // moving a node in the DOM drops its focus: give it back (keyboard reorder keeps the tile focused)
  if (focused?.classList?.contains('acct') && focused.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true });
  // only a keyboard reorder reveals the tile: ordinary pushes (unread etc.) must not pull a wheel-scrolled list back
  if (pendingReveal && focused?.dataset?.id === pendingReveal) { focused.scrollIntoView({ block: 'nearest' }); pendingReveal = null; updateFade(); }
  // roving tabindex: one Tab stop for the whole list (focused tile, else active, else first)
  const tiles = tilesNow();
  const cur = tiles.find((t) => t === document.activeElement) || tiles.find((t) => t.dataset.id === snap.active) || tiles[0];
  tiles.forEach((t) => { t.tabIndex = t === cur ? 0 : -1; });
  const inSettings = snap.panel_open && !snap.panel_broadcast && !snap.panel_ai && !snap.panel_repeat && !snap.panel_inbox;
  const inBcast = snap.panel_open && !!snap.panel_broadcast;
  const inAi = snap.panel_open && !!snap.panel_ai;
  settingsBtn.classList.toggle('active', inSettings);
  settingsBtn.setAttribute('aria-pressed', String(inSettings));
  bcastBtn.classList.toggle('active', inBcast);
  bcastBtn.setAttribute('aria-pressed', String(inBcast));
  bcastBtn.classList.toggle('live', !!snap.broadcasting);
  bcastBtn.title = snap.broadcasting ? 'Рассылка — идёт отправка' : 'Рассылка';
  bcastBtn.setAttribute('aria-label', bcastBtn.title);
  // «Автоответы»: a small dot — green while the bot answers somewhere, grey when all its accounts are paused
  aiBtn.classList.toggle('active', inAi);
  aiBtn.setAttribute('aria-pressed', String(inAi));
  const bots = snap.accounts.filter((a) => a.ai);
  const aiState = !bots.length ? 'off' : bots.some((a) => !a.ai.paused) ? 'on' : 'paused';
  aiBtn.dataset.state = aiState;
  aiBtn.title = { off: 'Автоответы — выключены', on: `Автоответы — отвечают (${bots.filter((a) => !a.ai.paused).length})`, paused: 'Автоответы — на паузе' }[aiState];
  aiBtn.setAttribute('aria-label', aiBtn.title);
  // «Повтор»: green dot while auto-repeat is on, a count of chats waiting for their repeat
  const inRp = snap.panel_open && !!snap.panel_repeat;
  rpBtn.classList.toggle('active', inRp);
  rpBtn.setAttribute('aria-pressed', String(inRp));
  const rp = snap.repeat || { on: false, waiting: 0 };
  rpBtn.dataset.state = rp.on ? 'on' : 'off';
  rpBtn.title = rp.on ? `Автоповтор — включён, ждут повтора: ${rp.waiting}` : 'Автоповтор — выключен';
  rpBtn.setAttribute('aria-label', rpBtn.title);
  // «Входящие»: how many chats in all loaded accounts wait unread
  const inIn = snap.panel_open && !!snap.panel_inbox && !snap.panel_all;
  inBtn.classList.toggle('active', inIn);
  inBtn.setAttribute('aria-pressed', String(inIn));
  // «Все чаты»: the same page with every chat of the loaded accounts
  const inAll = snap.panel_open && !!snap.panel_inbox && !!snap.panel_all;
  chBtn.classList.toggle('active', inAll);
  chBtn.setAttribute('aria-pressed', String(inAll));
  const inN = snap.inbox_unread || 0;
  let inBadge = inBtn.querySelector('.badge:not(.leaving)');
  if (inN && !inBadge) { inBadge = document.createElement('span'); inBadge.className = 'badge'; inBadge.setAttribute('aria-hidden', 'true'); inBtn.querySelector('.f-icon').append(inBadge); }
  if (inBadge) {
    if (inN) {
      const text = inN > 99 ? '99+' : String(inN);
      // as on the account tiles: a changed count bumps once, the last one shrinks away
      if (inBadge.textContent && inBadge.textContent !== text && !hvReduced()) inBadge.animate([{ scale: '1' }, { scale: '1.22' }, { scale: '1' }], { duration: 260, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' });
      inBadge.textContent = text; inBadge.classList.toggle('wide', inN > 99);
    } else popOut(inBadge);
  }
  inBtn.title = inN ? `Входящие — непрочитанных чатов: ${inN}` : 'Входящие';
  inBtn.setAttribute('aria-label', inBtn.title);
  settingsBtn.setAttribute('aria-disabled', String(snap.panel_open && !snap.accounts.length));
  document.getElementById('add').classList.toggle('cta', !snap.accounts.length);
  lockBtn.hidden = !(snap.lock && snap.lock.on); // «Блокировка»: only with a password set
  const u = snap.update;
  if (u && upd.hidden && !hvReduced()) upd.animate([{ opacity: 0, scale: '0.6' }, { opacity: 1, scale: '1' }], { duration: 260, easing: 'cubic-bezier(0.25, 1, 0.5, 1)' });
  upd.hidden = !u;
  if (u && !installBusy) {
    upd.title = `Установить ${u.version} (сборка ${u.build})`;
    upd.setAttribute('aria-label', `Установить обновление ${u.version}`);
  }
  movePill();
}

let pillFor = null;
// The same pill on the rail's sections (Входящие, Все чаты, Рассылка, Автоответы, Автоповтор, the gear): it slides
// from one to the next like Hivogram's rail, instead of each button lighting up on its own
const fpill = document.getElementById('fpill');
function moveFeaturePill() {
  const act = document.querySelector('.rail > .folder.active');
  if (!act) { fpill.classList.remove('on'); return; }
  const first = !fpill.classList.contains('on');
  if (first) fpill.style.transition = 'none'; // appearing: in place, only the fade
  fpill.style.height = act.offsetHeight + 'px';
  fpill.style.transform = `translateY(${act.offsetTop}px)`;
  if (first) { void fpill.offsetWidth; fpill.style.transition = ''; }
  fpill.classList.add('on');
}

function movePill() {
  moveFeaturePill();
  const act = list.querySelector('.acct.active');
  updateFade();
  if (!act) { pill.classList.remove('on'); pillFor = null; return; }
  if (act.dataset.id !== pillFor) { pillFor = act.dataset.id; act.scrollIntoView({ block: 'nearest' }); }
  pill.style.height = act.offsetHeight + 'px';
  pill.style.transform = `translateY(${act.offsetTop}px)`;
  pill.classList.add('on');
}

const moreAbove = document.getElementById('moreAbove');
const moreBelow = document.getElementById('moreBelow');
moreAbove.innerHTML = hvIcon('up');
moreBelow.innerHTML = hvIcon('down');
let unreadAbove = null, unreadBelow = null;
function updateFade() {
  list.classList.toggle('more-below', list.scrollTop + list.clientHeight < list.scrollHeight - 1);
  list.classList.toggle('more-above', list.scrollTop > 0);
  // unread accounts scrolled (mostly) out of view: show a chip at that edge so the counts are never lost
  const r = list.getBoundingClientRect();
  let above = null, below = null, aboveAsleep = true, belowAsleep = true;
  for (const t of list.querySelectorAll('.acct')) {
    if (!t.querySelector('.badge')) continue;
    const b = t.getBoundingClientRect();
    const asleep = t.classList.contains('asleep');
    if (b.top + 24 < r.top) { above = t; aboveAsleep &&= asleep; }
    if (b.bottom - 24 > r.bottom) { if (!below) below = t; belowAsleep &&= asleep; }
  }
  unreadAbove = above; unreadBelow = below;
  // clear band under each chip, so it sits on plain rail background, not on a half-faded tile
  list.classList.toggle('chip-below', !!below);
  list.classList.toggle('chip-above', !!above);
  moreAbove.hidden = !above; moreAbove.classList.toggle('muted', !!above && aboveAsleep);
  moreBelow.hidden = !below; moreBelow.classList.toggle('muted', !!below && belowAsleep);
}
list.addEventListener('scroll', updateFade, { passive: true });
const reveal = (t) => t?.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
for (const chip of [moreAbove, moreBelow]) chip.addEventListener('mousedown', (e) => e.preventDefault()); // don't take focus
moreAbove.addEventListener('click', () => reveal(unreadAbove));
moreBelow.addEventListener('click', () => reveal(unreadBelow));
// arrows move focus only (manual activation: selecting would wake the account)
list.addEventListener('keydown', (e) => {
  const tiles = [...list.querySelectorAll('.acct:not(.leaving)')];
  const i = tiles.indexOf(document.activeElement);
  if (i < 0 || !tiles.length) return;
  // Alt+Up/Down reorders: the keyboard path when 'Выше'/'Ниже' are hidden in a narrow settings pane
  if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    e.preventDefault();
    const id = tiles[i].dataset.id;
    // to the place of the next tile on the rail: a group may hide the accounts between them
    const near = tiles[i + (e.key === 'ArrowUp' ? -1 : 1)];
    if (near) { pendingReveal = id; invoke('account_move', { id, to: snap.accounts.findIndex((x) => x.id === near.dataset.id) }); }
    return;
  }
  let j;
  if (e.key === 'ArrowDown') j = (i + 1) % tiles.length;
  else if (e.key === 'ArrowUp') j = (i - 1 + tiles.length) % tiles.length;
  else if (e.key === 'Home') j = 0;
  else if (e.key === 'End') j = tiles.length - 1;
  else return;
  e.preventDefault();
  tiles.forEach((t) => { t.tabIndex = t === tiles[j] ? 0 : -1; });
  tiles[j].focus();
  tiles[j].scrollIntoView({ block: 'nearest' });
});

// errors and dialogs open in the settings panel: the strip is too narrow for them
const say = (intent) => invoke('panel_open', { intent }).catch(() => {});
// a new account: name and network (proxy, WireGuard) first, in the panel, before Max's sign-in
document.getElementById('add').addEventListener('click', () => say('add'));
lockBtn.addEventListener('click', () => invoke('lock_now'));
settingsBtn.addEventListener('click', () => {
  // with no accounts the settings panel is the empty screen: closing it would leave a blank pane
  if (snap.panel_open && !snap.accounts.length) return;
  invoke(snap.panel_open && !snap.panel_broadcast && !snap.panel_ai && !snap.panel_repeat && !snap.panel_inbox ? 'panel_close' : 'panel_open', {});
});
bcastBtn.addEventListener('click', () => {
  if (snap.panel_open && snap.panel_broadcast) {
    if (snap.accounts.length) invoke('panel_close');
    else invoke('panel_open', {});
    return;
  }
  invoke('broadcast_open');
});
aiBtn.addEventListener('click', () => {
  if (snap.panel_open && snap.panel_ai) {
    if (snap.accounts.length) invoke('panel_close');
    else invoke('panel_open', {});
    return;
  }
  invoke('ai_open');
});
chBtn.addEventListener('click', () => {
  if (snap.panel_open && snap.panel_inbox && snap.panel_all) {
    if (snap.accounts.length) invoke('panel_close');
    else invoke('panel_open', {});
    return;
  }
  invoke('chats_open');
});
inBtn.addEventListener('click', () => {
  if (snap.panel_open && snap.panel_inbox && !snap.panel_all) {
    if (snap.accounts.length) invoke('panel_close');
    else invoke('panel_open', {});
    return;
  }
  invoke('inbox_open');
});
rpBtn.addEventListener('click', () => {
  if (snap.panel_open && snap.panel_repeat) {
    if (snap.accounts.length) invoke('panel_close');
    else invoke('panel_open', {});
    return;
  }
  invoke('repeat_open');
});
// The download state is shared with the settings page through the 'install-busy' event,
// so both controls agree and the update cannot be started twice.
let installBusy = false;
function setInstallBusy(on) {
  installBusy = !!on;
  if (installBusy) upd.setAttribute('aria-disabled', 'true'); else upd.removeAttribute('aria-disabled');
  upd.querySelector('.f-title').textContent = installBusy ? 'Загрузка…' : 'Установить';
  upd.setAttribute('aria-label', installBusy ? 'Загрузка обновления…' : snap.update ? `Установить обновление ${snap.update.version}` : 'Установить обновление');
  if (installBusy) upd.setAttribute('aria-busy', 'true'); else upd.removeAttribute('aria-busy');
  upd.title = installBusy ? 'Загрузка обновления…'
    : snap.update ? `Установить ${snap.update.version} (сборка ${snap.update.build})` : '';
}
// the install dialog and progress live in the settings panel (it tells this tile through 'install-busy')
upd.addEventListener('click', () => {
  if (installBusy || !snap.update) return;
  say('install');
});
// the update tile pulses 3 times only; returning to the window reminds again, at most once an hour
let lastPulse = Date.now();
window.addEventListener('focus', () => {
  if (upd.hidden || installBusy || Date.now() - lastPulse < 3600e3) return;
  lastPulse = Date.now();
  upd.classList.toggle('again'); // switching the animation name restarts it
});
document.addEventListener('contextmenu', (e) => e.preventDefault());
window.addEventListener('resize', movePill);

listen('state', (e) => {
  const had = snap.accounts.length;
  snap = e.payload;
  render();
  // the last account was removed from the rail menu: show the settings empty screen, not a blank pane
  if (had && !snap.accounts.length && !snap.panel_open) invoke('panel_open', {});
});
listen('install-busy', (e) => setInstallBusy(e.payload));
listen('update-progress', (e) => {
  const { done, total } = e.payload;
  if (installBusy && total) upd.querySelector('.f-title').textContent = `${Math.min(100, Math.floor((done / total) * 100))}\u00a0%`;
});
listen('notice', (e) => { if (!snap.panel_open) say('notice:' + String(e.payload).replace('«Обновить»', '«Установить»')); });
listen('menu', ({ payload: { action, id } }) => {
  if (action === 'remove' && snap.accounts.some((x) => x.id === id)) say('remove:' + id);
});

invoke('state_get').then((s) => {
  snap = s;
  render();
  // first start: the welcome screen (in the settings panel) instead of an «Аккаунт 1» made without asking
  if (!snap.accounts.length && !snap.panel_open) invoke('panel_open', {});
});

// Ctrl+K in the rail: the account finder opens in the panel (the rail is too narrow for it)
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === 'KeyK') { e.preventDefault(); invoke('panel_open', { intent: 'switch' }); }
}, true);
