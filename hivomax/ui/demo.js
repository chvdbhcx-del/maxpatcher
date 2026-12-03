const SETS = [
  { chats: [['Отдел продаж','Счёт отправил, ждём оплату',3,'#e5574d'],['Марина Л.','Созвон в 15:00?',1,'#7b61ff'],['Склад','Поставка пришла',0,'#22b07d'],['Логистика','Машина будет к 11',0,'#2a9df4'],['Бухгалтерия','Акты подписаны',0,'#d1499b'],['Игорь','👍',0,'#00a7b5']],
    talk: [['Добрый день! Счёт за ноябрь готов?',0,'10:02'],['Да, отправил на почту, продублирую сюда',1,'10:05'],['Отлично, спасибо',0,'10:06'],['Счёт отправил, ждём оплату',1,'10:07']] },
  { chats: [['Мама','Купи хлеба по дороге',2,'#f7891f'],['Семья','Фото с выходных 📷',5,'#22b07d'],['Аня','Завтра в кино?',0,'#7b61ff'],['Дом 12, подъезд 3','Отключат воду в среду',0,'#8a6a4f'],['Тренер','Тренировка в 19:00',0,'#2a9df4']],
    talk: [['Ты сегодня поздно?',0,'17:40'],['Часов в 8 буду',1,'17:42'],['Купи хлеба по дороге',0,'17:43']] },
  { chats: [['Клиенты VIP','Новый заказ #1042',4,'#e5574d'],['Поддержка','Тикет закрыт',0,'#00a7b5'],['Олег Р.','Скинь прайс',1,'#7b61ff'],['Рассылка','Отправлено 120 из 120',0,'#22b07d']],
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
const [n0, , , c0] = set.chats[0];
document.getElementById('head').innerHTML = `<div class="av">${ini(n0)}</div><div><b></b><small>в сети</small></div>`;
document.querySelector('#head b').textContent = n0;
document.querySelector('#head .av').style.background = c0;
const msgs = document.getElementById('msgs');
for (const [t, me, tm] of set.talk) {
  const b = document.createElement('div'); b.className = 'b' + (me ? ' me' : '');
  b.textContent = t; const i = document.createElement('i'); i.textContent = tm; b.append(i); msgs.append(b);
}
const unread = set.chats.reduce((s, c) => s + c[2], 0);
document.title = unread ? `(${unread}) Демо` : 'Демо';
