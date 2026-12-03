import {
  maskPhone,
  normalizePhone,
  toSessionUser,
} from "../../../shared/utils/account";
import { allowLogin } from "../../utils/auth-rate-limit";
import { guardJsonRequest } from "../../utils/request-guard";
import { issueAuthCode, otpChannelsFor } from "../../utils/auth-code";
import { startSession } from "../../utils/session";
import { resolveChannelId } from "../../services/otp/channels";
import {
  findUserByPhone,
  verifyDummyPassword,
  verifyPassword,
} from "../../services/user-store";

/**
 * Вход. Пароль опционален:
 *  — с паролем (легаси-аккаунты): как раньше, но при привязанном и
 *    включённом Telegram вместо сессии выдаётся челлендж 2FA — код уходит
 *    в чат (или по SMS, если пользователь выбрал этот канал), сессию
 *    создаёт /api/auth/login/verify;
 *  — без пароля: только passwordless-аккаунты — код входа в Telegram
 *    либо SMS (канал выбирает клиент; по умолчанию Telegram).
 * Канал доставки принимает только тот, что доступен аккаунту: подменить
 * номер или чужой чат запросом нельзя.
 * Единое «Неверный телефон или пароль» для неизвестных номеров и чужих
 * паролей; время ответа выравнивается dummy-проверкой.
 */
const INVALID = {
  statusCode: 401,
  statusMessage: "Invalid credentials",
  data: { message: "Неверный телефон или пароль." },
} as const;

export default defineEventHandler(async (event) => {
  const body = (await guardJsonRequest(event, 4096)) as {
    phone?: unknown;
    password?: unknown;
    channel?: unknown;
  };
  const phone = normalizePhone(
    typeof body.phone === "string" ? body.phone : "",
  );
  const password = typeof body.password === "string" ? body.password : "";
  const channel = resolveChannelId(body.channel);
  if (!phone) {
    throw createError({
      statusCode: 422,
      statusMessage: "Invalid fields",
      data: {
        errors: { phone: "Укажите телефон в формате +7 (999) 123-45-67." },
      },
    });
  }
  if (password && !password.trim()) {
    throw createError({
      statusCode: 422,
      statusMessage: "Invalid fields",
      data: { errors: { password: "Введите пароль." } },
    });
  }
  if (!allowLogin(getRequestIP(event) ?? "unknown", phone)) {
    setResponseHeader(event, "Retry-After", 900);
    throw createError({ statusCode: 429, statusMessage: "Too many requests" });
  }
  const user = await findUserByPhone(phone);

  // Вход по коду: пароль у аккаунта отсутствует вообще.
  if (!password) {
    if (!user || user.passwordHash != null) {
      // Пустой пароль проверяется dummy-хешем, чтобы ветка не выделялась
      // по времени ответа.
      await verifyDummyPassword("");
      throw createError(INVALID);
    }
    const channels = otpChannelsFor(user);
    if (channels.length === 0)
      // Passwordless-аккаунты создаются вместе с привязкой; ветка
      // страховочная — доставить код некуда.
      throw createError({
        statusCode: 401,
        statusMessage: "Invalid credentials",
        data: {
          message:
            "Код отправить некуда: к аккаунту не привязан Telegram, SMS-коды отключены. Обратитесь в магазин.",
        },
      });
    const issued = await issueAuthCode(
      "login-code",
      user,
      "login",
      channel ?? undefined,
    );
    return {
      status: "code_required" as const,
      ...issued,
      channels,
      phoneMasked: maskPhone(user.phone),
    };
  }

  // Парольный вход.
  const passwordOk =
    user && user.passwordHash
      ? await verifyPassword(user.passwordHash, password)
      : // Несуществующий номер или passwordless-аккаунт: одинаковое время.
        (await verifyDummyPassword(password), false);
  if (!user || !user.passwordHash || !passwordOk)
    // Единое сообщение: не раскрываем, что именно неверно.
    throw createError(INVALID);
  if (user.telegramChatId && user.telegram2faEnabled) {
    const issued = await issueAuthCode(
      "login-code",
      user,
      "login",
      channel ?? undefined,
    );
    return {
      status: "2fa_required" as const,
      ...issued,
      channels: otpChannelsFor(user),
      phoneMasked: maskPhone(user.phone),
    };
  }
  await startSession(event, user.id);
  return { status: "ok" as const, user: toSessionUser(user) };
});
