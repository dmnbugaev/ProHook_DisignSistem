import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  snowfallDesiredAt,
  snowfallNextTransition,
  snowfallSeasonActive,
  zonedWallToInstant,
} = await jiti.import("../app/utils/snowfall/season.ts");
const { SNOWFALL } = await jiti.import("../app/utils/snowfall/config.ts");

// Москва = UTC+3 круглый год: «настенные» даты сезона переводятся в
// абсолютные мгновения простым сдвигом на три часа. Это независимый от
// Intl ориентир — мгновения абсолютны, часовой пояс машины не влияет.
const msk = (year, month, day, hour, minute = 0) =>
  new Date(Date.UTC(year, month - 1, day, hour - 3, minute));

const season = {
  startMonth: 12,
  startDay: 1,
  endMonth: 1,
  endDay: 15,
  timeZone: "Europe/Moscow",
};

test("конфиг: сезон 1 декабря — 15 января по Москве, режим auto, ассеты на месте", () => {
  assert.deepEqual(SNOWFALL.season, season);
  assert.equal(SNOWFALL.mode, "auto");
  for (const image of SNOWFALL.images) {
    assert.ok(
      existsSync(new URL(`../public${image}`, import.meta.url).pathname),
      `нет файла ${image}`,
    );
  }
});

test("30 ноября 23:59 — выключено, следующая граница — включение 1 декабря", () => {
  const beforeStart = msk(2026, 11, 30, 23, 59);
  assert.equal(snowfallSeasonActive(beforeStart, season), false);
  assert.equal(
    snowfallNextTransition(beforeStart, season),
    msk(2026, 12, 1, 0).getTime(),
  );
});

test("1 декабря 00:00 — включено, следующая граница — отключение 15 января", () => {
  const start = msk(2026, 12, 1, 0);
  assert.equal(snowfallSeasonActive(start, season), true);
  assert.equal(
    snowfallNextTransition(start, season),
    msk(2027, 1, 15, 0).getTime(),
  );
});

test("31 декабря и 1 января — включено, окно переходит через Новый год", () => {
  assert.equal(snowfallSeasonActive(msk(2026, 12, 31, 23, 30), season), true);
  const newYear = msk(2027, 1, 1, 0);
  assert.equal(snowfallSeasonActive(newYear, season), true);
  assert.equal(
    snowfallNextTransition(newYear, season),
    msk(2027, 1, 15, 0).getTime(),
  );
});

test("последний день — 14 января: 23:59 включено, 15 января 00:00 выключено", () => {
  const lastMinute = msk(2027, 1, 14, 23, 59);
  assert.equal(snowfallSeasonActive(lastMinute, season), true);
  assert.equal(
    snowfallNextTransition(lastMinute, season),
    msk(2027, 1, 15, 0).getTime(),
  );
  const off = msk(2027, 1, 15, 0);
  assert.equal(snowfallSeasonActive(off, season), false);
  assert.equal(
    snowfallNextTransition(off, season),
    msk(2027, 12, 1, 0).getTime(),
  );
});

test("цикл повторяется каждый год", () => {
  assert.equal(snowfallSeasonActive(msk(2027, 11, 30, 23, 59), season), false);
  assert.equal(snowfallSeasonActive(msk(2027, 12, 1, 0), season), true);
  assert.equal(snowfallSeasonActive(msk(2028, 1, 14, 23, 59), season), true);
  assert.equal(snowfallSeasonActive(msk(2028, 1, 15, 0), season), false);
  assert.equal(
    snowfallNextTransition(msk(2028, 1, 15, 0), season),
    msk(2028, 12, 1, 0).getTime(),
  );
});

test("вне сезона (июль) следующая граница — ближайшее 1 декабря", () => {
  const july = msk(2027, 7, 15, 12);
  assert.equal(snowfallSeasonActive(july, season), false);
  assert.equal(
    snowfallNextTransition(july, season),
    msk(2027, 12, 1, 0).getTime(),
  );
});

test("границы сезона — 21:00 UTC накануне (Москва = UTC+3)", () => {
  assert.equal(
    zonedWallToInstant(2026, 12, 1, season.timeZone),
    Date.UTC(2026, 10, 30, 21), // 30 ноября 21:00 UTC
  );
  assert.equal(
    zonedWallToInstant(2027, 1, 15, season.timeZone),
    Date.UTC(2027, 0, 14, 21), // 14 января 21:00 UTC
  );
});

test("режимы on/off поверх календаря", () => {
  const december = msk(2026, 12, 5, 12);
  const july = msk(2027, 7, 15, 12);
  assert.equal(snowfallDesiredAt(july, "on", season), true);
  assert.equal(snowfallDesiredAt(december, "off", season), false);
  assert.equal(snowfallDesiredAt(december, "auto", season), true);
  assert.equal(snowfallDesiredAt(july, "auto", season), false);
});

test("на границе следующая граница — противоположная, не текущая", () => {
  const atStart = msk(2026, 12, 1, 0);
  assert.equal(
    snowfallNextTransition(atStart, season),
    msk(2027, 1, 15, 0).getTime(),
  );
  const atEnd = msk(2027, 1, 15, 0);
  assert.equal(
    snowfallNextTransition(atEnd, season),
    msk(2027, 12, 1, 0).getTime(),
  );
});
