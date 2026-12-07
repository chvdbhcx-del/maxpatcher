// Hivo Max's own microphone / camera prompt above the Max page (main.rs: ask_push / ask_answer).
// One request at a time; the rest wait in a queue («ещё N»).
const { invoke } = window.__TAURI__.core;
const { listen } = window.__TAURI__.event;
const $ = (s) => document.getElementById(s);

let asks = [];
let shown = null;
let busy = false;

const WHAT = { mic: 'микрофону', camera: 'камере' };
const WHAT_NOM = { mic: 'Микрофон', camera: 'Камера' };
const BLOCKED = { mic: 'запрещён', camera: 'запрещена' };

document.querySelectorAll('.ripple').forEach(hvRipple);

function render() {
  const a = asks[0];
  if (!a) return;
  if (shown && shown.id === a.id && !busy) { more(); return; }
  shown = a;
  busy = false;
  $('ask').classList.remove('done');
  const av = $('av');
  av.style.setProperty('--c', a.color || '#707579');
  av.textContent = hvInitials(a.name || '?');
  av.dataset.len = [...av.textContent].length;
  $('dev').innerHTML = hvIcon(a.device === 'camera' ? 'camera' : 'mic');
  $('dev').classList.toggle('off', a.blocked || a.system);
  $('settings').hidden = !!a.system;
  if (a.system) {
    $('title').textContent = `Windows не даёт доступ к ${WHAT[a.device]}`;
    $('sub').textContent = `${hvQ(a.name)} · в Hivo Max разрешено`;
    $('text').textContent = a.device === 'mic'
      ? 'Включите «Доступ к микрофону» и «Разрешить классическим приложениям доступ к микрофону» в параметрах Windows. Если микрофон занят другой программой — закройте её.'
      : 'Включите «Доступ к камере» и «Разрешить классическим приложениям доступ к камере» в параметрах Windows. Если камера занята другой программой — закройте её.';
    $('rememberRow').hidden = true;
    $('deny').textContent = 'Закрыть';
    $('allow').textContent = 'Открыть параметры';
  } else if (a.blocked) {
    $('title').textContent = `${WHAT_NOM[a.device]} ${BLOCKED[a.device]} для ${hvQ(a.name)}`;
    $('sub').textContent = 'Max просил доступ для звонка';
    $('text').textContent = a.device === 'mic'
      ? 'Собеседник вас не услышит. Разрешите микрофон и начните звонок ещё раз.'
      : 'Собеседник вас не увидит. Разрешите камеру и включите её в звонке ещё раз.';
    $('rememberRow').hidden = true;
    $('deny').textContent = 'Закрыть';
  } else {
    $('title').textContent = `${hvQ(a.name)} просит доступ к ${WHAT[a.device]}`;
    $('sub').textContent = 'web.max.ru · для звонка';
    $('text').textContent = a.device === 'mic'
      ? 'Нужен, чтобы собеседник слышал вас в звонке Max.'
      : 'Нужна для видеозвонка Max. Без неё звонок будет только со звуком.';
    $('rememberRow').hidden = false;
    $('remember').checked = true;
    $('deny').textContent = 'Запретить';
  }
  if (!a.system) $('allow').textContent = 'Разрешить';
  $('deny').setAttribute('aria-label', a.blocked || a.system ? 'Закрыть подсказку' : `Запретить доступ к ${WHAT[a.device]}`);
  $('allow').setAttribute('aria-label', a.system ? 'Открыть параметры Windows' : `Разрешить доступ к ${WHAT[a.device]}`);
  more();
  $('allow').focus();
}

function more() {
  const n = asks.length - 1;
  $('more').hidden = n < 1;
  $('more').textContent = n > 0 ? `ещё ${n}` : '';
}

async function answer(allow) {
  const a = shown;
  if (!a || busy) return;
  busy = true;
  if (a.system) {
    if (allow) invoke('privacy_open', { device: a.device }).catch(() => {});
    try { await invoke('ask_answer', { id: a.id, allow: false, remember: false }); } catch (_) {}
    return;
  }
  if (a.blocked && allow) {
    // the page refused already: say what to do next before the hint goes away
    $('ask').classList.add('done');
    $('text').textContent = `Готово: ${WHAT_NOM[a.device].toLowerCase()} разрешён${a.device === 'camera' ? 'а' : ''} для ${hvQ(a.name)}. Начните звонок ещё раз.`;
    $('rememberRow').hidden = true;
    await new Promise((r) => setTimeout(r, 1800));
  }
  try { await invoke('ask_answer', { id: a.id, allow, remember: a.blocked || $('remember').checked }); } catch (_) {}
}

$('allow').addEventListener('click', () => answer(true));
$('deny').addEventListener('click', () => answer(false));
$('settings').addEventListener('click', () => invoke('ask_settings'));
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') answer(false); });

listen('asks', (e) => { asks = e.payload || []; if (!asks.find((x) => shown && x.id === shown.id)) busy = false; render(); });
invoke('ask_list').then((l) => { asks = l || []; render(); });
