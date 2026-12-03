import {
  consumeChallenge,
  findChallenge,
} from "../../../services/auth-challenge-store";
import { otpChannelsFor } from "../../../utils/auth-code";
import { maskPhone } from "../../../../shared/utils/account";
import { findUserById } from "../../../services/user-store";

/**
 * Поллинг шаринга номера: бот подтвердил контакт и код уже отправлен —
 * отдаём challengeId (login — verify, recover — подтверждение сброса)
 * и доступные каналы доставки (для переключателя Telegram↔SMS на экране
 * ввода кода), либо текст отказа бота. id — случайный UUID из ответа
 * start этого же браузера.
 */
export default defineEventHandler(async (event) => {
  setResponseHeader(event, "Cache-Control", "no-store");
  if (getHeader(event, "sec-fetch-site") === "cross-site")
    throw createError({ statusCode: 403, statusMessage: "Forbidden" });
  const id = getQuery(event).id;
  const nonceId = typeof id === "string" ? id : "";
  const challenge = await findChallenge(nonceId);
  if (!challenge || challenge.kind !== "contact")
    return {
      status: "expired" as const,
      message: "Время на подтверждение истекло. Начните заново.",
    };
  if (challenge.failureMessage) {
    await consumeChallenge(challenge.id);
    return {
      status: "failed" as const,
      message: challenge.failureMessage,
    };
  }
  if (challenge.resultChallengeId) {
    await consumeChallenge(challenge.id);
    // Каналы считается по пользователю готового кодового челленджа.
    const codeChallenge = await findChallenge(challenge.resultChallengeId);
    const user = codeChallenge?.userId
      ? await findUserById(codeChallenge.userId)
      : undefined;
    return {
      status: "ready" as const,
      challengeId: challenge.resultChallengeId,
      purpose: challenge.purpose,
      channel: codeChallenge?.channel ?? "telegram",
      ...(user
        ? { channels: otpChannelsFor(user), phoneMasked: maskPhone(user.phone) }
        : {}),
    };
  }
  return { status: "pending" as const };
});
