import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

/**
 * Журнал отправок SMS-кодов: запись на каждую попытку обращения к
 * провайдеру (успешную и нет). Питает три защиты: не больше N SMS на
 * номер за час (флуд/пампинг), глобальный суточный лимит сайта (бюджет)
 * и статистику доставки без персональных данных. Полный номер живёт
 * только в этом файле вне Git — как и users.json; в логи идёт маска.
 *
 * Записи старше 25 часов вычищаются при каждой записи.
 */

interface SmsSendRecord {
  /** Момент обращения к провайдеру, epoch ms. */
  at: number;
  /** Нормализованный номер 7XXXXXXXXXX. */
  phone: string;
  /** Провайдер принял сообщение (получен message_id). */
  ok: boolean;
}

interface SmsOtpFile {
  version: 1;
  sends: SmsSendRecord[];
}

const DATA_DIR = resolve(
  process.cwd(),
  process.env.ACCOUNT_DATA_DIR || ".data/account",
);
const FILE = resolve(DATA_DIR, "sms-otp.json");

/** Записи живут 25 часов: хватает и часового окна, и календарных суток. */
const RETENTION_MS = 25 * 60 * 60 * 1000;

let file: SmsOtpFile | undefined;
let queue: Promise<unknown> = Promise.resolve();

async function load(): Promise<SmsOtpFile> {
  if (file) return file;
  try {
    const parsed = JSON.parse(await readFile(FILE, "utf8")) as SmsOtpFile;
    file = Array.isArray(parsed.sends) ? parsed : { version: 1, sends: [] };
  } catch {
    file = { version: 1, sends: [] };
  }
  return file;
}

function persist(next: SmsOtpFile): Promise<void> {
  const run = async () => {
    await mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
    const temp = `${FILE}.${randomUUID()}.tmp`;
    await writeFile(temp, JSON.stringify(next), { mode: 0o600 });
    await rename(temp, FILE);
  };
  queue = queue.then(run, run);
  return queue as Promise<void>;
}

/**
 * Календарный день записи в Саратове (UTC+4, без перехода на летнее
 * время) как число — совпадающие значения лежат в одних сутках.
 */
function saratovDay(at: number): number {
  return Math.floor((at + 4 * 60 * 60 * 1000) / 86_400_000);
}

/** Отправки конкретного номера за окно windowMs до now. */
export async function countPhoneSends(
  phone: string,
  windowMs: number,
  now = Date.now(),
): Promise<number> {
  const data = await load();
  return data.sends.filter(
    (item) => item.phone === phone && now - item.at < windowMs,
  ).length;
}

/** Все отправки сайта за текущие календарные сутки (Саратов). */
export async function countDaySends(now = Date.now()): Promise<number> {
  const data = await load();
  const day = saratovDay(now);
  return data.sends.filter((item) => saratovDay(item.at) === day).length;
}

/** Запись попытки отправки + чистка протухших записей. */
export async function recordSmsSend(
  phone: string,
  ok: boolean,
  now = Date.now(),
): Promise<void> {
  const data = await load();
  data.sends.push({ at: now, phone, ok });
  data.sends = data.sends.filter((item) => now - item.at < RETENTION_MS);
  await persist(data);
}

/** Сводка для мониторинга: только счётчики, без номеров. */
export async function smsSendStats(
  now = Date.now(),
): Promise<{ hour: number; day: number; dayOk: number; dayFailed: number }> {
  const data = await load();
  const dayNumber = saratovDay(now);
  const day = data.sends.filter((item) => saratovDay(item.at) === dayNumber);
  return {
    hour: data.sends.filter((item) => now - item.at < 3_600_000).length,
    day: day.length,
    dayOk: day.filter((item) => item.ok).length,
    dayFailed: day.filter((item) => !item.ok).length,
  };
}
