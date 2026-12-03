/**
 * Сезонная логика снегопада — чистые функции над календарём, без обращений
 * к DOM и окружению. Вызывается из плагина snowfall.client.ts и напрямую
 * из юнит-тестов (tests/snowfall-season.test.mjs). Часовой пояс сезона
 * фиксированный и не зависит от настроек посетителя: граница «1 декабря
 * 00:00 по Москве» наступает для всех одновременно, как абсолютное
 * мгновение.
 */

export interface SnowfallSeason {
  /** Месяц включения (1–12) и день включения, 00:00 по времени сезона. */
  startMonth: number;
  startDay: number;
  /**
   * Момент отключения — исключающая граница: при endDay = 15 снег 15 января
   * 00:00 уже выключен, последний день работы — 14 января.
   */
  endMonth: number;
  endDay: number;
  timeZone: string;
}

export type SnowfallMode = "auto" | "on" | "off";

/** «Настенное» время в поясе сезона. */
interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function wallClock(instant: number, timeZone: string): WallClock {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(timeZone, formatter);
  }
  const parts = formatter.formatToParts(new Date(instant));
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((part) => part.type === type)?.value);
  return {
    year: value("year"),
    month: value("month"),
    day: value("day"),
    hour: value("hour"),
    minute: value("minute"),
  };
}

/** Смещение пояса относительно UTC (восточнее — больше нуля) в мгновении. */
function zoneOffsetMs(instant: number, timeZone: string): number {
  const wall = wallClock(instant, timeZone);
  const asUtc = Date.UTC(
    wall.year,
    wall.month - 1,
    wall.day,
    wall.hour,
    wall.minute,
  );
  return asUtc - instant;
}

/**
 * Абсолютное мгновение для «настенной» даты 00:00 в поясе сезона
 * (границы сезона наступают в полночь). Двойной пересчёт смещения —
 * страховка на случай поясов с переходом на летнее время.
 */
export function zonedWallToInstant(
  year: number,
  month: number,
  day: number,
  timeZone: string,
): number {
  const guess = Date.UTC(year, month - 1, day);
  let instant = guess - zoneOffsetMs(guess, timeZone);
  instant = guess - zoneOffsetMs(instant, timeZone);
  return instant;
}

/** Активен ли сезон в указанное мгновение (по времени пояса сезона). */
export function snowfallSeasonActive(
  now: Date,
  season: SnowfallSeason,
): boolean {
  const wall = wallClock(now.getTime(), season.timeZone);
  const mark = wall.month * 100 + wall.day;
  const start = season.startMonth * 100 + season.startDay;
  const end = season.endMonth * 100 + season.endDay;
  // Окно «1 декабря — 15 января» переходит через Новый год (start > end).
  return start > end
    ? mark >= start || mark < end
    : mark >= start && mark < end;
}

/**
 * Мгновение следующей границы сезона (строго позже now): включение
 * (startDay 00:00) или отключение (endDay 00:00). Для планировщика
 * setTimeout в плагине.
 */
export function snowfallNextTransition(
  now: Date,
  season: SnowfallSeason,
): number | null {
  const wall = wallClock(now.getTime(), season.timeZone);
  const boundaries: number[] = [];
  // Два года подряд закрывают оба перехода: внутрисезонный (дек → янв)
  // и межсезонный (янв → дек следующего года).
  for (const shift of [0, 1]) {
    const year = wall.year + shift;
    boundaries.push(
      zonedWallToInstant(
        year,
        season.startMonth,
        season.startDay,
        season.timeZone,
      ),
      zonedWallToInstant(year, season.endMonth, season.endDay, season.timeZone),
    );
  }
  const instant = now.getTime();
  const future = boundaries.filter((boundary) => boundary > instant);
  return future.length > 0 ? Math.min(...future) : null;
}

/** Желаемое состояние снегопада: фиксированный режим поверх календаря. */
export function snowfallDesiredAt(
  now: Date,
  mode: SnowfallMode,
  season: SnowfallSeason,
): boolean {
  if (mode === "on") return true;
  if (mode === "off") return false;
  return snowfallSeasonActive(now, season);
}
