import { test, expect, type Page } from "@playwright/test";

// Юридические инварианты сайта: возрастной гейт не пропускает контент в
// SSR-HTML, запрещённые категории не публикуются, на страницах каталога нет
// лексики дистанционной продажи и стимулирования, юридические страницы
// доступны без подтверждения возраста.

/** Клик по кнопке подтверждения 18+ после окончания гидрации Vue. */
async function confirmAgeByButton(page: Page) {
  // SSR-разметка отвечает на ассерты и до гидрации, а клик по кнопке
  // AgeNotice теряется, если Vue ещё не подключил обработчики.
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
  await page.getByRole("button", { name: "Мне 18 лет или больше" }).click();
}

test("catalog content is absent from server HTML until age is confirmed", async ({
  page,
  request,
}) => {
  const bare = await request.get("/");
  const html = await bare.text();
  expect(html).not.toContain("Подставка");
  expect(html).not.toContain("product-card");

  // request-фикстура не разделяет cookie контекста — передаём подтверждение
  // возраста заголовком.
  const allowed = await request.get("/", {
    headers: { cookie: "prohook-age-confirmed=true" },
  });
  const allowedHtml = await allowed.text();
  expect(allowedHtml).toContain("Подставка 01");
  // «Новинки» на главной — только товары с фотографией в снимке (мандат
  // владельца 03.12.2026): «Подставка 02» без снимка в витрину не попадает.
  expect(allowedHtml).not.toContain("Подставка 02");
  await page.context().addCookies([
    {
      name: "prohook-age-confirmed",
      value: "true",
      domain: "127.0.0.1",
      path: "/",
    },
  ]);
  await page.goto("/");
  await expect(page.locator(".product-card").first()).toBeVisible();
});

test("hero art is decorative and public — no shapes, no session gate", async ({
  request,
}) => {
  // Решение владельца 29.10.2026: предметы hero — декоративная композиция
  // из эскиза, а не фото товаров каталога; показываются всем, CSS-фолбэк
  // фигурами убран. Возрастной гейт остаётся только на фото товаров.
  const html = await (await request.get("/")).text();
  expect(html).not.toContain("floating-scene__shape");
  expect(html).toContain("/hero/device-red.webp");
  const image = await request.get("/hero/device-red.webp");
  expect(image.status()).toBe(200);
  expect(image.headers()["content-type"]).toContain("image/webp");
  expect((await image.body()).subarray(0, 4).toString()).toBe("RIFF");
});

test("banned and unclassified categories are never published; pouches are published as regulated", async ({
  request,
}) => {
  // Состав каталога (в отличие от общедоступной выдачи) виден только с
  // подтверждением 18+ — передаём его заголовком (request-фикстура не
  // разделяет cookie контекста).
  const headers = { cookie: "prohook-age-confirmed=true" };
  const meta = await (await request.get("/api/catalog/meta")).json();
  const names = meta.categories.map(
    (category: { name: string }) => category.name,
  );
  expect(names).not.toContain("НБС");
  // Ароматизаторы (пищевые, для самозамеса) публикуются по подтверждению
  // владельца от 10.10.2026 как нерегулируемый ассортимент.
  expect(names).toContain("Ароматизаторы");
  // Паучи (подтверждено владельцем) публикуются как регулируемая категория.
  expect(names).toContain("Жевательный табак");
  const list = await (
    await request.get("/api/products?limit=24&available=0", { headers })
  ).json();
  expect(list.total).toBe(6);
  const pouch = list.items.find(
    (item: { slug: string }) => item.slug === "chew-01",
  );
  expect(pouch).toBeTruthy();
  // Описания публикуются для всех классов по решению владельца от
  // 10.10.2026 (тексты готовятся в МойСклад самим продавцом).
  expect(pouch.description).toBe("Не публикуется для регулируемого класса.");
  const banned = await request.get("/api/products/nbc-01");
  expect(banned.status()).toBe(404);
});

test("unregulated assortment is reachable before age confirmation; regulated stays gated", async ({
  page,
  request,
}) => {
  // Решение владельца 13.10.2026: напитки, снеки, лапша, китайский чай,
  // ароматизаторы и глицерин видны без подтверждения 18+ и без аккаунта.
  // В фикстуре общедоступны «Блокноты» (под корнем «Напитки») и
  // «Ароматизатор тестовый»; «Подставки» (корень «Другое») и паучи — нет.
  const list = await (await request.get("/api/products?available=0")).json();
  expect(list.total).toBe(3);
  expect(list.items.map((item: { slug: string }) => item.slug).sort()).toEqual([
    "aroma-01",
    "notebooks-01",
    "notebooks-02",
  ]);
  // Регулируемый товар существует, но до подтверждения — 403 (не 404:
  // страница товара показывает блок подтверждения); отсутствующий — 404.
  expect((await request.get("/api/products/stands-01")).status()).toBe(403);
  expect((await request.get("/api/products/missing")).status()).toBe(404);
  expect(
    (
      await request.get("/api/products/stands-01", {
        headers: { cookie: "prohook-age-confirmed=true" },
      })
    ).status(),
  ).toBe(200);
  // Изображения общедоступных товаров не требуют взрослой сессии в API;
  // прямой URL изображения регулируемого товара закрыт 403. У «Блокнота 01»
  // в фикстуре два фото (лента в карточке каталога).
  const notebookPublic = list.items.find(
    (item: { slug: string }) => item.slug === "notebooks-01",
  );
  expect(notebookPublic.images.length).toBe(2);
  expect(notebookPublic.imagesRestricted).toBeUndefined();
  expect((await request.get("/api/products/p1/images/0")).status()).toBe(403);

  // Страница каталога рендерится без модального гейта: карточки
  // общедоступных товаров видны, регулируемые не показываются.
  // Окно 18+ при входе (19.11.2026) помечаем «уже предлагали», чтобы
  // оно не мешало проверке страницы до подтверждения.
  await page.context().addCookies([
    {
      name: "prohook-age-gate-shown",
      value: "true",
      domain: "127.0.0.1",
      path: "/",
    },
  ]);
  await page.goto("/catalog");
  await expect(
    page.getByRole("dialog", { name: "Вам уже исполнилось 18 лет?" }),
  ).not.toBeVisible();
  await expect(page.locator(".product-card")).toHaveCount(3);
  // Навигация категорий до подтверждения — только общедоступные корни.
  await expect(
    page.getByRole("navigation", { name: "Категории каталога" }),
  ).toContainText("Напитки");
  await expect(page.getByText("Другое")).toHaveCount(0);
  await expect(page.getByText("Жевательный табак")).toHaveCount(0);
  await expect(page.getByText("Подставка 02")).toHaveCount(0);
  // Подтверждение по кнопке на странице открывает полный каталог
  // без перезагрузки.
  await confirmAgeByButton(page);
  await expect(page.getByText("Подставка 02").first()).toBeVisible();

  // Карточка общедоступного товара открыта анонимно (с изображением),
  // регулируемого — показывает блок подтверждения, а не 404.
  await page.context().clearCookies({ name: "prohook-age-confirmed" });
  await page.goto("/product/notebooks-01");
  await expect(page.getByRole("heading", { name: "Блокнот 01" })).toBeVisible();
  await expect(page.locator(".product-gallery img").first()).toBeVisible();
  await page.goto("/product/stands-01");
  await expect(page.getByRole("heading", { name: "Подставка 01" })).toHaveCount(
    0,
  );
  await expect(
    page.getByRole("note").getByText("Карточка доступна после"),
  ).toBeVisible();
  await confirmAgeByButton(page);
  // Подтверждение запускает дозагрузку товара — под нагрузкой полного
  // прогона она может выходить за дефолтные 5 секунд.
  await expect(page.getByRole("heading", { name: "Подставка 01" })).toBeVisible(
    { timeout: 15000 },
  );

  // Регулируемая категория до подтверждения — блок 18+ вместо выдачи.
  await page.context().clearCookies({ name: "prohook-age-confirmed" });
  await page.goto("/catalog/objects");
  await expect(
    page
      .getByRole("note")
      .getByText("Эта часть каталога доступна после подтверждения"),
  ).toBeVisible();
  await expect(page.locator(".product-card")).toHaveCount(0);
});

test("reserve UI stays out of anonymous HTML", async ({ request }) => {
  // Требование модераторов рекламных карточек (19.11.2026): аноним не
  // видит бронирования — ни формы на /reserve, ни секции «Резерв — просто»
  // на главной, ни кнопок «+ В список» в каталоге, даже с подтверждённым
  // 18+ (гейт по сессии, не по cookie возраста).
  const cookieHeader = { cookie: "prohook-age-confirmed=true" };
  const home = await (await request.get("/", { headers: cookieHeader })).text();
  expect(home).not.toContain("Резерв — просто");
  const reserve = await (
    await request.get("/reserve", { headers: cookieHeader })
  ).text();
  expect(reserve).not.toContain("Отправить запрос на резерв");
  const catalog = await (
    await request.get("/catalog", { headers: cookieHeader })
  ).text();
  expect(catalog).not.toContain("В список");
  expect(catalog).not.toContain("selection-link");
});

test("legal pages are reachable without the age gate", async ({ page }) => {
  // 09.10.2026: информационные страницы (/, /about, /stores, /partners)
  // открыты без гейта — как юридические; каталогозависимые секции
  // главной при этом скрыты до подтверждения 18+ (см. seo.spec).
  // Окно 18+ при входе (19.11.2026) не тестируем здесь — помечаем
  // «уже предлагали».
  await page.context().addCookies([
    {
      name: "prohook-age-gate-shown",
      value: "true",
      domain: "127.0.0.1",
      path: "/",
    },
  ]);
  for (const path of [
    "/privacy",
    "/personal-data",
    "/information",
    "/contacts",
    "/",
    "/about",
    "/stores",
    "/partners",
  ]) {
    await page.goto(path);
    await expect(
      page.getByRole("dialog", { name: "Вам уже исполнилось 18 лет?" }),
    ).not.toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  }
  await page.goto("/information");
  await expect(page.getByRole("heading", { name: /Продавец/ })).toBeVisible();
  await expect(page.getByText("644910846228").first()).toBeVisible();
  await expect(
    page
      .getByRole("link", { name: "Политика обработки персональных данных" })
      .first(),
  ).toBeVisible();
});

test("catalog pages contain no remote-sale or promotion vocabulary", async ({
  page,
}) => {
  await page.context().addCookies([
    {
      name: "prohook-age-confirmed",
      value: "true",
      domain: "127.0.0.1",
      path: "/",
    },
  ]);
  // /reserve включён: список выбранных товаров и запрос на резерв не должны
  // использовать лексику дистанционной продажи.
  for (const path of ["/", "/catalog", "/product/stands-01", "/reserve"]) {
    await page.goto(path);
    const text = await page.locator("body").innerText();
    for (const word of [
      "Купить",
      "В корзину",
      "Заказать",
      "Оформить заказ",
      "Перейти к оплате",
      "Доставк",
      "Скидк",
      "Промокод",
      "Бонус",
      "Подарок за",
      "Успей",
      "Хит",
    ])
      expect(text, `${path}: «${word}»`).not.toContain(word);
  }
});

test("owner home address, adult-shop tagline and MoySklad captions are absent", async ({
  page,
}) => {
  await page.context().addCookies([
    {
      name: "prohook-age-confirmed",
      value: "true",
      domain: "127.0.0.1",
      path: "/",
    },
  ]);
  for (const path of [
    "/",
    "/catalog",
    "/product/stands-01",
    "/information",
    "/privacy",
    "/personal-data",
    "/about",
    "/stores",
    "/contacts",
    "/partners",
    "/reserve",
    "/login",
    "/register",
  ]) {
    await page.goto(path);
    const text = await page.locator("body").innerText();
    // Домашний адрес владельца не публикуется нигде (решение владельца
    // 08.10.2026); строки «магазин для взрослых 18+» и подписи про МойСклад
    // убраны по требованию заказчика.
    for (const banned of [
      "Васильковская",
      "Васильевская",
      "410039",
      "Магазины для взрослых",
      "магазинов для взрослых",
      "Изображение товара из каталога МойСклад",
      "поступают из МойСклад",
    ])
      expect(text, `${path}: «${banned}»`).not.toContain(banned);
  }
});

test("security headers are present", async ({ request }) => {
  const response = await request.get("/");
  const headers = response.headers();
  expect(headers["content-security-policy"]).toContain("default-src 'self'");
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
  expect(headers["permissions-policy"]).toContain("camera=()");
});
