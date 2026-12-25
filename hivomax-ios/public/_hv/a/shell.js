// Hivo Max для iPhone: оболочка приложения с экрана «Домой», как в Hovi Space (gemspaceallinone).
// Для каждого «бодрствующего» аккаунта — фрейм с настоящим Max (его отдаёт Worker на этом же
// адресе; boot.js даёт каждому фрейму своё хранилище). Вокруг: полоса аккаунтов сверху, спящий режим
// (iPhone не потянет много копий Max сразу) и модуль «Автоповтор» на все аккаунты.
// Всё, что хранит оболочка, лежит в localStorage этого iPhone под ключом «hv.shell».
(function () {
  "use strict";
  var KEY = "hv.shell";
  var COLORS = ["#e0533d", "#2f9e6e", "#3a8ee6", "#7a5af8", "#e08a1e", "#c0399b", "#0aa3b0", "#8d6e63"];
  var PATROL_MS = 90000; // сколько спящий аккаунт может быть разбужен ради проверки повтора
  var PATROL_EVERY = 10 * 60000; // не чаще раза в 10 минут на аккаунт
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return "&#" + c.charCodeAt(0) + ";"; }); };

  // ---------- Hivo family motion (motion.css: hv-m-<preset>, design/MOTION.md) ----------
  // Never blocks a tap: hidden elements come back at once if asked during their exit.
  var reduced = function () { return !!(window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches); };
  /** Plays a preset's entry once (the class comes off at the end, so it can play again). */
  function mPlay(el, preset, back) {
    if (!el || reduced()) return;
    var cls = "hv-m-" + preset;
    el.classList.remove(cls, "hv-m-back", "hv-m-out", "closing");
    void el.offsetWidth;
    el.classList.add(cls);
    if (back) el.classList.add("hv-m-back");
    var t = 0;
    var end = function (e) {
      if (e && e.target !== el) return;
      clearTimeout(t); el.removeEventListener("animationend", end);
      if (!el.classList.contains("hv-m-out")) el.classList.remove(cls, "hv-m-back");
    };
    t = setTimeout(end, 900);
    el.addEventListener("animationend", end);
  }
  /** Shows a hidden element with the preset's entry. */
  function mShow(el, preset) {
    if (!el) return;
    if (el._mOut) { el._mOut(true); return; }
    if (!el.hidden) return;
    el.hidden = false;
    mPlay(el, preset);
  }
  /** Plays the preset's exit, then hides; `done` runs once it is hidden. */
  function mHide(el, preset, done) {
    if (!el) return;
    if (el.hidden || el._mOut) { if (el.hidden && done) done(); return; }
    if (reduced()) { el.hidden = true; if (done) done(); return; }
    var cls = "hv-m-" + preset, t = 0;
    el.classList.add(cls, "hv-m-out", "closing");
    var fin = function (cancel) {
      clearTimeout(t); el.removeEventListener("animationend", onEnd); el._mOut = null;
      el.classList.remove(cls, "hv-m-out", "closing", "hv-m-back");
      if (cancel === true) return;
      el.hidden = true;
      if (done) done();
    };
    var onEnd = function (e) { if (e.target === el) fin(); };
    t = setTimeout(fin, 320);
    el.addEventListener("animationend", onEnd);
    el._mOut = fin;
  }
  /** A list's rows cascade in (Web A list rows), 40 ms apart, at most 8 steps. */
  function mRows(list) {
    if (reduced() || !list || !list[0] || !list[0].animate) return;
    Array.prototype.forEach.call(list, function (el, i) {
      el.animate([{ opacity: 0, transform: "translateY(8px)" }, { opacity: 1, transform: "none" }],
        { duration: 250, easing: "cubic-bezier(0.25, 1, 0.5, 1)", delay: Math.min(i, 8) * 40, fill: "backwards" });
    });
  }
  /** Wrong input: the field shakes. */
  function mShake(el) { mPlay(el, "shake"); }
  /** The family dialog instead of the system confirm(): a card over a dimmed page, both animated.
   *  Resolves true for OK. `opts.ok` / `opts.cancel` (null: no cancel button) / `opts.danger`. */
  function hvConfirm(text, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var d = document.createElement("div");
      d.className = "hv-dlg";
      d.setAttribute("role", "alertdialog");
      d.setAttribute("aria-modal", "true");
      d.innerHTML = '<div class="box"><h3></h3><p></p><div class="b">' + (opts.cancel === null ? "" : '<button class="mute" data-v="0"></button>') +
        '<button data-v="1"' + (opts.danger ? ' class="danger"' : "") + "></button></div></div>";
      // the family's dialog: the question as the title, the explanation below it in grey (as on Windows and in Hivo Space)
      var q = /^([^?]{1,160}\?)\s+([\s\S]+)$/.exec(String(text));
      d.querySelector("h3").textContent = q ? q[1] : "";
      d.querySelector("h3").hidden = !q;
      d.querySelector("p").textContent = q ? q[2] : text; // a notice without a question: plain text
      d.querySelector(".box").classList.toggle("plain", !q);
      d.setAttribute("aria-label", q ? q[1] : text);
      var no = d.querySelector('[data-v="0"]'), yes = d.querySelector('[data-v="1"]');
      if (no) no.textContent = opts.cancel || "Отмена";
      yes.textContent = opts.ok || "OK";
      document.body.appendChild(d);
      mPlay(d, "fade");
      mPlay(d.querySelector(".box"), "modal");
      d.querySelector(".box").classList.add("hv-m-nested");
      var answered = false;
      var close = function (v) {
        if (answered) return;
        answered = true;
        resolve(v);
        d.querySelector(".box").classList.add("hv-m-modal");
        mHide(d, "fade", function () { d.remove(); });
      };
      d.addEventListener("click", function (e) {
        var b = e.target.closest("[data-v]");
        if (b) close(b.dataset.v === "1");
        else if (e.target === d) close(false);
      });
      (opts.danger && no ? no : yes).focus();
    });
  }
  /** One-button notice (instead of alert()). */
  function hvAlert(text) { return hvConfirm(text, { cancel: null, ok: "Понятно" }); }
  var I = {
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>',
    copy: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z"/></svg>',
    person: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/></svg>',
    grid: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 4h7v7H4zm9 0h7v7h-7zM4 13h7v7H4zm9 0h7v7h-7z"/></svg>',
    rep: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z"/></svg>',
    folder: '<svg viewBox="0 0 24 24"><path d="M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>',
    gear: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>',
    moon: '<svg viewBox="0 0 24 24"><path d="M20 15.3A8.5 8.5 0 0 1 8.7 4a8.5 8.5 0 1 0 11.3 11.3z"/></svg>',
    edit: '<svg viewBox="0 0 24 24"><path d="M3 17.2V21h3.8l11-11-3.8-3.8zM20.7 7a1 1 0 0 0 0-1.4l-2.3-2.3a1 1 0 0 0-1.4 0l-1.8 1.8 3.8 3.8z"/></svg>',
    reload: '<svg viewBox="0 0 24 24"><path d="M17.7 6.3A8 8 0 1 0 19.7 14h-2.1a6 6 0 1 1-1.4-6.2L13 11h7V4z"/></svg>',
    trash: '<svg viewBox="0 0 24 24"><path d="M6 19a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2V7H6zM19 4h-3.5l-1-1h-5l-1 1H5v2h14z"/></svg>',
    pin: '<svg viewBox="0 0 24 24"><path d="M16 3v2h-1v6l3 3v2h-5v5l-1 1-1-1v-5H6v-2l3-3V5H8V3z"/></svg>',
    left: '<svg viewBox="0 0 24 24"><path d="M15.4 4.6 14 3.2 5.2 12l8.8 8.8 1.4-1.4L8 12z"/></svg>',
    right: '<svg viewBox="0 0 24 24"><path d="M8.6 19.4 10 20.8l8.8-8.8L10 3.2 8.6 4.6 16 12z"/></svg>',
    x: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z"/></svg>',
    up: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 8.2 5.6 14.6 7 16l5-5 5 5 1.4-1.4z"/></svg>',
    down: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 15.8 5.6 9.4 7 8l5 5 5-5 1.4 1.4z"/></svg>',
    shield: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 1 3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4z"/></svg>',
    sleepi: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20 15.3A8.5 8.5 0 0 1 8.7 4a8.5 8.5 0 1 0 11.3 11.3z"/></svg>',
    inbox: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 22c1.1 0 2-.9 2-2h-4c0 1.1.89 2 2 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z"/></svg>',
  };

  // ---------- состояние ----------
  var DEF_REPEAT = { enabled: false, enabledAt: 0, delayHours: 24, mode: "same", customText: "Здравствуйте! Напомню о своём сообщении выше 🙂", nightHold: false, nightFrom: 21, nightTo: 9, dailyLimit: 30 };
  function load() {
    var s = null;
    try { s = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
    s = s && typeof s === "object" ? s : {};
    s.accounts = Array.isArray(s.accounts) ? s.accounts : [];
    s.repeat = Object.assign({}, DEF_REPEAT, s.repeat);
    s.waiting = s.waiting || {}; // id аккаунта → последний известный список «Ждут»
    s.checked = s.checked || {}; // id аккаунта → когда повтор проверялся
    s.unread = s.unread || {};
    s.journal = Array.isArray(s.journal) ? s.journal : [];
    s.maxAwake = s.maxAwake || 2;
    if (!s.accounts.some(function (a) { return a.id === s.active; })) s.active = s.accounts.length ? s.accounts[0].id : null;
    return s;
  }
  var S = load();
  var saveTimer = 0;
  function saveNow() {
    clearTimeout(saveTimer);
    if (S.journal.length > 300) S.journal.length = 300;
    try { localStorage.setItem(KEY, JSON.stringify(S)); } catch (e) {}
  }
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 200);
  }
  var live = {}; // id → { frame, used, patrol, patrolAt, need }
  // Модули оболочки (ai.js — автоответы, ночной автоответ, шаблоны; bcast.js — рассылка) регистрируются
  // здесь: свой лист, своя кнопка в полосе, своя причина держать аккаунт загруженным.
  var EXT = {};
  function acc(id) { return S.accounts.find(function (a) { return a.id === id; }) || null; }
  // как в Windows-версии (icons.js hvInitials): только буквы и цифры, у номера телефона две последние цифры
  function initials(n) {
    var t = String(n || "").trim();
    var w = t.split(/\s+/).map(function (x) { return x.replace(/[^\p{L}\p{N}]/gu, ""); }).filter(Boolean);
    if (!w.length) return Array.from(t)[0] || "?";
    if (!/\p{L}/u.test(w.join(""))) return w.join("").slice(-2);
    var first = function (x) { return Array.from(x)[0]; };
    if (w[1] && /^\d+$/.test(w[1])) return (first(w[0]) + w[1].slice(0, 2)).toUpperCase();
    return (w[1] ? first(w[0]) + first(w[1]) : Array.from(w[0]).slice(0, 2).join("")).toUpperCase();
  }

  // ---------- связь со страницами аккаунтов (app.js в фрейме вызывает window.__hvHost) ----------
  window.__hvHost = {
    settings: function () { return S.repeat; },
    layout: function (id, d) { chatOpen(id, d && d.chat); },
    /** «Только личные сообщения» для аккаунта (shared/personal.js). */
    personal: function (id) { var a = acc(id); return !!(a && a.personalOnly); },
    /** Ссылка из Max: открываем в Safari (или в приложении), а не во фрейме аккаунта. */
    open: function (id, url) { if (/^(https?:|mailto:|tel:)/i.test(url)) window.open(url, "_blank", "noopener"); },
    /** Уведомление Max из аккаунта: баннер сверху, если это не открытый сейчас аккаунт. */
    notify: function (id, n) { banner(id, n); },
    sort: function () { return EXT.sort && EXT.sort.cfg ? EXT.sort.cfg() : { enabled: false, rules: [] }; },
    /** Свои статусы (shared/labels.js): один набор на все аккаунты. */
    meta: function () { return readStatuses(); },
    statuses: function (list, at) {
      localStorage.setItem("hv:statuses", JSON.stringify({ statuses: list, statusesAt: at }));
      S.accounts.forEach(function (a) { try { var w = win(a.id); if (w && w.__hvStatusesSet) w.__hvStatusesSet(list, at); } catch (e) {} });
    },
    /** «ИИ» в чате: ответ приходит текстом (ai.js). */
    ai: function (id, job) { return EXT.help ? EXT.help(id, job) : Promise.reject(new Error("ИИ ещё загружается")); },
    templates: function () { return EXT.tpl && EXT.tpl.list ? EXT.tpl.list() : []; },
    onAt: function (id) {
      var a = acc(id);
      if (!a || !S.repeat.enabled || !a.repeatOn) return 0;
      return Math.max(S.repeat.enabledAt || 0, a.repeatOnAt || 0);
    },
    report: function (id, data) {
      S.waiting[id] = data.waiting || [];
      S.checked[id] = data.checkedAt || Date.now();
      save();
      renderStrip();
      if (!$("sheet").hidden && sheetKind === "repeat") refreshSheet();
      patrolDone(id, "repeat");
    },
    log: function (id, entry) {
      entry.acc = id;
      entry.ts = Date.now();
      S.journal.unshift(entry);
      save();
    },
  };
  function win(id) {
    var l = live[id];
    try { return l && l.frame && l.frame.contentWindow; } catch (e) { return null; }
  }
  /** Ждёт, пока страница аккаунта загрузит Max, и вызывает go(window фрейма). */
  function whenReady(id, go, ms) {
    var t0 = Date.now();
    (function tick() {
      var w = win(id);
      var r = w && w.__hvRepeat;
      if (r && r.ready()) { try { go(w); } catch (e) {} return; }
      if (!live[id] || !live[id].frame) return;
      if (Date.now() - t0 < (ms || 60000)) setTimeout(tick, 700);
    })();
  }

  // ---------- фреймы аккаунтов и сон ----------
  var pages = $("pages");
  function wake(id) {
    var l = live[id] || (live[id] = {});
    if (l.frame) return l.frame;
    var f = document.createElement("iframe");
    f.name = "hv:" + id;
    f.src = "/";
    f.setAttribute("allow", "camera; microphone; clipboard-read; clipboard-write; fullscreen; autoplay");
    pages.appendChild(f);
    l.frame = f;
    l.loadedAt = Date.now();
    l.used = Date.now();
    renderStrip();
    return f;
  }
  function sleep(id) {
    var l = live[id];
    if (!l || !l.frame) return;
    l.frame.remove();
    l.frame = null;
    l.patrol = false;
    renderStrip();
  }
  function keeps(id) {
    var a = acc(id);
    return id === S.active || (a && a.pinned);
  }
  function enforce() {
    var awake = S.accounts.filter(function (a) { return live[a.id] && live[a.id].frame && !live[a.id].patrol; });
    var over = awake.length - S.maxAwake;
    awake
      .filter(function (a) { return !keeps(a.id); })
      .sort(function (x, y) { return (live[x.id].used || 0) - (live[y.id].used || 0); })
      .forEach(function (a) { if (over-- > 0) sleep(a.id); });
  }
  function show(id) {
    var before = S.active;
    S.active = id;
    if (id && EXT.groups) EXT.groups.reveal(id);
    save();
    document.body.classList.toggle("first", !id);
    if (id) $("home").hidden = true; else mShow($("home"), "fade");
    pages.hidden = !id;
    if (id) {
      var f = wake(id);
      live[id].used = Date.now();
      live[id].patrol = false;
      if (!f.classList.contains("on")) {
        // switching accounts: the page slides in from the side of its account on the strip (back = from the left)
        var ix = function (x) { return S.accounts.findIndex(function (a) { return a.id === x; }); };
        var from = ix(before), to = ix(id);
        if (from < 0 || from === to) mPlay(f, "fade"); else mPlay(f, "slide", to < from);
      }
      Array.prototype.forEach.call(pages.children, function (x) { x.classList.toggle("on", x === f); });
      var fb = null;
      try { fb = f.contentDocument && f.contentDocument.body; } catch (e) {}
      chatOpen(id, fb && fb.classList.contains("hv-chat") && !fb.classList.contains("hv-force-list"));
    } else { renderHome(); chatOpen(null, false); document.body.classList.remove("chat-open"); }
    enforce();
    renderStrip();
    var t = document.querySelector(".tile.on");
    if (t && t.scrollIntoView) t.scrollIntoView({ inline: "nearest", block: "nearest" });
  }

  // Спящие аккаунты с автоповтором по очереди ненадолго просыпаются (пока Hivo Max открыт), чтобы
  // отправить подошедшие повторы. В фоне iPhone замораживает всё приложение, так что только так.
  /** Модуль закончил свою проверку разбуженного аккаунта; когда все закончили — снова спать. */
  function patrolDone(id, who) {
    var l = live[id];
    if (!l || !l.patrol) return;
    if (l.need) delete l.need[who];
    if (!l.need || !Object.keys(l.need).length) finishPatrol(id);
  }
  function finishPatrol(id) {
    var l = live[id];
    if (!l || !l.patrol) return;
    l.patrol = false;
    if (!keeps(id)) setTimeout(function () { if (!keeps(id) && !(live[id] || {}).patrol) sleep(id); }, 1500);
  }
  /** Кому из модулей нужно ненадолго разбудить спящий аккаунт сейчас. */
  function patrolWho(a, now) {
    var who = [];
    if (S.repeat.enabled && a.repeatOn) {
      var due = (S.waiting[a.id] || []).some(function (w) { return w.due <= now; });
      if (due || now - (S.checked[a.id] || 0) > PATROL_EVERY) who.push("repeat");
    }
    Object.keys(EXT).forEach(function (k) { if (EXT[k].wantsPatrol && EXT[k].wantsPatrol(a.id, now)) who.push(k); });
    return who;
  }
  setInterval(function () {
    if (document.hidden) return;
    var now = Date.now();
    var busy = false;
    Object.keys(live).forEach(function (id) {
      var l = live[id];
      if (l.patrol && l.frame) {
        if (now - l.patrolAt > PATROL_MS) finishPatrol(id);
        else busy = true;
      }
    });
    if (busy) return;
    var next = S.accounts
      .filter(function (a) {
        if (live[a.id] && live[a.id].frame) return false;
        if (patrolWho(a, now).length) return true;
        return false;
      })
      .sort(function (x, y) { return (S.checked[x.id] || 0) - (S.checked[y.id] || 0); })[0];
    if (!next) return;
    var who = patrolWho(next, now);
    wake(next.id);
    var l = live[next.id];
    l.patrol = true;
    l.patrolAt = now;
    l.used = 0;
    l.need = {};
    who.forEach(function (x) { l.need[x] = 1; });
    if (l.need.repeat) whenReady(next.id, function (w) { w.__hvRepeat.scan(); }, PATROL_MS);
    Object.keys(EXT).forEach(function (k) { if (l.need[k] && EXT[k].patrol) EXT[k].patrol(next.id); });
  }, 15000);

  // Счётчики непрочитанных: мессенджер пишет их в заголовок страницы, «(3) Max», «MAX (3)».
  setInterval(function () {
    var changed = false;
    S.accounts.forEach(function (a) {
      var w = win(a.id);
      if (!w) return;
      var t = "";
      try { t = w.document.title || ""; } catch (e) { return; }
      if (/^\u2063/.test(t)) return; // a module step writes its answer into the title (app.js)
      var m = /\((\d+)\+?\)/.exec(t);
      var n = m ? Number(m[1]) : 0;
      if (S.unread[a.id] !== n) { S.unread[a.id] = n; changed = true; }
    });
    if (changed) { save(); renderStrip(); }
  }, 3000);

  // ---------- полоса аккаунтов ----------
  function waitingCount() {
    return S.accounts.reduce(function (n, a) { return n + (a.repeatOn ? (S.waiting[a.id] || []).length : 0); }, 0);
  }
  var DRAG = null;
  function renderStrip() {
    if (DRAG && DRAG.busy(renderStrip)) return;
    var h = (EXT.groups ? EXT.groups.strip() : "") + '<div class="accs">';
    S.accounts.forEach(function (a) {
      if (EXT.groups && !EXT.groups.shows(a.id)) return;
      var l = live[a.id], asleep = !(l && l.frame) || l.patrol, u = S.unread[a.id] || 0;
      h += '<button class="tile' + (S.active === a.id ? " on" : "") + (asleep ? " sleep" : "") + '" data-id="' + a.id + '">' +
        '<span class="a" style="background:' + esc(a.color) + '">' + esc(initials(a.name)) +
        (u ? '<span class="badge">' + (u > 99 ? "99+" : u) + "</span>" : "") +
        (asleep && !u ? '<span class="z">' + I.moon + "</span>" : "") +
        '</span><span class="n">' + esc(a.name) + "</span></button>";
    });
    h += '<button class="tile add" data-act="add"><span class="ico">' + I.plus + '</span><span class="n">Добавить</span></button>';
    h += "</div>";
    var row = $("strip").querySelector(".accs"), at = row ? row.scrollLeft : 0;
    $("strip").innerHTML = h;
    if (at) $("strip").querySelector(".accs").scrollLeft = at;
    // motion: a new account's tile pops in, a changed counter bounces (badge), the current one gets its ring with a pop
    var was = stripWas;
    stripWas = {};
    Array.prototype.forEach.call($("strip").querySelectorAll(".tile[data-id]"), function (t) {
      var id = t.dataset.id, b = t.querySelector(".badge"), v = (b ? b.textContent : "") + (t.classList.contains("on") ? "|on" : "");
      stripWas[id] = v;
      if (!was) return;
      if (!(id in was)) return mPlay(t, "pop");
      var old = was[id].split("|");
      if (b && old[0] !== b.textContent) mPlay(b, "badge");
      if (t.classList.contains("on") && old[1] !== "on") mPlay(t.querySelector(".a"), "pop");
    });
    renderTabs();
  }

  // motion: подложка активной кнопки капсулы плавно переезжает (как в Hivogram и iOS 26)
  var indWas = {};
  function slideInd(box, key) {
    if (!box) return;
    var bs = Array.prototype.filter.call(box.children, function (x) { return x.tagName === "BUTTON"; });
    var i = -1;
    bs.forEach(function (b, k) { if (b.classList.contains("open")) i = k; });
    if (i < 0) bs.forEach(function (b, k) { if (i < 0 && b.classList.contains("on")) i = k; });
    var ind = box.querySelector(".tb-ind");
    if (!ind) { ind = document.createElement("span"); ind.className = "tb-ind"; ind.setAttribute("aria-hidden", "true"); box.insertBefore(ind, box.firstChild); }
    ind.style.width = "calc((100% - 8px) / " + bs.length + ")";
    var from = indWas[key];
    if (from === undefined || from < 0 || i < 0) { ind.style.transition = "none"; ind.style.setProperty("--i", i < 0 ? from || 0 : i); ind.offsetWidth; ind.style.transition = ""; }
    else { ind.style.transition = "none"; ind.style.setProperty("--i", from); ind.offsetWidth; ind.style.transition = ""; ind.style.setProperty("--i", i); }
    ind.classList.toggle("off", i < 0);
    indWas[key] = i;
  }
  var stripWas = null, tabsWas = null;
  /** Модули для меню «Функции», в порядке семьи Hivo: Входящие, Рассылка, Автоответы, Автоповтор. */
  function featureItems() {
    var n = waitingCount(), out = [];
    var ib = EXT.inbox && EXT.inbox.tile && EXT.inbox.tile();
    if (ib) out.push(["inbox", ib]);
    ["bcast", "ai"].forEach(function (k) { var x = EXT[k] && EXT[k].tile && EXT[k].tile(); if (x) out.push([k, x]); });
    out.push(["repeat", { icon: I.rep, label: "Автоповтор", on: S.repeat.enabled, badge: n ? String(n) : "",
      sub: "Клиент не ответил на первое сообщение — через сутки оно уйдёт ещё раз" }]);
    // «Заблокировать» — только с заданным паролем (lock.js)
    var lk = EXT.lock && EXT.lock.tile();
    if (lk) out.push(["lock", lk]);
    return out;
  }
  /** Раздел самого Max в открытом аккаунте: его нижнюю панель закрывает наша капсула (maxdom.js, tab). */
  function maxTab(name) {
    var w = S.active && win(S.active);
    try { return !!(w && w.__hvDom && w.__hvDom.tab(name)); } catch (e) { return false; }
  }
  /** Свой номер аккаунта: страница прочла его сама (phone.js); у спящего показываем прошлый. */
  function ownNumber(a) {
    var w = win(a.id), d = "";
    try { d = (w && w.__hvOwnNumber) || ""; } catch (e) {}
    if (d && /^\d{8,15}$/.test(d) && d !== a.phone) { a.phone = d; save(); }
    return a.phone ? "+" + a.phone.replace(/^7(\d{3})(\d{3})(\d\d)(\d\d)$/, "7 $1 $2-$3-$4") : "";
  }
  /** Имя в профиле Max: его видят собеседники, а подпись аккаунта остаётся в Hivo Max (phone.js). */
  function maxName(a) {
    var w = win(a.id), n = "";
    try { n = String((w && w.__hvOwnName) || "").slice(0, 128); } catch (e) {}
    if (n && n !== a.maxName) { a.maxName = n; save(); }
    return a.maxName || "";
  }
  function copyText(text) {
    var t = document.createElement("textarea");
    t.value = text; t.readOnly = true; t.style.cssText = "position:fixed;top:0;opacity:0;font-size:16px";
    document.body.appendChild(t);
    t.select(); t.setSelectionRange(0, text.length);
    try { document.execCommand("copy"); } catch (e) {}
    t.remove();
  }
  /** Что мешает открыть настройки Max в аккаунте: "ok" — открыты (то же в MainActivity.kt, PROFILE_JS). */
  function profileStep(id) {
    var w = win(id);
    try {
      var d = w && w.__hvDom;
      if (!d || !w.document.body) return "wait";
      if (d.tab("settings")) return "ok";
      return d.loggedOut() ? "out" : d.openKey() ? "chat" : "wait";
    } catch (e) { return "wait"; }
  }
  /** Настройки самого Max в аккаунте id. Спящий сначала загружается: ждём до 24 секунд. */
  function openProfile(id) {
    closeSheet();
    if (S.active !== id) show(id);
    var left = 60, last = "", same = 0;
    (function again() {
      // человек уже ушёл в другое место: ничего не открываем за его спиной
      if (S.active !== id || sheetKind) return;
      var v = profileStep(id);
      same = v === last ? same + 1 : 1; last = v;
      if (v === "ok") return;
      if (v === "out" && same >= 3) return note("Сначала войдите в Max в этом аккаунте");
      if (v === "chat" && same >= 3) return note("Выйдите из открытого чата и попробуйте ещё раз");
      if (left-- <= 0) return note("Max не успел загрузиться. Попробуйте ещё раз");
      setTimeout(again, 400);
    })();
  }
  /** «Профиль в Max»: если аккаунтов несколько, сначала спрашивает, чей. */
  function pickProfile() {
    if (S.accounts.length < 2) return S.accounts[0] && openProfile(S.accounts[0].id);
    menuBox("Чей профиль в Max открыть", "", S.accounts.map(function (a) {
      var sub = maxName(a) ? "В Max: " + maxName(a) : ownNumber(a);
      return ["profile:" + a.id, '<span class="av" style="background:' + esc(a.color) + '">' + esc(initials(a.name)) + "</span>",
        "<span class=\"who\"><b>" + esc(a.name) + "</b>" + (sub ? "<small>" + esc(sub) + "</small>" : "") + "</span>" + (a.id === S.active ? I.check : ""), "acc"];
    }));
    mRows($("menu").querySelectorAll("button"));
  }
  /** Короткое сообщение внизу, исчезает само. */
  function note(text) {
    var n = document.createElement("div");
    n.className = "note-pop"; n.setAttribute("role", "status"); n.textContent = text;
    document.body.appendChild(n);
    mPlay(n, "rise");
    setTimeout(function () { mHide(n, "rise", function () { n.remove(); }); }, 3500);
  }
  // Нижняя панель модулей, как вкладки iOS. Пока в аккаунте открыт чат, она прячется — чату нужна высота.
  function renderTabs() {
    var n = waitingCount(), cur = $("sheet").hidden ? "" : sheetKind;
    var items = [];
    var ch = EXT.chats && EXT.chats.tile && EXT.chats.tile();
    if (ch) items.push(["chats", Object.assign({}, ch, { label: "Чаты" })]);
    // Внизу 3 вкладки: Чаты, Функции, Настройки. «Функции» открывает меню со всеми модулями
    // (Входящие, Рассылка, Автоответы, Автоповтор); на её значке — счётчики модулей, кроме непрочитанных.
    var fx = featureItems(), fb = 0, fwarn = false;
    fx.forEach(function (it) { if (it[0] !== "inbox") fb += Number(it[1].badge) || 0; fwarn = fwarn || !!it[1].warn; });
    items.push(["features", { icon: I.grid, label: "Функции", on: true, dot: false, badge: fb ? String(fb) : "", warn: fwarn }]);
    items.push(["settings", { icon: I.gear, label: "Настройки", on: true }]);
    $("tabs").innerHTML = items.map(function (it) {
      var x = it[1];
      return '<button data-act="' + it[0] + '" class="' + (cur === it[0] || (it[0] === "settings" && /^(settings|tpl|sort|lock|groups)$/.test(cur)) || (it[0] === "features" && /^(features|inbox|bcast|ai|repeat)$/.test(cur)) ? "on" : "") + '"><span class="ti' + (x.on ? "" : " off") + '">' + x.icon +
        (x.badge ? '<span class="badge' + (x.warn ? " warn" : "") + '">' + x.badge + "</span>" : x.on && x.dot !== false && it[0] !== "settings" && it[0] !== "inbox" ? '<span class="dot' + (x.warn ? " warn" : "") + '"></span>' : "") +
        "</span>" + x.label + "</button>";
    }).join("");
    slideInd($("tabs"), "tabs");
    // motion: a tab's counter or dot that appears or changes bounces in
    var was = tabsWas;
    tabsWas = {};
    Array.prototype.forEach.call($("tabs").querySelectorAll("[data-act]"), function (b) {
      var m = b.querySelector(".badge,.dot"), v = m ? m.className + ":" + m.textContent : "";
      tabsWas[b.dataset.act] = v;
      if (was && m && was[b.dataset.act] !== v) mPlay(m, "badge");
    });
  }
  /** Фрейм сообщает, открыт ли в нём чат (app.js) — тогда прячем нижнюю панель. */
  function chatOpen(id, open) {
    if (id !== S.active) return;
    var b = document.body.classList;
    if (!open && b.contains("chat-open")) b.add("chat-left"); // полоса аккаунтов возвращается с анимацией (shell.css)
    b.toggle("chat-open", !!open);
  }

  // Долгое нажатие: меню аккаунта, а если плитку потянуть, она встаёт на новое место (dragstrip.js)
  DRAG = window.hvDragStrip($("strip"), {
    tile: ".tile[data-id]",
    menu: openMenu,
    drop: function (id, target) {
      var a = acc(id), to = S.accounts.indexOf(acc(target));
      if (a && to >= 0) { S.accounts.splice(S.accounts.indexOf(a), 1); S.accounts.splice(to, 0, a); save(); }
      renderStrip();
    },
  });
  $("strip").addEventListener("click", function (e) {
    var t = e.target.closest("[data-id],[data-act]");
    if (!t) return;
    if (t.dataset.id) {
      if (t.dataset.id === S.active) openMenu(t.dataset.id);
      else show(t.dataset.id);
    } else if (t.dataset.act === "groups") openGroups();
    else if (t.dataset.act === "add") openSheet("add");
    else if (t.dataset.act === "repeat") openSheet("repeat");
    else if (t.dataset.act === "features") openSheet("features");
    else if (t.dataset.act === "settings") openSheet("settings");
    else if (EXT[t.dataset.act]) openSheet(t.dataset.act);
  });

  $("tabs").addEventListener("click", function (e) {
    var t = e.target.closest("[data-act]");
    if (!t) return;
    var k = t.dataset.act;
    if (k === "features") return fmenu ? closeFmenu() : openFmenu(t);
    closeFmenu();
    if (k === "chats") maxTab("chats");
    if (!$("sheet").hidden && sheetKind === k) return closeSheet();
    openSheet(k);
  });
  // «Функции»: стеклянное меню выплывает над кнопкой (как контекстное меню iOS 26), экран под ним остаётся
  var fmenu = null;
  function openFmenu(btn) {
    var m = document.createElement("div");
    m.id = "fmenu";
    m.setAttribute("role", "menu");
    var its = featureItems();
    m.innerHTML = its.map(function (it) {
      var x = it[1];
      return '<button role="menuitem" data-k="' + it[0] + '"><span class="ic">' + x.icon + "</span><span class=\"fl\"><b>" + x.label + "</b><small>" +
        esc(it[0] === "lock" ? "вход по паролю" : it[0] === "inbox" ? (x.badge ? "новых: " + x.badge : "новых нет") : x.on ? (x.badge && it[0] === "repeat" ? "ждут повтора: " + x.badge : "включено") : "выключено") + "</small></span>" +
        (x.badge ? '<span class="pillc' + (x.warn ? " warn" : "") + '">' + x.badge + "</span>" : "") + "</button>";
    }).join("");
    var r = btn.getBoundingClientRect();
    document.body.appendChild(m);
    var w = m.offsetWidth, left = Math.max(12, Math.min(innerWidth - w - 12, r.left + r.width / 2 - w / 2));
    m.style.left = left + "px";
    m.style.setProperty("--ox", (r.left + r.width / 2 - left) + "px");
    fmenu = m;
    btn.classList.add("open");
    slideInd($("tabs"), "tabs");
    m.addEventListener("click", function (e) {
      var b = e.target.closest("[data-k]");
      if (b) { closeFmenu(); if (b.dataset.k === "lock") EXT.lock.lock(); else openSheet(b.dataset.k); }
    });
  }
  function closeFmenu() {
    if (!fmenu) return;
    var m = fmenu;
    fmenu = null;
    var b = document.querySelector('#tabs [data-act="features"]');
    if (b) b.classList.remove("open");
    slideInd($("tabs"), "tabs");
    m.classList.add("out");
    setTimeout(function () { m.remove(); }, 160);
  }
  document.addEventListener("click", function (e) {
    if (fmenu && !e.target.closest("#fmenu") && !e.target.closest('#tabs [data-act="features"]')) closeFmenu();
  }, true);

  // ---------- первый запуск ----------
  function renderHome() {
    $("home").innerHTML =
      '<div class="logo"><img src="/_hv/a/icon-180.png" alt=""></div><h1>Hivo Max</h1><p>Все ваши аккаунты Max в одном окне</p>' +
      '<div class="feat">' + I.shield + "<div><b>Отдельный вход</b><span>У каждого аккаунта свои данные, как в разных браузерах</span></div></div>" +
      '<div class="feat">' + I.inbox + "<div><b>Входящие</b><span>Непрочитанные чаты всех аккаунтов в одном списке</span></div></div>" +
      '<div class="feat">' + I.rep + "<div><b>Автоповтор</b><span>Клиент не ответил на первое сообщение — через сутки оно уйдёт ещё раз</span></div></div>" +
      '<div class="feat">' + I.sleepi + "<div><b>Бережёт память</b><span>Давно не открытые аккаунты засыпают сами</span></div></div>" +
      '<button class="btn" data-act="add">Добавить первый аккаунт</button><button class="btn ghost" data-act="restore">Восстановить из копии</button>' +
      '<p class="note">Откроется настоящий Max для браузера. Вход по номеру телефона и коду из СМС.</p>';
  }
  $("home").addEventListener("click", function (e) { var b = e.target.closest("[data-act]"); if (!b) return; if (b.dataset.act === "restore") { openSheet("settings"); pickBackup(); } else openSheet(b.dataset.act); });

  // ---------- листы ----------
  var sheetKind = "", tab = "settings", editId = null, pickColor = null;
  function openSheet(kind, id) {
    sheetKind = kind;
    editId = id || null;
    if (kind === "add" || kind === "edit") {
      var a = id ? acc(id) : null;
      pickColor = a ? a.color : COLORS[S.accounts.length % COLORS.length];
    }
    if (EXT[kind] && EXT[kind].open) EXT[kind].open(id);
    var sh = $("sheet"), wasOpen = !sh.hidden && !sh._mOut;
    if (sh._mOut) sh._mOut(true);
    sh.hidden = false;
    sh.scrollTop = 0;
    sheetAt = "";
    renderSheet();
    // motion: the panel rises in (another panel over an open one slides in), its cards cascade
    mPlay(sh, wasOpen ? "slide" : "rise");
    mRows(sh.querySelectorAll(".sh-body > .card, .sh-body > .stat"));
    renderTabs();
    if (kind === "repeat") S.accounts.forEach(function (a) { var w = win(a.id); if (w && w.__hvRepeat && w.__hvRepeat.ready()) w.__hvRepeat.scan({ dry: true }); });
  }
  function closeSheet() { sheetKind = ""; mHide($("sheet"), "rise"); renderTabs(); }
  function left(ms) {
    var s = Math.max(0, Math.floor(ms / 1000));
    if (s < 60) return "меньше минуты";
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h ? h + " ч " + m + " мин" : m + " мин";
  }
  function when(ts) {
    var d = new Date(ts), now = new Date();
    var hm = d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
    if (d.toDateString() === now.toDateString()) return "сегодня в " + hm;
    var y = new Date(now); y.setDate(now.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return "вчера в " + hm;
    return d.toLocaleDateString("ru-RU", { day: "numeric", month: "short" }) + " в " + hm;
  }
  var RESULT = { sent: ["повтор отправлен", "ok"], replied: ["клиент ответил", "hand"], own: ["вы написали сами", "hand"], cancel: ["отменено вами", "mute"], late: ["не отправлено: прошло больше 3 суток", "bad"], error: ["ошибка", "bad"] };
  var FEAT_SUB = { inbox: "Непрочитанные чаты всех аккаунтов в одном списке", bcast: "Сообщение по списку номеров, по одному с паузой", ai: "Ответы по правилам и с помощью ИИ, шаблоны" };
  /** Разделы, которые открываются из «Настроек»: у них есть стрелка назад. */
  var SUB = /^(tpl|sort|night|lock|groups)$/;
  var GO = '<span class="go">' + I.right + "</span>";
  function head(title, titled) {
    return '<div class="sh-head">' + (SUB.test(sheetKind) ? '<button class="x back" data-act="back" aria-label="Назад в настройки">' + I.left + "</button>" : "") +
      "<h1" + (titled ? ' class="hv-titled"' : "") + ">" + title + '</h1><button class="x" data-act="close" aria-label="Закрыть">' + I.x + "</button></div>";
  }
  function accDot(id) { var a = acc(id); return a ? '<span class="who"><i style="--c:' + esc(a.color) + '"></i>' + esc(a.name) + "</span>" : ""; }

  // Где стоял лист: тот же лист и та же вкладка после перерисовки остаются на месте.
  var sheetAt = "";
  function sheetPlace() {
    var seg = $("sheet").querySelector(".seg .on");
    return sheetKind + "|" + (editId || "") + "|" + (seg ? Array.prototype.indexOf.call(seg.parentNode.children, seg) : "");
  }
  /** Перерисовка сама по себе (таймер, фоновая проверка): не мешает человеку, который печатает. */
  function refreshSheet() {
    var f = document.activeElement;
    if (f && $("sheet").contains(f) && /^(INPUT|TEXTAREA|SELECT)$/.test(f.tagName) && !/^(checkbox|radio|button|range)$/.test(f.type)) return;
    renderSheet();
  }
  function renderSheet() {
    var el = $("sheet"), s = S.repeat, h = "";
    if (EXT[sheetKind]) h = EXT[sheetKind].render();
    else if (sheetKind === "features") {
      h = head("Функции", true) + '<div class="sh-body"><div class="card">' + featureItems().map(function (it) {
        var x = it[1];
        return '<div class="row" data-open="' + it[0] + '"><span class="ic">' + x.icon + "</span><div><b>" + x.label + "</b><small>" +
          esc(x.sub || FEAT_SUB[it[0]] || "") + (x.on ? "" : " · выключено") + "</small></div>" +
          (x.badge ? '<span class="pillc' + (x.warn ? " warn" : "") + '">' + x.badge + "</span>" : "") + GO + "</div>";
      }).join("") + "</div></div>";
    }
    else if (sheetKind === "repeat") {
      var all = [];
      S.accounts.forEach(function (a) { if (a.repeatOn) (S.waiting[a.id] || []).forEach(function (w) { all.push(Object.assign({ acc: a.id }, w)); }); });
      all.sort(function (x, y) { return x.due - y.due; });
      h = head("Автоповтор") + '<div class="seg">' +
        [["settings", "Настройки"], ["waiting", "Ждут" + (all.length ? " · " + all.length : "")], ["journal", "Журнал"]].map(function (t) {
          return '<button data-tab="' + t[0] + '" class="' + (tab === t[0] ? "on" : "") + '">' + t[1] + "</button>";
        }).join("") + '</div><div class="sh-body">';
      if (tab === "settings") {
        h += '<div class="card"><label class="row"><div><b>Включить автоповтор</b><small>' +
          (s.enabled ? "Повтор через " + (s.delayHours === 24 ? "сутки" : s.delayHours + " ч") + ", если клиент не ответил" : "Выключен") +
          '</small></div><input type="checkbox" class="sw" data-k="enabled"' + (s.enabled ? " checked" : "") + "></label>" +
          '<p class="note">Только личные чаты, начатые после включения, где пока одно ваше сообщение и ни одного от клиента. Ответил клиент или вы написали сами — повтор отменяется.</p></div>';
        h += '<div class="sec">Аккаунты</div><div class="card">' + (S.accounts.length ? S.accounts.map(function (a) {
          var n = (S.waiting[a.id] || []).length;
          return '<label class="row"><span class="av" style="background:' + esc(a.color) + '">' + esc(initials(a.name)) + "</span><div><b>" + esc(a.name) + "</b><small>" +
            (a.repeatOn ? '<span class="on-dot"></span>ждут повтора: ' + n : '<span class="on-dot off"></span>выключен') + '</small></div><input type="checkbox" class="sw" data-acc="' + a.id + '"' + (a.repeatOn ? " checked" : "") + "></label>";
        }).join("") : '<p class="note">Сначала добавьте аккаунт.</p>') + "</div>";
        h += '<div class="sec">Когда и что отправлять</div><div class="card">' +
          '<label class="row"><div><b>Повторить, если нет ответа</b></div><select data-k="delayHours">' +
          [[6, "через 6 ч"], [12, "через 12 ч"], [24, "через сутки"], [48, "через 2 суток"], [72, "через 3 суток"]].map(function (o) {
            return '<option value="' + o[0] + '"' + (s.delayHours === o[0] ? " selected" : "") + ">" + o[1] + "</option>";
          }).join("") + "</select></label>" +
          '<label class="row"><div><b>Что отправить</b></div><select data-k="mode"><option value="same"' + (s.mode === "same" ? " selected" : "") + '>то же сообщение</option><option value="custom"' + (s.mode === "custom" ? " selected" : "") + ">свой текст</option></select></label>" +
          (s.mode === "custom" ? '<textarea data-k="customText" rows="3">' + esc(s.customText) + "</textarea>" : "") +
          '<label class="row"><div><b>Не отправлять ночью</b><small>' + s.nightFrom + ":00–" + s.nightTo + ':00 → уйдёт утром</small></div><input type="checkbox" class="sw" data-k="nightHold"' + (s.nightHold ? " checked" : "") + "></label>" +
          '<label class="row"><div><b>Повторов в сутки на аккаунт</b></div><input type="number" min="1" max="500" data-k="dailyLimit" value="' + s.dailyLimit + '"></label></div>';
        h += '<div class="sec">Как это работает на iPhone</div><div class="card"><p class="note">iPhone не даёт сайтам работать в фоне, поэтому повтор отправляется, пока Hivo Max открыт. Спящие аккаунты с повтором по очереди ненадолго просыпаются, чтобы его отправить. Если срок прошёл, пока Hivo Max был закрыт, повтор уйдёт при следующем открытии, но не позже чем через 3 суток после срока.</p></div>';
      } else if (tab === "waiting") {
        h += all.length ? '<p class="hint">Клиент пока не ответил на ваше первое сообщение.</p><div class="card">' + all.map(function (w) {
          var ms = w.due - Date.now();
          return '<div class="item"><div class="top"><b>' + esc(w.name) + '</b><span class="' + (ms < 3600000 ? "soon" : "due") + '">' + (ms > 0 ? "через " + left(ms) : "при проверке") + "</span></div>" + accDot(w.acc) +
            '<div class="prev">Вы, ' + when(w.sentAt) + ": " + esc(w.preview) + '</div><div class="acts"><button data-do="now" data-acc="' + w.acc + '" data-chat="' + esc(w.chatId) + '">Повторить сейчас</button><button class="mute" data-do="cancel" data-acc="' + w.acc + '" data-chat="' + esc(w.chatId) + '">Не повторять</button></div></div>';
        }).join("") + "</div>" : '<p class="empty">' + (s.enabled ? "Сейчас никто не ждёт повтора." : "Автоповтор выключен.") + "</p>";
      } else {
        h += S.journal.length ? '<div class="card">' + S.journal.slice(0, 100).map(function (j) {
          var r = RESULT[j.result] || [j.result, "mute"];
          return '<div class="item"><div class="top"><b>' + esc(j.name) + '</b><span class="time">' + when(j.ts) + "</span></div>" + accDot(j.acc) +
            '<div class="res ' + r[1] + '">' + r[0] + (j.manual ? " (вручную)" : "") + (j.reason ? ": " + esc(j.reason) : "") + "</div>" + (j.preview ? '<div class="prev">' + esc(j.preview) + "</div>" : "") + "</div>";
        }).join("") + "</div>" : '<p class="empty">Журнал пуст.</p>';
      }
      h += "</div>";
    } else if (sheetKind === "add" || sheetKind === "edit") {
      var a = editId ? acc(editId) : null;
      h = head(a ? "Изменить аккаунт" : "Новый аккаунт") + '<div class="sh-body"><div class="card" style="padding:14px 16px">' +
        (a ? "" : '<p class="note" style="margin-top:0">Откроется Max для браузера. На экране входа выберите «Войти по номеру телефона» и введите код, который придёт в СМС или в Max на другом устройстве. (QR-код на том же iPhone не отсканировать.)</p>') +
        '<div class="lbl">Название</div><input type="text" id="accName" maxlength="40" placeholder="Например, Работа" value="' + esc(a ? a.name : "") + '">' +
        '<p class="note">Подпись видна только вам. Собеседники видят имя из профиля Max' + (a && maxName(a) ? ": " + esc(maxName(a)) : "") + '.</p>' +
        '<div class="lbl">Цвет</div><div class="colors">' + COLORS.map(function (c) { return '<button data-color="' + c + '" class="' + (c === pickColor ? "on" : "") + '" style="background:' + c + '" aria-label="Цвет"></button>'; }).join("") + "</div></div>" +
        '<div style="padding:0 14px"><button class="btn" data-act="saveacc">' + (a ? "Сохранить" : "Добавить и войти") + '</button><button class="btn ghost" data-act="close">Отмена</button></div></div>';
    } else if (sheetKind === "settings") {
      h = head("Настройки", true) + '<div class="sh-body"><div class="sec">Аккаунты</div><div class="card">' + (S.accounts.map(function (a) {
        return '<div class="row" data-menu="' + a.id + '"><span class="av" style="background:' + esc(a.color) + '">' + esc(initials(a.name)) + "</span><div><b>" + esc(a.name) + "</b><small>" +
          (live[a.id] && live[a.id].frame ? "загружен" : "спит") + (a.pinned ? " · не усыплять" : "") + "</small>" + (maxName(a) ? "<small>В Max: " + esc(maxName(a)) + "</small>" : "") + "<small>" + esc(ownNumber(a) || "Откройте, чтобы увидеть номер") + "</small></div>" + GO + "</div>";
      }).join("") || '<p class="note">Аккаунтов пока нет.</p>') +
        (S.accounts.length ? '<div class="row" data-act="maxprofile"><span class="ic">' + I.person + "</span><div><b>Профиль в Max</b><small>Имя, фото, номер и настройки самого Max</small></div>" + GO + "</div>" : "") + "</div>" +
        '<div class="sec">Чаты и ответы</div><div class="card">' + ["ai", "groups", "tpl", "sort", "lock"].map(function (k) {
          var x = EXT[k] && EXT[k].row && EXT[k].row();
          return x ? '<div class="row" data-open="' + k + '"><span class="ic">' + x.icon + "</span><div><b>" + x.title + "</b><small>" + x.sub + '</small></div>' + GO + "</div>" : "";
        }).join("") + "</div>" +
        '<div class="sec">Память</div><div class="card"><div class="row"><div><b>Загружено одновременно</b><small>Больше — быстрее переключение, но iPhone может выгрузить страницу</small></div>' +
        '<div class="stepper"><button data-step="-1" aria-label="Меньше">−</button><span>' + S.maxAwake + '</span><button data-step="1" aria-label="Больше">+</button></div></div></div>' +
        '<div class="sec">Резервная копия</div><div class="card"><div class="row"><div><b>Сохранить в файл</b><small>Аккаунты, настройки, шаблоны, метки и заметки. Без входов в Max и без ключа ИИ.</small></div><button class="pill" data-act="backup">Сохранить</button></div>' +
        '<div class="row"><div><b>Восстановить из файла</b><small>Подходит и файл из Windows-версии. Новые аккаунты попросят войти заново.</small></div><button class="pill" data-act="restore">Открыть</button></div>' + (backupNote ? '<p class="note">' + backupNote + "</p>" : "") + "</div>" +
        (window.__hvNoPw ? "" : '<div class="sec">Hivo Max</div><div class="card"><div class="row"><div><b>Выйти из Hivo Max</b><small>Понадобится пароль. Входы в Max сохранятся.</small></div><button class="btn danger" style="width:auto;margin:0;padding:6px" data-act="logout">Выйти</button></div></div></div>');
    }
    var old = el.querySelector(".sh-body"), top = old ? old.scrollTop : 0, chips = el.querySelector(".chips"), side = chips ? chips.scrollLeft : 0;
    el.innerHTML = h;
    var place = sheetPlace(), body = el.querySelector(".sh-body");
    if (place === sheetAt) {
      if (body) body.scrollTop = top;
      chips = el.querySelector(".chips");
      if (chips) chips.scrollLeft = side;
    }
    sheetAt = place;
  }
  // motion: switching a panel's tabs (.seg) slides the new tab in from its side
  $("sheet").addEventListener("click", function (e) {
    var b = e.target.closest(".seg button");
    if (!b || b.classList.contains("on")) return;
    var all = Array.prototype.slice.call(b.parentNode.children), cur = b.parentNode.querySelector(".on");
    var back = all.indexOf(b) < all.indexOf(cur);
    setTimeout(function () {
      var body = $("sheet").querySelector(".sh-body");
      mPlay(body, "slide", back);
    }, 0);
  }, true);
  $("sheet").addEventListener("click", function (e) {
    var x = EXT[sheetKind];
    if (x && x.click && x.click(e)) return;
    var o = e.target.closest("[data-open]");
    if (o) return openSheet(o.dataset.open);
    var t = e.target.closest("[data-tab],[data-act],[data-do],[data-color],[data-step],[data-menu]");
    if (!t) return;
    if (t.dataset.tab) { tab = t.dataset.tab; return renderSheet(); }
    if (t.dataset.color) { pickColor = t.dataset.color; var nm = $("accName") ? $("accName").value : ""; renderSheet(); if ($("accName")) $("accName").value = nm; return; }
    if (t.dataset.step) { S.maxAwake = Math.max(1, Math.min(4, S.maxAwake + Number(t.dataset.step))); save(); enforce(); return renderSheet(); }
    if (t.dataset.menu) return openMenu(t.dataset.menu);
    if (t.dataset.do) return chatAction(t.dataset.do, t.dataset.acc, t.dataset.chat, t);
    var act = t.dataset.act;
    if (act === "close") return closeSheet();
    if (act === "maxprofile") return pickProfile();
    if (act === "add") return openSheet("add");
    if (act === "back") { openSheet("settings"); return mPlay($("sheet"), "slide", true); }
    if (act === "logout") { location.href = "/_hv/logout"; return; }
    if (act === "backup") return saveBackup();
    if (act === "restore") return pickBackup();
    if (act === "saveacc") {
      var name = ($("accName").value || "").trim() || "Аккаунт " + (S.accounts.length + 1);
      if (editId) {
        var a = acc(editId);
        a.name = name; a.color = pickColor;
        save(); closeSheet(); renderStrip();
      } else {
        var id = "a" + Date.now().toString(36);
        S.accounts.push({ id: id, name: name, color: pickColor, repeatOn: false, repeatOnAt: 0 });
        if (EXT.groups) EXT.groups.added(id);
        save(); closeSheet(); show(id);
      }
    }
  });
  $("sheet").addEventListener("input", function (e) {
    var x = EXT[sheetKind];
    if (x && x.input) x.input(e);
  });
  $("sheet").addEventListener("change", function (e) {
    var x = EXT[sheetKind];
    if (x) { if (x.change) x.change(e); return; }
    var t = e.target, s = S.repeat;
    if (t.dataset.acc) {
      var a = acc(t.dataset.acc);
      a.repeatOn = t.checked;
      if (t.checked) a.repeatOnAt = Date.now();
      else S.waiting[a.id] = [];
    } else if (t.dataset.k) {
      var k = t.dataset.k;
      if (k === "enabled") {
        if (t.checked && !s.enabled) s.enabledAt = Date.now();
        s.enabled = t.checked;
      } else if (k === "nightHold") s.nightHold = t.checked;
      else if (k === "delayHours" || k === "dailyLimit") s[k] = Math.max(1, Math.min(500, Number(t.value) || s[k]));
      else s[k] = t.value;
    } else return;
    save();
    if (t.dataset.k !== "customText") renderSheet();
    renderStrip();
    S.accounts.forEach(function (x) { var w = win(x.id); if (w && w.__hvRepeat && w.__hvRepeat.ready()) w.__hvRepeat.scan({ dry: true }); });
  });
  /** «Повторить сейчас» / «Не повторять» из общего списка: будим аккаунт, если он спит. */
  function chatAction(what, id, chatId, btn) {
    if (btn) btn.disabled = true;
    if (!(live[id] && live[id].frame)) {
      wake(id);
      live[id].patrol = true;
      live[id].patrolAt = Date.now();
    }
    whenReady(id, function (w) {
      var p = what === "now" ? w.__hvRepeat.now(chatId) : (w.__hvRepeat.cancel(chatId), Promise.resolve(true));
      Promise.resolve(p).then(function () { renderSheet(); });
    }, PATROL_MS);
  }

  // ---------- меню аккаунта ----------
  /** Меню групп: без аккаунта — какую группу показывать, с аккаунтом — в какой группе он. */
  function openGroups(id) {
    var a = id ? acc(id) : null;
    menuBox(a ? "Группа для «" + a.name + "»" : "Показывать аккаунты", id || "", EXT.groups.menu(id));
  }
  function openMenu(id) {
    var a = acc(id);
    if (!a) return;
    var i = S.accounts.indexOf(a), up = live[id] && live[id].frame;
    var items = [
      ownNumber(a) ? ["number", I.copy, "Скопировать " + esc(ownNumber(a))] : null,
      ["edit", I.edit, "Изменить"],
      ["reload", I.reload, "Перезагрузить"],
      up && id !== S.active ? ["sleep", I.moon, "Усыпить сейчас"] : null,
      ["pin", I.pin, a.pinned ? "Можно усыплять" : "Не усыплять"],
      ["personal", I.person, (a.personalOnly ? "✓ " : "") + "Только личные сообщения"],
      EXT.groups ? ["group", I.folder, "Группа" + (EXT.groups.of(id) ? " · " + esc(EXT.groups.of(id).name) : "")] : null,
      i > 0 ? ["left", I.left, "Левее"] : null,
      i < S.accounts.length - 1 ? ["right", I.right, "Правее"] : null,
      ["del", I.trash, "Удалить", "danger"],
    ].filter(Boolean);
    menuBox(a.name, id, items);
  }
  function menuBox(title, id, items) {
    $("menu").innerHTML = '<div class="box"><div class="ttl">' + esc(title) + "</div>" + items.map(function (x) {
      return '<button data-m="' + x[0] + '" class="' + (x[3] || "") + '">' + x[1] + x[2] + "</button>";
    }).join("") + "</div>";
    $("menu").dataset.id = id;
    var m = $("menu");
    if (m._mOut) m._mOut(true);
    m.hidden = false;
    // motion: the dim fades in, the list rises from the bottom (motion.css fade + sheet)
    m.querySelector(".box").classList.add("hv-m-nested");
    mPlay(m, "fade");
    mPlay(m.querySelector(".box"), "sheet");
  }
  function closeMenu() {
    var m = $("menu"), box = m.querySelector(".box");
    if (box) box.classList.add("hv-m-sheet");
    mHide(m, "fade");
  }
  $("menu").addEventListener("click", function (e) {
    var id = $("menu").dataset.id, a = acc(id), b = e.target.closest("[data-m]");
    closeMenu();
    if (b && b.dataset.m === "groups-set") return openSheet("groups");
    if (b && b.dataset.m.indexOf("group:") === 0) return EXT.groups.pick(b.dataset.m.slice(6), id);
    if (b && b.dataset.m.indexOf("profile:") === 0) return openProfile(b.dataset.m.slice(8));
    if (!b || !a) return;
    var i = S.accounts.indexOf(a);
    switch (b.dataset.m) {
      case "number": return copyText(ownNumber(a));
      case "edit": return openSheet("edit", id);
      case "group": return setTimeout(function () { openGroups(id); }, 0);
      case "reload": sleep(id); if (S.active === id) show(id); return;
      case "sleep": return sleep(id);
      case "pin": a.pinned = !a.pinned; break;
      case "personal":
        a.personalOnly = !a.personalOnly;
        try { var pw = win(id); if (pw && pw.__hvPersonalSet) pw.__hvPersonalSet(a.personalOnly); } catch (e) {}
        break;
      case "left": S.accounts.splice(i, 1); S.accounts.splice(i - 1, 0, a); break;
      case "right": S.accounts.splice(i, 1); S.accounts.splice(i + 1, 0, a); break;
      case "del":
        hvConfirm("Удалить аккаунт «" + a.name + "» из Hivo Max? Вход в Max на этом iPhone будет забыт.", { ok: "Удалить", danger: true }).then(function (ok) {
          if (!ok || !acc(id)) return;
          var k = S.accounts.indexOf(a);
          forget(id);
          S.accounts.splice(k, 1);
          if (EXT.groups) EXT.groups.put(id, "");
          delete S.waiting[id]; delete S.unread[id]; delete S.checked[id];
          if (S.active === id) S.active = S.accounts.length ? S.accounts[0].id : null;
          save();
          show(S.active);
        });
        return;
    }
    save();
    renderStrip();
    if (sheetKind === "settings") renderSheet();
  });
  /** Стирает данные аккаунта (его ключи localStorage и базы IndexedDB с меткой «hv:<id>:»). */
  function forget(id) {
    sleep(id);
    Object.keys(EXT).forEach(function (k) { if (EXT[k].forget) EXT[k].forget(id); });
    var P = "hv:" + id + ":";
    try {
      for (var k = localStorage.length - 1; k >= 0; k--) { var key = localStorage.key(k); if (key && key.indexOf(P) === 0) localStorage.removeItem(key); }
    } catch (e) {}
    try {
      if (indexedDB.databases) indexedDB.databases().then(function (l) { l.forEach(function (d) { if (d.name && d.name.indexOf(P) === 0) indexedDB.deleteDatabase(d.name); }); });
    } catch (e) {}
  }

  // ---------- баннер о новом сообщении в другом аккаунте (как в Hovi Space) ----------
  var bannerTimer = 0;
  function banner(id, n) {
    var a = acc(id);
    if (!a || (id === S.active && !document.hidden) || (EXT.groups && EXT.groups.silent(id))) return;
    var el = $("banner");
    el.innerHTML = '<span class="av" style="background:' + esc(a.color) + '">' + esc(initials(a.name)) + '</span><div><b>' + esc(n.title || "Max") + "</b><small>" + esc(a.name) + " · " + esc(String(n.body || "").slice(0, 120)) + "</small></div>";
    el.dataset.id = id;
    el.dataset.nid = n.nid || "";
    if (el._mOut) el._mOut(true);
    if (el.hidden) { el.hidden = false; mPlay(el, "drop"); } else mPlay(el, "flash"); // a newer message in the shown banner: accent wash
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(function () { mHide(el, "drop"); }, 5000);
  }
  $("banner").addEventListener("click", function () {
    var el = $("banner"), id = el.dataset.id, nid = el.dataset.nid;
    clearTimeout(bannerTimer);
    mHide(el, "drop");
    if (!acc(id)) return;
    closeSheet();
    show(id);
    if (nid) whenReady(id, function (w) { if (w.__hvNotifClick) w.__hvNotifClick(nid); }, 30000);
  });

  // ---------- клавиатура: iPhone сдвигает всё приложение вверх и не всегда возвращает ----------
  if (window.visualViewport) {
    var vv = window.visualViewport;
    var fit = function () {
      var kb = window.innerHeight - vv.height > 120;
      document.body.classList.toggle("kb", kb);
      if (!kb && (window.scrollY || document.documentElement.scrollTop)) window.scrollTo(0, 0);
    };
    document.addEventListener("focusout", function () { setTimeout(function () { if (!document.body.classList.contains("kb")) window.scrollTo(0, 0); }, 120); });
    vv.addEventListener("resize", fit);
    fit();
  }

  // ---------- резервная копия (тот же формат, что у Windows-версии: Backup {app, version, accounts, …}) ----------
  var backupNote = "";
  function readStatuses() { try { return JSON.parse(localStorage.getItem("hv:statuses")); } catch (e) { return null; } }
  function metaOf(id) { try { return JSON.parse(localStorage.getItem("hv:" + id + ":hv-meta-v1")); } catch (e) { return null; } }
  function backupData() {
    flushAll();
    var j = function (k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
    var ai = j("hv.ai") || {};
    var meta = {};
    S.accounts.forEach(function (a) { var m = metaOf(a.id); if (m) meta[a.id] = m; });
    return {
      app: "Hivo Max", version: 1, saved_at: Math.floor(Date.now() / 1000),
      accounts: S.accounts.map(function (a) { return { id: a.id, name: a.name, color: a.color, keep_awake: !!a.pinned, personal_only: !!a.personalOnly }; }),
      settings: null,
      templates: j("hv.tpl") || [],
      sort: j("hv.sort"),
      meta: meta,
      groups: S.groups,
      // только у iPhone: модули оболочки (ключ ИИ и очередь рассылки не сохраняются)
      ios: { repeat: S.repeat, maxAwake: S.maxAwake, repeatOn: S.accounts.filter(function (a) { return a.repeatOn; }).map(function (a) { return a.id; }), ai: { cfg: ai.cfg, night: ai.night } },
    };
  }
  function saveBackup() {
    var name = "hivo-max-backup-" + new Date().toISOString().slice(0, 10) + ".json";
    var blob = new Blob([JSON.stringify(backupData(), null, 2)], { type: "application/json" });
    var file = typeof File === "function" ? new File([blob], name, { type: "application/json" }) : null;
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: "Hivo Max" }).catch(function () {});
    } else {
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    }
    backupNote = "Файл готов: сохраните его в «Файлы» или отправьте себе.";
    renderSheet();
  }
  function pickBackup() {
    var inp = document.createElement("input");
    inp.type = "file";
    inp.accept = ".json,application/json";
    inp.onchange = function () {
      var f = inp.files && inp.files[0];
      if (!f) return;
      f.text().then(function (t) {
        var b = null;
        try { b = JSON.parse(t); } catch (e) {}
        backupNote = restore(b);
        renderSheet();
      });
    };
    inp.click();
  }
  /** Как restore_into в Windows-версии: свои аккаунты (тот же id) обновляются, новые добавляются, чужие остаются. */
  /** Настройки повтора из файла: числа и выбор — только допустимые (они попадают в разметку листа). */
  function cleanRepeat(r) {
    var num = function (v, min, max, def) { v = Math.round(Number(v)); return isFinite(v) ? Math.max(min, Math.min(max, v)) : def; };
    return {
      enabled: !!r.enabled, enabledAt: num(r.enabledAt, 0, 9e15, 0),
      delayHours: num(r.delayHours, 1, 500, DEF_REPEAT.delayHours),
      mode: r.mode === "custom" ? "custom" : "same",
      customText: typeof r.customText === "string" ? r.customText.slice(0, 4000) : DEF_REPEAT.customText,
      nightHold: !!r.nightHold, nightFrom: num(r.nightFrom, 0, 23, DEF_REPEAT.nightFrom), nightTo: num(r.nightTo, 0, 23, DEF_REPEAT.nightTo),
      dailyLimit: num(r.dailyLimit, 1, 500, DEF_REPEAT.dailyLimit),
    };
  }
  function restore(b) {
    if (!b || b.app !== "Hivo Max" || b.version !== 1 || !Array.isArray(b.accounts)) return "Это не файл резервной копии Hivo Max.";
    var added = 0, updated = 0;
    b.accounts.forEach(function (x) {
      if (!x || typeof x !== "object") return; // a broken entry: the others still come back
      var name = String(x.name || "").trim().slice(0, 40);
      var color = /^#[0-9a-fA-F]{6}$/.test(x.color || "") ? x.color : COLORS[0];
      var id = /^[A-Za-z0-9_-]{1,40}$/.test(x.id || "") ? x.id : "a" + Date.now().toString(36) + added;
      var a = acc(id);
      if (a) { if (name) a.name = name; a.color = color; a.pinned = !!x.keep_awake; a.personalOnly = !!x.personal_only; updated++; }
      else { S.accounts.push({ id: id, name: name || "Аккаунт " + (S.accounts.length + 1), color: color, repeatOn: false, repeatOnAt: 0, pinned: !!x.keep_awake, personalOnly: !!x.personal_only }); added++; }
    });
    if (Array.isArray(b.templates) && b.templates.length) localStorage.setItem("hv.tpl", JSON.stringify(b.templates.slice(0, 200)));
    if (b.sort && Array.isArray(b.sort.rules)) localStorage.setItem("hv.sort", JSON.stringify(b.sort));
    if (EXT.groups && b.groups && Array.isArray(b.groups.list) && b.groups.list.length) S.groups = EXT.groups.clean({ list: b.groups.list, current: S.groups.current });
    // статусы файла, если они новее здешних
    Object.keys(b.meta || {}).forEach(function (id) {
      var m = b.meta[id], own = readStatuses();
      if (m && Array.isArray(m.statuses) && m.statusesAt > ((own && own.statusesAt) || 0)) localStorage.setItem("hv:statuses", JSON.stringify({ statuses: m.statuses, statusesAt: m.statusesAt }));
    });
    Object.keys(b.meta || {}).forEach(function (id) {
      var m = b.meta[id];
      if (!acc(id) || !m || !m.chats) return;
      localStorage.setItem("hv:" + id + ":hv-meta-v1", JSON.stringify(m.statuses ? { chats: m.chats, labels: m.labels || [], statuses: m.statuses, statusesAt: m.statusesAt } : { chats: m.chats, labels: m.labels || [] }));
      try { var w = win(id); if (w && w.__hvMetaRestore) w.__hvMetaRestore(m); } catch (e) {}
    });
    var io = b.ios;
    if (io) {
      if (io.repeat && typeof io.repeat === "object") S.repeat = cleanRepeat(Object.assign({}, S.repeat, io.repeat));
      if (Number(io.maxAwake)) S.maxAwake = Math.max(1, Math.min(4, Math.round(Number(io.maxAwake))));
      (Array.isArray(io.repeatOn) ? io.repeatOn : []).forEach(function (id) { var a = acc(id); if (a && !a.repeatOn) { a.repeatOn = true; a.repeatOnAt = Date.now(); } });
      if (io.ai) {
        var cur = {};
        try { cur = JSON.parse(localStorage.getItem("hv.ai")) || {}; } catch (e) {}
        if (io.ai.cfg && typeof io.ai.cfg === "object") {
          cur.cfg = io.ai.cfg;
          // числа из файла попадают в разметку листа «Автоответы»: только числа в своих пределах
          cur.cfg.limit = Math.max(1, Math.min(1000, Math.round(Number(cur.cfg.limit)) || 100));
          var ps = Number(cur.cfg.pause); cur.cfg.pause = isFinite(ps) ? Math.max(0, Math.min(600, ps)) : 2;
        }
        if (io.ai.night) cur.night = io.ai.night;
        localStorage.setItem("hv.ai", JSON.stringify(cur));
      }
    }
    saveNow();
    // модули перечитают свои настройки
    setTimeout(function () { location.reload(); }, 1200);
    return "Восстановлено: новых аккаунтов " + added + ", обновлено " + updated + ". Hivo Max сейчас перезапустится.";
  }

  // ---------- зависший аккаунт: Max не загрузился за 2 минуты — перезагружаем его фрейм ----------
  setInterval(function () {
    var now = Date.now();
    Object.keys(live).forEach(function (id) {
      var l = live[id];
      if (!l.frame || document.hidden) return;
      if (!l.loadedAt) l.loadedAt = now;
      var w = win(id), ready = false, login = false;
      try { ready = !!(w && w.__hvRepeat && w.__hvRepeat.ready()); login = !!(w && w.document.querySelector("canvas, [data-ref], input[type=tel]")); } catch (e) {}
      if (ready || login) { l.loadedAt = now; return; }
      if (now - l.loadedAt > 120000 && now - (l.reloadedAt || 0) > 600000) {
        l.reloadedAt = now;
        l.loadedAt = now;
        try { l.frame.src = "/"; } catch (e) {}
      }
    });
  }, 15000);

  function flushAll() {
    saveNow();
    Object.keys(EXT).forEach(function (k) { if (EXT[k].flush) try { EXT[k].flush(); } catch (e) {} });
  }
  window.__hvShell = {
    S: S, save: save, acc: acc, win: win, wake: wake, live: live, ext: EXT, keeps: keeps, show: show, renderTabs: function () { renderTabs(); },
    awake: function (id) { var l = live[id]; return !!(l && l.frame); },
    patrolDone: patrolDone, renderStrip: renderStrip, renderSheet: renderSheet, refreshSheet: refreshSheet, openSheet: openSheet, closeSheet: closeSheet,
    sheet: function () { return $("sheet").hidden ? "" : sheetKind; },
    confirm: hvConfirm, alert: hvAlert, shake: mShake, play: mPlay, rows: mRows,
    backupData: backupData, restore: restore,
    esc: esc, initials: initials, when: when, head: head, accDot: accDot, I: I,
  };

  // ---------- запуск ----------
  function boot() {
  renderStrip();
  show(S.active);
  // «Не усыплять» — такие аккаунты загружаются сразу
  S.accounts.forEach(function (a) { if (a.pinned && a.id !== S.active) wake(a.id); });
  // iPhone может закрыть приложение в любой момент: сохраняем сразу, не дожидаясь паузы
  window.addEventListener("pagehide", function () { flushAll(); });
  document.addEventListener("visibilitychange", function () { if (document.hidden) flushAll(); });
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible" && S.active) {
      var w = win(S.active);
      if (w && w.__hvRepeat && w.__hvRepeat.ready()) w.__hvRepeat.scan();
    }
  });
  }
  // модули подключаются отдельными скриптами после этого; запуск — когда загрузилось всё
  if (document.readyState === "complete") setTimeout(boot, 0);
  else window.addEventListener("load", boot);
})();
