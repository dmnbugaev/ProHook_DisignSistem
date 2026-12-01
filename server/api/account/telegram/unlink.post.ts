import { requireStoredUser } from "../../../utils/session";
import { guardJsonRequest } from "../../../utils/request-guard";
import { updateUser, verifyPassword } from "../../../services/user-store";
import { toSessionUser } from "../../../../shared/utils/account";

/**
 * Отвязка Telegram. Требует пароль (привязка меняет канал кодов входа и
 * восстановления — её подтверждает знание пароля). Passwordless-аккаунтам
 * отвязка запрещена: без пароля и чата войти будет некуда.
 */
export default defineEventHandler(async (event) => {
  const body = (await guardJsonRequest(event, 4096)) as { password?: unknown };
  const user = await requireStoredUser(event);
  if (!user.telegramChatId)
    throw createError({
      statusCode: 409,
      statusMessage: "Not linked",
      data: { message: "Telegram не привязан." },
    });
  if (user.passwordHash == null)
    throw createError({
      statusCode: 422,
      statusMessage: "Unlink unavailable",
      data: {
        message:
          "У аккаунта нет пароля, отвязка Telegram лишит возможности входа. Обратитесь в магазин.",
      },
    });
  const password = typeof body.password === "string" ? body.password : "";
  if (!(await verifyPassword(user.passwordHash, password)))
    throw createError({
      statusCode: 401,
      statusMessage: "Invalid password",
      data: { message: "Неверный пароль." },
    });
  const updated = await updateUser(user.id, {
    telegramChatId: null,
    telegramUsername: null,
    telegram2faEnabled: true,
  });
  return { status: "ok" as const, user: toSessionUser(updated ?? user) };
});
