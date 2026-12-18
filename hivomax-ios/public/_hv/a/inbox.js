// Hivo Max для iPhone: «Входящие» — чаты, которые ждут ответа, из всех загруженных аккаунтов сразу:
// непрочитанные и отмеченные статусом или меткой (метки, статусы и заметки — shared/labels.js в
// странице Max, тот же код, что в Windows-версии). Фильтры по статусу и метке; нажатие открывает чат.
(function () {
  "use strict";
  var H = window.__hvShell;
  if (!H) return;
  var S = H.S, esc = H.esc;
  var STATUS = { new: ["Новый", "#1e88e5"], work: ["В работе", "#f57c00"], wait: ["Ждёт клиента", "#8e24aa"], done: ["Готово", "#007aff"] };
  var ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1z"/></svg>';
  var filter = "all", rows = [];

  function collect() {
    var out = [];
    S.accounts.forEach(function (a) {
      var w = H.win(a.id), list = null;
      try { list = w && w.__hvInboxScan ? w.__hvInboxScan() : null; } catch (e) { list = null; }
      (list || []).forEach(function (r) { out.push(Object.assign({ acc: a.id }, r)); });
    });
    out.sort(function (x, y) { return (y.t || 0) - (x.t || 0); });
    rows = out;
    return out;
  }
  function match(r, f) {
    if (f === "all") return true;
    if (f === "unread") return r.unread > 0;
    if (f.charAt(0) === "#") return (r.labels || []).some(function (l) { return l.name === f.slice(1); });
    return r.status === f;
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
    var labels = [];
    rows.forEach(function (r) { (r.labels || []).forEach(function (l) { if (!labels.some(function (x) { return x.name === l.name; })) labels.push(l); }); });
    var opts = [["all", "Все"], ["unread", "Непрочитанные"]].concat(
      ["new", "work", "wait"].map(function (k) { return [k, STATUS[k][0], STATUS[k][1]]; }),
      labels.map(function (l) { return ["#" + l.name, "# " + l.name, l.color]; }));
    if (!opts.some(function (o) { return o[0] === filter; })) filter = "all";
    var h = H.head("Входящие") + '<div class="chips">' + opts.map(function (o) {
      var n = rows.filter(function (r) { return match(r, o[0]); }).length;
      return '<button class="chip' + (o[0] === filter ? " on" : "") + '" data-in-f="' + esc(o[0]) + '"' + (o[2] ? ' style="--c:' + esc(o[2]) + '"' : "") + ">" + (o[2] ? "<i></i>" : "") + esc(o[1]) + "<span>" + n + "</span></button>";
    }).join("") + '</div><div class="sh-body">';
    var list = rows.filter(function (r) { return match(r, filter); });
    if (list.length) {
      h += '<div class="card">' + list.map(function (r) {
        var a = H.acc(r.acc) || { name: "", color: "#888" }, st = STATUS[r.status];
        var tags = (st ? '<span class="tag solid" style="--c:' + st[1] + '">' + st[0] + "</span>" : "") + (r.labels || []).map(function (l) { return '<span class="tag" style="--c:' + esc(l.color) + '">' + esc(l.name) + "</span>"; }).join("");
        return '<button class="in-row" data-in-acc="' + r.acc + '" data-in-key="' + esc(r.key) + '"><span class="av" style="background:' + esc(a.color) + '">' + esc(H.initials(r.name)) + "</span>" +
          '<span class="in-mid"><span class="in-top"><b>' + esc(r.name) + "</b><small" + (r.unread ? ' class="un"' : "") + ">" + when(r.t) + "</small></span>" +
          '<span class="in-last"><span style="overflow:hidden;text-overflow:ellipsis">' + (r.note ? "📝 " : "") + esc(r.last || "") + "</span>" + (r.unread ? '<span class="cnt">' + (r.unread > 99 ? "99+" : r.unread) + "</span>" : "") + "</span>" +
          H.accDot(r.acc) + (tags ? "<div>" + tags + "</div>" : "") + "</span></button>";
      }).join("") + "</div>";
    } else h += '<p class="empty">' + (!S.accounts.length ? "Нет аккаунтов." : filter === "all" ? "Все чаты прочитаны, отмеченных чатов нет." : "В этом фильтре пусто.") + "</p>";
    var asleep = S.accounts.filter(function (a) { return !H.awake(a.id); });
    if (asleep.length) h += '<p class="hint">Спят и не показаны: ' + asleep.map(function (a) { return esc(a.name); }).join(", ") + ". Откройте аккаунт, чтобы его чаты появились здесь.</p>";
    h += '<p class="hint">Статус, метки и заметку чата ставят в полосе под заголовком открытого чата.</p>';
    return h + "</div>";
  }
  function click(e) {
    var f = e.target.closest("[data-in-f]");
    if (f) { filter = f.dataset.inF; H.renderSheet(); return true; }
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
    S.accounts.forEach(function (a) { n += S.unread[a.id] || 0; });
    return n;
  }
  H.ext.inbox = {
    render: render, click: click, open: function () { filter = "all"; },
    tile: function () { var n = total(); return { icon: ICON, label: "Входящие", on: true, badge: n ? (n > 99 ? "99+" : String(n)) : "" }; },
  };
  setInterval(function () { if (H.sheet() === "inbox") H.renderSheet(); }, 5000);
})();
