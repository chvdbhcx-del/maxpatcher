// Hivo Max для iPhone: скрипт внутри страницы Max (web.max.ru) в каждом фрейме аккаунта.
//
// В Max нет внутренних данных, которые можно взять, как в WhatsApp Web: всё читается с экрана теми же
// скриптами, что в Windows-версии (hivomax/src). maxdom.js — глаза (список чатов, открытый чат,
// поле ввода), а шаги autoreply.js / broadcast.js / repeat.js в Windows по одному вызывает Rust и
// читает ответ из заголовка страницы. Здесь их так же по шагам ведёт этот файл (runStep), и
// оболочке (shell.js, ai.js, bcast.js) отдаются те же окна, что у Hivo WA для iPhone:
//  - window.__hvBot: ready / scan / send / sendTo — для автоответов, ночного автоответа и рассылки;
//  - window.__hvRepeat: ready / scan / now / cancel / waiting — «Автоповтор».
// Пока шаг открывает чат на экране, остальные ждут (один замок на страницу). Если этот аккаунт
// сейчас на экране и человек трогал его меньше 2 минут назад или в поле есть черновик, чаты не
// открываются: работа откладывается до следующей проверки.
(function () {
  "use strict";
  var ACC = window.__hvAccount || "default";
  var TAGS = { autoreply: "\u2063HVA:", broadcast: "\u2063HVB:", repeat: "\u2063HVR:" };
  var STATE = { autoreply: "__hva", broadcast: "__hvb", repeat: "__hvr" };
  var STEP_MS = 600;
  var IDLE_MS = 120000;
  var CATCH_UP = 3 * 86400000;

  function host() {
    try {
      return window.parent !== window && window.parent.__hvHost ? window.parent.__hvHost : null;
    } catch (e) {
      return null;
    }
  }
  function D() { return window.__hvDom || null; }

  // ---------- руки человека ----------
  var touchedAt = 0;
  ["touchstart", "keydown", "pointerdown"].forEach(function (ev) {
    window.addEventListener(ev, function (e) { if (e.isTrusted) touchedAt = Date.now(); }, { capture: true, passive: true });
  });
  /** Этот аккаунт сейчас на экране (фрейм оболочки с классом on). */
  function shown() {
    try { return !!(window.frameElement && window.frameElement.classList.contains("on")); } catch (e) { return false; }
  }
  function draft() {
    var d = D(), c = d && d.composer();
    return !!(c && d.norm(c.innerText || c.value));
  }
  /** Можно ли сейчас открывать чаты на экране этого аккаунта. */
  function handsOff() {
    if (!shown()) return true;
    return Date.now() - touchedAt > IDLE_MS && !draft();
  }

  // ---------- шаги ----------
  var chain = Promise.resolve();
  /** Одно дело за раз: открытый чат на странице один. */
  function exclusive(fn) {
    var p = chain.then(fn, fn);
    chain = p.catch(function () {});
    return p;
  }
  var seq = 0;
  /** Выполняет шаг name (window.__hvSteps) раз в STEP_MS, пока он не ответит в заголовке страницы. */
  function runStep(name, job, timeoutMs) {
    var tag = TAGS[name];
    var nonce = job.nonce || "i" + Date.now().toString(36) + (++seq);
    job = Object.assign({}, job, { nonce: nonce });
    var started = Date.now();
    return new Promise(function (resolve) {
      function tick() {
        var fn = window.__hvSteps && window.__hvSteps[name];
        if (!fn) return resolve({ r: "no_steps" });
        try { fn(job); } catch (e) { return resolve({ r: "error", note: String((e && e.message) || e).slice(0, 200) }); }
        var t = document.title || "";
        var head = tag + nonce + ":";
        if (t.indexOf(head) === 0) {
          var res;
          try { res = JSON.parse(t.slice(head.length)); } catch (e) { res = { r: "error" }; }
          var s = window[STATE[name]];
          document.title = (s && s.oldTitle) || "MAX";
          return resolve(res);
        }
        if (Date.now() - started > (timeoutMs || 30000)) {
          var st = window[STATE[name]];
          if (st && (document.title || "").indexOf(tag) === 0) document.title = st.oldTitle || "MAX";
          return resolve({ r: "timeout" });
        }
        setTimeout(tick, STEP_MS);
      }
      tick();
    });
  }
  /** На узком экране Max показывает либо список, либо чат: возвращаемся к списку. */
  function toList() {
    var d = D();
    if (!d || !d.composer() || !d.narrow()) return Promise.resolve();
    return runStep("autoreply", { mode: "list" }, 8000);
  }
  function ready() {
    var d = D();
    if (!d || !window.__hvSteps) return false;
    try { return !d.loggedOut() && (d.rows().length > 0 || !!d.composer()); } catch (e) { return false; }
  }

  // ---------- сообщения: свои номера, время ----------
  function hash(s) {
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(36);
  }
  /** «14:05» → время сегодня (или вчера, если оно ещё не наступило). */
  function whenOf(hhmm, now) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(hhmm || "");
    if (!m) return now;
    var d = new Date(now);
    d.setHours(Number(m[1]), Number(m[2]), 0, 0);
    var t = d.getTime();
    return t > now + 60000 ? t - 86400000 : t;
  }
  function convert(messages) {
    var now = Date.now(), seen = {};
    return (messages || []).map(function (m) {
      var base = (m.out ? "o" : "i") + "|" + (m.t || "") + "|" + m.text;
      seen[base] = (seen[base] || 0) + 1;
      return { id: hash(base) + "." + seen[base], out: !!m.out, text: m.text, t: whenOf(m.t, now) };
    });
  }

  // ---------- автоответы и рассылка: __hvBot ----------
  var cache = {}; // id → { id, name, href, muted, unread, msgs, at }
  var KEEP_MS = 2 * 3600000;
  function chatKey(info) { return info.href || "n:" + info.name; }
  function view() {
    var now = Date.now();
    Object.keys(cache).forEach(function (k) { if (now - cache[k].at > KEEP_MS) delete cache[k]; });
    return { chats: Object.keys(cache).map(function (k) { return cache[k]; }).filter(function (c) { return c.msgs.length; }), touchedAt: touchedAt, hidden: document.hidden };
  }
  function remember(info, chat, unread) {
    if (!chat || chat.kind !== "private") return null;
    var id = chatKey(info);
    cache[id] = { id: id, name: chat.name || info.name, href: info.href || "", muted: !!info.muted, unread: unread || 0, msgs: convert(chat.messages), at: Date.now() };
    return cache[id];
  }
  async function openChat(info) {
    var r = await runStep("autoreply", { mode: "open", name: info.name, href: info.href || "" }, 15000);
    return r.r === "chat" ? r : null;
  }
  /** Непрочитанные личные чаты: открывает их по очереди и читает последние сообщения. */
  function botScan(opts) {
    return exclusive(async function () {
      if (!ready()) return null;
      if (!handsOff()) return view();
      if (opts && opts.fresh && cache[opts.fresh]) {
        var c = cache[opts.fresh];
        var o = await openChat(c);
        if (o) remember(c, o, 0); else delete cache[opts.fresh];
        await toList();
        return view();
      }
      var s = await runStep("autoreply", { mode: "scan" }, 10000);
      if (s.r !== "scan") return view();
      var list = (s.chats || []).filter(function (x) { return !x.group && !x.saved; }).slice(0, 5);
      for (var i = 0; i < list.length; i++) {
        if (!handsOff()) break;
        var info = list[i];
        var chat = await openChat(info);
        if (chat) remember(info, chat, info.unread);
      }
      if (list.length) await toList();
      return view();
    });
  }
  function reason(r) {
    var why = { draft_present: "в поле чата черновик", no_composer: "нет поля ввода", insert_failed: "текст не вставился", send_failed: "Max не отправил", no_button: "нет кнопки отправки", logged_out: "аккаунт вышел из Max", interrupted: "чат закрыли во время отправки", timeout: "Max не ответил вовремя", unclear: "не видно, ушло ли сообщение, проверьте чат", no_chat: "чата нет в списке", not_opened: "чат не открылся", old: "переписка началась до включения автоповтора", no_search: "нет поиска по номеру", recipient_blocked: "собеседник ограничил сообщения", attach_missing: "файлы не дошли до страницы", attach_failed: "Max не принял файлы" + (r.text ? ": " + r.text : ""), upload_timeout: "файлы не загрузились вовремя" };
    return why[r.r] || r.note || r.r;
  }
  function botSend(chatId, text) {
    return exclusive(async function () {
      var c = cache[chatId];
      if (!c) throw new Error("чат не найден");
      var o = await openChat(c);
      if (!o) throw new Error("чат не открылся");
      var b = await runStep("broadcast", { here: true, phone: "", text: text, marks: [], files: [], uploadMs: 60000 }, 60000);
      if (b.r !== "ok") { await toList(); throw new Error(reason(b)); }
      var after = await runStep("autoreply", { mode: "read" }, 8000);
      var mine = null;
      if (after.r === "chat") {
        var fresh = remember(c, after, 0);
        var outs = fresh ? fresh.msgs.filter(function (m) { return m.out; }) : [];
        mine = outs.length ? outs[outs.length - 1].id : null;
      }
      await toList();
      return mine;
    });
  }
  /** **жирный**, __курсив__, ~~зачёркнутый~~ → текст без звёздочек и форматы (как broadcast.rs). */
  function marksOf(src) {
    var KINDS = { "**": "b", "__": "i", "~~": "s" };
    var out = "", marks = [], open = {};
    for (var i = 0; i < src.length; i++) {
      var two = src.substr(i, 2);
      var k = KINDS[two];
      if (k) {
        if (open[k] !== undefined) {
          if (out.length > open[k]) marks.push({ kind: k, offset: open[k], length: out.length - open[k] });
          delete open[k]; i++; continue;
        }
        if (src.indexOf(two, i + 2) > i + 2) { open[k] = out.length; i++; continue; }
      }
      out += src[i];
    }
    return { text: out, marks: marks };
  }
  /** Рассылка по номеру: поиск Max «Найти по номеру», как в Windows-версии. */
  function base64(buf) {
    return new Promise(function (yes, no) {
      var r = new FileReader();
      r.onload = function () { yes(String(r.result).split(",")[1] || ""); };
      r.onerror = function () { no(r.error); };
      r.readAsDataURL(new Blob([buf]));
    });
  }
  function botSendTo(phone, text, files) {
    return exclusive(async function () {
      var digits = String(phone).replace(/\D/g, "");
      if (digits.length < 8) return { r: "not_found", note: "неверный номер" };
      if (!handsOff()) return { r: "busy", note: "аккаунт сейчас на экране" };
      var m = marksOf(text);
      files = files || [];
      // файлы шаг берёт из __hvbParts, как в Windows-версии (broadcast.js)
      var nonce = "i" + Date.now().toString(36) + "f" + (++seq), parts = {};
      for (var i = 0; i < files.length; i++) parts[i + ":0"] = await base64(files[i].data);
      window.__hvbParts = {};
      window.__hvbParts[nonce] = parts;
      var b;
      try {
        b = await runStep("broadcast", { nonce: nonce, phone: "+" + digits, text: m.text, marks: m.marks, uploadMs: files.length ? 240000 : 60000,
          files: files.map(function (f) { return { name: f.name, type: f.mime, parts: 1 }; }) }, files.length ? 300000 : 90000);
      } finally { delete window.__hvbParts; }
      await toList();
      if (b.r === "ok") return { r: "sent" };
      if (b.r === "not_found") return { r: "not_found", note: "номера нет в Max" };
      if (b.r === "recipient_blocked" || b.r === "logged_out" || b.r === "no_search" || b.r === "attach_failed" || b.r === "attach_missing") return { r: "failed", note: reason(b) };
      return { r: "unknown", note: reason(b) };
    });
  }
  window.__hvBot = { ready: ready, scan: botScan, send: botSend, sendTo: botSendTo, marks: marksOf, convert: convert };

  // ---------- «Автоповтор»: __hvRepeat ----------
  var KEY = "hv.repeat.max.v1";
  var FALLBACK = { enabled: false, enabledAt: 0, delayHours: 24, mode: "same", customText: "", nightHold: false, nightFrom: 21, nightTo: 9, dailyLimit: 30 };
  function settings() { var h = host(); return (h && h.settings()) || FALLBACK; }
  function onAt() { var h = host(); return h ? h.onAt(ACC) : 0; }
  function log(entry) { var h = host(); if (h) h.log(ACC, entry); }
  function load() {
    try {
      var s = JSON.parse(localStorage.getItem(KEY) || "null");
      if (s && typeof s === "object") { s.done = s.done || {}; s.daily = s.daily || { date: "", count: 0 }; return s; }
    } catch (e) {}
    return { done: {}, daily: { date: "", count: 0 } };
  }
  var st = load();
  function save() { try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) {} }
  function today() { var d = new Date(); return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate(); }
  function isNight(h, from, to) { if (from === to) return false; return from < to ? h >= from && h < to : h >= from || h < to; }
  function left(ms) {
    var sec = Math.max(0, Math.floor(ms / 1000));
    if (sec < 60) return "меньше минуты";
    var h = Math.floor(sec / 3600), mi = Math.floor((sec % 3600) / 60);
    return h ? h + " ч " + mi + " мин" : mi + " мин";
  }

  var waiting = []; // { chatId, name, preview, sentAt, due }
  function publicList() { return waiting.map(function (w) { return { chatId: w.chatId, name: w.name, preview: w.preview, sentAt: w.sentAt, due: w.due }; }); }
  function report() { var h = host(); if (h) h.report(ACC, { waiting: publicList(), checkedAt: Date.now() }); }
  function finish(w, result, extra) {
    st.done[w.chatId] = { ts: Date.now(), result: result };
    log(Object.assign({ chatId: w.chatId, name: w.name, result: result, preview: w.preview }, extra || {}));
    waiting = waiting.filter(function (x) { return x.chatId !== w.chatId; });
    save();
  }
  async function fire(w, manual) {
    var s = settings();
    var custom = s.mode === "custom" && String(s.customText || "").trim();
    var r = await runStep("repeat", { mode: "send", key: w.chatId, out: 1, text: custom ? s.customText.trim() : w.preview }, 45000);
    await toList();
    if (r.r === "ok") {
      if (st.daily.date !== today()) st.daily = { date: today(), count: 0 };
      st.daily.count++;
      return finish(w, "sent", { manual: !!manual });
    }
    if (r.r === "replied") return finish(w, "replied");
    if (r.r === "changed") return finish(w, "own");
    if (r.r === "draft_present" || r.r === "interrupted") return; // попробуем в следующую проверку
    // Остальное — один раз: при «unclear» и «timeout» сообщение могло уйти, второго не будет (как в Windows).
    finish(w, "error", { reason: r.r === "limit" ? "Max ограничил отправку: " + (r.text || "") : reason(r) + ". Ещё раз не отправится" });
  }
  var scanning = false;
  function scan(opts) {
    if (scanning) return Promise.resolve(false);
    scanning = true;
    return exclusive(async function () {
      try {
        var start = onAt();
        if (!start || !ready()) { waiting = []; return false; }
        var s = settings();
        var bar = {};
        waiting.forEach(function (w) { var ms = w.due - Date.now(); bar[w.chatId] = "Автоповтор " + (ms > 0 ? "через " + left(ms) : "при следующей проверке"); });
        var r = await runStep("repeat", { mode: "scan", since: Math.floor(start / 1000), keys: waiting.map(function (w) { return w.chatId; }), bar: bar }, 10000);
        if (r.r !== "scan") return false;
        var now = Date.now();
        var byKey = {};
        waiting.forEach(function (w) { byKey[w.chatId] = w; });
        Object.keys(r.tracked || {}).forEach(function (k) {
          var t = r.tracked[k], w = byKey[k];
          if (!w || st.done[k]) return;
          if (t.in_n > 0) finish(w, "replied");
          else if (t.out_n > 1) finish(w, "own");
        });
        var cmds = r.cmds || [];
        waiting = (r.chats || []).filter(function (c) { return !st.done[c.key]; }).map(function (c) {
          var sentAt = c.first_t * 1000;
          return { chatId: c.key, name: c.name, preview: c.text, sentAt: sentAt, due: sentAt + s.delayHours * 3600000 };
        }).sort(function (a, b) { return a.due - b.due; });
        for (var i = 0; i < cmds.length; i++) {
          var w = waiting.find(function (x) { return x.chatId === cmds[i].key; });
          if (!w) continue;
          if (cmds[i].action === "cancel") finish(w, "cancel");
          else if (cmds[i].action === "now") await fire(w, true);
        }
        if (!(opts && opts.dry)) {
          var due = waiting.filter(function (x) { return x.due <= now; });
          for (var j = 0; j < due.length; j++) {
            var d = due[j];
            if (now - d.due > CATCH_UP) { finish(d, "late"); continue; }
            if (s.nightHold && isNight(new Date().getHours(), s.nightFrom, s.nightTo)) continue;
            if (st.daily.date !== today()) st.daily = { date: today(), count: 0 };
            if (st.daily.count >= s.dailyLimit) continue;
            if (!handsOff() || r.draft) continue;
            await fire(d, false);
          }
        }
        save();
        return true;
      } catch (e) {
        console.warn("[Hivo Max] repeat scan failed", e);
        return false;
      } finally {
        scanning = false;
        report();
      }
    });
  }
  function repeatNow(chatId) {
    return exclusive(async function () {
      var w = waiting.find(function (x) { return x.chatId === chatId; });
      if (!w) return false;
      await fire(w, true);
      report();
      return true;
    });
  }
  function cancel(chatId) {
    var w = waiting.find(function (x) { return x.chatId === chatId; }) || { chatId: chatId, name: "", preview: "" };
    finish(w, "cancel");
    report();
  }
  window.__hvRepeat = { scan: scan, now: repeatNow, cancel: cancel, ready: ready, waiting: publicList };

  // ---------- оболочке: открыт ли чат (нижняя панель модулей прячется) ----------
  var lastOpen = null, queued = false;
  function layout() {
    queued = false;
    var d = D();
    // чат или экран поверх него («Новый контакт», данные чата, раздел настроек): Max сам убирает там список и свою панель
    var main = document.querySelector(".app--mainActive"), list = main && main.querySelector("aside");
    var open = !!(d && d.composer()) || !!(main && !(list && list.getClientRects().length));
    document.body.classList.toggle("hv-chat", open);
    if (open !== lastOpen) {
      lastOpen = open;
      var h = host();
      if (h && h.layout) h.layout(ACC, { chat: open });
    }
  }
  function start() {
    new MutationObserver(function () { if (!queued) { queued = true; requestAnimationFrame(layout); } }).observe(document.body, { childList: true, subtree: true });
    layout();
    // первая проверка повтора — когда Max показал чаты; дальше раз в минуту и при каждом открытии
    var tries = 0;
    var wait = setInterval(function () {
      tries++;
      if (ready() || tries > 120) { clearInterval(wait); setTimeout(scan, 4000); }
    }, 1000);
    setInterval(scan, 60000);
    document.addEventListener("visibilitychange", function () { if (document.visibilityState === "visible") setTimeout(scan, 3000); });
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
