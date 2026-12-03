/**
 * Снегопад — клиентский оркестратор. Планировщик сезона живёт всегда,
 * даже когда сам снег выключен: пересчитывает следующую границу по
 * московскому времени и переключает рендер в открытой вкладке без
 * перезагрузки. Рендер ленивый — canvas и картинки снежинок появляются
 * только в сезоне или в режиме on; при prefers-reduced-motion и на демо
 * /design-system снег не включается вовсе.
 */
import { SNOWFALL } from "~/utils/snowfall/config";
import {
  snowfallDesiredAt,
  snowfallNextTransition,
  type SnowfallMode,
} from "~/utils/snowfall/season";
import { createSnowfall, type SnowfallHandle } from "~/utils/snowfall/renderer";

export default defineNuxtPlugin(() => {
  // Env-переключатель для предпросмотра без правки кода и для e2e
  // (NUXT_PUBLIC_SNOWFALL_MODE, см. nuxt.config.ts); неизвестное значение
  // откатывается к mode из конфига.
  const override = useRuntimeConfig().public.snowfallMode;
  const mode: SnowfallMode =
    override === "auto" || override === "on" || override === "off"
      ? override
      : SNOWFALL.mode;

  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  const router = useRouter();

  let instance: SnowfallHandle | null = null;
  let generation = 0;
  let timer: number | null = null;

  function desired(): boolean {
    if (reduced.matches) return false;
    // Демо дизайн-системы — детерминированная витрина без сезонных
    // эффектов (инвариант tests/design-system.spec.ts).
    if (router.currentRoute.value.path === "/design-system") return false;
    return snowfallDesiredAt(new Date(), mode, SNOWFALL.season);
  }

  function sync() {
    const wanted = desired();
    if (!wanted && instance) {
      instance.destroy();
      instance = null;
    }
    if (wanted && !instance) {
      // Картинки грузятся асинхронно: если режим успел переключиться,
      // созданный рендер сразу уничтожается (поколение защищает от гонки).
      const current = ++generation;
      createSnowfall(SNOWFALL)
        .then((created) => {
          if (current !== generation) {
            created.destroy();
            return;
          }
          instance = created;
          created.start();
        })
        .catch((error) => {
          console.warn("[snowfall] не удалось запустить:", error);
        });
    }
    plan();
  }

  // setTimeout не принимает задержки больше 2^31−1 мс (~24,8 суток): до
  // далёкой границы планируем максимум и пересчитываем при срабатывании.
  const TIMER_LIMIT_MS = 2 ** 31 - 1;

  function plan() {
    if (timer !== null) {
      window.clearTimeout(timer);
      timer = null;
    }
    if (mode !== "auto") return; // фиксированные режимы границ не планируют
    const next = snowfallNextTransition(new Date(), SNOWFALL.season);
    if (next === null) return;
    const delay = Math.min(
      Math.max(next - Date.now(), 0) + 1000,
      TIMER_LIMIT_MS,
    );
    timer = window.setTimeout(() => {
      timer = null;
      sync();
    }, delay);
  }

  function onVisibilityChange() {
    // Таймеры скрытой вкладки дросселируются: после возврата дата могла
    // пересечь границу сезона — перепроверяем состояние и перепланируем.
    if (!document.hidden) sync();
  }

  document.addEventListener("visibilitychange", onVisibilityChange);
  reduced.addEventListener("change", sync);
  // Переходы на /design-system и обратно переключают снег без перезагрузки.
  watch(
    () => router.currentRoute.value.path,
    () => sync(),
  );

  // Диагностика окружения по флагу ?snowfall-debug: плашка с фактическим
  // размером слоя и вьюпорта — у встроенных панелей нет консоли, а если
  // окно сообщает неверную высоту, снег «сжимается», и нужны числа.
  if (new URLSearchParams(window.location.search).has("snowfall-debug")) {
    const badge = document.createElement("div");
    badge.dataset.snowfallDebug = "";
    const badgeStyle = badge.style;
    badgeStyle.position = "fixed";
    badgeStyle.top = "4px";
    badgeStyle.left = "4px";
    badgeStyle.zIndex = "9999";
    badgeStyle.font = "11px/1.5 monospace";
    badgeStyle.color = "#000";
    badgeStyle.background = "rgba(255, 254, 0, 0.85)";
    badgeStyle.padding = "4px 8px";
    badgeStyle.borderRadius = "4px";
    badgeStyle.pointerEvents = "none";
    badgeStyle.whiteSpace = "pre";
    document.body.appendChild(badge);
    const updateBadge = () => {
      const canvas = document.querySelector<HTMLCanvasElement>(
        "canvas[data-snowfall]",
      );
      badge.textContent = canvas
        ? `слой: ${canvas.dataset.snowfallSize ?? "?"}` +
          `\nвьюпорт: ${window.innerWidth}x${window.innerHeight}` +
          `\nчастиц: ${canvas.dataset.snowfallCount ?? "?"}`
        : "снег выключен";
    };
    updateBadge();
    const badgeTimer = window.setInterval(updateBadge, 500);
    onScopeDispose(() => {
      window.clearInterval(badgeTimer);
      badge.remove();
    });
  }

  sync();

  onScopeDispose(() => {
    generation++;
    if (timer !== null) window.clearTimeout(timer);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    reduced.removeEventListener("change", sync);
    instance?.destroy();
    instance = null;
  });
});
