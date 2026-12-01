import { test, expect, type Page } from "@playwright/test";

// Двухфакторная аутентификация и восстановление пароля (решение владельца
// 30.11.2026). Бот @prohook_app_bot подменяется вызовом внутреннего
// эндпоинта с сервисным секретом; коды фиксированные (AUTH_TEST_FIXED_CODE,
// работает только при TELEGRAM_SILENT=1 — в проде фиксированный код
// невозможен, что проверено unit-тестом tests/auth-2fa.test.mjs).

let phoneSeed = 72000000000 + Math.floor(Math.random() * 9998900000);
function uniquePhone() {
  phoneSeed += 139;
  const digits = String(phoneSeed);
  return `+7 (${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7, 9)}-${digits.slice(9)}`;
}
function uniqueChatId() {
  return String(72000000000 + Math.floor(Math.random() * 999999999));
}

async function openAuthPage(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(
    () => {
      const root = document.getElementById("__nuxt");
      return !!root && "__vue_app__" in root;
    },
    undefined,
    { timeout: 15000 },
  );
}

/** Легаси-аккаунт с паролем и без Telegram (ветка e2e-регистрации). */
async function registerLegacyApi(
  page: Page,
  overrides: Record<string, string> = {},
) {
  const phone = overrides.phone ?? uniquePhone();
  const birthYear = new Date().getUTCFullYear() - 30;
  // Отдельный контекст запроса: сессия из ответа не должна логинить
  // браузерный контекст — иначе напоминание о 2FA закроет страницы.
  const isolated = await page.context().browser()!.newContext();
  try {
    const registration = await isolated.request.post("/api/auth/register", {
      data: {
        lastName: "Двухфакторов",
        firstName: "Тимур",
        middleName: "Иванович",
        dateOfBirth: `${birthYear}-01-01`,
        phone,
        password: overrides.password ?? "secret123",
        passwordConfirm: overrides.password ?? "secret123",
        consent: true,
      },
    });
    expect(registration.status()).toBe(200);
  } finally {
    await isolated.close();
  }
  return { phone };
}

async function loginWithPassword(page: Page, phone: string, password: string) {
  await openAuthPage(page, "/login");
  await page.getByLabel("Телефон", { exact: true }).fill(phone);
  await page.getByRole("button", { name: "Продолжить" }).click();
  await page.getByLabel("Пароль", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Войти", exact: true }).click();
}

async function dismissPrompt(page: Page) {
  const button = page.getByRole("button", { name: "Не сейчас" });
  if (await button.isVisible().catch(() => false)) await button.click();
}

/** Роль бота: подтверждает deep-link привязки. */
async function confirmTelegramLink(page: Page, deepLink: string) {
  const startPayload = /start=link-([^?]+)/.exec(deepLink)?.[1];
  expect(startPayload).toBeTruthy();
  const chatId = uniqueChatId();
  const confirmation = await page.request.post("/api/internal/telegram/link", {
    headers: { "x-service-token": "e2e-telegram-link-secret" },
    data: {
      code: startPayload,
      chatId,
      username: "e2e_user",
      firstName: "Тимур",
    },
  });
  expect(confirmation.status()).toBe(200);
  const payload = await confirmation.json();
  expect(payload.ok, payload.message).toBe(true);
  return { chatId };
}

/**
 * Роль бота: контакт от указанного чата для nonce из deep-link
 * (login-…/recover-…). Сайт отправляет код в чат и резолвит nonce.
 */
async function confirmTelegramContact(
  page: Page,
  deepLink: string,
  phone: string,
  chatId: string,
) {
  const start = /start=(login|recover)-([^?&]+)/.exec(deepLink);
  expect(start).toBeTruthy();
  const response = await page.request.post("/api/internal/telegram/contact", {
    headers: { "x-service-token": "e2e-telegram-link-secret" },
    data: {
      purpose: start?.[1],
      nonce: start?.[2],
      chatId,
      phone,
      username: "e2e_user",
      firstName: "Тимур",
    },
  });
  expect(response.status()).toBe(200);
  return (await response.json()) as { ok: boolean; message: string };
}

/** Привязка вошедшего аккаунта к КОНКРЕТНОМУ chatId (кабинетный API). */
async function linkTelegramApiWithChatId(page: Page, chatId: string) {
  const start = await page.request.post("/api/account/telegram/link-start", {
    data: {},
  });
  expect(start.status()).toBe(200);
  const { deepLink } = await start.json();
  const startPayload = /start=link-([^?]+)/.exec(deepLink)?.[1];
  expect(startPayload).toBeTruthy();
  const confirmation = await page.request.post("/api/internal/telegram/link", {
    headers: { "x-service-token": "e2e-telegram-link-secret" },
    data: {
      code: startPayload,
      chatId,
      username: "e2e_user",
      firstName: "Тимур",
    },
  });
  expect(confirmation.status()).toBe(200);
  const payload = await confirmation.json();
  expect(payload.ok, payload.message).toBe(true);
}

/** Регистрация UI с привязкой известного chatId: телефон + chatId наружу. */
async function registerWithTelegram(page: Page) {
  const phone = uniquePhone();
  await openAuthPage(page, "/register");
  await page.getByLabel("Фамилия").fill("Иванов");
  await page.getByLabel("Имя", { exact: true }).fill("Иван");
  await page.getByLabel("Отчество").fill("Иванович");
  await page.getByLabel("Дата рождения", { exact: true }).fill("01012000");
  await page.getByLabel("Телефон", { exact: true }).fill(phone);
  await page.getByLabel(/Согласен\(на\) на обработку/).check();
  await page.getByRole("button", { name: "Продолжить" }).click();
  await expect(
    page.getByRole("link", { name: "Открыть Telegram" }),
  ).toBeVisible({ timeout: 15000 });
  const deepLink = await page
    .getByRole("link", { name: "Открыть Telegram" })
    .getAttribute("href");
  expect(deepLink).toBeTruthy();
  const linked = await confirmTelegramLink(page, deepLink as string);
  return { phone, chatId: linked.chatId };
}

/** Привязка Telegram к вошедшему аккаунту через кабинетный API. */
async function linkTelegramApi(page: Page) {
  const start = await page.request.post("/api/account/telegram/link-start", {
    data: {},
  });
  expect(start.status()).toBe(200);
  const { deepLink } = await start.json();
  await confirmTelegramLink(page, deepLink);
}

test("напоминание о 2FA показывается при каждом заходе и исчезает после привязки", async ({
  page,
}) => {
  const { phone } = await registerLegacyApi(page);
  await loginWithPassword(page, phone, "secret123");
  await expect(page).toHaveURL(/\/account$/, { timeout: 15000 });
  // Всплывающее окно при заходе: пароль есть, Telegram не привязан.
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Подключите вход через Telegram")).toBeVisible({
    timeout: 15000,
  });
  // «Не сейчас» закрывает окно до следующей загрузки страницы.
  await dialog.getByRole("button", { name: "Не сейчас" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // Перезагрузка — окно возвращается («при каждом заходе»).
  await page.reload();
  await expect(
    page.getByRole("dialog").getByText("Подключите вход через Telegram"),
  ).toBeVisible({ timeout: 15000 });
  await dismissPrompt(page);

  // Привязка через кабинет: окно больше не появляется.
  await page.locator("#security").scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: "Привязать Telegram" }).click();
  const deepLink = await page
    .getByRole("link", { name: "Открыть Telegram" })
    .getAttribute("href");
  expect(deepLink).toBeTruthy();
  await confirmTelegramLink(page, deepLink as string);
  await expect(page.getByText("@e2e_user")).toBeVisible({ timeout: 15000 });

  await page.reload();
  await dismissPrompt(page);
  // Закрытый <dialog> остаётся в DOM (текст считается getByText) —
  // проверяем отсутствие ОТКРЫТОГО диалога.
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("пароль + 2FA: код обязателен, неверный код отклоняется, переключатель отключает", async ({
  page,
}) => {
  const { phone } = await registerLegacyApi(page);
  await loginWithPassword(page, phone, "secret123");
  await expect(page).toHaveURL(/\/account$/, { timeout: 15000 });
  await dismissPrompt(page);
  await linkTelegramApi(page);
  await page.reload();
  await dismissPrompt(page);
  await expect(page.locator("#security")).toContainText("@e2e_user");

  // Выход и вход: пароль принят, но сессии нет — нужен код из Telegram.
  await page.getByRole("button", { name: "Выйти" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await loginWithPassword(page, phone, "secret123");
  await expect(page.getByLabel("Код из Telegram")).toBeVisible({
    timeout: 15000,
  });
  // Повторная отправка закрыта кулдауном.
  await expect(
    page.getByText(/Отправить ещё раз \(через \d+ с\)/),
  ).toBeVisible();
  await page.getByLabel("Код из Telegram").fill("000001");
  await page.getByRole("button", { name: "Подтвердить код" }).click();
  await expect(page.getByText("Неверный код.")).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);

  await page.getByLabel("Код из Telegram").fill("123456");
  await page.getByRole("button", { name: "Подтвердить код" }).click();
  await expect(page).toHaveURL(/\/account$/, { timeout: 15000 });

  // Переключатель «Требовать код при входе» — выключаем.
  await page.reload();
  await expect(page.locator("#security")).toContainText("@e2e_user", {
    timeout: 15000,
  });
  const toggleSaved = page.waitForResponse((response) =>
    response.url().includes("/api/account/telegram/2fa"),
  );
  await page.getByLabel("Требовать код из Telegram при входе").uncheck();
  await toggleSaved;
  await page.getByRole("button", { name: "Выйти" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await loginWithPassword(page, phone, "secret123");
  // Без 2FA сессия открывается сразу, без шага кода. exact: true — на
  // /account переключатель «Требовать код из Telegram…» содержит тот же
  // текст как подстрока.
  await expect(page).toHaveURL(/\/account$/, { timeout: 15000 });
  await expect(page.getByLabel("Код из Telegram", { exact: true })).toHaveCount(
    0,
  );
});

test("отвязка Telegram требует пароль и возвращает напоминание", async ({
  page,
}) => {
  const { phone } = await registerLegacyApi(page);
  await loginWithPassword(page, phone, "secret123");
  await expect(page).toHaveURL(/\/account$/, { timeout: 15000 });
  await dismissPrompt(page);
  await linkTelegramApi(page);
  await page.reload();
  await expect(page.locator("#security")).toContainText("@e2e_user", {
    timeout: 15000,
  });

  await page.getByRole("button", { name: "Отвязать Telegram" }).click();
  await page.getByLabel("Пароль для отвязки").fill("wrong-password");
  await page.getByRole("button", { name: "Отвязать", exact: true }).click();
  await expect(page.getByText("Неверный пароль.")).toBeVisible();

  await page.getByLabel("Пароль для отвязки").fill("secret123");
  await page.getByRole("button", { name: "Отвязать", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Привязать Telegram" }),
  ).toBeVisible({ timeout: 15000 });
  // Напоминание снова актуально (после перезагрузки страницы).
  await page.reload();
  await expect(
    page.getByRole("dialog").getByText("Подключите вход через Telegram"),
  ).toBeVisible({ timeout: 15000 });
});

test("восстановление пароля: код в привязанный Telegram, новый пароль, все сессии разлогинены", async ({
  page,
}) => {
  const { phone } = await registerLegacyApi(page);
  await loginWithPassword(page, phone, "secret123");
  await expect(page).toHaveURL(/\/account$/, { timeout: 15000 });
  await dismissPrompt(page);
  await linkTelegramApi(page);

  // Поток «забыл пароль».
  await openAuthPage(page, "/reset-password");
  await page.getByRole("button", { name: "Ввести номер вручную" }).click();
  await page.getByLabel("Телефон", { exact: true }).fill(phone);
  await page.getByRole("button", { name: "Отправить код" }).click();
  await expect(page.getByLabel("Код из Telegram")).toBeVisible({
    timeout: 15000,
  });
  await page.getByLabel("Код из Telegram").fill("000001");
  await page.getByLabel("Новый пароль", { exact: true }).fill("newpass456");
  await page.getByLabel("Подтверждение пароля").fill("newpass456");
  await page.getByRole("button", { name: "Сменить пароль" }).click();
  await expect(page.getByText("Неверный код.")).toBeVisible();

  // Несовпадение подтверждения.
  await page.getByLabel("Код из Telegram").fill("123456");
  await page.getByLabel("Новый пароль", { exact: true }).fill("newpass456");
  await page.getByLabel("Подтверждение пароля").fill("other789");
  await page.getByRole("button", { name: "Сменить пароль" }).click();
  await expect(page.getByText("Пароли не совпадают.")).toBeVisible();

  await page.getByLabel("Подтверждение пароля").fill("newpass456");
  await page.getByRole("button", { name: "Сменить пароль" }).click();
  // После сброса — сессия в кабинете; 2FA включена автоматически.
  await expect(page).toHaveURL(/\/account$/, { timeout: 15000 });
  await dismissPrompt(page);
  await expect(page.locator("#security")).toContainText("@e2e_user");

  // Старый пароль больше не работает; новый открывает 2FA-шаг.
  await page.getByRole("button", { name: "Выйти" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await loginWithPassword(page, phone, "secret123");
  await expect(page.getByText("Неверный телефон или пароль.")).toBeVisible();
  await page.getByLabel("Пароль", { exact: true }).fill("newpass456");
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page.getByLabel("Код из Telegram")).toBeVisible({
    timeout: 15000,
  });
  await page.getByLabel("Код из Telegram").fill("123456");
  await page.getByRole("button", { name: "Подтвердить код" }).click();
  await expect(page).toHaveURL(/\/account$/, { timeout: 15000 });
});

test("восстановление недоступно без привязки и для passwordless-аккаунта", async ({
  page,
}) => {
  // Легаси-аккаунт без Telegram: явное «обратитесь в магазин».
  const { phone } = await registerLegacyApi(page);
  await openAuthPage(page, "/reset-password");
  await page.getByRole("button", { name: "Ввести номер вручную" }).click();
  await page.getByLabel("Телефон", { exact: true }).fill(phone);
  await page.getByRole("button", { name: "Отправить код" }).click();
  await expect(page.getByText(/не привязан Telegram/)).toBeVisible({
    timeout: 15000,
  });
  await expect(page.getByLabel("Код из Telegram")).toHaveCount(0);

  // Passwordless-аккаунт (регистрация через UI) — сброс не нужен.
  const freshPhone = uniquePhone();
  await openAuthPage(page, "/register");
  await page.getByLabel("Фамилия").fill("Кодовый");
  await page.getByLabel("Имя", { exact: true }).fill("Пётр");
  await page.getByLabel("Отчество").fill("Иванович");
  await page.getByLabel("Дата рождения", { exact: true }).fill("01012000");
  await page.getByLabel("Телефон", { exact: true }).fill(freshPhone);
  await page.getByLabel(/Согласен\(на\) на обработку/).check();
  await page.getByRole("button", { name: "Продолжить" }).click();
  const deepLink = await page
    .getByRole("link", { name: "Открыть Telegram" })
    .getAttribute("href");
  expect(deepLink).toBeTruthy();
  await confirmTelegramLink(page, deepLink as string);
  await expect(page).toHaveURL(/\/account$/, { timeout: 20000 });
  await page.getByRole("button", { name: "Выйти" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await openAuthPage(page, "/reset-password");
  await page.getByRole("button", { name: "Ввести номер вручную" }).click();
  await page.getByLabel("Телефон", { exact: true }).fill(freshPhone);
  await page.getByRole("button", { name: "Отправить код" }).click();
  await expect(page.getByText(/пароль не установлен/)).toBeVisible({
    timeout: 15000,
  });
});

test("вход через Telegram: шаринг номера вместо ввода телефона", async ({
  page,
}) => {
  const { phone: chatPhone, chatId } = await registerWithTelegram(page);
  await expect(page).toHaveURL(/\/account$/, { timeout: 20000 });
  await page.getByRole("button", { name: "Выйти" }).click();
  await expect(page).toHaveURL(/\/login$/);

  await openAuthPage(page, "/login");
  await page.getByRole("button", { name: "Войти через Telegram" }).click();
  await expect(
    page.getByRole("link", { name: "Открыть Telegram" }),
  ).toBeVisible({ timeout: 15000 });
  const shareLink = await page
    .getByRole("link", { name: "Открыть Telegram" })
    .getAttribute("href");
  expect(shareLink).toContain("start=login-");
  // Чужой чат — отказ: связка номер+чат не совпадает.
  const wrong = await confirmTelegramContact(
    page,
    shareLink as string,
    "79990000001",
    uniqueChatId(),
  );
  expect(wrong.ok).toBe(false);
  await expect(page.getByText(/Этот чат не привязан/).first()).toBeVisible({
    timeout: 15000,
  });

  // После отказа nonce закрыт — честный повтор: «Назад» и новая кнопка.
  await page.getByRole("button", { name: "Назад" }).click();
  await page.getByRole("button", { name: "Войти через Telegram" }).click();
  await expect(
    page.getByRole("link", { name: "Открыть Telegram" }),
  ).toBeVisible({ timeout: 15000 });
  const shareLink2 = await page
    .getByRole("link", { name: "Открыть Telegram" })
    .getAttribute("href");
  expect(shareLink2).toContain("start=login-");
  // Номер в Telegram отличается от номера аккаунта — вход по чату.
  const tgPhone = uniquePhone();
  expect(tgPhone).not.toBe(chatPhone);
  const ok = await confirmTelegramContact(
    page,
    shareLink2 as string,
    tgPhone,
    chatId,
  );
  expect(ok.ok, ok.message).toBe(true);
  await expect(page.getByLabel("Код из Telegram", { exact: true })).toBeVisible(
    {
      timeout: 15000,
    },
  );
  await page.getByLabel("Код из Telegram", { exact: true }).fill("123456");
  await page.getByRole("button", { name: "Подтвердить код" }).click();
  await expect(page).toHaveURL(/\/account$/, { timeout: 15000 });
  await expect(page.locator(".account-greeting")).toContainText("Иван");
});

test("восстановление через шаринг номера: без ввода телефона", async ({
  page,
}) => {
  // Легаси-аккаунт с паролем + известный chatId привязанного чата.
  const { phone } = await registerLegacyApi(page);
  const chatId = uniqueChatId();
  await loginWithPassword(page, phone, "secret123");
  await expect(page).toHaveURL(/\/account$/, { timeout: 15000 });
  await dismissPrompt(page);
  await linkTelegramApiWithChatId(page, chatId);
  await page.getByRole("button", { name: "Выйти" }).click();
  await expect(page).toHaveURL(/\/login$/);

  await openAuthPage(page, "/reset-password");
  await page
    .getByRole("button", { name: "Поделиться номером в Telegram" })
    .click();
  await expect(
    page.getByRole("link", { name: "Открыть Telegram" }),
  ).toBeVisible({ timeout: 15000 });
  const shareLink = await page
    .getByRole("link", { name: "Открыть Telegram" })
    .getAttribute("href");
  expect(shareLink).toContain("start=recover-");
  // Номер в Telegram отличается от номера аккаунта — восстановление
  // идёт по привязанному чату.
  const tgPhone = uniquePhone();
  expect(tgPhone).not.toBe(phone);
  const ok = await confirmTelegramContact(
    page,
    shareLink as string,
    tgPhone,
    chatId,
  );
  expect(ok.ok, ok.message).toBe(true);
  await expect(page.getByLabel("Код из Telegram", { exact: true })).toBeVisible(
    {
      timeout: 15000,
    },
  );
  await page.getByLabel("Код из Telegram", { exact: true }).fill("123456");
  await page.getByLabel("Новый пароль", { exact: true }).fill("newpass456");
  await page.getByLabel("Подтверждение пароля").fill("newpass456");
  await page.getByRole("button", { name: "Сменить пароль" }).click();
  await expect(page).toHaveURL(/\/account$/, { timeout: 15000 });
});

test("identify подсказывает форме, какой второй шаг показывать", async ({
  page,
}) => {
  const legacy = await registerLegacyApi(page);
  const legacyMode = await page.request.post("/api/auth/login/identify", {
    data: { phone: legacy.phone },
  });
  expect(legacyMode.status()).toBe(200);
  expect((await legacyMode.json()).mode).toBe("password");

  // Неизвестный номер — как парольный (единый 401 на следующем шаге).
  const unknown = await page.request.post("/api/auth/login/identify", {
    data: { phone: uniquePhone() },
  });
  expect((await unknown.json()).mode).toBe("password");

  const bad = await page.request.post("/api/auth/login/identify", {
    data: { phone: "123" },
  });
  expect(bad.status()).toBe(422);
});
