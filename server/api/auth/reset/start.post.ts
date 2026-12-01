import { normalizePhone } from "../../../../shared/utils/account";
import { allowResetStart } from "../../../utils/auth-rate-limit";
import { guardJsonRequest } from "../../../utils/request-guard";
import { issueAuthCode } from "../../../utils/auth-code";
import { findUserByPhone } from "../../../services/user-store";

/**
 * «Забыл пароль», шаг 1: код восстановления уходит ТОЛЬКО в привязанный
 * Telegram (решение владельца 30.11.2026 — привязывать Telegram из
 * восстановления нельзя: чат не доказывает владение номером). После
 * подтверждения кода 2FA включается автоматически.
 */
export default defineEventHandler(async (event) => {
  const body = (await guardJsonRequest(event, 4096)) as { phone?: unknown };
  const phone = normalizePhone(
    typeof body.phone === "string" ? body.phone : "",
  );
  if (!phone)
    throw createError({
      statusCode: 422,
      statusMessage: "Invalid fields",
      data: {
        errors: { phone: "Укажите телефон в формате +7 (999) 123-45-67." },
      },
    });
  if (!allowResetStart(getRequestIP(event) ?? "unknown", phone)) {
    setResponseHeader(event, "Retry-After", 900);
    throw createError({ statusCode: 429, statusMessage: "Too many requests" });
  }
  const user = await findUserByPhone(phone);
  if (!user || !user.telegramChatId)
    // Один ответ и для неизвестного номера, и для без Telegram.
    throw createError({
      statusCode: 422,
      statusMessage: "Recovery unavailable",
      data: {
        message:
          "Восстановить пароль по коду нельзя: к этому номеру не привязан Telegram. Обратитесь в магазин ПроХук — сотрудники восстановят доступ по документу.",
      },
    });
  if (user.passwordHash == null)
    throw createError({
      statusCode: 422,
      statusMessage: "Recovery unavailable",
      data: {
        message:
          "У этого аккаунта пароль не установлен. Войдите кодом из Telegram на странице входа.",
      },
    });
  const issued = await issueAuthCode(
    "reset-code",
    user.id,
    user.telegramChatId,
    "reset",
  );
  return {
    challengeId: issued.challengeId,
    delivered: issued.delivered,
    fatal: issued.fatal,
  };
});
