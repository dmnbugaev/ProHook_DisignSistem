import { requireStoredUser } from "../../utils/session";
import {
  getLoyaltyHistoryByPhone,
  isLoyaltyConfigured,
} from "../../services/loyalty";

const UNAVAILABLE = {
  status: "unavailable" as const,
  message: "Не удалось загрузить историю бонусов. Попробуйте позже.",
};

/**
 * Мини-история баллов личного кабинета: последние операции участника
 * из ledger «Лои». Доступ — только по своей сессии, телефон берётся
 * из хранилища пользователей, а не из параметров запроса.
 */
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
  const history = await getLoyaltyHistoryByPhone(user.phone);
  if (!history.ok) {
    throw createError({
      statusCode: 503,
      statusMessage: "Loyalty unavailable",
      data: UNAVAILABLE,
    });
  }
  if (!history.value) {
    // Участника в «Лое» нет — истории тоже нет; карта выдаётся в магазине.
    return { status: "unlinked" as const, items: [] };
  }
  return { status: "ok" as const, items: history.value };
});
