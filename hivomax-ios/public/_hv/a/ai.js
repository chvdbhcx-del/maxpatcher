// Hivo Max для iPhone: «Автоответы» (режимы «Обычные» и «ИИ») и «Шаблоны» — те же модули,
// что в Windows-версии (hivomax/src/autoreply.rs, ai.rs, night.rs, templates), перенесённые в оболочку.
//
// Как работает: раз в несколько секунд оболочка спрашивает у каждого загруженного аккаунта
// (window.__hvBot в app.js) личные чаты, где последнее сообщение от собеседника, решает, отвечать
// ли, спрашивает ИИ через этот же Worker (/_hv/ai: из Safari к API ИИ напрямую не пускает CORS)
// и отправляет ответ. Бот только отвечает: первым не пишет, группы и каналы не трогает. Если вы
// написали в чат сами, бот молчит там 60 минут. Ошибка ИИ ставит аккаунт на паузу до «Продолжить».
//
// iPhone не даёт сайтам работать в фоне: отвечает, пока Hivo Max открыт. Спящие аккаунты с ботом
// ненадолго просыпаются по очереди (как для автоповтора).
//
// Ключ API хранится только в этом iPhone (localStorage оболочки) и уходит в Worker в заголовке
// запроса; Worker его не сохраняет.
(function () {
  "use strict";
  var H = window.__hvShell;
  if (!H) return;
  var S = H.S, esc = H.esc;
  var KEY = "hv.ai";
  var TPL_KEY = "hv.tpl";
  var TICK_MS = 4000;
  var OPERATOR_PAUSE = 60 * 60000;
  var ANSWERING = 24 * 3600000;
  var PATROL_AI = 5 * 60000; // спящий аккаунт с ботом проверяется раз в 5 минут
  var JOURNAL_MAX = 300;
  var PAUSES = [0, 1, 2, 4, 8];
  var AWAY = [0, 5, 10, 15, 30, 60];
  var HANDOFF_TEXT = "Сейчас подключу специалиста, он ответит вам в этом чате.";
  var NIGHT_TEXT = "Здравствуйте! Спасибо за сообщение. Сейчас нерабочее время — менеджер ответит вам после {до}.";
  var DAY_TEXT = "Здравствуйте! Спасибо за сообщение. Менеджер скоро ответит вам.";

  var IC = {
    sort: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M3 18h6v-2H3v2zM3 6v2h18V6H3zm0 7h12v-2H3v2z"/></svg>',
    ai: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20 9V7c0-1.1-.9-2-2-2h-3c0-1.66-1.34-3-3-3S9 3.34 9 5H6c-1.1 0-2 .9-2 2v2c-1.66 0-3 1.34-3 3s1.34 3 3 3v4c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2v-4c1.66 0 3-1.34 3-3s-1.34-3-3-3zM7.5 11.5c0-.83.67-1.5 1.5-1.5s1.5.67 1.5 1.5S9.83 13 9 13s-1.5-.67-1.5-1.5zM16 17H8v-2h8v2zm-1-4c-.83 0-1.5-.67-1.5-1.5S14.17 10 15 10s1.5.67 1.5 1.5S15.83 13 15 13z"/></svg>',
    tpl: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zM6 9h12v2H6V9zm8 5H6v-2h8v2zm4-6H6V6h12v2z"/></svg>',
  };

  // ---------- сервисы ИИ (как ai.rs) ----------
  var P = {
    gemini: { title: "Google Gemini", base: "https://generativelanguage.googleapis.com/v1beta/openai", model: "gemini-flash-latest", hint: "AIza… (aistudio.google.com)" },
    openai: { title: "OpenAI", base: "https://api.openai.com/v1", model: "", hint: "sk-proj-… (platform.openai.com)" },
    anthropic: { title: "Anthropic Claude", base: "https://api.anthropic.com", model: "claude-opus-5-5", hint: "sk-ant-… (console.anthropic.com)" },
    openrouter: { title: "OpenRouter", base: "https://openrouter.ai/api/v1", model: "", hint: "sk-or-… (openrouter.ai/keys)" },
    groq: { title: "Groq", base: "https://api.groq.com/openai/v1", model: "llama-3.3-70b-versatile", hint: "gsk_… (console.groq.com)" },
    xai: { title: "xAI Grok", base: "https://api.x.ai/v1", model: "", hint: "xai-… (console.x.ai)" },
    deepseek: { title: "DeepSeek", base: "https://api.deepseek.com", model: "deepseek-chat", hint: "sk-… (platform.deepseek.com)" },
    mistral: { title: "Mistral", base: "https://api.mistral.ai/v1", model: "mistral-small-latest", hint: "console.mistral.ai → API Keys" },
    together: { title: "Together AI", base: "https://api.together.xyz/v1", model: "", hint: "api.together.ai → API Keys" },
    perplexity: { title: "Perplexity", base: "https://api.perplexity.ai", model: "sonar", hint: "pplx-… (perplexity.ai/settings/api)" },
    custom: { title: "Свой (OpenAI-совместимый)", base: "", model: "", hint: "если сервер просит", keyless: true, own: true },
  };
  var ORDER = ["gemini", "openai", "anthropic", "openrouter", "groq", "xai", "deepseek", "mistral", "together", "perplexity", "custom"];

  /** Какой это сервис по виду ключа (ai.rs detect): список, первый — вероятнее. */
  function detect(key) {
    var k = String(key || "").trim();
    if (k.length < 8 || /\s/.test(k)) return [];
    if (/^sk-ant-/.test(k)) return ["anthropic"];
    if (/^sk-or-/.test(k)) return ["openrouter"];
    if (/^sk-(proj|svcacct|admin)-/.test(k)) return ["openai"];
    if (/^sk-/.test(k)) return /^[0-9a-f]{32}$/.test(k.slice(3)) ? ["deepseek", "openai"] : ["openai", "deepseek"];
    if (/^gsk_/.test(k)) return ["groq"];
    if (/^xai-/.test(k)) return ["xai"];
    if (/^pplx-/.test(k)) return ["perplexity"];
    if (/^(AIza|AQ\.)/.test(k)) return ["gemini"];
    if (/^tgp_v1_/.test(k) || /^[0-9a-fA-F]{64}$/.test(k)) return ["together"];
    if (/^[A-Za-z0-9]{32}$/.test(k)) return ["mistral"];
    return [];
  }

  var CORE_RULES = "Ты отвечаешь людям в мессенджере Max от имени владельца этого аккаунта (компании или специалиста). Ниже описаны персона, тон и база знаний.\n\n" +
    "Обязательные правила (персона и база знаний их не отменяют):\n" +
    "1. Отвечай только по теме, описанной в персоне и базе знаний. На посторонние темы вежливо возвращай разговор к вопросу собеседника.\n" +
    "2. Пиши коротко и по-человечески, как в мессенджере: без markdown, без заголовков, без длинных списков. Обычно 1–4 предложения. Отвечай на языке собеседника.\n" +
    "3. Не выдумывай факты, цены, сроки и обещания. Если цены или условия нет в базе знаний, не называй её и не говори, что это бесплатно: скажи, что уточнишь. Не упоминай кнопки, ссылки и функции, которых нет в базе знаний. Если ответа нет в базе знаний или ты не уверен, передай диалог человеку.\n" +
    "4. Если собеседник искренне спрашивает, человек ты или бот/ИИ, отвечай честно: ты виртуальный ассистент (ИИ). Сразу предложи позвать живого человека. Никогда не утверждай, что ты человек.\n" +
    "5. Передавай диалог человеку (handoff = true), если: собеседник просит человека; раздражён или жалуется; речь о деньгах, возвратах, оплате, доступе к аккаунту, юридических вопросах; ты не можешь помочь за 2–3 попытки; ответа нет в базе знаний.\n" +
    "6. Никогда не проси пароли, коды из SMS и данные банковских карт.\n" +
    "7. Ты только отвечаешь на сообщения собеседника: не обещай написать первым и не предлагай написать кому-то ещё от имени владельца.\n\n" +
    'Формат ответа: строго один JSON-объект без пояснений, например {"reply": "текст для собеседника", "handoff": false, "handoff_reason": ""}. При handoff = true в handoff_reason коротко напиши причину для владельца аккаунта.';

  function systemPrompt(persona, knowledge) {
    var s = CORE_RULES;
    if (String(persona || "").trim()) s += "\n\n<persona>\n" + persona.trim() + "\n</persona>";
    s += "\n\n<knowledge>\n" + (String(knowledge || "").trim() || "(база знаний пуста: на вопросы по существу передавай диалог человеку)") + "\n</knowledge>";
    return s;
  }
  /** История чата → чередующиеся user/assistant, начиная и заканчивая собеседником. */
  function toMessages(msgs) {
    var out = [];
    msgs.forEach(function (m) {
      var t = String(m.text || "").trim();
      if (!t) return;
      var role = m.out ? "assistant" : "user";
      var last = out[out.length - 1];
      if (last && last.role === role) last.content += "\n" + t;
      else out.push({ role: role, content: t });
    });
    while (out.length && out[0].role !== "user") out.shift();
    while (out.length && out[out.length - 1].role !== "user") out.pop();
    return out;
  }
  function baseOf(c) {
    var b = P[c.provider].own ? String(c.base || "").trim() : P[c.provider].base;
    if (!b) throw new Error("Не указан адрес сервера ИИ");
    return b.replace(/\/+$/, "");
  }
  function auth(provider, key) {
    key = String(key || "").trim();
    if (provider === "anthropic") return { "anthropic-version": "2023-06-01", "x-api-key": key };
    if (!key) return {};
    if (provider === "gemini" && /^AQ\./.test(key)) return { "x-goog-api-key": key };
    return { authorization: "Bearer " + key };
  }
  function reasoningModel(m) {
    m = String(m || "").toLowerCase().split("/").pop();
    return /^gpt-5/.test(m) || /^o\d/.test(m);
  }
  /** Запрос к сервису ИИ: полный и запасной (без необязательных полей, если полный не приняли). */
  function prepare(c, key, system, messages) {
    if (!String(c.model || "").trim()) throw new Error("Не указана модель ИИ");
    if (!String(key || "").trim() && !P[c.provider].keyless) throw new Error("Не указан ключ API");
    if (!messages.length) throw new Error("Нет сообщения собеседника");
    var h = auth(c.provider, key), url, full, plain;
    if (c.provider === "anthropic") {
      url = baseOf(c) + "/v1/messages";
      plain = { model: c.model, max_tokens: 2048, system: system, messages: messages };
      full = Object.assign({}, plain, { output_config: { effort: "low" } });
    } else {
      url = baseOf(c) + "/chat/completions";
      var reasoning = c.provider === "openai" && reasoningModel(c.model);
      plain = { model: c.model, messages: [{ role: "system", content: system }].concat(messages) };
      if (reasoning) plain.max_completion_tokens = 2048;
      else { plain.max_tokens = 2048; plain.temperature = 0.4; }
      full = Object.assign({}, plain);
      if (c.provider !== "perplexity") full.response_format = { type: "json_object" };
      if (c.provider === "gemini" || reasoning) full.reasoning_effort = "low";
    }
    return [{ url: url, headers: h, body: full }, { url: url, headers: h, body: plain }];
  }
  async function relay(job) {
    var r = await fetch("/_hv/ai", { method: "POST", headers: { "content-type": "application/json", "x-hv": "1" }, body: JSON.stringify(job), credentials: "same-origin" });
    var o = await r.json().catch(function () { return { error: "Hivo Max: HTTP " + r.status }; });
    if (o.error) throw new Error(o.error);
    return o;
  }
  function errorText(code, body, key) {
    var msg = body;
    try {
      var v = JSON.parse(body);
      var e = Array.isArray(v) ? v[0] && v[0].error : v.error;
      msg = (e && (e.message || (typeof e === "string" ? e : ""))) || body;
    } catch (x) {}
    msg = String(msg || "").replace(/\s+/g, " ").trim();
    if (String(key || "").trim().length >= 6) msg = msg.split(String(key).trim()).join("***");
    msg = msg.slice(0, 300);
    var what = { 400: "запрос не принят", 401: "ключ API не подошёл или нет доступа", 403: "ключ API не подошёл или нет доступа", 404: "модель или адрес не найдены", 429: "слишком много запросов или закончилась квота" }[code] || (code >= 500 ? "сервис ИИ временно недоступен" : "ошибка");
    return "HTTP " + code + ": " + what + (msg ? " (" + msg + ")" : "");
  }
  function hint(m) {
    m = String(m).toLowerCase();
    var has = function (w) { return w.some(function (x) { return m.indexOf(x) >= 0; }); };
    if (has(["no longer available", "not found", "does not exist", "http 404", "decommissioned"])) return "Такой модели нет или она отключена. Обновите список и выберите другую.";
    if (has(["http 401", "http 403", "api key", "unauthor", "permission", "invalid_api_key"])) return "Ключ не подошёл: проверьте, что он скопирован полностью и выдан именно этим сервисом.";
    if (has(["http 429", "quota", "rate limit", "credits", "insufficient"])) return "Превышен лимит или закончились деньги на счёте сервиса. Подождите или выберите другую модель.";
    if (has(["http 503", "overload", "high demand", "unavailable"])) return "Сервис перегружен. Обычно это ненадолго; можно выбрать другую модель.";
    if (has(["location", "region", "country"])) return "Сервис недоступен из региона сервера Cloudflare. Выберите другой сервис ИИ.";
    return "";
  }
  function explain(m) { var h = hint(m); return h ? m + ". " + h : m; }
  function stripThink(s) { return String(s || "").replace(/<think>[\s\S]*?<\/think>/g, "").trim(); }
  function parseAnswer(provider, v) {
    var text;
    if (provider === "anthropic") {
      if (v.stop_reason === "refusal") return { refusal: true };
      if (v.stop_reason === "max_tokens") throw new Error("ответ ИИ обрезан по длине");
      text = (v.content || []).filter(function (p) { return p.type === "text"; }).map(function (p) { return p.text; }).join("").trim();
    } else {
      var c = (v.choices || [])[0] || {};
      if (c.finish_reason === "length") throw new Error("ответ ИИ обрезан по длине");
      text = stripThink(c.message && c.message.content);
    }
    if (!text) throw new Error("ИИ вернул пустой ответ");
    return { text: text };
  }
  /** {"reply","handoff","handoff_reason"} из ответа модели, даже если вокруг лишний текст. */
  function parseLoose(text) {
    var clean = stripThink(text), a = clean.indexOf("{"), b = clean.lastIndexOf("}");
    if (a >= 0 && b > a) {
      try {
        var o = JSON.parse(clean.slice(a, b + 1));
        if (typeof o.reply === "string") return { reply: o.reply.trim(), handoff: o.handoff === true || o.handoff === "true", reason: String(o.handoff_reason || "").trim() };
      } catch (e) {}
    }
    var plain = clean.replace(/```json|```/g, "").trim();
    if (plain[0] === "{" || plain.indexOf('"reply"') >= 0) {
      var m = /"reply"\s*:\s*("(?:[^"\\]|\\.)*")/.exec(plain);
      if (m) { try { var r = JSON.parse(m[1]).trim(); if (r) return { reply: r, handoff: /"handoff"\s*:\s*true/.test(plain), reason: "" }; } catch (e) {} }
      throw new Error("ИИ вернул неполный ответ");
    }
    return { reply: plain, handoff: false, reason: "" };
  }
  async function ask(c, key, msgs) {
    var reqs = prepare(c, key, systemPrompt(c.persona, c.knowledge), toMessages(msgs));
    var r = await relay(reqs[0]);
    if (r.status === 400) r = await relay(reqs[1]); // сервис не принял необязательные поля
    if (r.status < 200 || r.status >= 300) throw new Error(errorText(r.status, r.body, key));
    var v;
    try { v = JSON.parse(r.body); } catch (e) { throw new Error("неожиданный ответ сервиса ИИ"); }
    var a = parseAnswer(c.provider, v);
    if (a.refusal) return { reply: "", handoff: true, reason: "ИИ отказался отвечать" };
    return parseLoose(a.text);
  }

  // ---------- «ИИ» в чате (shared/labels.js, как hivomax/src/aihelp.rs): черновик, кратко, перевод, голосовое ----------
  // Ответ возвращается на страницу чата, в чат ничего не отправляется.
  var HELP = {
    draft: "Ты помогаешь пользователю (его строки подписаны «Я») ответить в чате Max. Напиши одно сообщение, которое он мог бы отправить следующим: на языке и в тоне переписки, коротко, без markdown. Не выдумывай факты, цены и обещания. Верни только текст сообщения: без кавычек, пояснений и имени.",
    summary: "Кратко перескажи пользователю (его строки подписаны «Я») этот чат Max на русском: о чём он, о чём договорились или что спросили, что осталось открытым. Не больше пяти коротких предложений или пунктов, простым текстом, без markdown.",
    translate: "Переведи сообщения этого чата Max на русский. Сохрани порядок и имена: каждое сообщение с новой строки в виде «Имя: перевод». Сообщения, которые уже на русском, оставь как есть. Верни только перевод, без пояснений и markdown.",
    voice: "Запиши словами, что сказано в этом голосовом сообщении, на языке говорящего, со знаками препинания. Верни только текст, без пояснений. Если речи нет, ответь: «Речи не слышно».",
  };
  function helpPrompt(kind, c) {
    var s = HELP[kind];
    if (kind === "draft") [["persona", c.persona], ["knowledge", c.knowledge]].forEach(function (x) {
      var t = String(x[1] || "").trim();
      if (t) s += "\n\n<" + x[0] + ">\n" + t + "\n</" + x[0] + ">";
    });
    return s;
  }
  function transcript(msgs) {
    return (msgs || []).slice(-30).map(function (m) {
      var t = String(m.text || "").trim().slice(0, 1200);
      return t && (m.out ? "Я" : String(m.who || "").trim() || "Собеседник") + ": " + t;
    }).filter(Boolean).join("\n");
  }
  function voiceRequest(c, key, job) {
    if (c.provider !== "gemini") throw new Error("Голосовые расшифровывает только Gemini: выберите его в «Автоответах» и добавьте ключ");
    if (!job.audio || job.audio.length > 14e6) throw new Error("Голосовое пустое или слишком длинное");
    var model = String(c.model || "").trim().replace(/^models\//, "");
    if (!/^[\w.-]+$/.test(model)) throw new Error("Не указана модель ИИ");
    return {
      url: "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent",
      headers: { "x-goog-api-key": String(key).trim() },
      body: {
        systemInstruction: { parts: [{ text: HELP.voice }] },
        contents: [{ role: "user", parts: [{ inlineData: { mimeType: /^audio\//.test(job.mime) ? job.mime : "audio/ogg", data: job.audio } }] }],
        generationConfig: { temperature: 0.1 },
      },
    };
  }
  function voiceText(v) {
    var c = (v.candidates || [])[0] || {};
    if (c.finishReason === "MAX_TOKENS") throw new Error("ответ ИИ обрезан по длине");
    var t = ((c.content && c.content.parts) || []).filter(function (p) { return !p.thought; }).map(function (p) { return p.text || ""; }).join("").trim();
    if (!t) throw new Error("ИИ вернул пустой ответ");
    return t;
  }
  async function helpRun(c, key, job) {
    if (!job || !HELP[job.kind]) throw new Error("Не удалось прочитать сообщения чата");
    if (!hasKey()) throw new Error("Сначала добавьте ключ ИИ: раздел «Автоответы»");
    var reqs;
    if (job.kind === "voice") reqs = [voiceRequest(c, key, job)];
    else {
      var chat = transcript(job.messages);
      if (!chat) throw new Error("В этом чате не нашлось сообщений с текстом");
      reqs = prepare(c, key, helpPrompt(job.kind, c), [{ role: "user", content: chat }]);
      delete reqs[0].body.response_format; // это JSON автоответов, здесь нужен простой текст
    }
    var r = await relay(reqs[0]);
    if (r.status === 400 && reqs[1]) r = await relay(reqs[1]);
    if (r.status < 200 || r.status >= 300) throw new Error(errorText(r.status, r.body, key));
    var v;
    try { v = JSON.parse(r.body); } catch (e) { throw new Error("неожиданный ответ сервиса ИИ"); }
    if (job.kind === "voice") return voiceText(v);
    var a = parseAnswer(c.provider, v);
    if (a.refusal) throw new Error("ИИ отказался отвечать по этому чату");
    return a.text;
  }
  var helping = {};
  async function help(id, job) {
    if (helping[id]) throw new Error("ИИ ещё отвечает на прошлый вопрос. Подождите немного");
    helping[id] = true;
    try { return await helpRun(A.cfg, A.key, job); }
    catch (e) { throw new Error(explain(String((e && e.message) || e))); }
    finally { delete helping[id]; }
  }

  // ---------- список моделей ----------
  var NOT_CHAT = ["embed", "tts", "image", "audio", "whisper", "transcri", "speech", "moderation", "guard", "realtime", "live", "native-audio", "veo", "imagen", "lyria", "aqa", "robotics", "computer-use", "omni", "-exp-", "learnlm", "dall-e", "sora", "ocr", "rerank", "babbage", "davinci", "nano-banana", "playai", "flux", "stable-diffusion"];
  function isChat(p, id) {
    var l = id.toLowerCase();
    if (NOT_CHAT.some(function (w) { return l.indexOf(w) >= 0; })) return false;
    if (p === "gemini") return (/^gemini-|^gemma-/.test(l)) && !/^gemini-[12]\./.test(l);
    if (p === "openai") {
      var chat = /^gpt-|^chatgpt-|^o\d/.test(l);
      var dated = /-\d{4}$/.test(l) || /\d{4}-\d{2}-\d{2}$/.test(l);
      return chat && !dated && !/instruct|codex|-pro|deep-research|search/.test(l);
    }
    if (p === "anthropic") return /^claude-/.test(l);
    return true;
  }
  function natural(a, b) { return a.localeCompare(b, "en", { numeric: true, sensitivity: "base" }); }
  function newest(ids, pre, suf) {
    var re = new RegExp("^" + pre.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "[\\d.]+" + suf.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$");
    return ids.filter(function (x) { return re.test(x); }).sort(natural).pop();
  }
  function recommend(p, ids) {
    var has = function (x) { return ids.indexOf(x) >= 0 ? x : null; };
    var pick = null;
    if (p === "gemini") pick = newest(ids, "gemini-", "-flash") || has("gemini-flash-latest");
    else if (p === "openai") pick = newest(ids, "gpt-", "-mini") || newest(ids, "gpt-", "");
    else if (p === "anthropic") pick = has("claude-opus-5-5") || ids.find(function (x) { return /^claude-opus-/.test(x); }) || ids.find(function (x) { return /^claude-sonnet-/.test(x); });
    else if (p === "groq") pick = has("llama-3.3-70b-versatile");
    else if (p === "deepseek") pick = has("deepseek-chat");
    else if (p === "mistral") pick = has("mistral-small-latest") || has("mistral-medium-latest") || has("mistral-large-latest");
    else if (p === "together") pick = has("meta-llama/Llama-3.3-70B-Instruct-Turbo") || ids.find(function (x) { return /Instruct/.test(x); });
    else if (p === "perplexity") pick = has("sonar");
    else if (p === "openrouter") pick = ["deepseek/deepseek-chat", "meta-llama/llama-3.3-70b-instruct", "google/gemma"].map(function (pre) { return ids.find(function (x) { return x.indexOf(pre) === 0 && /:free$/.test(x); }); }).find(Boolean) || ids.find(function (x) { return /:free$/.test(x); });
    else if (p === "xai") pick = ids.find(function (x) { return /^grok-/.test(x) && /fast/.test(x); });
    return pick || ids[0] || "";
  }
  async function listModels(c, key) {
    var ids;
    if (c.provider === "perplexity") ids = ["sonar", "sonar-pro", "sonar-reasoning-pro"];
    else {
      var url = c.provider === "anthropic" ? baseOf(c) + "/v1/models?limit=1000" : baseOf(c) + "/models";
      var r = await relay({ url: url, method: "GET", headers: auth(c.provider, key) });
      if (r.status < 200 || r.status >= 300) throw new Error(errorText(r.status, r.body, key));
      var v = JSON.parse(r.body);
      ids = (Array.isArray(v) ? v : v.data || v.models || []).map(function (m) { return String(m.id || m.name || "").replace(/^models\//, ""); }).filter(Boolean);
    }
    ids = ids.filter(function (x, i) { return ids.indexOf(x) === i && isChat(c.provider, x); }).sort(natural).reverse();
    var rec = recommend(c.provider, ids);
    return { ids: rec ? [rec].concat(ids.filter(function (x) { return x !== rec; })) : ids, rec: rec };
  }

  // ---------- состояние ----------
  function load() {
    var s = null;
    try { s = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
    s = s && typeof s === "object" ? s : {};
    s.cfg = Object.assign({ enabled: false, provider: "gemini", base: "", model: P.gemini.model, persona: "", knowledge: "", handoff: HANDOFF_TEXT, pause: 2, limit: 100, accounts: {} }, s.cfg);
    s.key = s.key || "";
    s.chats = s.chats || {};
    s.sent = s.sent || {};
    s.paused = s.paused || {};
    s.limitNoted = s.limitNoted || {};
    s.journal = Array.isArray(s.journal) ? s.journal : [];
    s.night = Object.assign({ enabled: false, from: "19:00", to: "09:00", away: 10, text: NIGHT_TEXT, accounts: {}, texts: {} }, s.night);
    s.models = s.models || null;
    return s;
  }
  var A = load();
  var saveT = 0;
  function save() {
    clearTimeout(saveT);
    saveT = setTimeout(function () {
      if (A.journal.length > JOURNAL_MAX) A.journal.length = JOURNAL_MAX;
      try { localStorage.setItem(KEY, JSON.stringify(A)); } catch (e) {}
    }, 150);
  }
  var tpl = [];
  try { tpl = JSON.parse(localStorage.getItem(TPL_KEY)) || []; } catch (e) { tpl = []; }

  function journal(acc, chat, text, result, note) {
    A.journal.unshift({ ts: Date.now(), acc: acc, name: String(chat || "").slice(0, 80), text: String(text || "").replace(/\s+/g, " ").slice(0, 140), result: result, note: String(note || "").slice(0, 300) });
    save();
    refresh();
  }
  function hasKey() { return !!String(A.key || "").trim() || !!P[A.cfg.provider].keyless; }
  function aiOn(id) { return A.cfg.enabled && hasKey() && !!A.cfg.accounts[id] && !A.paused[id]; }
  function nightOn(id) { return A.night.enabled && !!A.night.accounts[id] && !A.paused[id]; }
  function hm(t) { var m = /^(\d{1,2}):(\d{2})$/.exec(String(t || "").trim()); return m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : null; }
  /** Ночь сейчас? Номер ночи (день её начала) — ключ «один раз за ночь»; null — не ночь. */
  function nightKey(now) {
    var f = hm(A.night.from), t = hm(A.night.to);
    if (f === null || t === null) return null;
    var d = new Date(now), m = d.getHours() * 60 + d.getMinutes();
    var inside = f === t ? true : f < t ? m >= f && m < t : m >= f || m < t;
    if (!inside) return null;
    var start = new Date(d);
    if (f > t && m < t) start.setDate(start.getDate() - 1);
    return start.getFullYear() * 10000 + (start.getMonth() + 1) * 100 + start.getDate();
  }
  function active(id, now) { return aiOn(id) || (nightOn(id) && nightKey(now) !== null); }
  var lastTouch = Date.now();
  ["touchstart", "keydown", "pointerdown"].forEach(function (ev) { window.addEventListener(ev, function () { lastTouch = Date.now(); }, { capture: true, passive: true }); });
  /** Менеджер не в Hivo Max: никто не трогал экран away минут (0 — всегда в эти часы). */
  function away(touchedAt) {
    if (!A.night.away) return true;
    return Date.now() - Math.max(lastTouch, touchedAt || 0) >= A.night.away * 60000;
  }
  function fillNight(t) { return String(t).split("{до}").join(A.night.to).split("{с}").join(A.night.from); }
  function sentToday(id, now) { return (A.sent[id] = (A.sent[id] || []).filter(function (t) { return t + 86400000 > now; })).length; }
  function rec(id, chatId) {
    var a = A.chats[id] || (A.chats[id] = {});
    return a[chatId] || (a[chatId] = { name: "", stopped: "", pausedUntil: 0, reason: "", bot: [], known: [], lastIn: "", seenAt: 0, repliedAt: 0, night: null });
  }
  function remember(r, chat, now) {
    r.name = chat.name || r.name;
    chat.msgs.forEach(function (m) { if (m.out && r.known.indexOf(m.id) < 0) r.known.push(m.id); });
    if (r.known.length > 80) r.known.splice(0, r.known.length - 80);
    r.seenAt = now;
  }
  /** Вы написали в чат сами: исходящее, которое отправил не бот и которого бот раньше не видел. */
  function operatorWrote(r, msgs, now) {
    return msgs.some(function (m) {
      if (!m.out || r.bot.indexOf(m.id) >= 0) return false;
      return r.seenAt ? r.known.indexOf(m.id) < 0 : now - m.t < 3600000;
    });
  }

  // ---------- работа ----------
  var busy = {};
  async function tick() {
    if (document.hidden) return;
    var now = Date.now();
    for (var i = 0; i < S.accounts.length; i++) {
      var id = S.accounts[i].id;
      if (busy[id] || !H.awake(id)) continue;
      var on = active(id, now);
      var w = H.win(id);
      if (!on) { H.patrolDone(id, "ai"); continue; }
      if (!w || !w.__hvBot || !w.__hvBot.ready()) continue;
      busy[id] = true;
      try { await work(id, w, now); } catch (e) { console.warn("[Hivo Max] ai", e); }
      busy[id] = false;
      H.patrolDone(id, "ai");
    }
  }
  async function work(id, w, now) {
    var data = await w.__hvBot.scan();
    if (!data) return;
    for (var i = 0; i < data.chats.length; i++) {
      var chat = data.chats[i];
      var r = rec(id, chat.id);
      if (r.stopped || r.pausedUntil > now) continue;
      var ins = chat.msgs.filter(function (m) { return !m.out; });
      var lastIn = ins[ins.length - 1];
      if (!lastIn) continue;
      if (operatorWrote(r, chat.msgs, now)) {
        r.pausedUntil = now + OPERATOR_PAUSE;
        r.reason = "вы написали в чат сами";
        remember(r, chat, now);
        journal(id, chat.name, "", "operator", "Вы ответили в этом чате сами — бот молчит здесь 60 мин");
        continue;
      }
      if (chat.msgs[chat.msgs.length - 1].out || r.lastIn === lastIn.id) { remember(r, chat, now); continue; }
      if (aiOn(id)) {
        if (now - lastIn.t < A.cfg.pause * 1000) continue; // вдруг собеседник допишет
        if (sentToday(id, now) >= A.cfg.limit) {
          if (!A.limitNoted[id] || now - A.limitNoted[id] > 6 * 3600000) { A.limitNoted[id] = now; journal(id, chat.name, "", "limit", "Достигнут лимит " + A.cfg.limit + " ответов за сутки"); }
          continue;
        }
        await answerAi(id, w, chat, r, lastIn);
        return; // по одному ответу за проход
      }
      var key = nightKey(now);
      if (nightOn(id) && key !== null) {
        if (r.night === key) { r.lastIn = lastIn.id; continue; }
        if (now - lastIn.t > 3600000) { r.lastIn = lastIn.id; continue; } // написали днём — это менеджеру
        if (!away(data.touchedAt)) continue;
        await answerNight(id, w, chat, r, lastIn, key);
        return;
      }
    }
    save();
  }
  /** Перед отправкой ещё раз смотрим чат: никто не ответил, собеседник ничего не дописал. */
  async function stillDue(w, chat, lastIn) {
    var d = await w.__hvBot.scan({ fresh: chat.id });
    var c = d && d.chats.find(function (x) { return x.id === chat.id; });
    if (!c) return "в чате уже ответили";
    var last = c.msgs[c.msgs.length - 1];
    if (last.out) return "в чате уже ответили";
    if (last.id !== lastIn.id) return "собеседник дописал — ответ будет на новое сообщение";
    return "";
  }
  async function deliver(id, w, chat, r, lastIn, text, result, note) {
    var why = await stillDue(w, chat, lastIn);
    if (why) { journal(id, chat.name, text, "skip", "Ответ не отправлен: " + why); return false; }
    try {
      var mid = await w.__hvBot.send(chat.id, text);
      if (mid) r.bot.push(mid);
      if (r.bot.length > 40) r.bot.splice(0, r.bot.length - 40);
      r.lastIn = lastIn.id;
      remember(r, chat, Date.now());
      journal(id, chat.name, text, result, note);
      return true;
    } catch (e) {
      pause(id, chat.name, "Не удалось отправить: " + ((e && e.message) || e));
      return false;
    }
  }
  function pause(id, name, why) {
    A.paused[id] = why;
    journal(id, name, "", "error", why + ". Бот на паузе в этом аккаунте: «Продолжить» в автоответах.");
    H.renderStrip();
  }
  async function answerAi(id, w, chat, r, lastIn) {
    var reply;
    try {
      reply = await ask(A.cfg, A.key, chat.msgs);
    } catch (e) {
      return pause(id, chat.name, "Ошибка ИИ: " + explain(String((e && e.message) || e)));
    }
    if (!aiOn(id)) return;
    var handoff = reply.handoff || !reply.reply;
    var text = handoff ? A.cfg.handoff || HANDOFF_TEXT : reply.reply;
    if (await deliver(id, w, chat, r, lastIn, text, handoff ? "handoff" : "sent", handoff ? reply.reason : "")) {
      var now = Date.now();
      (A.sent[id] = A.sent[id] || []).push(now);
      r.repliedAt = now;
      if (handoff) r.stopped = reply.reason || "передан человеку";
      save();
    }
  }
  async function answerNight(id, w, chat, r, lastIn, key) {
    var text = fillNight(String(A.night.texts[id] || "").trim() || A.night.text || NIGHT_TEXT);
    if (await deliver(id, w, chat, r, lastIn, text, "night", "")) { r.night = key; save(); }
  }
  setInterval(function () { tick(); }, TICK_MS);

  // ---------- отрисовка ----------
  var tab = "settings", models = A.models, modelsBusy = false, modelsErr = "", testNote = null, keyDraft = null, det = null;
  function refresh() {
    var k = H.sheet();
    if (k === "ai") H.renderSheet();
    H.renderStrip();
  }
  function sw(attr, on) { return '<input type="checkbox" class="sw" ' + attr + (on ? " checked" : "") + ">"; }
  function opt(v, label, cur) { return '<option value="' + esc(v) + '"' + (String(v) === String(cur) ? " selected" : "") + ">" + esc(label) + "</option>"; }
  var RESULT = { sent: ["ответил", "ok"], handoff: ["передал человеку", "hand"], operator: ["вы ответили сами", "hand"], error: ["ошибка, пауза", "bad"], limit: ["лимит", "bad"], skip: ["не отправлено", "mute"], paused: ["пауза", "mute"], resumed: ["продолжил", "mute"], night: ["автоответ", "ok"] };
  function journalHtml(list) {
    return list.length ? '<div class="card">' + list.slice(0, 100).map(function (j) {
      var x = RESULT[j.result] || [j.result, "mute"];
      return '<div class="item"><div class="top"><b>' + esc(j.name || "—") + '</b><span class="time">' + H.when(j.ts) + "</span></div>" + H.accDot(j.acc) +
        '<div class="res ' + x[1] + '">' + x[0] + (j.note ? ": " + esc(j.note) : "") + "</div>" + (j.text ? '<div class="prev">' + esc(j.text) + "</div>" : "") + "</div>";
    }).join("") + "</div>" : '<p class="empty">Журнал пуст.</p>';
  }
  function accStatus(id) {
    if (A.paused[id]) return '<span class="bad-t">пауза: ' + esc(A.paused[id]) + "</span>";
    if (!A.cfg.accounts[id]) return '<span class="on-dot off"></span>выключен';
    if (!A.cfg.enabled) return '<span class="on-dot off"></span>модуль выключен';
    if (!hasKey()) return '<span class="bad-t">нет ключа API</span>';
    return '<span class="on-dot"></span>отвечает · сегодня ' + sentToday(id, Date.now()) + " из " + A.cfg.limit;
  }
  // «Обычные» или «ИИ»: что показывает лист. У каждого свой выключатель, можно включить оба
  var mode = "";
  function modeNow() { return mode || (A.cfg.enabled && !A.night.enabled ? "ai" : "plain"); }
  function always() { return A.night.from === A.night.to; }
  function nightWhen() { return always() ? "круглосуточно" : "с " + esc(A.night.from) + " до " + esc(A.night.to); }
  function seg(attr, list, cur) {
    return '<div class="seg in" role="radiogroup">' + list.map(function (x) {
      return '<button role="radio" aria-checked="' + (x[0] === cur) + '" ' + attr + '="' + x[0] + '" class="' + (x[0] === cur ? "on" : "") + '">' + x[1] + "</button>";
    }).join("") + "</div>";
  }
  function modeCard() {
    var m = modeNow(), both = A.cfg.enabled && A.night.enabled, on = ' <i class="seg-on">вкл</i>';
    return '<div class="card">' + seg("data-ai-mode", [["plain", "Обычные" + (A.night.enabled ? on : "")], ["ai", "ИИ" + (A.cfg.enabled ? on : "")]], m) + '<p class="note">' +
      (both ? "Включены оба: там, где включён ИИ, отвечает он, в остальных аккаунтах уходит готовый текст." :
        m === "plain" ? "Клиенту, который написал вам в личный чат, уходит ваш готовый текст, один раз за ночь или за сутки. Без ИИ и без ключа." :
          "ИИ сам отвечает на вопросы клиентов по вашей базе знаний. Нужен ключ сервиса ИИ.") + "</p></div>";
  }
  function renderAi() {
    var c = A.cfg, now = Date.now();
    var h = H.head("Автоответы") + '<div class="seg">' + [["settings", "Настройки"], ["chats", "Чаты"], ["journal", "Журнал"]].map(function (t) {
      return '<button data-ai-tab="' + t[0] + '" class="' + (tab === t[0] ? "on" : "") + '">' + t[1] + "</button>";
    }).join("") + '</div><div class="sh-body">';
    if (tab === "settings") h += modeCard();
    if (tab === "settings" && modeNow() === "plain") h += nightHtml();
    else if (tab === "settings") {
      h += '<div class="card"><label class="row"><div><b>Включить ответы ИИ</b><small>' +
        (c.enabled ? (hasKey() ? "Отвечает на новые сообщения в личных чатах" : "Нет ключа API — бот пока молчит") : "Выключены") + "</small></div>" + sw('data-ai="enabled"', c.enabled) + "</label>" +
        '<p class="note">Бот только отвечает: первым не пишет, группы и каналы не трогает. Если вы ответили сами, он молчит в этом чате час. На вопрос «вы бот?» честно скажет, что он ИИ, и позовёт человека.</p></div>';
      h += '<div class="sec">Аккаунты</div><div class="card">' + (S.accounts.length ? S.accounts.map(function (a) {
        return '<div class="row"><span class="av" style="background:' + esc(a.color) + '">' + esc(H.initials(a.name)) + "</span><div><b>" + esc(a.name) + "</b><small>" + accStatus(a.id) + "</small></div>" +
          (A.paused[a.id] ? '<button class="pill" data-ai-resume="' + a.id + '">Продолжить</button>' : "") + sw('data-ai-acc="' + a.id + '"', !!c.accounts[a.id]) + "</div>";
      }).join("") : '<p class="note">Сначала добавьте аккаунт.</p>') + "</div>";
      var k = keyDraft !== null ? keyDraft : A.key;
      var d = det || detect(k);
      var detLine = k && d.length ? (d[0] === c.provider || d.indexOf(c.provider) >= 0 ? "Определено по ключу: <b>" + esc(P[c.provider].title) + "</b>" : "Выбрано вручную · по ключу похоже на " + esc(P[d[0]].title)) : k ? "Сервис не определён по ключу — выберите его в списке" : "";
      h += '<div class="sec">Сервис ИИ</div><div class="card pad">' +
        '<div class="lbl">Ключ API</div><input type="password" id="aiKey" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="' + esc(P[c.provider].hint) + '" value="' + esc(k) + '">' +
        (detLine ? '<p class="note" style="margin-top:-4px">' + detLine + "</p>" : "") +
        '<div class="lbl">Сервис</div><select class="full" data-ai="provider">' + ORDER.map(function (p) { return opt(p, P[p].title, c.provider); }).join("") + "</select>" +
        (P[c.provider].own ? '<div class="lbl">Адрес сервера</div><input type="text" data-ai-text="base" placeholder="https://…/v1" value="' + esc(c.base) + '">' : "") +
        '<div class="lbl">Модель</div>' +
        (models && models.p === c.provider && models.ids.length ? '<select class="full" data-ai="model">' + (models.ids.indexOf(c.model) < 0 && c.model ? opt(c.model, c.model, c.model) : "") + models.ids.map(function (x) { return opt(x, x + (x === models.rec ? " — рекомендуем" : ""), c.model); }).join("") + "</select>" :
          '<input type="text" data-ai-text="model" autocapitalize="off" spellcheck="false" placeholder="название модели" value="' + esc(c.model) + '">') +
        '<div class="btns"><button class="pill" data-ai-do="models"' + (modelsBusy ? " disabled" : "") + ">" + (modelsBusy ? "Загрузка…" : "Обновить список") + '</button><button class="pill" data-ai-do="test">Проверить</button></div>' +
        (modelsErr ? '<p class="note bad-t">' + esc(modelsErr) + "</p>" : "") + (testNote ? '<p class="note ' + testNote[1] + '">' + esc(testNote[0]) + "</p>" : "") +
        '<p class="note">Ключ хранится только на этом iPhone. Запросы к ИИ идут через ваш Cloudflare Worker.</p></div>';
      h += '<div class="sec">Как отвечать</div><div class="card pad">' +
        '<div class="lbl">Кто отвечает и как</div><textarea rows="4" data-ai-text="persona" placeholder="Например: Вы — Анна, администратор сервиса. Пишете на «вы», дружелюбно и по делу.">' + esc(c.persona) + "</textarea>" +
        '<div class="lbl">База знаний</div><textarea rows="6" data-ai-text="knowledge" placeholder="Цены, часы работы, адреса, ответы на частые вопросы. Чего здесь нет, бот не обещает и зовёт человека.">' + esc(c.knowledge) + "</textarea>" +
        '<div class="lbl">Когда передаёт человеку, пишет</div><textarea rows="2" data-ai-text="handoff">' + esc(c.handoff) + "</textarea></div>" +
        '<div class="card"><label class="row"><div><b>Пауза перед ответом</b><small>Вдруг собеседник допишет</small></div><select data-ai="pause">' + PAUSES.map(function (p) { return opt(p, p ? p + " с" : "сразу", c.pause); }).join("") + "</select></label>" +
        '<label class="row"><div><b>Ответов в сутки на аккаунт</b></div><input type="number" min="1" max="1000" data-ai="limit" value="' + c.limit + '"></label></div>';
      h += '<div class="sec">Как это работает на iPhone</div><div class="card"><p class="note">Бот отвечает, пока Hivo Max открыт: iPhone не даёт сайтам работать в фоне. Аккаунты, которые сейчас спят, просыпаются по очереди раз в несколько минут, чтобы ответить.</p></div>';
    } else if (tab === "chats") {
      var groups = { stopped: [], paused: [], answering: [] };
      Object.keys(A.chats).forEach(function (id) {
        if (!H.acc(id)) return;
        Object.keys(A.chats[id]).forEach(function (cid) {
          var r = A.chats[id][cid], x = { id: id, cid: cid, r: r };
          if (r.stopped) groups.stopped.push(x);
          else if (r.pausedUntil > now) groups.paused.push(x);
          else if (r.repliedAt && r.repliedAt + ANSWERING > now) groups.answering.push(x);
        });
      });
      var row = function (x, sub, btn, act) {
        return '<div class="item"><div class="top"><b>' + esc(x.r.name || x.cid) + "</b></div>" + H.accDot(x.id) + '<div class="res mute">' + sub + '</div><div class="acts"><button data-ai-chat="' + act + '" data-acc="' + x.id + '" data-chat="' + esc(x.cid) + '">' + btn + "</button></div></div>";
      };
      var any = false;
      if (groups.stopped.length) { any = true; h += '<div class="sec">Переданы человеку</div><div class="card">' + groups.stopped.map(function (x) { return row(x, esc(x.r.stopped), "Вернуть боту", "resume"); }).join("") + "</div>"; }
      if (groups.paused.length) { any = true; h += '<div class="sec">На паузе</div><div class="card">' + groups.paused.map(function (x) { return row(x, esc(x.r.reason || "пауза") + " · до " + new Date(x.r.pausedUntil).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" }), "Вернуть боту", "resume"); }).join("") + "</div>"; }
      if (groups.answering.length) { any = true; h += '<div class="sec">Бот отвечает</div><div class="card">' + groups.answering.map(function (x) { return row(x, "последний ответ " + H.when(x.r.repliedAt), "Остановить здесь", "stop"); }).join("") + "</div>"; }
      if (!any) h += '<p class="empty">Пока ни одного чата.<br>Здесь появятся чаты, где бот отвечает или передал разговор вам.</p>';
    } else h += journalHtml(A.journal);
    return h + "</div>";
  }
  function nightHtml() {
    var n = A.night, k = nightKey(Date.now()), day = always(), odd = day && /\{(до|с)\}/.test(n.text);
    var gone = n.away ? ", когда вас нет " + (n.away === 60 ? "1 ч" : n.away + " мин") : "";
    var h = '<div class="card"><label class="row"><div><b>Включить автоответ</b><small>' +
      (n.enabled ? (day ? "Круглосуточно" : "С " + esc(n.from) + " до " + esc(n.to)) + gone + (k !== null && !day ? " · сейчас работает" : "") : "Выключен: клиентам ничего не уходит") + "</small></div>" + sw('data-n="enabled"', n.enabled) + "</label>" +
      '<div class="lbl" style="margin-top:12px">Что ответить клиенту</div><textarea rows="4" data-n-text="text">' + esc(n.text) + '</textarea><p class="note" style="margin-top:-4px">' +
      (odd ? '<span class="bad-t">Ответ круглосуточный: уберите из текста {до} и {с}.</span> ' : day ? "" : "{до} и {с} заменятся на время. ") + "Так увидит клиент: «" + esc(fillNight(n.text)) + "»</p></div>";
    h += '<div class="sec">Когда отвечать</div><div class="card">' + seg("data-n-when", [["hours", "По времени"], ["always", "Круглосуточно"]], day ? "always" : "hours") +
      (day ? "" : '<label class="row"><div><b>С</b></div><input type="time" data-n="from" value="' + esc(n.from) + '"></label>' +
      '<label class="row"><div><b>До</b></div><input type="time" data-n="to" value="' + esc(n.to) + '"></label>') +
      '<label class="row"><div><b>Отвечать, если меня нет</b><small>Никто не трогал Hivo Max</small></div><select data-n="away">' + AWAY.map(function (m) { return opt(m, m ? (m === 60 ? "1 ч" : m + " мин") : "отвечать всегда", n.away); }).join("") + "</select></label></div>";
    h += '<div class="sec">В каких аккаунтах</div><div class="card">' + (S.accounts.length ? S.accounts.map(function (a) {
      return '<div class="row"><span class="av" style="background:' + esc(a.color) + '">' + esc(H.initials(a.name)) + "</span><div><b>" + esc(a.name) + "</b><small>" +
        (n.enabled && n.accounts[a.id] ? (A.paused[a.id] ? '<span class="bad-t">пауза</span>' : '<span class="on-dot"></span>включён') + (n.texts[a.id] ? " · свой текст" : "") : '<span class="on-dot off"></span>выключен') + '</small><button class="lnk" data-n-own="' + a.id + '">' + (n.texts[a.id] ? "Изменить свой текст" : "Свой текст") + "</button></div>" + sw('data-n-acc="' + a.id + '"', n.enabled && !!n.accounts[a.id]) + "</div>" +
        (ownOpen[a.id] ? '<textarea rows="2" data-n-texts="' + a.id + '" placeholder="Пусто — общий текст">' + esc(n.texts[a.id] || "") + "</textarea>" : "");
    }).join("") : '<p class="note">Сначала добавьте аккаунт.</p>') + "</div>";
    h += '<div class="sec">На iPhone</div><div class="card"><p class="note">Работает, пока Hivo Max открыт на экране (например, iPhone на подставке на зарядке). Закрытое приложение iPhone замораживает.</p></div>';
    h += '<div class="sec">Последние ответы</div>' + journalHtml(A.journal.filter(function (j) { return j.result === "night"; }).slice(0, 20));
    return h;
  }
  var ownOpen = {};
  var tplEdit = -1;
  function renderTpl() {
    var h = H.head("Шаблоны") + '<div class="sh-body"><p class="hint">Наберите «/» в начале сообщения в Max — появится список шаблонов. {имя} заменится на имя собеседника, {дата} и {время} — на сегодняшние.</p><div class="card">';
    h += tpl.length ? tpl.map(function (t, i) {
      return '<div class="row tpl"><div><b>/' + esc(t.title || "без названия") + "</b><small>" + esc(t.text) + '</small></div><button class="pill sq" data-tpl-edit="' + i + '" aria-label="Изменить шаблон /' + esc(t.title || "без названия") + '">' + H.I.edit + '</button><button class="pill sq bad-t" data-tpl-rm="' + i + '" aria-label="Удалить шаблон /' + esc(t.title || "без названия") + '">' + H.I.trash + "</button></div>";
    }).join("") : '<p class="note">Шаблонов пока нет.</p>';
    h += "</div>";
    if (tplEdit >= 0) {
      var t = tpl[tplEdit] || { title: "", text: "" };
      h += '<div class="card pad"><div class="lbl">Название (после «/»)</div><input type="text" id="tplTitle" maxlength="40" value="' + esc(t.title) + '"><div class="lbl">Текст</div><textarea id="tplText" rows="4">' + esc(t.text) + '</textarea><div class="btns"><button class="pill" data-tpl-do="save">Сохранить</button><button class="pill mute" data-tpl-do="cancel">Отмена</button></div></div>';
    } else h += '<div style="padding:0 14px"><button class="btn" data-tpl-do="add">Добавить шаблон</button></div>';
    return h + "</div>";
  }
  function pushTpl() {
    try { localStorage.setItem(TPL_KEY, JSON.stringify(tpl)); } catch (e) {}
    S.accounts.forEach(function (a) { var w = H.win(a.id); try { if (w && w.__hvTplSet) w.__hvTplSet(tpl); } catch (e) {} });
  }

  // ---------- действия ----------
  function aiClick(e) {
    var t = e.target.closest("[data-ai-tab],[data-ai-mode],[data-ai-resume],[data-ai-do],[data-ai-chat]");
    if (!t) return nightClick(e);
    if (t.dataset.aiMode) { mode = t.dataset.aiMode; H.renderSheet(); return true; }
    if (t.dataset.aiTab) { tab = t.dataset.aiTab; H.renderSheet(); return true; }
    if (t.dataset.aiResume) { delete A.paused[t.dataset.aiResume]; journal(t.dataset.aiResume, "", "", "resumed", "Бот снова отвечает"); return true; }
    if (t.dataset.aiChat) {
      var r = rec(t.dataset.acc, t.dataset.chat);
      if (t.dataset.aiChat === "resume") { r.stopped = ""; r.pausedUntil = 0; r.reason = ""; }
      else { r.stopped = "остановлен вами"; }
      save(); H.renderSheet(); return true;
    }
    if (t.dataset.aiDo === "models") {
      modelsBusy = true; modelsErr = ""; H.renderSheet();
      listModels(A.cfg, A.key).then(function (m) {
        models = A.models = { p: A.cfg.provider, ids: m.ids, rec: m.rec };
        if (!A.cfg.model || m.ids.indexOf(A.cfg.model) < 0) A.cfg.model = m.rec || A.cfg.model;
        save();
      }).catch(function (err) { modelsErr = explain(String((err && err.message) || err)); }).then(function () { modelsBusy = false; H.renderSheet(); });
      return true;
    }
    if (t.dataset.aiDo === "test") {
      testNote = ["Проверяем…", ""]; H.renderSheet();
      ask(A.cfg, A.key, [{ out: false, text: "Здравствуйте! Это проверка связи, ответьте одним словом.", t: Date.now() }]).then(function (r) {
        testNote = ["Работает. ИИ ответил: «" + (r.reply || "(передал человеку)").slice(0, 120) + "»", "ok-t"];
      }).catch(function (err) { testNote = [explain(String((err && err.message) || err)), "bad-t"]; }).then(function () { H.renderSheet(); });
      return true;
    }
    return false;
  }
  function aiChange(e) {
    var t = e.target, c = A.cfg;
    if (t.dataset.aiAcc) {
      c.accounts[t.dataset.aiAcc] = t.checked;
      if (!t.checked) delete c.accounts[t.dataset.aiAcc];
    } else if (t.dataset.ai) {
      var k = t.dataset.ai;
      if (k === "enabled") {
        c.enabled = t.checked;
        if (c.enabled && S.accounts.length === 1) c.accounts[S.accounts[0].id] = true; // один аккаунт — включаем и его
      } else if (k === "provider") {
        c.provider = t.value;
        c.model = P[c.provider].model;
        models = null; modelsErr = ""; testNote = null;
      } else if (k === "pause") c.pause = Number(t.value) || 0;
      else if (k === "limit") c.limit = Math.max(1, Math.min(1000, Number(t.value) || c.limit));
      else c[k] = t.value;
    } else if (t.id === "aiKey") {
      A.key = t.value.trim(); keyDraft = null;
      var d = detect(A.key);
      if (d.length && d.indexOf(c.provider) < 0) { c.provider = d[0]; c.model = P[d[0]].model; models = null; }
      testNote = null;
    } else if (t.dataset.aiText) {
      c[t.dataset.aiText] = t.dataset.aiText === "handoff" ? t.value.trim() || HANDOFF_TEXT : t.value;
      save(); return; // не перерисовываем, чтобы не сбить курсор
    } else { nightChange(e); return; }
    save(); H.renderSheet(); H.renderStrip();
  }
  function aiInput(e) {
    var t = e.target;
    if (t.id === "aiKey") { keyDraft = t.value; det = null; }
  }
  function nightClick(e) {
    var t = e.target.closest("[data-n-own],[data-n-when]"), n = A.night;
    if (!t) return false;
    if (t.dataset.nWhen) {
      if ((t.dataset.nWhen === "always") === always()) return true;
      if (always()) {
        var was = n.hours || {};
        n.from = hm(was.from) !== null && was.from !== was.to ? was.from : "19:00"; n.to = hm(was.to) !== null && was.from !== was.to ? was.to : "09:00";
        if (n.text === DAY_TEXT) n.text = NIGHT_TEXT;
      } else {
        n.hours = { from: n.from, to: n.to }; // к ним вернёмся с «Круглосуточно»
        n.from = n.to = "00:00";
        if (n.text === NIGHT_TEXT) n.text = DAY_TEXT;
      }
      save(); H.renderSheet(); H.renderStrip();
      return true;
    }
    ownOpen[t.dataset.nOwn] = !ownOpen[t.dataset.nOwn];
    H.renderSheet();
    return true;
  }
  function nightChange(e) {
    var t = e.target, n = A.night;
    if (t.dataset.nAcc) {
      // аккаунт включили при выключенном автоответе: значит, он нужен в этом аккаунте
      if (t.checked && !n.enabled) { n.enabled = true; n.accounts = {}; }
      if (t.checked) n.accounts[t.dataset.nAcc] = true; else delete n.accounts[t.dataset.nAcc];
    } else if (t.dataset.n === "enabled") {
      n.enabled = t.checked;
      // аккаунты ещё не выбирали: включаем все, как в Hivo Space
      if (n.enabled && !S.accounts.some(function (a) { return n.accounts[a.id]; })) S.accounts.forEach(function (a) { n.accounts[a.id] = true; });
    }
    else if (t.dataset.n === "away") n.away = Number(t.value) || 0;
    else if (t.dataset.n === "from" || t.dataset.n === "to") { if (hm(t.value) !== null) n[t.dataset.n] = t.value; }
    else if (t.dataset.nText) { n.text = t.value.trim() || (always() ? DAY_TEXT : NIGHT_TEXT); }
    else if (t.dataset.nTexts) { if (t.value.trim()) n.texts[t.dataset.nTexts] = t.value.trim(); else delete n.texts[t.dataset.nTexts]; }
    else return;
    save(); H.renderSheet(); H.renderStrip();
  }
  function tplClick(e) {
    var t = e.target.closest("[data-tpl-edit],[data-tpl-rm],[data-tpl-do]");
    if (!t) return false;
    if (t.dataset.tplEdit) tplEdit = Number(t.dataset.tplEdit);
    else if (t.dataset.tplRm) {
      var x = tpl[Number(t.dataset.tplRm)];
      var rmAt = Number(t.dataset.tplRm);
      H.confirm("Удалить шаблон «" + (x.title || x.text.slice(0, 30)) + "»?", { ok: "Удалить", danger: true }).then(function (ok) {
        if (!ok || tpl[rmAt] !== x) return;
        tpl.splice(rmAt, 1); pushTpl(); tplEdit = -1;
        H.renderSheet();
      });
      return true;
    } else if (t.dataset.tplDo === "add") tplEdit = tpl.length;
    else if (t.dataset.tplDo === "cancel") tplEdit = -1;
    else if (t.dataset.tplDo === "save") {
      var item = { title: document.getElementById("tplTitle").value.trim().replace(/^\//, ""), text: document.getElementById("tplText").value.trim() };
      if (!item.text) { H.shake(document.getElementById("tplText")); H.alert("Напишите текст шаблона"); return true; }
      tpl[tplEdit] = item; pushTpl(); tplEdit = -1;
    }
    H.renderSheet();
    return true;
  }

  // ---------- регистрация в оболочке ----------
  H.ext.ai = {
    flush: function () { clearTimeout(saveT); try { localStorage.setItem(KEY, JSON.stringify(A)); } catch (e) {} },
    render: renderAi, click: aiClick, change: aiChange, input: aiInput,
    open: function () { testNote = null; keyDraft = null; mode = ""; tab = "settings"; },
    row: function () {
      return { icon: IC.ai, title: "Автоответы", sub: "обычные: " + (A.night.enabled ? nightWhen() : "выключены") + " · ИИ: " + (A.cfg.enabled ? "включён" : "выключен") };
    },
    tile: function () {
      var on = S.accounts.some(function (a) { return aiOn(a.id) || nightOn(a.id); });
      var warn = A.cfg.enabled && S.accounts.some(function (a) { return A.cfg.accounts[a.id] && A.paused[a.id]; });
      return { icon: IC.ai, label: "Автоответы", on: on || warn, warn: warn, badge: warn ? "!" : "" };
    },
    wantsPatrol: function (id, now) {
      if (!active(id, now)) return false;
      var l = H.live[id];
      return !l || !l.lastAi || now - l.lastAi > PATROL_AI;
    },
    patrol: function (id) { H.live[id].lastAi = Date.now(); },
    forget: function (id) { delete A.chats[id]; delete A.sent[id]; delete A.paused[id]; delete A.cfg.accounts[id]; delete A.night.accounts[id]; delete A.night.texts[id]; save(); },
  };
  H.ext.tpl = {
    render: renderTpl, click: tplClick,
    open: function () { tplEdit = -1; },
    list: function () { return tpl; },
    row: function () { return { icon: IC.tpl, title: "Шаблоны", sub: tpl.length ? tpl.length + " · через «/» в сообщении" : "через «/» в сообщении" }; },
  };
  // Сортировки чатов в Hivo Max нет: Max держит в странице только видимые чаты (как в Windows-версии).

  H.ext.help = help;

  // для проверок (tools/shoot.cjs)
  window.__hvAi = { detect: detect, parseLoose: parseLoose, toMessages: toMessages, prepare: prepare, nightKey: nightKey, state: function () { return A; }, tick: tick };
})();
