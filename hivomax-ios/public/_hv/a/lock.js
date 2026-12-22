// Hivo Max для iPhone: «Блокировка» — пароль на всё приложение, как в Windows и Android (lock.rs, Lock.kt).
// Подключается первым: с паролем экран закрыт раньше, чем что-то нарисуется. В localStorage («hv.lock») лежат
// соль и хеш PBKDF2-SHA256, самого пароля нет; в резервную копию они не попадают. Аккаунты под замком работают.
// Это замок экрана: данные Max в iPhone он не шифрует.
(function () {
  "use strict";
  var KEY = "hv.lock", ROUNDS = 310000, MIN = 4, FREE = 5;
  var AUTO = [[0, "Никогда"], [1, "1 мин"], [5, "5 мин"], [15, "15 мин"], [60, "1 ч"], [240, "4 ч"]];
  var EYE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/></svg>';
  var EYE_OFF = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 4l16 16"/><path d="M9.9 5.8A9 9 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.9 3.6M6.2 7.6A16 16 0 0 0 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4-.9"/><path d="M10 10a3 3 0 0 0 4 4"/></svg>';
  var ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1s3.1 1.39 3.1 3.1v2z"/></svg>';

  // ---------- пароль ----------
  var cfg = null;
  try { cfg = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
  if (!cfg || typeof cfg.hash !== "string" || typeof cfg.salt !== "string") cfg = null;
  var b64 = function (b) { return btoa(String.fromCharCode.apply(null, new Uint8Array(b))); };
  var bytes = function (s) { return Uint8Array.from(atob(s), function (c) { return c.charCodeAt(0); }); };
  function derive(password, salt, rounds) {
    return crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]).then(function (k) {
      return crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: bytes(salt), iterations: rounds }, k, 256);
    }).then(b64);
  }
  function store(next) {
    if (next) localStorage.setItem(KEY, JSON.stringify(next)); else localStorage.removeItem(KEY);
    cfg = next;
  }
  // пять ошибок без ожидания, дальше 30 с, вдвое дольше до пяти минут; проверки идут по одной
  var failed = 0, until = 0, line = Promise.resolve();
  var left = function () { return Math.max(0, Math.ceil((until - Date.now()) / 1000)); };
  var waitText = function () { return "Слишком много попыток, подождите " + left() + " с"; };
  /** Пусто — пароль верный, иначе что не так. */
  function check(password) {
    var job = line.then(function () {
      if (!cfg) return "";
      if (left()) return waitText();
      return derive(password, cfg.salt, cfg.rounds || ROUNDS).then(function (h) {
        if (h === cfg.hash) { failed = 0; until = 0; return ""; }
        failed++;
        if (failed >= FREE) until = Date.now() + Math.min(30 * Math.pow(2, failed - FREE), 300) * 1000;
        return left() ? waitText() : "Неверный пароль";
      });
    });
    line = job.catch(function () {});
    return job;
  }
  function setPassword(password) {
    var salt = b64(crypto.getRandomValues(new Uint8Array(16)));
    return derive(password, salt, ROUNDS).then(function (hash) { store({ salt: salt, hash: hash, rounds: ROUNDS, auto: cfg ? cfg.auto : 0 }); });
  }

  // ---------- поле пароля ----------
  function field(label, auto) {
    return '<label class="lk-f"><span>' + label + '</span><span class="lk-box"><input type="password" maxlength="128" autocapitalize="off" autocorrect="off" spellcheck="false" autocomplete="' + auto +
      '"><button type="button" class="lk-eye" aria-label="Показать пароль">' + EYE + "</button></span></label>";
  }
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest(".lk-eye");
    if (!b) return;
    e.preventDefault();
    var i = b.parentNode.querySelector("input"), open = i.type === "password";
    i.type = open ? "text" : "password";
    b.innerHTML = open ? EYE_OFF : EYE;
    b.setAttribute("aria-label", open ? "Скрыть пароль" : "Показать пароль");
    i.focus();
  });
  function shake(el) {
    if (el.animate && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      el.animate([{ transform: "none" }, { transform: "translateX(-8px)" }, { transform: "translateX(7px)" }, { transform: "translateX(-4px)" }, { transform: "none" }], { duration: 320 });
    }
  }

  // ---------- экран блокировки ----------
  var screen = null, away = 0;
  function lock() {
    if (!cfg || screen) return;
    if (document.activeElement) document.activeElement.blur();
    document.body.classList.add("locked"); // под замком ничего не нарисовано и не нажимается (shell.css)
    screen = document.createElement("form");
    screen.id = "lock";
    screen.setAttribute("aria-label", "Hivo Max заблокирован");
    screen.innerHTML = '<img src="/_hv/a/icon-180.png" alt=""><h1>Hivo Max заблокирован</h1><p>Введите пароль, чтобы продолжить</p>' + field("Пароль", "current-password") +
      '<p class="lk-note" role="alert"></p><button class="btn">Разблокировать</button>';
    var me = screen, input = me.querySelector("input"), note = me.querySelector(".lk-note"), go = me.querySelector(".btn"), busy = false, timer = 0;
    var say = function (t, bad) { note.textContent = t; note.classList.toggle("bad", !!bad); input.classList.toggle("bad", !!bad); };
    // ждать осталось: секунды идут, потом можно пробовать снова
    var count = function () {
      clearTimeout(timer);
      go.disabled = left() > 0;
      if (!left()) return say("");
      say(waitText(), true);
      timer = setTimeout(count, 500);
    };
    if (left()) count();
    input.addEventListener("input", function () { if (!left()) say(""); });
    me.addEventListener("submit", function (e) {
      e.preventDefault();
      if (busy || left() || !input.value) return input.focus();
      busy = true;
      go.disabled = true;
      say("Проверяем…");
      check(input.value).catch(function () { return "Не получилось проверить пароль, попробуйте ещё раз"; }).then(function (err) {
        busy = false;
        go.disabled = false;
        input.value = "";
        if (!err) return unlock();
        shake(input);
        say(err, true);
        if (left()) count(); else input.focus();
      });
    });
    document.body.appendChild(me);
  }
  function unlock() {
    if (!screen) return;
    screen.remove();
    screen = null;
    away = 0;
    document.body.classList.remove("locked");
  }
  // свёрнутое приложение iPhone может и выгрузить: тогда при новом запуске оно закрыто и так
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) { away = Date.now(); return; }
    if (cfg && cfg.auto && away && Date.now() - away >= cfg.auto * 60000) lock();
    away = 0;
  });
  // открыто давно, но время шло, пока iPhone спал: таймеры стоят, поэтому смотрим при возвращении (выше)
  lock();

  // ---------- «Настройки» → «Блокировка» (лист оболочки, shell.js) ----------
  var mode = ""; // какая форма открыта: "", "set", "change", "off"
  window.addEventListener("load", function () {
    var H = window.__hvShell;
    if (!H) return;
    var FORMS = {
      set: ["Задать пароль", "Сохранить", ["fresh", "again"]],
      change: ["Сменить пароль", "Сохранить", ["current", "fresh", "again"]],
      off: ["Выключить блокировку", "Выключить", ["current"]],
    };
    var LABEL = { current: "Текущий пароль", fresh: "Новый пароль", again: "Повторите пароль" };
    var row = function (act, title, sub, bad) { return '<div class="row" data-lk="' + act + '"><div><b' + (bad ? ' class="bad"' : "") + ">" + title + "</b>" + (sub ? "<small>" + sub + "</small>" : "") + "</div></div>"; };
    function render() {
      var h = H.head("Блокировка") + '<div class="sh-body">';
      if (mode) {
        var f = FORMS[mode];
        return h + '<div class="sec">' + f[0] + '</div><form class="card lk-form">' + f[2].map(function (k) {
          return field(mode === "set" && k === "fresh" ? "Пароль" : LABEL[k], k === "current" ? "current-password" : "new-password").replace("<input ", '<input data-f="' + k + '" ');
        }).join("") + '<p class="lk-note" role="alert"></p><button class="btn" data-lk="send">' + f[1] + '</button><button type="button" class="btn ghost" data-lk="cancel">Отмена</button></form>' +
          (mode === "off" ? "" : '<p class="hint">Забытый пароль не восстановить: тогда придётся удалить данные этого сайта в настройках Safari и войти в аккаунты заново.</p>') + "</div>";
      }
      h += '<div class="card">';
      if (cfg) {
        h += '<label class="row"><div><b>Автоблокировка</b><small>Через сколько времени в фоне Hivo Max закроется само</small></div><select data-lkauto>' + AUTO.map(function (a) {
          return '<option value="' + a[0] + '"' + (a[0] === (cfg.auto || 0) ? " selected" : "") + ">" + a[1] + "</option>";
        }).join("") + "</select></label>" + row("now", "Заблокировать сейчас") + row("change", "Сменить пароль") + row("off", "Выключить блокировку", "", true);
      } else h += row("set", "Задать пароль", "Не короче " + MIN + " символов");
      return h + '</div><p class="hint">Hivo Max открывается по паролю: при запуске, после «Заблокировать сейчас» и когда приложение долго свёрнуто. Это замок экрана: данные Max в iPhone он не шифрует.</p></div>';
    }
    function send(form) {
      var get = function (k) { var i = form.querySelector('[data-f="' + k + '"]'); return i ? i.value : null; };
      var note = form.querySelector(".lk-note"), go = form.querySelector(".btn");
      var fail = function (k, t) {
        var i = form.querySelector('[data-f="' + k + '"]');
        note.textContent = t;
        note.classList.add("bad");
        go.disabled = false;
        if (i) { shake(i); i.focus(); }
      };
      var fresh = get("fresh"), current = get("current");
      if (fresh !== null && Array.from(fresh).length < MIN) return fail("fresh", "Не короче " + MIN + " символов");
      if (fresh !== null && fresh !== get("again")) return fail("again", "Пароли не совпадают");
      go.disabled = true;
      var step = current === null ? Promise.resolve("") : check(current);
      step.then(function (err) {
        if (err) return fail("current", err);
        if (mode === "off") store(null);
        return Promise.resolve(mode === "off" ? null : setPassword(fresh)).then(function () { mode = ""; H.renderSheet(); });
      }).catch(function () { fail(current === null ? "fresh" : "current", "Не получилось сохранить, попробуйте ещё раз"); });
    }
    $sheet().addEventListener("submit", function (e) { if (e.target.classList.contains("lk-form")) { e.preventDefault(); send(e.target); } });
    H.ext.lock = {
      open: function () { mode = ""; },
      render: render,
      row: function () { return { icon: ICON, title: "Блокировка", sub: cfg ? "вход по паролю" : "выключена" }; },
      tile: function () { return cfg ? { icon: ICON, label: "Заблокировать", on: true, sub: "Закрыть Hivo Max паролем" } : null; },
      lock: lock,
      click: function (e) {
        var b = e.target.closest("[data-lk]");
        if (!b) return false;
        var k = b.dataset.lk;
        if (k === "send") return false; // отправит сама форма
        if (k === "now") { H.closeSheet(); lock(); return true; }
        mode = k === "cancel" ? "" : k;
        H.renderSheet();
        var i = $sheet().querySelector(".lk-form input");
        if (i) i.focus();
        return true;
      },
      change: function (e) { if ("lkauto" in e.target.dataset && cfg) { cfg.auto = Number(e.target.value); store(cfg); } },
    };
  });
  function $sheet() { return document.getElementById("sheet"); }
})();
