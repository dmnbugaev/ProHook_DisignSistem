/**
 * Каналы доставки одноразовых кодов (вход/восстановление пароля).
 * Telegram — способ по умолчанию, SMS — альтернатива при подтверждённом
 * номере телефона.
 */
export type OtpChannel = "telegram" | "sms";

/**
 * Состояние двухфакторной аутентификации через Telegram (@prohook_app_bot).
 * Коды входа и восстановления пароля уходят в привязанный чат; чат привязывает
 * только сам пользователь в кабинете (или при регистрации).
 */
export interface SessionTelegram {
  /** Чат привязан: доступен вход по коду и восстановление пароля. */
  linked: boolean;
  /** Требовать код при входе по паролю (у passwordless-аккаунтов всегда true). */
  enabled: boolean;
  /** @username чата без собаки или null, если Telegram не передал имя. */
  username: string | null;
}

/**
 * Публичная (клиентская) форма пользователя сессии.
 * Пароль, хеш и внутренние поля хранилища сюда не попадают.
 */
export interface SessionUser {
  id: string;
  /** Нормализованный телефон: 7XXXXXXXXXX. */
  phone: string;
  lastName: string;
  firstName: string;
  middleName: string;
  /** ISO-дата: YYYY-MM-DD. */
  dateOfBirth: string;
  /** true, если 18 лет уже исполнилось (точное сравнение дат). */
  isAdult: boolean;
  /**
   * Единый признак для UI: можно ли показывать изображения товаров.
   * Совпадает с серверной проверкой в /api/products/:id/images/:index.
   */
  canViewProductImages: boolean;
  /** Связь с картой клиента Тейка установлена. */
  teycaLinked: boolean;
  /** Пароль установлен (false = вход только по коду из Telegram). */
  hasPassword: boolean;
  telegram2fa: SessionTelegram;
  createdAt: string;
}

/** Ответ GET /api/auth/me. */
export interface MeResponse {
  user: SessionUser | null;
  /**
   * true для аккаунтов из allowlist STAFF_INBOX_PHONES: в личном кабинете
   * появляется инбокс заявок (резервы + партнёрство) — резервный канал,
   * пока Telegram-уведомления недоступны с хостинга.
   */
  staffInbox?: boolean;
}

export type LoyaltyAvailability =
  "ok" | "unlinked" | "unavailable" | "unauthorized";

/** Условия программы «Лоя» (из tenants.settings.programTerms сети). */
export interface LoyaltyProgram {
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

/** Ответ GET /api/account/loyalty. */
export interface LoyaltyResponse {
  status: LoyaltyAvailability;
  /** Целое число бонусов (1 бонус = 1 ₽ скидки на кассе). */
  balance?: number;
  /** Статус счёта в «Лое» (active/…). */
  accountStatus?: string;
  /** Статус участника в «Лое» («blocked» — карта заблокирована). */
  memberStatus?: string;
  /** Ключ тира («friend»/«insider»/«boss») — для лестницы статусов. */
  tierKey?: string;
  /** Название тира из «Лои» («Друг»/«Свой»/«Босс»). */
  loyaltyLevel?: string;
  /** Личный кешбэк текущего месяца, целые проценты. */
  cashbackPercent?: number;
  /** Прогресс до следующей ступени +1% (0..1); null — уже максимум. */
  nextStepProgress?: number | null;
  /** Ближайшее сгорание баллов, если есть. */
  expiring?: { points: number; expiresAt: string };
  /** Условия программы для блока «Программа». */
  program?: LoyaltyProgram;
  message?: string;
}

/** Одна операция по баллам (из GET /api/account/loyalty-history). */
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

/** Ответ GET /api/account/loyalty-history. */
export interface LoyaltyHistoryResponse {
  status: LoyaltyAvailability;
  items?: LoyaltyHistoryItem[];
  message?: string;
}
