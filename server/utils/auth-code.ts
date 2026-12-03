import {
  fixedTestAuthCode,
  generateAuthCode,
  hashAuthSecret,
  type AuthCodePurpose,
} from "../services/telegram-2fa";
import {
  createCodeChallenge,
  recordResend,
  RESEND_COOLDOWN_MS,
  MAX_RESENDS,
  type AuthChallenge,
} from "../services/auth-challenge-store";

/** Кодовый челлендж (kind сужен: пересылать можно только коды). */
export type CodeChallenge = AuthChallenge & {
  kind: "login-code" | "reset-code";
};
import type { StoredUser } from "../services/user-store";
import {
  availableChannels,
  channelById,
  preferredChannel,
  type OtpChannel,
} from "../services/otp/channels";

/**
 * Центральное управление одноразовыми кодами (OtpService). Генерация,
 * хранение, лимиты и аннулирование не зависят от канала доставки; канал
 * (Telegram/SMS) выбирается здесь и отвечает только за доставку. Ключевые
 * инварианты:
 *  — в хранилище только HMAC кода (OTP_SECRET), сам код живёт в момент
 *    отправки;
 *  — на пользователя и вид челленджа жив ровно один код: новая выдача
 *    аннулирует прежнюю, смена канала — тоже;
 *  — попытки ввода и отправки сквозные: смена канала не сбрасывает лимиты;
 *  — неудачная доставка челлендж не закрывает — повтор делает пользователь.
 */
export interface IssuedAuthCode {
  challengeId: string;
  delivered: boolean;
  fatal: boolean;
  /** Канал, через который ушла (или пыталась уйти) отправка. */
  channel: OtpChannel;
  /** Понятное пользователю пояснение при неудачной доставке. */
  message?: string;
}

/** Выдача кода: channel по умолчанию — Telegram, если он привязан. */
export async function issueAuthCode(
  kind: "login-code" | "reset-code",
  user: StoredUser,
  purpose: AuthCodePurpose,
  channel?: OtpChannel,
): Promise<IssuedAuthCode> {
  const target =
    channel && channelById(channel)?.available(user)
      ? channel
      : (preferredChannel(user) ?? "telegram");
  const code = fixedTestAuthCode() ?? generateAuthCode();
  const challenge = await createCodeChallenge(
    kind,
    user.id,
    hashAuthSecret(code),
    {
      channel: target,
    },
  );
  const send = await channelById(target)!.deliver(user, code, purpose);
  return {
    challengeId: challenge.id,
    delivered: send.delivered,
    fatal: send.fatal,
    channel: target,
    message: send.message,
  };
}

export type ResendFailure =
  | { ok: false; reason: "channel-unavailable" }
  | { ok: false; reason: "resends-exhausted" }
  | { ok: false; reason: "cooldown"; retryAfterMs: number };

export type ResendAuthCodeResult =
  ResendFailure | (IssuedAuthCode & { ok: true; switched: boolean });

/**
 * Повторная отправка/смена канала по живому челленджу. Смена канала
 * создаёт новый челлендж (прежний код аннулируется) с переносом попыток
 * и счётчика отправок; тот же канал — новый код в том же челлендже.
 * Значение кода меняется всегда: plaintext в хранилище не живёт.
 */
export async function resendAuthCode(
  challenge: CodeChallenge,
  user: StoredUser,
  purpose: AuthCodePurpose,
  channel?: OtpChannel,
): Promise<ResendAuthCodeResult> {
  const current = challenge.channel ?? "telegram";
  const target =
    channel && channelById(channel)?.available(user) ? channel : current;
  const now = Date.now();
  // Лимиты проверяются по текущему челленджу — до создания нового.
  if (challenge.resends >= MAX_RESENDS)
    return { ok: false, reason: "resends-exhausted" };
  const elapsed = challenge.lastSentAt
    ? now - new Date(challenge.lastSentAt).getTime()
    : Infinity;
  if (elapsed < RESEND_COOLDOWN_MS)
    return {
      ok: false,
      reason: "cooldown",
      retryAfterMs: RESEND_COOLDOWN_MS - elapsed,
    };
  const code = fixedTestAuthCode() ?? generateAuthCode();
  // Сначала фиксируем новый код и счётчики, потом доставляем: даже при
  // упавшей отправке cooldown уже действует — кнопкой «отправить ещё раз»
  // нельзя заспамить канал доставки.
  let challengeId: string;
  let switched: boolean;
  if (target === current) {
    const updated = await recordResend(
      challenge.id,
      hashAuthSecret(code),
      target,
      now,
    );
    if (!updated) return { ok: false, reason: "channel-unavailable" };
    challengeId = updated.id;
    switched = false;
  } else {
    const replaced = await createCodeChallenge(
      challenge.kind,
      user.id,
      hashAuthSecret(code),
      {
        channel: target,
        now,
        carry: { attempts: challenge.attempts, resends: challenge.resends + 1 },
      },
    );
    challengeId = replaced.id;
    switched = true;
  }
  const send = await channelById(target)!.deliver(user, code, purpose);
  return {
    ok: true,
    switched,
    challengeId,
    delivered: send.delivered,
    fatal: send.fatal,
    channel: target,
    message: send.message,
  };
}

/** Каналы, доступные пользователю (Telegram первым — способ по умолчанию). */
export function otpChannelsFor(user: StoredUser): OtpChannel[] {
  return availableChannels(user);
}
