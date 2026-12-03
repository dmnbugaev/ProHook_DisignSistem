import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { RegistrationProfile } from "../../shared/utils/account";
import type { OtpChannel } from "./otp/channels";
import {
  OTP_MAX_ATTEMPTS,
  OTP_MAX_RESENDS,
  OTP_RESEND_COOLDOWN_MS,
  OTP_TTL_MS,
} from "./otp/config";

/**
 * Одноразовые задачи идентификации: коды входа/восстановления, ожидающие
 * привязки Telegram (кабинет) и незавершённые регистрации (deep-link).
 * В хранилище попадает только HMAC кода/токена с ключом OTP_SECRET —
 * утечка файла не даёт ни кодов, ни чужих чатов. TTL короткий; истёкшие
 * записи чистятся при каждой записи, как в session-store.
 */
export type AuthChallengeKind =
  "login-code" | "reset-code" | "link" | "register" | "contact";

/** Цель шаринга номера через бота (request_contact). */
export type ContactPurpose = "login" | "recover";

export interface AuthChallenge {
  id: string;
  kind: AuthChallengeKind;
  /** Для login-code/reset-code/link — пользователь, для register — null. */
  userId: string | null;
  /** Профиль незавершённой регистрации (kind === "register"). */
  profile: RegistrationProfile | null;
  /** HMAC кода (6 цифр) или токена deep-link, hex. */
  secretHash: string;
  /**
   * Канал доставки кода (login-code/reset-code). Отсутствует у записей,
   * созданных до появления SMS — они доставлялись в Telegram.
   */
  channel?: OtpChannel;
  /** Заполненный chat_id после подтверждения ботом (link/register). */
  chatId: string | null;
  /** Цель шаринга номера (kind === "contact"). */
  purpose?: ContactPurpose;
  /** Готовый кодовый челлендж после подтверждения контакта ботом. */
  resultChallengeId?: string;
  /** Текст отказа бота для показа на сайте (kind === "contact"). */
  failureMessage?: string;
  attempts: number;
  resends: number;
  lastSentAt: string | null;
  createdAt: string;
  expiresAt: number;
}

interface ChallengeFile {
  version: 1;
  challenges: AuthChallenge[];
}

const DATA_DIR = resolve(
  process.cwd(),
  process.env.ACCOUNT_DATA_DIR || ".data/account",
);
const FILE = resolve(DATA_DIR, "auth-challenges.json");

/** Код входа/восстановления действует OTP_TTL_SECONDS (по умолчанию 5 минут). */
export const CODE_TTL_MS = OTP_TTL_MS;
/** Ожидание привязки Telegram (кабинет/регистрация) — 15 минут. */
export const LINK_TTL_MS = 15 * 60 * 1000;
export const MAX_VERIFY_ATTEMPTS = OTP_MAX_ATTEMPTS;
export const MAX_RESENDS = OTP_MAX_RESENDS;
export const RESEND_COOLDOWN_MS = OTP_RESEND_COOLDOWN_MS;

let file: ChallengeFile | undefined;
let queue: Promise<unknown> = Promise.resolve();

async function load(): Promise<ChallengeFile> {
  if (file) return file;
  try {
    const parsed = JSON.parse(await readFile(FILE, "utf8")) as ChallengeFile;
    file = Array.isArray(parsed.challenges)
      ? parsed
      : { version: 1, challenges: [] };
  } catch {
    file = { version: 1, challenges: [] };
  }
  return file;
}

function persist(next: ChallengeFile): Promise<void> {
  const run = async () => {
    await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
    const temp = `${FILE}.${randomUUID()}.tmp`;
    await writeFile(temp, JSON.stringify(next), { mode: 0o600 });
    await rename(temp, FILE);
  };
  queue = queue.then(run, run);
  return queue as Promise<void>;
}

/** Челлендж ещё жив (TTL не истёк). */
export function isAlive(
  challenge: AuthChallenge | undefined,
  now = Date.now(),
): challenge is AuthChallenge {
  return !!challenge && challenge.expiresAt > now;
}

async function aliveById(id: string): Promise<AuthChallenge | undefined> {
  const data = await load();
  const challenge = data.challenges.find((item) => item.id === id);
  return isAlive(challenge) ? challenge : undefined;
}

/**
 * Создаёт челлендж с кодом (login-code/reset-code) и гасит прежние
 * незакрытые челленджи того же вида для этого пользователя: код всегда
 * ровно один — новый код аннулирует старый, в том числе при смене канала
 * доставки. carry переносит попытки ввода и счётчик отправок, чтобы смена
 * канала не сбрасывала лимиты (защита от обхода через переключение).
 */
export async function createCodeChallenge(
  kind: "login-code" | "reset-code",
  userId: string,
  secretHash: string,
  options: {
    channel?: OtpChannel;
    now?: number;
    carry?: { attempts: number; resends: number };
  } = {},
): Promise<AuthChallenge> {
  const now = options.now ?? Date.now();
  const data = await load();
  data.challenges = data.challenges.filter(
    (item) =>
      !(item.kind === kind && item.userId === userId) && item.expiresAt > now,
  );
  const challenge: AuthChallenge = {
    id: randomUUID(),
    kind,
    userId,
    profile: null,
    secretHash,
    channel: options.channel ?? "telegram",
    chatId: null,
    attempts: options.carry?.attempts ?? 0,
    resends: options.carry?.resends ?? 0,
    lastSentAt: new Date(now).toISOString(),
    createdAt: new Date(now).toISOString(),
    expiresAt: now + CODE_TTL_MS,
  };
  data.challenges.push(challenge);
  await persist(data);
  return challenge;
}

/**
 * Ожидание шаринга номера через бота: браузер создаёт запрос и показывает
 * deep-link, бот после request_contact возвращает номер, сайт отправляет
 * код и привязывает результат к nonce для поллинга этим же браузером.
 */
export async function createContactChallenge(
  purpose: ContactPurpose,
  secretHash: string,
  now = Date.now(),
): Promise<AuthChallenge> {
  const data = await load();
  const nowIso = new Date(now).toISOString();
  const challenge: AuthChallenge = {
    id: randomUUID(),
    kind: "contact",
    userId: null,
    profile: null,
    secretHash,
    chatId: null,
    purpose,
    attempts: 0,
    resends: 0,
    lastSentAt: nowIso,
    createdAt: nowIso,
    expiresAt: now + LINK_TTL_MS,
  };
  data.challenges.push(challenge);
  await persist(data);
  return challenge;
}

/** Кодовый челлендж готов (код отправлен в чат) — для поллинга браузера. */
export async function resolveContactChallenge(
  id: string,
  resultChallengeId: string,
): Promise<void> {
  const data = await load();
  const challenge = data.challenges.find((item) => item.id === id);
  if (!challenge) return;
  challenge.resultChallengeId = resultChallengeId;
  await persist(data);
}

/** Бот сообщил об отказе — текст для показа на сайте и завершение. */
export async function failContactChallenge(
  id: string,
  message: string,
): Promise<void> {
  const data = await load();
  const challenge = data.challenges.find((item) => item.id === id);
  if (!challenge) return;
  challenge.failureMessage = message.slice(0, 300);
  await persist(data);
}

/** Ожидающая привязка Telegram (кабинет) или регистрация (deep-link). */
export async function createLinkChallenge(
  kind: "link" | "register",
  secretHash: string,
  options: { userId?: string; profile?: RegistrationProfile } = {},
  now = Date.now(),
): Promise<AuthChallenge> {
  const data = await load();
  const nowIso = new Date(now).toISOString();
  if (kind === "link" && options.userId) {
    // Один активный запрос привязки на пользователя.
    data.challenges = data.challenges.filter(
      (item) =>
        !(item.kind === "link" && item.userId === options.userId) &&
        item.expiresAt > now,
    );
  }
  const challenge: AuthChallenge = {
    id: randomUUID(),
    kind,
    userId: options.userId ?? null,
    profile: options.profile ?? null,
    secretHash,
    chatId: null,
    attempts: 0,
    resends: 0,
    lastSentAt: nowIso,
    createdAt: nowIso,
    expiresAt: now + LINK_TTL_MS,
  };
  data.challenges.push(challenge);
  await persist(data);
  return challenge;
}

export async function findChallenge(
  id: string,
): Promise<AuthChallenge | undefined> {
  if (!/^[a-f0-9-]{36}$/.test(id)) return undefined;
  return aliveById(id);
}

/** Поиск по секрету (хеш кода/токена) — путь подтверждения от бота. */
export async function findChallengeBySecret(
  kind: AuthChallengeKind,
  secretHash: string,
): Promise<AuthChallenge | undefined> {
  const data = await load();
  const challenge = data.challenges.find(
    (item) =>
      item.kind === kind &&
      item.secretHash === secretHash &&
      item.expiresAt > Date.now(),
  );
  return challenge;
}

/** Отметка неудачной попытки ввода кода. */
export async function recordVerifyAttempt(
  id: string,
): Promise<AuthChallenge | undefined> {
  const data = await load();
  const challenge = data.challenges.find((item) => item.id === id);
  if (!challenge || !isAlive(challenge)) return undefined;
  challenge.attempts += 1;
  await persist(data);
  return challenge;
}

/** Повторная отправка кода: значение кода меняется (plaintext не хранится). */
export async function recordResend(
  id: string,
  secretHash: string,
  channel?: OtpChannel,
  now = Date.now(),
): Promise<AuthChallenge | undefined> {
  const data = await load();
  const challenge = data.challenges.find((item) => item.id === id);
  if (!challenge || !isAlive(challenge)) return undefined;
  challenge.resends += 1;
  challenge.secretHash = secretHash;
  if (channel) challenge.channel = channel;
  challenge.lastSentAt = new Date(now).toISOString();
  await persist(data);
  return challenge;
}

/** Успешное подтверждение: челлендж закрывается. */
export async function consumeChallenge(id: string): Promise<void> {
  const data = await load();
  const before = data.challenges.length;
  data.challenges = data.challenges.filter((item) => item.id !== id);
  if (data.challenges.length !== before) await persist(data);
}

/**
 * Бот подтвердил deep-link: чат запоминается в челлендже. Сам челлендж
 * не закрывается — его закроет поллинг создателя (кабинет/регистрация),
 * чтобы сессия началась в том же браузере.
 */
export async function attachChatToChallenge(
  id: string,
  chatId: string,
): Promise<void> {
  const data = await load();
  const challenge = data.challenges.find((item) => item.id === id);
  if (!challenge) return;
  challenge.chatId = chatId;
  await persist(data);
}

/** Завершённая регистрация: челлендж получает id созданного пользователя. */
export async function attachUserToChallenge(
  id: string,
  userId: string,
): Promise<void> {
  const data = await load();
  const challenge = data.challenges.find((item) => item.id === id);
  if (!challenge) return;
  challenge.userId = userId;
  await persist(data);
}

/** Живые челленджи пользователя данного вида (поллинг статуса привязки). */
export async function findLiveChallengesByUser(
  userId: string,
  kind: AuthChallengeKind,
): Promise<AuthChallenge[]> {
  const data = await load();
  return data.challenges.filter(
    (item) => item.kind === kind && item.userId === userId && isAlive(item),
  );
}

/** Удаление челленджа (отмена запроса привязки из кабинета). */
export async function deleteChallenge(id: string): Promise<void> {
  const data = await load();
  const before = data.challenges.length;
  data.challenges = data.challenges.filter((item) => item.id !== id);
  if (data.challenges.length !== before) await persist(data);
}
