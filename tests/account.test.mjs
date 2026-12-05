/* global process, Response */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

// Изолированный каталог данных на процесс тестов.
const dataDir = await mkdtemp(join(tmpdir(), "prohook-account-"));
process.env.ACCOUNT_DATA_DIR = dataDir;

const jiti = createJiti(import.meta.url);
const account = await jiti.import("../shared/utils/account.ts");
const {
  validateRegistration,
  validateLogin,
  normalizePhone,
  formatPhone,
  parseBirthDate,
  isAdult,
  pluralBonus,
  toSessionUser,
  passwordError,
  passwordConfirmError,
} = account;

const valid = {
  lastName: "Иванов",
  firstName: "Иван",
  middleName: "Иванович",
  dateOfBirth: "01.01.2000",
  phone: "+7 (999) 123-45-67",
  password: "secret123",
  passwordConfirm: "secret123",
  consent: true,
};

test("normalizePhone brings RU formats to 7XXXXXXXXXX", () => {
  assert.equal(normalizePhone("+7 (999) 123-45-67"), "79991234567");
  assert.equal(normalizePhone("89991234567"), "79991234567");
  assert.equal(normalizePhone("9991234567"), "79991234567");
  assert.equal(normalizePhone("+7 999 123 45 67"), "79991234567");
  assert.equal(normalizePhone("12345"), null);
  assert.equal(normalizePhone("+380991234567"), null);
  assert.equal(normalizePhone("8999123456"), null);
});

test("formatPhone renders normalized phone for display", () => {
  assert.equal(formatPhone("79991234567"), "+7 999 123-45-67");
});

test("parseBirthDate accepts DD.MM.YYYY and YYYY-MM-DD, rejects garbage", () => {
  assert.equal(parseBirthDate("01.01.2000"), "2000-01-01");
  assert.equal(parseBirthDate("2000-01-01"), "2000-01-01");
  assert.equal(parseBirthDate("31.02.2000"), null);
  assert.equal(parseBirthDate("00.01.2000"), null);
  assert.equal(parseBirthDate("01.01.1899"), null);
  assert.equal(parseBirthDate("2000-13-01"), null);
  assert.equal(parseBirthDate(""), null);
  assert.equal(parseBirthDate("2000/01/01"), null);
});

test("isAdult compares exact dates, not year difference", () => {
  assert.equal(isAdult("2008-10-05", "2026-10-05"), true);
  assert.equal(isAdult("2008-10-06", "2026-10-05"), false);
  assert.equal(isAdult("2000-01-01", "2026-10-05"), true);
  assert.equal(isAdult("2026-01-01", "2026-10-05"), false);
  assert.equal(isAdult("2008-02-29", "2026-02-28"), false);
  assert.equal(isAdult("2008-02-29", "2026-03-01"), true);
  assert.equal(isAdult("не-дата", "2026-10-05"), false);
});

test("registration validation: full pass with trimming", () => {
  const result = validateRegistration({
    ...valid,
    lastName: " Иванов ",
    firstName: "Иван",
  });
  assert.deepEqual(Object.keys(result.errors), []);
  assert.equal(result.valid, true);
  assert.equal(result.data.phone, "79991234567");
  assert.equal(result.data.dateOfBirth, "2000-01-01");
  assert.equal(result.data.lastName, "Иванов");
  // Регистрация без пароля (решение владельца 30.11.2026): парольных
  // полей в профиле больше нет.
  assert.equal("password" in result.data, false);
  assert.equal("passwordConfirm" in result.data, false);
});

test("registration validation rejects bad input", () => {
  for (const body of [
    null,
    [],
    {},
    { ...valid, lastName: "" },
    { ...valid, lastName: "   " },
    { ...valid, firstName: "Иван123" },
    { ...valid, middleName: "<script>" },
    { ...valid, phone: "12345" },
    { ...valid, phone: "" },
    { ...valid, dateOfBirth: "31.02.2000" },
    { ...valid, consent: false },
    { ...valid, consent: "true" },
  ]) {
    assert.equal(
      validateRegistration(body).valid,
      false,
      `expected invalid: ${JSON.stringify(body)}`,
    );
  }
  // Дата в будущем отклоняется без фиксированного today.
  const future = new Date();
  future.setUTCFullYear(future.getUTCFullYear() + 1);
  assert.equal(
    validateRegistration({
      ...valid,
      dateOfBirth: future.toISOString().slice(0, 10),
    }).errors.dateOfBirth,
    "Дата рождения не может быть в будущем.",
  );
});

test("password policy: восстановление пароля и легаси-вход", () => {
  assert.equal(passwordError("secret123"), undefined);
  assert.equal(
    passwordError(""),
    "Пароль должен содержать минимум 8 символов.",
  );
  assert.equal(
    passwordError("short"),
    "Пароль должен содержать минимум 8 символов.",
  );
  assert.equal(
    passwordError("        "),
    "Пароль не может состоять из пробелов.",
  );
  assert.equal(passwordError("x".repeat(129)), "Пароль: до 128 символов.");
  assert.equal(passwordConfirmError("secret123", ""), "Повторите пароль.");
  assert.equal(
    passwordConfirmError("secret123", "different"),
    "Пароли не совпадают.",
  );
  assert.equal(passwordConfirmError("secret123", "secret123"), undefined);
});

test("login validation normalizes phone", () => {
  const ok = validateLogin({ phone: "+7 (999) 123-45-67", password: "x" });
  assert.equal(ok.valid, true);
  assert.equal(ok.data.phone, "79991234567");
  assert.equal(validateLogin({ phone: "123", password: "x" }).valid, false);
  assert.equal(validateLogin({ phone: "79991234567" }).valid, false);
});

test("pluralBonus and toSessionUser shape", () => {
  assert.equal(pluralBonus(1), "бонус");
  assert.equal(pluralBonus(21), "бонус");
  assert.equal(pluralBonus(2), "бонуса");
  assert.equal(pluralBonus(1250), "бонусов");
  // «Ровно 17 лет сегодня»: дата считается динамически, чтобы тест не
  // протухал по календарю (раньше была константой 2008-10-06).
  const today = new Date().toISOString().slice(0, 10);
  const [year, month, day] = today.split("-");
  const minorDob = `${Number(year) - 17}-${month}-${day}`;
  const session = toSessionUser({
    id: "u1",
    phone: "79991234567",
    lastName: "Иванов",
    firstName: "Иван",
    middleName: "Иванович",
    dateOfBirth: minorDob,
    teycaClientId: null,
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(session.isAdult, false);
  assert.equal(session.canViewProductImages, false);
  assert.equal(session.teycaLinked, false);
  assert.equal("passwordHash" in session, false);
  // Двухфакторка в клиентской форме: запись без полей — значения по
  // умолчанию (без пароля, без привязки, код при входе включён).
  assert.equal(session.hasPassword, false);
  assert.deepEqual(session.telegram2fa, {
    linked: false,
    enabled: true,
    username: null,
  });
  // Привязанный аккаунт с паролем: linked + username попадают в форму.
  const linked = toSessionUser({
    id: "u2",
    phone: "79991234567",
    lastName: "Иванов",
    firstName: "Иван",
    middleName: "Иванович",
    dateOfBirth: "2000-01-01",
    teycaClientId: null,
    passwordHash: "$argon2id$…",
    telegramChatId: "6939112736",
    telegramUsername: "prohook_user",
    telegram2faEnabled: false,
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  assert.equal(linked.hasPassword, true);
  assert.deepEqual(linked.telegram2fa, {
    linked: true,
    enabled: false,
    username: "prohook_user",
  });
});

// ---- хранилища пользователей и сессий ----------------------------------

const userStore = await jiti.import("../server/services/user-store.ts");
const sessionStore = await jiti.import("../server/services/session-store.ts");

test("user store: hash+verify, unique phone, update teyca link", async () => {
  const created = await userStore.createUser({
    phone: "79991234567",
    lastName: "Иванов",
    firstName: "Иван",
    middleName: "Иванович",
    dateOfBirth: "2000-01-01",
    password: "secret123",
  });
  assert.ok(created.passwordHash.startsWith("$argon2id$"));
  assert.equal(created.teycaClientId, null);
  assert.notEqual(created.passwordHash, "secret123");

  assert.equal(
    (await userStore.findUserByPhone("79991234567"))?.id,
    created.id,
  );
  await assert.rejects(
    userStore.createUser({
      phone: "79991234567",
      lastName: "Пётр",
      firstName: "Петров",
      middleName: "Петрович",
      dateOfBirth: "1990-05-05",
      password: "another123",
    }),
    /Phone already registered/,
  );

  assert.equal(
    await userStore.verifyPassword(created.passwordHash, "secret123"),
    true,
  );
  assert.equal(
    await userStore.verifyPassword(created.passwordHash, "wrong1234"),
    false,
  );
  // Файл не содержит пароль в открытом виде.
  const raw = await readFile(join(dataDir, "users.json"), "utf8");
  assert.ok(!raw.includes("secret123"));

  const updated = await userStore.updateUser(created.id, {
    teycaClientId: "teyca-42",
  });
  assert.equal(updated?.teycaClientId, "teyca-42");
  assert.equal((await userStore.findUserByTeycaId("teyca-42"))?.id, created.id);
});

test("session store: token hashed on disk, expires, deleted", async () => {
  const userId = "user-1";
  const token = await sessionStore.createSession(userId);
  assert.match(token, /^[a-f0-9]{64}$/);
  const stored = await sessionStore.getSession(token);
  assert.equal(stored?.userId, userId);
  // На диске нет самого токена — только SHA-256.
  const raw = await readFile(join(dataDir, "sessions.json"), "utf8");
  assert.ok(!raw.includes(token));
  assert.ok(raw.includes(userId));
  await sessionStore.deleteSession(token);
  assert.equal(await sessionStore.getSession(token), undefined);
  assert.equal(await sessionStore.getSession("nope"), undefined);
});

// ---- Loyalty service («Лоя», замена Тейки): стабы fetch ------------------

const loyalty = await jiti.import("../server/services/loyalty.ts");

test("loyalty: not configured without token", async () => {
  delete process.env.LOYALTY_API_TOKEN;
  assert.equal(loyalty.isLoyaltyConfigured(), false);
  const result = await loyalty.getLoyaltySummaryByPhone("79876543211");
  assert.deepEqual(result, { ok: false, reason: "not-configured" });
});

test("loyalty: balance by phone with full progress, token header set", async () => {
  process.env.LOYALTY_API_TOKEN = "test-service-token";
  process.env.LOYALTY_API_URL = "https://loyalty.example";
  const summary = await loyalty.getLoyaltySummaryByPhone(
    "79876543211",
    async (url, init) => {
      assert.equal(
        url,
        "https://loyalty.example/v1/integrations/website/balance?tenantSlug=prohook&phone=79876543211",
      );
      assert.equal(init?.headers?.["X-Service-Token"], "test-service-token");
      return new Response(
        JSON.stringify({
          balancePoints: 1250,
          status: "active",
          memberStatus: "active",
          progress: {
            tier: { key: "insider", name: "Свой" },
            cashback: { percent: 5, nextStepProgress: 0.4 },
            expiry: [
              {
                earnedPeriod: "2026-12",
                points: 300,
                expiresAt: "2027-01-01T00:00:00.000Z",
              },
            ],
          },
          program: {
            name: "Лоя",
            earnRateRoublesToPoint: 33.3,
            spendRatePointsToRouble: 1,
            maxPaidRatePercents: 100,
            earnWhileRedeeming: false,
          },
        }),
      );
    },
  );
  assert.deepEqual(summary, {
    ok: true,
    value: {
      balance: 1250,
      accountStatus: "active",
      memberStatus: "active",
      tierKey: "insider",
      loyaltyLevel: "Свой",
      cashbackPercent: 5,
      nextStepProgress: 0.4,
      expiring: { points: 300, expiresAt: "2027-01-01T00:00:00.000Z" },
      program: {
        name: "Лоя",
        earnRateRoublesToPoint: 33.3,
        spendRatePointsToRouble: 1,
        maxPaidRatePercents: 100,
        earnWhileRedeeming: false,
      },
    },
  });
  delete process.env.LOYALTY_API_URL;
  delete process.env.LOYALTY_API_TOKEN;
});

test("loyalty: history maps ledger items, 404 means unlinked", async () => {
  process.env.LOYALTY_API_TOKEN = "test-service-token";
  process.env.LOYALTY_API_URL = "https://loyalty.example";
  const history = await loyalty.getLoyaltyHistoryByPhone(
    "79876543211",
    5,
    async (url, init) => {
      assert.equal(
        url,
        "https://loyalty.example/v1/integrations/website/history?tenantSlug=prohook&phone=79876543211&limit=5",
      );
      assert.equal(init?.headers?.["X-Service-Token"], "test-service-token");
      return new Response(
        JSON.stringify({
          items: [
            {
              id: "e1",
              entryType: "accrual",
              points: 150,
              balanceAfter: 1250,
              createdAt: "2026-12-01T10:00:00.000Z",
              reason: null,
            },
          ],
        }),
      );
    },
  );
  assert.deepEqual(history, {
    ok: true,
    value: [
      {
        id: "e1",
        entryType: "accrual",
        points: 150,
        balanceAfter: 1250,
        createdAt: "2026-12-01T10:00:00.000Z",
        reason: null,
      },
    ],
  });
  const missing = await loyalty.getLoyaltyHistoryByPhone(
    "79876543211",
    5,
    async () => new Response("Member not found", { status: 404 }),
  );
  assert.deepEqual(missing, { ok: true, value: null });
  delete process.env.LOYALTY_API_URL;
  delete process.env.LOYALTY_API_TOKEN;
});

test("loyalty: 404 means unlinked (no member yet), not a failure", async () => {
  process.env.LOYALTY_API_TOKEN = "test-service-token";
  const missing = await loyalty.getLoyaltySummaryByPhone(
    "79876543211",
    async () => new Response("Member not found", { status: 404 }),
  );
  assert.deepEqual(missing, { ok: true, value: null });
  delete process.env.LOYALTY_API_TOKEN;
});

test("loyalty: network failure maps to unavailable, token never thrown", async () => {
  process.env.LOYALTY_API_TOKEN = "test-service-token";
  const failed = await loyalty.getLoyaltySummaryByPhone(
    "79876543211",
    async () => new Response("boom", { status: 500 }),
  );
  assert.deepEqual(failed, { ok: false, reason: "unavailable" });
  delete process.env.LOYALTY_API_TOKEN;
});

// ---- rate limit ---------------------------------------------------------

const rateLimit = await jiti.import("../server/utils/auth-rate-limit.ts");

test("register rate limit: 5 per 15 minutes per ip", () => {
  for (let i = 0; i < 5; i++)
    assert.equal(rateLimit.allowRegister("ip-reg", 1000), true);
  assert.equal(rateLimit.allowRegister("ip-reg", 1000), false);
  assert.equal(rateLimit.allowRegister("ip-reg", 901001), true);
});

test("login rate limit: 10 per window per ip and per phone", () => {
  for (let i = 0; i < 10; i++)
    assert.equal(rateLimit.allowLogin("ip-login", "70000000001", 2000), true);
  assert.equal(rateLimit.allowLogin("ip-login", "70000000001", 2000), false);
  // Тот же ip с новым телефоном тоже заблокирован по ip-бакету.
  assert.equal(rateLimit.allowLogin("ip-login", "70000000002", 2000), false);
  // Другой ip с исчерпанным телефоном заблокирован по телефонному бакету.
  assert.equal(rateLimit.allowLogin("ip-other", "70000000001", 2000), false);
  assert.equal(rateLimit.allowLogin("ip-other", "70000000002", 902001), true);
});

test("cleanup of temp account data dir", async () => {
  await rm(dataDir, { recursive: true, force: true });
});
