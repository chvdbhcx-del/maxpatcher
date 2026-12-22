import { test } from "node:test";
import assert from "node:assert/strict";
import worker from "../src/worker.js";

const env = { ASSETS: { fetch: () => new Response("") } };
const ask = (url, headers = { "x-hv": "1" }) => worker.fetch(new Request("https://x.test/_hv/ai", {
  method: "POST",
  headers: { ...headers, "content-type": "application/json" },
  body: JSON.stringify({ url, method: "GET", headers: {} }),
}), env, {});

// relay() не получал env, и каждый запрос к ИИ падал с ошибкой
test("запрос к ИИ доходит до сервиса и возвращает его ответ", async () => {
  const real = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (u) => { seen.push(String(u.url || u)); return new Response('{"data":[]}', { status: 200, headers: { "content-type": "application/json" } }); };
  try {
    const r = await ask("https://api.openai.com/v1/models");
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { status: 200, body: '{"data":[]}' });
    assert.deepEqual(seen, ["https://api.openai.com/v1/models"]);
  } finally { globalThis.fetch = real; }
});

test("к чужим адресам через сайт не ходим", async () => {
  const real = globalThis.fetch;
  let asked = 0;
  globalThis.fetch = async () => { asked++; return new Response("x"); };
  try {
    const r = await ask("https://example.com/");
    assert.ok(r.status >= 400);
    assert.equal(asked, 0);
  } finally { globalThis.fetch = real; }
});
