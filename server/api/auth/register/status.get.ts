import { toSessionUser } from "../../../../shared/utils/account";
import { startSession } from "../../../utils/session";
import {
  consumeChallenge,
  findChallenge,
} from "../../../services/auth-challenge-store";
import { findUserById } from "../../../services/user-store";

/**
 * Поллинг незавершённой регистрации: браузер создателя ждёт подтверждения
 * deep-link ботом. Когда бот подтвердил (challenge.userId заполнен
 * /api/internal/telegram/link) — здесь открывается сессия и клиент
 * получает пользователя. Сессию получает только тот же браузер: id
 * челленджа случайный UUID, известных извне путей к чужому id нет.
 */
export default defineEventHandler(async (event) => {
  setResponseHeader(event, "Cache-Control", "no-store");
  if (getHeader(event, "sec-fetch-site") === "cross-site")
    throw createError({ statusCode: 403, statusMessage: "Forbidden" });
  const id = getQuery(event).id;
  const pendingId = typeof id === "string" ? id : "";
  const challenge = await findChallenge(pendingId);
  if (!challenge || challenge.kind !== "register")
    return {
      status: "expired" as const,
      message:
        "Время на подтверждение истекло, или регистрация не завершилась. Начните заново; если номер уже занят — попробуйте войти.",
    };
  if (!challenge.userId) return { status: "pending" as const };
  const user = await findUserById(challenge.userId);
  if (!user) return { status: "pending" as const };
  await consumeChallenge(challenge.id);
  await startSession(event, user.id);
  return { status: "created" as const, user: toSessionUser(user) };
});
