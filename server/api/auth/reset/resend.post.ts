import { allowCodeVerify } from "../../../utils/auth-rate-limit";
import { guardJsonRequest } from "../../../utils/request-guard";
import { findChallenge } from "../../../services/auth-challenge-store";
import { resendAuthCode, type CodeChallenge } from "../../../utils/auth-code";
import { resolveChannelId } from "../../../services/otp/channels";
import { findUserById } from "../../../services/user-store";

/**
 * «Забыл пароль»: повторная отправка кода восстановления или смена канала
 * доставки (channel). Прежний код аннулируется, счётчики попыток и
 * отправок переносятся. Ограничения те же, что у login/resend: пауза
 * минута, не больше OTP_MAX_RESENDS на сессию подтверждения.
 */
export default defineEventHandler(async (event) => {
  const body = (await guardJsonRequest(event, 1024)) as {
    challengeId?: unknown;
    channel?: unknown;
  };
  const challengeId =
    typeof body.challengeId === "string" ? body.challengeId : "";
  const channel = resolveChannelId(body.channel);
  if (!allowCodeVerify(getRequestIP(event) ?? "unknown")) {
    setResponseHeader(event, "Retry-After", 900);
    throw createError({ statusCode: 429, statusMessage: "Too many requests" });
  }
  const challenge = await findChallenge(challengeId);
  if (!challenge || challenge.kind !== "reset-code" || !challenge.userId)
    throw createError({
      statusCode: 401,
      statusMessage: "Challenge expired",
      data: {
        message: "Код не найден или устарел. Запросите восстановление заново.",
      },
    });
  const user = await findUserById(challenge.userId);
  if (!user || user.passwordHash == null)
    throw createError({
      statusCode: 401,
      statusMessage: "Challenge expired",
      data: {
        message: "Код не найден или устарел. Запросите восстановление заново.",
      },
    });
  const result = await resendAuthCode(
    // kind проверен выше: сужение для TS (интерфейс — не discriminated union).
    challenge as CodeChallenge,
    user,
    "reset",
    channel ?? undefined,
  );
  if (!result.ok) {
    if (result.reason === "cooldown") {
      setResponseHeader(
        event,
        "Retry-After",
        Math.ceil(result.retryAfterMs / 1000),
      );
      throw createError({
        statusCode: 429,
        statusMessage: "Cooldown",
        data: { message: "Повтор будет доступен через минуту." },
      });
    }
    if (result.reason === "resends-exhausted")
      throw createError({
        statusCode: 429,
        statusMessage: "Too many resends",
        data: {
          message: "Слишком много отправок. Запросите восстановление заново.",
        },
      });
    throw createError({
      statusCode: 422,
      statusMessage: "Channel unavailable",
      data: {
        message: "Этот способ получения кода недоступен. Выберите другой.",
      },
    });
  }
  return {
    challengeId: result.challengeId,
    delivered: result.delivered,
    fatal: result.fatal,
    channel: result.channel,
    switched: result.switched,
    message: result.message,
  };
});
