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

/** Условия программы «Лоя» из tenants.settings.programTerms. */
export interface ProgramTerms {
  name: string;
  /** Курс начисления: столько рублей покупки = 1 балл. */
  earnRateRoublesToPoint: number;
  /** Курс списания: столько баллов = 1 ₽ скидки. */
  spendRatePointsToRouble: number;
  /** Максимальная доля покупки, оплачиваемая баллами, в процентах. */
  maxPaidRatePercents: number;
  /** Начисляются ли баллы на часть покупки, оплаченную баллами. */
  earnWhileRedeeming: boolean;
}

/** Ближайшее сгорание баллов (первый месяц с ненулевым остатком). */
export interface ExpiringPoints {
  points: number;
  /** ISO-дата сгорания. */
  expiresAt: string;
}

export interface LoyaltySummary {
  /** Целое число бонусов (1 бонус = 1 ₽ скидки на кассе). */
  balance: number;
  /** Статус счёта в «Лое» (active/…) — на случай блокировки кассой. */
  accountStatus?: string;
  /** Статус участника (active/blocked). */
  memberStatus?: string;
  /** Ключ тира («friend»/«insider»/«boss») — для лестницы статусов. */
  tierKey?: string;
  /** Название тира («Друг»/«Свой»/«Босс») — показывается в ЛК. */
  loyaltyLevel?: string;
  /** Личный кешбэк текущего месяца, целые проценты. */
  cashbackPercent?: number;
  /**
   * Прогресс до следующей ступени +1% (0..1); null — кешбэк уже на
   * максимуме, расти некуда.
   */
  nextStepProgress?: number | null;
  /** Ближайшее сгорание баллов, если есть активные лоты с дедлайном. */
  expiring?: ExpiringPoints;
  /** Условия программы для блока «Программа». */
  program?: ProgramTerms;
}

/** Одна операция по баллам из ledger «Лои» (для мини-истории в ЛК). */
export interface LoyaltyHistoryItem {
  id: string;
  /** accrual | redemption | refund | adjustment | expire | import_opening. */
  entryType: string;
  /** Знаковая дельта баллов. */
  points: number;
  balanceAfter: number;
  createdAt: string;
  reason: string | null;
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
  status?: string;
  memberStatus?: string;
  progress?: {
    tier?: { key?: string; name?: string } | null;
    cashback?: { percent?: number; nextStepProgress?: number | null } | null;
    expiry?: Array<{
      earnedPeriod?: string;
      points?: number;
      expiresAt?: string;
    }>;
  };
  program?: ProgramTerms | null;
}

interface LoyaHistoryResponse {
  items?: Array<{
    id?: string;
    entryType?: string;
    points?: number;
    balanceAfter?: number;
    createdAt?: string;
    reason?: string | null;
  }>;
}

/** Технический лог без токенов и телефонов. */
function logFailure(context: string, error: unknown) {
  console.error(
    `Loya ${context} failed:`,
    error instanceof Error ? error.message : "unknown error",
  );
}

/** Ближайший месяц сгорания: первый в отсортированном «Лоей» списке. */
function nearestExpiry(
  expiry: NonNullable<LoyaBalanceResponse["progress"]>["expiry"],
): ExpiringPoints | undefined {
  const first = (expiry ?? [])[0];
  const points = Number(first?.points ?? 0);
  if (!first?.expiresAt || points <= 0) return undefined;
  return { points, expiresAt: first.expiresAt };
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
    if (typeof body.status === "string" && body.status)
      summary.accountStatus = body.status;
    if (typeof body.memberStatus === "string" && body.memberStatus)
      summary.memberStatus = body.memberStatus;
    const tier = body.progress?.tier;
    if (typeof tier?.key === "string" && tier.key) summary.tierKey = tier.key;
    if (typeof tier?.name === "string" && tier.name)
      summary.loyaltyLevel = tier.name;
    const cashback = body.progress?.cashback;
    if (cashback && typeof cashback.percent === "number") {
      summary.cashbackPercent = cashback.percent;
      summary.nextStepProgress =
        typeof cashback.nextStepProgress === "number"
          ? cashback.nextStepProgress
          : null;
    }
    const expiring = nearestExpiry(body.progress?.expiry);
    if (expiring) summary.expiring = expiring;
    if (body.program && typeof body.program === "object")
      summary.program = body.program;
    return { ok: true, value: summary };
  } catch (error) {
    logFailure("balance fetch", error);
    return { ok: false, reason: "unavailable" };
  }
}

/**
 * Последние операции по баллам участника (мини-история в ЛК).
 * Та же модель доступа, что и у баланса: 404 → null, сбой → unavailable.
 */
export async function getLoyaltyHistoryByPhone(
  phone: string,
  limit = 5,
  fetchImpl: FetchLike = fetch,
): Promise<LoyaltyResult<LoyaltyHistoryItem[] | null>> {
  const token = apiToken();
  if (!token) return { ok: false, reason: "not-configured" };
  const base = apiUrl()!;
  try {
    const response = await fetchImpl(
      `${base}/v1/integrations/website/history?tenantSlug=${TENANT_SLUG}&phone=${encodeURIComponent(phone)}&limit=${limit}`,
      {
        headers: { "X-Service-Token": token },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    if (response.status === 404) return { ok: true, value: null };
    if (!response.ok) throw new Error(`HTTP ${response.status} from history`);
    const body = (await response.json()) as LoyaHistoryResponse;
    const items: LoyaltyHistoryItem[] = (body.items ?? [])
      .filter((entry) => typeof entry.id === "string")
      .map((entry) => ({
        id: entry.id as string,
        entryType: String(entry.entryType ?? "adjustment"),
        points: Number(entry.points ?? 0),
        balanceAfter: Number(entry.balanceAfter ?? 0),
        createdAt: String(entry.createdAt ?? ""),
        reason: typeof entry.reason === "string" ? entry.reason : null,
      }));
    return { ok: true, value: items };
  } catch (error) {
    logFailure("history fetch", error);
    return { ok: false, reason: "unavailable" };
  }
}
