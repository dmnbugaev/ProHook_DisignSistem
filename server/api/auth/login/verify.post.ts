import { toSessionUser } from "../../../../shared/utils/account";
import { allowCodeVerify } from "../../../utils/auth-rate-limit";
import { guardJsonRequest } from "../../../utils/request-guard";
import { startSession } from "../../../utils/session";
import {
  consumeChallenge,
  findChallenge,
  recordVerifyAttempt,
  MAX_VERIFY_ATTEMPTS,
} from "../../../services/auth-challenge-store";
import { verifyAuthSecret } from "../../../services/telegram-2fa";
import { findUserById } from "../../../services/user-store";

/**
 * Второй шаг входа: проверка кода из Telegram или SMS (2FA парольного
 * входа или единственный фактор passwordless-аккаунта). На успех — сессия.
 */
export default defineEventHandler(async (event) => {
  const body = (await guardJsonRequest(event, 1024)) as {
    challengeId?: unknown;
    code?: unknown;
  };
  const challengeId =
    typeof body.challengeId === "string" ? body.challengeId : "";
  const code = typeof body.code === "string" ? body.code.trim() : "";
  if (!/^\d{6}$/.test(code))
    throw createError({
      statusCode: 422,
      statusMessage: "Invalid fields",
      data: { errors: { code: "Код — шесть цифр." } },
    });
  if (!allowCodeVerify(getRequestIP(event) ?? "unknown")) {
    setResponseHeader(event, "Retry-After", 900);
    throw createError({ statusCode: 429, statusMessage: "Too many requests" });
  }
  const challenge = await findChallenge(challengeId);
  if (!challenge || challenge.kind !== "login-code")
    throw createError({
      statusCode: 401,
      statusMessage: "Challenge expired",
      data: {
        message: "Код не найден или устарел. Начните вход заново.",
      },
    });
  if (challenge.attempts >= MAX_VERIFY_ATTEMPTS) {
    await consumeChallenge(challenge.id);
    throw createError({
      statusCode: 401,
      statusMessage: "Challenge expired",
      data: {
        message: "Слишком много неверных попыток. Начните вход заново.",
      },
    });
  }
  if (!verifyAuthSecret(code, challenge.secretHash)) {
    const updated = await recordVerifyAttempt(challenge.id);
    if (updated && updated.attempts >= MAX_VERIFY_ATTEMPTS)
      await consumeChallenge(challenge.id);
    throw createError({
      statusCode: 401,
      statusMessage: "Invalid code",
      data: {
        message:
          (challenge.channel ?? "telegram") === "sms"
            ? "Неверный код. Проверьте SMS-сообщение на телефоне."
            : "Неверный код. Проверьте чат с ботом @prohook_app_bot.",
      },
    });
  }
  const user = challenge.userId
    ? await findUserById(challenge.userId)
    : undefined;
  if (!user)
    throw createError({
      statusCode: 401,
      statusMessage: "Challenge expired",
      data: { message: "Код не найден или устарел. Начните вход заново." },
    });
  await consumeChallenge(challenge.id);
  await startSession(event, user.id);
  return { status: "ok", user: toSessionUser(user) };
});
