import {
  passwordConfirmError,
  passwordError,
  toSessionUser,
  validateRegistration,
} from "../../../shared/utils/account";
import { allowRegister } from "../../utils/auth-rate-limit";
import { guardJsonRequest } from "../../utils/request-guard";
import { startSession } from "../../utils/session";
import {
  createLinkChallenge,
  LINK_TTL_MS,
} from "../../services/auth-challenge-store";
import {
  generateLinkToken,
  hashAuthSecret,
  telegramLinkDeepLink,
} from "../../services/telegram-2fa";
import { createUser, findUserByPhone } from "../../services/user-store";

/**
 * Регистрация. Пароля больше нет (решение владельца 30.11.2026): новый
 * аккаунт создаётся только после подтверждения deep-link в боте
 * @prohook_app_bot — POST /api/internal/telegram/link. Здесь создаётся
 * незавершённая заявка с профилем и токеном deep-link, вход — по коду
 * из Telegram.
 */
export default defineEventHandler(async (event) => {
  const body = await guardJsonRequest(event, 16384);
  if (!allowRegister(getRequestIP(event) ?? "unknown")) {
    setResponseHeader(event, "Retry-After", 900);
    throw createError({ statusCode: 429, statusMessage: "Too many requests" });
  }
  const { data, errors, valid } = validateRegistration(body);
  if (!valid)
    throw createError({
      statusCode: 422,
      statusMessage: "Invalid fields",
      data: { errors },
    });
  if (await findUserByPhone(data.phone)) {
    // Без подтверждения enumeration: формулировка допускает обе причины.
    throw createError({
      statusCode: 409,
      statusMessage: "Phone unavailable",
      data: {
        errors: {
          phone:
            "Регистрация с этим номером недоступна. Возможно, вы уже регистрировались — попробуйте войти.",
        },
      },
    });
  }

  // Тестовая ветка e2e: AUTH_TEST_LEGACY_REGISTER=1 (выставляется только
  // в Playwright-окружении, в проде её нет) + пароль в теле создаёт
  // пользователя с паролем и сразу открывает сессию — так спеки
  // легаси-входа и резерва остаются воспроизводимыми. Обычная регистрация
  // (без поля password — как из UI) всегда идёт в deep-link путь.
  const wantsLegacy =
    process.env.AUTH_TEST_LEGACY_REGISTER === "1" &&
    typeof (body as { password?: unknown }).password === "string";
  if (wantsLegacy) {
    const password =
      typeof (body as { password?: unknown }).password === "string"
        ? (body as { password: string }).password
        : "";
    const passwordConfirm =
      typeof (body as { passwordConfirm?: unknown }).passwordConfirm ===
      "string"
        ? (body as { passwordConfirm: string }).passwordConfirm
        : "";
    const error =
      passwordError(password) ??
      passwordConfirmError(password, passwordConfirm);
    if (error)
      throw createError({
        statusCode: 422,
        statusMessage: "Invalid fields",
        data: { errors: { password: error } },
      });
    const user = await createUser({ ...data, password });
    await startSession(event, user.id);
    return { status: "ok" as const, user: toSessionUser(user) };
  }

  const token = generateLinkToken();
  const challenge = await createLinkChallenge(
    "register",
    hashAuthSecret(token),
    {
      profile: data,
    },
  );
  return {
    status: "pending" as const,
    pendingId: challenge.id,
    deepLink: telegramLinkDeepLink(token),
    expiresAt: challenge.expiresAt,
    ttlMs: LINK_TTL_MS,
  };
});
