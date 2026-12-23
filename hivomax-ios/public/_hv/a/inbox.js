// Hivo Max для iPhone: «Входящие» — чаты, которые ждут ответа, из всех загруженных аккаунтов сразу:
// непрочитанные и отмеченные статусом или меткой (метки, статусы и заметки — shared/labels.js в
// странице Max, тот же код, что в Windows-версии). Фильтры по статусу и метке; нажатие открывает чат.
(function () {
  "use strict";
  // значки заметки и напоминания, те же линии, что в полосе чата (labels.js)
  var IC_NOTE = '<svg class="in-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14v10l-5 6H5z"/><path d="M14 20v-6h5"/><path d="M8.5 9h7"/></svg>';
  var IC_BELL = '<svg class="in-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21a8 8 0 1 0 0-16 8 8 0 0 0 0 16z"/><path d="M12 9v4.5l2.8 1.8"/><path d="M4 5.5 6.5 3.5"/><path d="M20 5.5 17.5 3.5"/></svg>';
  var IC_READ = '<svg class="in-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12.5l4 4 7-9"/><path d="M11 15l2 2 8-10"/></svg>';
  var IC_MORE = '<svg class="in-ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5.5v.01M12 12v.01M12 18.5v.01"/></svg>';
  var H = window.__hvShell;
  if (!H) return;
  var S = H.S, esc = H.esc;
  // нынешние статусы приходят вместе с чатами; эти имена для страницы, загруженной до них
  var FIRST = { urgent: ["Срочно", "#e53935"], new: ["Открыт", "#1e88e5"], work: ["В работе", "#f57c00"], wait: ["Ждёт клиента", "#8e24aa"], done: ["Готово", "#22b07d"] };
  function statusOf(r) { return r.sn ? [r.sn, r.sc || "#546e7a", r.si] : FIRST[r.status]; }
  var ICON = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 22c1.1 0 2-.9 2-2h-4c0 1.1.89 2 2 2zm6-6v-5c0-3.07-1.64-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.63 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z"/></svg>';
  var filter = "all", rows = [], all = false; // all: «Все чаты» (every chat), else «Входящие» (only waiting ones)
  var CHATS = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21 6h-2v9H6v2c0 .55.45 1 1 1h11l4 4V7c0-.55-.45-1-1-1zm-4 6V3c0-.55-.45-1-1-1H3c-.55 0-1 .45-1 1v14l4-4h10c.55 0 1-.45 1-1z"/></svg>';

  var later = 0;
  /** Аккаунты выбранной группы (groups.js), без групп — все. */
  function shown() { return S.accounts.filter(function (a) { return !H.ext.groups || H.ext.groups.shows(a.id); }); }
  function collect() {
    var out = [];
    shown().forEach(function (a) {
      var w = H.win(a.id), list = null;
      try { list = w && w.__hvInboxScan ? w.__hvInboxScan() : null; } catch (e) { list = null; }
      (list || []).forEach(function (r) { out.push(Object.assign({ acc: a.id }, r)); });
    });
    out.sort(function (x, y) { return (y.t || 0) - (x.t || 0); });
    later = out.filter(function (r) { return r.z; }).length;
    rows = all ? out : out.filter(function (r) { return r.w !== false; });
    return out;
  }
  /** Все статусы по порядку пользователя: [id, название, цвет]. Набор один на все аккаунты (shell.js хранит его в hv:statuses). */
  function allStatuses() {
    var own = null;
    try { own = JSON.parse(localStorage.getItem("hv:statuses")); } catch (e) {}
    return own && own.statuses && own.statuses.length ? own.statuses.map(function (x) { return [x.id, x.name, x.color]; }) : Object.keys(FIRST).map(function (k) { return [k].concat(FIRST[k]); });
  }
  // «Прочитано», «Отложить на 1 ч», «Вернуть», статус (labels.js, __hvChatsAct): страница аккаунта делает это сама
  var open = "", sure = 0;
  function act(list, what) {
    var by = {};
    list.forEach(function (r) { (by[r.acc] = by[r.acc] || []).push({ key: r.key, name: r.name }); });
    Object.keys(by).forEach(function (id) {
      var w = H.win(id);
      try { if (w && w.__hvChatsAct) w.__hvChatsAct(by[id], what); } catch (e) { /* страница ещё грузится */ }
    });
    open = "";
    H.renderSheet();
    [900, 2500].forEach(function (t) { setTimeout(function () { if (H.sheet() === "inbox" || H.sheet() === "chats") H.refreshSheet(); }, t); });
  }
  function match(r, f) {
    if (f === "all") return true;
    if (f === "unread") return r.unread > 0;
    if (f.charAt(0) === "#") return (r.labels || []).some(function (l) { return l.name === f.slice(1); });
    return r.status === f;
  }
  // the reminder's time: «17:00» today, «завтра 9:00», «23.12 9:00»
  function remindShort(at) {
    var d = new Date(at), now = new Date(), t = new Date(now); t.setDate(now.getDate() + 1);
    var hm = d.getHours() + ":" + String(d.getMinutes()).padStart(2, "0");
    return d.toDateString() === now.toDateString() ? hm : d.toDateString() === t.toDateString() ? "завтра " + hm : d.getDate() + "." + String(d.getMonth() + 1).padStart(2, "0") + " " + hm;
  }
  function when(sec) {
    if (!sec) return "";
    var d = new Date(sec * 1000), now = new Date(), y = new Date(now);
    y.setDate(now.getDate() - 1);
    if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
    if (d.toDateString() === y.toDateString()) return "вчера";
    return d.toLocaleDateString("ru-RU", { day: "numeric", month: "short" }).replace(".", "");
  }
  function render() {
    collect();
    var labels = [], states = [];
    rows.forEach(function (r) { var st = statusOf(r); if (st && !states.some(function (x) { return x[0] === r.status; })) states.push([r.status].concat(st)); });
    states.sort(function (x, y) { return (x[3] || 0) - (y[3] || 0); });
    rows.forEach(function (r) { (r.labels || []).forEach(function (l) { if (!labels.some(function (x) { return x.name === l.name; })) labels.push(l); }); });
    var opts = [["all", "Все"], ["unread", "Непрочитанные"]].concat(
      states.filter(function (s) { return s[0] !== "done" || all || filter === "done"; }),
      labels.map(function (l) { return ["#" + l.name, "# " + l.name, l.color]; }));
    if (!opts.some(function (o) { return o[0] === filter; })) filter = "all";
    var h = H.head(all ? "Все чаты" : "Входящие") + '<div class="chips">' + opts.map(function (o) {
      var n = rows.filter(function (r) { return match(r, o[0]); }).length;
      return '<button class="chip' + (o[0] === filter ? " on" : "") + '" data-in-f="' + esc(o[0]) + '"' + (o[2] ? ' style="--c:' + esc(o[2]) + '"' : "") + ">" + (o[2] ? "<i></i>" : "") + esc(o[1]) + "<span>" + n + "</span></button>";
    }).join("") + '</div><div class="sh-body">';
    if (!S.accounts.length) return H.head(all ? "Все чаты" : "Входящие") + '<div class="sh-body"><p class="empty">Здесь появятся чаты ваших аккаунтов.</p><div style="padding:0 14px"><button class="btn" data-act="add">Добавить аккаунт</button></div></div>';
    var list = rows.filter(function (r) { return match(r, filter); });
    var un = list.filter(function (r) { return r.unread > 0; }).length, ask = sure > Date.now();
    if (un) h += '<button class="in-all-b' + (ask ? " sure" : "") + '" data-in-all>' + (ask ? "Точно прочитать чатов: " + un + "?" : "Прочитать все") + "</button>";
    if (list.length) {
      h += '<div class="card">' + list.map(function (r) {
        var a = H.acc(r.acc) || { name: "", color: "#888" }, st = statusOf(r);
        var tags = (st ? '<span class="tag solid" style="--c:' + esc(st[1]) + '">' + esc(st[0]) + "</span>" : "") + (r.labels || []).map(function (l) { return '<span class="tag" style="--c:' + esc(l.color) + '">' + esc(l.name) + "</span>"; }).join("");
        var k = r.acc + "/" + r.key, on = open === k;
        // статус чата, не открывая его; нажатие на стоящий снимает
        var sts = !on ? "" : '<div class="in-acts in-sts" role="group" aria-label="Статус">' + allStatuses().map(function (x) {
          var is = !!st && r.status === x[0];
          return '<button data-in-act="status:' + (is ? "" : esc(x[0])) + '" aria-pressed="' + is + '"' + (is ? ' class="on"' : "") + ' style="--c:' + esc(x[2]) + '"><i></i>' + esc(x[1]) + "</button>";
        }).join("") + "</div>";
        var acts = (r.unread ? '<button data-in-act="read">' + IC_READ + "Прочитано</button>" : "") +
          (r.z ? '<button data-in-act="back">' + IC_BELL + "Вернуть</button>" : r.w !== false ? '<button data-in-act="later">' + IC_BELL + "Отложить на 1 ч</button>" : "");
        return '<div class="in-item' + (on ? " open" : "") + '" data-in-k="' + esc(k) + '"><button class="in-row" data-in-acc="' + r.acc + '" data-in-key="' + esc(r.key) + '"><span class="av" style="background:' + esc(a.color) + '">' + esc(H.initials(r.name)) + "</span>" +
          '<span class="in-mid"><span class="in-top"><b>' + esc(r.name) + "</b>" + (r.rem ? '<small class="in-rem' + (r.rem <= Date.now() ? " due" : "") + '">' + IC_BELL + esc(remindShort(r.rem)) + "</small>" : "") + "<small" + (r.unread ? ' class="un"' : "") + ">" + when(r.t) + "</small></span>" +
          '<span class="in-last"><span style="overflow:hidden;text-overflow:ellipsis">' + esc(r.last || "") + "</span>" + (r.unread ? '<span class="cnt">' + (r.unread > 99 ? "99+" : r.unread) + "</span>" : "") + "</span>" +
          H.accDot(r.acc) + (r.nt || r.note ? '<span class="in-note">' + IC_NOTE + esc(r.nt || "Есть заметка") + "</span>" : "") + (tags ? "<div>" + tags + "</div>" : "") + "</span></button>" +
          ('<button class="in-more" data-in-more aria-label="Действия с чатом" aria-expanded="' + on + '">' + IC_MORE + "</button>") + (acts && on ? '<div class="in-acts">' + acts + "</div>" : "") + sts + "</div>";
      }).join("") + "</div>";
    } else h += '<p class="empty">' + (filter === "all" ? (all ? "Чатов пока нет. Откройте аккаунт, и его чаты появятся здесь." : "Все чаты прочитаны, отмеченных чатов нет.") : "В этом фильтре пусто.") + "</p>";
    var off = all ? 0 : later;
    if (off) h += '<p class="hint">Отложено чатов: ' + off + ". Они вернутся сюда через час, а пока видны во «Всех чатах».</p>";
    var asleep = shown().filter(function (a) { return !H.awake(a.id); });
    if (asleep.length) h += '<p class="hint">Спят и не показаны: ' + asleep.map(function (a) { return esc(a.name); }).join(", ") + ". Откройте аккаунт, чтобы его чаты появились здесь.</p>";
    h += '<p class="hint">Статус: долгое нажатие на чат или «⋮». Метки и заметку ставят под именем в открытом чате.</p>';
    return h + "</div>";
  }
  // долгое нажатие на чат открывает его действия и статусы; касание, которым оно кончилось, чат не открывает
  var hold = 0, hx = 0, hy = 0;
  document.addEventListener("touchstart", function (e) {
    clearTimeout(hold);
    var it = e.touches.length === 1 && e.target.closest && e.target.closest("[data-in-k] .in-row"), t = e.target;
    if (!it) return;
    hx = e.touches[0].clientX; hy = e.touches[0].clientY;
    hold = setTimeout(function () {
      if (!it.isConnected) return; // список за это время обновился
      // список рисуется заново, и конец касания придёт только самому нажатому месту
      t.addEventListener("touchend", function (x) { if (x.cancelable) x.preventDefault(); }, { passive: false, once: true });
      open = it.parentElement.dataset.inK;
      H.renderSheet();
    }, 480);
  }, { passive: true });
  document.addEventListener("touchmove", function (e) { var t = e.touches[0]; if (t && (Math.abs(t.clientX - hx) > 8 || Math.abs(t.clientY - hy) > 8)) clearTimeout(hold); }, { passive: true });
  ["touchend", "touchcancel"].forEach(function (n) { document.addEventListener(n, function () { clearTimeout(hold); }, { passive: true }); });
  function click(e) {
    var f = e.target.closest("[data-in-f]");
    if (f) { filter = f.dataset.inF; H.renderSheet(); return true; }
    if (e.target.closest("[data-in-all]")) {
      if (!(sure > Date.now())) { sure = Date.now() + 4000; setTimeout(function () { if (H.sheet() === "inbox" || H.sheet() === "chats") H.refreshSheet(); }, 4100); H.renderSheet(); return true; }
      sure = 0; collect();
      act(rows.filter(function (x) { return match(x, filter) && x.unread > 0; }), "read");
      return true;
    }
    var m = e.target.closest("[data-in-more]"), b = e.target.closest("[data-in-act]");
    if (m || b) {
      var k = e.target.closest("[data-in-k]").dataset.inK;
      if (m) { open = open === k ? "" : k; H.renderSheet(); return true; }
      act(rows.filter(function (x) { return x.acc + "/" + x.key === k; }).slice(0, 1), b.dataset.inAct);
      return true;
    }
    var r = e.target.closest("[data-in-acc]");
    if (!r) return false;
    var id = r.dataset.inAcc, key = r.dataset.inKey;
    H.closeSheet();
    H.show(id);
    var t0 = Date.now();
    (function go() {
      var w = H.win(id);
      var ok = false;
      try { ok = w && w.__hvOpenChat && w.__hvOpenChat(key); } catch (x) { ok = false; }
      if (!ok && Date.now() - t0 < 30000) setTimeout(go, 600);
    })();
    return true;
  }
  function total() {
    var n = 0;
    shown().forEach(function (a) { n += S.unread[a.id] || 0; });
    return n;
  }
  H.ext.chats = {
    render: function () { all = true; return render(); }, click: function (e) { all = true; return click(e); }, open: function () { filter = "all"; all = true; },
    tile: function () { return { icon: CHATS, label: "Все чаты", on: true, dot: false }; },
  };
  H.ext.inbox = {
    render: function () { all = false; return render(); }, click: function (e) { all = false; return click(e); }, open: function () { filter = "all"; all = false; },
    tile: function () { var n = total(); return { icon: ICON, label: "Входящие", on: true, badge: n ? (n > 99 ? "99+" : String(n)) : "" }; },
  };
  setInterval(function () { if (H.sheet() === "inbox" || H.sheet() === "chats") H.refreshSheet(); }, 5000);
})();
