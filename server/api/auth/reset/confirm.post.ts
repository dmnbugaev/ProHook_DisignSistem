import {
  passwordConfirmError,
  passwordError,
  toSessionUser,
} from "../../../../shared/utils/account";
import { allowCodeVerify } from "../../../utils/auth-rate-limit";
import { guardJsonRequest } from "../../../utils/request-guard";
import { startSession } from "../../../utils/session";
import {
  consumeChallenge,
  findChallenge,
  recordVerifyAttempt,
  MAX_VERIFY_ATTEMPTS,
} from "../../../services/auth-challenge-store";
import {
  hashPassword,
  findUserById,
  updateUser,
} from "../../../services/user-store";
import { deleteUserSessions } from "../../../services/session-store";
import { verifyAuthSecret } from "../../../services/telegram-2fa";

/**
 * «Забыл пароль», шаг 2: код + новый пароль. Пароль меняется, все прежние
 * сессии инвалидируются (чужие устройства разлогиниваются), двухфакторная
 * аутентификация включается — доступ к чату только что доказан.
 */
export default defineEventHandler(async (event) => {
  const body = (await guardJsonRequest(event, 4096)) as Record<string, unknown>;
  const challengeId =
    typeof body.challengeId === "string" ? body.challengeId : "";
  const code = typeof body.code === "string" ? body.code.trim() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const passwordConfirm =
    typeof body.passwordConfirm === "string" ? body.passwordConfirm : "";
  const fieldErrors: Record<string, string> = {};
  if (!/^\d{6}$/.test(code)) fieldErrors.code = "Код — шесть цифр.";
  const policyError = passwordError(password);
  if (policyError) fieldErrors.password = policyError;
  const confirmError = passwordConfirmError(password, passwordConfirm);
  if (!policyError && confirmError) fieldErrors.passwordConfirm = confirmError;
  if (Object.keys(fieldErrors).length)
    throw createError({
      statusCode: 422,
      statusMessage: "Invalid fields",
      data: { errors: fieldErrors },
    });
  if (!allowCodeVerify(getRequestIP(event) ?? "unknown")) {
    setResponseHeader(event, "Retry-After", 900);
    throw createError({ statusCode: 429, statusMessage: "Too many requests" });
  }
  const challenge = await findChallenge(challengeId);
  if (!challenge || challenge.kind !== "reset-code")
    throw createError({
      statusCode: 401,
      statusMessage: "Challenge expired",
      data: {
        message: "Код не найден или устарел. Запросите восстановление заново.",
      },
    });
  if (challenge.attempts >= MAX_VERIFY_ATTEMPTS) {
    await consumeChallenge(challenge.id);
    throw createError({
      statusCode: 401,
      statusMessage: "Challenge expired",
      data: {
        message: "Слишком много неверных попыток. Запросите код заново.",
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
  if (!user || user.passwordHash == null)
    throw createError({
      statusCode: 401,
      statusMessage: "Challenge expired",
      data: {
        message: "Код не найден или устарел. Запросите восстановление заново.",
      },
    });
  const updatedUser = await updateUser(user.id, {
    passwordHash: await hashPassword(password),
    // Владение каналом доставки (чат или номер) только что доказано —
    // двухфакторная защита включена (для аккаунта без Telegram поле
    // включено «на вырост»: сработает после первой привязки чата).
    telegram2faEnabled: true,
  });
  if (!updatedUser)
    throw createError({ statusCode: 500, statusMessage: "Reset failed" });
  await consumeChallenge(challenge.id);
  // Прежние сессии больше не действительны.
  await deleteUserSessions(user.id);
  await startSession(event, user.id);
  return { status: "ok" as const, user: toSessionUser(updatedUser) };
});
