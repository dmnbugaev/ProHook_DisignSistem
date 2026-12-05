import { test, expect, type Page } from "@playwright/test";

// Аккаунты: регистрация без пароля (вход по коду Telegram), двухшаговый
// вход легаси-аккаунтов, привязка Telegram, личный кабинет. Бота
// @prohook_app_bot в e2e подменяет тестовый вызов внутреннего эндпоинта
// /api/internal/telegram/link с сервисным секретом из playwright.config
// (TELEGRAM_LINK_SECRET=e2e-telegram-link-secret); коды входа фиксированные
// (AUTH_TEST_FIXED_CODE, работает только при TELEGRAM_SILENT=1).

// Уникальные телефоны на прогон: файловое хранилище аккаунтов переживает
// перезапуски dev-сервера в пределах тестового каталога. Случайный старт
// обязателен: параллельные воркеры, засеянные от Date.now() в одну
// миллисекунду, порождали коллизии телефонов и ложные 409.
let phoneSeed = 70000000000 + Math.floor(Math.random() * 9998900000);
function uniquePhone() {
  phoneSeed += 137;
  const digits = String(phoneSeed);
  return `+7 (${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7, 9)}-${digits.slice(9)}`;
}

// Один Telegram-чат привязывается к одному аккаунту — chat_id тоже
// уникальный на регистрацию.
function uniqueChatId() {
  return String(70000000000 + Math.floor(Math.random() * 999999999));
}

const ADULT = "01.01.2000";
// Дата рождения «ровно 18 сегодня» и «17 лет 364 дня». Компоненты берём
// из UTC-даты: isAdult (shared/utils/account.ts) сверяет рождение с
// new Date().toISOString(), и в первые часы московских суток локальная
// дата уже «завтра» относительно UTC — локальные компоненты дают
// ложномолодого ровесника и падение теста на границе суток.
function birthdayExact18(): string {
  const now = new Date();
  const iso = [
    now.getUTCFullYear() - 18,
    String(now.getUTCMonth() + 1).padStart(2, "0"),
    String(now.getUTCDate()).padStart(2, "0"),
  ].join("-");
  return iso.split("-").reverse().join(".");
}
function birthdayUnder18(): string {
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const iso = [
    yesterday.getUTCFullYear() - 17,
    String(yesterday.getUTCMonth() + 1).padStart(2, "0"),
    String(yesterday.getUTCDate()).padStart(2, "0"),
  ].join("-");
  return iso.split("-").reverse().join(".");
}

// На открытых маршрутах нет AgeGate-диалога, который в других тестах
// неявно ждёт hydration. В dev-режиме чанки страницы компилируются при
// первом заходе — без ожидания submit уйдёт в нативный GET до монтирования
// Vue (и унесёт пароль в URL). Ждём детерминированный маркер hydration.
async function openAuthPage(page: Page, path: string) {
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  await page.waitForFunction(
    () => {
      const root = document.getElementById("__nuxt");
      // __vue_app__ появляется только в app.mount() — после этого
      // слушатели формы живы. window.useNuxtApp существует раньше и
      // не годится как маркер.
      return !!root && "__vue_app__" in root;
    },
    undefined,
    { timeout: 15000 },
  );
}

/** Роль бота: подтверждает deep-link привязки (код из ссылки). */
async function confirmTelegramLink(page: Page, deepLink: string) {
  const startPayload = /start=link-([^?]+)/.exec(deepLink)?.[1];
  expect(startPayload).toBeTruthy();
  const confirmation = await page.request.post("/api/internal/telegram/link", {
    headers: { "x-service-token": "e2e-telegram-link-secret" },
    data: {
      code: startPayload,
      chatId: uniqueChatId(),
      username: "e2e_user",
      firstName: "Иван",
    },
  });
  expect(confirmation.status()).toBe(200);
  const payload = await confirmation.json();
  expect(payload.ok, payload.message).toBe(true);
}

/**
 * Регистрация через UI: профиль без пароля → шаг «Привяжите Telegram» →
 * подтверждение deep-link ролью бота → поллинг доводит до /account.
 */
async function register(page: Page, overrides: Record<string, string> = {}) {
  const phone = overrides.phone ?? uniquePhone();
  const dateOfBirth = overrides.dateOfBirth ?? ADULT;
  await openAuthPage(page, "/register");
  await page.getByLabel("Фамилия").fill(overrides.lastName ?? "Иванов");
  await page
    .getByLabel("Имя", { exact: true })
    .fill(overrides.firstName ?? "Иван");
  await page.getByLabel("Отчество").fill(overrides.middleName ?? "Иванович");
  // Поле принимает дату одним непрерывным вводом: 15062008 → 15.06.2008.
  await page
    .getByLabel("Дата рождения", { exact: true })
    .fill(dateOfBirth.replace(/\D/g, ""));
  await page.getByLabel("Телефон", { exact: true }).fill(phone);
  await page.getByLabel(/Согласен\(на\) на обработку/).check();
  await page.getByRole("button", { name: "Продолжить" }).click();
  // Шаг привязки: играем роль бота, поллинг страницы сам доводит до /account.
  await expect(
    page.getByRole("link", { name: "Открыть Telegram" }),
  ).toBeVisible({ timeout: 15000 });
  const deepLink = await page
    .getByRole("link", { name: "Открыть Telegram" })
    .getAttribute("href");
  expect(deepLink).toBeTruthy();
  await confirmTelegramLink(page, deepLink as string);
  return { phone, dateOfBirth };
}

/** Легаси-аккаунт с паролем (ветка e2e-регистрации, без Telegram). */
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
        lastName: "Иванов",
        firstName: "Иван",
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

async function confirmAge(page: Page, path = "/catalog") {
  // Cookie напрямую: на страницах каталога нет модального гейта, а клик
  // по кнопке AgeNotice до гидрации Vue теряется (см. legal.spec).
  await page.context().clearCookies({ name: "prohook-age-confirmed" });
  await page.context().addCookies([
    {
      name: "prohook-age-confirmed",
      value: "true",
      domain: "127.0.0.1",
      path: "/",
    },
  ]);
  await page.goto(path);
  // Дальнейшие взаимодействия (галерея товара, фильтры) должны попадать
  // в гидратированное приложение.
  await page.waitForFunction(
    () =>
      (
        document.getElementById("__nuxt") as HTMLElement & {
          __vue_app__?: { $nuxt?: { isHydrating: boolean } };
        }
      )?.__vue_app__?.$nuxt?.isHydrating === false,
    undefined,
    { timeout: 10_000 },
  );
}

test("registration creates a session and opens the account", async ({
  page,
}) => {
  const { phone } = await register(page);
  await expect(page).toHaveURL(/\/account$/, { timeout: 20000 });
  await expect(
    page.getByRole("heading", { name: "Личный кабинет" }),
  ).toBeVisible();
  await expect(page.locator(".account-greeting")).toContainText("Иван");
  await expect(page.locator(".account-greeting")).toContainText("Иванов");
  // В шапке — вход в кабинет.
  await expect(page.locator(".account-link")).toContainText("Личный кабинет");
  // Cookie сессии — HttpOnly.
  const session = (await page.context().cookies()).find(
    (cookie) => cookie.name === "prohook-session",
  );
  expect(session?.httpOnly).toBe(true);
  expect(session?.sameSite).toBe("Lax");
  const normalized = phone.replace(/\D/g, "");
  // Личные данные показывают нормализованный телефон в читаемом виде.
  await expect(page.locator(".account-profile")).toContainText(
    `+7 ${normalized.slice(1, 4)} ${normalized.slice(4, 7)}-${normalized.slice(7, 9)}-${normalized.slice(9)}`,
  );
  // Безопасность: Telegram уже привязан (регистрация идёт через него),
  // пароля нет.
  await expect(page.locator("#security")).toContainText("@e2e_user");
  await expect(page.locator("#security")).toContainText("пароль не установлен");
});

test("session survives page reload", async ({ page }) => {
  const { phone } = await register(page);
  // Клиентская навигация после submit асинхронна — ждём /account,
  // иначе reload перезагрузит ещё /register.
  await expect(page).toHaveURL(/\/account$/, { timeout: 20000 });
  await page.reload();
  await expect(page.locator(".account-greeting")).toContainText("Иван");
  const me = await page.request.get("/api/auth/me");
  expect((await me.json()).user?.phone).toBe(phone.replace(/\D/g, ""));
});

test("registration validates required fields", async ({ page }) => {
  await openAuthPage(page, "/register");
  await page.getByRole("button", { name: "Продолжить" }).click();
  await expect(page.getByText("Укажите фамилию.")).toBeVisible();
  await expect(page.getByText("Укажите имя.")).toBeVisible();
  await expect(page.getByText("Укажите отчество.")).toBeVisible();
  await expect(
    page.getByText("Укажите дату рождения: ДД.ММ.ГГГГ."),
  ).toBeVisible();
  await expect(
    page.getByText("Укажите телефон в формате +7 (999) 123-45-67."),
  ).toBeVisible();
  await expect(
    page.getByText("Подтвердите согласие на обработку персональных данных."),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/register$/);
});

test("registration rejects bad phone and future date", async ({ page }) => {
  // Плохой телефон: ошибки полей, дальше шага профиля не уходим.
  await openAuthPage(page, "/register");
  await page.getByLabel("Фамилия").fill("Иванов");
  await page.getByLabel("Имя", { exact: true }).fill("Иван");
  await page.getByLabel("Отчество").fill("Иванович");
  await page.getByLabel("Дата рождения", { exact: true }).fill("01012000");
  await page.getByLabel("Телефон", { exact: true }).fill("12345");
  await page.getByLabel(/Согласен\(на\) на обработку/).check();
  await page.getByRole("button", { name: "Продолжить" }).click();
  await expect(
    page.getByText("Укажите телефон в формате +7 (999) 123-45-67."),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/register$/);

  const nextYear = new Date();
  nextYear.setFullYear(nextYear.getFullYear() + 1);
  await openAuthPage(page, "/register");
  await page.getByLabel("Фамилия").fill("Иванов");
  await page.getByLabel("Имя", { exact: true }).fill("Иван");
  await page.getByLabel("Отчество").fill("Иванович");
  await page
    .getByLabel("Дата рождения", { exact: true })
    .fill(
      nextYear
        .toISOString()
        .slice(0, 10)
        .split("-")
        .reverse()
        .join(".")
        .replace(/\D/g, ""),
    );
  await page.getByLabel("Телефон", { exact: true }).fill(uniquePhone());
  await page.getByLabel(/Согласен\(на\) на обработку/).check();
  await page.getByRole("button", { name: "Продолжить" }).click();
  await expect(
    page.getByText("Дата рождения не может быть в будущем."),
  ).toBeVisible();
});

test("duplicate phone is rejected without account enumeration", async ({
  page,
}) => {
  const { phone } = await register(page);
  await expect(page).toHaveURL(/\/account$/, { timeout: 20000 });
  await page.getByRole("button", { name: "Выйти" }).click();
  await expect(page).toHaveURL(/\/login$/);
  // Повторная регистрация того же номера — явный 409 на шаге профиля.
  await openAuthPage(page, "/register");
  await page.getByLabel("Фамилия").fill("Иванов");
  await page.getByLabel("Имя", { exact: true }).fill("Иван");
  await page.getByLabel("Отчество").fill("Иванович");
  await page.getByLabel("Дата рождения", { exact: true }).fill("01012000");
  await page.getByLabel("Телефон", { exact: true }).fill(phone);
  await page.getByLabel(/Согласен\(на\) на обработку/).check();
  await page.getByRole("button", { name: "Продолжить" }).click();
  await expect(
    page.getByText("Регистрация с этим номером недоступна"),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/register$/);
});

test("passwordless account logs in with the Telegram code", async ({
  page,
}) => {
  const { phone } = await register(page);
  await expect(page).toHaveURL(/\/account$/, { timeout: 20000 });
  await page.getByRole("button", { name: "Выйти" }).click();
  await expect(page).toHaveURL(/\/login$/);

  await openAuthPage(page, "/login");
  await page.getByLabel("Телефон", { exact: true }).fill(phone);
  await page.getByRole("button", { name: "Продолжить" }).click();
  // Пароля нет: сайт спрашивает способ доставки (Telegram по умолчанию)…
  await page
    .getByRole("radio", { name: /Код в Telegram/ })
    .click({ timeout: 15000 });
  // …и сразу выдаёт код (фиксированный в e2e).
  await expect(page.getByLabel("Код из Telegram")).toBeVisible({
    timeout: 15000,
  });
  // Неверный код отклоняется без сессии.
  await page.getByLabel("Код из Telegram").fill("000001");
  await page.getByRole("button", { name: "Подтвердить код" }).click();
  await expect(page.getByText("Неверный код.")).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);

  await page.getByLabel("Код из Telegram").fill("123456");
  await page.getByRole("button", { name: "Подтвердить код" }).click();
  await expect(page).toHaveURL(/\/account$/, { timeout: 15000 });
  await expect(page.locator(".account-greeting")).toContainText("Иван");
});

test("login with correct and wrong password", async ({ page }) => {
  const { phone } = await registerLegacyApi(page);
  await openAuthPage(page, "/login");
  await page.getByLabel("Телефон", { exact: true }).fill(phone);
  await page.getByRole("button", { name: "Продолжить" }).click();
  await page.getByLabel("Пароль", { exact: true }).fill("wrong-password");
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page.getByText("Неверный телефон или пароль.")).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);

  await page.getByLabel("Пароль", { exact: true }).fill("secret123");
  await page.getByRole("button", { name: "Войти", exact: true }).click();
  await expect(page).toHaveURL(/\/account$/, { timeout: 15000 });
  await expect(page.locator(".account-greeting")).toContainText("Иван");
});

test("logout clears the session client and server side", async ({ page }) => {
  await register(page);
  const token = (await page.context().cookies()).find(
    (cookie) => cookie.name === "prohook-session",
  )?.value;
  await page.getByRole("button", { name: "Выйти" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.locator(".account-link")).toContainText("Войти");
  // Старый токен отклонён сервером даже при ручной подстановке.
  const me = await page.request.get("/api/auth/me", {
    headers: { cookie: `prohook-session=${token}` },
  });
  expect((await me.json()).user).toBeNull();
  // /account снова показывает приглашение войти.
  await page.goto("/account");
  await expect(
    page.getByText("Войдите, чтобы получить доступ к личному кабинету."),
  ).toBeVisible();
});

test("account page is protected for anonymous visitors", async ({ page }) => {
  await page.goto("/account");
  await expect(
    page.getByText("Войдите, чтобы получить доступ к личному кабинету."),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Выйти" })).toHaveCount(0);
  const loyalty = await page.request.get("/api/account/loyalty");
  expect(loyalty.status()).toBe(401);
});

test("loyalty block reports unavailability when Loya is not configured", async ({
  page,
}) => {
  test.slow();
  await register(page);
  await expect(page).toHaveURL(/\/account$/, { timeout: 20000 });
  await expect(
    page.getByText(
      "Не удалось загрузить информацию о бонусах. Попробуйте позже.",
    ),
  ).toBeVisible({ timeout: 15000 });
  const retry = page.getByRole("button", { name: "Повторить" });
  // Под параллельной загрузкой dev-сервера дозапрос бонусов может
  // задержаться дольше стандартных 5 секунд.
  await expect(retry).toBeVisible({ timeout: 15000 });
  await retry.click();
  await expect(
    page.getByText(
      "Не удалось загрузить информацию о бонусах. Попробуйте позже.",
    ),
  ).toBeVisible();
});

test("loyalty card shows balance, cashback, tier ladder and history", async ({
  page,
}) => {
  // Ответы «Лои» подменяются на маршрутах: проверяется отображение
  // карты клуба без доступа к реальному API.
  await page.route("**/api/account/loyalty", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        status: "ok",
        balance: 1250,
        accountStatus: "active",
        memberStatus: "active",
        tierKey: "insider",
        loyaltyLevel: "Свой",
        cashbackPercent: 5,
        nextStepProgress: 0.4,
        program: {
          name: "Лоя",
          earnRateRoublesToPoint: 33.3,
          spendRatePointsToRouble: 1,
          maxPaidRatePercents: 100,
          earnWhileRedeeming: false,
        },
      }),
    });
  });
  await page.route("**/api/account/loyalty-history", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        status: "ok",
        items: [
          {
            id: "1",
            entryType: "accrual",
            points: 150,
            balanceAfter: 1250,
            createdAt: "2026-12-01T10:00:00.000Z",
            reason: null,
          },
          {
            id: "2",
            entryType: "redemption",
            points: -300,
            balanceAfter: 1100,
            createdAt: "2026-11-28T10:00:00.000Z",
            reason: null,
          },
        ],
      }),
    });
  });
  await register(page);
  await expect(page).toHaveURL(/\/account$/, { timeout: 20000 });
  // Баланс «набегает» анимацией — ждём финальное значение.
  await expect(page.locator(".account-bonus")).toContainText("1250", {
    timeout: 15000,
  });
  await expect(page.locator(".account-bonus span")).toHaveText("бонусов");
  // Бейдж текущего статуса и лестница клуба.
  await expect(page.locator(".loyalty-tier-badge")).toHaveText("Свой");
  await expect(
    page.locator(".loyalty-ladder__step--current .loyalty-ladder__name"),
  ).toHaveText("Свой");
  await expect(
    page.locator(".loyalty-ladder__name", { hasText: "Босс" }),
  ).toBeVisible();
  // Кешбэк-метр с прогресс-баром до следующей ступени.
  await expect(page.getByText("Личный кешбэк")).toBeVisible();
  await expect(page.locator(".loyalty-cashback")).toContainText("5");
  const progress = page.getByRole("progressbar");
  await expect(progress).toHaveAttribute("aria-valuenow", "40");
  // Условия программы и мини-история операций.
  await expect(
    page.locator(".loyalty-terms").getByText("Начисление", { exact: true }),
  ).toBeVisible();
  await expect(
    page.locator(".loyalty-terms").getByText("Оплата баллами"),
  ).toBeVisible();
  await expect(page.getByText("Начисление за покупку")).toBeVisible();
  await expect(page.getByText("+150")).toBeVisible();
  await expect(
    page.locator(".loyalty-history").getByText("Оплата баллами"),
  ).toBeVisible();
});

test("loyalty card warns about expiring points", async ({ page }) => {
  await page.route("**/api/account/loyalty", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        status: "ok",
        balance: 800,
        memberStatus: "active",
        tierKey: "friend",
        loyaltyLevel: "Друг",
        cashbackPercent: 3,
        nextStepProgress: 0,
        expiring: { points: 300, expiresAt: "2027-01-01T00:00:00.000Z" },
      }),
    });
  });
  await register(page);
  await expect(page).toHaveURL(/\/account$/, { timeout: 20000 });
  await expect(
    page.getByText("Сгорят 300 бонусов", { exact: false }),
  ).toBeVisible({ timeout: 15000 });
});

test("loyalty card shows a blocked state instead of motivators", async ({
  page,
}) => {
  await page.route("**/api/account/loyalty", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        status: "ok",
        balance: 100,
        memberStatus: "blocked",
        tierKey: "friend",
        loyaltyLevel: "Друг",
      }),
    });
  });
  await register(page);
  await expect(page).toHaveURL(/\/account$/, { timeout: 20000 });
  await expect(
    page.getByText("Бонусная карта заблокирована", { exact: false }),
  ).toBeVisible({ timeout: 15000 });
  // Мотивационные блоки скрыты: им нечего предлагать заблокированной карте.
  await expect(page.getByText("Статус в клубе")).toHaveCount(0);
  await expect(page.getByRole("progressbar")).toHaveCount(0);
});

test("loyalty block explains a missing Loya member without retry", async ({
  page,
}) => {
  await page.route("**/api/account/loyalty", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        status: "unlinked",
        message:
          "Бонусная карта пока не привязана. Получите карту ПроХук в магазине.",
      }),
    });
  });
  await register(page);
  await expect(page).toHaveURL(/\/account$/, { timeout: 20000 });
  await expect(
    page.getByText("Бонусная карта пока не привязана", { exact: false }),
  ).toBeVisible({ timeout: 15000 });
  // Это не ошибка — кнопки повтора быть не должно.
  await expect(page.getByRole("button", { name: "Повторить" })).toHaveCount(0);
});

test("loyalty block survives an expired session", async ({ page }) => {
  await page.route("**/api/account/loyalty", async (route) => {
    await route.fulfill({ status: 401, contentType: "application/json" });
  });
  await register(page);
  await expect(page).toHaveURL(/\/account$/, { timeout: 20000 });
  await expect(
    page.getByText("Сессия истекла. Войдите заново, чтобы увидеть бонусы."),
  ).toBeVisible({ timeout: 15000 });
});

test("anonymous catalog hides regulated product images server-side", async ({
  request,
}) => {
  // Решение владельца 13.10.2026: общедоступный ассортимент анониму виден
  // вместе с изображениями; регулируемые товары — только текст и цена.
  const publicList = await (
    await request.get("/api/products?limit=24&available=0")
  ).json();
  expect(publicList.items.length).toBeGreaterThan(0);
  for (const product of publicList.items) {
    expect(product.imagesRestricted).toBeUndefined();
  }
  const full = await (
    await request.get("/api/products?limit=24&available=0", {
      headers: { cookie: "prohook-age-confirmed=true" },
    })
  ).json();
  const regulated = full.items.filter(
    (product: { agePublic: boolean }) => !product.agePublic,
  );
  expect(regulated.length).toBeGreaterThan(0);
  for (const product of regulated) {
    expect(product.images).toEqual([]);
    expect(product.imagesRestricted).toBe(true);
  }
  const meta = await (await request.get("/api/catalog/meta")).json();
  for (const category of meta.categories)
    expect(category.image).toBeUndefined();
  // Прямой URL изображения регулируемого товара недоступен без сессии
  // совершеннолетнего (stands-01 — регулируемый товар с изображениями
  // в фикстуре); общедоступного — проходит гейт (дальше МойСклад, 502
  // в тестах).
  const regulatedImage = await request.get(`/api/products/p1/images/0`);
  expect(regulatedImage.status()).toBe(403);
});

test("adult session unlocks product images", async ({ page }) => {
  await register(page, { dateOfBirth: birthdayExact18() });
  await expect(page).toHaveURL(/\/account$/, { timeout: 20000 });
  await page.goto("/");
  await expect(page.locator(".floating-scene__item img")).toHaveCount(11);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const cropped = await page.locator(".floating-scene__item img").evaluateAll(
      (images) =>
        images
          .filter(
            (image) =>
              getComputedStyle(image.closest(".floating-scene__item")!)
                .display !== "none",
          )
          .filter((image) => {
            const box = image.getBoundingClientRect();
            return box.left < 0 || box.right > innerWidth;
          }).length,
    );
    expect(cropped, `Обрезанные изображения при ширине ${width}px`).toBe(0);
  }
  const list = await (await page.request.get("/api/products?limit=5")).json();
  const pictured = list.items.find(
    (product: { images: unknown[] }) => product.images.length > 0,
  );
  expect(pictured).toBeTruthy();
  expect(pictured.imagesRestricted).toBeUndefined();
  // Страница товара рендерит галерею с изображениями.
  await confirmAge(page, `/product/${pictured.slug}`);
  await expect(page.locator(".product-gallery img").first()).toBeVisible();
  await expect(page.locator(".image-placeholder--restricted")).toHaveCount(0);
  // Прямой URL проходит возрастной гейт (дальше — МойСклад, 502 в тестах).
  const image = await page.request.get(`/api/products/${pictured.id}/images/0`);
  expect(image.status()).not.toBe(403);
});

test("under-18 account keeps catalog text but never images", async ({
  page,
}) => {
  await register(page, { dateOfBirth: birthdayUnder18() });
  await expect(page).toHaveURL(/\/account$/, { timeout: 20000 });
  await expect(
    page.getByText(
      "Изображения товаров доступны только совершеннолетним пользователям.",
    ),
  ).toBeVisible();
  // Подтверждение 18+ (cookie-декларация) открывает состав каталога, но
  // не изображения регулируемых товаров: сессия младше 18 не adult.
  await page.context().addCookies([
    {
      name: "prohook-age-confirmed",
      value: "true",
      domain: "127.0.0.1",
      path: "/",
    },
  ]);
  const list = await (await page.request.get("/api/products?limit=24")).json();
  const regulated = list.items.find(
    (item: { slug: string }) => item.slug === "stands-01",
  );
  expect(regulated.images).toEqual([]);
  expect(regulated.imagesRestricted).toBe(true);
  const image = await page.request.get(`/api/products/p1/images/0`);
  expect(image.status()).toBe(403);
  // Каталог по-прежнему читаем: текст и цены на месте.
  await page.goto("/catalog");
  await expect(page.locator(".product-card").first()).toBeVisible();
  await expect(
    page.locator(".image-placeholder--restricted").first(),
  ).toBeVisible();
});

test("register and login forms work on mobile viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { phone } = await register(page, { firstName: "Пётр" });
  await expect(page).toHaveURL(/\/account$/, { timeout: 20000 });
  await expect(page.locator(".account-greeting")).toContainText("Пётр");
  // Иконка аккаунта в шапке доступна без горизонтальной прокрутки.
  const link = page.locator(".account-link");
  await expect(link).toBeVisible();
  await expect(await link.boundingBox()).toBeTruthy();
  await page.getByRole("button", { name: "Выйти" }).click();
  // Пётр passwordless — кодовый вход на мобильной ширине (выбор канала
  // доставки тоже должен быть удобен на узком экране).
  await openAuthPage(page, "/login");
  await page.getByLabel("Телефон", { exact: true }).fill(phone);
  await page.getByRole("button", { name: "Продолжить" }).click();
  await page
    .getByRole("radio", { name: /Код в Telegram/ })
    .click({ timeout: 15000 });
  await page.getByLabel("Код из Telegram").fill("123456");
  await page.getByRole("button", { name: "Подтвердить код" }).click();
  await expect(page).toHaveURL(/\/account$/, { timeout: 15000 });
});

test("auth endpoints reject cross-site and non-JSON requests", async ({
  request,
}) => {
  const crossSite = await request.post("/api/auth/login", {
    headers: {
      "sec-fetch-site": "cross-site",
      "content-type": "application/json",
    },
    data: { phone: "79991234567", password: "whatever1" },
  });
  expect(crossSite.status()).toBe(403);
  const notJson = await request.post("/api/auth/login", {
    headers: { "content-type": "text/plain" },
    data: "x",
  });
  expect(notJson.status()).toBe(415);
  // Внутренний эндпоинт привязки без сервисного секрета — 403.
  const noSecret = await request.post("/api/internal/telegram/link", {
    headers: { "content-type": "application/json" },
    data: { code: "x".repeat(30), chatId: "6939112736" },
  });
  expect(noSecret.status()).toBe(403);
  const badSecret = await request.post("/api/internal/telegram/link", {
    headers: {
      "content-type": "application/json",
      "x-service-token": "wrong-secret",
    },
    data: { code: "x".repeat(30), chatId: "6939112736" },
  });
  expect(badSecret.status()).toBe(403);
});
