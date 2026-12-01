import { requireStoredUser } from "../../../utils/session";
import { guardJsonRequest } from "../../../utils/request-guard";
import {
  createLinkChallenge,
  LINK_TTL_MS,
} from "../../../services/auth-challenge-store";
import {
  generateLinkToken,
  hashAuthSecret,
  telegramLinkDeepLink,
} from "../../../services/telegram-2fa";

/**
 * «Привязать Telegram» из личного кабинета: создаётся ожидающая привязка
 * с токеном deep-link. Подтверждает её бот (пользователь жмёт Start с
 * кодом в @prohook_app_bot), статус отдаёт GET link-status.
 */
export default defineEventHandler(async (event) => {
  await guardJsonRequest(event, 1024);
  const user = await requireStoredUser(event);
  if (user.telegramChatId)
    throw createError({
      statusCode: 409,
      statusMessage: "Already linked",
      data: { message: "Telegram уже привязан к этому аккаунту." },
    });
  const token = generateLinkToken();
  const challenge = await createLinkChallenge("link", hashAuthSecret(token), {
    userId: user.id,
  });
  return {
    status: "pending" as const,
    pendingId: challenge.id,
    deepLink: telegramLinkDeepLink(token),
    expiresAt: challenge.expiresAt,
    ttlMs: LINK_TTL_MS,
  };
});
