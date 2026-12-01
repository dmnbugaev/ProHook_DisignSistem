import { toSessionUser } from "../../../../shared/utils/account";
import { requireStoredUser } from "../../../utils/session";
import {
  consumeChallenge,
  findChallenge,
} from "../../../services/auth-challenge-store";
import { findUserById } from "../../../services/user-store";

/** Поллинг статуса привязки Telegram (кабинет). */
export default defineEventHandler(async (event) => {
  setResponseHeader(event, "Cache-Control", "no-store");
  if (getHeader(event, "sec-fetch-site") === "cross-site")
    throw createError({ statusCode: 403, statusMessage: "Forbidden" });
  const user = await requireStoredUser(event);
  const id = getQuery(event).id;
  const pendingId = typeof id === "string" ? id : "";
  const challenge = await findChallenge(pendingId);
  if (!challenge || challenge.kind !== "link" || challenge.userId !== user.id)
    return { status: "expired" as const };
  if (!challenge.chatId) return { status: "pending" as const };
  // Бот подтвердил чат (/api/internal/telegram/link уже привязал его к
  // записи пользователя) — закрываем челлендж и отдаём свежего юзера.
  await consumeChallenge(challenge.id);
  const fresh = await findUserById(user.id);
  return {
    status: "linked" as const,
    user: fresh ? toSessionUser(fresh) : toSessionUser(user),
  };
});
