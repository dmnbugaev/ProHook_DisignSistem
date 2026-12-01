import { toSessionUser } from "../../../../shared/utils/account";
import { requireStoredUser } from "../../../utils/session";
import { guardJsonRequest } from "../../../utils/request-guard";
import { updateUser } from "../../../services/user-store";

/**
 * Переключатель «Требовать код при входе» (кабинет). Только для аккаунтов
 * с паролем: у passwordless вход всегда по коду — отключать нечего.
 */
export default defineEventHandler(async (event) => {
  const body = (await guardJsonRequest(event, 1024)) as { enabled?: unknown };
  const user = await requireStoredUser(event);
  if (user.passwordHash == null)
    throw createError({
      statusCode: 422,
      statusMessage: "Toggle unavailable",
      data: {
        message:
          "Этот аккаунт входит только по коду из Telegram — переключателя нет.",
      },
    });
  if (!user.telegramChatId)
    throw createError({
      statusCode: 409,
      statusMessage: "Not linked",
      data: { message: "Сначала привяжите Telegram в личном кабинете." },
    });
  const updated = await updateUser(user.id, {
    telegram2faEnabled: body.enabled === true,
  });
  return { status: "ok" as const, user: toSessionUser(updated ?? user) };
});
