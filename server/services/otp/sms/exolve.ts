import { mtsExolveApiKey, mtsExolveSenderName } from "../config";

/**
 * Клиент SMS API МТС Exolve (https://docs.exolve.ru, SMS API).
 *
 *   POST https://api.exolve.ru/messaging/v1/SendSMS
 *   POST https://api.exolve.ru/finance/v1/GetBalance
 *   Authorization: Bearer <API-ключ приложения>
 *   body SendSMS: { number (отправитель/альфа-имя), destination, text }
 *   ответ SendSMS: { message_id }
 *
 * Organization ID для вызовов не нужен — аккаунт зашит в API-ключе.
 *
 * Отправка НЕ ретраится автоматически: после сетевого таймаута ответ
 * провайдера неоднозначен (SMS могла уйти), повтор означал бы двойную
 * оплату. Повтор всегда инициирует пользователь кнопкой resend.
 */

const API_BASE = "https://api.exolve.ru";
const SEND_TIMEOUT_MS = 10_000;
const BALANCE_TIMEOUT_MS = 5_000;
/** Баланс провайдер обновляет раз в минуту — чаще спрашивать незачем. */
const BALANCE_CACHE_MS = 5 * 60 * 1000;

export type ExolveErrorKind =
  | "not-configured"
  | "auth"
  | "invalid-sender"
  | "invalid-destination"
  | "account"
  | "not-permitted"
  | "segments"
  | "bad-request"
  | "http"
  | "network";

export type ExolveSendResult =
  | { ok: true; messageId: string }
  | { ok: false; kind: ExolveErrorKind; description: string };

interface ExolveErrorBody {
  error?: string;
  message?: string;
}

/** Готовность клиента: ключ и альфа-имя заданы в окружении. */
export function exolveConfigured(): boolean {
  return mtsExolveApiKey() !== "" && mtsExolveSenderName() !== "";
}

async function readError(
  response: Response,
): Promise<{ message: string; status: number }> {
  const body = (await response.json().catch(() => ({}))) as ExolveErrorBody;
  return {
    message: body.error ?? body.message ?? `HTTP ${response.status}`,
    status: response.status,
  };
}

/** Маппинг ошибок SendSMS из таблицы документации Exolve. */
function classifySendError(status: number, message: string): ExolveErrorKind {
  if (status === 401) return "auth";
  if (/number does not belong|fail to get number info/i.test(message))
    return "invalid-sender";
  if (/destination is not permitted/i.test(message)) return "not-permitted";
  if (/incorrect customer status/i.test(message)) return "account";
  if (/limit of segments/i.test(message)) return "segments";
  if (/invalid value/i.test(message) && /destination/i.test(message))
    return "invalid-destination";
  if (status === 400) return "bad-request";
  return "http";
}

/**
 * Одна SMS. destination — нормализованный номер 7XXXXXXXXXX,
 * text — заранее собранный текст (короткий, умещается в сегменты).
 */
export async function sendSms(
  destination: string,
  text: string,
  request: typeof fetch = fetch,
): Promise<ExolveSendResult> {
  if (!exolveConfigured())
    return {
      ok: false,
      kind: "not-configured",
      description: "MTS Exolve API key or sender name is not configured",
    };
  try {
    const response = await request(`${API_BASE}/messaging/v1/SendSMS`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${mtsExolveApiKey()}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        number: mtsExolveSenderName(),
        destination,
        text,
      }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (!response.ok) {
      const { message, status } = await readError(response);
      return {
        ok: false,
        kind: classifySendError(status, message),
        description: message,
      };
    }
    const payload = (await response.json().catch(() => ({}))) as {
      message_id?: string;
    };
    if (typeof payload.message_id !== "string" || !payload.message_id)
      return {
        ok: false,
        kind: "http",
        description: "SendSMS response without message_id",
      };
    return { ok: true, messageId: payload.message_id };
  } catch (error) {
    return {
      ok: false,
      kind: "network",
      description: error instanceof Error ? error.message : "network error",
    };
  }
}

interface BalanceCache {
  fetchedAt: number;
  balance: number | null;
}
let balanceCache: BalanceCache | undefined;

/**
 * Баланс аккаунта (руб.), null — неизвестно/ошибка. Кэш на 5 минут:
 * GetBalance нужен только как предохранитель бюджета перед отправкой.
 */
export async function fetchBalance(
  request: typeof fetch = fetch,
): Promise<number | null> {
  if (!exolveConfigured()) return null;
  const now = Date.now();
  if (balanceCache && now - balanceCache.fetchedAt < BALANCE_CACHE_MS)
    return balanceCache.balance;
  try {
    const response = await request(`${API_BASE}/finance/v1/GetBalance`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${mtsExolveApiKey()}`,
        "content-type": "application/json",
      },
      body: "{}",
      signal: AbortSignal.timeout(BALANCE_TIMEOUT_MS),
    });
    const payload = (await response.json().catch(() => ({}))) as {
      balance?: number;
      credit_limit?: number;
    };
    const balance =
      typeof payload.balance === "number" ? payload.balance : null;
    const total =
      balance !== null && typeof payload.credit_limit === "number"
        ? balance + payload.credit_limit
        : balance;
    balanceCache = { fetchedAt: now, balance: total };
    return total;
  } catch {
    // Ошибка проверки баланса не должна блокировать отправку — только
    // честный ответ провайдера решает, ушла ли SMS.
    balanceCache = { fetchedAt: now, balance: null };
    return null;
  }
}

/** Сброс кэша баланса (для тестов). */
export function resetBalanceCache(): void {
  balanceCache = undefined;
}
