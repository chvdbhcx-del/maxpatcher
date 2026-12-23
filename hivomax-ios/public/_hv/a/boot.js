// Hivo Max для iPhone: выполняется первым на странице Max (в каждом фрейме аккаунта) и в начале
// каждого воркера Max (worker.js дописывает этот файл в начало скрипта воркера).
//
//  1. Несколько аккаунтов на одном адресе, как в Hovi Space (gemspaceallinone): у каждого фрейма своё
//     хранилище. Ключи localStorage/sessionStorage, названия баз IndexedDB, кэшей, каналов
//     BroadcastChannel и блокировок Web Locks получают метку аккаунта, будто у каждого свой браузер.
//     Аккаунт берётся из имени фрейма «hv:<id>» (его ставит оболочка), в воркерах — из ?hvacc=<id>.
//  2. web.max.ru → наш адрес; запросы к медиа и прочим хостам Max идут через /_hv/p/<хост>/….
//  3. Max видит обычный Safari на Mac (на iPhone он иначе отправляет скачивать приложение).
(function () {
  var g = typeof self !== "undefined" ? self : window;
  if (g.__hvPatched) return;
  g.__hvPatched = true;
  var isPage = typeof window !== "undefined" && g === window;
  var HOST = g.location.host;
  var WA = /(^|\.)(max\.ru|oneme\.ru|okcdn\.ru|mycdn\.me|userapi\.com)$/i;
  var UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";

  // ---- какой это аккаунт ----
  var acc = "";
  if (isPage) {
    if (window.top === window) {
      // Max открыт не внутри оболочки (например, после выхода из аккаунта): возвращаемся в оболочку
      location.replace("/");
      return;
    }
    var m = /^hv:([A-Za-z0-9_-]{1,40})$/.exec(window.name || "");
    acc = m ? m[1] : "default";
  } else {
    var q = /[?&]hvacc=([A-Za-z0-9_-]{1,40})/.exec(g.location.search);
    acc = q ? q[1] : "default";
  }
  var P = "hv:" + acc + ":";
  g.__hvAccount = acc;

  // ---- отдельное хранилище для аккаунта ----
  function wrapStorage(name) {
    try {
      var real = g[name];
      if (!real) return;
      var SP = Storage.prototype;
      if (!SP.__hvOrig) SP.__hvOrig = { g: SP.getItem, s: SP.setItem, r: SP.removeItem, k: SP.key, c: SP.clear, len: Object.getOwnPropertyDescriptor(SP, "length") };
      var o = SP.__hvOrig;
      var own = function (t) {
        var out = [];
        var n = o.len.get.call(t);
        for (var i = 0; i < n; i++) {
          var x = o.k.call(t, i);
          if (x && x.indexOf(P) === 0) out.push(x);
        }
        return out;
      };
      if (!SP.__hvPatched) {
        SP.__hvPatched = true;
        SP.getItem = function (key) { return o.g.call(this, P + key); };
        SP.setItem = function (key, v) { return o.s.call(this, P + key, v); };
        SP.removeItem = function (key) { return o.r.call(this, P + key); };
        SP.key = function (i) { var x = own(this)[i]; return x === undefined ? null : x.slice(P.length); };
        SP.clear = function () { var t = this; own(t).forEach(function (x) { o.r.call(t, x); }); };
        Object.defineProperty(SP, "length", { configurable: true, get: function () { return own(this).length; } });
      }
      var proxy = new Proxy(real, {
        get: function (t, key) {
          if (typeof key === "symbol" || key in SP) { var v = Reflect.get(t, key, t); return typeof v === "function" ? v.bind(t) : v; }
          return SP.getItem.call(t, key);
        },
        set: function (t, key, v) { SP.setItem.call(t, key, String(v)); return true; },
        deleteProperty: function (t, key) { SP.removeItem.call(t, key); return true; },
        has: function (t, key) { return key in SP || SP.getItem.call(t, key) !== null; },
        ownKeys: function (t) { return own(t).map(function (x) { return x.slice(P.length); }); },
        getOwnPropertyDescriptor: function (t, key) {
          var v = SP.getItem.call(t, key);
          return v === null ? undefined : { value: v, writable: true, enumerable: true, configurable: true };
        },
      });
      Object.defineProperty(g, name, { configurable: true, get: function () { return proxy; } });
    } catch (e) {}
  }
  if (isPage) {
    wrapStorage("localStorage");
    wrapStorage("sessionStorage");
  }
  try {
    var IF = IDBFactory.prototype, op = IF.open, del = IF.deleteDatabase, dbs = IF.databases;
    IF.open = function (name) { var a = Array.prototype.slice.call(arguments); a[0] = P + name; return op.apply(this, a); };
    IF.deleteDatabase = function (name) { return del.call(this, P + name); };
    if (dbs)
      IF.databases = function () {
        return dbs.call(this).then(function (l) {
          return l.filter(function (d) { return d.name && d.name.indexOf(P) === 0; }).map(function (d) { return { name: d.name.slice(P.length), version: d.version }; });
        });
      };
  } catch (e) {}
  try {
    var CS = CacheStorage.prototype;
    ["open", "delete", "has"].forEach(function (fn) {
      var f = CS[fn];
      CS[fn] = function (name) { return f.call(this, P + name); };
    });
    var ck = CS.keys;
    CS.keys = function () {
      return ck.call(this).then(function (l) {
        return l.filter(function (n) { return n.indexOf(P) === 0; }).map(function (n) { return n.slice(P.length); });
      });
    };
    var cm = CS.match;
    CS.match = function (r, o2) {
      if (o2 && o2.cacheName) o2 = Object.assign({}, o2, { cacheName: P + o2.cacheName });
      return cm.call(this, r, o2);
    };
  } catch (e) {}
  // Max замечает свои копии на том же адресе («Max открыт в другом окне») через
  // BroadcastChannel и Web Locks: у каждого аккаунта они свои.
  try {
    if (g.BroadcastChannel) {
      var BC = g.BroadcastChannel;
      var B = function (name) { return new BC(P + name); };
      B.prototype = BC.prototype;
      g.BroadcastChannel = B;
    }
  } catch (e) {}
  try {
    if (g.LockManager) {
      var LM = g.LockManager.prototype, lr = LM.request, lq = LM.query;
      LM.request = function (name) { var a = Array.prototype.slice.call(arguments); a[0] = P + name; return lr.apply(this, a); };
      LM.query = function () {
        return lq.call(this).then(function (s) {
          var f = function (l) { return (l || []).filter(function (x) { return x.name.indexOf(P) === 0; }).map(function (x) { return Object.assign({}, x, { name: x.name.slice(P.length) }); }); };
          return { held: f(s.held), pending: f(s.pending) };
        });
      };
    }
  } catch (e) {}

  // ---- адреса ----
  function map(u) {
    try {
      var url = new URL(String(u), g.location.href);
      if (url.host === HOST) return null;
      var ws = url.protocol === "wss:" || url.protocol === "ws:";
      if (url.hostname === "web.max.ru") return (ws ? "wss://" : "https://") + HOST + url.pathname + url.search;
      if (WA.test(url.hostname)) return (ws ? "wss://" : "https://") + HOST + "/_hv/p/" + url.host + url.pathname + url.search;
    } catch (e) {}
    return null;
  }
  function withAcc(u) {
    var mapped = map(u) || String(u);
    try {
      var url = new URL(mapped, g.location.href);
      if (url.protocol === "blob:" || url.protocol === "data:") return mapped;
      url.searchParams.set("hvacc", acc);
      return url.href;
    } catch (e) {
      return mapped;
    }
  }
  g.__hvMap = map;

  // ---- браузер ----
  function fake(proto, name, value) {
    try { Object.defineProperty(proto, name, { get: function () { return value; }, configurable: true }); } catch (e) {}
  }
  var nav = g.Navigator ? g.Navigator.prototype : g.WorkerNavigator ? g.WorkerNavigator.prototype : null;
  if (nav) {
    fake(nav, "userAgent", UA);
    fake(nav, "appVersion", UA.slice(8));
    fake(nav, "platform", "MacIntel");
    fake(nav, "vendor", "Apple Computer, Inc.");
    if (g.Navigator) fake(nav, "maxTouchPoints", 0);
  }

  // ---- сеть ----
  if (g.fetch) {
    var origFetch = g.fetch;
    g.fetch = function (input, init) {
      var isReq = typeof Request !== "undefined" && input instanceof Request;
      var mm = map(isReq ? input.url : input);
      if (mm) input = isReq ? new Request(mm, input) : mm;
      return origFetch.call(this, input, init);
    };
  }
  if (g.XMLHttpRequest) {
    var origOpen = g.XMLHttpRequest.prototype.open;
    g.XMLHttpRequest.prototype.open = function (method, url) {
      var args = Array.prototype.slice.call(arguments);
      var mm = map(url);
      if (mm) args[1] = mm;
      return origOpen.apply(this, args);
    };
  }
  function wrapCtor(name, mapper) {
    var Orig = g[name];
    if (!Orig) return;
    var Wrapped = function (url, opts) {
      var u = mapper(url) || url;
      return opts === undefined ? new Orig(u) : new Orig(u, opts);
    };
    Wrapped.prototype = Orig.prototype;
    ["CONNECTING", "OPEN", "CLOSING", "CLOSED"].forEach(function (k) { if (k in Orig) Wrapped[k] = Orig[k]; });
    g[name] = Wrapped;
  }
  wrapCtor("WebSocket", map);
  wrapCtor("EventSource", map);
  wrapCtor("Worker", withAcc);
  wrapCtor("SharedWorker", withAcc);
  if (g.importScripts) {
    var imp = g.importScripts;
    g.importScripts = function () {
      return imp.apply(this, Array.prototype.map.call(arguments, function (u) { return map(u) || u; }));
    };
  }
  if (g.navigator && g.navigator.sendBeacon) {
    var beacon = g.navigator.sendBeacon.bind(g.navigator);
    g.navigator.sendBeacon = function (url, data) { return beacon(map(url) || url, data); };
  }
  // Service Worker один на весь адрес и захватил бы оболочку и все аккаунты: не регистрируем,
  // а если какой-то уже стоит (старый вход), снимаем его.
  if (g.navigator && g.navigator.serviceWorker) {
    try {
      g.navigator.serviceWorker.register = function () { return new Promise(function () {}); };
      if (isPage && g.navigator.serviceWorker.getRegistrations) {
        g.navigator.serviceWorker.getRegistrations().then(function (l) { l.forEach(function (r) { r.unregister(); }); }, function () {});
      }
    } catch (e) {}
  }
  if (!isPage) return;

  // ---- куки, которые пишет сама страница: свои у каждого аккаунта ----
  // На один адрес куки общие, поэтому страница видит и пишет их под меткой аккаунта (hv_<id>_имя).
  // Вход в Max в куках не хранится (он в IndexedDB, уже отдельной для аккаунта).
  try {
    var CK = "hv_" + acc + "_";
    var cd = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
    Object.defineProperty(document, "cookie", {
      configurable: true,
      get: function () {
        return cd.get.call(document).split(/;\s*/).filter(Boolean).map(function (c) {
          return c.indexOf(CK) === 0 ? c.slice(CK.length) : /^hv[_=]/.test(c) ? null : c;
        }).filter(function (c) { return c !== null; }).join("; ");
      },
      set: function (v) { cd.set.call(document, CK + String(v).replace(/^\s+/, "")); },
    });
  } catch (e) {}

  // ---- ссылки наружу открываются в Safari, а не внутри фрейма аккаунта ----
  var wo = window.open;
  window.open = function (u) {
    try {
      var h = window.parent.__hvHost;
      var s = String(u || "");
      if (h && h.open && s && !/^(about:|javascript:)/i.test(s)) { h.open(acc, new URL(s, location.href).href); return null; }
    } catch (e) {}
    return wo.apply(window, arguments);
  };
  document.addEventListener("click", function (e) {
    var a = e.target && e.target.closest && e.target.closest("a[href]");
    if (!a || e.defaultPrevented) return;
    var url;
    try { url = new URL(a.getAttribute("href"), location.href); } catch (x) { return; }
    var out = url.host !== location.host || a.target === "_blank";
    if (!out || !/^(https?:|mailto:|tel:)$/.test(url.protocol)) return;
    try { if (window.parent.__hvHost && window.parent.__hvHost.open) { e.preventDefault(); window.parent.__hvHost.open(acc, url.href); } } catch (x) {}
  });

  // ---- уведомления Max → баннер в оболочке и счётчики (как в Hovi Space) ----
  var recent = {}, order = [], seq = 0;
  function N(title, opts) {
    var self = this;
    this.title = String(title || ""); this.body = String((opts && opts.body) || ""); this.tag = (opts && opts.tag) || ""; this.data = opts && opts.data;
    this.onclick = this.onclose = this.onerror = this.onshow = null; this._click = [];
    var nid = "n" + (++seq);
    recent[nid] = this; order.push(nid);
    if (order.length > 50) delete recent[order.shift()];
    try { var h = window.parent.__hvHost; if (h && h.notify) h.notify(acc, { title: this.title, body: this.body, nid: nid }); } catch (e) {}
    setTimeout(function () { if (typeof self.onshow === "function") self.onshow({ type: "show" }); }, 0);
  }
  N.prototype.close = function () {};
  N.prototype.addEventListener = function (t, f) { if (t === "click" && typeof f === "function") this._click.push(f); };
  N.prototype.removeEventListener = function (t, f) { if (t === "click") this._click = this._click.filter(function (x) { return x !== f; }); };
  N.prototype.dispatchEvent = function () { return true; };
  N.permission = "granted";
  N.maxActions = 0;
  N.requestPermission = function (cb) { if (typeof cb === "function") cb("granted"); return Promise.resolve("granted"); };
  try { Object.defineProperty(window, "Notification", { value: N, configurable: true, writable: true }); } catch (e) {}
  if (navigator.permissions && navigator.permissions.query) {
    var pq = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = function (d) {
      if (d && d.name === "notifications") return Promise.resolve({ state: "granted", name: "notifications", onchange: null, addEventListener: function () {}, removeEventListener: function () {} });
      return pq(d);
    };
  }
  /** Нажали на баннер в оболочке: как нажатие на уведомление — Max сам открывает чат. */
  window.__hvNotifClick = function (nid) {
    var n = recent[nid];
    if (!n) return false;
    var ev = { type: "click", preventDefault: function () {} };
    try { if (typeof n.onclick === "function") n.onclick.call(n, ev); } catch (e) {}
    n._click.forEach(function (f) { try { f.call(n, ev); } catch (e) {} });
    return true;
  };

  // ---- iPhone: без лупы и меню по долгому нажатию на кнопках, без задержки нажатий и без увеличения в полях ----
  function iosCss() {
    if (document.getElementById("hv-ios")) return;
    var st = document.createElement("style");
    st.id = "hv-ios";
    st.textContent = "button,[role=button],a,img,#pane-side [role=listitem],#pane-side [role=row]{-webkit-touch-callout:none}" +
      "button,[role=button],#pane-side [role=listitem],#pane-side [role=row]{-webkit-user-select:none;user-select:none}" +
      "html{touch-action:manipulation;-webkit-text-size-adjust:100%}" +
      "input,textarea,[contenteditable=true]{font-size:max(16px,1em)!important}";
    (document.head || document.documentElement).appendChild(st);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", iosCss);
  else iosCss();

  // Долгое нажатие на чате или сообщении = правый клик Max (его меню: закрепить, архив, ответить…):
  // Safari на iPhone сам такого события не присылает.
  var lp = 0, lpX = 0, lpY = 0, lpFired = false;
  /** Чат в списке Max (shared/maxdom.js знает, где он) или в нашем списке под вкладкой статуса. */
  function lpRow(t) {
    if (!t.closest) return null;
    var own = t.closest("[data-hvk], #main [role=row], #main [data-id]"), D = window.__hvDom;
    try { return own || (D && D.rows().find(function (r) { return r.contains(t); })) || null; } catch (e) { return own; }
  }
  document.addEventListener("touchstart", function (e) {
    lpFired = false;
    var row = lpRow(e.target);
    if (!row || e.touches.length !== 1) return;
    var t = e.touches[0];
    lpX = t.clientX; lpY = t.clientY;
    clearTimeout(lp);
    lp = setTimeout(function () {
      lpFired = true;
      e.target.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: lpX, clientY: lpY, button: 2 }));
    }, 480);
  }, { passive: true, capture: true });
  document.addEventListener("touchmove", function (e) {
    var t = e.touches[0];
    if (t && (Math.abs(t.clientX - lpX) > 8 || Math.abs(t.clientY - lpY) > 8)) clearTimeout(lp);
  }, { passive: true, capture: true });
  document.addEventListener("touchend", function (e) { clearTimeout(lp); if (lpFired) { e.preventDefault(); lpFired = false; } }, { capture: true });
  document.addEventListener("touchcancel", function () { clearTimeout(lp); }, { capture: true });
})();
