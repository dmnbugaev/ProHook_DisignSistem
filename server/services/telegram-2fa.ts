import {
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from "node:crypto";
import { telegramSilenced } from "../utils/telegram-silence";
import { OTP_TTL_MINUTES, otpSecret } from "./otp/config";

/**
 * Доставка одноразовых кодов входа/восстановления через бота
 * @prohook_app_bot. Бот принадлежит процессу ProHook_MiniApp (поллинг
 * getUpdates), поэтому отсюда уходят ТОЛЬКО sendMessage — вызовы
 * getUpdates/setWebhook/deleteWebhook из сайта запрещены: они дают
 * конфликт 409 и ломают миниапп. Прецедент «второй процесс шлёт через
 * тот же токен» — сервис Loyalty (отправка кодов списания бонусов).
 */

export interface AuthCodeSendResult {
  delivered: boolean;
  /** Фатальная ошибка (чат не открыт, бот заблокирован) — повтор не поможет. */
  fatal: boolean;
  /** true в e2e/тестах (TELEGRAM_SILENT=1): отправка заглушена. */
  silenced: boolean;
  description?: string;
}

/** Токен бота @prohook_app_bot — только server-side окружение. */
export function appBotToken(): string {
  return process.env.TELEGRAM_APP_BOT_TOKEN?.trim() ?? "";
}

/** Шесть случайных цифр. */
export function generateAuthCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/** Токен deep-link привязки: случайный, безопасный в URL. */
export function generateLinkToken(): string {
  return randomBytes(24).toString("base64url");
}

export const TELEGRAM_BOT_USERNAME = "prohook_app_bot";

/** Ссылка «Привязать Telegram»: бот получит /start link-<токен>. */
export function telegramLinkDeepLink(token: string): string {
  return `https://t.me/${TELEGRAM_BOT_USERNAME}?start=link-${token}`;
}

/**
 * Имя пользователя Telegram из апдейта бота: без собаки, только
 * допустимые символы, иначе null (в логи и хранилище попадает лишь
 * проверенная строка).
 */
export function sanitizeTelegramUsername(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim().replace(/^@/, "");
  return /^[A-Za-z0-9_]{4,32}$/.test(value) ? value : null;
}

/**
 * Фиксированный код для e2e: действует только при включённом рубильнике
 * TELEGRAM_SILENT (в проде он никогда не выставлен). Без silence
 * возвращается null — фиксированный код невозможен на живом сервере.
 */
export function fixedTestAuthCode(): string | null {
  if (!telegramSilenced()) return null;
  const code = process.env.AUTH_TEST_FIXED_CODE?.trim() ?? "";
  return /^\d{6}$/.test(code) ? code : null;
}

/**
 * В хранилище попадает только HMAC-SHA256 кода/токена с ключом OTP_SECRET:
 * утечка файла не даёт ни кодов, ни чужих чатов, а подбор по файлу
 * невозможен без серверного секрета.
 */
export function hashAuthSecret(secret: string): string {
  return createHmac("sha256", otpSecret()).update(secret, "utf8").digest("hex");
}

/** Сверка секрета с сохранённым хешем за постоянное время. */
export function verifyAuthSecret(secret: string, hash: string): boolean {
  const computed = Buffer.from(hashAuthSecret(secret), "hex");
  const stored = Buffer.from(hash, "hex");
  if (computed.length !== stored.length) return false;
  return timingSafeEqual(computed, stored);
}

export type AuthCodePurpose = "login" | "reset";

function minutesWord(minutes: number): string {
  const mod10 = minutes % 10;
  const mod100 = minutes % 100;
  if (mod10 === 1 && mod100 !== 11) return "минуту";
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "минуты";
  return "минут";
}

export function authCodeMessage(
  code: string,
  purpose: AuthCodePurpose,
): string {
  const intro =
    purpose === "reset"
      ? "Код сброса пароля на прохук.рф"
      : "Код входа на прохук.рф";
  return [
    `${intro}: ${code}.`,
    `Действителен ${OTP_TTL_MINUTES} ${minutesWord(OTP_TTL_MINUTES)}.`,
    "Никому его не сообщайте — сотрудники ПроХук код не спрашивают.",
  ].join("\n");
}

interface TelegramApiResponse {
  ok?: boolean;
  result?: { message_id?: number };
  error_code?: number;
  description?: string;
}

/** Фатальные ошибки: повторная отправка тому же чату бессмысленна. */
function isFatalDelivery(
  errorCode: number | undefined,
  description: string,
): boolean {
  return errorCode === 403 || /chat not found/i.test(description);
}

/**
 * Однократная отправка текста в чат (без лестницы ретраев: код нужен
 * немедленно, повтор отправки делает сам пользователь кнопкой «Отправить
 * ещё раз»).
 */
export async function sendTelegramAuthText(
  chatId: string,
  text: string,
  request: typeof fetch = fetch,
): Promise<AuthCodeSendResult> {
  const token = appBotToken();
  if (telegramSilenced())
    return { delivered: false, fatal: false, silenced: true };
  if (!token)
    return {
      delivered: false,
      fatal: false,
      silenced: false,
      description: "Telegram not configured",
    };
  try {
    const response = await request(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          link_preview_options: { is_disabled: true },
        }),
        signal: AbortSignal.timeout(10_000),
      },
    );
    const payload = (await response
      .json()
      .catch(() => ({}))) as TelegramApiResponse;
    if (
      response.ok &&
      payload.ok === true &&
      typeof payload.result?.message_id === "number"
    )
      return { delivered: true, fatal: false, silenced: false };
    const description = payload.description ?? `HTTP ${response.status}`;
    return {
      delivered: false,
      fatal: isFatalDelivery(payload.error_code, description),
      silenced: false,
      description,
    };
  } catch (error) {
    return {
      delivered: false,
      fatal: false,
      silenced: false,
      description: error instanceof Error ? error.message : "network error",
    };
  }
}
