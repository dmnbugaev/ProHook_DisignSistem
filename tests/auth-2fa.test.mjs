/* global process, Response */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

// Изолированный каталог данных на процесс тестов.
const dataDir = await mkdtemp(join(tmpdir(), "prohook-2fa-"));
process.env.ACCOUNT_DATA_DIR = dataDir;

const jiti = createJiti(import.meta.url);
const challenges = await jiti.import(
  "../server/services/auth-challenge-store.ts",
);
const twoFa = await jiti.import("../server/services/telegram-2fa.ts");
const userStore = await jiti.import("../server/services/user-store.ts");
const sessionStore = await jiti.import("../server/services/session-store.ts");

// ---- telegram-2fa: хеши, фиксированный тест-код, отправка ---------------

test("hashAuthSecret/verifyAuthSecret: сверка за постоянное время", () => {
  const hash = twoFa.hashAuthSecret("123456");
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.equal(twoFa.verifyAuthSecret("123456", hash), true);
  assert.equal(twoFa.verifyAuthSecret("123457", hash), false);
  assert.equal(twoFa.verifyAuthSecret("", hash), false);
});

test("fixedTestAuthCode действует только при TELEGRAM_SILENT=1", () => {
  const savedSilent = process.env.TELEGRAM_SILENT;
  const savedCode = process.env.AUTH_TEST_FIXED_CODE;
  delete process.env.TELEGRAM_SILENT;
  process.env.AUTH_TEST_FIXED_CODE = "123456";
  // Без silence фиксированного кода нет — прод-сервер его получить не может.
  assert.equal(twoFa.fixedTestAuthCode(), null);
  process.env.TELEGRAM_SILENT = "1";
  assert.equal(twoFa.fixedTestAuthCode(), "123456");
  process.env.AUTH_TEST_FIXED_CODE = "abc";
  assert.equal(twoFa.fixedTestAuthCode(), null);
  delete process.env.AUTH_TEST_FIXED_CODE;
  assert.equal(twoFa.fixedTestAuthCode(), null);
  if (savedSilent === undefined) delete process.env.TELEGRAM_SILENT;
  else process.env.TELEGRAM_SILENT = savedSilent;
  if (savedCode === undefined) delete process.env.AUTH_TEST_FIXED_CODE;
  else process.env.AUTH_TEST_FIXED_CODE = savedCode;
});

function fakeFetch(body, init = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return new Response(JSON.stringify(body), {
      status: init.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetchImpl, calls };
}

test("sendTelegramAuthText: отправка, фатальные ошибки, silence", async () => {
  const savedSilent = process.env.TELEGRAM_SILENT;
  const savedToken = process.env.TELEGRAM_APP_BOT_TOKEN;
  delete process.env.TELEGRAM_SILENT;
  process.env.TELEGRAM_APP_BOT_TOKEN = "test-token";

  const ok = fakeFetch({ ok: true, result: { message_id: 42 } });
  let result = await twoFa.sendTelegramAuthText(
    "6939112736",
    "Код: 123456",
    ok.fetchImpl,
  );
  assert.deepEqual(result, { delivered: true, fatal: false, silenced: false });
  assert.match(
    ok.calls[0].url,
    /^https:\/\/api\.telegram\.org\/bottest-token\/sendMessage$/,
  );
  const sent = JSON.parse(ok.calls[0].options.body);
  assert.equal(sent.chat_id, "6939112736");
  assert.ok(sent.link_preview_options.is_disabled);

  // Бот заблокирован / чат не открыт: фатальная ошибка — ретраить бессмысленно.
  const forbidden = fakeFetch({
    ok: false,
    error_code: 403,
    description: "Forbidden: bot was blocked by the user",
  });
  result = await twoFa.sendTelegramAuthText("1", "x", forbidden.fetchImpl);
  assert.equal(result.delivered, false);
  assert.equal(result.fatal, true);

  // Временная ошибка: не фатальная.
  const serverError = fakeFetch({
    ok: false,
    error_code: 500,
    description: "Internal Server",
  });
  result = await twoFa.sendTelegramAuthText("1", "x", serverError.fetchImpl);
  assert.equal(result.fatal, false);

  // Silence (e2e): отправка заглушена, сеть не дёргается.
  process.env.TELEGRAM_SILENT = "1";
  const silenced = fakeFetch({ ok: true, result: { message_id: 1 } });
  result = await twoFa.sendTelegramAuthText("1", "x", silenced.fetchImpl);
  assert.deepEqual(result, { delivered: false, fatal: false, silenced: true });
  assert.equal(silenced.calls.length, 0);

  // Без токена — явная «не настроено».
  delete process.env.TELEGRAM_SILENT;
  delete process.env.TELEGRAM_APP_BOT_TOKEN;
  result = await twoFa.sendTelegramAuthText("1", "x", ok.fetchImpl);
  assert.equal(result.delivered, false);
  assert.equal(result.description, "Telegram not configured");

  if (savedSilent === undefined) delete process.env.TELEGRAM_SILENT;
  else process.env.TELEGRAM_SILENT = savedSilent;
  if (savedToken === undefined) delete process.env.TELEGRAM_APP_BOT_TOKEN;
  else process.env.TELEGRAM_APP_BOT_TOKEN = savedToken;
});

test("deep-link: токен безопасен в URL, username очищается", () => {
  const link = twoFa.telegramLinkDeepLink("AbC-_123");
  assert.equal(link, "https://t.me/prohook_app_bot?start=link-AbC-_123");
  assert.equal(twoFa.sanitizeTelegramUsername("@ivan_p"), "ivan_p");
  assert.equal(twoFa.sanitizeTelegramUsername("bad name"), null);
  assert.equal(twoFa.sanitizeTelegramUsername(42), null);
});

// ---- хранилище челленджей ------------------------------------------------

test("кодовый челлендж: один активный на пользователя, попытки, повтор", async () => {
  const hash = twoFa.hashAuthSecret("654321");
  const first = await challenges.createCodeChallenge(
    "login-code",
    "user-1",
    hash,
  );
  assert.equal(first.attempts, 0);
  assert.equal(first.resends, 0);
  // Повторное создание гасит прежний челлендж того же вида.
  const second = await challenges.createCodeChallenge(
    "login-code",
    "user-1",
    hash,
  );
  assert.equal(await challenges.findChallenge(first.id), undefined);
  assert.ok(await challenges.findChallenge(second.id));

  // Чужой вид (reset-code) не мешает login-code.
  const reset = await challenges.createCodeChallenge(
    "reset-code",
    "user-1",
    hash,
  );
  assert.ok(await challenges.findChallenge(second.id));

  // Неудачные попытки учитываются; успех закрывает челлендж.
  await challenges.recordVerifyAttempt(second.id);
  const after = await challenges.findChallenge(second.id);
  assert.equal(after.attempts, 1);
  await challenges.consumeChallenge(second.id);
  assert.equal(await challenges.findChallenge(second.id), undefined);
  assert.ok(await challenges.findChallenge(reset.id));

  // Resend меняет хеш кода и счётчик (plaintext в хранилище не живёт).
  const newHash = twoFa.hashAuthSecret("111111");
  const updated = await challenges.recordResend(reset.id, newHash);
  assert.equal(updated.resends, 1);
  assert.equal(updated.secretHash, newHash);
  assert.equal(twoFa.verifyAuthSecret("111111", updated.secretHash), true);
  const raw = await readFile(join(dataDir, "auth-challenges.json"), "utf8");
  assert.ok(!raw.includes("111111"));
  await challenges.deleteChallenge(reset.id);
});

test("deep-link челленджи: link по userId, register по профилю", async () => {
  const tokenHash = twoFa.hashAuthSecret("link-token-000000000001");
  const link = await challenges.createLinkChallenge("link", tokenHash, {
    userId: "user-9",
  });
  const found = await challenges.findChallengeBySecret("link", tokenHash);
  assert.equal(found.id, link.id);
  assert.equal(found.userId, "user-9");

  const registerHash = twoFa.hashAuthSecret("register-token-000000001");
  const register = await challenges.createLinkChallenge(
    "register",
    registerHash,
    {
      profile: {
        lastName: "Иванов",
        firstName: "Иван",
        middleName: "Иванович",
        dateOfBirth: "2000-01-01",
        phone: "79990000001",
        consent: true,
      },
    },
  );
  assert.equal(
    (await challenges.findChallengeBySecret("register", registerHash)).id,
    register.id,
  );
  // Создание гасит прежний link-запрос того же пользователя.
  const link2 = await challenges.createLinkChallenge(
    "link",
    twoFa.hashAuthSecret("another-token-00000002"),
    { userId: "user-9" },
  );
  assert.equal(await challenges.findChallenge(link.id), undefined);

  await challenges.attachChatToChallenge(link2.id, "6939112736");
  assert.equal((await challenges.findChallenge(link2.id)).chatId, "6939112736");
  await challenges.attachUserToChallenge(register.id, "created-user");
  assert.equal(
    (await challenges.findChallenge(register.id)).userId,
    "created-user",
  );
  await challenges.deleteChallenge(link2.id);
  await challenges.deleteChallenge(register.id);
});

// ---- пользователи: passwordless, привязка, легаси-backfill ---------------

test("user store: passwordless-аккаунт и поиск по chat_id", async () => {
  const created = await userStore.createUser({
    phone: "79990000002",
    lastName: "Петрова",
    firstName: "Анна",
    middleName: "",
    dateOfBirth: "1995-03-05",
    telegramChatId: "6939112736",
    telegramUsername: "anna_p",
  });
  assert.equal(created.passwordHash, null);
  assert.equal(created.telegramChatId, "6939112736");
  assert.equal(created.telegramUsername, "anna_p");
  assert.equal(created.telegram2faEnabled, true);
  assert.equal(
    (await userStore.findUserByTelegramChatId("6939112736"))?.id,
    created.id,
  );

  const updated = await userStore.updateUser(created.id, {
    telegram2faEnabled: false,
  });
  assert.equal(updated.telegram2faEnabled, false);
  const unlinked = await userStore.updateUser(created.id, {
    telegramChatId: null,
    telegramUsername: null,
  });
  assert.equal(unlinked.telegramChatId, null);
  assert.equal(
    await userStore.findUserByTelegramChatId("6939112736"),
    undefined,
  );
});

test("deleteUserSessions снимает все сессии пользователя", async () => {
  const user = await userStore.createUser({
    phone: "79990000003",
    lastName: "Сидоров",
    firstName: "Олег",
    middleName: "",
    dateOfBirth: "1990-01-01",
    password: "secret123",
  });
  const token1 = await sessionStore.createSession(user.id);
  const token2 = await sessionStore.createSession(user.id);
  assert.ok(await sessionStore.getSession(token1));
  assert.ok(await sessionStore.getSession(token2));
  await sessionStore.deleteUserSessions(user.id);
  assert.equal(await sessionStore.getSession(token1), undefined);
  assert.equal(await sessionStore.getSession(token2), undefined);
});
