import { guardJsonRequest } from "../../../utils/request-guard";
import { serviceTokenValid } from "../../../utils/service-token";
import {
  attachChatToChallenge,
  attachUserToChallenge,
  consumeChallenge,
  findChallengeBySecret,
} from "../../../services/auth-challenge-store";
import {
  hashAuthSecret,
  sanitizeTelegramUsername,
} from "../../../services/telegram-2fa";
import {
  createUser,
  findUserById,
  findUserByTelegramChatId,
  updateUser,
} from "../../../services/user-store";
import { findTeycaClientIdByPhone } from "../../../services/teyca";

/**
 * Внутренний вызов ProHook_MiniApp → сайт: пользователь нажал Start
 * с deep-link (t.me/prohook_app_bot?start=link-<токен>) — бот передаёт
 * токен и chat_id. Аутентификация — общий секрет TELEGRAM_LINK_SECRET
 * в заголовке x-service-token. Ответ всегда 200 {ok, message} — текст
 * бот показывает пользователю как есть (без HTML-разметки).
 */
interface LinkBody {
  code?: unknown;
  chatId?: unknown;
  username?: unknown;
}

export default defineEventHandler(async (event) => {
  if (!serviceTokenValid(event))
    throw createError({ statusCode: 403, statusMessage: "Forbidden" });
  const body = (await guardJsonRequest(event, 4096)) as LinkBody;
  const code = typeof body.code === "string" ? body.code.trim() : "";
  const chatId = typeof body.chatId === "string" ? body.chatId.trim() : "";
  const username = sanitizeTelegramUsername(body.username);
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(code) || !/^\d{1,13}$/.test(chatId))
    return {
      ok: false,
      message: "Некорректный запрос. Запросите привязку заново на сайте.",
    };
  const secretHash = hashAuthSecret(code);
  const challenge =
    (await findChallengeBySecret("link", secretHash)) ??
    (await findChallengeBySecret("register", secretHash));
  if (!challenge)
    return {
      ok: false,
      message:
        "Ссылка не найдена или устарела. Запросите привязку заново на сайте.",
    };
  const chatOwner = await findUserByTelegramChatId(chatId);
  if (chatOwner && chatOwner.id !== challenge.userId)
    return {
      ok: false,
      message:
        "Этот Telegram уже привязан к другому аккаунту ПроХук. Привязать один чат можно только к одному аккаунту.",
    };

  if (challenge.kind === "link") {
    const user = challenge.userId
      ? await findUserById(challenge.userId)
      : undefined;
    if (!user)
      return {
        ok: false,
        message: "Аккаунт не найден. Запросите привязку заново на сайте.",
      };
    if (challenge.chatId)
      return {
        ok: true,
        message:
          "Telegram уже привязан — вернитесь на сайт, привязка подтверждена.",
      };
    await updateUser(user.id, {
      telegramChatId: chatId,
      telegramUsername: username,
      // Привязка включает код при входе (решение владельца 30.11.2026).
      telegram2faEnabled: true,
    });
    await attachChatToChallenge(challenge.id, chatId);
    return {
      ok: true,
      message:
        "Готово! Telegram привязан к аккаунту ПроХук. Вернитесь на сайт — коды входа и восстановления теперь будут приходить в этот чат.",
    };
  }

  // kind === "register": завершение регистрации — создание аккаунта.
  if (challenge.userId)
    return {
      ok: true,
      message:
        "Аккаунт уже создан. Войдите на сайте по телефону и коду из этого чата.",
    };
  if (!challenge.profile)
    return {
      ok: false,
      message: "Заявка повреждена. Начните регистрацию заново на сайте.",
    };
  let user;
  try {
    user = await createUser({
      ...challenge.profile,
      telegramChatId: chatId,
      telegramUsername: username,
    });
  } catch (error) {
    if (
      error instanceof Error &&
      error.message === "Phone already registered"
    ) {
      await consumeChallenge(challenge.id);
      return {
        ok: false,
        message:
          "Этот номер уже зарегистрирован. Попробуйте войти на сайте по телефону и коду.",
      };
    }
    console.error(
      "Internal telegram link: register failed:",
      error instanceof Error ? error.message : "unknown error",
    );
    return {
      ok: false,
      message:
        "Не удалось создать аккаунт. Попробуйте зарегистрироваться заново позже.",
    };
  }
  await attachUserToChallenge(challenge.id, user.id);
  await attachChatToChallenge(challenge.id, chatId);
  // Привязка карты Тейка по телефону — best effort, как в прежней регистрации.
  const found = await findTeycaClientIdByPhone(user.phone);
  if (found.ok && found.value.userId)
    await updateUser(user.id, { teycaClientId: found.value.userId });
  return {
    ok: true,
    message:
      "Аккаунт ПроХук создан! Теперь вход на сайте — по телефону и коду из этого чата.",
  };
});
