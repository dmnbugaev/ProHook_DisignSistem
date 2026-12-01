import {
  consumeChallenge,
  findChallenge,
} from "../../../services/auth-challenge-store";

/**
 * Поллинг шаринга номера: бот подтвердил контакт и код уже отправлен —
 * отдаём challengeId (login — verify, recover — подтверждение сброса),
 * либо текст отказа бота. id — случайный UUID из ответа start этого же
 * браузера.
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
    return {
      status: "ready" as const,
      challengeId: challenge.resultChallengeId,
      purpose: challenge.purpose,
    };
  }
  return { status: "pending" as const };
});
