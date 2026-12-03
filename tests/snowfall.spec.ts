import { expect, test, type Page } from "@playwright/test";
import { SNOWFALL } from "../app/utils/snowfall/config";

/**
 * Снегопад (app/plugins/snowfall.client.ts). Прогоняется отдельно с
 * включённым режимом:
 *   NUXT_PUBLIC_SNOWFALL_MODE=on npx playwright test tests/snowfall.spec.ts
 * В базовых прогонах снегопад выключен (см. playwright.config.ts), поэтому
 * спека пропускается и основной свит остаётся детерминированным в любую
 * дату запуска.
 */
const enabled = process.env.NUXT_PUBLIC_SNOWFALL_MODE === "on";
test.skip(!enabled, "включается только с NUXT_PUBLIC_SNOWFALL_MODE=on");

/** Ожидаемое число частиц — та же формула плотности, что в renderer.ts. */
function expectedCount(width: number, height: number): number {
  const areaMpx = (width * height) / 1_000_000;
  const scale =
    width <= SNOWFALL.mobileMaxWidth ? SNOWFALL.mobileScale.density : 1;
  const keys = ["far", "mid", "front"] as const;
  return keys.reduce((total, key) => {
    const [min, max] = SNOWFALL.countLimits[key];
    const raw = SNOWFALL.densityPerMegapixel[key] * areaMpx * scale;
    return total + Math.round(Math.min(max, Math.max(min, raw)));
  }, 0);
}

/** DOM/канвас-замер вместо скриншота: сколько непрозрачных пикселей рисует слой. */
async function paintedPixels(page: Page): Promise<number> {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      "canvas[data-snowfall]",
    );
    if (!canvas) return -1;
    const context = canvas.getContext("2d");
    if (!context) return -1;
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    let opaque = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) opaque++;
    return opaque;
  });
}

/** Частиц сейчас — атрибут data-snowfall-count, который ведёт рендерер. */
async function snowfallCount(page: Page): Promise<number> {
  const canvas = page.locator("canvas[data-snowfall]");
  await expect(canvas).toHaveCount(1, { timeout: APPEAR_TIMEOUT });
  const value = await canvas.getAttribute("data-snowfall-count");
  expect(value).not.toBeNull();
  return Number(value);
}

/**
 * Непрозрачные пиксели по четвертям холста. Ловит регрессию setTransform:
 * сдвиг там в физических пикселях бэкинга — без умножения css-координат
 * на dpr весь слой сжимался в левый верхний угол ретина-экранов.
 */
async function paintedQuadrants(page: Page): Promise<number[]> {
  return page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      "canvas[data-snowfall]",
    );
    if (!canvas) return [-1, -1, -1, -1];
    const context = canvas.getContext("2d");
    if (!context) return [-1, -1, -1, -1];
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
    const halfW = canvas.width / 2;
    const halfH = canvas.height / 2;
    const quadrants = [0, 0, 0, 0];
    for (let y = 0; y < canvas.height; y++) {
      const row = y * canvas.width;
      const rowQuadrant = y < halfH ? 0 : 2;
      for (let x = 0; x < canvas.width; x++) {
        if (data[(row + x) * 4 + 3] > 0)
          quadrants[rowQuadrant + (x < halfW ? 0 : 1)]++;
      }
    }
    return quadrants;
  });
}

/**
 * Cookie «уже подтверждённого» посетителя: возрастной гейт и окно выбора
 * магазина перехватывают клики и не относятся к снегопаду (их поведение
 * покрыто своими спецификациями). Появление слоя ждём дольше обычного —
 * первый прогон компилирует страницу dev-сервера.
 */
async function prepareVisitor(page: Page): Promise<void> {
  await page.context().addCookies(
    [
      "prohook-age-confirmed",
      "prohook-age-gate-shown",
      "prohook-picker-dismissed",
    ].map((name) => ({
      name,
      value: "true",
      domain: "127.0.0.1",
      path: "/",
    })),
  );
}

const APPEAR_TIMEOUT = 20_000;

test("слой снегопада рисует, не перехватывает клики и не создаёт прокрутку", async ({
  page,
}) => {
  await prepareVisitor(page);
  await page.goto("/");
  const canvas = page.locator("canvas[data-snowfall]");
  await expect(canvas).toHaveCount(1, { timeout: APPEAR_TIMEOUT });
  await expect(canvas).toHaveAttribute("aria-hidden", "true");
  await expect(canvas).toHaveCSS("pointer-events", "none");
  await expect(canvas).toHaveCSS("position", "fixed");

  // Частицы распределены по всей высоте заранее — снег виден сразу.
  await expect
    .poll(() => paintedPixels(page), { timeout: 10_000 })
    .toBeGreaterThan(50);

  // Горизонтальной прокрутки декоративный слой не создаёт.
  const scroll = await page.evaluate(() => ({
    client: document.documentElement.clientWidth,
    width: document.documentElement.scrollWidth,
  }));
  expect(scroll.width).toBeLessThanOrEqual(scroll.client);

  // Ссылки шапки остаются кликабельными сквозь слой.
  await page
    .locator(".site-header")
    .getByRole("link", { name: "Каталог" })
    .click();
  await expect(page).toHaveURL(/\/catalog/);
});

test("на демо /design-system снегопада нет, на обычных страницах — есть", async ({
  page,
}) => {
  await prepareVisitor(page);
  await page.goto("/design-system");
  await expect(page.locator("canvas[data-snowfall]")).toHaveCount(0);

  await page.goto("/");
  await expect(page.locator("canvas[data-snowfall]")).toHaveCount(1, {
    timeout: APPEAR_TIMEOUT,
  });

  // SPA-переход между обычными страницами слой не роняет.
  await page
    .locator(".site-header")
    .getByRole("link", { name: "О проекте" })
    .click();
  await expect(page).toHaveURL(/\/about/);
  await expect(page.locator("canvas[data-snowfall]")).toHaveCount(1);
});

test("возрастной гейт поверх слоя снега: клик проходит", async ({ page }) => {
  await page.goto("/reserve");
  // Гейт — нативный <dialog> в top-layer, он всегда выше декоративного
  // canvas; проверяем, что его кнопка реально нажимается сквозь снег.
  // Диалог открывается после гидрации: на холодном dev-сервере под полной
  // параллельностью это дольше дефолтных 5с — даём запас до APPEAR_TIMEOUT.
  await expect(page.getByText("Вам уже исполнилось 18 лет?")).toBeVisible({
    timeout: APPEAR_TIMEOUT,
  });
  await expect(page.locator("canvas[data-snowfall]")).toHaveCount(1);
  await page.getByRole("button", { name: "Мне 18 лет или больше" }).click();
  await expect(page.getByText("Вам уже исполнилось 18 лет?")).toBeHidden();
});

test("ретина: снег покрывает весь экран, а не сжимается в угол", async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 2,
  });
  const page = await context.newPage();
  await prepareVisitor(page);
  await page.goto("/");
  await expect(page.locator("canvas[data-snowfall]")).toHaveCount(1, {
    timeout: APPEAR_TIMEOUT,
  });
  // Во всех четвертях холста есть нарисованные пиксели — слой не сжат.
  await expect
    .poll(async () => Math.min(...(await paintedQuadrants(page))), {
      timeout: 10_000,
    })
    .toBeGreaterThan(0);
  await context.close();
});

test("плотность: на десктопе частиц больше, ресайз адаптирует слой", async ({
  page,
}) => {
  // Холодная страница dev-сервера: бюджет больше обычного.
  test.setTimeout(APPEAR_TIMEOUT * 2);
  await prepareVisitor(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const desktopCount = await snowfallCount(page);
  expect(desktopCount).toBe(expectedCount(1440, 900));

  // Мобильный профиль: плотность и размеры уменьшаются, глубина остаётся;
  // слой пересчитывается без перезагрузки страницы.
  await page.setViewportSize({ width: 390, height: 844 });
  const canvas = page.locator("canvas[data-snowfall]");
  await expect
    .poll(
      () =>
        canvas
          .getAttribute("data-snowfall-count")
          .then((value) => Number(value)),
      { timeout: 10_000 },
    )
    .toBe(expectedCount(390, 844));
});

test("prefers-reduced-motion: reduce отключает снегопад", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  // Слой не появляется ни сразу, ни спустя кадры анимации.
  await expect(page.locator("canvas[data-snowfall]")).toHaveCount(0);
  await page.waitForTimeout(600);
  await expect(page.locator("canvas[data-snowfall]")).toHaveCount(0);
});
