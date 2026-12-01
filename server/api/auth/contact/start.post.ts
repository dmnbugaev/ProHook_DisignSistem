import { allowCodeVerify } from "../../../utils/auth-rate-limit";
import { guardJsonRequest } from "../../../utils/request-guard";
import {
  createContactChallenge,
  LINK_TTL_MS,
  type ContactPurpose,
} from "../../../services/auth-challenge-store";
import {
  generateLinkToken,
  hashAuthSecret,
  TELEGRAM_BOT_USERNAME,
} from "../../../services/telegram-2fa";

/**
 * Шаг 1 шаринга номера: браузер создаёт запрос с nonce и показывает
 * кнопку-ссылку в бота. Бот после request_contact передаст номер и
 * chat_id на /api/internal/telegram/contact, код уйдёт в чат, а этот
 * браузер заберёт challengeId поллингом contact/status.
 */
export default defineEventHandler(async (event) => {
  const body = (await guardJsonRequest(event, 1024)) as { purpose?: unknown };
  const purpose = body.purpose === "recover" ? "recover" : "login";
  if (!allowCodeVerify(getRequestIP(event) ?? "unknown")) {
    setResponseHeader(event, "Retry-After", 900);
    throw createError({ statusCode: 429, statusMessage: "Too many requests" });
  }
  const token = generateLinkToken();
  const challenge = await createContactChallenge(
    purpose satisfies ContactPurpose,
    hashAuthSecret(token),
  );
  return {
    status: "pending" as const,
    nonceId: challenge.id,
    deepLink: `https://t.me/${TELEGRAM_BOT_USERNAME}?start=${purpose}-${token}`,
    expiresAt: challenge.expiresAt,
    ttlMs: LINK_TTL_MS,
  };
});
