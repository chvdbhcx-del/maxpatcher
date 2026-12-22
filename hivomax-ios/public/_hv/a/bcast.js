// Hivo Max для iPhone: «Рассылка по базе» — как в Windows-версии (hivomax/src/broadcast.rs).
// Одно сообщение каждому человеку из списка номеров (люди, которые сами обращались и согласились
// получать сообщения), с ваших аккаунтов, медленно и с лимитами: пауза между сообщениями, лимит
// в час и в сутки, сначала пробная партия. Каждый номер получает одно сообщение, никогда второе
// (список отправленных хранится между рассылками). Рассылка сама останавливается на ошибках.
//
// Нарочно нет: смены и ротации номеров, автоматического перефразирования текста, чтобы обойти
// фильтры, добавления людей в контакты. Варианты текста пишете вы сами.
//
// iPhone: отправка идёт, пока Hivo Max открыт. Сообщение отправляется через данные Max
// (window.__hvBot.sendTo в app.js), чат на экране не открывается. Фото и файлы лежат в базе этого iPhone (hv-bcast).
(function () {
  "use strict";
  var H = window.__hvShell;
  if (!H) return;
  var S = H.S, esc = H.esc;
  var KEY = "hv.bcast";
  var MAX = 5000, NOT_FOUND_STOP = 5, COOLDOWN = 24 * 3600000;
  var ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18 11v2h4v-2h-4zm-2 6.61c.96.71 2.21 1.65 3.2 2.39.4-.53.8-1.07 1.2-1.6-.99-.74-2.24-1.68-3.2-2.4-.4.54-.8 1.08-1.2 1.61zM20.4 5.6c-.4-.53-.8-1.07-1.2-1.6-.99.74-2.24 1.68-3.2 2.4.4.53.8 1.07 1.2 1.6.96-.72 2.21-1.65 3.2-2.4zM4 9c-1.1 0-2 .9-2 2v2c0 1.1.9 2 2 2h1v4h2v-4h1l5 3V6L8 9H4zm11.5 3c0-1.33-.58-2.53-1.5-3.35v6.69c.92-.81 1.5-2.01 1.5-3.34z"/></svg>';
  var DEF_LIMITS = { pmin: 35, pmax: 60, hour: 2, day: 20, trial: 3, errs: 3, photos: 1 }; // минуты; ~3–4 новых чата за 2–3 часа с аккаунта
  var STATUS = { pending: ["в очереди", "mute"], sent: ["отправлено", "ok"], not_found: ["нет в Max", "bad"], failed: ["не отправлено", "bad"], unknown: ["проверить вручную", "hand"] };
  var PHASE = {
    draft: "Не запущена. Сначала — пробная партия.",
    trial: "Идёт пробная партия…",
    trial_done: "Пробная партия отправлена. Откройте эти чаты в аккаунтах, проверьте, как выглядят сообщения, и продолжайте.",
    running: "Идёт рассылка…",
    paused: "Остановлена.",
    done: "Готово: очередь пуста.",
  };

  function load() {
    var s = null;
    try { s = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
    s = s && typeof s === "object" ? s : {};
    s.text = s.text || "";
    s.list = Array.isArray(s.list) ? s.list : [];
    s.accounts = Array.isArray(s.accounts) ? s.accounts : [];
    s.limits = Object.assign({}, DEF_LIMITS, s.limits);
    s.phase = s.phase || "draft";
    s.stop = s.stop || "";
    s.trialLeft = s.trialLeft || 0;
    s.done = s.done || {};
    s.log = s.log || {};
    s.next = s.next || {};
    s.errs = s.errs || {};
    s.cool = s.cool || {};
    s.out = s.out || {};
    s.nf = s.nf || 0;
    s.lastVar = s.lastVar == null ? -1 : s.lastVar;
    s.files = Array.isArray(s.files) ? s.files : []; // { id, name, mime, size, variants: [] = с любым текстом }
    s.lastFiles = s.lastFiles || [];
    return s;
  }
  var B = load();
  var saveT = 0;
  function save() { clearTimeout(saveT); saveT = setTimeout(function () { try { localStorage.setItem(KEY, JSON.stringify(B)); } catch (e) {} }, 150); }
  var live = function () { return B.phase === "trial" || B.phase === "running"; };

  // ---------- текст ----------
  /** Варианты текста разделяются строкой «---». */
  function variants() { return B.text.replace(/\r\n/g, "\n").split(/\n\s*-{3,}\s*(?:\n|$)/).map(function (v) { return v.trim(); }).filter(Boolean); }
  /** {имя} / {имя|запасное слово}; **жирный**, __курсив__, ~~зачёркнутый~~ → разметка Max. */
  function render(tpl, name) {
    var out = tpl.replace(/(\*\*|__|~~)?\{([^{}|]*)(?:\|([^{}]*))?\}(\*\*|__|~~)?/g, function (m, a, key, fb, b) {
      if (!/^(имя|name)$/i.test(key.trim())) return m;
      var v = String(name || "").trim() || String(fb || "").trim();
      return !v && a && a === b ? "" : (a || "") + v + (b || "");
    });
    [[" ,", ","], [", !", "!"], [", .", "."], [",!", "!"], ["  ", " "]].forEach(function (p) { while (out.indexOf(p[0]) >= 0) out = out.split(p[0]).join(p[1]); });
    return out.trim();
  }
  function toWa(t) { return t; } // в Max форматы ставит app.js (__hvBot.marks), разметка остаётся как есть
  function marked(t) { return esc(t).replace(/\*\*(?=\S)([^\n]*?\S)\*\*/g, "<b>$1</b>").replace(/__(?=\S)([^\n]*?\S)__/g, "<i>$1</i>").replace(/~~(?=\S)([^\n]*?\S)~~/g, "<s>$1</s>").replace(/\n/g, "<br>"); }

  // ---------- фото и файлы (правила как photo_pool / docs_for / pick_files в broadcast.rs) ----------
  var MAX_ATT = 60, MAX_FILE = 30 * 1024 * 1024, MAX_ALL = 400 * 1024 * 1024, PER_MSG = 10;
  function isMedia(f) { return (/^image\//.test(f.mime) && !/svg|icon/.test(f.mime)) || /^video\//.test(f.mime); }
  function mb(n) { return n < 1048576 ? Math.max(1, Math.round(n / 1024)) + " КБ" : (n / 1048576).toFixed(1).replace(".", ",") + " МБ"; }
  function plural(n, one, few, many) { var a = n % 10, b = n % 100; return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 12 || b > 14) ? few : many; }
  /** Сами файлы — в IndexedDB этого iPhone; в localStorage только список. */
  var dbP = null;
  function db() {
    dbP = dbP || new Promise(function (yes, no) {
      var r = indexedDB.open("hv-bcast", 1);
      r.onupgradeneeded = function () { r.result.createObjectStore("files"); };
      r.onsuccess = function () { yes(r.result); };
      r.onerror = function () { dbP = null; no(r.error); };
    });
    return dbP;
  }
  function store(mode, fn) {
    return db().then(function (d) {
      return new Promise(function (yes, no) {
        var t = d.transaction("files", mode), q = fn(t.objectStore("files"));
        t.oncomplete = function () { yes(q && q.result); };
        t.onerror = t.onabort = function () { no(t.error); };
      });
    });
  }
  var thumbs = {};
  function thumb(f) {
    if (!/^image\//.test(f.mime) || thumbs[f.id] !== undefined) return thumbs[f.id] || "";
    thumbs[f.id] = "";
    store("readonly", function (o) { return o.get(f.id); }).then(function (v) {
      if (!v) return;
      thumbs[f.id] = URL.createObjectURL(new Blob([v], { type: f.mime }));
      if (tab === "setup") refresh();
    }).catch(function () {});
    return "";
  }
  async function addFiles(list) {
    var said = "";
    for (var i = 0; i < list.length; i++) {
      var f = list[i], all = B.files.reduce(function (n, x) { return n + x.size; }, 0);
      if (B.files.length >= MAX_ATT) { said = "Не больше " + MAX_ATT + " вложений."; break; }
      if (!f.size) { said = "Файл «" + f.name + "» пустой."; continue; }
      if (f.size > MAX_FILE) { said = "Файл «" + f.name + "» больше 30 МБ."; continue; }
      if (all + f.size > MAX_ALL) { said = "Все вложения вместе — не больше 400 МБ."; break; }
      var id = "f" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      try {
        var buf = await f.arrayBuffer();
        await store("readwrite", function (o) { return o.put(buf, id); });
        B.files.push({ id: id, name: String(f.name || "файл").slice(0, 120), mime: f.type || "application/octet-stream", size: f.size, variants: [] });
      } catch (e) { said = "На iPhone не хватило места для файла «" + f.name + "»."; break; }
    }
    save();
    H.renderSheet();
    if (said) H.alert(said);
  }
  function dropFile(id) {
    B.files = B.files.filter(function (f) { return f.id !== id; });
    if (thumbs[id]) URL.revokeObjectURL(thumbs[id]);
    delete thumbs[id];
    store("readwrite", function (o) { return o.delete(id); }).catch(function () {});
  }
  function pickFromPhone() {
    var inp = document.createElement("input");
    inp.type = "file";
    inp.multiple = true;
    inp.onchange = function () { addFiles(Array.prototype.slice.call(inp.files || [])); };
    inp.click();
  }
  /** Фото текста v: свой набор, а если его нет, общие. */
  function photoPool(v) {
    var own = B.files.filter(function (f) { return isMedia(f) && f.variants.indexOf(v) >= 0; });
    return own.length ? own : B.files.filter(function (f) { return isMedia(f) && !f.variants.length; });
  }
  function perMsg(n) { return Math.min(B.limits.photos ? Math.min(B.limits.photos, n) : n, PER_MSG); }
  /** Файлы одного сообщения: случайные фото (сначала те, что не ушли с прошлым), потом документы. */
  function pickFiles(v) {
    var pool = photoPool(v), n = perMsg(pool.length), out = [];
    [false, true].forEach(function (used) {
      var bag = pool.filter(function (f) { return (B.lastFiles.indexOf(f.id) >= 0) === used; });
      while (out.length < n && bag.length) out.push(bag.splice(Math.floor(Math.random() * bag.length), 1)[0]);
    });
    var docs = B.files.filter(function (f) { return !isMedia(f) && (!f.variants.length || f.variants.indexOf(v) >= 0); });
    return out.concat(docs.slice(0, PER_MSG - out.length));
  }
  /** Содержимое файлов: { name, mime, media, data: ArrayBuffer }; нет хотя бы одного — ошибка. */
  function filesData(list) {
    return Promise.all(list.map(function (f) {
      return store("readonly", function (o) { return o.get(f.id); }).then(function (v) {
        if (!v) throw new Error("нет файла «" + f.name + "»");
        return { name: f.name, mime: f.mime, media: isMedia(f), data: v };
      });
    }));
  }
  function filesCard(vs) {
    var h = '<div class="sec">Фото и файлы</div><div class="card">' + B.files.map(function (f) {
      var t = thumb(f), goes = "";
      if (vs.length > 1 || f.variants.length) {
        goes = '<div class="bc-goes" role="group" aria-label="С какими текстами">' + ["all"].concat(vs.map(function (x, i) { return i; }), f.variants.filter(function (v) { return v >= vs.length; })).map(function (v) {
          var on = v === "all" ? !f.variants.length : f.variants.indexOf(v) >= 0;
          return '<button class="chip' + (on ? " on" : "") + '" data-bc="goes" data-id="' + f.id + '" data-v="' + v + '" aria-pressed="' + on + '">' + (v === "all" ? "С любым" : "Текст " + (v + 1)) + "</button>";
        }).join("") + "</div>";
      }
      return '<div class="row bc-file"><span class="bc-th"' + (t ? ' style="background-image:url(' + t + ')"' : "") + ">" + (t ? "" : esc((/\.([^.]{1,4})$/.exec(f.name) || [0, isMedia(f) ? "фото" : "файл"])[1])) + "</span><div><b>" + esc(f.name) + "</b><small>" + (isMedia(f) ? "фото или видео" : "документ") + " · " + mb(f.size) + "</small>" + goes + "</div>" +
        '<button class="pill mute" data-bc="unfile" data-id="' + f.id + '" aria-label="Убрать «' + esc(f.name) + '»">Убрать</button></div>';
    }).join("") + '<div class="pad"><div class="btns"><button class="pill" data-bc="file">Добавить фото или файл</button></div><p class="note">Текст уйдёт подписью. До ' + PER_MSG + " в сообщении, файл до 30 МБ. Лежат только на этом iPhone.</p></div>";
    if (B.files.some(isMedia)) {
      var n = photoPool(0).length, k = perMsg(n);
      h += '<label class="row"><div><b>Фото в сообщении</b><small>' + (n ? (k >= n ? "Уйдут все (" + n + ")" : k + " " + plural(k, "случайное", "случайных", "случайных") + " из " + n) + (vs.length > 1 ? ", текст 1" : "") : "0 — все сразу") + '</small></div><input type="number" min="0" max="10" data-bc-lim="photos" value="' + B.limits.photos + '"></label>';
    }
    return h + "</div>";
  }

  // ---------- список ----------
  function phoneOf(raw) {
    var d = String(raw).replace(/\D/g, "");
    if (d.length === 11 && d[0] === "8") d = "7" + d.slice(1); // 8 900… → 7 900… (Россия, Казахстан)
    if (d.length === 10 && d[0] === "9") d = "7" + d;
    return d.length >= 10 && d.length <= 15 ? d : "";
  }
  /** Строки «номер, имя» (или «имя; номер»). */
  function importText(text) {
    var r = { added: 0, dup: 0, sent: 0, bad: [], many: 0 };
    var have = {};
    B.list.forEach(function (x) { have[x.phone] = 1; });
    text.split(/\r?\n/).forEach(function (line) {
      line = line.trim();
      if (!line) return;
      var m = /(\+?[\d][\d\s().-]{8,}\d)/.exec(line);
      var phone = m ? phoneOf(m[1]) : "";
      if (!phone) { r.bad.push(line.slice(0, 40)); return; }
      var name = line.replace(m[1], "").replace(/^[\s,;:\t-]+|[\s,;:\t-]+$/g, "");
      if (have[phone]) { r.dup++; return; }
      if (B.done[phone]) { r.sent++; return; }
      if (B.list.length >= MAX) { r.many++; return; }
      have[phone] = 1;
      B.list.push({ phone: phone, name: name.slice(0, 60), status: "pending" });
      r.added++;
    });
    if (B.phase === "done" && r.added) B.phase = "paused";
    save();
    return r;
  }
  function counts() {
    var c = { pending: 0, sent: 0, not_found: 0, failed: 0, unknown: 0 };
    B.list.forEach(function (x) { c[x.status] = (c[x.status] || 0) + 1; });
    return c;
  }

  // ---------- отправка ----------
  function inWindow(id, ms, now) { return (B.log[id] || []).filter(function (t) { return t + ms > now; }).length; }
  function ready(id, now) {
    if ((B.cool[id] || 0) > now) return false;
    if ((B.next[id] || 0) > now) return false;
    if (inWindow(id, 3600000, now) >= B.limits.hour) return false;
    if (inWindow(id, 86400000, now) >= B.limits.day) return false;
    return true;
  }
  function stop(why) {
    B.phase = "paused";
    B.stop = why;
    save();
    refresh();
  }
  var sending = false;
  async function tick() {
    if (!live() || sending || document.hidden) return;
    var now = Date.now();
    var accs = B.accounts.filter(function (id) { return H.acc(id) && !B.out[id]; });
    if (!accs.length) return stop("Нет аккаунтов для отправки: выберите аккаунты в настройках рассылки.");
    if (!variants().length) return stop("Нет текста сообщения.");
    var next = B.list.find(function (x) { return x.status === "pending"; });
    if (!next) { B.phase = "done"; B.stop = ""; save(); return refresh(); }
    var id = accs.find(function (a) { return ready(a, now) && H.awake(a); });
    if (!id) return;
    var w = H.win(id);
    if (!w || !w.__hvBot || !w.__hvBot.ready()) return;
    sending = true;
    var vs = variants(), vi = vs.length > 1 ? Math.floor(Math.random() * vs.length) : 0;
    if (vs.length > 1 && vi === B.lastVar) vi = (vi + 1) % vs.length; // не один и тот же вариант подряд
    var text = render(vs[vi], next.name); // **…** __…__ ~~…~~ app.js превращает в форматы Max
    var picked = pickFiles(vi), files;
    try { files = await filesData(picked); } catch (e) { sending = false; return stop("Не удалось прочитать вложения: " + ((e && e.message) || "нет файла") + ". Добавьте их заново."); }
    B.done[next.phone] = 1; // ещё до отправки: второй раз этому номеру не пишем никогда
    var res;
    try { res = await w.__hvBot.sendTo(next.phone, text, files); } catch (e) { res = { r: "unknown", note: String((e && e.message) || e) }; }
    // аккаунт сейчас на экране и человек в нём работает: этот номер ждёт следующего прохода
    if (res.r === "busy") { delete B.done[next.phone]; sending = false; return; }
    now = Date.now();
    next.status = res.r === "sent" ? "sent" : res.r === "not_found" ? "not_found" : res.r === "failed" ? "failed" : "unknown";
    next.acc = id; next.at = now; next.variant = vi; next.note = res.note || "";
    if (next.status === "failed" || next.status === "not_found") delete B.done[next.phone]; // точно не ушло
    B.lastVar = vi;
    B.lastFiles = picked.map(function (f) { return f.id; });
    (B.log[id] = (B.log[id] || []).filter(function (t) { return t + 86400000 > now; })).push(now);
    var p = B.limits;
    B.next[id] = now + (p.pmin + Math.random() * Math.max(0, p.pmax - p.pmin)) * 60000;
    if (next.status === "sent") { B.errs[id] = 0; B.nf = 0; }
    else if (next.status === "not_found") B.nf++;
    else B.errs[id] = (B.errs[id] || 0) + 1;
    if (/limit|огранич|spam|спам|banned|заблок/i.test(next.note)) { B.cool[id] = now + COOLDOWN; B.out[id] = "Max ограничил аккаунт: отдыхает сутки"; }
    if ((B.errs[id] || 0) >= p.errs) B.out[id] = p.errs + " ошибки подряд";
    if (B.phase === "trial" && next.status === "sent" && --B.trialLeft <= 0) { B.phase = "trial_done"; B.stop = ""; }
    if (B.nf >= NOT_FOUND_STOP) stop(NOT_FOUND_STOP + " номеров подряд нет в Max — проверьте список.");
    if (B.accounts.every(function (a) { return B.out[a]; })) stop("Все аккаунты выбыли из рассылки: " + B.accounts.map(function (a) { var x = H.acc(a); return (x ? x.name : "?") + " — " + B.out[a]; }).join("; "));
    sending = false;
    save();
    refresh();
  }
  setInterval(tick, 5000);

  // ---------- отрисовка ----------
  var tab = "main", importNote = "";
  function refresh() { if (H.sheet() === "bcast") H.refreshSheet(); H.renderTabs(); }
  function human(ms) { var s = Math.max(0, Math.round(ms / 1000)); if (s < 60) return s + " с"; if (s < 3600) return Math.ceil(s / 60) + " мин"; var m = Math.floor((s % 3600) / 60); return Math.floor(s / 3600) + " ч" + (m ? " " + m + " мин" : ""); }
  function renderSheet() {
    var c = counts(), now = Date.now();
    var h = H.head("Рассылка") + '<div class="seg">' + [["main", "Отправка"], ["list", "Номера · " + B.list.length], ["setup", "Текст"]].map(function (t) {
      return '<button data-bc-tab="' + t[0] + '" class="' + (tab === t[0] ? "on" : "") + '">' + t[1] + "</button>";
    }).join("") + '</div><div class="sh-body">';
    if (tab === "main") {
      h += '<div class="stat"><div><b>' + c.pending + "</b><small>в очереди</small></div><div><b>" + c.sent + "</b><small>отправлено</small></div><div><b>" + (c.not_found + c.failed + c.unknown) + "</b><small>проверить</small></div></div>";
      h += '<div class="card pad"><p class="phase">' + PHASE[B.phase] + (B.stop ? '<br><span class="bad-t">' + esc(B.stop) + "</span>" : "") + '</p><div class="btns">';
      if (B.phase === "draft") h += '<button class="pill" data-bc="trial">Пробная партия (' + B.limits.trial + ")</button>";
      else if (live()) h += '<button class="pill bad-t" data-bc="stop">Остановить</button>';
      else if (B.phase !== "done") h += '<button class="pill" data-bc="run">Продолжить</button>';
      if (!live() && B.list.length) h += '<button class="pill mute" data-bc="reset">Новая рассылка</button>';
      h += "</div></div>";
      h += '<div class="sec">Аккаунты</div><div class="card">' + (S.accounts.length ? S.accounts.map(function (a) {
        var on = B.accounts.indexOf(a.id) >= 0, sub;
        if (!on) sub = '<span class="on-dot off"></span>не участвует';
        else if (B.out[a.id]) sub = '<span class="bad-t">выбыл: ' + esc(B.out[a.id]) + "</span>";
        else if (!H.awake(a.id)) sub = "спит — проснётся, когда подойдёт время";
        else if ((B.next[a.id] || 0) > now) sub = "следующее через " + human(B.next[a.id] - now);
        else sub = '<span class="on-dot"></span>готов';
        sub += on ? " · за сутки " + inWindow(a.id, 86400000, now) + " из " + B.limits.day : "";
        return '<div class="row"><span class="av" style="background:' + esc(a.color) + '">' + esc(H.initials(a.name)) + "</span><div><b>" + esc(a.name) + "</b><small>" + sub + "</small></div>" +
          (B.out[a.id] ? '<button class="pill" data-bc-back="' + a.id + '">Вернуть</button>' : "") +
          '<input type="checkbox" class="sw" data-bc-acc="' + a.id + '"' + (on ? " checked" : "") + "></div>";
      }).join("") : '<p class="note">Сначала добавьте аккаунт.</p>') + "</div>";
      var recent = B.list.filter(function (x) { return x.at; }).sort(function (a, b) { return b.at - a.at; }).slice(0, 15);
      if (recent.length) h += '<div class="sec">Последние</div><div class="card">' + recent.map(item).join("") + "</div>";
      h += '<div class="sec">На iPhone</div><div class="card"><p class="note">Отправка идёт, пока Hivo Max открыт. Пишите только тем, кто сам к вам обращался и согласился получать сообщения: на жалобы Max ограничивает номер.</p></div>';
    } else if (tab === "list") {
      h += '<div class="card pad"><div class="lbl">Добавить номера</div><textarea id="bcImport" rows="5" placeholder="По одному в строке: номер, имя&#10;+7 900 123-45-67, Анна&#10;77011234567 Ерлан"></textarea>' +
        '<div class="btns"><button class="pill" data-bc="import">Добавить</button>' + (B.list.length && !live() ? '<button class="pill mute" data-bc="clear">Очистить очередь</button>' : "") + "</div>" + (importNote ? '<p class="note">' + importNote + "</p>" : "") +
        '<p class="note">Номера, которым уже писали в прошлых рассылках, не добавятся.</p></div>';
      h += B.list.length ? '<div class="card">' + B.list.slice(0, 300).map(item).join("") + "</div>" + (B.list.length > 300 ? '<p class="hint">И ещё ' + (B.list.length - 300) + "…</p>" : "") : '<p class="empty">Список пуст.</p>';
    } else {
      var vs = variants();
      h += '<div class="card pad"><div class="lbl">Текст</div><textarea data-bc-text rows="7" placeholder="Здравствуйте, {имя|друзья}! …">' + esc(B.text) + "</textarea>" +
        '<p class="note" style="margin-top:-4px">{имя} — имя из списка, {имя|запасное слово} — если имени нет. **жирный**, __курсив__, ~~зачёркнутый~~. Несколько вариантов — через строку «---», каждому человеку достанется один случайный.</p></div>';
      if (vs.length) h += '<div class="sec">Так увидит Анна' + (vs.length > 1 ? " · вариантов: " + vs.length : "") + '</div><div class="card pad"><p class="note" style="color:var(--t1);font-size:15px">' + marked(render(vs[0], "Анна")) + "</p></div>";
      h += filesCard(vs);
      var L = B.limits;
      var num = function (k, min, max, label, sub) { return '<label class="row"><div><b>' + label + "</b>" + (sub ? "<small>" + sub + "</small>" : "") + '</div><input type="number" min="' + min + '" max="' + max + '" data-bc-lim="' + k + '" value="' + L[k] + '"></label>'; };
      h += '<div class="sec">Лимиты на аккаунт</div><div class="card">' + num("pmin", 1, 60, "Пауза от, мин") + num("pmax", 2, 180, "Пауза до, мин") + num("hour", 1, 30, "В час, не больше") + num("day", 1, 100, "В сутки, не больше") +
        num("trial", 1, 20, "Пробная партия", "Сколько сообщений до проверки") + num("errs", 1, 10, "Ошибок подряд до остановки") + "</div>";
    }
    return h + "</div>";
  }
  function item(x) {
    var s = STATUS[x.status] || [x.status, "mute"], a = x.acc && H.acc(x.acc);
    return '<div class="item"><div class="top"><b>' + esc(x.name || "+" + x.phone) + '</b><span class="time">' + (x.at ? H.when(x.at) : "") + "</span></div>" +
      '<div class="who">' + (x.name ? "+" + esc(x.phone) : "") + (a ? (x.name ? " · " : "") + '<i style="--c:' + esc(a.color) + '"></i>' + esc(a.name) : "") + '</div><div class="res ' + s[1] + '">' + s[0] + (x.note ? ": " + esc(x.note) : "") + "</div></div>";
  }
  function click(e) {
    var t = e.target.closest("[data-bc-tab],[data-bc],[data-bc-back]");
    if (!t) return false;
    if (t.dataset.bcTab) { tab = t.dataset.bcTab; importNote = ""; H.renderSheet(); return true; }
    if (t.dataset.bcBack) { var id = t.dataset.bcBack; delete B.out[id]; B.errs[id] = 0; save(); H.renderSheet(); return true; }
    var a = t.dataset.bc;
    if (a === "trial" || a === "run") {
      if (!variants().length) { H.shake(t); H.alert("Сначала напишите текст на вкладке «Текст»."); return true; }
      if (!B.accounts.length) { H.shake(t); H.alert("Выберите аккаунты, с которых отправлять."); return true; }
      if (!B.list.some(function (x) { return x.status === "pending"; })) { H.shake(t); H.alert("В очереди нет номеров."); return true; }
      if (a === "trial") { B.phase = "trial"; B.trialLeft = B.limits.trial; } else B.phase = "running";
      B.stop = ""; B.nf = 0;
      B.accounts.forEach(function (id) { if (!H.awake(id)) H.wake(id); });
    } else if (a === "stop") stop("Остановлена вами.");
    else if (/^(file|unfile|goes)$/.test(a)) {
      if (live()) { H.shake(t); H.alert("Сначала остановите рассылку."); return true; }
      if (a === "file") { pickFromPhone(); return true; }
      if (a === "unfile") dropFile(t.dataset.id);
      else {
        var f = B.files.find(function (x) { return x.id === t.dataset.id; }), v = Number(t.dataset.v);
        if (f) f.variants = t.dataset.v === "all" ? [] : f.variants.indexOf(v) >= 0 ? f.variants.filter(function (x) { return x !== v; }) : f.variants.concat(v).sort();
      }
    }
    else if (a === "reset") {
      H.confirm("Начать новую рассылку? Очередь и статусы очистятся. Номера, которым уже писали, останутся в списке «не писать повторно».", { ok: "Начать", danger: true }).then(function (ok) {
        if (!ok) return;
        B.list = []; B.phase = "draft"; B.stop = ""; B.out = {}; B.errs = {};
        save(); H.renderSheet(); H.renderTabs();
      });
      return true;
    } else if (a === "clear") {
      H.confirm("Убрать из очереди все номера, которым ещё не писали?", { ok: "Убрать", danger: true }).then(function (ok) {
        if (!ok) return;
        B.list = B.list.filter(function (x) { return x.status !== "pending"; });
        save(); H.renderSheet(); H.renderTabs();
      });
      return true;
    } else if (a === "import") {
      var r = importText(document.getElementById("bcImport").value);
      importNote = "Добавлено: " + r.added + (r.dup ? " · повторы: " + r.dup : "") + (r.sent ? " · уже писали: " + r.sent : "") + (r.many ? " · не влезло: " + r.many : "") + (r.bad.length ? " · не номер: " + esc(r.bad.slice(0, 3).join(", ")) + (r.bad.length > 3 ? "…" : "") : "");
    }
    save(); H.renderSheet(); H.renderTabs();
    return true;
  }
  function change(e) {
    var t = e.target;
    if (t.dataset.bcAcc) {
      var id = t.dataset.bcAcc;
      B.accounts = B.accounts.filter(function (x) { return x !== id; });
      if (t.checked) B.accounts.push(id);
    } else if (t.hasAttribute("data-bc-text")) { B.text = t.value.slice(0, 4000 * 10); save(); H.renderSheet(); return; }
    else if (t.dataset.bcLim) {
      var L = B.limits, k = t.dataset.bcLim, v = k === "photos" ? Number(t.value) || 0 : Number(t.value) || L[k];
      var lim = { pmin: [1, 60], pmax: [2, 180], hour: [1, 30], day: [1, 100], trial: [1, 20], errs: [1, 10], photos: [0, 10] }[k];
      L[k] = Math.max(lim[0], Math.min(lim[1], Math.round(v)));
      if (L.pmax <= L.pmin) L.pmax = L.pmin + 1;
    } else return;
    save(); H.renderSheet();
  }
  H.ext.bcast = {
    flush: function () { clearTimeout(saveT); try { localStorage.setItem(KEY, JSON.stringify(B)); } catch (e) {} },
    render: renderSheet, click: click, change: change,
    open: function () { importNote = ""; },
    tile: function () { return { icon: ICON, label: "Рассылка", on: live(), warn: B.phase === "paused" && !!B.stop && B.stop !== "Остановлена вами." }; },
    // спящий аккаунт рассылки будим, когда ему пора отправлять
    wantsPatrol: function (id, now) { return live() && B.accounts.indexOf(id) >= 0 && !B.out[id] && ready(id, now) && B.list.some(function (x) { return x.status === "pending"; }); },
    patrol: function (id) { setTimeout(function () { H.patrolDone(id, "bcast"); }, 60000); },
    forget: function (id) { B.accounts = B.accounts.filter(function (x) { return x !== id; }); delete B.out[id]; save(); },
  };
  window.__hvBc = { render: render, toWa: toWa, importText: importText, phoneOf: phoneOf, state: function () { return B; }, tick: tick, addFiles: addFiles, pickFiles: pickFiles };
})();
