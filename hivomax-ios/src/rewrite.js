// Чистые функции прокси: какие адреса куда вести и как править заголовки и HTML.
// Отдельно от worker.js, чтобы их можно было проверить тестами в Node.

export const UPSTREAM = "web.max.ru";
// Max для браузера на телефоне просит скачать приложение: представляемся обычным Safari на Mac.
export const DESKTOP_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15";

/** Хосты, к которым прокси пускает запросы через /_hv/p/<host>/… (медиа, аватарки, API и статика Max). */
export function allowedHost(host) {
  return /^(?:[a-z0-9-]+\.)*(?:max\.ru|oneme\.ru|okcdn\.ru|mycdn\.me|vk\.com|vk\.ru|userapi\.com|ok\.ru)$/i.test(host) && !/[^a-z0-9.-]/i.test(host);
}

/** Куда отправить запрос, пришедший на наш адрес. null — не проксировать. */
export function upstreamUrl(url) {
  // метка аккаунта у скриптов воркеров (?hvacc=…) нужна только нам, в Max её не передаём
  if (url.searchParams.has("hvacc")) {
    url = new URL(url);
    url.searchParams.delete("hvacc");
  }
  const m = /^\/_hv\/p\/([^/]+)(\/.*)?$/.exec(url.pathname);
  if (m) {
    if (!allowedHost(m[1])) return null;
    return `https://${m[1]}${m[2] || "/"}${url.search}`;
  }
  if (url.pathname.startsWith("/_hv/")) return null;
  return `https://${UPSTREAM}${url.pathname}${url.search}`;
}

const DROP_RESPONSE = [
  "content-security-policy",
  "content-security-policy-report-only",
  "x-frame-options",
  "report-to",
  "reporting-endpoints",
  "nel",
  "alt-svc",
  "content-length",
  "content-encoding",
];

/** Заголовки ответа: убираем запреты встраивания/CSP, куки привязываем к нашему адресу. */
export function responseHeaders(src, origin) {
  const h = new Headers();
  for (const [k, v] of src) {
    const key = k.toLowerCase();
    if (DROP_RESPONSE.includes(key) || key === "set-cookie") continue;
    h.append(k, key === "location" ? rewriteUrlString(v, origin) : v);
  }
  const cookies = typeof src.getSetCookie === "function" ? src.getSetCookie() : [];
  for (const c of cookies) h.append("set-cookie", rewriteCookie(c));
  return h;
}

export function rewriteCookie(c) {
  return c.replace(/;\s*domain=[^;]*/gi, "").replace(/;\s*samesite=none/gi, "; SameSite=Lax");
}

/** Абсолютные адреса web.max.ru → наш адрес; остальные хосты Max → /_hv/p/<host>. */
export function rewriteUrlString(s, origin) {
  const host = new URL(origin).host;
  return s
    .replace(/\b(https?:|wss?:)(\/\/|\\\/\\\/)web\.max\.ru\b/gi, (_, proto, slashes) => `${proto}${slashes}${host}`)
    .replace(/\b(https?:|wss?:)(\/\/|\\\/\\\/)((?:[a-z0-9-]+\.)+(?:max\.ru|oneme\.ru|okcdn\.ru|mycdn\.me|userapi\.com))\b/gi, (all, proto, slashes, h) =>
      h.toLowerCase() === host.toLowerCase() ? all : `${proto}${slashes}${host}${slashes === "//" ? "/" : "\\/"}_hv${slashes === "//" ? "/" : "\\/"}p${slashes === "//" ? "/" : "\\/"}${h}`,
    );
}

/** Заголовки запроса к Max: как будто это обычный Safari на web.max.ru. */
export function requestHeaders(src, upstream) {
  const h = new Headers();
  for (const [k, v] of src) {
    const key = k.toLowerCase();
    if (key.startsWith("cf-") || key.startsWith("x-forwarded") || key === "x-real-ip" || key === "host" || key === "cookie") continue;
    if (key === "origin") h.set("origin", `https://${UPSTREAM}`);
    else if (key === "referer") h.set("referer", `https://${UPSTREAM}/`);
    else h.set(k, v);
  }
  h.set("user-agent", DESKTOP_UA);
  // свою куку входа в Hivo Max в Max не отправляем
  const cookie = (src.get("cookie") || "")
    .split(/;\s*/)
    .filter((c) => c && !c.startsWith("hv="))
    .join("; ");
  if (cookie && new URL(upstream).host === UPSTREAM) h.set("cookie", cookie);
  return h;
}

const HEAD_INJECT = `<meta name="apple-mobile-web-app-capable" content="yes"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-status-bar-style" content="default"><meta name="apple-mobile-web-app-title" content="Hivo Max"><link rel="apple-touch-icon" href="/_hv/a/icon-180.png"><link rel="icon" type="image/svg+xml" href="/_hv/a/favicon.svg"><link rel="icon" type="image/png" sizes="32x32" href="/_hv/a/favicon-32.png"><link rel="manifest" href="/_hv/a/manifest.webmanifest"><script src="/_hv/a/boot.js"></script><link rel="stylesheet" href="/_hv/a/app.css"><script src="/_hv/a/shared/maxdom.js" defer></script><script src="/_hv/a/shared/phone.js" defer></script><script src="/_hv/a/shared/steps.js" defer></script><script src="/_hv/a/app.js" defer></script><script src="/_hv/a/shared/templates.js" defer></script><script src="/_hv/a/shared/labels.js" defer></script><script src="/_hv/a/shared/personal.js" defer></script><script src="/_hv/a/shared/motion.js" defer></script>`;

/** HTML страницы Max: свой viewport и манифест, наши скрипты первыми в <head>. */
export function rewriteHtml(html, origin) {
  let out = html
    .replace(/<meta[^>]+name=["']?viewport["']?[^>]*>/gi, "")
    .replace(/<link[^>]+rel=["']?manifest["']?[^>]*>/gi, "")
    .replace(/\sintegrity=("[^"]*"|'[^']*')/gi, "");
  out = rewriteUrlString(out, origin);
  const viewport = `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`;
  if (/<head[^>]*>/i.test(out)) return out.replace(/<head[^>]*>/i, (m) => `${m}${viewport}${HEAD_INJECT}`);
  return `${viewport}${HEAD_INJECT}${out}`;
}

/** Скрипт воркера (Service Worker, Web Worker): дописываем в начало подмену адресов. */
export function isWorkerScript(request, contentType) {
  const dest = request.headers.get("sec-fetch-dest") || "";
  return /^(worker|sharedworker|serviceworker)$/.test(dest) && /javascript|ecmascript/i.test(contentType || "");
}
