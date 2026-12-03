import { maskPhone, normalizePhone } from "../../../../shared/utils/account";
import { allowLogin } from "../../../utils/auth-rate-limit";
import { guardJsonRequest } from "../../../utils/request-guard";
import { otpChannelsFor } from "../../../utils/auth-code";
import { findUserByPhone } from "../../../services/user-store";

/**
 * Первый шаг входа: по телефону сообщает форме, какой второй шаг показать —
 * пароль (легаси-аккаунты) или код (passwordless) — и какие каналы доставки
 * кода доступны аккаунту (для экрана выбора Telegram/SMS). Неизвестный
 * номер отвечает как парольный: единая форма сведёт его к общему
 * «Неверный телефон или пароль», номер не раскрывается.
 */
export default defineEventHandler(async (event) => {
  const body = await guardJsonRequest(event, 4096);
  const phone = normalizePhone(
    typeof (body as { phone?: unknown }).phone === "string"
      ? (body as { phone: string }).phone
      : "",
  );
  if (!phone)
    throw createError({
      statusCode: 422,
      statusMessage: "Invalid fields",
      data: {
        errors: { phone: "Укажите телефон в формате +7 (999) 123-45-67." },
      },
    });
  if (!allowLogin(getRequestIP(event) ?? "unknown", phone)) {
    setResponseHeader(event, "Retry-After", 900);
    throw createError({ statusCode: 429, statusMessage: "Too many requests" });
  }
  const user = await findUserByPhone(phone);
  if (user && user.passwordHash == null)
    return {
      mode: "code" as const,
      channels: otpChannelsFor(user),
      phoneMasked: maskPhone(user.phone),
    };
  return { mode: "password" as const };
});
