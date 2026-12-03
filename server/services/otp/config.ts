/**
 * Единая конфигурация одноразовых кодов (OTP): сроки, лимиты и секреты
 * каналов доставки. Все значения читаются из окружения один раз при
 * загрузке модуля — Nitro поднимает env до старта сервера, а Playwright
 * выставляет свои пороги в env порождаемого процесса.
 *
 * Коды всегда шестизначные (UI, e2e и тексты сообщений завязаны на формат),
 * поэтому параметра длины нет: это ограничение зафиксировано сознательно.
 */

function envInt(name: string, fallback: number, min: number, max: number) {
  const raw = Number.parseInt(process.env[name] ?? "", 10);
  if (!Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, raw));
}

function envFlag(name: string, fallback: boolean) {
  const raw = process.env[name]?.trim().toLowerCase();
  if (raw === undefined || raw === "") return fallback;
  return raw === "1" || raw === "true" || raw === "yes";
}

/** Срок действия кода входа/восстановления. */
export const OTP_TTL_MS = envInt("OTP_TTL_SECONDS", 300, 60, 900) * 1000;
/** Пауза между отправками кода (в том числе при смене канала). */
export const OTP_RESEND_COOLDOWN_MS =
  envInt("OTP_RESEND_COOLDOWN_SECONDS", 60, 30, 600) * 1000;
/** Неудачных вводов кода на один челлендж. */
export const OTP_MAX_ATTEMPTS = envInt("OTP_MAX_ATTEMPTS", 5, 1, 10);
/** Повторных отправок на одну сессию подтверждения (сквозные, по всем каналам). */
export const OTP_MAX_RESENDS = envInt("OTP_MAX_RESENDS", 3, 1, 10);
/** SMS на один номер за час (анти-флуд и анти-пампинг). */
export const OTP_SMS_MAX_PER_HOUR = envInt("OTP_MAX_SENDS_PER_HOUR", 5, 1, 100);
/** Глобальный суточный лимит SMS со всего сайта (защита бюджета). */
export const OTP_SMS_DAILY_LIMIT = envInt(
  "OTP_SMS_DAILY_LIMIT",
  200,
  1,
  1_000_000,
);

/** Минута TTL для текста сообщения («Действителен N минут»). */
export const OTP_TTL_MINUTES = Math.round(OTP_TTL_MS / 60_000);

let warnedAboutSecret = false;

/**
 * Ключ HMAC для хранения кодов и deep-link-токенов. Приоритет: явный
 * OTP_SECRET → TELEGRAM_LINK_SECRET (зависимость окружения уже есть) →
 * фиксированный дев-ключ с предупреждением. Ротация ключа инвалидирует
 * только живые челленджи (TTL — минуты), не сессии.
 */
export function otpSecret(): string {
  const explicit = process.env.OTP_SECRET?.trim();
  if (explicit) return explicit;
  const link = process.env.TELEGRAM_LINK_SECRET?.trim();
  if (link) return `otp:${link}`;
  if (!warnedAboutSecret) {
    warnedAboutSecret = true;
    console.warn(
      "otp: OTP_SECRET не задан — используется дев-ключ. Для production задайте OTP_SECRET (openssl rand -hex 32).",
    );
  }
  return "prohook-otp-hmac-dev";
}

/** SMS-канал включён (MTS_EXOLVE_ENABLED, по умолчанию true — выключание явное). */
export function smsChannelEnabled(): boolean {
  return envFlag("MTS_EXOLVE_ENABLED", true);
}

/** API-ключ приложения МТС Exolve — только server-side. */
export function mtsExolveApiKey(): string {
  return process.env.MTS_EXOLVE_API_KEY?.trim() ?? "";
}

/** Имя отправителя (альфа-имя), зарегистрированное в кабинете Exolve. */
export function mtsExolveSenderName(): string {
  return process.env.MTS_EXOLVE_SENDER_NAME?.trim() ?? "";
}

/**
 * Порог остатка баланса (руб.), ниже которого SMS не отправляются.
 * 0 — проверка баланса выключена. Баланс кэшируется на стороне провайдера
 * минуту, сайт опрашивает его не чаще раза в 5 минут.
 */
export const MTS_EXOLVE_MIN_BALANCE = Math.max(
  0,
  Number.parseFloat(process.env.MTS_EXOLVE_MIN_BALANCE ?? "0") || 0,
);
