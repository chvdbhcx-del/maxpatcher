// Hivo Max для iPhone: «Группы аккаунтов» — как в версиях для Windows и Android (hivomax/src/groups.rs).
// Выбранная группа оставляет в полосе, во «Входящих» и во «Всех чатах» только свои аккаунты, остальные работают
// дальше. У группы можно выключить уведомления или дать ей тихие часы. Аккаунт — не больше чем в одной группе.
// Хранится в S.groups оболочки: { list: [{ id, name, color, accounts, notify, quiet, quiet_from, quiet_to }], current }.
(function () {
  "use strict";
  var H = window.__hvShell;
  if (!H) return;
  var S = H.S, esc = H.esc;
  var MAX = 20;
  var COLORS = ["#7B61FF", "#F7891F", "#00A3BF", "#E53935", "#8E44AD", "#E91E63", "#5C6BC0", "#00A884"];
  var ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>';
  var CHECK = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>';

  /** Время «9:5» → «09:05», не время → обычное. */
  function time(v, def) {
    var m = /^(\d{1,2}):(\d{1,2})$/.exec(String(v || "").trim());
    return m && m[1] < 24 && m[2] < 60 ? m[1].padStart(2, "0") + ":" + m[2].padStart(2, "0") : def;
  }
  /** Список, каким он хранится: известные аккаунты, каждый в одной группе, настоящие цвета и время. */
  function clean(g) {
    var ids = {}, taken = {}, list = [];
    (g && Array.isArray(g.list) ? g.list : []).forEach(function (x) {
      if (!x || !/^[A-Za-z0-9]{1,24}$/.test(x.id || "") || ids[x.id] || list.length >= MAX) return;
      ids[x.id] = 1;
      list.push({
        id: x.id, name: String(x.name || "").trim().slice(0, 32) || "Группа " + (list.length + 1),
        color: /^#[0-9a-fA-F]{6}$/.test(x.color || "") ? x.color : COLORS[list.length % COLORS.length],
        accounts: (Array.isArray(x.accounts) ? x.accounts : []).filter(function (a) { return H.acc(a) && !taken[a] && (taken[a] = 1); }),
        notify: x.notify !== false, quiet: !!x.quiet, quiet_from: time(x.quiet_from, "22:00"), quiet_to: time(x.quiet_to, "08:00"),
      });
    });
    return { list: list, current: g && ids[g.current] ? g.current : "" };
  }
  S.groups = clean(S.groups);

  function by(id) { return S.groups.list.find(function (g) { return g.id === id; }) || null; }
  function of(acc) { return S.groups.list.find(function (g) { return g.accounts.indexOf(acc) >= 0; }) || null; }
  function cur() { return by(S.groups.current); }
  function shows(acc) { var g = cur(); return !g || g.accounts.indexOf(acc) >= 0; }
  function put(acc, id) {
    S.groups.list.forEach(function (g) {
      g.accounts = g.accounts.filter(function (a) { return a !== acc; });
      if (g.id === id) g.accounts.push(acc);
    });
  }
  function changed() { H.save(); H.renderStrip(); }
  /** Сейчас без уведомлений: выключены у группы или идут её тихие часы. */
  function silent(acc) {
    var g = of(acc);
    if (!g) return false;
    if (!g.notify) return true;
    if (!g.quiet) return false;
    var min = function (t) { return Number(t.slice(0, 2)) * 60 + Number(t.slice(3)); };
    var d = new Date(), m = d.getHours() * 60 + d.getMinutes(), a = min(g.quiet_from), b = min(g.quiet_to);
    return a === b || (a < b ? m >= a && m < b : m >= a || m < b);
  }

  function card(g) {
    var chips = S.accounts.map(function (a) {
      var on = g.accounts.indexOf(a.id) >= 0, other = !on && of(a.id);
      return '<button class="chip' + (on ? " on" : other ? " else" : "") + '" data-ga="' + a.id + '" aria-pressed="' + on + '" style="--c:' + esc(a.color) + '"' +
        (other ? ' aria-label="' + esc(a.name) + ", сейчас в группе " + esc(other.name) + '"' : "") + "><i></i>" + esc(a.name) + "</button>";
    }).join("");
    return '<div class="card gr" data-g="' + g.id + '"><div class="gr-head"><label class="gr-dot" style="background:' + esc(g.color) + '"><input type="color" value="' + esc(g.color) + '" aria-label="Цвет группы"></label>' +
      '<input type="text" class="gr-name" maxlength="32" value="' + esc(g.name) + '" aria-label="Название группы"><button class="x" data-gdel aria-label="Удалить группу ' + esc(g.name) + '">' + H.I.trash + "</button></div>" +
      '<div class="gr-acc">' + (chips || '<p class="note">Сначала добавьте аккаунт.</p>') + "</div>" +
      '<label class="row"><div><b>Уведомления</b></div><input type="checkbox" class="sw" data-gk="notify"' + (g.notify ? " checked" : "") + "></label>" +
      (g.notify ? '<label class="row"><div><b>Тихие часы</b><small>В это время новые сообщения группы не показываются сверху</small></div><input type="checkbox" class="sw" data-gk="quiet"' + (g.quiet ? " checked" : "") + "></label>" : "") +
      (g.notify && g.quiet ? '<div class="row"><div><b>С</b></div><input type="time" data-gk="quiet_from" value="' + g.quiet_from + '" aria-label="С"></div><div class="row"><div><b>До</b></div><input type="time" data-gk="quiet_to" value="' + g.quiet_to + '" aria-label="До"></div>' : "") + "</div>";
  }
  function groupAt(e) { var c = e.target.closest("[data-g]"); return c && by(c.dataset.g); }

  H.ext.groups = {
    shows: shows, silent: silent, of: of, current: cur, put: put, clean: clean,
    /** Аккаунт открывают: группа, в которой его нет, уступает место «Все». */
    reveal: function (acc) { if (!shows(acc)) S.groups.current = ""; },
    /** Новый аккаунт — в показанную группу: иначе его не было бы в полосе. */
    added: function (acc) { if (S.groups.current) put(acc, S.groups.current); },
    row: function () {
      var n = S.groups.list.length;
      return { icon: ICON, title: "Группы аккаунтов", sub: n ? S.groups.list.map(function (g) { return esc(g.name); }).join(", ") : "например «Работа» и «Личное»" };
    },
    /** Кнопка в начале полосы: только когда группы есть. */
    strip: function () {
      if (!S.groups.list.length) return "";
      var g = cur(), rest = g && S.accounts.some(function (a) { return !shows(a.id) && S.unread[a.id]; });
      return '<button class="tile grp' + (g ? " picked" : "") + '" data-act="groups" aria-label="' + (g ? "Группа " + esc(g.name) + (rest ? ", в остальных есть непрочитанные" : "") : "Группы аккаунтов") + '"><span class="ico"' + (g ? ' style="color:' + esc(g.color) + '"' : "") + ">" + ICON +
        (rest ? '<span class="dot"></span>' : "") + '</span><span class="n">' + (g ? esc(g.name) : "Группы") + "</span></button>";
    },
    /** Меню: какую группу показывать, а с аккаунтом — в какой группе он. */
    menu: function (acc) {
      var on = acc ? (of(acc) || {}).id || "" : S.groups.current;
      var row = function (id, name) { return ["group:" + id, id === on ? CHECK : ICON, esc(name)]; };
      return [row("", acc ? "Без группы" : "Все аккаунты")].concat(S.groups.list.map(function (g) { return row(g.id, g.name); }), [["groups-set", H.I.gear, "Настроить группы"]]);
    },
    pick: function (id, acc) {
      if (acc) put(acc, id); else S.groups.current = id;
      changed();
      if (H.sheet() === "inbox" || H.sheet() === "chats" || H.sheet() === "groups") H.renderSheet();
    },
    render: function () {
      return H.head("Группы аккаунтов") + '<div class="sh-body"><p class="hint">Кнопка «Группы» в полосе сверху оставляет в ней, во «Входящих» и во «Всех чатах» только аккаунты выбранной группы. Остальные продолжают работать.</p>' +
        S.groups.list.map(card).join("") + (S.groups.list.length < MAX ? '<div style="padding:0 14px"><button class="btn" data-gadd>Добавить группу</button></div>' : "") + "</div>";
    },
    click: function (e) {
      if (e.target.closest("[data-gadd]")) {
        var n = S.groups.list.length + 1, used = S.groups.list.map(function (g) { return g.color.toUpperCase(); });
        while (S.groups.list.some(function (g) { return g.name === "Группа " + n; })) n++;
        var id = "g" + Date.now().toString(36);
        S.groups.list.push({ id: id, name: "Группа " + n, color: COLORS.find(function (c) { return used.indexOf(c) < 0; }) || COLORS[0], accounts: [], notify: true, quiet: false, quiet_from: "22:00", quiet_to: "08:00" });
        changed();
        H.renderSheet();
        var el = document.querySelector('#sheet [data-g="' + id + '"]');
        H.play(el, "pop");
        el.scrollIntoView({ block: "center" });
        el.querySelector(".gr-name").select();
        return true;
      }
      var g = groupAt(e), a = e.target.closest("[data-ga]");
      if (!g) return false;
      if (a) {
        put(a.dataset.ga, g.accounts.indexOf(a.dataset.ga) >= 0 ? "" : g.id);
        changed();
        H.renderSheet();
        return true;
      }
      if (e.target.closest("[data-gdel]")) {
        H.confirm("Удалить группу «" + g.name + "»? Её аккаунты останутся, но без группы.", { ok: "Удалить", danger: true }).then(function (ok) {
          if (!ok) return;
          S.groups = clean({ list: S.groups.list.filter(function (x) { return x.id !== g.id; }), current: S.groups.current });
          changed();
          H.renderSheet();
        });
        return true;
      }
      return false;
    },
    change: function (e) {
      var g = groupAt(e), t = e.target, k = t.dataset.gk;
      if (!g) return;
      if (t.type === "color") { g.color = t.value; t.parentNode.style.background = t.value; }
      else if (t.classList.contains("gr-name")) t.value = g.name = t.value.trim().slice(0, 32) || g.name;
      else if (k === "notify" || k === "quiet") g[k] = t.checked;
      else if (k) t.value = g[k] = time(t.value, g[k]);
      changed();
      if (k === "notify" || k === "quiet") H.renderSheet();
    },
  };
  if (S.groups.list.length) H.renderStrip();
})();
