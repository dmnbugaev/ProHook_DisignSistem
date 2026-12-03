import { defineConfig, devices } from "@playwright/test";
import { resolve } from "node:path";

// Свой порт для e2e-сервера: 3000 на машине владельца обычно занят
// параллельным проектом Bunker — тесты обязаны поднимать СВОЙ сервер
// (реальное окружение с чужими/промышленными ключами исключено).
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? "http://127.0.0.1:3100";

// Cookie-согласие «только необходимые» предустановлено всем контекстам:
// баннер согласия закрывает нижнюю часть экрана на каждой странице и
// перехватывал клики по контенту в спецификациях своих страниц. Поведение
// самого баннера покрыто tests/consent.spec.ts (там cookie очищается),
// тесты Метрики подменяют значение на согласие.
const consentAnswered = {
  cookies: [
    {
      name: "prohook-consent",
      value: '{"v":1,"analytics":false,"ts":1}',
      domain: new URL(baseURL).hostname,
      path: "/",
      expires: 2000000000,
      httpOnly: false,
      secure: false,
      sameSite: "Lax" as const,
    },
  ],
};

export default defineConfig({
  testDir: "./tests",
  testMatch: "**/*.spec.ts",
  fullyParallel: true,
  // Dev-сервер под полной параллельной нагрузкой изредка роняет запросы
  // (WebKit репортит это как access control) — один повтор снимает флак,
  // не пряча детерминированные падения.
  retries: process.env.CI ? 2 : 1,
  reporter: "list",
  use: {
    baseURL,
    trace: "retain-on-failure",
    storageState: consentAnswered,
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
  webServer: {
    command: process.env.PLAYWRIGHT_BASE_URL
      ? `npm run preview -- --port ${new URL(baseURL).port || "3000"}`
      : `npm run dev -- --port ${new URL(baseURL).port || "3000"}`,
    url: baseURL,
    env: {
      MOYSKLAD_SNAPSHOT_PATH: resolve("tests/fixtures/catalog.json"),
      // Проброс режима Метрики: с NUXT_PUBLIC_METRIKA_ENABLED=1
      // dev-сервер грузит счётчик и выполняется tests/metrika.spec.ts
      // (сеть до mc.yandex.ru блокируется внутри спеки — реальный
      // счётчик не загрязняется). По умолчанию счётчик отключён.
      ...(process.env.NUXT_PUBLIC_METRIKA_ENABLED
        ? {
            NUXT_PUBLIC_METRIKA_ENABLED:
              process.env.NUXT_PUBLIC_METRIKA_ENABLED,
          }
        : {}),
      // Снегопад в e2e по умолчанию выключен: базовые спецификации остаются
      // детерминированными в любую дату запуска. Сам эффект прогоняется
      // отдельно:
      //   NUXT_PUBLIC_SNOWFALL_MODE=on npx playwright test tests/snowfall.spec.ts
      ...(process.env.NUXT_PUBLIC_SNOWFALL_MODE
        ? {
            NUXT_PUBLIC_SNOWFALL_MODE: process.env.NUXT_PUBLIC_SNOWFALL_MODE,
          }
        : { NUXT_PUBLIC_SNOWFALL_MODE: "off" }),
      // Изолированные аккаунты тестов; Secure-cookie отключается для
      // локальной проверки production-сборки по http. Пороги rate-limit
      // подняты: все спецификации идут с одного 127.0.0.1.
      ACCOUNT_DATA_DIR: resolve("test-results/account-data"),
      RESERVATION_DATA_DIR: resolve("test-results/reservation-data"),
      // Промо-блок: демо-карточки в изолированном хранилище; ключей бота
      // нет — поллинг и Telegram-отправки в e2e исключены.
      PROMO_DATA_DIR: resolve("test-results/promo-data"),
      PROMO_SEED_DEMO: "1",
      SESSION_COOKIE_INSECURE: "1",
      AUTH_RATE_LIMIT_REGISTER: "1000",
      AUTH_RATE_LIMIT_LOGIN: "1000",
      AUTH_RATE_LIMIT_RESET: "1000",
      RESERVATION_RATE_LIMIT_MAX: "1000",
      // Уведомления о заявках в e2e не уходят (мандат владельца 20.10.2026).
      // npm run dev сам загружает реальный .env с токенами ботов, поэтому:
      // (а) TELEGRAM_SILENT=1 — жёсткий рубильник диспетчеров (см.
      //     server/utils/telegram-silence.ts);
      // (б) все Telegram-переменные затираются пустыми значениями — dotenv
      //     не перезаписывает уже выставленные переменные.
      TELEGRAM_SILENT: "1",
      TELEGRAM_BOT_TOKEN: "",
      NUXT_TELEGRAM_BOT_TOKEN: "",
      NUXT_TELEGRAM_CHAT_ID: "",
      TELEGRAM_RESERVATION_CHAT_IDS: "",
      TELEGRAM_PROMO_BOT_TOKEN: "",
      TELEGRAM_PROMO_CHAT_IDS: "",
      TELEGRAM_PROMO_POLLING: "0",
      // 2FA/привязка Telegram: токен бота затёрт (отправки кодов уходят в
      // silence-заглушку), сервисный секрет — известное тестовое значение
      // (спеки играют роль бота на /api/internal/telegram/link), коды входа
      // фиксированные — работают только под TELEGRAM_SILENT=1. Cookie-
      // домен не задаём (127.0.0.1 host-only). AUTH_TEST_LEGACY_REGISTER
      // разрешает регистрацию с паролем — так спеки легаси-входа и резерва
      // остаются воспроизводимыми (в проде переменной нет).
      TELEGRAM_APP_BOT_TOKEN: "",
      TELEGRAM_LINK_SECRET: "e2e-telegram-link-secret",
      SESSION_COOKIE_DOMAIN: "",
      NUXT_PUBLIC_COOKIE_DOMAIN: "",
      AUTH_TEST_FIXED_CODE: "123456",
      AUTH_TEST_LEGACY_REGISTER: "1",
      // SMS-канал OTP (МТС Exolve): ключ затёрт — живых отправок нет,
      // доставка уходит в silence-заглушку (TELEGRAM_SILENT=1 глушит и
      // SMS), коды фиксированные. Канал явно включён: локальный .env
      // владельца может содержать MTS_EXOLVE_ENABLED=false, а dotenv его
      // не перезапишет. Пороги SMS-лимитов подняты: аккаунтные хранилища
      // e2e персистят между прогонами, а спеки шлют несколько кодов подряд.
      MTS_EXOLVE_API_KEY: "",
      MTS_EXOLVE_ENABLED: "true",
      OTP_MAX_SENDS_PER_HOUR: "1000",
      OTP_SMS_DAILY_LIMIT: "1000",
      // Капча и Telegram-уведомления в e2e отключены (нет ключей);
      // их логика покрыта unit-тестами (tests/reservation.test.mjs).
    },
    // Всегда поднимаем собственный сервер: переиспользование чужого dev
    // (с реальными ключами из .env — отправка заявок!) или соседнего проекта
    // на 3000 молча направляло бы тесты не туда. Занятый порт — громкий отказ.
    reuseExistingServer: false,
    timeout: 120000,
  },
});
