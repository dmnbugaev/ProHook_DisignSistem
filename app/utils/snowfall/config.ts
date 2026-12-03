/**
 * Единый конфиг снегопада (app/plugins/snowfall.client.ts).
 *
 * Режим mode:
 * — «auto» — ежегодное расписание season: включение startDay/startMonth в
 *   00:00, отключение endDay/endMonth в 00:00 по timeZone (граница
 *   исключающая: при endDay = 15 последний день работы — 14 января);
 * — «on» — снег всегда, предпросмотр эффекта в любое время года;
 * — «off» — снег никогда.
 *
 * Для предпросмотра без правки кода есть переменная окружения
 * NUXT_PUBLIC_SNOWFALL_MODE (auto|on|off) — она перекрывает mode, см.
 * runtimeConfig.public.snowfallMode в nuxt.config.ts. В e2e по умолчанию
 * off (детерминированные спецификации), см. playwright.config.ts.
 */
import type { SnowfallMode, SnowfallSeason } from "./season";

export const SNOWFALL = {
  mode: "auto" as SnowfallMode,
  season: {
    startMonth: 12,
    startDay: 1,
    endMonth: 1,
    endDay: 15,
    timeZone: "Europe/Moscow",
  } satisfies SnowfallSeason,
  /**
   * Слой снега над контентом: выше шапки (z-index 20) и cookie-баннера (35),
   * ниже немодальных окон (90) и skip-link (100). Нативные <dialog>
   * (showModal) всегда в top-layer — выше любого z-index.
   */
  zIndex: 50,
  /**
   * Ассеты — готовые белые снежинки из архива владельца: альфа выделена
   * из яркости, натуральная светотень сохранена (перекраска на клиенте
   * не применяется — тёмный контур и тонировка отклонены владельцем
   * 03.12: «снежинки должны быть белыми»).
   */
  images: [
    "/snowfall/flake-1.png",
    "/snowfall/flake-2.png",
    "/snowfall/flake-3.png",
    "/snowfall/flake-4.png",
    "/snowfall/flake-5.png",
  ],
  /** Кап devicePixelRatio: ретина не должна утраивать стоимость кадра. */
  dprCap: 2,
  /** Порог «мобильного» профиля — совпадает с брейкпоинтом дизайн-токенов. */
  mobileMaxWidth: 767,
  /** Плотность слоёв: частиц на мегапиксель вьюпорта (слои: дальний/средний/передний). */
  densityPerMegapixel: { far: 90, mid: 42, front: 9 },
  /** Границы количества частиц слоя [мин, макс] — защита от пустых и перегруженных экранов. */
  countLimits: {
    far: [24, 170],
    mid: [12, 80],
    front: [3, 16],
  },
  /** Мобильный профиль: меньше плотности, размеров и скорости — глубина сохраняется. */
  mobileScale: { density: 0.65, size: 0.7, speed: 0.85 },
  /**
   * Диапазоны слоёв [мин, макс]: размер css-px, скорость px/с, альфа,
   * амплитуда покачивания px, период покачивания с, скорость вращения
   * рад/с, боковой снос px/с. Альфа повышена по просьбе владельца
   * (03.12: «менее прозрачными, чтобы было видно»); передний слой редкий,
   * чтобы крупные снежинки не закрывали контент.
   */
  layers: [
    {
      size: [6, 12],
      speed: [14, 26],
      alpha: [0.4, 0.65],
      sway: [4, 9],
      swayPeriod: [7, 12],
      spin: [-0.25, 0.25],
      drift: [-6, 6],
    },
    {
      size: [15, 26],
      speed: [30, 54],
      alpha: [0.65, 0.95],
      sway: [10, 18],
      swayPeriod: [5, 9],
      spin: [-0.5, 0.5],
      drift: [-9, 9],
    },
    {
      size: [36, 62],
      speed: [70, 110],
      alpha: [0.5, 0.85],
      sway: [14, 26],
      swayPeriod: [4, 7],
      spin: [-0.6, 0.6],
      drift: [-14, 14],
    },
  ],
} as const;

export type SnowfallSettings = typeof SNOWFALL;
