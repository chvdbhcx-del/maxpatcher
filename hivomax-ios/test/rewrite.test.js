import { test } from "node:test";
import assert from "node:assert/strict";
import { relayRequest } from "../src/relay.js";
import { allowedHost, requestHeaders, responseHeaders, rewriteCookie, rewriteHtml, rewriteUrlString, upstreamUrl } from "../src/rewrite.js";

const O = "https://hivomax.example.workers.dev";

test("адреса: страница, API и медиа Max, служебные пути", () => {
  assert.equal(upstreamUrl(new URL(`${O}/`)), "https://web.max.ru/");
  assert.equal(upstreamUrl(new URL(`${O}/assets/a.js?x=1`)), "https://web.max.ru/assets/a.js?x=1");
  assert.equal(upstreamUrl(new URL(`${O}/_hv/p/ws-api.oneme.ru/websocket`)), "https://ws-api.oneme.ru/websocket");
  assert.equal(upstreamUrl(new URL(`${O}/_hv/p/i.oneme.ru/i?r=1`)), "https://i.oneme.ru/i?r=1");
  assert.equal(upstreamUrl(new URL(`${O}/_hv/p/st.max.ru/x.png`)), "https://st.max.ru/x.png");
  assert.equal(upstreamUrl(new URL(`${O}/_hv/p/evil.com/x`)), null);
  assert.equal(upstreamUrl(new URL(`${O}/_hv/p/max.ru.evil.com/x`)), null);
  assert.equal(upstreamUrl(new URL(`${O}/_hv/login`)), null);
  assert.ok(allowedHost("vd123.okcdn.ru"));
  assert.ok(allowedHost("pimg.mycdn.me"));
  assert.ok(!allowedHost("max.ru@evil.com"));
});

test("переписывание адресов в тексте", () => {
  const s = rewriteUrlString('a="https://web.max.ru/x" b="wss://ws-api.oneme.ru/websocket" c="https://st.max.ru/y.js" d="https:\\/\\/i.oneme.ru\\/a"', O);
  assert.match(s, /https:\/\/hivomax\.example\.workers\.dev\/x/);
  assert.match(s, /wss:\/\/hivomax\.example\.workers\.dev\/_hv\/p\/ws-api\.oneme\.ru\/websocket/);
  assert.match(s, /https:\/\/hivomax\.example\.workers\.dev\/_hv\/p\/st\.max\.ru\/y\.js/);
  assert.match(s, /https:\\\/\\\/hivomax\.example\.workers\.dev\\\/_hv\\\/p\\\/i\.oneme\.ru\\\/a/);
});

test("HTML: наши скрипты первыми, без integrity и чужого manifest", () => {
  const html = '<html><head><meta name="viewport" content="width=1000"><link rel="manifest" href="/manifest.json"><script src="https://st.max.ru/a.js" integrity="sha256-x"></script></head><body></body></html>';
  const out = rewriteHtml(html, O);
  assert.ok(out.indexOf("/_hv/a/boot.js") < out.indexOf("/_hv/p/st.max.ru/a.js"));
  assert.ok(!out.includes("integrity="));
  assert.ok(!out.includes("width=1000"));
  assert.ok(!out.includes("/manifest.json"));
  assert.ok(out.includes("/_hv/a/manifest.webmanifest"));
  for (const f of ["shared/maxdom.js", "shared/phone.js", "shared/steps.js", "app.js", "shared/templates.js", "shared/labels.js", "shared/personal.js", "shared/motion.js"]) assert.ok(out.includes(`/_hv/a/${f}`), f);
  assert.ok(out.indexOf("shared/maxdom.js") < out.indexOf("/_hv/a/app.js"), "maxdom before app");
});

test("заголовки ответа: без CSP и X-Frame-Options, куки без домена", () => {
  const h = new Headers({ "content-security-policy": "x", "x-frame-options": "DENY", "content-type": "text/html", location: "https://web.max.ru/a" });
  h.append("set-cookie", "lang=ru; Domain=.max.ru; Path=/; SameSite=None; Secure");
  const out = responseHeaders(h, O);
  assert.equal(out.get("content-security-policy"), null);
  assert.equal(out.get("x-frame-options"), null);
  assert.equal(out.get("location"), `${O}/a`);
  assert.equal(out.get("set-cookie"), "lang=ru; Path=/; SameSite=Lax; Secure");
  assert.equal(rewriteCookie("a=1; domain=web.max.ru"), "a=1");
});

test("заголовки запроса: Origin Max, Safari на Mac, без нашей куки", () => {
  const h = new Headers({ origin: O, cookie: "hv=1.abc; lang=ru", "cf-connecting-ip": "1.2.3.4", "user-agent": "iPhone" });
  const ws = requestHeaders(h, "https://ws-api.oneme.ru/websocket");
  assert.equal(ws.get("origin"), "https://web.max.ru");
  assert.match(ws.get("user-agent"), /Macintosh/);
  assert.equal(ws.get("cookie"), null);
  assert.equal(ws.get("cf-connecting-ip"), null);
  assert.equal(requestHeaders(h, "https://web.max.ru/").get("cookie"), "lang=ru");
});

test("метка аккаунта у воркеров не уходит в Max", () => {
  assert.equal(upstreamUrl(new URL(`${O}/worker.js?v=2&hvacc=a1`)), "https://web.max.ru/worker.js?v=2");
});

test("ИИ через Worker: только https, только нужные заголовки", () => {
  const ok = relayRequest({ url: "https://api.openai.com/v1/chat/completions", headers: { authorization: "Bearer k", cookie: "hv=1", "x-api-key": "a" }, body: { a: 1 } }, "hivomax.example.workers.dev");
  assert.equal(ok.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(ok.init.method, "POST");
  assert.equal(ok.init.headers.get("authorization"), "Bearer k");
  assert.equal(ok.init.headers.get("cookie"), null);
  assert.equal(ok.init.body, '{"a":1}');
  assert.equal(relayRequest({ url: "https://api.openai.com/v1/models", method: "GET" }, "x").init.body, undefined);
  assert.ok(relayRequest({ url: "http://api.openai.com/v1" }, "x").error);
  assert.ok(relayRequest({ url: "https://hivomax.example.workers.dev/_hv/logout" }, "hivomax.example.workers.dev").error);
  assert.ok(relayRequest({ url: "https://web.max.ru/" }, "x").error);
  assert.ok(relayRequest({ url: "https://u:p@api.openai.com/" }, "x").error);
  assert.ok(relayRequest(null, "x").error);
});

test("без пароля: запросы к ИИ только к известным сервисам", () => {
  assert.ok(relayRequest({ url: "https://api.openai.com/v1/chat/completions" }, "x", true).url);
  assert.ok(relayRequest({ url: "https://example.com/" }, "x", true).error);
  assert.ok(relayRequest({ url: "https://example.com/" }, "x", false).url);
});
