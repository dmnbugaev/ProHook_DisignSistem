import {
  APP_HOST_PUNYCODE,
  AUTH_HOST_PUNYCODE,
  SITE_HOST_PUNYCODE,
} from "../../shared/seo/site";

/**
 * Разделение хостов: страницы идентификации живут на id.прохук.рф
 * (решение владельца 30.11.2026). На хостах веб-приложения /login,
 * /register и /reset-password уезжают на субдомен; с субдомена
 * «неаутентичные» страницы возвращаются на приложение. API и ассеты
 * не переносим: страницы id.* дергают свой origin, остальное — свой.
 *
 * Топология с миграции 29.11.2026: apex (прохук.рф) — статический
 * лендинг (nginx отдаёт статику, до приложения его трафик не доходит),
 * приложение живёт на web.прохук.рф. Хост apex в списке оставлен как
 * страховка на случай, если лендинг снова начнёт проксировать
 * приложение. Канонический host проверяется в punycode (браузеры шлют
 * его в Host); кириллические варианты приняты для страховки. Все
 * прочие хосты (127.0.0.1, localhost, e2e-серверы) не редиректим
 * никогда — иначе сломаются dev и тесты.
 */
const APP_HOSTS = new Set([
  APP_HOST_PUNYCODE,
  "web.прохук.рф",
  SITE_HOST_PUNYCODE,
  "прохук.рф",
  `www.${SITE_HOST_PUNYCODE}`,
]);
const ID_HOSTS = new Set([AUTH_HOST_PUNYCODE, "id.прохук.рф"]);
const AUTH_PATHS = new Set(["/login", "/register", "/reset-password"]);

export default defineEventHandler((event) => {
  const host =
    (getHeader(event, "host") ?? "").toLowerCase().split(":")[0]?.trim() ?? "";
  const isAppHost = APP_HOSTS.has(host);
  const isId = ID_HOSTS.has(host);
  if (!isAppHost && !isId) return;
  const raw = event.path;
  const queryAt = raw.indexOf("?");
  const pathname = queryAt === -1 ? raw : raw.slice(0, queryAt);
  const suffix = queryAt === -1 ? "" : raw.slice(queryAt);
  const normalized =
    pathname.length > 1 && pathname.endsWith("/")
      ? pathname.replace(/\/+$/, "")
      : pathname;
  if (isAppHost && AUTH_PATHS.has(normalized)) {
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
      `https://${APP_HOST_PUNYCODE}${pathname}${suffix}`,
      301,
    );
  }
});
