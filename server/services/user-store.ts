import { hash, verify } from "@node-rs/argon2";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID, randomBytes } from "node:crypto";
import { resolve } from "node:path";

/**
 * Файловое хранилище пользователей (JSON + атомарная запись), по образцу
 * снимка каталога. Каталог в .cache регенерируем, аккаунты — нет, поэтому
 * отдельная директория ACCOUNT_DATA_DIR (.data/account, вне Git).
 * Один экземпляр сервера; для нескольких реплик нужна общая БД.
 */
export interface StoredUser {
  id: string;
  phone: string;
  lastName: string;
  firstName: string;
  middleName: string;
  /** ISO: YYYY-MM-DD. */
  dateOfBirth: string;
  /**
   * Argon2id-хеш пароля или null: новые аккаунты создаются без пароля
   * и входят только по коду из Telegram (решение владельца 30.11.2026).
   */
  passwordHash: string | null;
  /** Стабильный user_id карты клиента Тейка или null. */
  teycaClientId: string | null;
  /** Привязанный чат Telegram (@prohook_app_bot): chat_id = user id. */
  telegramChatId: string | null;
  /** @username чата без собаки или null, если Telegram его не передал. */
  telegramUsername: string | null;
  /** Требовать код при входе по паролю; у passwordless всегда true. */
  telegram2faEnabled: boolean;
  createdAt: string;
  updatedAt: string;
}

interface UserFile {
  version: 1;
  users: StoredUser[];
}

const DATA_DIR = resolve(
  process.cwd(),
  process.env.ACCOUNT_DATA_DIR || ".data/account",
);
const USERS_FILE = resolve(DATA_DIR, "users.json");

// Argon2id с параметрами уровня OWASP (19 MiB, t=2, p=1).
const ARGON2_OPTIONS = {
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

let file: UserFile | undefined;
let queue: Promise<unknown> = Promise.resolve();

/**
 * Дописывает поля двухфакторки записям, созданным до её появления:
 * у легаси-аккаунтов пароль есть, Telegram не привязан, код при входе
 * включён.
 */
function normalizeUser(user: StoredUser): StoredUser {
  if (user.telegramChatId === undefined) user.telegramChatId = null;
  if (user.telegramUsername === undefined) user.telegramUsername = null;
  if (user.telegram2faEnabled === undefined) user.telegram2faEnabled = true;
  return user;
}

async function load(): Promise<UserFile> {
  if (file) return file;
  try {
    const parsed = JSON.parse(await readFile(USERS_FILE, "utf8")) as UserFile;
    file = Array.isArray(parsed.users)
      ? { version: 1, users: parsed.users.map(normalizeUser) }
      : { version: 1, users: [] };
  } catch {
    file = { version: 1, users: [] };
  }
  return file;
}

/** Последовательная атомарная запись, чтобы запросы не теряли изменения. */
function persist(next: UserFile): Promise<void> {
  const run = async () => {
    await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
    const temp = `${USERS_FILE}.${randomUUID()}.tmp`;
    await writeFile(temp, JSON.stringify(next), { mode: 0o600 });
    await rename(temp, USERS_FILE);
  };
  queue = queue.then(run, run);
  return queue as Promise<void>;
}

export function hashPassword(password: string): Promise<string> {
  return hash(password, ARGON2_OPTIONS);
}

export function verifyPassword(
  passwordHash: string,
  password: string,
): Promise<boolean> {
  return verify(passwordHash, password);
}

/** Проверка пароля с постоянным временем для несуществующих пользователей. */
let timingDummy: string | undefined;
export async function verifyDummyPassword(password: string): Promise<void> {
  timingDummy ??= await hash(randomBytes(32).toString("hex"), ARGON2_OPTIONS);
  await verify(timingDummy, password);
}

export async function findUserByPhone(
  phone: string,
): Promise<StoredUser | undefined> {
  const data = await load();
  return data.users.find((user) => user.phone === phone);
}

export async function findUserById(
  id: string,
): Promise<StoredUser | undefined> {
  const data = await load();
  return data.users.find((user) => user.id === id);
}

export async function findUserByTeycaId(
  teycaClientId: string,
): Promise<StoredUser | undefined> {
  const data = await load();
  return data.users.find((user) => user.teycaClientId === teycaClientId);
}

/**
 * Создаёт пользователя. Пароль опционален: новые аккаунты — passwordless
 * (вход только по коду из Telegram), пароль есть только у легаси-записей
 * и записей из тестового окружения.
 */
export async function createUser(profile: {
  phone: string;
  lastName: string;
  firstName: string;
  middleName: string;
  dateOfBirth: string;
  password?: string;
  telegramChatId?: string;
  telegramUsername?: string | null;
}): Promise<StoredUser> {
  const data = await load();
  if (data.users.some((user) => user.phone === profile.phone))
    throw new Error("Phone already registered");
  const now = new Date().toISOString();
  const user: StoredUser = {
    id: randomUUID(),
    phone: profile.phone,
    lastName: profile.lastName,
    firstName: profile.firstName,
    middleName: profile.middleName,
    dateOfBirth: profile.dateOfBirth,
    passwordHash: profile.password
      ? await hashPassword(profile.password)
      : null,
    teycaClientId: null,
    telegramChatId: profile.telegramChatId ?? null,
    telegramUsername: profile.telegramUsername ?? null,
    telegram2faEnabled: true,
    createdAt: now,
    updatedAt: now,
  };
  data.users.push(user);
  await persist(data);
  return user;
}

export async function updateUser(
  id: string,
  patch: Partial<
    Pick<
      StoredUser,
      | "teycaClientId"
      | "passwordHash"
      | "telegramChatId"
      | "telegramUsername"
      | "telegram2faEnabled"
      | "lastName"
      | "firstName"
      | "middleName"
    >
  >,
): Promise<StoredUser | undefined> {
  const data = await load();
  const user = data.users.find((item) => item.id === id);
  if (!user) return undefined;
  Object.assign(user, patch, { updatedAt: new Date().toISOString() });
  await persist(data);
  return user;
}

/** Пользователь по привязанному chat_id Telegram. */
export async function findUserByTelegramChatId(
  chatId: string,
): Promise<StoredUser | undefined> {
  const data = await load();
  return data.users.find((user) => user.telegramChatId === chatId);
}
