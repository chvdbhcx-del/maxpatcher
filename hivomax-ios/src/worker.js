// Hivo Max для iPhone: Cloudflare Worker, который показывает настоящий Max на вашем адресе
// и добавляет к нему мобильную раскладку и «Автоповтор» (public/_hv/a/*).
//
// Пароль на входе необязателен: если задан секрет APP_PASSWORD, Hivo Max спрашивает его, иначе открывается сразу
// (тогда запросы к ИИ идут только к известным сервисам, см. relay.js).
import { relayRequest } from "./relay.js";
import { isWorkerScript, requestHeaders, responseHeaders, rewriteHtml, upstreamUrl } from "./rewrite.js";

const SESSION_DAYS = 180;

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data));
  return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/[+/=]/g, (c) => ({ "+": "-", "/": "_", "=": "" })[c]);
}
function same(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function loggedIn(request, env) {
  const m = /(?:^|;\s*)hv=(\d+)\.([\w-]+)/.exec(request.headers.get("cookie") || "");
  if (!m || Number(m[1]) < Date.now()) return false;
  return same(m[2], await hmac(env.APP_PASSWORD, `session:${m[1]}`));
}

function loginPage(error) {
  return new Response(
    `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="Hivo Max"><link rel="apple-touch-icon" href="/_hv/a/icon-180.png"><link rel="icon" type="image/svg+xml" href="/_hv/a/favicon.svg"><link rel="icon" type="image/png" sizes="32x32" href="/_hv/a/favicon-32.png"><link rel="manifest" href="/_hv/a/manifest.webmanifest">
<title>Hivo Max</title><style>
body{margin:0;font:16px -apple-system,system-ui,sans-serif;background:#f0f2f5;color:#111b21;display:flex;min-height:100vh;align-items:center;justify-content:center}
@media(prefers-color-scheme:dark){body{background:#0b141a;color:#e9edef}form{background:#111b21!important}input{background:#202c33!important;color:#e9edef!important;border-color:#2a3942!important}}
form{background:#fff;border-radius:16px;padding:28px 22px;width:min(340px,88vw);box-shadow:0 2px 12px rgba(0,0,0,.08)}
h1{font-size:26px;margin:0 0 6px}p{color:#667781;margin:0 0 18px;font-size:14px}
input{width:100%;box-sizing:border-box;font-size:17px;padding:12px;border:1px solid #d1d7db;border-radius:10px;margin-bottom:12px}
button{width:100%;font-size:17px;font-weight:600;padding:12px;border:0;border-radius:10px;background:#007aff;color:#fff}
.e{color:#d9534f;font-size:14px;margin:-4px 0 12px}
form{animation:in .3s cubic-bezier(.22,1,.36,1) both}form.bad{animation:shake .42s cubic-bezier(.22,1,.36,1) both}
button{transition:scale .1s}button:active{scale:.96}
@keyframes in{from{transform:translate3d(0,1.5rem,0) scale(.96);opacity:0}}
@keyframes shake{25%{transform:translateX(-.5rem)}50%{transform:translateX(.5rem)}75%{transform:translateX(-.25rem)}}
@media(prefers-reduced-motion:reduce){form,form.bad{animation:none}button{transition:none}}</style></head><body>
<form method="post" action="/_hv/login"${error ? ' class="bad"' : ""}><h1>Hivo Max</h1><p>Введите пароль, который вы задали при установке.</p>
${error ? `<div class="e">${error}</div>` : ""}<input type="password" name="password" autocomplete="current-password" autofocus placeholder="Пароль">
<button>Войти</button></form></body></html>`,
    { status: error ? 401 : 200, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );
}

async function login(request, env) {
  const form = await request.formData().catch(() => null);
  const password = form ? String(form.get("password") || "") : "";
  if (!same(await hmac("pw", password), await hmac("pw", env.APP_PASSWORD))) {
    await scheduler.wait(800); // замедляем перебор
    return loginPage("Неверный пароль");
  }
  const exp = Date.now() + SESSION_DAYS * 86400000;
  const cookie = `hv=${exp}.${await hmac(env.APP_PASSWORD, `session:${exp}`)}; Path=/; Max-Age=${SESSION_DAYS * 86400}; HttpOnly; Secure; SameSite=Lax`;
  return new Response(null, { status: 303, headers: { location: "/", "set-cookie": cookie } });
}

async function proxy(request, env, url) {
  const target = upstreamUrl(url);
  if (!target) return new Response("Not found", { status: 404 });
  const headers = requestHeaders(request.headers, target);

  // WebSocket (wss://ws-api.oneme.ru/websocket и прочие): тот же запрос, но с Origin web.max.ru.
  if ((request.headers.get("upgrade") || "").toLowerCase() === "websocket") {
    return fetch(target, { headers });
  }

  const init = { method: request.method, headers, redirect: "manual" };
  if (!["GET", "HEAD"].includes(request.method)) init.body = request.body;
  const res = await fetch(target, init);
  const out = responseHeaders(res.headers, url.origin);
  const type = res.headers.get("content-type") || "";

  if (/text\/html/i.test(type) && new URL(target).host === "web.max.ru") {
    out.set("cache-control", "no-store");
    return new Response(rewriteHtml(await res.text(), url.origin), { status: res.status, headers: out });
  }
  if (isWorkerScript(request, type)) {
    // В начало скрипта воркера Max — та же подмена адресов, что и на странице.
    const patch = await (await env.ASSETS.fetch(new URL("/_hv/a/boot.js", url.origin))).text();
    return new Response(`${patch}\n;${await res.text()}`, { status: res.status, headers: out });
  }
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: out });
}

async function relay(request, env, url) {
  // свой заголовок: чужой сайт не сможет отправить такой запрос с куками Hivo Max
  if (request.headers.get("x-hv") !== "1") return new Response("Forbidden", { status: 403 });
  const job = await request.json().catch(() => null);
  const r = relayRequest(job, url.host, !env.APP_PASSWORD);
  const json = (o, status) => new Response(JSON.stringify(o), { status: status || 200, headers: { "content-type": "application/json", "cache-control": "no-store" } });
  if (r.error) return json({ error: r.error }, 400);
  try {
    const res = await fetch(r.url, { ...r.init, signal: AbortSignal.timeout(90000) });
    return json({ status: res.status, body: (await res.text()).slice(0, 400000) });
  } catch (e) {
    return json({ error: `${new URL(r.url).host}: ${e && e.name === "TimeoutError" ? "сервис ИИ не ответил за 90 с" : "не удалось соединиться"}` }, 502);
  }
}

const NO_SW = "self.addEventListener('install',()=>self.skipWaiting());" +
  "self.addEventListener('activate',e=>e.waitUntil(self.registration.unregister()));";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/_hv/a/")) return env.ASSETS.fetch(request);
    if (url.pathname === "/_hv/login" && request.method === "POST") return env.APP_PASSWORD ? login(request, env) : Response.redirect(`${url.origin}/`, 303);
    if (url.pathname === "/_hv/logout") return new Response(null, { status: 303, headers: { location: "/", "set-cookie": "hv=; Path=/; Max-Age=0; Secure" } });
    if (env.APP_PASSWORD && !(await loggedIn(request, env))) {
      if (request.headers.get("sec-fetch-mode") === "navigate" || url.pathname === "/") return loginPage();
      return new Response("Нужно войти", { status: 401 });
    }
    if (url.pathname === "/_hv/ai" && request.method === "POST") return relay(request, env, url);
    // Оболочка с аккаунтами — на главной; Max открывается в её фреймах (sec-fetch-dest: iframe).
    if (request.headers.get("sec-fetch-dest") === "document" && request.method === "GET") {
      if (url.pathname !== "/") return Response.redirect(`${url.origin}/`, 302);
      const shell = await env.ASSETS.fetch(new URL("/_hv/a/shell.html", url.origin));
      // без пароля оболочка прячет «Выйти» (выходить не из чего)
      const html = env.APP_PASSWORD ? shell.body : (await shell.text()).replace("<head>", "<head><script>window.__hvNoPw=1</script>");
      return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" } });
    }
    // Service Worker Max захватил бы весь адрес (оболочку и все аккаунты): вместо него — тот,
    // что сразу удаляет себя (как в Hovi Space).
    if (request.headers.get("sec-fetch-dest") === "serviceworker") {
      return new Response(NO_SW, { headers: { "content-type": "text/javascript", "cache-control": "no-store" } });
    }
    return proxy(request, env, url);
  },
};
