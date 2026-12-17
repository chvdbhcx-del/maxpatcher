const SETS = [
  { chats: [['Отдел продаж','Счёт отправил, ждём оплату',3,'#e5574d'],['Марина Л.','Созвон в 15:00?',1,'#7b61ff'],['Склад','Поставка пришла',0,'#22b07d'],['Логистика','Машина будет к 11',0,'#2a9df4'],['Бухгалтерия','Акты подписаны',0,'#d1499b'],['Игорь','👍',0,'#00a7b5']],
    talk: [['Добрый день! Счёт за ноябрь готов?',0,'10:02'],['Да, отправил на почту, продублирую сюда',1,'10:05'],['Отлично, спасибо',0,'10:06'],['Счёт отправил, ждём оплату',1,'10:07']] },
  { chats: [['Мама','Купи хлеба по дороге',2,'#f7891f'],['Семья','Фото с выходных 📷',5,'#22b07d'],['Аня','Завтра в кино?',0,'#7b61ff'],['Дом 12, подъезд 3','Отключат воду в среду',0,'#8a6a4f'],['Тренер','Тренировка в 19:00',0,'#2a9df4']],
    talk: [['Ты сегодня поздно?',0,'17:40'],['Часов в 8 буду',1,'17:42'],['Купи хлеба по дороге',0,'17:43']] },
  // a chat: [name, last message, unread, colour, its own messages?, header subtitle?]
  { chats: [['Клиенты VIP','Новый заказ #1042',4,'#e5574d',null,'12 участников'],['Ирина Соколова','Здравствуйте! Сколько стоит доставка по городу?',1,'#00a7b5',[['Добрый день! Есть ли у вас саженцы яблони?',0,'вчера'],['Да, предзаказ открыт, саженцы придут в апреле.',1,'вчера'],['Здравствуйте! Сколько стоит доставка по городу?',0,'14:31']],'в сети'],['Поддержка','Тикет закрыт',0,'#00a7b5'],['Олег Р.','Скинь прайс',1,'#7b61ff'],['Рассылка','Отправлено 120 из 120',0,'#22b07d']],
    talk: [['Здравствуйте, можно оформить заказ?',0,'12:10'],['Конечно, что нужно?',1,'12:11'],['Новый заказ #1042',0,'12:15']] },
];
const id = location.hash.slice(1) || '0';
let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
const set = SETS[h % SETS.length];
const ini = (n) => n.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();
const list = document.getElementById('list');
set.chats.forEach(([n, m, c, col], i) => {
  const el = document.createElement('div');
  el.className = 'chat' + (i === 0 ? ' on' : '');
  el.innerHTML = `<div class="av">${ini(n)}</div><div class="mid"><div class="row"><span class="nm"></span><span class="tm">${['10:07','09:51','вчера','вчера','пн','вс'][i] || 'вс'}</span></div><div class="row"><span class="msg"></span>${c ? `<span class="cnt">${c}</span>` : ''}</div></div>`;
  el.querySelector('.av').style.background = col;
  el.querySelector('.nm').textContent = n; el.querySelector('.msg').textContent = m;
  list.append(el);
});
const [n0, , , c0, , sub0] = set.chats[0];
document.getElementById('head').innerHTML = `<div class="av">${ini(n0)}</div><div><b></b><small>${sub0 || 'в сети'}</small></div>`;
document.querySelector('#head b').textContent = n0;
document.querySelector('#head .av').style.background = c0;
const msgs = document.getElementById('msgs');
// Messages use web.max.ru's class names (messageWrapper, sticker, actionsMenu, modal…), so the
// motion layer (motion.js) animates this page exactly as it animates Max.
function message(t, me, tm, sticker = false) {
  const w = document.createElement('div'); w.className = 'messageWrapper' + (me ? ' messageWrapper--out' : '');
  const b = document.createElement('div'); b.className = 'b' + (me ? ' me' : '');
  if (sticker) { b.className = 'sticker'; b.textContent = t; } else { b.textContent = t; const i = document.createElement('i'); i.textContent = tm; b.append(i); }
  w.append(b); msgs.append(w);
  return w;
}
const showChat = (i = 0) => { msgs.textContent = ''; for (const [t, me, tm] of set.chats[i][4] || set.talk) message(t, me, tm); };
showChat();
const clock = () => new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
const input = document.getElementById('input');
// the message field is a contenteditable textbox, like Max's (Lexical)
function send() { const t = input.innerText.trim(); if (!t) return; input.textContent = ''; message(t, 1, clock()); }
document.getElementById('send').addEventListener('click', send);
input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
input.addEventListener('paste', (e) => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); });
let menu = null;
const closeMenu = () => { menu?.remove(); menu = null; };
document.getElementById('emoji').addEventListener('click', (e) => {
  e.stopPropagation();
  if (menu) return closeMenu();
  menu = document.createElement('div'); menu.className = 'emojisMenu';
  for (const em of ['👍', '❤️', '😂', '🔥', '🎉', '😮', '🙏', '👏', '😎', '🤝', '✅', '🚀']) {
    const b = document.createElement('button'); b.textContent = em;
    b.addEventListener('click', () => { closeMenu(); message(em, 1, clock(), true); });
    menu.append(b);
  }
  document.body.append(menu);
});
msgs.addEventListener('contextmenu', (e) => {
  const w = e.target.closest('.messageWrapper'); if (!w) return;
  e.preventDefault(); closeMenu();
  menu = document.createElement('div'); menu.className = 'actionsMenu';
  const items = [['Ответить', () => {}], ['Переслать', () => {}], ['Выделить', () => w.classList.toggle('messageWrapper--selection')], ['Удалить', () => confirmDelete(w), true]];
  for (const [label, act, danger] of items) {
    const b = document.createElement('button'); b.className = 'actionsMenuItem' + (danger ? ' actionsMenuItem--danger' : ''); b.textContent = label;
    b.addEventListener('click', () => { closeMenu(); act(); });
    menu.append(b);
  }
  document.body.append(menu);
  menu.style.left = Math.min(e.clientX, innerWidth - menu.offsetWidth - 8) + 'px';
  menu.style.top = Math.min(e.clientY, innerHeight - menu.offsetHeight - 8) + 'px';
});
function confirmDelete(w) {
  const bd = document.createElement('div'); bd.className = 'backdrop';
  bd.innerHTML = '<div class="modal" role="dialog" aria-label="Удалить сообщение"><b>Удалить сообщение?</b><p>Сообщение удалится у всех участников чата.</p><div class="modalActions"><button>Отмена</button><button class="actionsMenuItem--danger">Удалить</button></div></div>';
  const [no, yes] = bd.querySelectorAll('button');
  no.addEventListener('click', () => bd.remove());
  yes.addEventListener('click', () => { bd.remove(); w.remove(); });
  document.body.append(bd);
}
document.addEventListener('click', (e) => { if (menu && !menu.contains(e.target)) closeMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeMenu(); document.querySelector('.backdrop')?.remove(); } });
// another chat: the chat pane slides in, as in Max
list.addEventListener('click', (e) => {
  const c = e.target.closest('.chat'); if (!c || c.classList.contains('on')) return;
  list.querySelector('.chat.on')?.classList.remove('on'); c.classList.add('on');
  const i = [...list.children].indexOf(c);
  const [n, , , col, , sub] = set.chats[i];
  c.querySelector('.cnt')?.remove();
  document.querySelector('#head small').textContent = sub || 'в сети';
  document.querySelector('#head b').textContent = n; document.querySelector('#head .av').textContent = ini(n); document.querySelector('#head .av').style.background = col;
  history.pushState(null, '', '?chat=' + i + location.hash);
  showChat(i);
});
document.querySelector('main').classList.add('openedChat');
const unread = set.chats.reduce((s, c) => s + c[2], 0);
document.title = unread ? `(${unread}) Демо` : 'Демо';
