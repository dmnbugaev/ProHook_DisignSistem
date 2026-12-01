import { allowCodeVerify } from "../../../utils/auth-rate-limit";
import { guardJsonRequest } from "../../../utils/request-guard";
import {
  findChallenge,
  recordResend,
  RESEND_COOLDOWN_MS,
  MAX_RESENDS,
} from "../../../services/auth-challenge-store";
import {
  authCodeMessage,
  generateAuthCode,
  hashAuthSecret,
  sendTelegramAuthText,
} from "../../../services/telegram-2fa";
import { findUserById } from "../../../services/user-store";

/**
 * Повторная отправка кода входа. Значение кода меняется (plaintext
 * не хранится), попытки ввода не сбрасываются. Ограничения: не чаще
 * раза в минуту, не больше трёх повторов на челлендж.
 */
export default defineEventHandler(async (event) => {
  const body = (await guardJsonRequest(event, 1024)) as {
    challengeId?: unknown;
  };
  const challengeId =
    typeof body.challengeId === "string" ? body.challengeId : "";
  if (!allowCodeVerify(getRequestIP(event) ?? "unknown")) {
    setResponseHeader(event, "Retry-After", 900);
    throw createError({ statusCode: 429, statusMessage: "Too many requests" });
  }
  const challenge = await findChallenge(challengeId);
  if (!challenge || challenge.kind !== "login-code" || !challenge.userId)
    throw createError({
      statusCode: 401,
      statusMessage: "Challenge expired",
      data: { message: "Код не найден или устарел. Начните вход заново." },
    });
  const user = await findUserById(challenge.userId);
  if (!user?.telegramChatId)
    throw createError({
      statusCode: 401,
      statusMessage: "Challenge expired",
      data: { message: "Код не найден или устарел. Начните вход заново." },
    });
  const now = Date.now();
  if (challenge.resends >= MAX_RESENDS)
    throw createError({
      statusCode: 429,
      statusMessage: "Too many resends",
      data: { message: "Слишком много отправок. Начните вход заново." },
    });
  const elapsed = challenge.lastSentAt
    ? now - new Date(challenge.lastSentAt).getTime()
    : Infinity;
  if (elapsed < RESEND_COOLDOWN_MS) {
    setResponseHeader(
      event,
      "Retry-After",
      Math.ceil((RESEND_COOLDOWN_MS - elapsed) / 1000),
    );
    throw createError({
      statusCode: 429,
      statusMessage: "Cooldown",
      data: { message: "Повтор будет доступен через минуту." },
    });
  }
  // Новый код вместо прежнего: plaintext в хранилище не живёт.
  const code = generateAuthCode();
  const updated = await recordResend(challenge.id, hashAuthSecret(code), now);
  if (!updated)
    throw createError({
      statusCode: 401,
      statusMessage: "Challenge expired",
      data: { message: "Код не найден или устарел. Начните вход заново." },
    });
  const send = await sendTelegramAuthText(
    user.telegramChatId,
    authCodeMessage(code, "login"),
  );
  return {
    challengeId: challenge.id,
    delivered: send.delivered,
    fatal: send.fatal,
  };
});
