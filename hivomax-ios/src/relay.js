// Запросы к сервисам ИИ (Автоответы) идут через этот же Worker: из Safari напрямую к API ИИ мешают
// CORS-ограничения сервисов. Пропускаем только HTTPS-адреса и только безопасные заголовки; ключ API
// приходит с iPhone в заголовке запроса и дальше Worker нигде не сохраняется.
// Известные сервисы ИИ (те же, что в списке Автоответов). Без пароля на входе Worker пускает
// запросы только к ним, иначе любой мог бы ходить через него на произвольные сайты.
export const AI_HOSTS = new Set([
  "api.openai.com", "generativelanguage.googleapis.com", "api.anthropic.com", "openrouter.ai", "api.groq.com",
  "api.x.ai", "api.deepseek.com", "api.mistral.ai", "api.together.xyz", "api.perplexity.ai",
]);
const PASS = new Set(["authorization", "x-api-key", "anthropic-version", "x-goog-api-key", "content-type", "http-referer", "x-title"]);

/** Проверяет то, что прислала оболочка: { url, method, headers, body }. Возвращает запрос или ошибку.
 *  onlyKnown: пускать только к AI_HOSTS (сайт открыт без пароля). */
export function relayRequest(job, selfHost, onlyKnown) {
  if (!job || typeof job !== "object") return { error: "пустой запрос" };
  let u;
  try {
    u = new URL(String(job.url || ""));
  } catch (e) {
    return { error: "неверный адрес сервиса ИИ" };
  }
  if (u.protocol !== "https:") return { error: "адрес сервиса ИИ должен начинаться с https://" };
  if (u.username || u.password) return { error: "неверный адрес сервиса ИИ" };
  if (u.host === selfHost || /(^|\.)(max\.ru|oneme\.ru|okcdn\.ru|mycdn\.me)$/i.test(u.hostname)) return { error: "это не адрес сервиса ИИ" };
  if (onlyKnown && !AI_HOSTS.has(u.hostname.toLowerCase())) return { error: `без пароля на входе можно только известные сервисы ИИ, ${u.hostname} не из их числа` };
  const method = job.method === "GET" ? "GET" : "POST";
  const headers = new Headers();
  for (const [k, v] of Object.entries(job.headers || {})) {
    if (PASS.has(k.toLowerCase()) && typeof v === "string" && v.length < 4096) headers.set(k, v);
  }
  headers.set("user-agent", "HivoMax");
  const init = { method, headers, redirect: "manual" };
  if (method === "POST") {
    init.body = typeof job.body === "string" ? job.body : JSON.stringify(job.body || {});
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
  }
  return { url: u.toString(), init };
}
