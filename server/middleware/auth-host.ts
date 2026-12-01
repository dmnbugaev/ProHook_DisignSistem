import { AUTH_HOST_PUNYCODE, SITE_HOST_PUNYCODE } from "../../shared/seo/site";

/**
 * Разделение хостов: страницы идентификации живут на id.прохук.рф
 * (решение владельца 30.11.2026). На основном домене /login, /register
 * и /reset-password уезжают на субдомен; с субдомена «неаутентичные»
 * страницы возвращаются на основной домен. API и ассеты не переносим:
 * страницы id.* дергают свой origin, основной домен — свой /api/auth/me.
 * Канонический host проверяется в punycode (браузеры всегда шлют его
 * в Host); кириллические варианты приняты для страховки. Все прочие
 * хосты (127.0.0.1, localhost, e2e-сервер на 3100) не редиректим никогда —
 * иначе сломаются dev и тесты.
 */
const APEX_HOSTS = new Set([
  SITE_HOST_PUNYCODE,
  "прохук.рф",
  `www.${SITE_HOST_PUNYCODE}`,
]);
const ID_HOSTS = new Set([AUTH_HOST_PUNYCODE, "id.прохук.рф"]);
const AUTH_PATHS = new Set(["/login", "/register", "/reset-password"]);

export default defineEventHandler((event) => {
  const host =
    (getHeader(event, "host") ?? "").toLowerCase().split(":")[0]?.trim() ?? "";
  const isApex = APEX_HOSTS.has(host);
  const isId = ID_HOSTS.has(host);
  if (!isApex && !isId) return;
  const raw = event.path;
  const queryAt = raw.indexOf("?");
  const pathname = queryAt === -1 ? raw : raw.slice(0, queryAt);
  const suffix = queryAt === -1 ? "" : raw.slice(queryAt);
  const normalized =
    pathname.length > 1 && pathname.endsWith("/")
      ? pathname.replace(/\/+$/, "")
      : pathname;
  if (isApex && AUTH_PATHS.has(normalized)) {
    sendRedirect(
      event,
      `https://${AUTH_HOST_PUNYCODE}${normalized}${suffix}`,
      301,
    );
    return;
  }
  if (
    isId &&
    // Страницы идентификации отдаёт сам субдомен.
    !AUTH_PATHS.has(normalized) &&
    !pathname.startsWith("/api/") &&
    !pathname.startsWith("/_nuxt/")
  ) {
    sendRedirect(
      event,
      `https://${SITE_HOST_PUNYCODE}${pathname}${suffix}`,
      301,
    );
  }
});
