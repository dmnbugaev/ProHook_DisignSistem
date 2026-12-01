import { normalizePhone } from "../../../../shared/utils/account";
import { guardJsonRequest } from "../../../utils/request-guard";
import { serviceTokenValid } from "../../../utils/service-token";
import { issueAuthCode } from "../../../utils/auth-code";
import {
  failContactChallenge,
  findChallengeBySecret,
  resolveContactChallenge,
  type ContactPurpose,
} from "../../../services/auth-challenge-store";
import {
  hashAuthSecret,
  sanitizeTelegramUsername,
} from "../../../services/telegram-2fa";
import {
  findUserByPhone,
  findUserByTelegramChatId,
} from "../../../services/user-store";

/**
 * Внутренний вызов ProHook_MiniApp → сайт: пользователь нажал Start с
 * deep-link входа/восстановления (start=login-<nonce> / recover-<nonce>)
 * и поделился контактом (request_contact). Сайт находит аккаунт по
 * телефону, сверяет, что чат привязан именно к нему, отправляет код в
 * этот чат и отдаёт текст для пользователя. Аутентификация —
 * TELEGRAM_LINK_SECRET (x-service-token). Ответ всегда 200 {ok, message}.
 */
interface ContactBody {
  purpose?: unknown;
  nonce?: unknown;
  chatId?: unknown;
  phone?: unknown;
  username?: unknown;
}

export default defineEventHandler(async (event) => {
  if (!serviceTokenValid(event))
    throw createError({ statusCode: 403, statusMessage: "Forbidden" });
  const body = (await guardJsonRequest(event, 4096)) as ContactBody;
  const purpose: ContactPurpose | null =
    body.purpose === "login" || body.purpose === "recover"
      ? body.purpose
      : null;
  const nonce = typeof body.nonce === "string" ? body.nonce.trim() : "";
  const chatId = typeof body.chatId === "string" ? body.chatId.trim() : "";
  // username/contact-имя сайту не нужны: аккаунт ищется по номеру, чат —
  // по chat_id; имя чата Telegram знает сам.
  sanitizeTelegramUsername(body.username);
  if (
    !purpose ||
    !/^[A-Za-z0-9_-]{16,64}$/.test(nonce) ||
    !/^\d{1,13}$/.test(chatId)
  )
    return {
      ok: false,
      message: "Не понял запрос — начните заново на сайте.",
    };
  const phone = normalizePhone(
    typeof body.phone === "string" ? body.phone : "",
  );
  if (!phone)
    return {
      ok: false,
      message: "Номер не передан — нажмите кнопку ещё раз.",
    };
  const challenge = await findChallengeBySecret(
    "contact",
    hashAuthSecret(nonce),
  );
  if (!challenge || challenge.purpose !== purpose)
    return {
      ok: false,
      message: "Ссылка устарела — начните заново на сайте.",
    };
  const user = await findUserByPhone(phone);
  const chatOwner = await findUserByTelegramChatId(chatId);

  const fail = async (message: string) => {
    await failContactChallenge(challenge.id, message);
    return { ok: false, message };
  };

  if (chatOwner && (!user || chatOwner.id !== user.id))
    return fail(
      "Этот чат привязан к другому аккаунту ПроХук — войдите с номера этого чата.",
    );
  if (!user || user.telegramChatId !== chatId)
    return fail(
      purpose === "recover"
        ? "Восстановить пароль нельзя: этот чат не привязан к аккаунту с этим номером. Обратитесь в магазин ПроХук."
        : "Этот чат не привязан к аккаунту с этим номером. Привяжите Telegram в личном кабинете или войдите по номеру на сайте.",
    );

  if (purpose === "login" && user.passwordHash != null)
    return fail("Этот аккаунт входит по паролю — введите его на сайте.");
  if (purpose === "recover" && user.passwordHash == null)
    return fail(
      "У этого аккаунта пароль не установлен — войдите кодом на странице входа.",
    );

  const issued = await issueAuthCode(
    purpose === "login" ? "login-code" : "reset-code",
    user.id,
    chatId,
    purpose === "login" ? "login" : "reset",
  );
  await resolveContactChallenge(challenge.id, issued.challengeId);
  return {
    ok: true,
    delivered: issued.delivered,
    message:
      purpose === "login"
        ? "Код входа отправлен в этот чат — введите его на сайте."
        : "Код сброса пароля отправлен в этот чат — введите его и новый пароль на сайте.",
  };
});
