import { requireStoredUser } from "../../utils/session";
import {
  getLoyaltySummaryByPhone,
  isLoyaltyConfigured,
} from "../../services/loyalty";

const UNAVAILABLE = {
  status: "unavailable" as const,
  message: "Не удалось загрузить информацию о бонусах. Попробуйте позже.",
};

export default defineEventHandler(async (event) => {
  setResponseHeader(event, "Cache-Control", "no-store");
  const user = await requireStoredUser(event);
  if (!isLoyaltyConfigured()) {
    throw createError({
      statusCode: 503,
      statusMessage: "Loyalty unavailable",
      data: UNAVAILABLE,
    });
  }
  // «Лоя» резолвит участника по телефону сети; карта могла быть выдана в
  // магазине уже после регистрации сайта — привязка хранится там же.
  const summary = await getLoyaltySummaryByPhone(user.phone);
  if (!summary.ok) {
    // «not-configured» здесь невозможен (проверено выше).
    throw createError({
      statusCode: 503,
      statusMessage: "Loyalty unavailable",
      data: UNAVAILABLE,
    });
  }
  if (!summary.value) {
    // Участника в «Лое» нет; карта выдаётся в магазине, автоматически
    // не создаётся — «Лоя» остаётся источником истины.
    return {
      status: "unlinked" as const,
      message:
        "Бонусная карта пока не привязана. Получите карту ПроХук в магазине — после этого баланс появится здесь автоматически.",
    };
  }
  return {
    status: "ok" as const,
    balance: summary.value.balance,
    ...(summary.value.accountStatus
      ? { accountStatus: summary.value.accountStatus }
      : {}),
    ...(summary.value.memberStatus
      ? { memberStatus: summary.value.memberStatus }
      : {}),
    ...(summary.value.tierKey ? { tierKey: summary.value.tierKey } : {}),
    ...(summary.value.loyaltyLevel
      ? { loyaltyLevel: summary.value.loyaltyLevel }
      : {}),
    ...(typeof summary.value.cashbackPercent === "number"
      ? {
          cashbackPercent: summary.value.cashbackPercent,
          nextStepProgress: summary.value.nextStepProgress ?? null,
        }
      : {}),
    ...(summary.value.expiring ? { expiring: summary.value.expiring } : {}),
    ...(summary.value.program ? { program: summary.value.program } : {}),
  };
});
