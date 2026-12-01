import {
  authCodeMessage,
  fixedTestAuthCode,
  generateAuthCode,
  hashAuthSecret,
  sendTelegramAuthText,
  type AuthCodePurpose,
} from "../services/telegram-2fa";
import { createCodeChallenge } from "../services/auth-challenge-store";

/**
 * Общий выпуск кода входа/восстановления: создаётся челлендж с хешем кода
 * (значение живёт только в момент отправки) и код уходит в чат. Неудачная
 * доставка челлендж не закрывает — повтор делает сам пользователь.
 */
export interface IssuedAuthCode {
  challengeId: string;
  delivered: boolean;
  fatal: boolean;
}

export async function issueAuthCode(
  kind: "login-code" | "reset-code",
  userId: string,
  chatId: string,
  purpose: AuthCodePurpose,
): Promise<IssuedAuthCode> {
  const code = fixedTestAuthCode() ?? generateAuthCode();
  const challenge = await createCodeChallenge(
    kind,
    userId,
    hashAuthSecret(code),
  );
  const send = await sendTelegramAuthText(
    chatId,
    authCodeMessage(code, purpose),
  );
  return {
    challengeId: challenge.id,
    delivered: send.delivered,
    fatal: send.fatal,
  };
}
