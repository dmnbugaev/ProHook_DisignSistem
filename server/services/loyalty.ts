/**
 * LoyaltyService — единственное место интеграции с бонусной системой
 * «Лоя» (https://loyalty.прохук.рф), заменила Тейку в декабре 2026.
 * Вызывается только из server API.
 *
 * Авторизация: серверный сервис-токен сети в заголовке X-Service-Token
 * (совпадает с WEBSITE_API_TOKEN_PROHOOK на стороне «Лои»). Телефон
 * покупателя уходит только по серверному каналу — сайт уже
 * аутентифицировал пользователя своей сессией.
 *
 * Токен никогда не попадает в ответы, логи и клиентский код. Ошибки
 * схлопываются до типизированных результатов без деталей наружу.
 */

const REQUEST_TIMEOUT_MS = 8000;
const TENANT_SLUG = "prohook";

export type LoyaltyResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: "not-configured" | "unavailable" };

export interface LoyaltySummary {
  /** Целое число бонусов (1 бонус = 1 ₽ скидки на кассе). */
  balance: number;
  /** Название тира («Друг»/«Свой»/«Босс») — показывается в ЛК. */
  loyaltyLevel?: string;
}

function apiUrl(): string | undefined {
  const base = (
    process.env.LOYALTY_API_URL || "https://loyalty.прохук.рф"
  ).trim();
  return base ? base.replace(/\/+$/, "") : undefined;
}

function apiToken(): string | undefined {
  const token = (process.env.LOYALTY_API_TOKEN || "").trim();
  return token || undefined;
}

/** Проверка настройки без раскрытия токена. */
export function isLoyaltyConfigured(): boolean {
  return apiToken() != null;
}

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

interface LoyaBalanceResponse {
  balancePoints?: number;
  progress?: { tier?: { name?: string } | null };
}

/** Технический лог без токенов и телефонов. */
function logFailure(context: string, error: unknown) {
  console.error(
    `Loya ${context} failed:`,
    error instanceof Error ? error.message : "unknown error",
  );
}

/**
 * Баланс участника по нормализованному телефону 7XXXXXXXXXX.
 * Участника нет в «Лое» → ok:true, value:null (карта выдаётся в магазине);
 * сетевые проблемы → unavailable (баланс без «Лои» не показываем).
 */
export async function getLoyaltySummaryByPhone(
  phone: string,
  fetchImpl: FetchLike = fetch,
): Promise<LoyaltyResult<LoyaltySummary | null>> {
  const token = apiToken();
  if (!token) return { ok: false, reason: "not-configured" };
  const base = apiUrl()!;
  try {
    const response = await fetchImpl(
      `${base}/v1/integrations/website/balance?tenantSlug=${TENANT_SLUG}&phone=${encodeURIComponent(phone)}`,
      {
        headers: { "X-Service-Token": token },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    if (response.status === 404) return { ok: true, value: null };
    if (!response.ok) throw new Error(`HTTP ${response.status} from balance`);
    const body = (await response.json()) as LoyaBalanceResponse;
    const summary: LoyaltySummary = {
      balance: Number.parseInt(String(body.balancePoints ?? "0"), 10) || 0,
    };
    const tierName = body.progress?.tier?.name;
    if (typeof tierName === "string" && tierName)
      summary.loyaltyLevel = tierName;
    return { ok: true, value: summary };
  } catch (error) {
    logFailure("balance fetch", error);
    return { ok: false, reason: "unavailable" };
  }
}
