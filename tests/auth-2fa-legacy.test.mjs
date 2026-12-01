/* global process */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJiti } from "jiti";

// Отдельный процесс теста: users.json с легаси-записью (без полей 2FA)
// пишется ДО первой загрузки хранилища — load() обязан дополнить её
// значениями по умолчанию (пароль есть, Telegram не привязан, код при
// входе включён).
const legacyDir = await mkdtemp(join(tmpdir(), "prohook-legacy-"));
process.env.ACCOUNT_DATA_DIR = legacyDir;
const legacy = {
  version: 1,
  users: [
    {
      id: "legacy-1",
      phone: "79990000004",
      lastName: "Старая",
      firstName: "Запись",
      middleName: "",
      dateOfBirth: "1980-01-01",
      passwordHash: "$argon2id$fake",
      teycaClientId: null,
      createdAt: "2025-01-01T00:00:00.000Z",
      updatedAt: "2025-01-01T00:00:00.000Z",
    },
  ],
};
await writeFile(join(legacyDir, "users.json"), JSON.stringify(legacy), {
  mode: 0o600,
});

const jiti = createJiti(import.meta.url);
const userStore = await jiti.import("../server/services/user-store.ts");
const account = await jiti.import("../shared/utils/account.ts");

test("легаси-записи без полей 2FA получают значения по умолчанию", async () => {
  const loaded = await userStore.findUserByPhone("79990000004");
  assert.equal(loaded.telegramChatId, null);
  assert.equal(loaded.telegramUsername, null);
  assert.equal(loaded.telegram2faEnabled, true);
  assert.equal(loaded.passwordHash, "$argon2id$fake");

  const session = account.toSessionUser(loaded);
  assert.equal(session.hasPassword, true);
  assert.deepEqual(session.telegram2fa, {
    linked: false,
    enabled: true,
    username: null,
  });
});

after(async () => {
  await rm(legacyDir, { recursive: true, force: true });
});
